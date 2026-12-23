from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from app.db.base import Base
from app.models.tables import MarketRefreshRun, MarketSnapshot
from app.services import market as market_service
from app.services.market_quality import select_fossil_jet_benchmark


def test_germany_premium_is_missing_not_clamped_tax_ratio() -> None:
    details: dict[str, object] = {"sources": {}}
    seed_by_key = {item["metric_key"]: float(item["value"]) for item in market_service.DEFAULT_MARKET_METRICS}

    result = market_service._ingest_germany_premium(
        details,
        seed_by_key=seed_by_key,
        jet_eu_proxy_usd_per_l=0.913,
    )

    source = details["sources"]["germany_premium"]
    assert result is None
    assert source["status"] == "missing"
    assert source["quality"] == "missing"
    assert source.get("value") is None
    assert source["fallback_used"] is False
    assert "§27" in str(source["note"]) or "27" in str(source["note"])
    assert float(source.get("confidence_score", 1)) <= 0.3


def test_failed_seed_refresh_does_not_advance_observed_at() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    observed_at = datetime(2026, 9, 10, tzinfo=UTC)
    fetched_later = datetime(2026, 9, 14, 9, 45, tzinfo=UTC)

    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.88,
                unit="USD/L",
                as_of=observed_at,
                payload={"quality": "observed", "observed_at": observed_at.isoformat()},
            )
        )
        db.commit()
        persisted = market_service._persist_market_snapshot_set(
            db,
            {"rotterdam_jet_fuel_usd_per_l": 0.657},
            as_of=fetched_later,
            source_status="degraded",
            sources={
                "rotterdam_jet_fuel": {
                    "source": "rotterdam-jet-direct",
                    "status": "fallback",
                    "fallback_used": True,
                    "quality": "seed",
                    "value": 0.657,
                }
            },
            ingest="live-refresh",
            metric_meta={
                "rotterdam_jet_fuel_usd_per_l": {
                    "quality": "seed",
                    "observed_at": None,
                }
            },
        )
        rows = list(
            db.scalars(
                select(MarketSnapshot)
                .where(MarketSnapshot.metric_key == "rotterdam_jet_fuel_usd_per_l")
                .order_by(MarketSnapshot.as_of.asc())
            )
        )

    assert persisted == fetched_later
    assert len(rows) == 1
    assert rows[0].value == 0.88
    assert rows[0].as_of.replace(tzinfo=UTC) == observed_at


def test_snapshot_derived_uses_quality_aware_jet_not_seed_rotterdam() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    now = datetime(2026, 9, 14, 9, 45, tzinfo=UTC)

    with SessionLocal() as db:
        for item in market_service.DEFAULT_MARKET_METRICS:
            value = {
                "brent_usd_per_bbl": 120.98,
                "jet_usd_per_l": 0.64,
                "jet_eu_proxy_usd_per_l": 0.913,
                "rotterdam_jet_fuel_usd_per_l": 0.657,
                "carbon_proxy_usd_per_t": 91.91,
                "eu_ets_price_eur_per_t": 80.38,
                "germany_premium_pct": 8.0,
                "usd_per_eur": 1.1592,
            }.get(item["metric_key"], item["value"])
            db.add(
                MarketSnapshot(
                    source_key=item["source_key"],
                    metric_key=item["metric_key"],
                    value=float(value),
                    unit=item["unit"],
                    as_of=now if item["metric_key"] != "brent_usd_per_bbl" else datetime(2026, 9, 10, tzinfo=UTC),
                    payload={"quality": "seed" if "rotterdam" in item["metric_key"] or item["metric_key"] == "jet_usd_per_l" else "derived"},
                )
            )
        db.add(
            MarketRefreshRun(
                refreshed_at=now,
                source_status="degraded",
                ingest="live-refresh",
                sources={
                    "brent": {
                        "source": "eia",
                        "status": "ok",
                        "fallback_used": False,
                        "quality": "observed",
                        "value": 120.98,
                        "observed_at": datetime.now(UTC).isoformat(),
                    },
                    "jet": {"source": "fred", "status": "error", "fallback_used": True, "quality": "seed", "value": 0.64},
                    "jet_eu_proxy": {
                        "source": "brent-derived",
                        "status": "fallback",
                        "fallback_used": True,
                        "quality": "derived",
                        "value": 0.913,
                    },
                    "rotterdam_jet_fuel": {
                        "source": "rotterdam-jet-direct",
                        "status": "fallback",
                        "fallback_used": True,
                        "quality": "seed",
                        "value": 0.657,
                    },
                    "carbon": {"source": "cbam+ecb", "status": "fallback", "fallback_used": True, "quality": "seed"},
                    "eu_ets": {"source": "eex-eu-ets", "status": "fallback", "fallback_used": True, "quality": "seed"},
                    "germany_premium": {
                        "source": "airport-differential-pending",
                        "status": "missing",
                        "quality": "missing",
                        "value": None,
                    },
                    "ecb": {
                        "source": "ecb",
                        "status": "ok",
                        "fallback_used": False,
                        "quality": "observed",
                        "value": 1.1592,
                        "observed_at": datetime.now(UTC).isoformat(),
                    },
                },
            )
        )
        db.commit()
        snapshot = market_service.build_market_snapshot_response(db)

    selected = select_fossil_jet_benchmark(snapshot.values, snapshot.source_details)
    # Seed jet/Rotterdam numbers are not quotes. Brent is live, so Rotterdam is the
    # public Brent×1.20 estimate and outranks the US Gulf seed.
    assert snapshot.values.get("jet_usd_per_l") is None
    assert snapshot.values.get("germany_premium_pct") is None
    assert snapshot.source_details["rotterdam_jet_fuel"].status == "estimated"
    assert selected["metric_key"] == "rotterdam_jet_fuel_usd_per_l"
    assert snapshot.derived.get("jet_source") == "rotterdam_jet_fuel_usd_per_l"
    assert selected["quality"] == "derived"
    assert selected["value"] != 0.657
    generated = snapshot.generated_at
    if generated.tzinfo is None:
        generated = generated.replace(tzinfo=UTC)
    assert generated.tzinfo is not None
    brent_detail = snapshot.source_details["brent"]
    assert getattr(brent_detail, "observed_at", None) is not None or "observed_at" in brent_detail.model_dump()


