from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_db
from app.schemas.analysis import (
    AirlineDecisionResponse,
    CrisisBriefAction,
    CrisisBriefResearchPosture,
    CrisisBriefResponse,
    TippingEventResponse,
    TippingPointResponse,
)
from app.services.analysis.dashboard_contracts import (
    build_airline_decision_response,
    build_eu_reserve_signal_response,
    build_tipping_point_response,
)
from app.services.analysis.fx import resolve_analysis_fx
from app.services.analysis.pathway_costs import DEFAULT_ANALYSIS_PATHWAY_KEY, get_pathway_cost
from app.services.analysis.tipping_point import TippingPointEngine
from app.services.ai_research.signals import SignalRepository
from app.services.bootstrap import utcnow
from app.services.market import build_market_snapshot_response

router = APIRouter()
engine = TippingPointEngine()
signal_repository = SignalRepository()


@router.get("/tipping-point", response_model=TippingPointResponse)
def get_tipping_point_analysis(
    fossil_jet_usd_per_l: float = Query(..., gt=0, description="Current fossil jet fuel price in USD/L"),
    carbon_price_eur_per_t: float = Query(0.0, ge=0, description="Carbon price in EUR per metric ton"),
    subsidy_usd_per_l: float = Query(0.0, ge=0, description="Per-liter SAF subsidy in USD"),
    blend_rate_pct: float = Query(0.0, ge=0, le=100, description="Blend rate as percent of total fuel burn"),
    saf_allowance: Literal["none", "statutory", "remote_airport"] = Query(
        "none",
        description="EU ETS SAF allowances (Directive 2003/87/EC Art. 3c(6)): none, statutory per-pathway rate, or 100 % at remote airports",
    ),
    db: Session = Depends(get_db),
) -> TippingPointResponse:
    fx = resolve_analysis_fx(db)
    return build_tipping_point_response(
        fossil_jet_usd_per_l=fossil_jet_usd_per_l,
        carbon_price_eur_per_t=carbon_price_eur_per_t,
        subsidy_usd_per_l=subsidy_usd_per_l,
        blend_rate_pct=blend_rate_pct,
        saf_allowance=saf_allowance,
        fx=fx,
    )


@router.get("/airline-decision", response_model=AirlineDecisionResponse)
def get_airline_decision_analysis(
    fossil_jet_usd_per_l: float = Query(..., gt=0, description="Current fossil jet fuel price in USD/L"),
    reserve_weeks: float = Query(..., gt=0, description="Estimated reserve coverage in weeks"),
    carbon_price_eur_per_t: float = Query(0.0, ge=0, description="Carbon price in EUR per metric ton"),
    pathway_key: str = Query(DEFAULT_ANALYSIS_PATHWAY_KEY, description="SAF pathway key"),
    fare_pass_through_pct: float | None = Query(None, ge=0, le=1, description="Optional fare pass-through share (e.g. 0.60 LH Q2 2026)"),
    labor_cost_impact_eur_m: float | None = Query(None, ge=0, description="Optional labor/strike cost EUR m"),
    extra_fuel_cost_eur_m: float | None = Query(None, ge=0, description="Optional extra fuel cost EUR m (context)"),
    saf_allowance: Literal["none", "statutory", "remote_airport"] = Query(
        "none",
        description="EU ETS SAF allowances (Directive 2003/87/EC Art. 3c(6)): none, statutory per-pathway rate, or 100 % at remote airports",
    ),
    db: Session = Depends(get_db),
) -> AirlineDecisionResponse:
    fx = resolve_analysis_fx(db)
    try:
        pathway = get_pathway_cost(pathway_key)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown pathway_key: {pathway_key}") from exc

    if pathway.pathway_key == "fossil_jet_crisis":
        raise HTTPException(status_code=422, detail=f"Not a SAF pathway: {pathway_key}")

    return build_airline_decision_response(
        fossil_jet_usd_per_l=fossil_jet_usd_per_l,
        reserve_weeks=reserve_weeks,
        carbon_price_eur_per_t=carbon_price_eur_per_t,
        pathway_key=pathway_key,
        fare_pass_through_pct=fare_pass_through_pct,
        labor_cost_impact_eur_m=labor_cost_impact_eur_m,
        extra_fuel_cost_eur_m=extra_fuel_cost_eur_m,
        saf_allowance=saf_allowance,
        fx=fx,
    )


