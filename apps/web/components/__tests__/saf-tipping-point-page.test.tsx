import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadLastAuctionPrice } from '@/lib/last-auction-price';
import { loadPathwayComparison } from '@/lib/pathways-read-model';
import { loadEuEtsPressure } from '@/lib/eu-ets-pressure-read-model';
import { getDashboardReadModel, type DashboardReadModel } from '@/lib/product-read-model';
import SafTippingPointPage from '@/app/crisis/saf-tipping-point/page';

const { getDashboardReadModelMock, loadLastAuctionPriceMock, loadPathwayComparisonMock, loadEuEtsPressureMock } = vi.hoisted(() => ({
  getDashboardReadModelMock: vi.fn(),
  loadLastAuctionPriceMock: vi.fn(),
  loadPathwayComparisonMock: vi.fn(),
  loadEuEtsPressureMock: vi.fn()
}));

vi.mock('@/lib/product-read-model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/product-read-model')>();
  return { ...actual, getDashboardReadModel: getDashboardReadModelMock };
});
vi.mock('@/lib/last-auction-price', () => ({ loadLastAuctionPrice: loadLastAuctionPriceMock }));
vi.mock('@/lib/pathways-read-model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pathways-read-model')>();
  return { ...actual, loadPathwayComparison: loadPathwayComparisonMock };
});
vi.mock('@/lib/eu-ets-pressure-read-model', () => ({ loadEuEtsPressure: loadEuEtsPressureMock }));

const marketGeneratedAt = '2026-12-27T10:00:00Z';
const auctionPoint = {
  value: 80.86,
  as_of: '2026-12-14T00:00:00Z',
  quality: 'observed',
  source: 'eex-eua-auction'
};

function reserveOf(source_type: string, overrides: Record<string, unknown> = {}) {
  return {
    generated_at: '2026-12-27T10:00:00Z',
    region: 'EU',
    coverage_days: 21,
    coverage_weeks: 3,
    stress_level: 'normal',
    estimated_supply_gap_pct: null,
    source_type,
    source_name: 'IEA official',
    confidence_score: 0.8,
    ...overrides
  };
}

function makeReadModel({
  carbonInput = null,
  reserve = reserveOf('official')
}: {
  carbonInput?: number | null;
  reserve?: ReturnType<typeof reserveOf> | null;
} = {}): DashboardReadModel {
  return {
    market: {
      generated_at: marketGeneratedAt,
      source_status: { overall: 'ok', confidence: 0.9, freshness_minutes: 5, fallback_rate: 0, is_fallback: false },
      values: {
        brent_usd_per_bbl: 80,
        jet_usd_per_l: 0.78,
        jet_eu_proxy_usd_per_l: 0.8,
        eu_ets_price_eur_per_t: 80.86,
        carbon_proxy_usd_per_t: 90,
        usd_per_eur: 1.07
      },
      source_details: {
        jet_eu_proxy: { source: 'brent-derived', status: 'estimated', observed_at: '2026-12-27T00:00:00Z' },
        eu_ets: {
          source: 'eex-eua-auction',
          status: carbonInput == null ? 'stale' : 'ok',
          observed_at: carbonInput == null ? '2026-12-14T00:00:00Z' : '2026-12-27T00:00:00Z'
        },
        ecb: { source: 'ecb', status: 'live', observed_at: '2026-12-27T00:00:00Z' }
      }
    },
    reserve,
    tippingPoint: {
      generated_at: marketGeneratedAt,
      effective_fossil_jet_usd_per_l: 1.3,
      signal: 'fossil_still_advantaged',
      inputs: {
        fossil_jet_usd_per_l: 0.8,
        carbon_price_eur_per_t: 80.86,
        subsidy_usd_per_l: 0,
        blend_rate_pct: 6
      },
      pathways: [
        {
          pathway_key: 'hefa',
          display_name: 'HEFA',
          net_cost_low_usd_per_l: 1.8,
          net_cost_high_usd_per_l: 2.2,
          spread_low_pct: 10,
          spread_high_pct: 20,
          status: 'inflection'
        }
      ]
    },
    airlineDecision: {
      generated_at: marketGeneratedAt,
      inputs: {
        fossil_jet_usd_per_l: 0.8,
        reserve_weeks: 3,
        carbon_price_eur_per_t: 80.86,
        pathway_key: 'hefa'
      },
      signal: 'incremental_adjustment',
      probabilities: {
        raise_fares: 0.4,
        cut_capacity: 0.3,
        buy_spot_saf: 0.2,
        sign_long_term_offtake: 0.25,
        ground_routes: 0.08
      }
    },
    sourceCoverage: null,
    aviationEvent: null,
    marketHealth: null,
    analysisInputs: {
      fossilJetUsdPerL: 0.8,
      carbonPriceEurPerT: carbonInput,
      reserveWeeks: reserve?.coverage_weeks ?? null,
      jetSourceKey: 'jet_eu_proxy',
      missingReason: carbonInput == null ? 'carbon price stale' : null
    },
    scenarioCount: 0,
    recentScenarioNames: [],
    freshnessSignal: { minutes: 5, level: 'fresh', freshMaxMinutes: 60, staleMaxMinutes: 1440 },
    topRiskSignal: null,
    isFallback: false,
    error: null
  };
}