def test_health_separates_task_success_from_quote_coverage() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    now = datetime.now(UTC)

    with SessionLocal() as db:
        for offset in range(3):
            db.add(
                MarketRefreshRun(
                    refreshed_at=now - timedelta(minutes=10 * offset),
                    source_status="degraded",
                    ingest="live-refresh",
                    sources={
                        "brent": {"status": "ok", "fallback_used": False, "quality": "observed"},
                        "jet": {"status": "fallback", "fallback_used": True, "quality": "seed"},
                    },
                )
            )
        db.commit()
        health = market_service.build_market_health_response(db)

    assert health.success_rate == 1.0
    assert getattr(health, "quote_coverage_rate", None) is not None
    assert health.quote_coverage_rate < 1.0
    # Task success is not enough: a seed jet quote is not live or stale.
    assert health.healthy is False
    assert any(reason.startswith("jet_") for reason in health.reasons)


def test_missing_quote_date_is_not_replaced_with_fetch_time() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    fetched_later = datetime(2026, 9, 14, 9, 45, tzinfo=UTC)

    with Session(engine) as db:
        persisted = market_service._persist_market_snapshot_set(
            db,
            {"rotterdam_jet_fuel_usd_per_l": 0.88},
            as_of=fetched_later,
            source_status="ok",
            sources={
                "rotterdam_jet_fuel": {
                    "source": "rotterdam-jet-direct",
                    "status": "ok",
                    "fallback_used": False,
                    "quality": "observed",
                    "value": 0.88,
                    "observed_at": None,
                }
            },
            ingest="live-refresh",
        )
        rows = list(db.scalars(select(MarketSnapshot)).all())

    assert persisted == fetched_later
    assert rows == []


def test_derived_quote_is_not_newer_than_its_inputs() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    quote_day = datetime(2026, 9, 10, tzinfo=UTC)
    fetched_later = datetime(2026, 9, 14, 9, 45, tzinfo=UTC)

    with Session(engine) as db:
        market_service._persist_market_snapshot_set(
            db,
            {"jet_eu_proxy_usd_per_l": 0.913, "brent_usd_per_bbl": 120.98},
            as_of=fetched_later,
            source_status="degraded",
            sources={
                "brent": {
                    "source": "eia",
                    "status": "ok",
                    "quality": "observed",
                    "value": 120.98,
                    "observed_at": quote_day.isoformat(),
                    "published_at": quote_day.isoformat(),
                },
                "jet_eu_proxy": {
                    "source": "brent-derived",
                    "status": "fallback",
                    "fallback_used": True,
                    "quality": "derived",
                    "value": 0.913,
                    "observed_at": quote_day.isoformat(),
                    "published_at": quote_day.isoformat(),
                    "input_observed_at": {"brent": quote_day.isoformat()},
                },
            },
            ingest="live-refresh",
        )
        jet = db.scalar(
            select(MarketSnapshot).where(MarketSnapshot.metric_key == "jet_eu_proxy_usd_per_l")
        )

    assert jet is not None
    as_of = jet.as_of.replace(tzinfo=UTC) if jet.as_of.tzinfo is None else jet.as_of
    assert as_of == quote_day
    assert as_of < fetched_later
    assert "2026-09-10" in str(jet.payload.get("observed_at"))


def test_duplicate_quote_does_not_insert_a_second_observation() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    quote_day = datetime(2026, 9, 10, tzinfo=UTC)

    with Session(engine) as db:
        for _ in range(2):
            market_service._persist_market_snapshot_set(
                db,
                {"rotterdam_jet_fuel_usd_per_l": 0.88},
                as_of=datetime(2026, 9, 14, 9, 45, tzinfo=UTC),
                source_status="ok",
                sources={
                    "rotterdam_jet_fuel": {
                        "source": "rotterdam-jet-direct",
                        "status": "ok",
                        "quality": "observed",
                        "value": 0.88,
                        "observed_at": quote_day.isoformat(),
                        "quote_kind": "futures",
                        "product_id": "ICE Jet CIF NWE Cargoes Future",
                    }
                },
                ingest="live-refresh",
            )
        rows = list(db.scalars(select(MarketSnapshot)).all())

    assert len(rows) == 1


