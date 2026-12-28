from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.router import api_router
from app.db.session import get_db
from app.schemas.market import MarketSourceDetail
from app.services.analysis.fx import resolve_analysis_fx
from app.services.analysis.pathway_costs import (
    EUR_TO_USD,
    carbon_credit_usd_per_l,
    get_pathway_cost,
)

AS_OF = datetime(2026, 12, 24, 15, 0, tzinfo=timezone.utc)


@pytest.fixture
def client():
    app = FastAPI(title="analysis-fx-test")
    app.include_router(api_router, prefix="/v1")
    app.dependency_overrides[get_db] = lambda: object()
    return TestClient(app)


def _ecb_detail(*, status="live", value=1.0695, as_of=AS_OF, source="ecb"):
    return MarketSourceDetail(
        source=source,
        status=status,
        value=value,
        unit="USD/EUR",
        as_of=as_of,
        region="eu",
        market_scope="fx_reference",
        confidence_score=0.9,
    )


def _stub_ecb(monkeypatch: pytest.MonkeyPatch, detail) -> None:
    import app.services.market as market_service

    source_details = {} if detail is None else {"ecb": detail}
    monkeypatch.setattr(
        market_service,
        "build_market_snapshot_response",
        lambda db: SimpleNamespace(source_details=source_details),
    )


@pytest.mark.parametrize(
    ("status", "expected_basis"),
    [("live", "observed"), ("stale", "observed")],
)
def test_resolve_analysis_fx_uses_live_or_stale_ecb_detail(
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    expected_basis: str,
) -> None:
    detail = _ecb_detail(status=status, value=1.0695)
    _stub_ecb(monkeypatch, detail)

    fx = resolve_analysis_fx(object())

    assert fx.usd_per_eur == 1.0695
    assert fx.status == status
    assert fx.basis == expected_basis
    assert fx.as_of == AS_OF
    assert fx.source == "ecb"


@pytest.mark.parametrize(
    "detail",
    [
        None,
        _ecb_detail(status="missing", value=None, as_of=None, source="ecb"),
        _ecb_detail(status="live", value=0.0),
        _ecb_detail(status="live", value=-1.0),
        _ecb_detail(status="live", value=float("nan")),
    ],
)
def test_resolve_analysis_fx_falls_back_to_assumption(
    monkeypatch: pytest.MonkeyPatch,
    detail,
) -> None:
    _stub_ecb(monkeypatch, detail)

    fx = resolve_analysis_fx(object())

    assert fx.usd_per_eur == EUR_TO_USD
    assert fx.status == "missing"
    assert fx.basis == "assumption"
    assert fx.as_of is None
    assert "assumption" in fx.source.lower()
    assert "内置假设汇率" in fx.source