const pathwayView = {
  generatedAt: marketGeneratedAt,
  fossilJetUsdPerL: 0.8,
  signal: 'close_race' as const,
  signalLabel: '势均力敌',
  rows: [
    {
      pathway_key: 'hefa',
      name: 'HEFA',
      min_usd_per_l: 1.8,
      max_usd_per_l: 2.2,
      midpoint_usd_per_l: 2,
      carbon_reduction_pct: 70,
      maturity_level: 'commercial',
      effective_saf_cost_usd_per_l: 2,
      gap_vs_fossil_usd_per_l: 1.2,
      spread_pct: 15,
      status: 'inflection' as const,
      source: {
        source_type: 'official',
        confidence_score: 0.8,
        cadence: 'annual',
        updated_at: '2026-12-20',
        fallback_used: false
      }
    }
  ],
  sourceByKey: {
    hefa: {
      sourceType: 'official',
      confidencePct: 80,
      confidenceLabel: '高',
      freshnessLabel: '2026-12-20 · annual',
      fallbackUsed: false,
      sourceName: 'EASA',
      sourceUrl: null
    }
  },
  sweep: []
};

function metricCard(label: string) {
  return screen.getByText(label, { selector: 'p.js-metric-label' }).closest('.js-metric-card') as HTMLElement;
}

function footerItem(label: string) {
  return screen.getByText(label, { selector: 'li > span' }).closest('li') as HTMLElement;
}

