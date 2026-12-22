from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.db.base import Base
from app.services import market as market_service

MONTHS = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)
ECB_URL = market_service.MARKET_SOURCE_URLS["ecb_eur_usd"]
CBAM_URL = market_service.MARKET_SOURCE_URLS["cbam_price"]


def _date_text(moment: datetime) -> str:
    return f"{moment.day} {MONTHS[moment.month - 1]} {moment.year}"


def _cbam_html(published_at: datetime, *, price: str = "75.36") -> str:
    return f"<html><body>CBAM certificates Q1 2026 {_date_text(published_at)} {price}</body></html>"


def _ecb_xml(*, rate: str = "1.10", day: datetime | None = None) -> str:
    time_attr = f' time="{day.date().isoformat()}"' if day is not None else ""
    return (
        f"<gesmes:Envelope><Cube{time_attr}>"
        f'<Cube currency="USD" rate="{rate}"/>'
        "</Cube></gesmes:Envelope>"
    )


def _install_sources(monkeypatch: pytest.MonkeyPatch, *, cbam_html: str, ecb_xml: str) -> None:
    def fake_fetch_text(url: str, timeout_s: float | None = None) -> str:
        if url == ECB_URL:
            return ecb_xml
        if url == CBAM_URL:
            return cbam_html
        raise RuntimeError(f"source unavailable: {url}")

    def fake_fetch_bytes(url: str, timeout_s: float | None = None) -> bytes:
        raise RuntimeError(f"source unavailable: {url}")

    monkeypatch.setattr(market_service, "_fetch_text", fake_fetch_text)
    monkeypatch.setattr(market_service, "_fetch_bytes", fake_fetch_bytes)


def _public_snapshot():
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        market_service.refresh_market_snapshot_set(db)
        return market_service.build_market_snapshot_response(db)


def test_cbam_old_publication_date_is_not_live(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(UTC)
    published_at = (now - timedelta(days=60)).replace(hour=0, minute=0, second=0, microsecond=0)
    _install_sources(
        monkeypatch,
        cbam_html=_cbam_html(published_at),
        ecb_xml=_ecb_xml(rate="1.10", day=now - timedelta(days=1)),
    )

    _values, _overall, details = market_service._ingest_live_market_values()
    raw_carbon = details["sources"]["carbon"]
    assert raw_carbon["source"] == "cbam+ecb"
    assert raw_carbon["status"] == "ok"
    assert raw_carbon["observed_at"] == market_service.isoformat_z(published_at)

    snapshot = _public_snapshot()
    carbon = snapshot.source_details["carbon"]
    assert carbon.status == "missing"
    assert carbon.value is None
    assert snapshot.values["carbon_proxy_usd_per_t"] is None


def test_cbam_fresh_publication_date_is_live(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(UTC)
    published_at = (now - timedelta(days=3)).replace(hour=0, minute=0, second=0, microsecond=0)
    _install_sources(
        monkeypatch,
        cbam_html=_cbam_html(published_at),
        ecb_xml=_ecb_xml(rate="1.10", day=now - timedelta(days=1)),
    )

    _values, _overall, details = market_service._ingest_live_market_values()
    raw_carbon = details["sources"]["carbon"]
    assert raw_carbon["observed_at"] == market_service.isoformat_z(published_at)

    snapshot = _public_snapshot()
    carbon = snapshot.source_details["carbon"]
    expected_value = round(75.36 * 1.10, 2)
    assert carbon.status == "live"
    assert carbon.source == "cbam+ecb"
    assert carbon.observed_at == published_at
    assert carbon.value == pytest.approx(expected_value)
    assert snapshot.values["carbon_proxy_usd_per_t"] == pytest.approx(expected_value)


def test_cbam_unparseable_publication_date_is_not_live(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(UTC)
    cbam_html = _cbam_html(now).replace(_date_text(now), "31 February 2026")
    _install_sources(
        monkeypatch,
        cbam_html=cbam_html,
        ecb_xml=_ecb_xml(rate="1.10", day=now - timedelta(days=1)),
    )

    _values, _overall, details = market_service._ingest_live_market_values()
    raw_carbon = details["sources"]["carbon"]
    assert raw_carbon["status"] == "ok"
    assert raw_carbon["observed_at"] is None

    snapshot = _public_snapshot()
    carbon = snapshot.source_details["carbon"]
    assert carbon.status != "live"
    assert carbon.value is None
    assert snapshot.values["carbon_proxy_usd_per_t"] is None


def test_cbam_redesigned_page_is_error_not_seed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        market_service,
        "_fetch_text",
        lambda url, timeout_s=None: "<html><body>CBAM certificates page redesigned</body></html>",
    )
    details: dict[str, object] = {"sources": {}}

    result = market_service._ingest_carbon_market_value(details, usd_per_eur=1.10)

    carbon = details["sources"]["carbon"]
    assert result is None
    assert carbon["source"] == "cbam+ecb"
    assert carbon["status"] == "error"
    assert carbon.get("value") is None
    assert carbon.get("value") != market_service.DEFAULT_CARBON_PROXY_USD_PER_T
    assert "CBAM certificate price not found" in str(carbon["error"])

    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        values, published = market_service._apply_public_quote_policy(db, details["sources"])
    assert values["carbon_proxy_usd_per_t"] is None
    assert published["carbon"]["status"] == "missing"
    assert published["carbon"]["value"] is None


@pytest.mark.parametrize(
    "xml_payload",
    (
        '<gesmes:Envelope><Cube time="2026-12-18"><Cube currency="GBP" rate="0.85"/></Cube></gesmes:Envelope>',
        '<gesmes:Envelope><Cube time="2026-12-18"><Cube currency="USD" rate="not-a-number"/></Cube></gesmes:Envelope>',
    ),
)
def test_ecb_invalid_payload_returns_error(
    monkeypatch: pytest.MonkeyPatch,
    xml_payload: str,
) -> None:
    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: xml_payload)
    details: dict[str, object] = {"sources": {}}

    rate = market_service._ingest_ecb_usd_per_eur(details)

    ecb = details["sources"]["ecb"]
    assert rate is None
    assert ecb["source"] == "ecb"
    assert ecb["status"] == "error"


def test_ecb_rate_without_time_has_no_observed_at(monkeypatch: pytest.MonkeyPatch) -> None:
    xml_payload = '<Cube currency="USD" rate="1.1025"/>'
    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: xml_payload)
    details: dict[str, object] = {"sources": {}}

    rate = market_service._ingest_ecb_usd_per_eur(details)

    ecb = details["sources"]["ecb"]
    assert rate == 1.1025
    assert ecb["status"] == "ok"
    assert ecb["observed_at"] is None
    assert market_service._parse_ecb_quote(xml_payload) == (1.1025, None)