@pytest.mark.parametrize(
    ("status", "rate"),
    [("live", 1.0695), ("stale", 1.10)],
)
def test_four_endpoints_use_observed_ecb_rate_and_match_manual_math(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    status: str,
    rate: float,
) -> None:
    _stub_ecb(monkeypatch, _ecb_detail(status=status, value=rate))
    expected_fx = {
        "usd_per_eur": rate,
        "status": status,
        "basis": "observed",
        "source": "ecb",
    }

    # Tipping point: effective fossil, EASA pathway band, carbon credit and market reference.
    tip = client.get(
        "/v1/analysis/tipping-point",
        params={
            "fossil_jet_usd_per_l": 1.3,
            "carbon_price_eur_per_t": 95,
            "subsidy_usd_per_l": 0.15,
            "blend_rate_pct": 40,
        },
    )
    assert tip.status_code == 200
    tip_body = tip.json()
    assert {key: tip_body["fx"][key] for key in expected_fx} == expected_fx
    assert tip_body["fx"]["as_of"].startswith("2026-12-24T15:00:00")
    credit = carbon_credit_usd_per_l(95, rate)
    expected_effective = 1.3 + credit * (1 - 0.40)
    assert tip_body["effective_fossil_jet_usd_per_l"] == pytest.approx(expected_effective, abs=1e-4)
    hefa = get_pathway_cost("hefa", rate)
    support = (0.15 + credit) * 0.40
    hefa_row = next(row for row in tip_body["pathways"] if row["pathway_key"] == "hefa")
    assert hefa_row["net_cost_low_usd_per_l"] == pytest.approx(
        max(0.0001, hefa.min_usd_per_l - support), abs=1e-4
    )
    assert hefa_row["net_cost_high_usd_per_l"] == pytest.approx(
        max(0.0001, hefa.max_usd_per_l - support), abs=1e-4
    )
    market_check = tip_body["market_check"]
    assert market_check is not None
    assert market_check["saf_usd_per_l"] == pytest.approx(1925 / 1250 * rate, abs=1e-4)
    assert market_check["fossil_with_ets_usd_per_l"] == pytest.approx(1.3 + credit, abs=1e-4)

    # Airline decision: production-cost pathway min and fossil-with-ETS premium.
    decision = client.get(
        "/v1/analysis/airline-decision",
        params={
            "fossil_jet_usd_per_l": 1.3,
            "reserve_weeks": 3,
            "carbon_price_eur_per_t": 95,
            "pathway_key": "atj",
        },
    )
    assert decision.status_code == 200
    decision_body = decision.json()
    assert {key: decision_body["fx"][key] for key in expected_fx} == expected_fx
    atj = get_pathway_cost("atj", rate)
    fossil_with_ets = 1.3 + credit
    expected_premium = (atj.min_usd_per_l - fossil_with_ets) / fossil_with_ets * 100
    assert decision_body["saf_premium_basis"] == "production_cost"
    assert decision_body["saf_premium_pct"] == pytest.approx(round(expected_premium, 2), abs=1e-2)

    # Pathway comparison: row bands, effective cost and carbon sweep.
    comparison = client.get(
        "/v1/pathways/compare",
        params={
            "fossil_jet_usd_per_l": 1.0,
            "carbon_price_eur_per_t": 95,
            "subsidy_usd_per_l": 0.0,
            "blend_rate_pct": 100,
            "carbon_sweep_min": 0,
            "carbon_sweep_max": 50,
            "carbon_sweep_step": 50,
        },
    )
    assert comparison.status_code == 200
    comparison_body = comparison.json()
    assert {key: comparison_body["fx"][key] for key in expected_fx} == expected_fx
    hefa_comparison = next(row for row in comparison_body["rows"] if row["pathway_key"] == "hefa")
    assert hefa_comparison["midpoint_usd_per_l"] == pytest.approx(hefa.midpoint_usd_per_l)
    assert hefa_comparison["effective_saf_cost_usd_per_l"] == pytest.approx(
        hefa.midpoint_usd_per_l - credit, abs=1e-9
    )
    sweep_50 = next(point for point in comparison_body["carbon_sweep"] if point["carbon_price_eur_per_t"] == 50)
    sweep_hefa = next(entry for entry in sweep_50["pathways"] if entry["pathway_key"] == "hefa")
    assert sweep_hefa["effective_saf_cost_usd_per_l"] == pytest.approx(
        hefa.midpoint_usd_per_l - carbon_credit_usd_per_l(50, rate), abs=1e-9
    )

    # EU ETS pressure: carbon cost per litre.
    pressure = client.get(
        "/v1/policies/eu-ets-pressure",
        params={"fossil_jet_usd_per_l": 1.0, "eu_ets_min": 100, "eu_ets_max": 100, "eu_ets_step": 10},
    )
    assert pressure.status_code == 200
    pressure_body = pressure.json()
    assert {key: pressure_body["fx"][key] for key in expected_fx} == expected_fx
    expected_carbon_cost = 100 * rate * 0.0025
    point = pressure_body["points"][0]
    assert point["carbon_cost_usd_per_l"] == pytest.approx(expected_carbon_cost, abs=1e-9)
    assert point["effective_fossil_jet_usd_per_l"] == pytest.approx(1.0 + expected_carbon_cost, abs=1e-9)


