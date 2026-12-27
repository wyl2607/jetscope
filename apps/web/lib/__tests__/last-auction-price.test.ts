import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLastAuctionPrice, selectLastAuctionPrice } from '@/lib/last-auction-price';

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

describe('loadLastAuctionPrice', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests the 90-day history window and returns the latest EEX auction', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        metrics: {
          eu_ets_price_eur_per_t: {
            points: [point('2026-12-14T00:00:00Z', 80.86)]
          }
        }
      })
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadLastAuctionPrice(now)).resolves.toEqual(point('2026-12-14T00:00:00Z', 80.86));
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/market\/history\?window_days=90$/);
  });

  it('returns null when history is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));

    await expect(loadLastAuctionPrice(now)).resolves.toBeNull();
  });
});