def test_legacy_fetch_timestamp_does_not_outrank_newer_observed_quote() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.657,
                unit="USD/L",
                as_of=datetime(2026, 9, 14, 9, 45, tzinfo=UTC),
                payload={"refresh_run_id": "old-run"},
            )
        )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.91,
                unit="USD/L",
                as_of=datetime(2026, 9, 10, tzinfo=UTC),
                payload={
                    "quality": "observed",
                    "observed_at": "2026-09-10T00:00:00Z",
                    "quote_kind": "futures",
                    "product_id": "ICE Jet CIF NWE Cargoes Future",
                },
            )
        )
        db.commit()
        latest = market_service._latest_market_snapshots_by_metric(db)["rotterdam_jet_fuel_usd_per_l"]

    assert latest.value == pytest.approx(0.91)
    assert latest.payload.get("quality") == "observed"


def test_snapshot_generated_at_is_the_latest_refresh_not_a_row_date() -> None:
    # Production 2026-09-23: a legacy row stamped with its fetch time (09:15:44) and
    # an observed row stamped with its market date made the dashboard read 61m stale
    # right after the 10:16:49 refresh.
    refreshed_at = datetime(2026, 9, 23, 10, 16, 49, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="brent_eia",
                metric_key="brent_usd_per_bbl",
                value=116.15,
                unit="USD/bbl",
                as_of=datetime(2026, 9, 23, 9, 15, 44, tzinfo=UTC),
                payload={"refresh_run_id": "legacy-run"},
            )
        )
        db.add(
            MarketSnapshot(
                source_key="eu_ets",
                metric_key="eu_ets_price_eur_per_t",
                value=85.53,
                unit="EUR/t",
                as_of=datetime(2026, 9, 22, tzinfo=UTC),
                payload={"quality": "observed", "observed_at": "2026-09-22T00:00:00Z"},
            )
        )
        db.add(MarketRefreshRun(refreshed_at=refreshed_at, source_status="ok", ingest="live-refresh", sources={}))
        db.commit()
        snapshot = market_service.build_market_snapshot_response(db)

    assert snapshot.generated_at == refreshed_at


def test_history_never_publishes_placeholder_rows_as_latest() -> None:
    # Production 2026-09-23: /v1/market/history returned latest_value 0.64 / 80.38 / 8.0,
    # the seed constants, because it fell back to the last row of any quality.
    now = datetime.now(UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        for metric_key, source_key, value, unit, quality in (
            ("jet_usd_per_l", "jet_fred_proxy", 0.64, "USD/L", "missing"),
            ("eu_ets_price_eur_per_t", "eu_ets_eex", 80.38, "EUR/tCO2", "seed"),
            ("germany_premium_pct", "germany_premium", 8.0, "%", "unknown"),
        ):
            db.add(
                MarketSnapshot(
                    source_key=source_key,
                    metric_key=metric_key,
                    value=value,
                    unit=unit,
                    as_of=now - timedelta(hours=1),
                    payload={"quality": quality, "legacy": True},
                )
            )
        db.commit()
        history = market_service.build_market_history_response(db)

    for metric_key in ("jet_usd_per_l", "eu_ets_price_eur_per_t", "germany_premium_pct"):
        assert history.metrics[metric_key].latest_value is None
    assert [p.value for p in history.metrics["jet_usd_per_l"].points] == []
    assert [p.value for p in history.metrics["eu_ets_price_eur_per_t"].points] == []
    assert [p.quality for p in history.metrics["germany_premium_pct"].points] == ["unknown"]


def test_history_day_keeps_observed_quote_over_later_legacy_row() -> None:
    day = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="brent_eia",
                metric_key="brent_usd_per_bbl",
                value=116.15,
                unit="USD/bbl",
                as_of=day,
                payload={"quality": "observed", "observed_at": day.isoformat()},
            )
        )
        db.add(
            MarketSnapshot(
                source_key="brent_eia",
                metric_key="brent_usd_per_bbl",
                value=87.01,
                unit="USD/bbl",
                as_of=day + timedelta(hours=23),
                payload={"quality": "unknown", "legacy": True},
            )
        )
        db.commit()
        brent = market_service.build_market_history_response(db).metrics["brent_usd_per_bbl"]

    assert brent.latest_value == pytest.approx(116.15)
    assert [p.value for p in brent.points] == [pytest.approx(116.15)]


