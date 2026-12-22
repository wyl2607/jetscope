from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.db.base import Base
from app.models.tables import MarketSnapshot
from app.services import market as market_service


def _session() -> Session:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)()


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("1,234.50", 1234.5),
        ("812,5", 812.5),
        ("1234.50", 1234.5),
    ],
)
def test_parse_decimal_number_handles_thousands_and_decimal_commas(raw: str, expected: float) -> None:
    assert market_service._parse_decimal_number(raw) == pytest.approx(expected)


@pytest.mark.parametrize(
    ("html", "expected"),
    [
        ('<div data-test="instrument-price-last">1,234.50</div>', 1234.5),
        ('<script>{"last": "812,5"}</script>', 812.5),
        ('<script>{"last_price": "1,234.50"}</script>', 1234.5),
        ('<td class="last_last">812,5</td>', 812.5),
    ],
)
def test_parse_ara_rotterdam_quote_matches_each_price_pattern(html: str, expected: float) -> None:
    value, observed = market_service._parse_ara_rotterdam_quote(html)

    assert value == pytest.approx(expected)
    assert observed is None


@pytest.mark.parametrize(
    ("timestamp", "expected"),
    [
        ("1789430400", datetime(2026, 9, 15, tzinfo=UTC)),
        ("1789430400123", datetime(2026, 9, 15, tzinfo=UTC)),
    ],
)
def test_parse_ara_rotterdam_quote_converts_seconds_and_milliseconds_to_utc(
    timestamp: str,
    expected: datetime,
) -> None:
    html = f'<div data-test="instrument-price-last">812,5</div><script>{{"last_timestamp": {timestamp}}}</script>'

    value, observed = market_service._parse_ara_rotterdam_quote(html)

    assert value == 812.5
    assert observed == expected
    assert observed.date() == datetime(2026, 9, 15, tzinfo=UTC).date()


@pytest.mark.parametrize(
    "html",
    [
        '<html><body><div class="quote-panel"><span>New layout</span></div></body></html>',
        "<html><body><h1>Verify you are human</h1><p>Complete the captcha to continue.</p></body></html>",
        "",
        "   \n\t ",
    ],
)
def test_parse_ara_rotterdam_quote_raises_on_redesign_captcha_or_empty_page(html: str) -> None:
    with pytest.raises(ValueError, match="ARA/Rotterdam jet quote not found"):
        market_service._parse_ara_rotterdam_quote(html)


@pytest.mark.parametrize(
    "html",
    [
        "<html><body><div>redesigned page without a quote node</div></body></html>",
        "<html><body>captcha required</body></html>",
        "",
    ],
)
def test_rotterdam_ingest_marks_error_missing_and_never_seed(
    monkeypatch: pytest.MonkeyPatch,
    html: str,
) -> None:
    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: html)
    details: dict[str, object] = {"sources": {}}
    seed_by_key = {item["metric_key"]: float(item["value"]) for item in market_service.DEFAULT_MARKET_METRICS}

    result = market_service._ingest_rotterdam_jet_fuel_value(details, seed_by_key=seed_by_key)

    detail = details["sources"]["rotterdam_jet_fuel"]
    assert result is None
    assert detail["source"] == "rotterdam-jet-direct"
    assert detail["status"] == "error"
    assert detail["quality"] == "missing"
    assert detail.get("value") is None
    assert detail.get("value") != seed_by_key["rotterdam_jet_fuel_usd_per_l"]


def test_jet_eu_ingest_returns_missing_none_when_ara_page_fails_without_brent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        market_service,
        "_fetch_text",
        lambda url, timeout_s=None: "<html><body>Verify you are human. captcha</body></html>",
    )
    details: dict[str, object] = {"sources": {}}
    seed_by_key = {item["metric_key"]: float(item["value"]) for item in market_service.DEFAULT_MARKET_METRICS}

    result = market_service._ingest_jet_eu_market_value(
        details,
        brent_value=None,
        seed_by_key=seed_by_key,
    )

    detail = details["sources"]["jet_eu_proxy"]
    assert result is None
    assert detail["status"] == "missing"
    assert detail["quality"] == "missing"
    assert detail.get("value") is None
    assert detail.get("value") != seed_by_key["jet_eu_proxy_usd_per_l"]


