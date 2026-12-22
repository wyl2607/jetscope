from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.db.base import Base
from app.models.tables import MarketSnapshot
from app.services import market as market_service


EIA_URL = market_service.MARKET_SOURCE_URLS["brent_eia"]
BRENT_FRED_URL = market_service.MARKET_SOURCE_URLS["brent_fred"]
JET_FRED_URL = market_service.MARKET_SOURCE_URLS["jet_fred"]

EIA_HTML_TEMPLATE = """
<table>
<tr><td colspan="4"><b>Wholesale Spot Petroleum Prices, 9/21/26 Close</b></td></tr>
<tr><td class="s2">WTI</td><td class="d1">96.97</td><td class="dn">-4.4</td></tr>
<tr><td class="s2">Brent</td><td class="d1">{value}</td><td class="dn">-2.9</td></tr>
</table>
"""
EIA_NO_BRENT_HTML = """
<table>
<tr><td colspan="4"><b>Wholesale Spot Petroleum Prices, 9/21/26 Close</b></td></tr>
<tr><td class="s2">WTI</td><td class="d1">96.97</td></tr>
</table>
"""
EIA_NON_NUMERIC_HTML = EIA_HTML_TEMPLATE.format(value="N/A")
EIA_EMPTY_CELL_HTML = EIA_HTML_TEMPLATE.format(value="")
EIA_NO_DATE_HTML = EIA_HTML_TEMPLATE.format(value="116.15").replace(
    "Wholesale Spot Petroleum Prices, 9/21/26 Close",
    "Wholesale Spot Petroleum Prices",
)

FRED_BRENT_CSV = "observation_date,DCOILBRENTEU\n2026-09-15,128.00\n"
FRED_JET_CSV = "observation_date,DJFUELUSGULF\n2026-09-15,4.705\n"

BAD_PAYLOADS = [
    pytest.param("<html><body><h1>503 Service Unavailable</h1></body></html>", id="html-error-page"),
    pytest.param("", id="empty-csv"),
    pytest.param("observation_date,VALUE\n2026-09-14,.\n2026-09-15,.\n", id="all-dots"),
]
BAD_NUMBERS = ["NaN", "inf", "-inf", "0", "-5"]


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)()


def _use_payloads(monkeypatch: pytest.MonkeyPatch, payloads: dict[str, str]) -> None:
    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        return payloads[url]

    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)


def _fail_market_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    payloads = {
        EIA_URL: "<html><body>503 Service Unavailable</body></html>",
        BRENT_FRED_URL: "observation_date,DCOILBRENTEU\n2026-09-14,.\n2026-09-15,.\n",
        JET_FRED_URL: "<html><body>503 Service Unavailable</body></html>",
    }

    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        if url in payloads:
            return payloads[url]
        raise RuntimeError(f"down {url}")

    def fake_fetch_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError(f"down {url}")

    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)
    monkeypatch.setattr(market_service, "_fetch_bytes", fake_fetch_bytes)