def test_history_does_not_mix_spot_and_futures_returns() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    now = datetime(2026, 9, 14, tzinfo=UTC)
    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="jet_ara_rotterdam_public",
                metric_key="jet_eu_proxy_usd_per_l",
                value=0.80,
                unit="USD/L",
                as_of=now - timedelta(days=7),
                payload={
                    "quality": "observed",
                    "quote_kind": "spot",
                    "product_id": "physical ARA",
                    "source": "ara-rotterdam-public",
                },
            )
        )
        db.add(
            MarketSnapshot(
                source_key="jet_ara_rotterdam_public",
                metric_key="jet_eu_proxy_usd_per_l",
                value=0.88,
                unit="USD/L",
                as_of=now,
                payload={
                    "quality": "observed",
                    "quote_kind": "futures",
                    "product_id": "ICE Jet CIF NWE Cargoes Future",
                    "source": "ara-rotterdam-public",
                },
            )
        )
        db.commit()
        history = market_service.build_market_history_response(db, window_days=30)

    metric = history.metrics["jet_eu_proxy_usd_per_l"]
    assert metric.change_pct_7d is None


def test_history_window_does_not_leak_latest_outside_range() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    inside = datetime(2026, 8, 1, tzinfo=UTC)
    outside = datetime(2026, 9, 14, tzinfo=UTC)
    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="brent_eia",
                metric_key="brent_usd_per_bbl",
                value=80.0,
                unit="USD/bbl",
                as_of=inside,
                payload={"quality": "observed", "quote_kind": "spot", "product_id": "EIA Brent"},
            )
        )
        db.add(
            MarketSnapshot(
                source_key="brent_eia",
                metric_key="brent_usd_per_bbl",
                value=120.0,
                unit="USD/bbl",
                as_of=outside,
                payload={"quality": "observed", "quote_kind": "spot", "product_id": "EIA Brent"},
            )
        )
        db.commit()
        history = market_service.build_market_history_response(
            db,
            start=datetime(2026, 7, 1, tzinfo=UTC),
            end=datetime(2026, 8, 31, tzinfo=UTC),
        )

    metric = history.metrics["brent_usd_per_bbl"]
    assert metric.latest_value == pytest.approx(80.0)
    assert metric.latest_as_of.replace(tzinfo=UTC) == inside
    assert all(point.as_of.replace(tzinfo=UTC) <= datetime(2026, 8, 31, tzinfo=UTC) for point in metric.points)


def test_seed_fx_and_eua_are_not_selected_as_live_cost_inputs() -> None:
    from app.services.market_quality import select_qualified_input

    fx = select_qualified_input(
        value=1.1435,
        detail={"quality": "seed", "source": "seed-baseline", "status": "seed"},
    )
    eua = select_qualified_input(
        value=80.38,
        detail={"quality": "seed", "source": "seed-baseline", "status": "seed"},
    )
    assert fx["usable_for_cost"] is False
    assert eua["usable_for_cost"] is False