def test_ara_price_without_date_keeps_observed_at_none_and_never_becomes_live(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    html = '<div data-test="instrument-price-last">812,5</div>'
    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: html)
    seed_by_key = {item["metric_key"]: float(item["value"]) for item in market_service.DEFAULT_MARKET_METRICS}
    expected_value = round(
        market_service._to_usd_per_l_from_usd_per_metric_ton(812.5),
        3,
    )

    rott_details: dict[str, object] = {"sources": {}}
    rott_value = market_service._ingest_rotterdam_jet_fuel_value(rott_details, seed_by_key=seed_by_key)
    rott_detail = rott_details["sources"]["rotterdam_jet_fuel"]
    assert rott_value == expected_value
    assert rott_detail["status"] == "ok"
    assert rott_detail["observed_at"] is None
    assert rott_detail["published_at"] is None

    eu_details: dict[str, object] = {"sources": {}}
    eu_value = market_service._ingest_jet_eu_market_value(
        eu_details,
        brent_value=None,
        seed_by_key=seed_by_key,
    )
    eu_detail = eu_details["sources"]["jet_eu_proxy"]
    assert eu_value == expected_value
    assert eu_detail["status"] == "ok"
    assert eu_detail["observed_at"] is None
    assert eu_detail["published_at"] is None

    now = datetime.now(UTC)
    with _session() as db:
        _values, published = market_service._apply_public_quote_policy(
            db,
            {
                "brent": {"source": "eia", "status": "error", "quality": "missing"},
                "rotterdam_jet_fuel": rott_detail,
                "jet_eu_proxy": eu_detail,
            },
            now=now,
        )

    for key in ("rotterdam_jet_fuel", "jet_eu_proxy"):
        result = published[key]
        assert result["status"] != "live"
        assert result["status"] == "missing"
        assert result["value"] is None
        assert result["as_of"] is None


@pytest.mark.parametrize("html", ['<div data-test="instrument-price-last">NaN</div>', '<script>{"last": "NaN"}</script>'])
def test_ara_nan_price_is_rejected_not_an_ok_quote(
    monkeypatch: pytest.MonkeyPatch,
    html: str,
) -> None:
    with pytest.raises(ValueError, match="ARA/Rotterdam jet quote not found"):
        market_service._parse_ara_rotterdam_quote(html)

    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: html)
    details: dict[str, object] = {"sources": {}}
    seed_by_key = {item["metric_key"]: float(item["value"]) for item in market_service.DEFAULT_MARKET_METRICS}

    result = market_service._ingest_rotterdam_jet_fuel_value(details, seed_by_key=seed_by_key)

    detail = details["sources"]["rotterdam_jet_fuel"]
    assert result is None
    assert detail["status"] == "error"
    assert detail["quality"] == "missing"


def test_zero_price_is_never_a_status_ok_quote(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    html = '<div data-test="instrument-price-last">0</div><script>{"last_timestamp": 1789430400}</script>'
    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: html)
    seed_by_key = {item["metric_key"]: float(item["value"]) for item in market_service.DEFAULT_MARKET_METRICS}

    rott_details: dict[str, object] = {"sources": {}}
    rott_result = market_service._ingest_rotterdam_jet_fuel_value(rott_details, seed_by_key=seed_by_key)
    rott_detail = rott_details["sources"]["rotterdam_jet_fuel"]
    assert rott_result is None
    assert rott_detail["source"] == "rotterdam-jet-direct"
    assert rott_detail["status"] == "error"
    assert rott_detail["quality"] == "missing"
    assert rott_detail.get("value") is None
    assert rott_detail.get("observed_at") is None
    assert "not found" in rott_detail["error"]

    eu_details: dict[str, object] = {"sources": {}}
    eu_result = market_service._ingest_jet_eu_market_value(
        eu_details,
        brent_value=100.0,
        seed_by_key=seed_by_key,
    )
    eu_detail = eu_details["sources"]["jet_eu_proxy"]
    expected = round(
        market_service._derive_jet_eu_proxy_usd_per_l_from_brent(100.0, None),
        3,
    )
    assert eu_result == expected
    assert eu_detail["value"] == expected
    assert eu_detail["status"] == "estimated"
    assert eu_detail["source"] == "brent-derived"
    assert eu_detail["quality"] == "derived"
    assert eu_detail.get("observed_at") is None
    assert eu_detail["fallback_used"] is True
    assert "not found" in eu_detail["primary_error"]