@pytest.mark.parametrize(
    "detail",
    [
        None,
        _ecb_detail(status="missing", value=None, as_of=None, source="ecb"),
        _ecb_detail(status="error", value=None, as_of=None, source="ecb"),
    ],
)
def test_four_endpoints_fall_back_to_builtin_assumption_when_ecb_missing(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    detail,
) -> None:
    _stub_ecb(monkeypatch, detail)
    expected_fx = {
        "usd_per_eur": EUR_TO_USD,
        "status": "missing",
        "basis": "assumption",
        "as_of": None,
    }

    requests = [
        (
            "/v1/analysis/tipping-point",
            {"fossil_jet_usd_per_l": 1.3, "carbon_price_eur_per_t": 95, "blend_rate_pct": 40},
        ),
        (
            "/v1/analysis/airline-decision",
            {
                "fossil_jet_usd_per_l": 1.3,
                "reserve_weeks": 3,
                "carbon_price_eur_per_t": 95,
                "pathway_key": "atj",
            },
        ),
        (
            "/v1/pathways/compare",
            {
                "fossil_jet_usd_per_l": 1.0,
                "carbon_price_eur_per_t": 95,
                "blend_rate_pct": 100,
                "carbon_sweep_max": 50,
                "carbon_sweep_step": 50,
            },
        ),
        (
            "/v1/policies/eu-ets-pressure",
            {"fossil_jet_usd_per_l": 1.0, "eu_ets_min": 100, "eu_ets_max": 100, "eu_ets_step": 10},
        ),
    ]
    bodies = {}
    for path, params in requests:
        response = client.get(path, params=params)
        assert response.status_code == 200
        body = response.json()
        bodies[path] = body
        assert {key: body["fx"][key] for key in expected_fx} == expected_fx
        assert "内置假设汇率" in body["fx"]["source"]

    assert bodies["/v1/analysis/tipping-point"]["effective_fossil_jet_usd_per_l"] == pytest.approx(
        1.3 + 95 * EUR_TO_USD * 0.0025 * (1 - 0.40), abs=1e-4
    )
    assert bodies["/v1/policies/eu-ets-pressure"]["points"][0]["carbon_cost_usd_per_l"] == pytest.approx(
        100 * EUR_TO_USD * 0.0025, abs=1e-9
    )


