import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDashboardReadModel } from '@/lib/product-read-model';
import EuJetReserveCrisisPage from '@/app/crisis/eu-jet-reserves/page';

vi.mock('@/lib/product-read-model', () => ({ getDashboardReadModel: vi.fn() }));
vi.mock('@/lib/price-trend-chart-read-model', () => ({ getPriceTrendChartReadModel: vi.fn(async () => ({ metrics: [] })) }));
vi.mock('@/components/price-trends-chart', () => ({ PriceTrendsChart: () => null }));

const marketGeneratedAt = '2026-12-27T10:00:00Z';

function reserveOf(source_type: string, overrides: Record<string, unknown> = {}) {
  return {
    generated_at: '2026-12-27T10:00:00Z',
    region: 'EU',
    coverage_days: 20.02,
    coverage_weeks: 2.86,
    stress_level: 'normal',
    estimated_supply_gap_pct: null,
    source_type,
    source_name: 'Reserve source',
    confidence_score: 0.7,
    ...overrides
  };
}

type PageReadModel = Awaited<ReturnType<typeof getDashboardReadModel>>;

function makeReadModel({ reserve = reserveOf('official'), isFallback = false }: {
  reserve?: ReturnType<typeof reserveOf> | null;
  isFallback?: boolean;
} = {}): PageReadModel {
  return {
    market: {
      generated_at: marketGeneratedAt,
      source_status: { overall: 'ok', confidence: 0.9, freshness_minutes: 5, fallback_rate: 0, is_fallback: false },
      values: {
        brent_usd_per_bbl: 80,
        jet_usd_per_l: 0.78,
        jet_eu_proxy_usd_per_l: 0.8,
        carbon_proxy_usd_per_t: 90
      }
    },
    reserve,
    isFallback
  } as unknown as PageReadModel;
}

function metricCard(label: string) {
  return screen.getByText(label, { selector: 'p.js-metric-label' }).closest('.js-metric-card') as HTMLElement;
}

function footerItem(label: string) {
  return screen.getByText(label).closest('li') as HTMLElement;
}