def test_failed_ice_fetch_with_ice_identity_estimates_derived_rotterdam() -> None:
    now = datetime(2026, 9, 23, 10, 0, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    brent_value = 100.0
    expected = round(market_service._derive_jet_eu_proxy_usd_per_l_from_brent(brent_value, None), 3)
    sources = {
        "brent": {
            "source": "eia",
            "status": "ok",
            "quality": "observed",
            "value": brent_value,
            "observed_at": market_service.isoformat_z(now - timedelta(hours=1)),
        },
        "rotterdam_jet_fuel": {
            "source": "rotterdam-jet-direct",
            "status": "error",
            "quality": "missing",
            "region": "eu",
            "market_scope": "ice_jet_cif_nwe_futures",
            "lag_minutes": 240,
            "confidence_score": 0.82,
            "quote_kind": "futures",
            "product_id": "ICE Jet CIF NWE Cargoes Future",
            "raw_usd_per_metric_ton": 812.5,
            "published_at": market_service.isoformat_z(now - timedelta(hours=2)),
            "usd_per_t": 812.5,
            "error": "ICE page unavailable",
        },
    }

    with Session(engine) as db:
        values, published = market_service._apply_public_quote_policy(db, sources, now=now)

    detail = published["rotterdam_jet_fuel"]
    assert values["rotterdam_jet_fuel_usd_per_l"] == expected
    assert detail["status"] == "estimated"
    assert detail["source"] == "brent-derived"
    assert detail["region"] == "eu"
    assert detail["market_scope"] == "derived_proxy"
    assert detail["lag_minutes"] == 1440
    assert detail["confidence_score"] == pytest.approx(0.65)
    assert detail["quote_kind"] == "proxy"
    assert detail["product_id"] == "Brent-derived Rotterdam jet proxy"
    assert detail.get("cbam_eur") is None
    assert detail.get("raw_usd_per_metric_ton") is None
    assert detail.get("published_at") is None
    assert detail.get("usd_per_t") is None
    assert detail.get("error") == "ICE page unavailable"


def test_too_old_ara_quote_estimates_jet_eu_proxy_with_derived_identity() -> None:
    now = datetime(2026, 9, 23, 10, 0, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    brent_value = 100.0
    expected = round(market_service._derive_jet_eu_proxy_usd_per_l_from_brent(brent_value, None), 3)
    sources = {
        "brent": {
            "source": "eia",
            "status": "ok",
            "quality": "observed",
            "value": brent_value,
            "observed_at": market_service.isoformat_z(now - timedelta(hours=1)),
        },
        "jet_eu_proxy": {
            "source": "ara-rotterdam-public",
            "status": "ok",
            "quality": "observed",
            "value": 0.88,
            "observed_at": market_service.isoformat_z(now - timedelta(days=20)),
            "region": "eu",
            "market_scope": "ice_jet_cif_nwe_futures",
            "lag_minutes": 1440,
            "confidence_score": 0.76,
            "quote_kind": "futures",
            "product_id": "ICE Jet CIF NWE Cargoes Future",
            "raw_usd_per_metric_ton": 812.5,
        },
    }

    with Session(engine) as db:
        values, published = market_service._apply_public_quote_policy(db, sources, now=now)

    detail = published["jet_eu_proxy"]
    assert values["jet_eu_proxy_usd_per_l"] == expected
    assert detail["status"] == "estimated"
    assert detail["source"] == "brent-derived"
    assert detail["market_scope"] == "derived_proxy"
    assert detail["lag_minutes"] == 1440
    assert detail["confidence_score"] == pytest.approx(0.65)
    assert detail["quote_kind"] == "proxy"
    assert detail["product_id"] == "Brent-derived EU jet proxy"
    assert detail.get("raw_usd_per_metric_ton") is None
    assert detail.get("published_at") is None
    assert detail.get("usd_per_t") is None


def test_stale_cbam_base_with_live_eua_and_ecb_estimates_carbon_proxy_identity() -> None:
    now = datetime(2026, 9, 23, 10, 0, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    eu_ets_value = 80.0
    fx_value = 1.12
    sources = {
        "eu_ets": {
            "source": "eex-eua-auction",
            "status": "ok",
            "quality": "observed",
            "value": eu_ets_value,
            "raw_eur_per_t": eu_ets_value,
            "observed_at": market_service.isoformat_z(now - timedelta(hours=1)),
            "quote_kind": "auction",
            "product_id": "EEX EUA primary auction",
        },
        "ecb": {
            "source": "ecb",
            "status": "ok",
            "quality": "observed",
            "value": fx_value,
            "usd_per_eur": fx_value,
            "observed_at": market_service.isoformat_z(now - timedelta(hours=1)),
            "quote_kind": "reference",
            "product_id": "ECB EUR/USD reference",
        },
        "carbon": {
            "source": "cbam+ecb",
            "status": "ok",
            "quality": "observed",
            "value": round(75.36 * 1.10, 2),
            "observed_at": market_service.isoformat_z(now - timedelta(days=12)),
            "published_at": market_service.isoformat_z(now - timedelta(days=12)),
            "cbam_eur": 75.36,
            "usd_per_eur": 1.10,
            "quote_kind": "proxy",
            "product_id": "CBAM certificate proxy",
        },
    }

    with Session(engine) as db:
        values, published = market_service._apply_public_quote_policy(db, sources, now=now)

    detail = published["carbon"]
    assert values["carbon_proxy_usd_per_t"] == round(eu_ets_value * fx_value, 2)
    assert detail["status"] == "estimated"
    assert detail["source"] == "eua+ecb"
    assert detail["region"] == "eu"
    assert detail["market_scope"] == "carbon_ets_fx_converted"
    assert detail["lag_minutes"] == 1440
    assert detail["confidence_score"] == pytest.approx(0.7)
    assert detail["quote_kind"] == "proxy"
    assert detail["product_id"] == "EUA converted with ECB FX"
    assert detail.get("cbam_eur") is None
    assert detail.get("usd_per_eur") == pytest.approx(fx_value)
    assert detail.get("raw_eur_per_t") == pytest.approx(eu_ets_value)
    assert detail.get("published_at") is None
    assert detail.get("usd_per_t") is None


def test_persisted_estimated_rotterdam_republishes_with_derived_identity() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    now = datetime.now(UTC)
    brent_value = 100.0
    expected = round(market_service._derive_jet_eu_proxy_usd_per_l_from_brent(brent_value, None), 3)
    observed_at = now - timedelta(days=2)
    published_at = now - timedelta(days=2, hours=1)
    sources = {
        "brent": {
            "source": "eia",
            "status": "ok",
            "quality": "observed",
            "value": brent_value,
            "observed_at": market_service.isoformat_z(observed_at),
        },
        "rotterdam_jet_fuel": {
            "source": "brent-derived",
            "status": "estimated",
            "quality": "derived",
            "value": 0.657,
            "region": "eu",
            "market_scope": "ice_jet_cif_nwe_futures",
            "lag_minutes": 240,
            "confidence_score": 0.82,
            "quote_kind": "futures",
            "product_id": "ICE Jet CIF NWE Cargoes Future",
            "raw_usd_per_metric_ton": 812.5,
            "observed_at": market_service.isoformat_z(observed_at),
            "published_at": market_service.isoformat_z(published_at),
        },
    }

    with Session(engine) as db:
        db.add(
            MarketRefreshRun(
                refreshed_at=now,
                source_status="degraded",
                ingest="live-refresh",
                sources=sources,
            )
        )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.657,
                unit="USD/L",
                as_of=now,
                payload={
                    "quality": "derived",
                    "source": "brent-derived",
                    "observed_at": market_service.isoformat_z(observed_at),
                    "published_at": market_service.isoformat_z(published_at),
                    "quote_kind": "futures",
                    "product_id": "ICE Jet CIF NWE Cargoes Future",
                },
            )
        )
        db.commit()
        snapshot = market_service.build_market_snapshot_response(db)

    detail = snapshot.source_details["rotterdam_jet_fuel"]
    assert snapshot.values["rotterdam_jet_fuel_usd_per_l"] == expected
    assert detail.status == "estimated"
    assert detail.source == "brent-derived"
    assert detail.region == "eu"
    assert detail.market_scope == "derived_proxy"
    assert detail.lag_minutes == 1440
    assert detail.confidence_score == pytest.approx(0.65)
    assert detail.quote_kind == "proxy"
    assert detail.product_id == "Brent-derived Rotterdam jet proxy"
    assert detail.raw_usd_per_metric_ton is None
    assert detail.raw_eur_per_t is None
    assert detail.cbam_eur is None
    assert detail.usd_per_eur is None
    assert detail.usd_per_t is None
    assert detail.published_at is None
    assert detail.freshness == "stale"


def test_snapshot_live_ice_quote_keeps_identity_and_raw_value() -> None:
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    now = datetime.now(UTC)
    observed_at = now - timedelta(hours=1)
    raw_value = 812.5
    value = round(market_service._to_usd_per_l_from_usd_per_metric_ton(raw_value), 3)
    sources = {
        "rotterdam_jet_fuel": {
            "source": "rotterdam-jet-direct",
            "status": "ok",
            "quality": "observed",
            "value": value,
            "region": "eu",
            "market_scope": "ice_jet_cif_nwe_futures",
            "lag_minutes": 240,
            "confidence_score": 0.82,
            "quote_kind": "futures",
            "product_id": "ICE Jet CIF NWE Cargoes Future",
            "raw_usd_per_metric_ton": raw_value,
            "observed_at": market_service.isoformat_z(observed_at),
            "published_at": market_service.isoformat_z(observed_at),
        },
    }

    with Session(engine) as db:
        db.add(
            MarketRefreshRun(
                refreshed_at=now,
                source_status="ok",
                ingest="live-refresh",
                sources=sources,
            )
        )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=value,
                unit="USD/L",
                as_of=observed_at,
                payload={
                    "quality": "observed",
                    "source": "rotterdam-jet-direct",
                    "observed_at": market_service.isoformat_z(observed_at),
                    "published_at": market_service.isoformat_z(observed_at),
                    "quote_kind": "futures",
                    "product_id": "ICE Jet CIF NWE Cargoes Future",
                },
            )
        )
        db.commit()
        snapshot = market_service.build_market_snapshot_response(db)

    detail = snapshot.source_details["rotterdam_jet_fuel"]
    assert snapshot.values["rotterdam_jet_fuel_usd_per_l"] == value
    assert detail.status == "live"
    assert detail.market_scope == "ice_jet_cif_nwe_futures"
    assert detail.quote_kind == "futures"
    assert detail.product_id == "ICE Jet CIF NWE Cargoes Future"
    assert detail.raw_usd_per_metric_ton == pytest.approx(raw_value)


