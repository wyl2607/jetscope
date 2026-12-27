from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from app.schemas.analysis import (
    AirlineDecisionAssessment,
    AirlineDecisionProbabilities,
    PathwayCostBand,
    TippingPointAssessment,
)
from app.schemas.reserves import ReserveStressResponse
from app.services.analysis import dashboard_contracts as contracts
from app.services.analysis.fx import AnalysisFx


_FX = AnalysisFx(
    usd_per_eur=contracts.EUR_TO_USD,
    status="missing",
    basis="assumption",
    as_of=None,
    source="test fallback",
)


def _pathway(pathway_key: str, name: str, low: float, high: float) -> PathwayCostBand:
    return PathwayCostBand(
        pathway_key=pathway_key,
        name=name,
        min_usd_per_l=low,
        max_usd_per_l=high,
        midpoint_usd_per_l=(low + high) / 2.0,
        carbon_reduction_pct=70.0,
        maturity_level="test",
    )


def _stub_offtake_dominated_decision(monkeypatch, pathway: PathwayCostBand) -> dict:
    probabilities = AirlineDecisionProbabilities(
        raise_fares=0.10,
        cut_capacity=0.15,
        buy_spot_saf=0.20,
        sign_long_term_offtake=0.45,
        ground_routes=0.10,
    )
    seen_kwargs: dict = {}

    def fake_compute_airline_decision(**kwargs):
        seen_kwargs.update(kwargs)
        return AirlineDecisionAssessment(
            pathway=pathway,
            fossil_jet_usd_per_l=kwargs["fossil_jet_usd_per_l"],
            reserve_weeks=kwargs["reserve_weeks"],
            carbon_price_eur_per_t=kwargs["carbon_price_eur_per_t"],
            probabilities=probabilities,
            dominant_response="sign_long_term_offtake",
            reserve_signal="normal",
            saf_premium_pct=kwargs["saf_premium_pct"],
        )

    monkeypatch.setattr(contracts, "get_pathway_cost", lambda pathway_key, usd_per_eur=contracts.EUR_TO_USD: pathway)
    monkeypatch.setattr(contracts, "compute_airline_decision", fake_compute_airline_decision)
    monkeypatch.setattr(contracts, "utcnow", lambda: datetime(2030, 1, 1, tzinfo=UTC))
    return seen_kwargs


@pytest.mark.parametrize("payload", [{"quality": "seed"}, {"seed": True, "source": "seed-baseline"}])
def test_seed_eua_snapshot_never_becomes_a_dashboard_contract_default(monkeypatch, payload) -> None:
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from sqlalchemy.pool import StaticPool

    from app.db.base import Base
    from app.db.session import get_db
    from app.main import app
    from app.models.tables import MarketSnapshot

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    try:
        with Session(engine) as db:
            # Avoid application startup/background refresh; the only state is
            # this in-memory seed snapshot.
            client = TestClient(app)
            # Only the isolated database may be read by these requests.
            monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db)
            db.add(MarketSnapshot(
                source_key="seed-baseline",
                metric_key="eu_ets_price_eur_per_t",
                value=950.0,
                unit="EUR/tCO2",
                as_of=datetime.now(UTC),
                payload=payload,
            ))
            db.commit()

            snapshot = client.get("/v1/market/snapshot")
            assert snapshot.status_code == 200
            assert snapshot.json()["values"]["eu_ets_price_eur_per_t"] is None
            assert snapshot.json()["source_details"]["eu_ets"]["status"] == "missing"

            # These builders compute explicit scenario inputs, not snapshot defaults.
            # Omitting carbon means the route's zero-carbon scenario; it must not
            # silently substitute the stored 950 EUR/t seed.
            for carbon_query, expected_carbon in [({}, 0.0), ({"carbon_price_eur_per_t": 35.0}, 35.0)]:
                for path, extra in [
                    ("/v1/analysis/tipping-point", {}),
                    ("/v1/analysis/airline-decision", {"reserve_weeks": 3.0}),
                    ("/v1/pathways/compare", {}),
                ]:
                    response = client.get(path, params={"fossil_jet_usd_per_l": 1.3, **extra, **carbon_query})
                    assert response.status_code == 200
                    body = response.json()
                    assert body["inputs"]["carbon_price_eur_per_t"] == expected_carbon
                    assert body["inputs"]["fossil_jet_usd_per_l"] == 1.3
                    if path == "/v1/analysis/tipping-point":
                        assert body["effective_fossil_jet_usd_per_l"] == pytest.approx(
                            1.3 + expected_carbon * contracts.EUR_TO_USD * 0.0025, abs=1e-4
                        )
    finally:
        engine.dispose()


