import { describe, expect, it } from 'vitest';
import { selectLastAuctionPrice } from '@/lib/last-auction-price';

const now = Date.parse('2026-12-26T00:00:00Z');
const point = (as_of = '2026-12-14T00:00:00Z', value = 80.86) => ({ as_of, value, quality: 'observed', source: 'eex-eua-auction' });
describe('selectLastAuctionPrice', () => {
  it('selects by timestamp regardless of order', () => {
    expect(selectLastAuctionPrice([point(), point('2026-12-01'), point('2026-12-15', 81), point('2026-12-10')], now)).toEqual(point('2026-12-15', 81));
  });
  it.each([
    { ...point(), quality: 'estimated' }, { ...point(), source: 'other' },
    point('2026-12-27'), point('invalid'), point(undefined, NaN), point(undefined, Infinity), point(undefined, 0), point(undefined, -1)
  ])('rejects invalid candidate %j', (candidate) => {
    expect(selectLastAuctionPrice([candidate], now)).toBeNull();
  });
  it('handles empty or missing points', () => {
    expect(selectLastAuctionPrice([], now)).toBeNull();
    expect(selectLastAuctionPrice(undefined, now)).toBeNull();
  });
});