def test_successful_direct_ice_quote_keeps_ice_identity() -> None:
    now = datetime(2026, 9, 23, 10, 0, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    sources = {
        "rotterdam_jet_fuel": {
            "source": "rotterdam-jet-direct",
            "status": "ok",
            "quality": "observed",
            "value": round(market_service._to_usd_per_l_from_usd_per_metric_ton(812.5), 3),
            "observed_at": market_service.isoformat_z(now - timedelta(hours=1)),
            "quote_kind": "futures",
            "product_id": "ICE Jet CIF NWE Cargoes Future",
            "raw_usd_per_metric_ton": 812.5,
            "published_at": market_service.isoformat_z(now - timedelta(hours=1)),
        }
    }

    with Session(engine) as db:
        values, published = market_service._apply_public_quote_policy(db, sources, now=now)

    detail = published["rotterdam_jet_fuel"]
    assert values["rotterdam_jet_fuel_usd_per_l"] == detail["value"]
    assert detail["status"] == "live"
    assert detail["source"] == "rotterdam-jet-direct"
    assert detail["market_scope"] == "ice_jet_cif_nwe_futures"
    assert detail["lag_minutes"] == 240
    assert detail["confidence_score"] == pytest.approx(0.82)
    assert detail["quote_kind"] == "futures"
    assert detail["product_id"] == "ICE Jet CIF NWE Cargoes Future"
    assert detail["raw_usd_per_metric_ton"] == pytest.approx(812.5)


def test_resolve_fossil_jet_does_not_take_first_positive_after_reject() -> None:
    from app.api.routes.analysis import _resolve_fossil_jet_usd_per_l

    with pytest.raises(ValueError, match="usable"):
        _resolve_fossil_jet_usd_per_l(
            {
                "rotterdam_jet_fuel_usd_per_l": 0.657,
                "jet_eu_proxy_usd_per_l": 0.657,
                "jet_usd_per_l": 0.64,
            },
            {
                "rotterdam_jet_fuel": {"quality": "seed", "source": "seed-baseline", "status": "seed"},
                "jet_eu_proxy": {"quality": "seed", "source": "seed-baseline", "status": "seed"},
                "jet": {"quality": "seed", "source": "seed-baseline", "status": "seed"},
            },
        )


def test_history_treats_old_brent_derived_rotterdam_rows_as_the_proxy_series() -> None:
    latest = datetime(2026, 9, 14, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        for days_ago, value in ((1, 0.80), (7, 0.75), (31, 0.70)):
            db.add(
                MarketSnapshot(
                    source_key="rotterdam_jet_fuel",
                    metric_key="rotterdam_jet_fuel_usd_per_l",
                    value=value,
                    unit="USD/L",
                    as_of=latest - timedelta(days=days_ago),
                    payload={
                        "quality": "derived",
                        "source": "brent-derived",
                        "quote_kind": "futures",
                        "product_id": "ICE Jet CIF NWE Cargoes Future",
                    },
                )
            )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.82,
                unit="USD/L",
                as_of=latest,
                payload={
                    "quality": "derived",
                    "source": "brent-derived",
                    "quote_kind": "proxy",
                    "product_id": "Brent-derived Rotterdam jet proxy",
                },
            )
        )
        db.commit()
        history = market_service.build_market_history_response(
            db,
            window_days=60,
            start=latest - timedelta(days=40),
            end=latest + timedelta(days=1),
        )

    metric = history.metrics["rotterdam_jet_fuel_usd_per_l"]
    assert metric.change_pct_1d == pytest.approx(2.5)
    assert metric.change_pct_7d == pytest.approx(9.333)
    assert metric.change_pct_30d == pytest.approx(17.143)
    assert [p.value for p in metric.points] == [pytest.approx(0.70), pytest.approx(0.75), pytest.approx(0.80), pytest.approx(0.82)]
    assert all(p.quote_kind == "proxy" for p in metric.points)
    assert all(p.product_id == "Brent-derived Rotterdam jet proxy" for p in metric.points)