@pytest.mark.parametrize(
    ("jet_payload", "brent_payload"),
    [
        (RuntimeError("jet down"), "DATE,VALUE\n2026-09-11,120.0\n"),
        ("DATE,VALUE\n2026-09-11,4.5\n", RuntimeError("brent down")),
        ("DATE,VALUE\n", "DATE,VALUE\n2026-09-11,120.0\n"),
        ("DATE,VALUE\n2026-09-11,4.5\n", "DATE,VALUE\n"),
        ("DATE,VALUE\n2026-09-11,4.5\n", "DATE,VALUE\n2026-09-12,120.0\n"),
    ],
)
def test_ingest_jet_brent_ratio_returns_none_when_fred_inputs_unavailable(
    monkeypatch: pytest.MonkeyPatch,
    jet_payload: object,
    brent_payload: object,
) -> None:
    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        payload = jet_payload if "DJFUELUSGULF" in url else brent_payload
        if isinstance(payload, Exception):
            raise payload
        return str(payload)

    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)

    assert market_service._ingest_jet_brent_ratio() is None


def test_jet_eu_proxy_without_ratio_is_estimated_with_fixed_1_20(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail_fetch_text(url: str, timeout_s: float | None = None) -> str:
        raise RuntimeError("ARA down")

    monkeypatch.setattr(market_service, "_fetch_text", fail_fetch_text)
    details: dict[str, object] = {"sources": {}}
    brent_value = 100.0
    expected = round(
        market_service._derive_jet_eu_proxy_usd_per_l_from_brent(brent_value, None),
        3,
    )

    result = market_service._ingest_jet_eu_market_value(
        details,
        brent_value=brent_value,
        seed_by_key={},
        jet_brent_ratio=None,
    )

    detail = details["sources"]["jet_eu_proxy"]
    assert result == expected
    assert detail["status"] == "estimated"
    assert detail["quality"] == "derived"
    assert detail["source"] == "brent-derived"
    assert "1.20" in detail["method"]
    assert detail["jet_brent_ratio"] is None
    assert detail["jet_brent_ratio_observed_at"] is None

    now = datetime.now(UTC)
    with _session() as db:
        _values, published = market_service._apply_public_quote_policy(
            db,
            {
                "brent": {
                    "source": "eia",
                    "status": "ok",
                    "quality": "observed",
                    "value": brent_value,
                    "observed_at": now.isoformat(),
                },
                "jet_eu_proxy": detail,
            },
            now=now,
        )

    published_detail = published["jet_eu_proxy"]
    assert published_detail["status"] == "estimated"
    assert published_detail["value"] == expected
    assert "1.20" in published_detail["method"]
    assert published_detail.get("jet_brent_ratio") is None


def test_jet_eu_proxy_with_same_day_ratio_writes_ratio_observed_at(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail_fetch_text(url: str, timeout_s: float | None = None) -> str:
        raise RuntimeError("ARA down")

    monkeypatch.setattr(market_service, "_fetch_text", fail_fetch_text)
    details: dict[str, object] = {"sources": {}}
    ratio = 1.51
    ratio_day = (datetime.now(UTC) - timedelta(days=2)).replace(hour=0, minute=0, second=0, microsecond=0)
    expected_ratio_at = market_service.isoformat_z(ratio_day)
    brent_value = 100.0
    expected = round(
        market_service._derive_jet_eu_proxy_usd_per_l_from_brent(brent_value, ratio),
        3,
    )

    result = market_service._ingest_jet_eu_market_value(
        details,
        brent_value=brent_value,
        seed_by_key={},
        jet_brent_ratio=(ratio, ratio_day),
    )

    detail = details["sources"]["jet_eu_proxy"]
    assert result == expected
    assert detail["status"] == "estimated"
    assert detail["jet_brent_ratio"] == pytest.approx(ratio)
    assert detail["jet_brent_ratio_observed_at"] == expected_ratio_at
    assert "1.510" in detail["method"]
    assert ratio_day.date().isoformat() in detail["method"]

    now = datetime.now(UTC)
    with _session() as db:
        sources = {
            "brent": {
                "source": "eia",
                "status": "ok",
                "quality": "observed",
                "value": brent_value,
                "observed_at": now.isoformat(),
            },
            "jet_eu_proxy": detail,
        }
        _values, published = market_service._apply_public_quote_policy(db, sources, now=now)
        _values, republished = market_service._apply_public_quote_policy(db, published, now=now)

    for output in (published, republished):
        proxy = output["jet_eu_proxy"]
        assert proxy["status"] == "estimated"
        assert proxy["value"] == expected
        assert proxy["jet_brent_ratio"] == pytest.approx(ratio)
        assert proxy["jet_brent_ratio_observed_at"] == expected_ratio_at


def test_e2e_ara_bad_brent_ok_estimates_both_and_follows_brent_date(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    brent_day = (datetime.now(UTC) - timedelta(days=1)).date()
    eia_date = f"{brent_day.month}/{brent_day.day}/{brent_day.strftime('%y')}"
    eia_html = f"""
    <table>
      <tr><td colspan="4"><b>Wholesale Spot Petroleum Prices, {eia_date} Close</b></td></tr>
      <tr><td class="s2">Brent</td><td class="d1">100.00</td></tr>
    </table>
    """

    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        if url == market_service.MARKET_SOURCE_URLS["brent_eia"]:
            return eia_html
        if url == market_service.MARKET_SOURCE_URLS["jet_ara_rotterdam"]:
            return "<html><body>Verify you are human. captcha</body></html>"
        raise RuntimeError(f"unavailable {url}")

    def fake_fetch_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError(f"unavailable {url}")

    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)
    monkeypatch.setattr(market_service, "_fetch_bytes", fake_fetch_bytes)

    expected = round(
        market_service._derive_jet_eu_proxy_usd_per_l_from_brent(100.0, None),
        3,
    )
    with _session() as db:
        market_service.refresh_market_snapshot_set(db)
        snapshot = market_service.build_market_snapshot_response(db)

    for detail_key, metric_key in (
        ("jet_eu_proxy", "jet_eu_proxy_usd_per_l"),
        ("rotterdam_jet_fuel", "rotterdam_jet_fuel_usd_per_l"),
    ):
        detail = snapshot.source_details[detail_key]
        assert detail.status == "estimated"
        assert detail.source == "brent-derived"
        assert detail.value == expected
        assert detail.observed_at is not None
        assert detail.observed_at.date() == brent_day
        assert "1.20" in str(detail.method)
        assert snapshot.values[metric_key] == expected


def test_e2e_ara_and_brent_bad_makes_both_missing_none(monkeypatch: pytest.MonkeyPatch) -> None:
    today = datetime.now(UTC).date().isoformat()
    jet_csv = f"observation_date,DJFUELUSGULF\n{today},4.0\n"

    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        if url == market_service.MARKET_SOURCE_URLS["jet_fred"]:
            return jet_csv
        if url in {
            market_service.MARKET_SOURCE_URLS["brent_eia"],
            market_service.MARKET_SOURCE_URLS["brent_fred"],
            market_service.MARKET_SOURCE_URLS["jet_ara_rotterdam"],
        }:
            raise RuntimeError("source down")
        raise RuntimeError(f"unavailable {url}")

    def fake_fetch_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError(f"unavailable {url}")

    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)
    monkeypatch.setattr(market_service, "_fetch_bytes", fake_fetch_bytes)

    with _session() as db:
        market_service.refresh_market_snapshot_set(db)
        snapshot = market_service.build_market_snapshot_response(db)

    assert snapshot.source_details["jet"].status == "live"
    for detail_key, metric_key in (
        ("jet_eu_proxy", "jet_eu_proxy_usd_per_l"),
        ("rotterdam_jet_fuel", "rotterdam_jet_fuel_usd_per_l"),
    ):
        detail = snapshot.source_details[detail_key]
        assert detail.status == "missing"
        assert detail.value is None
        assert snapshot.values[metric_key] is None