def test_tipping_point_response_orders_known_pathways_and_sets_advantaged_signal(monkeypatch) -> None:
    hefa = _pathway("hefa", "HEFA", 0.90, 0.95)
    ptl = _pathway("ptl", "Power-to-Liquid", 2.00, 2.20)
    unknown = _pathway("unknown", "Unknown", 0.50, 0.60)

    monkeypatch.setattr(contracts, "list_pathway_costs", lambda usd_per_eur=contracts.EUR_TO_USD: [ptl, unknown, hefa])
    monkeypatch.setattr(contracts, "latest_saf_market_reference", lambda: None)

    def fake_compute_tipping_point(**kwargs):
        pathway = {"hefa": hefa, "ptl": ptl}[kwargs["pathway_key"]]
        return TippingPointAssessment(
            pathway=pathway,
            fossil_jet_usd_per_l=kwargs["fossil_jet_usd_per_l"],
            carbon_price_eur_per_t=kwargs["carbon_price_eur_per_t"],
            subsidy_usd_per_l=kwargs["subsidy_usd_per_l"],
            blend_rate_pct=kwargs["blend_rate_pct"],
            carbon_credit_usd_per_l=0.0,
            effective_support_usd_per_l=0.0,
            net_saf_cost_usd_per_l=pathway.midpoint_usd_per_l,
            net_cost_spread_usd_per_l=pathway.midpoint_usd_per_l - kwargs["fossil_jet_usd_per_l"],
            spread_pct=0.0,
            status="inflection",
        )

    monkeypatch.setattr(contracts, "compute_tipping_point", fake_compute_tipping_point)
    generated_at = datetime(2030, 1, 2, 3, 4, 5, tzinfo=UTC)
    monkeypatch.setattr(contracts, "utcnow", lambda: generated_at)

    response = contracts.build_tipping_point_response(fx=_FX, 
        fossil_jet_usd_per_l=1.0,
        carbon_price_eur_per_t=0.0,
        subsidy_usd_per_l=0.0,
        blend_rate_pct=100.0,
    )

    assert response.generated_at == generated_at
    assert [row.pathway_key for row in response.pathways] == ["hefa", "ptl"]
    assert response.pathways[0].status == "competitive"
    assert response.pathways[0].spread_low_pct == pytest.approx(-10.0)
    assert response.signal == "saf_cost_advantaged"
    assert response.signal_basis == "production_cost"
    assert response.market_check is None


def test_market_reference_decides_the_headline_over_production_bands() -> None:
    # Production 2026-09-23 inputs: EU jet proxy 0.877 USD/L, EUA 85.53 EUR/t.
    # Production bands alone returned switch_window_opening (HEFA "inflection").
    response = contracts.build_tipping_point_response(fx=_FX, 
        fossil_jet_usd_per_l=0.877,
        carbon_price_eur_per_t=85.53,
        subsidy_usd_per_l=0.0,
        blend_rate_pct=0.0,
    )

    check = response.market_check
    assert check is not None
    assert check.reference_id == "easa-refueleu-atr-2026-avg-2025"
    assert check.saf_usd_per_l == pytest.approx(1925 / 1250 * 1.1435, abs=1e-4)
    assert check.fossil_with_ets_usd_per_l == pytest.approx(0.877 + 85.53 * 1.1435 * 0.0025, abs=1e-4)
    assert check.status == "premium"
    assert response.signal == "fossil_still_advantaged"
    assert response.signal_basis == "market_reference"
    assert {row.cost_basis for row in response.pathways} == {"production_cost"}