@router.get("/tipping-point/events", response_model=list[TippingEventResponse])
def list_tipping_point_events(
    since: datetime | None = Query(default=None, description="Filter events observed at or after this ISO8601 timestamp"),
    limit: int = Query(default=100, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[TippingEventResponse]:
    events = engine.fetch_events(db, since=since, limit=limit)
    return [
        TippingEventResponse(
            id=event.id,
            event_type=event.event_type,
            saf_pathway=event.saf_pathway,
            fossil_price_usd_per_l=float(event.fossil_price),
            saf_effective_cost_usd_per_l=float(event.saf_effective_price),
            gap_usd_per_l=float(event.gap_usd_per_litre),
            observed_at=event.timestamp,
            metadata=dict(event.metadata_ or {}),
        )
        for event in events
    ]


def _resolve_fossil_jet_usd_per_l(values: dict[str, float], source_details: dict | None = None) -> float:
    from app.services.market_quality import select_fossil_jet_benchmark

    selected = select_fossil_jet_benchmark(values, source_details or {})
    if selected["value"] is not None and selected["usable_for_signal"]:
        return float(selected["value"])
    raise ValueError("No usable fossil jet benchmark")


def _build_research_posture(db: Session) -> CrisisBriefResearchPosture:
    if not settings.ai_research_enabled:
        return CrisisBriefResearchPosture(status="disabled", signal_count=0)

    rows = signal_repository.list_recent(
        db=db,
        since=datetime.now(timezone.utc) - timedelta(days=30),
        limit=20,
    )
    if not rows:
        return CrisisBriefResearchPosture(status="empty", signal_count=0)

    top_signal = max(rows, key=lambda row: (float(row.confidence), row.published_at))
    latest_published_at = max(row.published_at for row in rows)
    return CrisisBriefResearchPosture(
        status="signal_backed",
        signal_count=len(rows),
        top_signal_title=top_signal.raw_title,
        top_signal_confidence=float(top_signal.confidence),
        latest_published_at=latest_published_at,
    )


def _crisis_actions() -> list[CrisisBriefAction]:
    return [
        CrisisBriefAction(
            id="review_sources",
            label="Review source evidence",
            href="/sources?filter=review",
            reason="Check fallback, proxy, degraded, and volatile rows before using crisis signals operationally.",
        ),
        CrisisBriefAction(
            id="open_report",
            label="Open tipping-point report",
            href="/reports/tipping-point-analysis",
            reason="Move from the brief into the longer source-backed SAF tipping-point evidence chain.",
        ),
        CrisisBriefAction(
            id="review_scenarios",
            label="Review scenarios",
            href="/scenarios",
            reason="Compare saved assumptions against current reserve stress and source confidence.",
        ),
    ]


@router.get("/crisis-brief", response_model=CrisisBriefResponse)
def get_crisis_brief(
    since: datetime | None = Query(default=None, description="Filter tipping events observed at or after this ISO8601 timestamp"),
    limit: int = Query(default=20, ge=1, le=50),
    db: Session = Depends(get_db),
) -> CrisisBriefResponse:
    market = build_market_snapshot_response(db)
    reserve = build_eu_reserve_signal_response(db=db)
    event_since = since or (datetime.now(timezone.utc) - timedelta(days=42))
    events = engine.fetch_events(db, since=event_since, limit=limit)

    try:
        fossil_jet = _resolve_fossil_jet_usd_per_l(
            market.values,
            {key: detail.model_dump() for key, detail in market.source_details.items()},
        )
    except ValueError:
        fossil_jet = None

    return CrisisBriefResponse(
        generated_at=utcnow(),
        market_generated_at=market.generated_at,
        fossil_jet_usd_per_l=fossil_jet,
        source_status=market.source_status,
        reserve=reserve,
        tipping_events=[
            TippingEventResponse(
                id=event.id,
                event_type=event.event_type,
                saf_pathway=event.saf_pathway,
                fossil_price_usd_per_l=float(event.fossil_price),
                saf_effective_cost_usd_per_l=float(event.saf_effective_price),
                gap_usd_per_l=float(event.gap_usd_per_litre),
                observed_at=event.timestamp,
                metadata=dict(event.metadata_ or {}),
            )
            for event in events
        ],
        research=_build_research_posture(db),
        actions=_crisis_actions(),
    )
