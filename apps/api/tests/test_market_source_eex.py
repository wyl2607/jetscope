from __future__ import annotations

import io
import zipfile
from datetime import UTC, datetime, timedelta
from xml.sax.saxutils import escape

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.db.base import Base
from app.models.tables import MarketSnapshot
from app.services import market as market_service

AUCTION_HEADER = ["Date", "Auction Name", "Status", "Auction Price (EUR/t)"]
EXCEL_EPOCH = datetime(1899, 12, 30, tzinfo=UTC)


def _column_letter(index: int) -> str:
    letters = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters


def _xlsx_bytes(rows: list[list[object | None]], *, include_sheet: bool = True) -> bytes:
    shared: list[str] = []
    row_xml: list[str] = []
    for row_number, row in enumerate(rows, start=1):
        cells: list[str] = []
        for column_number, value in enumerate(row, start=1):
            if value is None:
                continue
            ref = f"{_column_letter(column_number)}{row_number}"
            if isinstance(value, str):
                index = len(shared)
                shared.append(value)
                cells.append(f'<c r="{ref}" t="s"><v>{index}</v></c>')
            else:
                cells.append(f'<c r="{ref}"><v>{value}</v></c>')
        row_xml.append(f'<row r="{row_number}">{"".join(cells)}</row>')

    shared_xml = (
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + "".join(f"<si><t>{escape(text)}</t></si>" for text in shared)
        + "</sst>"
    )
    sheet_xml = (
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
        + "".join(row_xml)
        + "</sheetData></worksheet>"
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("xl/sharedStrings.xml", shared_xml)
        if include_sheet:
            archive.writestr("xl/worksheets/sheet1.xml", sheet_xml)
    return buffer.getvalue()


def _excel_serial(day: datetime) -> int:
    return (day - EXCEL_EPOCH).days


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)()


def _fail_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_text(url: str, timeout_s: float | None = None) -> str:
        raise RuntimeError(f"source unavailable: {url}")

    def fail_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError(f"source unavailable: {url}")

    monkeypatch.setattr(market_service, "_fetch_text", fail_text)
    monkeypatch.setattr(market_service, "_fetch_bytes", fail_bytes)


def test_xlsx_cell_map_reads_shared_strings_and_sheet_cells() -> None:
    payload = _xlsx_bytes([["Date", "Status"], [123, "Successful"]])

    cells = market_service._xlsx_cell_map(payload)

    assert cells[1] == {1: "Date", 2: "Status"}
    assert cells[2] == {1: "123", 2: "Successful"}


def test_parse_eex_eua_auction_xlsx_picks_latest_successful_row_not_last() -> None:
    payload = _xlsx_bytes(
        [
            AUCTION_HEADER,
            [_excel_serial(datetime(2026, 9, 14, tzinfo=UTC)), "EUA auction 14 Sep", "Successful", 83.2],
            [_excel_serial(datetime(2026, 9, 16, tzinfo=UTC)), "EUA auction 16 Sep", "Successful", 85.53],
            [_excel_serial(datetime(2026, 9, 15, tzinfo=UTC)), "EUA auction 15 Sep", "Successful", 84.1],
        ]
    )

    price, observed, auction_name = market_service._parse_eex_eua_auction_xlsx(payload)

    assert price == 85.53
    assert observed == datetime(2026, 9, 16, tzinfo=UTC)
    assert auction_name == "EUA auction 16 Sep"


@pytest.mark.parametrize(
    ("status", "price"),
    [
        ("Cancelled", 88.0),
        ("Pending", 88.0),
        ("Failed", 88.0),
        ("Successful", None),
        ("Successful", "not-a-number"),
        ("Successful", 0.5),
        ("Successful", 501.0),
        ("Successful", "NaN"),
    ],
)
def test_parse_eex_eua_auction_xlsx_skips_unusable_newer_rows(status: str, price: object) -> None:
    payload = _xlsx_bytes(
        [
            AUCTION_HEADER,
            [_excel_serial(datetime(2026, 9, 14, tzinfo=UTC)), "Valid auction", "Successful", 83.2],
            [_excel_serial(datetime(2026, 9, 17, tzinfo=UTC)), "Ignored auction", status, price],
        ]
    )

    price_eur, observed, auction_name = market_service._parse_eex_eua_auction_xlsx(payload)

    assert price_eur == 83.2
    assert observed == datetime(2026, 9, 14, tzinfo=UTC)
    assert auction_name == "Valid auction"


def test_parse_eex_eua_auction_xlsx_rejects_missing_headers() -> None:
    payload = _xlsx_bytes([["Auction Name", "Status"], ["EUA auction", "Successful"]])

    with pytest.raises(ValueError, match="missing Date/Auction Price/Status headers"):
        market_service._parse_eex_eua_auction_xlsx(payload)


def test_xlsx_cell_map_rejects_workbook_without_worksheet() -> None:
    payload = _xlsx_bytes([["Date", "Status"]], include_sheet=False)

    with pytest.raises(ValueError, match="no worksheet"):
        market_service._xlsx_cell_map(payload)


