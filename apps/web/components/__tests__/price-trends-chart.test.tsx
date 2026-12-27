import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PriceTrendsChart } from '@/components/price-trends-chart';
import { derived, observed } from '@/lib/figure';
import { buildPriceTrendChartReadModelFromHistory } from '@/lib/price-trend-chart-read-model';

function historyWith(change30d: number | null, quality: string | null = null) {
  return {
    metrics: {
      jet_eu_proxy_usd_per_l: {
        metric_key: 'jet_eu_proxy_usd_per_l',
        unit: 'USD/L',
        latest_value: 0.781,
        latest_as_of: '2026-12-23T00:00:00Z',
        change_pct_1d: 0.1,
        change_pct_7d: 0.2,
        change_pct_30d: change30d,
        quality,
        points: [
          { as_of: '2026-11-20T00:00:00Z', value: 0.7 },
          { as_of: '2026-12-23T00:00:00Z', value: 0.781 }
        ]
      }
    }
  };
}

function historyWithPoints(points: Array<{ as_of: string; value: number }>) {
  const latest = points[points.length - 1];
  return {
    metrics: {
      jet_eu_proxy_usd_per_l: {
        metric_key: 'jet_eu_proxy_usd_per_l',
        unit: 'USD/L',
        latest_value: latest?.value ?? null,
        latest_as_of: latest?.as_of ?? null,
        change_pct_1d: null,
        change_pct_7d: null,
        change_pct_30d: 0.31,
        quality: 'observed',
        points
      }
    }
  };
}

describe('PriceTrendsChart', () => {
  it('renders without crashing', () => {
    const asOf = new Date().toISOString();
    const metrics = {
      jet_usd_per_l: {
        metric_key: 'jet_usd_per_l',
        unit: 'USD/L',
        latest_value: observed({
          value: 1.2,
          unit: 'USD/L',
          sourceId: 'market-history',
          asOf,
          precision: 2
        }),
        latest_as_of: asOf,
        change_pct_1d: derived({
          value: 1,
          unit: '%',
          sourceId: 'market-history',
          asOf,
          precision: 2,
          method: '相对 1 日前的变化率'
        }),
        change_pct_7d: derived({
          value: 2,
          unit: '%',
          sourceId: 'market-history',
          asOf,
          precision: 2,
          method: '相对 7 日前的变化率'
        }),
        change_pct_30d: derived({
          value: 3,
          unit: '%',
          sourceId: 'market-history',
          asOf,
          precision: 2,
          method: '相对 30 日前的变化率'
        }),
        points: [
          { as_of: '2026-05-01T00:00:00.000Z', value: 1.1 },
          { as_of: '2026-05-02T00:00:00.000Z', value: 1.2 }
        ]
      }
    };

    const { container } = render(<PriceTrendsChart metrics={metrics} />);
    expect(container.firstChild).not.toBeNull();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('requests the 90-day window so the 30-day change has a row 30 days back', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => historyWith(0.313)
    })) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchMock);

    const { getPriceTrendChartReadModel } = await import('@/lib/price-trend-chart-read-model');
    const readModel = await getPriceTrendChartReadModel();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requested = String((fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]);
    expect(requested).toContain('/market/history?window_days=90');
    expect(readModel.metrics.jet_eu_proxy_usd_per_l.change_pct_30d.value).toBe(0.313);
  });

  it('shows +0.31% for a 0.313 percent 30-day change', () => {
    const data = buildPriceTrendChartReadModelFromHistory(historyWith(0.313));
    render(<PriceTrendsChart metrics={data.metrics} />);

    const card = screen.getByText('30日').closest('div');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('+0.31%');
    expect(card?.querySelector('p.mt-1')).toBeNull();
  });

  it('shows — plus its reason and never 0 when the 30-day change is null', () => {
    const data = buildPriceTrendChartReadModelFromHistory(historyWith(null));
    render(<PriceTrendsChart metrics={data.metrics} />);

    const card = screen.getByText('30日').closest('div');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('—');
    expect(card?.textContent).toContain('不足 30 日历史');
    expect(card?.textContent).not.toContain('0.00%');
  });

  it.each([
    {
      locale: 'zh' as const,
      start: '2026/11/23',
      end: '2026/12/22',
      change: '窗口内变化 +2.03%（从首个样本 2026/11/23 算到 2026/12/22）',
      note: '起算日不同，数字可能不一致'
    },
    {
      locale: 'de' as const,
      start: '23.11.2026',
      end: '22.12.2026',
      change: 'Veränderung im Fenster: +2.03% (vom ersten Wert am 23.11.2026 bis zum letzten am 22.12.2026)',
      note: 'da der Starttag abweicht'
    },
    {
      locale: 'en' as const,
      start: '23 Nov 2026',
      end: '22 Dec 2026',
      change: 'Change in window: +2.03% (from first sample on 23 Nov 2026 to last on 22 Dec 2026)',
      note: 'because the start dates differ'
    }
  ])('labels the window change with its start and end dates in $locale', ({ locale, start, end, change, note }) => {
    const data = buildPriceTrendChartReadModelFromHistory(
      historyWithPoints([
        { as_of: '2026-11-23T00:00:00Z', value: 1 },
        { as_of: '2026-12-22T00:00:00Z', value: 1.0203 }
      ])
    );
    const { container } = render(<PriceTrendsChart metrics={data.metrics} locale={locale} />);
    const text = container.textContent ?? '';

    expect(text).toContain(start);
    expect(text).toContain(end);
    expect(text).toContain(change);
    expect(text).toContain('+2.03%');
    expect(text).toContain(note);
  });

  it.each([
    { locale: 'zh' as const, change: '窗口内变化 —。', forbidden: '算到' },
    { locale: 'de' as const, change: 'Veränderung im Fenster: —.', forbidden: 'vom ersten Wert' },
    { locale: 'en' as const, change: 'Change in window: —.', forbidden: 'from first sample' }
  ])('shows — without a start/end change sentence for a single sample in $locale', ({ locale, change, forbidden }) => {
    const data = buildPriceTrendChartReadModelFromHistory(
      historyWithPoints([{ as_of: '2026-12-22T00:00:00Z', value: 1 }])
    );
    const { container } = render(<PriceTrendsChart metrics={data.metrics} locale={locale} />);
    const text = container.textContent ?? '';

    expect(text).toContain(change);
    expect(text).not.toContain(forbidden);
    expect(text).not.toContain('0.00%');
  });

  it('formats window dates in UTC regardless of the source offset', () => {
    const data = buildPriceTrendChartReadModelFromHistory(
      historyWithPoints([
        { as_of: '2026-11-22T23:30:00-05:00', value: 1 },
        { as_of: '2026-12-22T23:30:00+02:00', value: 1.0203 }
      ])
    );
    const { container } = render(<PriceTrendsChart metrics={data.metrics} locale="en" />);
    const text = container.textContent ?? '';

    expect(text).toContain('from first sample on 23 Nov 2026 to last on 22 Dec 2026');
  });
});