def test_ecb_quote_parses_observed_date(monkeypatch: pytest.MonkeyPatch) -> None:
    xml_payload = '<Cube time="2026-12-18"><Cube currency="USD" rate="1.1234"/></Cube>'
    observed = datetime(2026, 12, 18, tzinfo=UTC)
    monkeypatch.setattr(market_service, "_fetch_text", lambda url, timeout_s=None: xml_payload)
    details: dict[str, object] = {"sources": {}}

    rate = market_service._ingest_ecb_usd_per_eur(details)

    ecb = details["sources"]["ecb"]
    assert market_service._parse_ecb_quote(xml_payload) == (1.1234, observed)
    assert rate == 1.1234
    assert ecb["status"] == "ok"
    assert ecb["observed_at"] == "2026-12-18T00:00:00Z"


def test_carbon_prefers_eua_plus_ecb_and_uses_earliest_input_date(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail_fetch_text(url: str, timeout_s: float | None = None) -> str:
        raise AssertionError(f"unexpected fetch: {url}")

    monkeypatch.setattr(market_service, "_fetch_text", fail_fetch_text)
    eua_observed = datetime(2026, 12, 10, tzinfo=UTC)
    ecb_observed = datetime(2026, 12, 12, tzinfo=UTC)
    details: dict[str, object] = {
        "sources": {
            "eu_ets": {"observed_at": market_service.isoformat_z(eua_observed)},
            "ecb": {"observed_at": market_service.isoformat_z(ecb_observed)},
        }
    }

    result = market_service._ingest_carbon_market_value(
        details,
        eu_ets_eur=80.0,
        usd_per_eur=1.10,
    )

    carbon = details["sources"]["carbon"]
    assert result == round(80.0 * 1.10, 2)
    assert carbon["source"] == "eua+ecb"
    assert carbon["status"] == "ok"
    assert carbon["observed_at"] == market_service.isoformat_z(eua_observed)
    assert carbon["input_observed_at"] == {
        "eu_ets": market_service.isoformat_z(eua_observed),
        "ecb": market_service.isoformat_z(ecb_observed),
    }