def test_parse_eex_eua_auction_xlsx_rejects_workbook_without_successful_auction() -> None:
    payload = _xlsx_bytes(
        [
            AUCTION_HEADER,
            [_excel_serial(datetime(2026, 9, 17, tzinfo=UTC)), "Cancelled auction", "Cancelled", 85.0],
            [_excel_serial(datetime(2026, 9, 18, tzinfo=UTC)), "Out of range auction", "Successful", 501.0],
        ]
    )

    with pytest.raises(ValueError, match="no successful clearing price"):
        market_service._parse_eex_eua_auction_xlsx(payload)


def test_parse_eex_eua_auction_xlsx_rejects_html_error_page() -> None:
    with pytest.raises(zipfile.BadZipFile):
        market_service._parse_eex_eua_auction_xlsx(b"<html><body>temporarily unavailable</body></html>")


def test_ingest_eu_ets_auction_workbook_falls_back_to_previous_year_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    monkeypatch.setattr(market_service, "utcnow", lambda: now)
    current_url = market_service.MARKET_SOURCE_URLS["eu_ets_auction_xlsx"].format(year=now.year)
    previous_url = market_service.MARKET_SOURCE_URLS["eu_ets_auction_xlsx"].format(year=now.year - 1)
    observed_day = datetime(now.year - 1, 6, 15, tzinfo=UTC)
    payload = _xlsx_bytes(
        [
            AUCTION_HEADER,
            [_excel_serial(observed_day), "EUA auction previous year", "Successful", 79.45],
        ]
    )
    requested: list[str] = []

    def fake_fetch_bytes(url: str, timeout_s: float | None = None) -> bytes:
        requested.append(url)
        if url == current_url:
            raise RuntimeError("current year workbook missing")
        assert url == previous_url
        return payload

    def unexpected_fetch_text(url: str, timeout_s: float | None = None) -> str:
        raise AssertionError(f"HTML fallback should not be fetched: {url}")

    monkeypatch.setattr(market_service, "_fetch_bytes", fake_fetch_bytes)
    monkeypatch.setattr(market_service, "_fetch_text", unexpected_fetch_text)
    details: dict[str, object] = {"sources": {}}

    value = market_service._ingest_eu_ets_auction_workbook(details)

    detail = details["sources"]["eu_ets"]
    assert value == 79.45
    assert requested == [current_url, previous_url]
    assert detail["status"] == "ok"
    assert detail["source"] == "eex-eua-auction"
    assert detail["source_url"] == previous_url
    assert detail["value"] == 79.45
    assert detail["observed_at"] == market_service.isoformat_z(observed_day)
    assert detail["product_id"] == "EUA auction previous year"


def test_ingest_eu_ets_price_uses_html_after_both_auction_workbooks_fail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    monkeypatch.setattr(market_service, "utcnow", lambda: now)
    current_url = market_service.MARKET_SOURCE_URLS["eu_ets_auction_xlsx"].format(year=now.year)
    previous_url = market_service.MARKET_SOURCE_URLS["eu_ets_auction_xlsx"].format(year=now.year - 1)
    html = "<html><body><h1>EU ETS</h1><span>86.25 EUR/t</span></body></html>"
    xlsx_requests: list[str] = []
    text_requests: list[str] = []

    def fake_fetch_bytes(url: str, timeout_s: float | None = None) -> bytes:
        xlsx_requests.append(url)
        raise RuntimeError("workbook unavailable")

    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        text_requests.append(url)
        return html

    monkeypatch.setattr(market_service, "_fetch_bytes", fake_fetch_bytes)
    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)
    details: dict[str, object] = {"sources": {}}

    value = market_service._ingest_eu_ets_price(details, ecb_usd_per_eur=1.1, seed_by_key={})

    detail = details["sources"]["eu_ets"]
    assert value == 86.25
    assert xlsx_requests == [current_url, previous_url]
    assert text_requests == [market_service.MARKET_SOURCE_URLS["eu_ets_eex"]]
    assert detail["status"] == "ok"
    assert detail["source"] == "eex-eu-ets"
    assert detail["value"] == 86.25
    assert detail["quality"] == "observed"
    assert detail["raw_eur_per_t"] == 86.25
    assert detail["usd_per_t"] == round(86.25 * 1.1, 2)
    assert detail["usd_per_eur"] == 1.1
    assert detail["quote_kind"] == "spot"
    assert detail["product_id"] == "EEX EUA"


@pytest.mark.parametrize(
    ("html", "error_fragment"),
    [
        (
            "<html><body><h1>Carbon market</h1><span>86.25 EUR/t</span></body></html>",
            "missing EU ETS product identity",
        ),
        (
            "<html><body><h1>EU ETS</h1><span>501.00 EUR/t</span></body></html>",
            "price not found",
        ),
        (
            "<html><body><h1>EUA</h1><span>9.50 EUR/t</span></body></html>",
            "price not found",
        ),
    ],
)
def test_parse_eu_ets_price_eur_rejects_missing_identity_and_out_of_range(
    html: str,
    error_fragment: str,
) -> None:
    with pytest.raises(ValueError, match=error_fragment):
        market_service._parse_eu_ets_price_eur(html)