def test_airline_decision_response_uses_market_reference_for_hefa_and_production_cost_for_atj() -> None:
    fossil_jet_usd_per_l = 0.877
    carbon_price_eur_per_t = 85.53
    market_check = contracts._saf_market_check(fossil_jet_usd_per_l, carbon_price_eur_per_t)
    assert market_check is not None

    hefa = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=fossil_jet_usd_per_l,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=carbon_price_eur_per_t,
        pathway_key="hefa",
    )
    atj = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=fossil_jet_usd_per_l,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=carbon_price_eur_per_t,
        pathway_key="atj",
    )

    assert hefa.saf_premium_basis == "market_reference"
    assert hefa.saf_reference_period == market_check.period
    assert hefa.saf_premium_pct == market_check.premium_pct
    assert atj.saf_premium_basis == "production_cost"
    assert atj.saf_reference_period is None
    expected_atj_premium = round(
        contracts._premium_pct(
            contracts.get_pathway_cost("atj").min_usd_per_l,
            fossil_jet_usd_per_l + contracts.carbon_credit_usd_per_l(carbon_price_eur_per_t),
        ),
        2,
    )
    assert atj.saf_premium_pct == expected_atj_premium


@pytest.mark.parametrize(
    ("age_days", "expected_basis"),
    [(10, "market_reference"), (400, "market_reference"), (401, "production_cost")],
)
def test_airline_decision_response_expires_market_reference_after_400_days(
    monkeypatch, age_days: int, expected_basis: str
) -> None:
    reference = contracts.latest_saf_market_reference()
    assert reference is not None
    published_at = datetime.now(UTC).date() - timedelta(days=age_days)
    monkeypatch.setattr(
        contracts,
        "latest_saf_market_reference",
        lambda: replace(reference, published_at=published_at),
    )

    response = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=0.877,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=85.53,
        pathway_key="hefa",
    )

    assert response.saf_premium_basis == expected_basis
    if expected_basis == "market_reference":
        assert response.saf_reference_period == reference.period
    else:
        assert response.saf_reference_period is None


def test_airline_decision_applies_statutory_allowance_to_market_reference() -> None:
    kwargs = dict(
        fossil_jet_usd_per_l=0.877,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=85.53,
        pathway_key="hefa",
    )
    none = contracts.build_airline_decision_response(fx=_FX, **kwargs)
    statutory = contracts.build_airline_decision_response(fx=_FX, **kwargs, saf_allowance="statutory")

    assert none.saf_premium_basis == "market_reference"
    assert statutory.saf_premium_basis == "market_reference"
    assert statutory.saf_allowance_coverage_pct == 50.0
    assert statutory.saf_premium_pct < none.saf_premium_pct
    assert statutory.inputs.saf_allowance == "statutory"


def test_airline_decision_applies_statutory_allowance_to_production_cost() -> None:
    kwargs = dict(
        fossil_jet_usd_per_l=0.877,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=85.53,
        pathway_key="atj",
    )
    none = contracts.build_airline_decision_response(fx=_FX, **kwargs)
    statutory = contracts.build_airline_decision_response(fx=_FX, **kwargs, saf_allowance="statutory")

    assert none.saf_premium_basis == "production_cost"
    assert statutory.saf_premium_basis == "production_cost"
    assert statutory.saf_allowance_coverage_pct == 50.0
    assert statutory.saf_premium_pct < none.saf_premium_pct


def test_airline_decision_none_allowance_matches_the_default() -> None:
    kwargs = dict(
        fossil_jet_usd_per_l=0.877,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=85.53,
        pathway_key="atj",
    )
    default = contracts.build_airline_decision_response(fx=_FX, **kwargs)
    explicit_none = contracts.build_airline_decision_response(fx=_FX, **kwargs, saf_allowance="none")

    assert explicit_none.saf_premium_pct == default.saf_premium_pct
    assert explicit_none.saf_allowance_coverage_pct == 0.0


def test_airline_decision_allowance_is_zero_when_saf_already_cheaper() -> None:
    kwargs = dict(
        fossil_jet_usd_per_l=10.0,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=0.0,
        pathway_key="atj",
    )
    none = contracts.build_airline_decision_response(fx=_FX, **kwargs)
    statutory = contracts.build_airline_decision_response(fx=_FX, **kwargs, saf_allowance="statutory")

    assert statutory.saf_allowance_coverage_pct == 50.0
    assert statutory.saf_premium_pct == none.saf_premium_pct
    assert statutory.saf_premium_pct < 0.0


