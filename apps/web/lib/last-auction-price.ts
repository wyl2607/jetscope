import { fetchJson, type MarketHistory, type MarketHistoryMetric } from '@/lib/product-read-model';

/** A historical auction is a scenario substitute, never a qualified live quote. */
export function selectLastAuctionPrice(points: MarketHistoryMetric['points'], now: number) {
  return (points ?? []).reduce<NonNullable<MarketHistoryMetric['points']>[number] | null>((latest, point) => {
    const time = Date.parse(point.as_of);
    if (point.quality !== 'observed' || point.source !== 'eex-eua-auction' ||
        !Number.isFinite(point.value) || point.value <= 0 || !Number.isFinite(time) || time > now) return latest;
    return !latest || time > Date.parse(latest.as_of) ? point : latest;
  }, null);
}

/** Latest 90-day EEX auction, or null when history is unavailable or has no qualifying point. */
export async function loadLastAuctionPrice(now: number = Date.now()) {
  return fetchJson<MarketHistory>('/market/history?window_days=90')
    .then((history) => selectLastAuctionPrice(history.metrics.eu_ets_price_eur_per_t?.points, now))
    .catch(() => null);
}
