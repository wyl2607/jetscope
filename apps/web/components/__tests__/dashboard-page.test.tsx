import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { messagesFor, type Locale } from '@/lib/i18n';
import { observed } from '@/lib/figure';

const getDashboardReadModel = vi.fn();
const getSourcesReadModel = vi.fn();
const getPriceTrendChartReadModel = vi.fn();
const loadPathwayComparison = vi.fn();
const loadEuEtsPressure = vi.fn();
const safTableProps = vi.fn();

vi.mock('@/lib/dashboard-read-model', () => ({
  getDashboardReadModel: () => getDashboardReadModel()
}));

vi.mock('@/lib/sources-read-model', () => ({
  getSourcesReadModel: () => getSourcesReadModel()
}));

vi.mock('@/lib/product-read-model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/product-read-model')>()),
  getPriceTrendChartReadModel: () => getPriceTrendChartReadModel()
}));

vi.mock('@/lib/pathways-read-model', () => ({
  loadPathwayComparison: () => loadPathwayComparison(),
  toPathwayCostRow: () => ({})
}));

vi.mock('@/lib/eu-ets-pressure-read-model', () => ({
  loadEuEtsPressure: () => loadEuEtsPressure()
}));

vi.mock('@/components/provenance-summary', () => ({
  ProvenanceSummary: () => <div data-testid="provenance-summary" />
}));

vi.mock('@/components/price-trends-chart', () => ({
  PriceTrendsChart: () => <div data-testid="price-trends-chart" />
}));

vi.mock('@/components/saf-pathway-comparison-table', () => ({
  SafPathwayComparisonTable: (props: { projectJetReference?: { value: number | null } }) => {
    safTableProps(props);
    return (
      <div data-testid="pathway-table">
        {props.projectJetReference?.value == null ? 'missing_reference' : String(props.projectJetReference.value)}
      </div>
    );
  }
}));

vi.mock('@/components/eu-ets-pressure-panel', () => ({
  EuEtsPressurePanel: () => <div data-testid="ets-panel" />
}));

vi.mock('@/components/policy-timeline-with-market-time', () => ({
  PolicyTimelineWithMarketTime: () => <div data-testid="policy-timeline" />
}));

import { DashboardPage } from '@/components/dashboard-page';

const LOCALES: readonly Locale[] = ['zh', 'de', 'en'];

function mockReadModel() {
  return {
    market: {
      generated_at: '2026-08-01T12:00:00Z',
      source_status: {
        overall: 'ok',
        confidence: 0.9,
        freshness_minutes: 5,
        fallback_rate: 0,
        is_fallback: false
      },
      values: {
        brent_usd_per_bbl: 80,
        jet_usd_per_l: 0.7,
        jet_eu_proxy_usd_per_l: 0.72,
        carbon_proxy_usd_per_t: 90
      }
    },
    reserve: null,
    tippingPoint: null,
    airlineDecision: null,
    sourceCoverage: null,
    aviationEvent: null,
    marketHealth: null,
    analysisInputs: {
      fossilJetUsdPerL: 0.72,
      carbonPriceEurPerT: 83.33,
      reserveWeeks: 3,
      jetSourceKey: 'jet_eu_proxy_usd_per_l'
    },
    scenarioCount: 2,
    recentScenarioNames: ['Base case', '基准情景'],
    freshnessSignal: {
      minutes: 5,
      level: 'fresh' as const,
      freshMaxMinutes: 60,
      staleMaxMinutes: 1440
    },
    topRiskSignal: {
      metric: 'Brent',
      metricKey: 'brent_usd_per_bbl',
      window: '1d' as const,
      changePct: 1.2,
      level: 'watch' as const,
      latestAsOf: '2026-08-01T12:00:00Z',
      sampleCount: 10
    },
    isFallback: false,
    error: null
  };
}

function mockSources() {
  return {
    summary: {
      liveCount: 3,
      proxyCount: 1,
      fallbackCount: 0,
      degradedCount: 0,
      averageConfidence: 0.8,
      trustLabel: '可信',
      degradedReason: '无',
      freshnessLabel: '新'
    },
    completeness: observed({
      value: 95,
      unit: '%',
      asOf: '2026-08-01T12:00:00Z',
      sourceId: 'sources-read-model',
      precision: 0
    }),
    generatedAt: '2026-08-01T12:00:00Z',
    isFallback: false,
    error: null
  };
}