def test_airline_decision_response_normalizes_hefa_pathway_key() -> None:
    fossil_jet_usd_per_l = 0.877
    carbon_price_eur_per_t = 85.53
    market_check = contracts._saf_market_check(fossil_jet_usd_per_l, carbon_price_eur_per_t)
    assert market_check is not None

    normalized = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=fossil_jet_usd_per_l,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=carbon_price_eur_per_t,
        pathway_key="hefa",
    )
    uppercase = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=fossil_jet_usd_per_l,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=carbon_price_eur_per_t,
        pathway_key="HEFA",
    )

    assert uppercase.saf_premium_basis == "market_reference"
    assert uppercase.saf_premium_pct == normalized.saf_premium_pct
    assert uppercase.saf_premium_pct == market_check.premium_pct


def test_high_hefa_premium_blocks_switch_signal_even_when_offtake_dominates(monkeypatch) -> None:
    pathway = _pathway("hefa", "HEFA", 1.0, 1.5)
    probabilities = AirlineDecisionProbabilities(
        raise_fares=0.10,
        cut_capacity=0.15,
        buy_spot_saf=0.20,
        sign_long_term_offtake=0.45,
        ground_routes=0.10,
    )
    seen_pathway_keys: list[str] = []

    def fake_get_pathway_cost(pathway_key: str, usd_per_eur: float = contracts.EUR_TO_USD):
        seen_pathway_keys.append(pathway_key)
        return pathway

    def fake_compute_airline_decision(**kwargs):
        return AirlineDecisionAssessment(
            pathway=pathway,
            fossil_jet_usd_per_l=kwargs["fossil_jet_usd_per_l"],
            reserve_weeks=kwargs["reserve_weeks"],
            carbon_price_eur_per_t=kwargs["carbon_price_eur_per_t"],
            probabilities=probabilities,
            dominant_response="sign_long_term_offtake",
            reserve_signal="normal",
            saf_premium_pct=kwargs["saf_premium_pct"],
        )

    monkeypatch.setattr(contracts, "get_pathway_cost", fake_get_pathway_cost)
    monkeypatch.setattr(contracts, "compute_airline_decision", fake_compute_airline_decision)
    monkeypatch.setattr(contracts, "utcnow", lambda: datetime(2030, 1, 1, tzinfo=UTC))

    response = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=0.877,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=85.53,
        pathway_key="hefa",
    )

    assert seen_pathway_keys == ["hefa"]
    assert response.inputs.pathway_key == "hefa"
    assert response.inputs.reserve_weeks == pytest.approx(6.0)
    assert response.probabilities.sign_long_term_offtake == pytest.approx(0.45)
    assert response.saf_premium_basis == "market_reference"
    assert response.saf_reference_period is not None
    assert response.saf_premium_pct > 15.0
    assert response.signal == "incremental_adjustment"


def test_airline_decision_signal_uses_unrounded_premium_above_15pct(monkeypatch) -> None:
    pathway = _pathway("atj", "ATJ", 1.15004, 1.5)
    seen_kwargs = _stub_offtake_dominated_decision(monkeypatch, pathway)

    response = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=1.0,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=0.0,
        pathway_key="atj",
    )

    assert seen_kwargs["saf_premium_pct"] == pytest.approx(15.004)
    assert seen_kwargs["saf_premium_pct"] != 15.0
    assert response.signal != "switch_window_opening"
    assert response.saf_premium_pct == 15.0


def test_airline_decision_signal_uses_unrounded_premium_below_15pct(monkeypatch) -> None:
    pathway = _pathway("atj", "ATJ", 1.14996, 1.5)
    seen_kwargs = _stub_offtake_dominated_decision(monkeypatch, pathway)

    response = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=1.0,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=0.0,
        pathway_key="atj",
    )

    assert seen_kwargs["saf_premium_pct"] == pytest.approx(14.996)
    assert response.signal == "switch_window_opening"
    assert response.saf_premium_pct == 15.0


