"""Analysis-side EUR/USD resolution from the market snapshot's ECB quote."""

from __future__ import annotations

import math
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

EUR_TO_USD_SOURCE_FALLBACK = (
    "内置假设汇率 / built-in assumption FX (EUR_TO_USD seed; ECB quote unavailable)"
)


class AnalysisFx(BaseModel):
    usd_per_eur: float = Field(gt=0)
    status: Literal["live", "stale", "missing"]
    basis: Literal["observed", "assumption"]
    as_of: datetime | None = None
    source: str


def build_market_snapshot_response(db):
    """Indirection keeps fx importable from schemas without an import cycle."""
    from app.services.market import build_market_snapshot_response as _build

    return _build(db)


def resolve_analysis_fx(db) -> AnalysisFx:
    from app.services.analysis.pathway_costs import EUR_TO_USD

    snapshot = build_market_snapshot_response(db)
    detail = snapshot.source_details.get("ecb")
    if detail is not None and detail.status in {"live", "stale"}:
        value = detail.value
        if (
            value is not None
            and not isinstance(value, bool)
            and math.isfinite(float(value))
            and float(value) > 0
        ):
            return AnalysisFx(
                usd_per_eur=float(value),
                status=detail.status,
                basis="observed",
                as_of=detail.as_of,
                source=detail.source,
            )
    return AnalysisFx(
        usd_per_eur=EUR_TO_USD,
        status="missing",
        basis="assumption",
        as_of=None,
        source=EUR_TO_USD_SOURCE_FALLBACK,
    )