def test_history_does_not_use_ice_rows_as_baseline_for_brent_derived_rotterdam() -> None:
    latest = datetime(2026, 9, 14, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        for days_ago, value in ((1, 0.88), (7, 0.85)):
            db.add(
                MarketSnapshot(
                    source_key="rotterdam_jet_fuel",
                    metric_key="rotterdam_jet_fuel_usd_per_l",
                    value=value,
                    unit="USD/L",
                    as_of=latest - timedelta(days=days_ago),
                    payload={
                        "quality": "observed",
                        "source": "rotterdam-jet-direct",
                        "quote_kind": "futures",
                        "product_id": "ICE Jet CIF NWE Cargoes Future",
                    },
                )
            )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.82,
                unit="USD/L",
                as_of=latest,
                payload={
                    "quality": "derived",
                    "source": "brent-derived",
                    "quote_kind": "proxy",
                    "product_id": "Brent-derived Rotterdam jet proxy",
                },
            )
        )
        db.commit()
        history = market_service.build_market_history_response(
            db,
            window_days=60,
            start=latest - timedelta(days=40),
            end=latest + timedelta(days=1),
        )

    metric = history.metrics["rotterdam_jet_fuel_usd_per_l"]
    assert metric.change_pct_1d is None
    assert metric.change_pct_7d is None
    assert metric.change_pct_30d is None
    ice_points = [p for p in metric.points if p.value != pytest.approx(0.82)]
    assert len(ice_points) == 2
    assert all(p.quote_kind == "futures" for p in ice_points)
    assert all(p.product_id == "ICE Jet CIF NWE Cargoes Future" for p in ice_points)
    assert all(p.source == "rotterdam-jet-direct" for p in ice_points)
    latest_point = metric.points[-1]
    assert latest_point.quote_kind == "proxy"
    assert latest_point.product_id == "Brent-derived Rotterdam jet proxy"


def test_history_ice_only_rotterdam_still_computes_changes_and_keeps_ice_label() -> None:
    latest = datetime(2026, 9, 14, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        for days_ago, value in ((1, 0.88), (7, 0.85), (31, 0.80)):
            db.add(
                MarketSnapshot(
                    source_key="rotterdam_jet_fuel",
                    metric_key="rotterdam_jet_fuel_usd_per_l",
                    value=value,
                    unit="USD/L",
                    as_of=latest - timedelta(days=days_ago),
                    payload={
                        "quality": "observed",
                        "source": "rotterdam-jet-direct",
                        "quote_kind": "futures",
                        "product_id": "ICE Jet CIF NWE Cargoes Future",
                    },
                )
            )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.90,
                unit="USD/L",
                as_of=latest,
                payload={
                    "quality": "observed",
                    "source": "rotterdam-jet-direct",
                    "quote_kind": "futures",
                    "product_id": "ICE Jet CIF NWE Cargoes Future",
                },
            )
        )
        db.commit()
        history = market_service.build_market_history_response(
            db,
            window_days=60,
            start=latest - timedelta(days=40),
            end=latest + timedelta(days=1),
        )

    metric = history.metrics["rotterdam_jet_fuel_usd_per_l"]
    assert metric.change_pct_1d == pytest.approx(2.273)
    assert metric.change_pct_7d == pytest.approx(5.882)
    assert metric.change_pct_30d == pytest.approx(12.5)
    assert all(p.quote_kind == "futures" for p in metric.points)
    assert all(p.product_id == "ICE Jet CIF NWE Cargoes Future" for p in metric.points)
    assert all(p.source == "rotterdam-jet-direct" for p in metric.points)