def test_each_response_uses_one_fx_rate_for_every_eur_derived_number(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fetch(rate: float) -> dict[str, dict]:
        _stub_ecb(monkeypatch, _ecb_detail(status="live", value=rate))
        return {
            "tip": client.get(
                "/v1/analysis/tipping-point",
                params={
                    "fossil_jet_usd_per_l": 1.3,
                    "carbon_price_eur_per_t": 95,
                    "subsidy_usd_per_l": 0.15,
                    "blend_rate_pct": 40,
                },
            ).json(),
            "decision": client.get(
                "/v1/analysis/airline-decision",
                params={
                    "fossil_jet_usd_per_l": 1.3,
                    "reserve_weeks": 3,
                    "carbon_price_eur_per_t": 95,
                    "pathway_key": "atj",
                },
            ).json(),
            "compare": client.get(
                "/v1/pathways/compare",
                params={
                    "fossil_jet_usd_per_l": 1.0,
                    "carbon_price_eur_per_t": 95,
                    "blend_rate_pct": 100,
                    "carbon_sweep_min": 0,
                    "carbon_sweep_max": 50,
                    "carbon_sweep_step": 50,
                },
            ).json(),
            "ets": client.get(
                "/v1/policies/eu-ets-pressure",
                params={
                    "fossil_jet_usd_per_l": 1.0,
                    "eu_ets_min": 0,
                    "eu_ets_max": 100,
                    "eu_ets_step": 50,
                },
            ).json(),
        }

    low = fetch(1.0)
    high = fetch(1.1435)
    ratio = 1.1435

    # Fuel inputs do not move with FX.
    assert low["tip"]["inputs"] == high["tip"]["inputs"]
    assert low["decision"]["inputs"] == high["decision"]["inputs"]
    assert low["compare"]["inputs"] == high["compare"]["inputs"]
    assert low["ets"]["inputs"] == high["ets"]["inputs"]

    # Tipping point: effective fossil carbon add-on, every pathway row, market check.
    low_credit = carbon_credit_usd_per_l(95, 1.0)
    high_credit = carbon_credit_usd_per_l(95, 1.1435)
    assert low["tip"]["effective_fossil_jet_usd_per_l"] - 1.3 == pytest.approx(
        low_credit * 0.60, abs=1e-4
    )
    assert high["tip"]["effective_fossil_jet_usd_per_l"] - 1.3 == pytest.approx(
        high_credit * 0.60, abs=1e-4
    )
    assert (high["tip"]["effective_fossil_jet_usd_per_l"] - 1.3) == pytest.approx(
        (low["tip"]["effective_fossil_jet_usd_per_l"] - 1.3) * ratio, abs=1e-3
    )
    for low_row, high_row in zip(low["tip"]["pathways"], high["tip"]["pathways"]):
        key = low_row["pathway_key"]
        low_band = get_pathway_cost(key, 1.0)
        high_band = get_pathway_cost(key, 1.1435)
        assert low_row["net_cost_low_usd_per_l"] == pytest.approx(
            max(0.0001, low_band.min_usd_per_l - (0.15 + low_credit) * 0.40), abs=1e-4
        )
        assert high_row["net_cost_low_usd_per_l"] == pytest.approx(
            max(0.0001, high_band.min_usd_per_l - (0.15 + high_credit) * 0.40), abs=1e-4
        )
    assert low["tip"]["market_check"]["saf_usd_per_l"] / high["tip"]["market_check"]["saf_usd_per_l"] == pytest.approx(
        1.0 / ratio, rel=1e-3
    )
    assert low["tip"]["market_check"]["fossil_with_ets_usd_per_l"] == pytest.approx(1.3 + low_credit, abs=1e-4)
    assert high["tip"]["market_check"]["fossil_with_ets_usd_per_l"] == pytest.approx(1.3 + high_credit, abs=1e-4)

    # Airline decision premium uses the same fx-derived fossil-with-ETS and pathway band.
    atj_low = get_pathway_cost("atj", 1.0)
    atj_high = get_pathway_cost("atj", 1.1435)
    low_premium = (atj_low.min_usd_per_l - (1.3 + low_credit)) / (1.3 + low_credit) * 100
    high_premium = (atj_high.min_usd_per_l - (1.3 + high_credit)) / (1.3 + high_credit) * 100
    assert low["decision"]["saf_premium_pct"] == pytest.approx(round(low_premium, 2), abs=1e-2)
    assert high["decision"]["saf_premium_pct"] == pytest.approx(round(high_premium, 2), abs=1e-2)

    # Pathway compare: rows, midpoint bands and sweep all follow the same rate.
    for low_row, high_row in zip(low["compare"]["rows"], high["compare"]["rows"]):
        key = low_row["pathway_key"]
        assert low_row["midpoint_usd_per_l"] == pytest.approx(get_pathway_cost(key, 1.0).midpoint_usd_per_l)
        assert high_row["midpoint_usd_per_l"] == pytest.approx(get_pathway_cost(key, 1.1435).midpoint_usd_per_l)
        assert low_row["effective_saf_cost_usd_per_l"] == pytest.approx(
            get_pathway_cost(key, 1.0).midpoint_usd_per_l - low_credit
        )
        assert high_row["effective_saf_cost_usd_per_l"] == pytest.approx(
            get_pathway_cost(key, 1.1435).midpoint_usd_per_l - high_credit
        )
    for low_point, high_point in zip(low["compare"]["carbon_sweep"], high["compare"]["carbon_sweep"]):
        carbon = low_point["carbon_price_eur_per_t"]
        for low_entry, high_entry in zip(low_point["pathways"], high_point["pathways"]):
            key = low_entry["pathway_key"]
            assert low_entry["effective_saf_cost_usd_per_l"] == pytest.approx(
                get_pathway_cost(key, 1.0).midpoint_usd_per_l - carbon_credit_usd_per_l(carbon, 1.0)
            )
            assert high_entry["effective_saf_cost_usd_per_l"] == pytest.approx(
                get_pathway_cost(key, 1.1435).midpoint_usd_per_l - carbon_credit_usd_per_l(carbon, 1.1435)
            )

    # EU ETS pressure: every point scales its carbon cost by the one rate.
    for low_point, high_point in zip(low["ets"]["points"], high["ets"]["points"]):
        ets = low_point["eu_ets_eur_per_t"]
        low_cost = ets * 1.0 * 0.0025
        high_cost = ets * 1.1435 * 0.0025
        assert low_point["carbon_cost_usd_per_l"] == pytest.approx(low_cost, abs=1e-9)
        assert high_point["carbon_cost_usd_per_l"] == pytest.approx(high_cost, abs=1e-9)
        assert low_point["effective_fossil_jet_usd_per_l"] == pytest.approx(1.0 + low_cost, abs=1e-9)
        assert high_point["effective_fossil_jet_usd_per_l"] == pytest.approx(1.0 + high_cost, abs=1e-9)