describe('SAF tipping point page', () => {
  beforeEach(() => {
    vi.mocked(getDashboardReadModel).mockReset();
    vi.mocked(loadLastAuctionPrice).mockReset().mockResolvedValue(null);
    vi.mocked(loadPathwayComparison).mockReset().mockResolvedValue(pathwayView);
    vi.mocked(loadEuEtsPressure).mockReset().mockRejectedValue(new Error('eu ets unavailable'));
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(makeReadModel({ carbonInput: 80.86 }));
  });

  it('uses the last EEX auction as an assumption when carbon is expired, withholding a definite signal', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(makeReadModel({ carbonInput: null }));
    vi.mocked(loadLastAuctionPriceMock).mockResolvedValue(auctionPoint);

    render(await SafTippingPointPage({}));

    expect(vi.mocked(loadLastAuctionPriceMock)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(loadPathwayComparisonMock)).toHaveBeenCalledWith(
      expect.objectContaining({ carbonPriceEurPerT: 80.86 })
    );

    const conclusion = metricCard('当前临界点信号');
    expect(conclusion).toHaveTextContent('需复核（含假设输入）');
    expect(conclusion).toHaveTextContent(
      '碳价使用 2026-12-14 拍卖价 80.86 EUR/t，已无可用的当前报价'
    );
    expect(conclusion).not.toHaveTextContent('fossil_still_advantaged');
    expect(conclusion.querySelector('.js-metric-value')).toHaveClass('text-warning');

    expect(screen.getByText('对比信号：需复核（含假设输入）')).toHaveClass('text-warning');
    const rows = screen
      .getAllByRole('link', { name: /HEFA · 项目经济性/ })
      .map((link) => link.closest('tr')!);
    expect(rows.some((row) => row.textContent?.includes('需复核（含假设输入）'))).toBe(true);

    const carbonSource = footerItem(
      '碳价：2026-12-14 最后一次 EEX 拍卖价 80.86 EUR/t（当前无可用报价，情景假设）'
    );
    expect(carbonSource).toHaveTextContent('情景假设');
    expect(document.body.textContent).not.toContain('102.6');
    expect(document.body.textContent).not.toContain('已过期');
    expect(screen.queryByTestId('page-as-of')).toBeNull();
  });

  it('keeps carbon missing when expired and no auction exists, without falling back to 95 or the stale 80.86', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(makeReadModel({ carbonInput: null }));
    vi.mocked(loadLastAuctionPriceMock).mockResolvedValue(null);

    render(await SafTippingPointPage({}));

    expect(vi.mocked(loadLastAuctionPriceMock)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(loadPathwayComparisonMock)).not.toHaveBeenCalled();

    const conclusion = metricCard('当前临界点信号');
    expect(conclusion).toHaveTextContent('需复核（含假设输入）');
    expect(conclusion).toHaveTextContent('碳价缺失，当前无可用报价');
    expect(conclusion.querySelector('.js-metric-value')).toHaveClass('text-warning');

    const carbonSource = footerItem('碳价缺失（无可用报价）');
    expect(carbonSource).toHaveTextContent('情景假设');
    expect(carbonSource.querySelector('time')).toBeNull();

    expect(document.body.textContent).not.toContain('80.86');
    expect(document.body.textContent).not.toContain('已过期');
    expect(screen.getByText(/缺少必需输入：碳价；补全后可计算路径比较/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('路径比较服务当前不可用');
    expect(screen.queryByTestId('page-as-of')).toBeNull();
  });

  it('keeps the path comparison service-failure copy when the request itself fails', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(makeReadModel({ carbonInput: 80.86 }));
    vi.mocked(loadPathwayComparisonMock).mockRejectedValue(new Error('pathway service unavailable'));

    render(await SafTippingPointPage({}));

    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('路径比较服务当前不可用'))).toBe(true);
  });

  it('names a missing fuel input in the path comparison panel instead of reporting a service failure', async () => {
    const readModel = makeReadModel({ carbonInput: 80.86 });
    readModel.market.values.jet_eu_proxy_usd_per_l = null;
    readModel.market.values.jet_usd_per_l = null;
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(readModel);

    render(await SafTippingPointPage({}));

    expect(screen.getByText(/缺少必需输入：化石航油；补全后可计算路径比较/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('路径比较服务当前不可用');
  });

  it('uses qualified analysis carbon directly and shows a normal derived signal', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(makeReadModel({ carbonInput: 80.86 }));
    vi.mocked(loadLastAuctionPriceMock).mockResolvedValue(auctionPoint);

    render(await SafTippingPointPage({}));

    expect(vi.mocked(loadLastAuctionPriceMock)).not.toHaveBeenCalled();
    expect(vi.mocked(loadPathwayComparisonMock)).toHaveBeenCalledWith(
      expect.objectContaining({ carbonPriceEurPerT: 80.86 })
    );

    const conclusion = metricCard('当前临界点信号');
    expect(conclusion).toHaveTextContent('fossil_still_advantaged');
    expect(conclusion).toHaveTextContent('结论优先');
    expect(conclusion).not.toHaveTextContent('需复核（含假设输入）');
    expect(screen.getByText('对比信号：势均力敌')).toBeInTheDocument();
    expect(screen.getByTestId('page-as-of')).toBeInTheDocument();

    const carbonSource = footerItem('EU ETS 碳价输入');
    expect(carbonSource).toHaveTextContent('推导');
    expect(carbonSource.querySelector('time')).toHaveAttribute('dateTime', marketGeneratedAt);
  });

  it('treats a manual reserve as an assumption, keeps 2.86 weeks, and does not call it missing or connected', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(
      makeReadModel({
        carbonInput: 80.86,
        reserve: reserveOf('manual', {
          generated_at: '2026-12-27T10:05:00Z',
          coverage_days: 20.02,
          coverage_weeks: 2.86,
          source_name: 'Manual desk estimate'
        })
      })
    );

    render(await SafTippingPointPage({}));

    const reserve = metricCard('储备覆盖');
    expect(reserve).toHaveTextContent('2.9 周');
    expect(reserve).toHaveTextContent('人工维护值 2.9 周，无观测时间');
    expect(reserve).not.toHaveTextContent('未取到');
    expect(reserve).not.toHaveTextContent('内置假设 3.0');
    expect(reserve).not.toHaveTextContent('已连接');

    const credibility = metricCard('输入可信度');
    expect(credibility).toHaveTextContent('储备覆盖使用人工维护值 2.9 周');
    expect(credibility).not.toHaveTextContent('未取到');

    expect(screen.getByText(/储备覆盖为人工维护值 2\.9 周（无观测时间）/)).toBeInTheDocument();
    expect(screen.getByLabelText(/储备周数/)).toHaveValue(2.86);
    expect(document.body.textContent).toContain('储备覆盖为人工维护值 2.9 周，无观测时间，不是官方实时库存');
    expect(document.body.textContent).not.toContain('未取到实时值');

    const reserveSource = footerItem('储备覆盖（人工维护值 2.9 周，无观测时间）');
    expect(reserveSource).toHaveTextContent('情景假设');
    expect(reserveSource.querySelector('time')).toBeNull();

    const fuelSource = footerItem('EU 航油代理输入');
    expect(fuelSource.querySelector('time')).toHaveAttribute('dateTime', marketGeneratedAt);
    const carbonSource = footerItem('EU ETS 碳价输入');
    expect(carbonSource.querySelector('time')).toHaveAttribute('dateTime', marketGeneratedAt);
    expect(screen.queryByTestId('page-as-of')).toBeNull();
  });

  it('shows an official reserve as connected with its own observation time', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(makeReadModel({ carbonInput: 80.86 }));

    render(await SafTippingPointPage({}));

    const reserve = metricCard('储备覆盖');
    expect(reserve).toHaveTextContent('3.0 周');
    expect(reserve).toHaveTextContent('已连接储备来源。');
    expect(screen.getByText('储备周数')).toBeInTheDocument();
    expect(document.body.textContent).toContain('储备覆盖来自已连接来源');

    const reserveSource = footerItem('储备覆盖（IEA official）');
    expect(reserveSource).toHaveTextContent('实测');
    expect(reserveSource.querySelector('time')).toHaveAttribute('dateTime', '2026-12-27T10:00:00Z');
    expect(reserveSource.querySelector('time')).not.toBeNull();
    expect(screen.getByTestId('page-as-of')).toBeInTheDocument();
  });

  it('shows a missing reserve as missing instead of inventing a 3.0-week built-in assumption', async () => {
    vi.mocked(getDashboardReadModelMock).mockResolvedValue(
      makeReadModel({ carbonInput: 80.86, reserve: null })
    );

    render(await SafTippingPointPage({}));

    const reserve = metricCard('储备覆盖');
    expect(reserve).toHaveTextContent('—');
    expect(reserve).toHaveTextContent('储备数据缺失');
    expect(reserve).not.toHaveTextContent('3.0 周');
    expect(reserve).not.toHaveTextContent('内置假设');
    expect(reserve).not.toHaveTextContent('人工维护');
    expect(reserve).not.toHaveTextContent('未取到');
    expect(reserve).not.toHaveTextContent('已连接');

    const credibility = metricCard('输入可信度');
    expect(credibility).toHaveTextContent('储备数据缺失');
    expect(credibility).not.toHaveTextContent('内置假设 3.0 周');

    expect(screen.getByText(/储备数据缺失，工作台不提供默认储备周数/)).toBeInTheDocument();
    expect(screen.getByLabelText(/储备周数/)).toHaveValue(null);
    expect(document.body.textContent).toContain('储备数据缺失时，模拟器不提供默认储备周数');
    expect(document.body.textContent).not.toContain('3.0 周');
    expect(document.body.textContent).not.toContain('内置假设');
    expect(document.body.textContent).not.toContain('人工维护值');
    expect(document.body.textContent).not.toContain('人工维护，无观测时间');

    const reserveSource = footerItem('储备覆盖（储备数据缺失）');
    expect(reserveSource).toHaveTextContent('情景假设');
    expect(reserveSource.querySelector('time')).toBeNull();
    expect(screen.queryByTestId('page-as-of')).toBeNull();
  });
});
