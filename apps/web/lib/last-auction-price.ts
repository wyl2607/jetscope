import type { MarketHistoryMetric } from '@/lib/product-read-model';

/** A historical auction is a scenario substitute, never a qualified live quote. */
export function selectLastAuctionPrice(points: MarketHistoryMetric['points'], now: number) {
  return (points ?? []).reduce<NonNullable<MarketHistoryMetric['points']>[number] | null>((latest, point) => {
    const time = Date.parse(point.as_of);
    if (point.quality !== 'observed' || point.source !== 'eex-eua-auction' ||
        !Number.isFinite(point.value) || point.value <= 0 || !Number.isFinite(time) || time > now) return latest;
    return !latest || time > Date.parse(latest.as_of) ? point : latest;
  }, null);
}
