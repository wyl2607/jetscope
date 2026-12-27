import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardReadModel } from '@/lib/dashboard-read-model';
import { ScenariosPage } from '@/components/scenarios-page';
import { TransitionReadinessDashboard } from '@/components/transition-readiness-dashboard';
import { derived } from '@/lib/figure';
import { loadPathwayComparison } from '@/lib/pathways-read-model';

vi.mock('@/components/scenario-registry', () => ({ ScenarioRegistry: () => <div>registry</div> }));
vi.mock('@/lib/dashboard-read-model', () => ({ getDashboardReadModel: vi.fn() }));
import { getDashboardReadModel } from '@/lib/dashboard-read-model';

const probabilities = { raise_fares: 0.45, cut_capacity: 0.3, buy_spot_saf: 0.2, sign_long_term_offtake: 0.25, ground_routes: 0.08 };
function apiResult(url: URL) {
  const jet = Number(url.searchParams.get('fossil_jet_usd_per_l'));
  const carbon = Number(url.searchParams.get('carbon_price_eur_per_t'));
  const values = jet === 1.3 && carbon === 95 ? [1.4748, -5.17] : jet === 1.3 && carbon === 80.86 ? [1.4772, 47.98] : jet === 0.781 && carbon === 95 ? [1.4748, 42.32] : jet === 0.781 && carbon === 80.86 ? [1.4772, 47.98] : null;
  if (!values) throw new Error(`Unexpected inputs: ${url}`);
  const [cost, spread] = values;
  const signal = spread < 0 ? 'switch_window_opening' : 'fossil_still_advantaged';
  const status = spread < 0 ? 'competitive' : 'premium';
  return {
    tipping: { generated_at: '2026-12-24T00:00:00Z', effective_fossil_jet_usd_per_l: cost / (1 + spread / 100), signal,
      inputs: { fossil_jet_usd_per_l: jet, carbon_price_eur_per_t: carbon, subsidy_usd_per_l: Number(url.searchParams.get('subsidy_usd_per_l') ?? 0), blend_rate_pct: 6 },
      pathways: [{ pathway_key: 'hefa', display_name: 'HEFA', net_cost_low_usd_per_l: cost, net_cost_high_usd_per_l: cost, spread_low_pct: spread, spread_high_pct: spread, status }] },
    decision: { generated_at: '2026-12-24T00:00:00Z', inputs: { fossil_jet_usd_per_l: jet, carbon_price_eur_per_t: carbon, reserve_weeks: Number(url.searchParams.get('reserve_weeks') ?? 3), pathway_key: 'hefa' }, signal, probabilities },
    comparison: { generated_at: '2026-12-24T00:00:00Z', fossil_jet_usd_per_l: jet, signal: 'no_advantage', rows: [{ pathway_key: 'hefa', name: 'HEFA', status, spread_pct: spread, source: { source_type: 'official', confidence_score: 0.9, cadence: 'daily', updated_at: '2026-12-24', fallback_used: false } }], carbon_sweep: [] }
  };
}
const result = (jet = 0.781, carbon = 95) => apiResult(new URL(`http://test/?fossil_jet_usd_per_l=${jet}&carbon_price_eur_per_t=${carbon}`));
function makeReadModel(published = false): DashboardReadModel {
  return {
    market: { generated_at: '2026-12-24T00:00:00Z', source_status: { overall: 'ok', confidence: 0.9, freshness_minutes: 5, fallback_rate: 0, is_fallback: false },
      values: { brent_usd_per_bbl: 80, jet_eu_proxy_usd_per_l: 0.781, eu_ets_price_eur_per_t: 80.86 },
      source_details: { jet_eu_proxy: { source: 'jet-proxy', status: 'estimated', observed_at: '2026-12-24T00:00:00Z' }, eu_ets: { source: 'eex', status: published ? 'ok' : 'stale', observed_at: published ? '2026-12-24T00:00:00Z' : '2026-12-14T00:00:00Z' } } },
    reserve: { generated_at: '2026-12-24T00:00:00Z', region: 'EU', coverage_days: 21, coverage_weeks: 3, stress_level: 'normal', estimated_supply_gap_pct: null, source_type: 'official', source_name: 'IEA', confidence_score: 0.9 },
    tippingPoint: published ? result(0.781, 80.86).tipping : null, airlineDecision: published ? result(0.781, 80.86).decision : null,
    sourceCoverage: null, aviationEvent: null, marketHealth: null,
    analysisInputs: { fossilJetUsdPerL: 0.781, carbonPriceEurPerT: published ? 80.86 : null, reserveWeeks: 3, jetSourceKey: 'jet_eu_proxy', missingReason: published ? null : 'carbon price stale' },
    scenarioCount: 1, recentScenarioNames: ['Test scenario'], freshnessSignal: { minutes: 5, level: 'fresh', freshMaxMinutes: 60, staleMaxMinutes: 1440 }, topRiskSignal: null, isFallback: false, error: null
  };
}
const ok = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
let handler: ((url: URL) => Promise<Response> | Response | undefined) | undefined;
function analysisUrls() { return vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), 'http://test')).filter((url) => url.pathname.includes('/analysis/')); }
function comparisonRow() { return screen.getByRole('link', { name: /HEFA · 项目经济性/ }).closest('tr')!; }
function cells() { return within(comparisonRow()).getAllByRole('cell'); }
function expectRow(spread: string, assumed: boolean) {
  expect(cells()[5]).toHaveTextContent(spread);
  expect(cells()[5].textContent?.includes('（假设）')).toBe(assumed);
  expect(cells()[4]).toHaveTextContent(assumed ? '需复核（含假设输入）' : 'premium');
}
function mountDashboard(model = makeReadModel(true), assumptions: ('jet' | 'carbon' | 'reserve')[] = []) {
  return render(<TransitionReadinessDashboard initialTippingPoint={model.tippingPoint!} initialDecision={model.airlineDecision!} initialReserve={model.reserve} policyTargets={[]} projectJetReference={derived({ value: 0.7314, unit: 'EUR/L', sourceId: 'test', asOf: null, method: 'fixture' })} assumedInputs={assumptions} />);
}
function deferred() {
  let resolve!: (value: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('zh scenarios result provenance', () => {
  beforeEach(() => {
    handler = undefined;
    vi.mocked(getDashboardReadModel).mockResolvedValue(makeReadModel());
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test');
      const override = handler?.(url);
      if (override) return override;
      if (url.pathname.includes('/policies/')) return ok([]);
      if (url.pathname.endsWith('/market/history')) return ok({ metrics: {} });
      if (url.pathname === '/api/pathways/compare') return ok({ rows: [] });
      const data = apiResult(url);
      if (url.pathname.includes('/tipping-point')) return ok(data.tipping);
      if (url.pathname.includes('/airline-decision')) return ok(data.decision);
      if (url.pathname.endsWith('/pathways/compare')) return ok(data.comparison);
      throw new Error(`Unexpected request: ${url}`);
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('uses the last auction as an assumption without mutating market inputs, and clears the slider note', async () => {
    const model = makeReadModel();
    const original = JSON.stringify(model);
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    handler = (url) => url.pathname.endsWith('/market/history') ? ok({ metrics: { eu_ets_price_eur_per_t: { points: [
      { value: 80.86, as_of: '2026-12-14T23:00:00-01:00', quality: 'observed', source: 'eex-eua-auction' }
    ] } } }) : undefined;
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(4));
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/market/history?window_days=90'))).toBe(true);
    for (const url of analysisUrls()) expect(url.searchParams.get('carbon_price_eur_per_t')).toBe('80.86');
    expect(screen.getAllByText('碳价采用最后拍卖价 80.86 EUR/t（2026-12-15，按假设处理），其余输入为已发布值；需复核后再判断。')).toHaveLength(2);
    expect(screen.getByText(/临界点分析已返回.*最后拍卖价.*80.86/).closest('li')).toHaveTextContent('情景假设');
    expect(screen.getByText(/航司决策分析已返回.*最后拍卖价.*80.86/).closest('li')).toHaveTextContent('情景假设');
    expectRow('48.0%', true);
    expect(JSON.stringify(model)).toBe(original);
    expect(screen.getByText('最后拍卖价 · 2026-12-15')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('碳价（假设）'), { target: { value: '95' } });
    expect(screen.queryByText('最后拍卖价 · 2026-12-15')).toBeNull();
  });

  it('uses the last auction in fallback mode while keeping every input assumed', async () => {
    const model = { ...makeReadModel(), isFallback: true };
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    handler = (url) => url.pathname.endsWith('/market/history') ? ok({ metrics: { eu_ets_price_eur_per_t: { points: [
      { value: 80.86, as_of: '2026-12-14T23:00:00-01:00', quality: 'observed', source: 'eex-eua-auction' }
    ] } } }) : undefined;
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(2));
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/market/history?window_days=90'))).toBe(true);
    for (const url of analysisUrls()) {
      expect(url.searchParams.get('fossil_jet_usd_per_l')).toBe('1.3000');
      expect(url.searchParams.get('carbon_price_eur_per_t')).toBe('80.86');
    }
    expect(document.body.textContent).toContain('最后拍卖价 · 2026-12-15');
    expect(screen.getByText('最后拍卖价 · 2026-12-15')).toBeInTheDocument();
    expect(screen.getByLabelText('化石航油价格（假设）')).toHaveValue('1.3');
    expect(screen.getByLabelText('碳价（假设）')).toHaveValue('80.86');
    expect(screen.getByLabelText('储备周数（假设）')).toHaveValue('3');
  });

  it('keeps 95 when history fails', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue({ ...makeReadModel(), isFallback: true });
    handler = (url) => url.pathname.endsWith('/market/history') ? Promise.reject(new Error('history unavailable')) : undefined;
    render(await ScenariosPage({ locale: 'zh' }));
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/market/history?window_days=90'))).toBe(true);
    for (const url of analysisUrls()) expect(url.searchParams.get('carbon_price_eur_per_t')).toBe('95.00');
    expect(screen.getByLabelText('碳价（假设）')).toHaveValue('95');
    expect(screen.queryByText(/最后拍卖价 ·/)).toBeNull();
  });

  it('does not request history for usable carbon', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(makeReadModel(true));
    render(await ScenariosPage({ locale: 'zh' }));
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/market/history'))).toBe(false);
    expect(screen.queryByText(/最后拍卖价 ·/)).toBeNull();
  });

  it('agrees with the dashboard comparison for the same market, keeping published jet in every request', async () => {
    const model = makeReadModel();
    const dashboard = await loadPathwayComparison({ fossilJetUsdPerL: model.market.values.jet_eu_proxy_usd_per_l!, carbonPriceEurPerT: model.market.values.eu_ets_price_eur_per_t!, subsidyUsdPerL: 0, blendRatePct: 6 });
    expect(dashboard.rows[0].status).toBe('premium');
    const dashboardRequestCount = vi.mocked(fetch).mock.calls.length;
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().some((url) => url.pathname.startsWith('/api/'))).toBe(true));
    expectRow('42.3%', true);
    const scenariosRequests = vi.mocked(fetch).mock.calls.slice(dashboardRequestCount).map(([url]) => new URL(String(url), 'http://test')).filter((url) => !url.pathname.includes('/policies/') && !url.pathname.endsWith('/market/history'));
    expect(scenariosRequests).toHaveLength(5);
    for (const url of scenariosRequests) {
      expect(Number(url.searchParams.get('fossil_jet_usd_per_l'))).toBe(0.781);
      expect(Number(url.searchParams.get('carbon_price_eur_per_t'))).toBe(95);
    }
    expect(document.body.textContent).not.toMatch(/competitive|-5\.2%|inflection|premium/);
    const effective = screen.getByText('有效化石航油成本', { selector: 'p' }).closest<HTMLElement>('.rounded-xl')!;
    expect(within(effective).getByTestId('figure-basis-assumption')).toHaveAttribute('title', expect.stringContaining('碳价'));
    expect(screen.getByText('有效化石航油成本', { selector: 'article > div' }).closest('article')).toHaveTextContent('（假设）');
    expect(screen.getByText('化石航油', { selector: 'article > div' }).closest('article')).not.toHaveTextContent('（假设）');
  });

  it('names replaced inputs and values in the hint, sources and Chinese methods', async () => {
    render(await ScenariosPage({ locale: 'zh' }));
    expect(screen.getAllByText('碳价采用假设值 95 EUR/t，其余输入为已发布值；需复核后再判断。')).toHaveLength(2);
    expect(screen.getByText(/临界点分析已返回.*碳价.*95 EUR\/t/)).toBeInTheDocument();
    expect(screen.getByText(/航司决策分析已返回.*碳价.*95 EUR\/t/)).toBeInTheDocument();
    expect(cells()[1].querySelector('[title]')?.getAttribute('title')).toContain('碳价');
  });

  it('marks effective and midpoint costs for an expired carbon input, but keeps published jet spot unmarked', async () => {
    render(await ScenariosPage({ locale: 'zh' }));
    const chart = screen.getByText('情景成本堆栈').closest('section')!;
    expect(chart).toHaveTextContent(/\$1\.\d{2}\/L（假设）/);
    expect(chart).toHaveTextContent('$1.47/L（假设）');
    expect(chart).toHaveTextContent('净成本区间 1.47 USD/L–1.47 USD/L（假设）');
    expect(chart).not.toHaveTextContent('$0.78/L（假设）');
  });

  it('uses the all-assumed hint only for tipping when jet and carbon are missing', async () => {
    const model = makeReadModel();
    model.analysisInputs = { ...model.analysisInputs, fossilJetUsdPerL: null, carbonPriceEurPerT: null };
    model.market.values.jet_eu_proxy_usd_per_l = null;
    model.market.values.eu_ets_price_eur_per_t = null;
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(4));
    expect(screen.getByText('航油价格采用假设值 1.3 USD/L、碳价采用假设值 95 EUR/t；需复核后再判断。')).toBeInTheDocument();
    expect(screen.getByText('航油价格采用假设值 1.3 USD/L、碳价采用假设值 95 EUR/t，其余输入为已发布值；需复核后再判断。')).toBeInTheDocument();
  });

  it('uses the all-assumed hint for both results when jet, carbon, and reserve are missing', async () => {
    const model = makeReadModel();
    model.analysisInputs = { ...model.analysisInputs, fossilJetUsdPerL: null, carbonPriceEurPerT: null, reserveWeeks: null };
    model.market.values.jet_eu_proxy_usd_per_l = null;
    model.market.values.eu_ets_price_eur_per_t = null;
    model.reserve = null;
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(4));
    expect(screen.getByText('航油价格采用假设值 1.3 USD/L、碳价采用假设值 95 EUR/t；需复核后再判断。')).toBeInTheDocument();
    expect(screen.getByText('航油价格采用假设值 1.3 USD/L、碳价采用假设值 95 EUR/t、储备周数采用假设值 3.0 周；需复核后再判断。')).toBeInTheDocument();
    expect(screen.queryByText(/其余输入为已发布值/)).toBeNull();
  });

  it('keeps carbon when only jet is missing and marks jet precisely', async () => {
    const model = makeReadModel();
    model.analysisInputs = { ...model.analysisInputs, fossilJetUsdPerL: null, carbonPriceEurPerT: 95 };
    model.market.values.jet_eu_proxy_usd_per_l = null;
    model.market.values.eu_ets_price_eur_per_t = 95;
    model.market.source_details!.jet_eu_proxy.status = 'offline';
    model.market.source_details!.eu_ets = { source: 'eex', status: 'ok', observed_at: '2026-12-24T00:00:00Z' };
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(4));
    expectRow('-5.2%', true);
    expect(screen.getByText('化石航油', { selector: 'article > div' }).closest('article')).toHaveTextContent('（假设）');
    expect(screen.getByText('1.300 USD/L')).toBeInTheDocument();
    for (const url of analysisUrls()) expect(Number(url.searchParams.get('carbon_price_eur_per_t'))).toBe(95);
  });

  it.each(['missing', 'unusable'] as const)('uses assumed reserve when reserve is %s without suppressing tipping verdict', async (kind) => {
    const model = makeReadModel(true);
    model.analysisInputs = { ...model.analysisInputs, reserveWeeks: null };
    model.airlineDecision = null;
    model.reserve = kind === 'missing' ? null : { ...model.reserve!, coverage_weeks: 0, coverage_days: 0 };
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    render(await ScenariosPage({ locale: 'zh' }));
    expectRow('48.0%', false);
    expect(screen.getByLabelText('储备周数（假设）')).toHaveValue('3');
    const simulator = screen.getByText('航司响应概率').parentElement!;
    expect(simulator).toHaveTextContent('概率基于假设输入计算');
    const reserve = screen.getByText('储备', { selector: 'p' }).parentElement!;
    expect(within(reserve).getByTestId('figure-basis-assumption')).toBeInTheDocument();
    expect(screen.getByText('航司决策矩阵').parentElement).toHaveTextContent('概率基于假设输入计算');
  });

  it.each(['manual', 'official', 'derived'] as const)('keeps a usable %s reserve and applies only its own assumption status', async (sourceType) => {
    const model = makeReadModel(true);
    model.reserve = { ...model.reserve!, coverage_weeks: 2.86, coverage_days: 20.02, source_type: sourceType, source_name: 'Reserve source', confidence_score: 0.73 };
    model.analysisInputs.reserveWeeks = 2.86;
    model.airlineDecision = null;
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(3));
    for (const url of analysisUrls().filter((url) => url.pathname.includes('airline-decision'))) expect(Number(url.searchParams.get('reserve_weeks'))).toBe(2.86);
    expectRow('48.0%', false);
    const manual = sourceType === 'manual';
    expect(screen.getByLabelText(manual ? '储备周数（假设）' : '储备周数')).toHaveValue('2.86');
    expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent(manual ? '需复核（含假设输入）' : 'Incremental adjustment');
    expect(screen.getByText('航司决策信号', { selector: 'p.js-metric-label' }).closest('.js-metric-card')).toHaveTextContent(manual ? '需复核（含假设输入）' : '渐进调整');
    expect(screen.getByText('数据姿态', { selector: 'p.js-metric-label' }).closest('.js-metric-card')).toHaveTextContent(`${manual ? 1 : 0} 个关键输入使用了假设或不可用数据。`);
    const reserveCard = screen.getByText('储备覆盖', { selector: 'p.js-metric-label' }).closest('.js-metric-card');
    expect(reserveCard).toHaveTextContent('2.9 周');
    expect(reserveCard).toHaveTextContent('Reserve source');
    expect(reserveCard).toHaveTextContent('73%');
    expect(screen.getByText('储备来源：Reserve source · 置信度 73%')).toBeInTheDocument();
    const reserveFigure = screen.getByText('储备', { selector: 'p' }).parentElement!;
    expect(within(reserveFigure).getByTestId(`figure-basis-${manual ? 'assumption' : sourceType === 'official' ? 'observed' : 'derived'}`)).toBeInTheDocument();
    if (manual) {
      expect(document.body.textContent).toContain('储备周数采用假设值 2.9 周，其余输入为已发布值；需复核后再判断。');
      expect(screen.getByText(/航司决策分析已返回.*储备周数.*2.9 周/).closest('li')).toHaveTextContent('情景假设');
      expect(screen.getByText('航司响应概率').parentElement).toHaveTextContent('概率基于假设输入计算');
      expect(within(reserveFigure).getByTestId('figure-basis-assumption')).toHaveAttribute('title', expect.stringContaining('Reserve source'));
    } else {
      expect(document.body.textContent).not.toContain('储备周数采用假设值');
      expect(document.body.textContent).not.toContain('概率基于假设输入计算');
    }
    expect(screen.getByText('储备信号（Reserve source）').closest('li')).toHaveTextContent(manual ? '情景假设' : sourceType === 'official' ? '实测' : '推导');
  });

  it('uses the all-assumed hint with a manual reserve while keeping 2.86 in requests', async () => {
    const model = makeReadModel();
    model.analysisInputs = { ...model.analysisInputs, fossilJetUsdPerL: null, carbonPriceEurPerT: null, reserveWeeks: 2.86 };
    model.reserve = { ...model.reserve!, coverage_weeks: 2.86, source_type: 'manual' };
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(4));
    expect(screen.getByText('航油价格采用假设值 1.3 USD/L、碳价采用假设值 95 EUR/t、储备周数采用假设值 2.9 周；需复核后再判断。')).toBeInTheDocument();
    expect(screen.queryByText(/其余输入为已发布值/)).toBeNull();
    for (const url of analysisUrls().filter((url) => url.pathname.includes('airline-decision'))) expect(Number(url.searchParams.get('reserve_weeks'))).toBe(2.86);
  });

  it('uses published precision and derived cost with premium and 48.0% visible', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue(makeReadModel(true));
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(2));
    expectRow('48.0%', false);
    expect(cells()[1]).toHaveTextContent('1.48 USD/L');
    expect(within(cells()[1]).getByTestId('figure-basis-derived')).toBeInTheDocument();
    expect(within(cells()[1]).queryByTestId('figure-basis-observed')).toBeNull();
    expect(cells()[1]).not.toHaveTextContent(/观测|实测/);
    expect(screen.getByText('0.781 USD/L')).toBeInTheDocument();
    expect(analysisUrls()[0].searchParams.get('fossil_jet_usd_per_l')).toBe('0.7810');
    expect(analysisUrls()[0].searchParams.get('carbon_price_eur_per_t')).toBe('80.86');
  });

  it.each([false, true])('preserves the other endpoint and real inputs when one server endpoint fails (published=%s)', async (published) => {
    const model = makeReadModel(published);
    model.tippingPoint = null;
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    const clients: { url: URL; response: ReturnType<typeof deferred> }[] = [];
    handler = (url) => {
      if (url.pathname.startsWith('/api/analysis/')) {
        const response = deferred(); clients.push({ url, response }); return response.promise;
      }
      if (url.pathname.includes('/tipping-point')) return Promise.reject(new Error('tipping unavailable'));
    };
    render(await ScenariosPage({ locale: 'zh' }));
    expect(screen.queryByRole('link', { name: /HEFA · 项目经济性/ })).toBeNull();
    expect(screen.getByText('转型信号', { selector: 'article > div' }).closest('article')).toHaveTextContent('分析结果暂不可用');
    expect(screen.getByText(/临界点分析.*(?:没有返回结果|无响应)/)).toBeInTheDocument();
    expect(screen.queryByText(/航司决策.*(?:没有返回结果|无响应)/)).toBeNull();
    expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent(published ? 'Incremental adjustment' : '需复核');
    expect(screen.getByLabelText('化石航油价格')).toHaveValue('0.781');
    await act(async () => { for (const { url, response } of clients) response.resolve(ok(url.pathname.includes('tipping-point') ? apiResult(url).tipping : apiResult(url).decision)); });
    await waitFor(() => expectRow(published ? '48.0%' : '42.3%', !published));
    expect(analysisUrls().filter((url) => !url.pathname.startsWith('/api/') && url.pathname.includes('airline-decision'))).toHaveLength(published ? 0 : 1);
    for (const url of analysisUrls()) expect(Number(url.searchParams.get('fossil_jet_usd_per_l'))).toBe(0.781);
    expect(screen.queryByLabelText('化石航油价格（假设）')).toBeNull();
  });

  it.each([false, true])('keeps tipping when only server decision fails (published=%s), then replaces decision placeholder', async (published) => {
    const model = makeReadModel(published);
    model.airlineDecision = null;
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    const clients: { url: URL; response: ReturnType<typeof deferred> }[] = [];
    handler = (url) => {
      if (url.pathname.startsWith('/api/analysis/')) {
        const response = deferred(); clients.push({ url, response }); return response.promise;
      }
      if (url.pathname.includes('/airline-decision')) return Promise.reject(new Error('decision unavailable'));
    };
    render(await ScenariosPage({ locale: 'zh' }));
    expectRow(published ? '48.0%' : '42.3%', !published);
    expect(screen.getAllByText(/航司决策.*(?:没有返回结果|无响应)/)).toHaveLength(2);
    expect(screen.queryByText(/临界点分析.*(?:没有返回结果|无响应)/)).toBeNull();
    await waitFor(() => expect(analysisUrls().some((url) => url.pathname.startsWith('/api/'))).toBe(true));
    expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent('分析结果暂不可用');
    await act(async () => { for (const { url, response } of clients) response.resolve(ok(url.pathname.includes('tipping-point') ? apiResult(url).tipping : apiResult(url).decision)); });
    await waitFor(() => expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent(published ? 'Incremental adjustment' : '需复核'));
    expect(analysisUrls().filter((url) => !url.pathname.startsWith('/api/') && url.pathname.includes('tipping-point'))).toHaveLength(published ? 0 : 1);
    for (const url of analysisUrls()) expect(Number(url.searchParams.get('fossil_jet_usd_per_l'))).toBe(0.781);
  });

  it('sends only the original query keys, adding saf_allowance=none only on server calls', async () => {
    render(await ScenariosPage({ locale: 'zh' }));
    await waitFor(() => expect(analysisUrls().length).toBe(4));
    for (const url of analysisUrls()) {
      const expected = url.pathname.includes('tipping-point') ? ['fossil_jet_usd_per_l', 'carbon_price_eur_per_t', 'subsidy_usd_per_l', 'blend_rate_pct'] : ['fossil_jet_usd_per_l', 'carbon_price_eur_per_t', 'reserve_weeks', 'pathway_key'];
      if (!url.pathname.startsWith('/api/')) expected.push('saf_allowance');
      expect([...url.searchParams.keys()].sort()).toEqual(expected.sort());
      if (!url.pathname.startsWith('/api/')) expect(url.searchParams.get('saf_allowance')).toBe('none');
    }
  });

  it('keeps result provenance during pending changes in both directions and failed refetches', async () => {
    const model = makeReadModel(true);
    model.tippingPoint = result().tipping;
    model.airlineDecision = result().decision;
    const queue: { url: URL; response: ReturnType<typeof deferred> }[] = [];
    handler = (url) => {
      if (!url.pathname.includes('/analysis/')) return undefined;
      const response = deferred(); queue.push({ url, response }); return response.promise;
    };
    mountDashboard(model);
    const finish = async (fail = false) => {
      const pending = queue.splice(0);
      await act(async () => { for (const { url, response } of pending) {
        if (fail) response.reject(new Error('offline'));
        else response.resolve(ok(url.pathname.includes('tipping-point') ? apiResult(url).tipping : apiResult(url).decision));
      } });
    };
    await finish();
    expectRow('42.3%', false);
    fireEvent.change(screen.getByLabelText('化石航油价格'), { target: { value: '1.3' } });
    expectRow('42.3%', false);
    await finish();
    expectRow('-5.2%', true);
    fireEvent.change(screen.getByLabelText('化石航油价格（假设）'), { target: { value: '0.781' } });
    expectRow('-5.2%', true);
    await finish(true);
    expectRow('-5.2%', true);
    fireEvent.change(screen.getByLabelText('化石航油价格'), { target: { value: '1.3' } });
    await finish();
    fireEvent.change(screen.getByLabelText('化石航油价格（假设）'), { target: { value: '0.781' } });
    expectRow('-5.2%', true);
    await finish();
    expectRow('42.3%', false);
    expect(screen.queryByText('需复核（含假设输入）')).toBeNull();
    fireEvent.change(screen.getByLabelText('补贴'), { target: { value: '0.05' } });
    await finish();
    expectRow('42.3%', true);
    expect(screen.getByText('航司决策矩阵').closest('section')).not.toHaveTextContent('需复核（含假设输入）');
    expect(screen.getByText('航司响应概率').parentElement).not.toHaveTextContent('概率基于假设输入计算');
  });

  it('retains mixed inputs and both placeholders when server and client endpoints fail', async () => {
    handler = (url) => url.pathname.includes('/analysis/') ? Promise.reject(new Error('offline')) : undefined;
    render(await ScenariosPage({ locale: 'zh' }));
    expect(screen.getByLabelText('化石航油价格')).toHaveValue('0.781');
    expect(screen.getByLabelText('储备周数')).toHaveValue('3');
    expect(screen.getByLabelText('碳价（假设）')).toHaveValue('95');
    expect(screen.queryByRole('link', { name: /HEFA · 项目经济性/ })).toBeNull();
    expect(screen.getAllByText('分析结果暂不可用').length).toBeGreaterThan(0);
    expect(screen.queryByText('inflection')).toBeNull();
    await waitFor(() => expect(screen.getByText(/保留上次结果及其假设标记/)).toBeInTheDocument());
    for (const url of analysisUrls()) {
      expect(Number(url.searchParams.get('fossil_jet_usd_per_l'))).toBe(0.781);
      expect(Number(url.searchParams.get('carbon_price_eur_per_t'))).toBe(95);
    }
    expect(screen.queryByRole('link', { name: /HEFA · 项目经济性/ })).toBeNull();
    expect(screen.getAllByText('分析结果暂不可用').length).toBeGreaterThan(0);
  });

  it('initializes reserve from decision inputs', () => {
    const model = makeReadModel(true);
    model.airlineDecision!.inputs.reserve_weeks = 4;
    mountDashboard(model);
    expect(screen.getByLabelText('储备周数')).toHaveValue('4');
  });

  it('uses all default inputs only when the read model itself is fallback', async () => {
    vi.mocked(getDashboardReadModel).mockResolvedValue({ ...makeReadModel(), isFallback: true });
    render(await ScenariosPage({ locale: 'zh' }));
    expect(screen.getByLabelText('化石航油价格（假设）')).toHaveValue('1.3');
    expect(screen.getByLabelText('碳价（假设）')).toHaveValue('95');
    expect(screen.getByLabelText('储备周数（假设）')).toHaveValue('3');
    expect(screen.queryByRole('link', { name: /HEFA · 项目经济性/ })).toBeNull();
  });
});