def test_airline_decision_switch_signal_is_inclusive_at_exact_15pct(monkeypatch) -> None:
    pathway = _pathway("atj", "ATJ", 1.15, 1.5)
    seen_kwargs = _stub_offtake_dominated_decision(monkeypatch, pathway)

    response = contracts.build_airline_decision_response(fx=_FX, 
        fossil_jet_usd_per_l=1.0,
        reserve_weeks=6.0,
        carbon_price_eur_per_t=0.0,
        pathway_key="atj",
    )

    assert seen_kwargs["saf_premium_pct"] == pytest.approx(15.0)
    assert response.signal == "switch_window_opening"
    assert response.saf_premium_pct == 15.0


def test_reserve_signal_response_maps_source_and_rounds_coverage_weeks(monkeypatch) -> None:
    observed_at = datetime(2031, 6, 7, 8, 9, 10, tzinfo=UTC)
    stress = ReserveStressResponse(
        region="eu",
        coverage_days=11,
        stress_level="critical",
        supply_gap_pct=37.5,
        source_type="official",
        confidence=0.91,
        observed_at=observed_at,
    )
    monkeypatch.setattr(contracts, "get_eu_reserve_stress", lambda db=None: stress)

    response = contracts.build_eu_reserve_signal_response(db=object())

    assert response.generated_at == observed_at
    assert response.coverage_weeks == pytest.approx(1.57)
    assert response.source_name == "IEA Oil Market Report"
    assert response.estimated_supply_gap_pct == pytest.approx(37.5)
    assert response.confidence_score == pytest.approx(0.91)


def test_pathway_comparison_response_attaches_sources_sweep_and_signal(monkeypatch) -> None:
    from app.services.analysis import pathway_costs, pathway_sources

    def fake_compare_pathways(**kwargs):
        return [
            {
                "pathway_key": "hefa",
                "name": "HEFA",
                "min_usd_per_l": 1.0,
                "max_usd_per_l": 1.5,
                "midpoint_usd_per_l": 1.25,
                "carbon_reduction_pct": 70.0,
                "maturity_level": "commercial",
                "effective_saf_cost_usd_per_l": 0.95,
                "gap_vs_fossil_usd_per_l": -0.05,
                "spread_pct": -5.0,
                "status": "below_fossil",
            },
            {
                "pathway_key": "atj",
                "name": "ATJ",
                "min_usd_per_l": 1.3,
                "max_usd_per_l": 1.7,
                "midpoint_usd_per_l": 1.5,
                "carbon_reduction_pct": 65.0,
                "maturity_level": "early_commercial",
                "effective_saf_cost_usd_per_l": 1.20,
                "gap_vs_fossil_usd_per_l": 0.20,
                "spread_pct": 20.0,
                "status": "inflection",
            },
        ]

    def fake_carbon_price_sweep(**kwargs):
        return [
            {
                "carbon_price_eur_per_t": 0.0,
                "pathways": [{"pathway_key": "hefa", "effective_saf_cost_usd_per_l": 0.95}],
            },
            {
                "carbon_price_eur_per_t": 50.0,
                "pathways": [{"pathway_key": "hefa", "effective_saf_cost_usd_per_l": 0.85}],
            },
        ]

    monkeypatch.setattr(pathway_costs, "compare_pathways", fake_compare_pathways)
    monkeypatch.setattr(pathway_costs, "carbon_price_sweep", fake_carbon_price_sweep)
    monkeypatch.setattr(
        pathway_sources,
        "get_pathway_source",
        lambda pathway_key: {
            "source_type": "manual",
            "confidence_score": 0.8,
            "cadence": "quarterly",
            "updated_at": "2030-01-01",
            "fallback_used": False,
        },
    )
    monkeypatch.setattr(contracts, "utcnow", lambda: datetime(2030, 1, 1, tzinfo=UTC))

    response = contracts.build_pathway_comparison_response(fx=_FX, 
        fossil_jet_usd_per_l=1.0,
        carbon_price_eur_per_t=10.0,
        carbon_sweep_min=0.0,
        carbon_sweep_max=50.0,
        carbon_sweep_step=50.0,
    )

    assert response.signal == "clear_leader"
    assert [row.pathway_key for row in response.rows] == ["hefa", "atj"]
    assert response.rows[0].source.source_type == "manual"
    assert [point.carbon_price_eur_per_t for point in response.carbon_sweep] == [0.0, 50.0]
    assert response.carbon_sweep[1].pathways[0].effective_saf_cost_usd_per_l == pytest.approx(0.85)