def test_history_eu_jet_proxy_and_carbon_keep_their_labels_and_changes() -> None:
    latest = datetime(2026, 9, 14, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    with Session(engine) as db:
        for days_ago, jet_value, carbon_value in ((7, 0.80, 80.0), (1, 0.88, 90.0)):
            db.add(
                MarketSnapshot(
                    source_key="jet_ara_rotterdam_public",
                    metric_key="jet_eu_proxy_usd_per_l",
                    value=jet_value,
                    unit="USD/L",
                    as_of=latest - timedelta(days=days_ago),
                    payload={
                        "quality": "derived",
                        "source": "brent-derived",
                        "quote_kind": "proxy",
                        "product_id": "Brent-derived EU jet proxy",
                    },
                )
            )
            db.add(
                MarketSnapshot(
                    source_key="cbam_proxy",
                    metric_key="carbon_proxy_usd_per_t",
                    value=carbon_value,
                    unit="USD/tCO2",
                    as_of=latest - timedelta(days=days_ago),
                    payload={
                        "quality": "derived",
                        "source": "eua+ecb",
                        "quote_kind": "proxy",
                        "product_id": "EUA converted with ECB FX",
                    },
                )
            )
        db.add(
            MarketSnapshot(
                source_key="jet_ara_rotterdam_public",
                metric_key="jet_eu_proxy_usd_per_l",
                value=0.90,
                unit="USD/L",
                as_of=latest,
                payload={
                    "quality": "derived",
                    "source": "brent-derived",
                    "quote_kind": "proxy",
                    "product_id": "Brent-derived EU jet proxy",
                },
            )
        )
        db.add(
            MarketSnapshot(
                source_key="cbam_proxy",
                metric_key="carbon_proxy_usd_per_t",
                value=95.0,
                unit="USD/tCO2",
                as_of=latest,
                payload={
                    "quality": "derived",
                    "source": "eua+ecb",
                    "quote_kind": "proxy",
                    "product_id": "EUA converted with ECB FX",
                },
            )
        )
        db.commit()
        history = market_service.build_market_history_response(
            db,
            window_days=60,
            start=latest - timedelta(days=40),
            end=latest + timedelta(days=1),
        )

    jet = history.metrics["jet_eu_proxy_usd_per_l"]
    assert jet.change_pct_1d == pytest.approx(2.273)
    assert jet.change_pct_7d == pytest.approx(12.5)
    assert all(p.product_id == "Brent-derived EU jet proxy" for p in jet.points)
    assert all(p.quote_kind == "proxy" for p in jet.points)
    assert all(p.source == "brent-derived" for p in jet.points)

    carbon = history.metrics["carbon_proxy_usd_per_t"]
    assert carbon.change_pct_1d == pytest.approx(5.556)
    assert carbon.change_pct_7d == pytest.approx(18.75)
    assert all(p.product_id == "EUA converted with ECB FX" for p in carbon.points)
    assert all(p.quote_kind == "proxy" for p in carbon.points)
    assert all(p.source == "eua+ecb" for p in carbon.points)


def test_history_read_does_not_modify_stored_payloads() -> None:
    latest = datetime(2026, 9, 14, tzinfo=UTC)
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    old_payload = {
        "quality": "derived",
        "source": "brent-derived",
        "quote_kind": "futures",
        "product_id": "ICE Jet CIF NWE Cargoes Future",
    }
    new_payload = {
        "quality": "derived",
        "source": "brent-derived",
        "quote_kind": "proxy",
        "product_id": "Brent-derived Rotterdam jet proxy",
    }
    with Session(engine) as db:
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.80,
                unit="USD/L",
                as_of=latest - timedelta(days=1),
                payload=dict(old_payload),
            )
        )
        db.add(
            MarketSnapshot(
                source_key="rotterdam_jet_fuel",
                metric_key="rotterdam_jet_fuel_usd_per_l",
                value=0.82,
                unit="USD/L",
                as_of=latest,
                payload=dict(new_payload),
            )
        )
        db.commit()
        rows_query = (
            select(MarketSnapshot)
            .where(MarketSnapshot.metric_key == "rotterdam_jet_fuel_usd_per_l")
            .order_by(MarketSnapshot.as_of.asc())
        )
        before = [
            (row.as_of, row.value, row.source_key, dict(row.payload))
            for row in db.scalars(rows_query)
        ]
        market_service.build_market_history_response(
            db,
            window_days=60,
            start=latest - timedelta(days=40),
            end=latest + timedelta(days=1),
        )
        db.expire_all()
        after = [
            (row.as_of, row.value, row.source_key, dict(row.payload))
            for row in db.scalars(rows_query)
        ]

    assert after == before
    assert after[0][3]["quote_kind"] == "futures"
    assert after[0][3]["product_id"] == "ICE Jet CIF NWE Cargoes Future"