@pytest.mark.parametrize(
    "eia_html",
    [
        pytest.param(EIA_NO_BRENT_HTML, id="brent-row-missing"),
        pytest.param(EIA_NON_NUMERIC_HTML, id="cell-not-number"),
        pytest.param(EIA_EMPTY_CELL_HTML, id="cell-empty"),
    ],
)
def test_eia_redesign_falls_back_to_fred_with_fred_source_and_observed_at(
    eia_html: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(monkeypatch, {EIA_URL: eia_html, BRENT_FRED_URL: FRED_BRENT_CSV})

    assert market_service._parse_eia_brent_quote(eia_html) is None
    brent_value = market_service._ingest_brent_market_value(details)
    detail = details["sources"]["brent"]

    assert brent_value == 128.0
    assert detail["source"] == "fred"
    assert detail["status"] == "ok"
    assert detail["value"] == 128.0
    assert detail["quality"] == "observed"
    assert detail["product_id"] == "FRED DCOILBRENTEU"
    assert detail["observed_at"] == "2026-09-15T00:00:00Z"
    assert detail.get("published_at") is None


def test_eia_quote_without_title_date_keeps_observed_at_none(monkeypatch: pytest.MonkeyPatch) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(monkeypatch, {EIA_URL: EIA_NO_DATE_HTML})

    assert market_service._parse_eia_brent_quote(EIA_NO_DATE_HTML) == (116.15, None)
    brent_value = market_service._ingest_brent_market_value(details)
    detail = details["sources"]["brent"]

    assert brent_value == 116.15
    assert detail["source"] == "eia"
    assert detail["status"] == "ok"
    assert detail["value"] == 116.15
    assert detail["observed_at"] is None
    assert detail.get("published_at") is None
    assert detail["fetched_at"] is not None

    db = _session()
    values, published = market_service._apply_public_quote_policy(db, {"brent": detail}, now=datetime.now(UTC))
    assert published["brent"]["status"] == "missing"
    assert published["brent"]["value"] is None
    assert values["brent_usd_per_bbl"] is None


@pytest.mark.parametrize("eia_bad", BAD_PAYLOADS)
@pytest.mark.parametrize("fred_bad", BAD_PAYLOADS)
def test_brent_returns_none_and_error_when_eia_and_fred_are_both_bad(
    eia_bad: str,
    fred_bad: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(monkeypatch, {EIA_URL: eia_bad, BRENT_FRED_URL: fred_bad})

    brent_value = market_service._ingest_brent_market_value(details)
    detail = details["sources"]["brent"]

    assert brent_value is None
    assert detail["source"] == "fred"
    assert detail["status"] == "error"
    assert detail.get("value") is None
    assert brent_value != market_service.DEFAULT_BRENT_USD_PER_BBL
    assert detail.get("value") != market_service.DEFAULT_BRENT_USD_PER_BBL
    assert detail.get("error")


def test_ingest_jet_market_value_converts_gallons_to_litres(monkeypatch: pytest.MonkeyPatch) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(monkeypatch, {JET_FRED_URL: FRED_JET_CSV})

    expected = round(4.705 / market_service.LITERS_PER_US_GALLON, 3)
    jet_value = market_service._ingest_jet_market_value(details)
    detail = details["sources"]["jet"]

    assert expected == 1.243
    assert jet_value == expected
    assert detail["source"] == "fred"
    assert detail["status"] == "ok"
    assert detail["value"] == expected
    assert detail["quality"] == "observed"
    assert detail["product_id"] == "FRED DJFUELUSGULF"
    assert detail["observed_at"] == "2026-09-15T00:00:00Z"


@pytest.mark.parametrize("fred_bad", BAD_PAYLOADS)
def test_ingest_jet_market_value_returns_none_and_error_on_bad_fred(
    fred_bad: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(monkeypatch, {JET_FRED_URL: fred_bad})

    jet_value = market_service._ingest_jet_market_value(details)
    detail = details["sources"]["jet"]

    assert jet_value is None
    assert detail["source"] == "fred"
    assert detail["status"] == "error"
    assert detail.get("value") is None
    assert jet_value != market_service.DEFAULT_JET_USD_PER_L
    assert detail.get("value") != market_service.DEFAULT_JET_USD_PER_L
    assert detail.get("error")


@pytest.mark.parametrize("raw", BAD_NUMBERS)
@pytest.mark.xfail(
    strict=True,
    reason="_parse_eia_brent_quote accepts non-finite/non-positive values as quotes (market.py:472)",
)
def test_parse_eia_brent_quote_rejects_non_finite_or_non_positive(raw: str) -> None:
    html = EIA_HTML_TEMPLATE.format(value=raw)

    assert market_service._parse_eia_brent_quote(html) is None


@pytest.mark.parametrize("raw", BAD_NUMBERS)
@pytest.mark.xfail(
    strict=True,
    reason="_parse_fred_csv accepts non-finite/non-positive values as quotes (market.py:369)",
)
def test_parse_fred_csv_rejects_non_finite_or_non_positive(raw: str) -> None:
    payload = f"observation_date,DCOILBRENTEU\n2026-09-15,{raw}\n"

    with pytest.raises(ValueError, match="No usable rows"):
        market_service._parse_fred_csv(payload)


@pytest.mark.parametrize("raw", BAD_NUMBERS)
@pytest.mark.xfail(
    strict=True,
    reason="_ingest_brent_market_value publishes non-finite/non-positive EIA cell as status=ok (market.py:652-664)",
)
def test_ingest_brent_rejects_bad_eia_number_and_falls_back_to_fred(
    raw: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(
        monkeypatch,
        {EIA_URL: EIA_HTML_TEMPLATE.format(value=raw), BRENT_FRED_URL: FRED_BRENT_CSV},
    )

    brent_value = market_service._ingest_brent_market_value(details)
    detail = details["sources"]["brent"]

    assert brent_value == 128.0
    assert detail["source"] == "fred"
    assert detail["status"] == "ok"
    assert detail["observed_at"] == "2026-09-15T00:00:00Z"


@pytest.mark.parametrize("raw", BAD_NUMBERS)
@pytest.mark.xfail(
    strict=True,
    reason="_ingest_brent_market_value publishes non-finite/non-positive FRED value as status=ok (market.py:672-674)",
)
def test_ingest_brent_rejects_bad_fred_number(raw: str, monkeypatch: pytest.MonkeyPatch) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(
        monkeypatch,
        {
            EIA_URL: EIA_NO_BRENT_HTML,
            BRENT_FRED_URL: f"observation_date,DCOILBRENTEU\n2026-09-15,{raw}\n",
        },
    )

    brent_value = market_service._ingest_brent_market_value(details)
    detail = details["sources"]["brent"]

    assert brent_value is None
    assert detail["status"] == "error"
    assert detail.get("value") is None


@pytest.mark.parametrize("raw", BAD_NUMBERS)
@pytest.mark.xfail(
    strict=True,
    reason="_ingest_jet_market_value publishes non-finite/non-positive FRED value as status=ok (market.py:703-704)",
)
def test_ingest_jet_rejects_non_finite_or_non_positive_fred_number(
    raw: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    details: dict[str, object] = {"sources": {}}
    _use_payloads(
        monkeypatch,
        {JET_FRED_URL: f"observation_date,DJFUELUSGULF\n2026-09-15,{raw}\n"},
    )

    jet_value = market_service._ingest_jet_market_value(details)
    detail = details["sources"]["jet"]

    assert jet_value is None
    assert detail["status"] == "error"
    assert detail.get("value") is None


def test_snapshot_marks_brent_and_jet_missing_when_both_sources_are_bad(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fail_market_sources(monkeypatch)
    db = _session()
    market_service.refresh_market_snapshot_set(db)
    snapshot = market_service.build_market_snapshot_response(db)

    brent = snapshot.source_details["brent"]
    jet = snapshot.source_details["jet"]
    assert brent.status == "missing"
    assert brent.value is None
    assert snapshot.values["brent_usd_per_bbl"] is None
    assert jet.status == "missing"
    assert jet.value is None
    assert snapshot.values["jet_usd_per_l"] is None
    assert snapshot.values["brent_usd_per_bbl"] != market_service.DEFAULT_BRENT_USD_PER_BBL
    assert snapshot.values["jet_usd_per_l"] != market_service.DEFAULT_JET_USD_PER_L


def test_brent_stale_within_limit_keeps_prior_observation_date(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _fail_market_sources(monkeypatch)
    db = _session()
    observed_at = datetime.now(UTC) - timedelta(days=5)
    db.add(
        MarketSnapshot(
            source_key="brent_eia",
            metric_key="brent_usd_per_bbl",
            value=116.15,
            unit="USD/bbl",
            as_of=observed_at,
            payload={
                "quality": "observed",
                "source": "eia",
                "observed_at": observed_at.isoformat(),
                "quote_kind": "spot",
                "product_id": "EIA Europe Brent Spot",
            },
        )
    )
    db.commit()

    market_service.refresh_market_snapshot_set(db)
    snapshot = market_service.build_market_snapshot_response(db)
    brent = snapshot.source_details["brent"]

    assert brent.status == "stale"
    assert brent.value == 116.15
    assert brent.as_of is not None
    assert brent.as_of.date() == observed_at.date()
    assert brent.observed_at is not None
    assert brent.observed_at.date() == observed_at.date()
    assert snapshot.values["brent_usd_per_bbl"] == 116.15