def _live_inputs(**kwargs):
    # Production 2026-09-23 16:30Z: EU jet proxy 1.092 USD/L, EUA 70 EUR/t.
    return contracts.build_tipping_point_response(fx=_FX, 
        fossil_jet_usd_per_l=1.092, carbon_price_eur_per_t=70.0, subsidy_usd_per_l=0.0, blend_rate_pct=0.0, **kwargs
    )


def test_saf_allowance_is_off_by_default_but_reports_the_statutory_what_if() -> None:
    response = _live_inputs()

    check = response.market_check
    assert response.inputs.saf_allowance == "none"
    assert check.allowance_coverage_pct == 0.0 and check.allowance_support_usd_per_l == 0.0
    gap = check.saf_usd_per_l - check.fossil_with_ets_usd_per_l
    assert check.premium_pct == pytest.approx(gap / check.fossil_with_ets_usd_per_l * 100, abs=0.01)
    # HEFA from UCO/tallow is not an Annex IX Part A advanced biofuel: 50 % of the gap.
    assert check.statutory_allowance_coverage_pct == 50.0
    assert check.statutory_allowance_premium_pct == pytest.approx(check.premium_pct / 2, abs=0.01)
    assert {row.allowance_coverage_pct for row in response.pathways} == {0.0}
    assert response.saf_allowance.reserve_allowances == 20_000_000
    assert response.saf_allowance.rates_pct == {
        "other": 50, "advanced_biofuel_or_renewable_hydrogen": 70, "rfnbo": 95, "remote_airport": 100,
    }
    assert response.saf_allowance.latest_allowances == 5_200_000


def test_statutory_allowance_covers_a_share_of_the_remaining_gap_per_pathway() -> None:
    baseline = _live_inputs()
    response = _live_inputs(saf_allowance="statutory")

    check = response.market_check
    base_gap = baseline.market_check.saf_usd_per_l - baseline.market_check.fossil_with_ets_usd_per_l
    assert check.allowance_coverage_pct == 50.0
    assert check.allowance_support_usd_per_l == pytest.approx(base_gap / 2, abs=1e-4)
    assert check.premium_pct == pytest.approx(baseline.market_check.premium_pct / 2, abs=0.01)
    # Still above the 15 % inflection band: the headline does not flip.
    assert check.status == "premium" and response.signal == "fossil_still_advantaged"

    rows = {row.pathway_key: row for row in response.pathways}
    base_rows = {row.pathway_key: row for row in baseline.pathways}
    fossil = response.effective_fossil_jet_usd_per_l
    expected = {"hefa": 50, "atj": 50, "ft": 70, "ptl": 95}
    for key, pct in expected.items():
        assert rows[key].allowance_coverage_pct == pct
        base_high = base_rows[key].net_cost_high_usd_per_l
        assert rows[key].net_cost_high_usd_per_l == pytest.approx(
            base_high - max(0.0, base_high - fossil) * pct / 100, abs=1e-4
        )
    assert rows["atj"].allowance_category_assumed and rows["ft"].allowance_category_assumed
    assert not rows["hefa"].allowance_category_assumed and not rows["ptl"].allowance_category_assumed


def test_remote_airport_allowance_closes_the_whole_gap() -> None:
    response = _live_inputs(saf_allowance="remote_airport")

    assert response.market_check.allowance_coverage_pct == 100.0
    assert response.market_check.premium_pct == pytest.approx(0.0, abs=0.01)
    assert all(row.net_cost_high_usd_per_l <= response.effective_fossil_jet_usd_per_l + 1e-4 for row in response.pathways)
    # Parity bought by the allowance is a switch window, never "SAF cheaper".
    assert response.market_check.status == "inflection"
    assert {row.status for row in response.pathways} == {"inflection"}
    assert response.signal == "switch_window_opening"