describe('unavailable analysis outputs', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each(['tipping', 'decision', 'both', 'fallback'] as const)('hides only unavailable %s outputs through client failure and recovery', async (failure) => {
    const model = makeReadModel();
    model.isFallback = failure === 'fallback';
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    const real = result();
    const realDecision = { ...real.decision, saf_premium_pct: 18.2, saf_premium_basis: 'market_reference' as const,
      probabilities: { raise_fares: 0.61, cut_capacity: 0.17, buy_spot_saf: 0.11, sign_long_term_offtake: 0.07, ground_routes: 0.04 } };
    const pending: { url: URL; response: ReturnType<typeof deferred> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test');
      if (url.pathname.includes('/policies/')) return ok([]);
      if (url.pathname.endsWith('/market/history')) return ok({ metrics: {} });
      if (url.pathname.includes('/pathways/')) return ok({ rows: [] });
      if (url.pathname.startsWith('/api/')) {
        const response = deferred(); pending.push({ url, response }); return response.promise;
      }
      if (failure === 'both' || url.pathname.includes(failure === 'tipping' ? 'tipping-point' : 'airline-decision')) throw new Error('server offline');
      return ok(url.pathname.includes('tipping-point') ? real.tipping : realDecision);
    }));
    const { container } = render(await ScenariosPage({ locale: 'zh' }));
    const tippingUnavailable = failure !== 'decision';
    const decisionUnavailable = failure !== 'tipping';
    const check = () => {
      expect(screen.getByLabelText(failure === 'fallback' ? '化石航油价格（假设）' : '化石航油价格')).toHaveValue(failure === 'fallback' ? '1.3' : '0.781');
      expect(screen.getByLabelText('碳价（假设）')).toHaveValue('95');
      expect(screen.getByLabelText(failure === 'fallback' ? '储备周数（假设）' : '储备周数')).toHaveValue('3');
      expect(screen.getByText('路径', { selector: 'span' }).closest('label')!.querySelector('select')).toHaveValue('hefa');
      expect(screen.getByText('储备', { selector: 'p' }).parentElement).toHaveTextContent('3.0 weeks');
      expect(screen.getAllByText('分析结果暂不可用').length).toBeGreaterThan(0);
      expect(container.textContent).not.toMatch(/\$1\.00|\$1\.50|1\.00 USD|1\.50 USD|0\.0% 至 15\.0%|(?<![\d.])(?:45|30)%/);
      if (tippingUnavailable) {
        for (const label of ['有效化石航油成本', '最优路径', '转型信号']) {
          const card = screen.getByText(label, { selector: 'article > div' }).closest('article')!;
          expect(card).toHaveTextContent('分析结果暂不可用');
          expect(card).not.toHaveTextContent('1.30');
          expect(card.querySelector('[class*="text-warning"], [class*="text-accent"], [class*="text-success"]')).toBeNull();
        }
        expect(screen.queryByRole('link', { name: /HEFA · 项目经济性/ })).toBeNull();
        expect(screen.getByText('情景成本堆栈').closest('section')!.querySelector('[style]')).toBeNull();
        const priceChart = screen.getByTestId('fuel-vs-saf-price-chart-empty');
        expect(priceChart).toHaveTextContent('分析结果暂不可用');
        expect(priceChart.querySelector('[style]')).toBeNull();
        expect(screen.getByText('最接近临界点').parentElement?.parentElement).toHaveTextContent('分析结果暂不可用');
      } else expectRow('42.3%', true);
      const matrix = screen.getByText('航司决策矩阵').closest('section')!;
      const simulator = screen.getByText('航司响应概率').parentElement!;
      if (decisionUnavailable) {
        expect(matrix).toHaveTextContent('分析结果暂不可用');
        expect(simulator).toHaveTextContent('分析结果暂不可用');
        expect(matrix).not.toHaveTextContent('18.2%');
        expect(simulator).not.toHaveTextContent('0%');
        expect(matrix.querySelector('[style]')).toBeNull();
      } else {
        expect(matrix).toHaveTextContent('61%');
        expect(matrix).toHaveTextContent('+18.2%');
        expect(simulator).toHaveTextContent('61%');
      }
    };
    check();
    await act(async () => { for (const request of pending.splice(0)) {
      const fails = request.url.pathname.includes('tipping-point') ? tippingUnavailable : decisionUnavailable;
      if (fails) request.response.reject(new Error('client offline'));
      else request.response.resolve(ok(request.url.pathname.includes('tipping-point') ? real.tipping : realDecision));
    } });
    expect(screen.getByText(/保留上次结果及其假设标记/)).toBeInTheDocument();
    check();
    fireEvent.change(screen.getByLabelText('补贴'), { target: { value: '0.05' } });
    await act(async () => { for (const request of pending.splice(0)) request.response.resolve(ok(request.url.pathname.includes('tipping-point') ? real.tipping : realDecision)); });
    await waitFor(() => expectRow('42.3%', true));
    expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent('61%');
    expect(screen.getByText('航司响应概率').parentElement).toHaveTextContent('61%');
    expect(screen.getByText('有效化石航油成本', { selector: 'article > div' }).closest('article')).not.toHaveTextContent('分析结果暂不可用');
  });
  it.each(['tipping', 'decision'] as const)('updates successful client %s independently while the other request is pending or fails', async (successful) => {
    const model = makeReadModel();
    model.isFallback = true;
    vi.mocked(getDashboardReadModel).mockResolvedValue(model);
    const requests: { url: URL; response: ReturnType<typeof deferred> }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://test');
      if (!url.pathname.includes('/analysis/')) return ok({ rows: [] });
      const response = deferred(); requests.push({ url, response }); return response.promise;
    }));
    render(await ScenariosPage({ locale: 'zh' }));
    const matching = (url: URL) => url.pathname.includes(successful === 'tipping' ? 'tipping-point' : 'airline-decision');
    const success = requests.find(({ url }) => matching(url))!;
    const failed = requests.find(({ url }) => !matching(url))!;
    await act(async () => success.response.resolve(ok(successful === 'tipping' ? result().tipping : result().decision)));
    const check = () => {
      if (successful === 'tipping') {
        expectRow('42.3%', true);
        expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent('分析结果暂不可用');
      } else {
        expect(screen.getByText('航司决策矩阵').closest('section')).toHaveTextContent('45%');
        expect(screen.getByTestId('fuel-vs-saf-price-chart-empty')).toHaveTextContent('分析结果暂不可用');
      }
    };
    check();
    await act(async () => failed.response.reject(new Error('client offline')));
    check();
    expect(screen.getByText(/保留上次结果及其假设标记/)).toBeInTheDocument();
  });

});