describe('DashboardPage', () => {
  beforeEach(() => {
    safTableProps.mockReset();
    getDashboardReadModel.mockReset().mockResolvedValue(mockReadModel());
    getSourcesReadModel.mockReset().mockResolvedValue(mockSources());
    getPriceTrendChartReadModel.mockReset().mockResolvedValue({ metrics: {}, error: null });
    loadPathwayComparison.mockReset().mockResolvedValue({
      generatedAt: '2026-08-01T12:00:00Z',
      signalLabel: '势均力敌',
      rows: [],
      sourceByKey: {}
    });
    loadEuEtsPressure.mockReset().mockResolvedValue({
      generatedAt: '2026-08-01T12:00:00Z',
      signal: 'low',
      signalLabel: '低压力',
      peakPressurePct: null,
      points: [],
      source: {
        source_type: 'derived',
        confidence_score: 0.8,
        cadence: 'daily',
        updated_at: '2026-08-01T12:00:00Z',
        fallback_used: false
      }
    });
  });

  it.each(['expired', 'undated', 'usable', 'missing'])('handles %s carbon in the pathway verdict', async (kind) => {
    const model = mockReadModel();
    getDashboardReadModel.mockResolvedValue({ ...model,
      analysisInputs: { ...model.analysisInputs, carbonPriceEurPerT: kind === 'usable' ? 80.86 : null },
      market: { ...model.market, values: { ...model.market.values, carbon_proxy_usd_per_t: null, eu_ets_price_eur_per_t: kind === 'missing' ? null : 80.86 },
        source_details: { eu_ets: { source: 'eex-eua-auction', status: 'stale', value: 80.86, observed_at: kind === 'undated' ? null : '2026-12-14T23:00:00Z' } } }
    });
    render(await DashboardPage({ locale: 'zh' }));
    if (kind === 'missing') {
      expect(screen.queryByTestId('pathway-table')).toBeNull();
      expect(loadPathwayComparison).not.toHaveBeenCalled();
    } else {
      const props = safTableProps.mock.calls[0][0];
      expect(props.assumed).toBeUndefined();
      expect(props.reviewStatus).toBe(
        kind === 'usable' ? undefined : kind === 'undated' ? '需复核（碳价日期不明）' : '需复核（碳价已过期）'
      );
      if (kind !== 'usable') {
        const status = kind === 'undated' ? '需复核（碳价日期不明）' : '需复核（碳价已过期）';
        const note = kind === 'undated' ? '碳价没有可核对的日期，结论需复核。' : '碳价为 2026-12-14 的拍卖价 80.86 EUR/t，已过期，结论需复核。';
        expect(screen.getByText(`对比信号：${status}`)).toHaveClass('text-warning');
        expect(screen.getByText(note)).toBeInTheDocument();
      } else expect(screen.queryByText(/结论需复核/)).toBeNull();
    }
  });

  it('passes the derived EUR/L jet reference to the SAF pathway table when both published inputs exist', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      market: {
        ...mockReadModel().market,
        values: {
          ...mockReadModel().market.values,
          jet_eu_proxy_usd_per_l: 0.781,
          usd_per_eur: 1.0678
        },
        source_details: {
          jet_eu_proxy: {
            source: 'brent-derived',
            status: 'estimated',
            as_of: '2026-12-22T00:00:00Z'
          },
          ecb: {
            source: 'ecb',
            status: 'live',
            as_of: '2026-12-23T00:00:00Z'
          }
        }
      }
    });

    render(await DashboardPage({ locale: 'zh' }));

    const reference = safTableProps.mock.calls[0]?.[0]?.projectJetReference;
    expect(reference).toBeDefined();
    expect(reference.value).toBeCloseTo(0.781 / 1.0678, 10);
    expect(reference.unit).toBe('EUR/L');
    expect(reference.basis).toBe('derived');
    expect(reference.asOf).toBe('2026-12-22T00:00:00Z');
    expect(screen.getByTestId('pathway-table').textContent).not.toBe('missing_reference');
    expect(screen.queryByText(/航煤参考价缺失/)).toBeNull();
  });

  it('still reports the jet reference as missing when the EU jet proxy is missing', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      market: {
        ...mockReadModel().market,
        values: {
          ...mockReadModel().market.values,
          jet_eu_proxy_usd_per_l: null,
          usd_per_eur: 1.0678
        },
        source_details: {
          jet_eu_proxy: { source: 'brent-derived', status: 'missing', as_of: '2026-12-22T00:00:00Z' },
          ecb: { source: 'ecb', status: 'live', as_of: '2026-12-23T00:00:00Z' }
        }
      }
    });

    render(await DashboardPage({ locale: 'zh' }));

    const reference = safTableProps.mock.calls[0]?.[0]?.projectJetReference;
    expect(reference.value).toBeNull();
    expect(reference.value).not.toBe(0);
    expect(reference.reason).toBe(messagesFor('zh').saf_project_economics.missing_reference);
    expect(screen.getByTestId('pathway-table').textContent).toBe('missing_reference');
  });

  it('still reports the jet reference as missing when the dated ECB rate is missing', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      market: {
        ...mockReadModel().market,
        values: {
          ...mockReadModel().market.values,
          jet_eu_proxy_usd_per_l: 0.781,
          eu_ets_price_eur_per_t: 82.4,
          usd_per_eur: null
        },
        source_details: {
          jet_eu_proxy: { source: 'brent-derived', status: 'estimated', as_of: '2026-12-22T00:00:00Z' },
          ecb: { source: 'ecb', status: 'missing', as_of: '2026-12-23T00:00:00Z' }
        }
      }
    });

    render(await DashboardPage({ locale: 'zh' }));

    const reference = safTableProps.mock.calls[0]?.[0]?.projectJetReference;
    expect(reference.value).toBeNull();
    expect(reference.reason).toBe(messagesFor('zh').saf_project_economics.missing_reference);
    expect(screen.getByTestId('pathway-table').textContent).toBe('missing_reference');
  });

  it('never fills the jet reference from seeds or defaults when the read model falls back', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      isFallback: true,
      error: 'API unavailable',
      market: {
        generated_at: '2026-12-23T00:00:00Z',
        source_status: { overall: 'degraded', is_fallback: true },
        values: {
          brent_usd_per_bbl: 80,
          jet_usd_per_l: 0.7,
          rotterdam_jet_fuel_usd_per_l: null,
          jet_eu_proxy_usd_per_l: null,
          carbon_proxy_usd_per_t: 90,
          eu_ets_price_eur_per_t: 82.4,
          usd_per_eur: null
        }
      }
    });

    render(await DashboardPage({ locale: 'zh' }));

    const reference = safTableProps.mock.calls[0]?.[0]?.projectJetReference;
    expect(reference).toBeDefined();
    expect(reference.value).toBeNull();
    expect(reference.value).not.toBe(0);
    expect(reference.reason).toBe(messagesFor('zh').saf_project_economics.missing_reference);
    expect(screen.getByTestId('pathway-table').textContent).toBe('missing_reference');
  });

  it('renders missing data without any market seed values when the API fallback is active', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      market: {
        generated_at: null,
        source_status: { overall: 'degraded', is_fallback: true },
        values: {
          brent_usd_per_bbl: null,
          jet_usd_per_l: null,
          rotterdam_jet_fuel_usd_per_l: null,
          jet_eu_proxy_usd_per_l: null,
          carbon_proxy_usd_per_t: null
        }
      },
      analysisInputs: {
        fossilJetUsdPerL: null,
        carbonPriceEurPerT: null,
        reserveWeeks: null,
        jetSourceKey: 'unavailable',
        missingReason: 'API unavailable'
      },
      isFallback: true,
      error: 'API unavailable'
    });

    render(await DashboardPage({ locale: 'zh' }));

    expect(screen.getByText(/—（数据缺失）/)).toBeInTheDocument();
    const rendered = document.body.textContent ?? '';
    for (const forbidden of ['87.01', '0.64', '0.657', '91.91', '92.5', '80.38', '1.1435']) {
      expect(rendered).not.toContain(forbidden);
    }
  });

  it.each(LOCALES)('renders %s copy from the locale file', async (locale) => {
    const copy = messagesFor(locale).dashboard;
    render(await DashboardPage({ locale }));

    expect(screen.getByRole('heading', { level: 1, name: copy.title })).toBeInTheDocument();
    expect(screen.getByText(copy.question)).toBeInTheDocument();
    expect(screen.getByText(copy.eyebrow)).toBeInTheDocument();
    expect(screen.getByText(copy.work_title)).toBeInTheDocument();
    expect(screen.getByText(copy.capabilities_title)).toBeInTheDocument();
  });

  it('shows zh-only panels when those flags are on', async () => {
    render(await DashboardPage({ locale: 'zh' }));

    expect(screen.getByTestId('provenance-summary')).toBeInTheDocument();
    expect(screen.getByTestId('price-trends-chart')).toBeInTheDocument();
    expect(screen.getByText(messagesFor('zh').dashboard.provenance_title)).toBeInTheDocument();
    expect(getSourcesReadModel).toHaveBeenCalled();
    expect(getPriceTrendChartReadModel).toHaveBeenCalled();
  });

  it('renders the aviation-event summary from the zh locale dictionary', async () => {
    const copy = messagesFor('zh').dashboard;
    const values = {
      profit: '100',
      profitYoy: '5',
      kerosene: '20',
      strikes: '10',
      passThrough: '40',
      fuel: '8'
    };
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      aviationEvent: {
        id: 'lh-q2',
        as_of: '2026-08-01',
        entity: { name: 'Lufthansa' },
        source: { title: 'Q2 2026' },
        verified_facts: {
          q2_adjusted_operating_profit_eur_m: 100,
          q2_adjusted_operating_profit_yoy_change_pct: 5,
          q2_extra_kerosene_cost_iran_war_eur_m: 20,
          q2_strike_cost_eur_m_approx: 10,
          kerosene_cost_pass_through_pct_approx: 40,
          fy_fuel_cost_expected_eur_bn: 8
        }
      }
    });

    render(await DashboardPage({ locale: 'zh' }));
    const expected = copy.status_event_summary.replace(
      /\{([a-zA-Z0-9_]+)\}/g,
      (_, key: keyof typeof values) => values[key]
    );
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(/Q2 adj\. profit/)).toBeNull();
  });

  it('does not show zh-only panels on de', async () => {
    render(await DashboardPage({ locale: 'de' }));

    expect(screen.queryByTestId('provenance-summary')).toBeNull();
    expect(screen.queryByTestId('price-trends-chart')).toBeNull();
    expect(screen.queryByTestId('pathway-table')).toBeNull();
    expect(screen.queryByTestId('ets-panel')).toBeNull();
    expect(screen.getByTestId('policy-timeline')).toBeInTheDocument();
    expect(screen.getByText(messagesFor('de').dashboard.migration_title)).toBeInTheDocument();
    expect(getSourcesReadModel).not.toHaveBeenCalled();
    expect(getPriceTrendChartReadModel).not.toHaveBeenCalled();
  });

  it('does not show zh-only panels on en and keeps the sources matrix', async () => {
    render(await DashboardPage({ locale: 'en' }));

    expect(screen.queryByTestId('provenance-summary')).toBeNull();
    expect(screen.queryByTestId('price-trends-chart')).toBeNull();
    expect(screen.queryByTestId('pathway-table')).toBeNull();
    expect(screen.queryByTestId('ets-panel')).toBeNull();
    expect(screen.queryByTestId('policy-timeline')).toBeNull();
    expect(screen.getByText(messagesFor('en').dashboard.sources_matrix_title)).toBeInTheDocument();
    expect(getSourcesReadModel).toHaveBeenCalled();
    expect(getPriceTrendChartReadModel).not.toHaveBeenCalled();
  });

  it('uses locale-specific hrefs already encoded in navigation.ts', async () => {
    render(await DashboardPage({ locale: 'zh' }));
    expect(screen.getByRole('link', { name: /打开管理/ })).toHaveAttribute('href', '/admin');
    expect(screen.getByRole('link', { name: messagesFor('zh').dashboard.method_label })).toHaveAttribute(
      'href',
      '/sources'
    );
    expect(screen.getByRole('link', { name: 'Brent 1d +1.20%' })).toHaveAttribute(
      'href',
      '/sources?focus=brent_usd_per_bbl'
    );

    cleanup();
    render(await DashboardPage({ locale: 'de' }));
    expect(screen.getByRole('link', { name: /Erforderlich/ })).toHaveAttribute('href', '/de/admin');
    expect(screen.getByRole('link', { name: messagesFor('de').dashboard.method_label })).toHaveAttribute(
      'href',
      '/de/sources'
    );
    expect(screen.getByRole('link', { name: 'Brent 1d +1.20%' })).toHaveAttribute(
      'href',
      '/de/sources?focus=brent_usd_per_bbl'
    );

    cleanup();
    render(await DashboardPage({ locale: 'en' }));
    expect(screen.getByRole('link', { name: /Required/ })).toHaveAttribute('href', '/en/admin');
    expect(screen.getByRole('link', { name: messagesFor('en').dashboard.method_label })).toHaveAttribute(
      'href',
      '/en/sources'
    );
    expect(screen.queryByRole('link', { name: 'Brent 1d +1.20%' })).toBeNull();
  });

  it('preserves saved scenario names instead of rewriting user data', async () => {
    for (const locale of ['zh', 'de', 'en'] as const) {
      render(await DashboardPage({ locale }));
      expect(screen.getByText(/Base case/)).toBeInTheDocument();
      expect(screen.getByText(/基准情景/)).toBeInTheDocument();
      cleanup();
    }
  });

  it('does not invent a data timestamp on fallback', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      isFallback: true,
      error: 'api down',
      market: {
        ...mockReadModel().market,
        generated_at: '2026-08-01T12:00:00Z'
      }
    });

    render(await DashboardPage({ locale: 'zh' }));
    expect(screen.queryByTestId('page-as-of')).toBeNull();
  });

  it('renders missing jet and carbon without seed prices or pathway calculations', async () => {
    getDashboardReadModel.mockResolvedValue({
      ...mockReadModel(),
      market: {
        ...mockReadModel().market,
        source_status: {
          overall: 'degraded',
          confidence: 0,
          freshness_minutes: 5,
          fallback_rate: 100,
          is_fallback: true
        },
        values: {
          brent_usd_per_bbl: 80,
          jet_usd_per_l: null,
          jet_eu_proxy_usd_per_l: null,
          carbon_proxy_usd_per_t: null,
          eu_ets_price_eur_per_t: null,
          usd_per_eur: null
        }
      },
      analysisInputs: {
        fossilJetUsdPerL: 0.9,
        carbonPriceEurPerT: 82.4,
        reserveWeeks: 3,
        jetSourceKey: 'seed_fallback'
      },
      isFallback: false
    });

    const { container } = render(await DashboardPage({ locale: 'zh' }));
    const text = container.textContent ?? '';

    expect(text).toContain('数据缺失');
    expect(text).not.toMatch(/80\.38|0\.900|0\.9|0\.64/);
    expect(loadPathwayComparison).not.toHaveBeenCalled();
    expect(loadEuEtsPressure).not.toHaveBeenCalled();
  });

  it('passes spot comparison semantics to the rendered pathway table', async () => {
    const { SafPathwayComparisonTable: RealTable } = await vi.importActual<typeof import('@/components/saf-pathway-comparison-table')>('@/components/saf-pathway-comparison-table');
    const model = mockReadModel();
    getDashboardReadModel.mockResolvedValue({ ...model, market: { ...model.market,
      values: { ...model.market.values, jet_eu_proxy_usd_per_l: 0.781, usd_per_eur: 1.0678 },
      source_details: { jet_eu_proxy: { source: 'brent-derived', status: 'estimated', as_of: '2026-12-22T00:00:00Z' }, ecb: { source: 'ecb', status: 'live', as_of: '2026-12-23T00:00:00Z' } }
    } });
    render(await DashboardPage({ locale: 'zh' }));
    const props = safTableProps.mock.calls[0][0];
    expect(props.spreadBase).toBe('spot');
    cleanup();
    render(<RealTable {...props} pathways={[]} pathwayDetails={{}} />);
    expect(screen.getByRole('columnheader', { name: '价差（对比航油现价）' })).toBeInTheDocument();
    expect(screen.queryByText('价差（对比含碳成本航油）')).toBeNull();
  });

  it('does not bleed copy across locale files', () => {
    const zh = JSON.stringify(messagesFor('zh').dashboard);
    const de = JSON.stringify(messagesFor('de').dashboard);
    const en = JSON.stringify(messagesFor('en').dashboard);

    expect(en).not.toMatch(/决策驾驶舱|来源溯源|价格趋势|Häufige Fragen|Entscheidungscockpit/);
    expect(de).not.toMatch(/决策驾驶舱|来源溯源|Decision Cockpit|Source posture/);
    expect(zh).toMatch(/决策驾驶舱/);
    expect(en).toMatch(/Decision Cockpit/);
    expect(de).toMatch(/Entscheidungscockpit/);
  });

  it('does not introduce middleware or a /[locale] rewrite', () => {
    const files = [
      'components/dashboard-page.tsx',
      'app/dashboard/page.tsx',
      'app/de/dashboard/page.tsx',
      'app/en/dashboard/page.tsx'
    ];

    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/middleware/i);
      expect(source).not.toMatch(/app\/\[locale\]/);
    }
  });
});