describe('EU jet reserves page', () => {
  beforeEach(() => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(makeReadModel());
  });

  it('names the spot comparison base and contains horizontal scrolling at mobile widths', async () => {
    render(await EuJetReserveCrisisPage());
    const header = screen.getByRole('columnheader', { name: 'SAF 溢价（对比航油现价）' });
    expect(header).toHaveClass('whitespace-normal');
    expect(header.querySelector('wbr')).not.toBeNull();
    expect(header.querySelector('span')).toHaveClass('whitespace-nowrap');
    const scroll = header.closest('table')!.parentElement!;
    expect(scroll).toHaveClass('min-w-0', 'max-w-full', 'overflow-x-auto');
    expect(scroll.closest('.overflow-hidden')).toBeNull();
  });

  it('treats a manual reserve as a scenario assumption, keeps 2.86 weeks, and shows no observation time', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(
      makeReadModel({
        reserve: reserveOf('manual', {
          generated_at: '2026-12-27T10:05:00Z',
          source_name: 'Manual desk estimate'
        })
      })
    );

    render(await EuJetReserveCrisisPage());
    const text = document.body.textContent ?? '';

    expect(screen.getAllByText('2.9 周').length).toBeGreaterThanOrEqual(1);
    expect(text).toContain('人工维护，无观测时间 · Manual desk estimate');
    expect(text).toContain('储备使用人工维护值 2.9 周');
    expect(text).not.toContain('未取到');
    expect(text).not.toContain('已连接');
    expect(text).not.toContain('IATA / EUROCONTROL');
    expect(text).not.toContain('2026-04-23');
    expect(text).not.toContain('2026-04-30');
    expect(text).not.toContain('下次更新');
    expect(text).toContain('储备覆盖为人工维护值 2.9 周，无观测时间，不是官方实时库存');
    expect(screen.queryByTestId('page-as-of')).toBeNull();

    const pressure = metricCard('当前储备压力');
    expect(pressure).toHaveTextContent('2.9 周');
    expect(pressure).toHaveTextContent('人工维护值 2.9 周，无观测时间');

    const credibility = metricCard('输入可信度');
    expect(credibility).toHaveTextContent('含人工维护值');
    expect(credibility).toHaveTextContent('储备使用人工维护值 2.9 周');
    expect(credibility).not.toHaveTextContent('含内置假设');
    expect(credibility).not.toHaveTextContent('已连接');
    expect(credibility).not.toHaveTextContent('未取到');

    const reserveSource = footerItem('EU 航油储备覆盖（人工维护值 2.9 周，无观测时间）');
    expect(reserveSource).toHaveTextContent('情景假设');
    expect(reserveSource.querySelector('time')).toBeNull();

    const reserveStep = screen.getByText('储备消耗').closest('div')!;
    expect(reserveStep).toHaveTextContent('EU 航油库存约 2.9 周（人工维护值）');

    const brentSource = footerItem('Brent 市场快照');
    expect(brentSource.querySelector('time')).toHaveAttribute('dateTime', marketGeneratedAt);
  });

  it('shows observable timestamps for an official reserve and keeps market source timestamps', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(
      makeReadModel({
        reserve: reserveOf('official', {
          generated_at: '2026-12-20T00:00:00Z',
          source_name: 'IEA official'
        })
      })
    );

    render(await EuJetReserveCrisisPage());
    const text = document.body.textContent ?? '';

    expect(text).toContain('更新于');
    expect(text).toContain('IEA official');
    expect(text).not.toContain('人工维护');
    expect(text).not.toContain('未取到');
    expect(text).not.toContain('下次更新');
    expect(screen.getByTestId('page-as-of')).toBeInTheDocument();

    const credibility = metricCard('输入可信度');
    expect(credibility).toHaveTextContent('已连接');
    expect(credibility).toHaveTextContent('储备与市场输入均来自已连接来源。');

    const reserveSource = footerItem('EU 航油储备覆盖（IEA official）');
    expect(reserveSource).toHaveTextContent('实测');
    expect(reserveSource.querySelector('time')).toHaveAttribute('dateTime', '2026-12-20T00:00:00Z');

    const brentSource = footerItem('Brent 市场快照');
    expect(brentSource.querySelector('time')).toHaveAttribute('dateTime', marketGeneratedAt);
  });

  it('labels a derived reserve as derived and keeps its generated timestamp', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(
      makeReadModel({
        reserve: reserveOf('derived', {
          generated_at: '2026-12-21T00:00:00Z',
          source_name: 'Derived reserve model'
        })
      })
    );

    render(await EuJetReserveCrisisPage());
    const reserveSource = footerItem('EU 航油储备覆盖（Derived reserve model）');
    expect(reserveSource).toHaveTextContent('推导');
    expect(reserveSource.querySelector('time')).toHaveAttribute('dateTime', '2026-12-21T00:00:00Z');
    expect(metricCard('输入可信度')).toHaveTextContent('已连接');
  });

  it('shows a missing reserve as missing instead of inventing a 3.0-week built-in assumption', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(makeReadModel({ reserve: null }));

    render(await EuJetReserveCrisisPage());
    const text = document.body.textContent ?? '';

    expect(text).toContain('储备数据缺失');
    expect(text).not.toContain('内置假设');
    expect(text).not.toContain('3.0 周');
    expect(text).not.toContain('人工维护');
    expect(text).not.toContain('IATA / EUROCONTROL');
    expect(text).not.toContain('2026-04-23');
    expect(text).not.toContain('2026-04-30');
    expect(text).toContain('储备数据缺失，页面不显示储备周数、压力判断或 as-of 戳');
    expect(screen.queryByTestId('page-as-of')).toBeNull();

    const pressure = metricCard('当前储备压力');
    expect(pressure).toHaveTextContent('—');
    expect(pressure).toHaveTextContent('需复核（储备数据缺失）');
    expect(pressure.querySelector('.js-metric-value')).toHaveClass('text-warning');
    expect(pressure).not.toHaveTextContent('3.0 周');

    const credibility = metricCard('输入可信度');
    expect(credibility).toHaveTextContent('需复核（储备数据缺失）');
    expect(credibility).not.toHaveTextContent('含内置假设');
    expect(credibility).not.toHaveTextContent('已连接');

    const reserveStep = screen.getByText('储备消耗').closest('div')!;
    expect(reserveStep).toHaveTextContent('储备数据缺失');
    expect(reserveStep).not.toHaveTextContent('周');
    expect(reserveStep).not.toHaveTextContent('推高压力');

    expect(screen.queryByText(/2 周·严重/)).toBeNull();
    expect(screen.queryByText(/8 周\+·正常/)).toBeNull();

    const reserveSource = footerItem('EU 航油储备覆盖（储备数据缺失）');
    expect(reserveSource).toHaveTextContent('情景假设');
    expect(reserveSource.querySelector('time')).toBeNull();

    const brentSource = footerItem('Brent 市场快照');
    expect(brentSource.querySelector('time')).toHaveAttribute('dateTime', marketGeneratedAt);
  });
});