@pytest.mark.parametrize(
    "html",
    [
        "<html><body><h1>Carbon market</h1><span>86.25 EUR/t</span></body></html>",
        "<html><body><h1>EU ETS</h1><span>501.00 EUR/t</span></body></html>",
        "<html><body><h1>EUA</h1><span>9.50 EUR/t</span></body></html>",
    ],
)
def test_ingest_eu_ets_price_html_failure_reports_error_missing_not_seed(
    monkeypatch: pytest.MonkeyPatch,
    html: str,
) -> None:
    def fail_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError("workbook unavailable")

    def fake_text(url: str, timeout_s: float | None = None) -> str:
        assert url == market_service.MARKET_SOURCE_URLS["eu_ets_eex"]
        return html

    monkeypatch.setattr(market_service, "_fetch_bytes", fail_bytes)
    monkeypatch.setattr(market_service, "_fetch_text", fake_text)
    details: dict[str, object] = {"sources": {}}

    result = market_service._ingest_eu_ets_price(details, seed_by_key={})

    detail = details["sources"]["eu_ets"]
    assert result is None
    assert detail["status"] == "error"
    assert detail["quality"] == "missing"
    assert detail.get("value") is None
    assert detail["fallback_used"] is False
    assert detail["source"] == "eex-eu-ets"
    assert detail["error"]
    assert result != market_service.DEFAULT_EU_ETS_EUR_PER_T


def test_html_fallback_without_quote_date_stays_missing_in_public_snapshot(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    html = "<html><body><h1>EU ETS</h1><span>86.25 EUR/t</span></body></html>"

    def fail_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError("workbook unavailable")

    def fake_text(url: str, timeout_s: float | None = None) -> str:
        if url == market_service.MARKET_SOURCE_URLS["eu_ets_eex"]:
            return html
        raise RuntimeError(f"source unavailable: {url}")

    monkeypatch.setattr(market_service, "_fetch_bytes", fail_bytes)
    monkeypatch.setattr(market_service, "_fetch_text", fake_text)
    details: dict[str, object] = {"sources": {}}

    assert market_service._ingest_eu_ets_price(details, seed_by_key={}) == 86.25
    detail = details["sources"]["eu_ets"]
    assert detail["status"] == "ok"
    assert detail["quality"] == "observed"
    assert detail["value"] == 86.25
    assert "observed_at" not in detail
    assert "as_of" not in detail
    assert "published_at" not in detail

    db = _session()
    market_service.refresh_market_snapshot_set(db)
    snapshot = market_service.build_market_snapshot_response(db)
    ets = snapshot.source_details["eu_ets"]
    assert ets.status == "missing"
    assert ets.quality == "missing"
    assert ets.value is None
    assert ets.observed_at is None
    assert ets.as_of is None
    assert snapshot.values["eu_ets_price_eur_per_t"] is None
    stored = list(
        db.scalars(select(MarketSnapshot).where(MarketSnapshot.metric_key == "eu_ets_price_eur_per_t"))
    )
    assert stored == []


def test_refresh_all_eu_ets_sources_fail_reports_missing_end_to_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fail_network(monkeypatch)
    db = _session()

    market_service.refresh_market_snapshot_set(db)
    snapshot = market_service.build_market_snapshot_response(db)

    detail = snapshot.source_details["eu_ets"]
    assert snapshot.values["eu_ets_price_eur_per_t"] is None
    assert detail.status == "missing"
    assert detail.quality == "missing"
    assert detail.value is None
    assert detail.source == "eex-eu-ets"
    assert detail.observed_at is None
    assert detail.value != market_service.DEFAULT_EU_ETS_EUR_PER_T


def test_refresh_all_eu_ets_sources_fail_keeps_recent_real_observation_stale(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fail_network(monkeypatch)
    observed_at = (datetime.now(UTC) - timedelta(days=5)).replace(microsecond=0)
    db = _session()
    db.add(
        MarketSnapshot(
            source_key="eu_ets",
            metric_key="eu_ets_price_eur_per_t",
            value=88.4,
            unit="EUR/t",
            as_of=observed_at,
            payload={
                "quality": "observed",
                "observed_at": observed_at.isoformat(),
                "source": "eex-eua-auction",
            },
        )
    )
    db.commit()

    market_service.refresh_market_snapshot_set(db)
    snapshot = market_service.build_market_snapshot_response(db)

    detail = snapshot.source_details["eu_ets"]
    assert detail.status == "stale"
    assert detail.quality == "stale"
    assert detail.value == pytest.approx(88.4)
    assert snapshot.values["eu_ets_price_eur_per_t"] == pytest.approx(88.4)
    assert detail.as_of == observed_at
    assert detail.observed_at == observed_at
