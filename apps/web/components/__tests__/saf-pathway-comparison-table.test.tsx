import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SafPathwayComparisonTable, pathwayDetailsFromComparison, splitSpreadLabel } from '@/components/saf-pathway-comparison-table';
import { esgSafJetReference } from '@/lib/esg-saf-economics';
import { analysisFxFigure, toPathwayCostRow } from '@/lib/pathways-read-model';

const hefaFixture = toPathwayCostRow(
  {
    pathway_key: 'hefa',
    display_name: 'HEFA',
    net_cost_low_usd_per_l: 1.8,
    net_cost_high_usd_per_l: 2.2,
    spread_low_pct: 10,
    spread_high_pct: 20,
    status: 'inflection'
  },
  { asOf: null, basis: 'assumption', method: 'test fixture pathway cost' }
);

const hefaSingleCostFixture = toPathwayCostRow(
  {
    pathway_key: 'hefa',
    display_name: 'HEFA',
    net_cost_low_usd_per_l: 1.49,
    net_cost_high_usd_per_l: 1.49,
    spread_low_pct: 10,
    spread_high_pct: 20,
    status: 'inflection'
  },
  { asOf: null, basis: 'assumption', method: 'test fixture pathway cost' }
);

const hefaSingleSpreadFixture = toPathwayCostRow(
  {
    pathway_key: 'hefa',
    display_name: 'HEFA',
    net_cost_low_usd_per_l: 1.8,
    net_cost_high_usd_per_l: 2.2,
    spread_low_pct: 15,
    spread_high_pct: 15,
    status: 'inflection'
  },
  { asOf: null, basis: 'assumption', method: 'test fixture pathway cost' }
);

const hefaSingleBothFixture = toPathwayCostRow(
  {
    pathway_key: 'hefa',
    display_name: 'HEFA',
    net_cost_low_usd_per_l: 1.49,
    net_cost_high_usd_per_l: 1.49,
    spread_low_pct: 15,
    spread_high_pct: 15,
    status: 'inflection'
  },
  { asOf: null, basis: 'assumption', method: 'test fixture pathway cost' }
);

describe('SafPathwayComparisonTable', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['with_carbon', '价差（对比含碳成本航油）', '价差（对比航油现价）'],
    ['spot', '价差（对比航油现价）', '价差（对比含碳成本航油）']
  ] as const)('names the %s comparison base and keeps the table scroll contained', (spreadBase, label, other) => {
    render(<SafPathwayComparisonTable spreadBase={spreadBase} selectedPathwayKey="hefa" pathways={[hefaFixture]} pathwayDetails={{}} />);
    const header = screen.getByRole('columnheader', { name: label });
    expect(screen.queryByRole('columnheader', { name: /^价差$/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: other })).toBeNull();
    expect(header).toHaveClass('whitespace-normal');
    expect(header.querySelector('span')).toHaveClass('block', 'whitespace-nowrap');
    expect(header.closest('table')?.parentElement).toHaveClass('overflow-x-auto');
    const cell = screen.getByText('10.0%').closest('td')!;
    expect(cell).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('10.0%')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('20.0%')).toHaveClass('whitespace-nowrap');
  });

  it('allows scenario spreads to wrap between numbers and before the assumption marker', () => {
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} pathwayDetails={{}} assumed wrapSpread />);
    const cell = screen.getByText('10.0%').closest('td')!;
    expect(cell).not.toHaveClass('whitespace-nowrap');
    expect(screen.getByText('10.0%')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('20.0%')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText('（假设）')).toHaveClass('whitespace-nowrap');
    expect(cell.querySelector('wbr')).toBeInTheDocument();
  });

  it('overrides only the verdict with warning text', () => {
    const { rerender } = render(<SafPathwayComparisonTable spreadBase="spot" selectedPathwayKey="hefa" pathways={[{ ...hefaFixture, status: 'competitive' }]} pathwayDetails={{}} reviewStatus="需复核（碳价已过期）" />);
    expect(screen.getByText('需复核（碳价已过期）')).toHaveClass('text-warning');
    expect(screen.queryByText('competitive')).toBeNull();
    const costBefore = screen.getByText('1.80 USD/L').closest('td')!.innerHTML;
    const spreadBefore = screen.getByText('10.0%').closest('td')!.innerHTML;
    expect(screen.getByText('10.0%').closest('td')).toHaveTextContent('10.0% 至 20.0%');
    expect(screen.getByText('10.0%').closest('td')).not.toHaveTextContent('（假设）');
    rerender(<SafPathwayComparisonTable spreadBase="spot" selectedPathwayKey="hefa" pathways={[{ ...hefaFixture, status: 'competitive' }]} pathwayDetails={{}} />);
    expect(screen.getByText('competitive')).toHaveClass('text-success');
    expect(screen.getByText('1.80 USD/L').closest('td')!.innerHTML).toBe(costBefore);
    expect(screen.getByText('10.0%').closest('td')!.innerHTML).toBe(spreadBefore);
  });

  it('splits ASCII bracket labels before the bracket', () => {
    expect(splitSpreadLabel('Spread (vs spot jet price)')).toEqual(['Spread ', '(vs spot jet price)']);
  });

  it('renders without crashing', () => {
    const { container } = render(
      <SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} />
    );

    expect(container.firstChild).not.toBeNull();
  });

  it('suppresses pathway verdicts and marks spreads when inputs are assumed', () => {
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[{ ...hefaFixture, status: 'competitive' }]} assumed />);

    expect(screen.getByText('需复核（含假设输入）')).toBeInTheDocument();
    const row = screen.getByRole('link', { name: /HEFA · 项目经济性/ }).closest('tr')!;
    expect(row.querySelectorAll('td')[4]).toHaveTextContent('需复核（含假设输入）');
    expect(row.querySelectorAll('td')[5]).toHaveTextContent('10.0% 至 20.0%（假设）');
    expect(screen.queryByText('competitive')).toBeNull();
  });

  it('links each SAF row to its external preset and labels the estimated reference with sources', () => {
    const reference = esgSafJetReference({
      generated_at: '2026-10-02T00:00:00Z',
      source_status: { overall: 'live' },
      values: { jet_eu_proxy_usd_per_l: 1.2, usd_per_eur: 1.25 },
      source_details: {
        jet_eu_proxy: { source: 'brent-derived', status: 'estimated', as_of: '2026-09-30T00:00:00Z' },
        ecb: { source: 'ecb', status: 'stale', as_of: '2026-09-29T00:00:00Z' }
      }
    });
    const rows = ['hefa', 'atj', 'ft', 'ptl'].map((key) => ({
      ...hefaFixture, pathway_key: key, display_name: key.toUpperCase()
    }));
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={rows} pathwayDetails={{}} projectJetReference={reference} />);
    const presets = ['HEFA_EU', 'ATJ_Brazil', 'FT_biomass_DE', 'PtL_EU_2025'];
    const links = screen.getAllByRole('link', { name: /项目经济性/ });
    expect(links).toHaveLength(4);
    links.forEach((link, index) => {
      expect(link).toHaveAttribute('href', `https://esg.meichen.beauty/saf?preset=${presets[index]}&jet_fuel_price_eur_per_litre=0.9600`);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });
    expect(screen.getByText('0.9600 EUR/L')).toBeInTheDocument();
    expect(screen.getByText('估算（estimated）')).toBeInTheDocument();
    expect(screen.getByText(/EUR\/L = EU/).textContent).toContain('ecb（陈旧（stale），2026-09-29T00:00:00Z）');
    expect(screen.getByText(/外部模型/)).toBeInTheDocument();
  });

  it('shows an observed ECB conversion rate with its value, unit, precision and date', () => {
    const fx = analysisFxFigure({
      usd_per_eur: 1.0695,
      status: 'live',
      basis: 'observed',
      as_of: '2026-12-24T15:00:00Z',
      source: 'ecb'
    });
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} pathwayDetails={{}} fx={fx} />);
    const line = screen.getByText(/换算汇率/);
    expect(line).toHaveTextContent('1.0695 USD/EUR');
    expect(line.querySelector('[data-testid="figure-basis-observed"]')).not.toBeNull();
    const stamp = line.querySelector('time');
    expect(stamp).not.toBeNull();
    expect(stamp).toHaveAttribute('dateTime', '2026-12-24T15:00:00Z');
  });

  it('marks the built-in assumption rate as a scenario assumption without a date', () => {
    const fx = analysisFxFigure({
      usd_per_eur: 1.1435,
      status: 'missing',
      basis: 'assumption',
      as_of: null,
      source: '内置假设汇率 / built-in assumption FX'
    });
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} pathwayDetails={{}} fx={fx} />);
    const line = screen.getByText(/换算汇率/);
    expect(line).toHaveTextContent('1.1435 USD/EUR');
    const mark = line.querySelector('[data-testid="figure-basis-assumption"]');
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute('title', 'ECB 汇率不可用，使用内置假设汇率');
    expect(line.querySelector('time')).toBeNull();
  });

  it('omits the conversion-rate line when an old response has no fx field', () => {
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} pathwayDetails={{}} />);
    expect(screen.queryByText(/换算汇率/)).toBeNull();
  });

  it('discloses missing price prefill and still provides a preset link', () => {
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} pathwayDetails={{}} />);
    expect(screen.getByRole('link', { name: /HEFA · 项目经济性/ })).toHaveAttribute('href', 'https://esg.meichen.beauty/saf?preset=HEFA_EU');
    expect(screen.getByText(/航煤参考价缺失/)).toBeInTheDocument();
  });

  it('renders source-trust column when sources provided', () => {
    const { getByText } = render(
      <SafPathwayComparisonTable spreadBase="with_carbon"
        selectedPathwayKey="hefa"
        pathways={[hefaFixture]}
        sources={{
          hefa: {
            sourceType: 'market_feed',
            confidencePct: 80,
            confidenceLabel: '高',
            freshnessLabel: '2026-06-01 · daily',
            fallbackUsed: false,
            sourceName: null,
            sourceUrl: null
          }
        }}
      />
    );

    const header = getByText('来源可信度');
    expect(header).not.toBeNull();
    expect(header).toHaveClass('min-w-48', 'md:min-w-0');
    expect(getByText(/market_feed/).closest('td')).toHaveClass('min-w-48', 'md:min-w-0');
  });

  it('links the published source when a pathway has one', () => {
    const { getByRole } = render(
      <SafPathwayComparisonTable spreadBase="with_carbon"
        selectedPathwayKey="hefa"
        pathways={[hefaFixture]}
        sources={{
          hefa: {
            sourceType: 'official',
            confidencePct: 80,
            confidenceLabel: '高',
            freshnessLabel: '2026-02-26 · annual',
            fallbackUsed: false,
            sourceName: 'EASA 2026 Briefing Note',
            sourceUrl: 'https://www.easa.europa.eu/en/downloads/143282/en'
          }
        }}
      />
    );
    expect(getByRole('link', { name: 'EASA 2026 Briefing Note' })).toHaveAttribute(
      'href',
      'https://www.easa.europa.eu/en/downloads/143282/en'
    );
  });

  it('renders pathway attributes from mocked API data and labels CO2 reduction as a scenario assumption', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        generated_at: '2026-12-24T00:00:00Z',
        rows: [
          {
            pathway_key: 'hefa',
            carbon_reduction_pct: 73,
            maturity_level: 'commercial'
          }
        ]
      })
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} />);

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url) === '/api/pathways/compare?fossil_jet_usd_per_l=1')).toBe(true);
    });
    expect(screen.getByText('73%')).toBeInTheDocument();
    const co2Header = screen.getByRole('columnheader', { name: 'CO₂ 减排' });
    expect(co2Header).toHaveClass('min-w-24', 'md:min-w-0');
    const co2Cell = screen.getByText('73%').closest('td')!;
    expect(co2Cell).toHaveClass('min-w-24', 'md:min-w-0');
    expect(co2Cell).toHaveTextContent('情景假设');
    expect(co2Cell.querySelector('[title]')).toHaveAttribute(
      'title',
      '模型内置的生命周期减排假设，未附来源，不是实测'
    );
    expect(screen.getByText('商业化')).toBeInTheDocument();
  });

  it('always derives CO2 reduction as an assumption even when the response has generated_at', () => {
    const details = pathwayDetailsFromComparison({
      generated_at: '2026-12-24T00:00:00Z',
      rows: [{ pathway_key: 'hefa', carbon_reduction_pct: 70, maturity_level: 'commercial' }]
    });
    expect(details.hefa.carbonReduction).toMatchObject({
      value: 70,
      unit: '%',
      basis: 'assumption',
      asOf: null,
      method: '模型内置的生命周期减排假设，未附来源，不是实测'
    });
  });

  describe('net cost rendering', () => {
    it('renders single value when low equals high', () => {
      render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaSingleCostFixture]} />);

      const netCostCell = screen.getByText((content) => content.includes('1.49 USD/L')).closest('td');
      expect(netCostCell).toBeInTheDocument();
      expect(netCostCell?.textContent).toContain('1.49 USD/L');
      expect(netCostCell?.textContent).not.toContain('–');
    });

    it('renders range when low differs from high', () => {
      render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} />);

      const netCostCell = screen.getByText((content) => content.includes('1.80 USD/L')).closest('td');
      expect(netCostCell).toBeInTheDocument();
      expect(netCostCell?.textContent).toContain('1.80 USD/L');
      expect(netCostCell?.textContent).toContain('2.20 USD/L');
      expect(netCostCell?.textContent).toContain('–');
    });
  });

  describe('spread rendering', () => {
    it('renders single value when low equals high', () => {
      render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaSingleSpreadFixture]} />);

      const spreadCell = screen.getByText('15.0%').closest('td');
      expect(spreadCell).toBeInTheDocument();
      expect(spreadCell?.textContent).toContain('15.0%');
      expect(spreadCell?.textContent).not.toContain('至');
    });

    it('renders range when low differs from high', () => {
      render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaFixture]} />);

      const spreadCell = screen.getByText((content) => content.includes('10.0%')).closest('td');
      expect(spreadCell).toBeInTheDocument();
      expect(spreadCell?.textContent).toContain('10.0%');
      expect(spreadCell?.textContent).toContain('20.0%');
      expect(spreadCell?.textContent).toContain('至');
    });
  });

  it('renders single value for both net cost and spread when both are equal', () => {
    render(<SafPathwayComparisonTable spreadBase="with_carbon" selectedPathwayKey="hefa" pathways={[hefaSingleBothFixture]} />);

    const netCostCell = screen.getByText('1.49 USD/L').closest('td');
    const spreadCell = screen.getByText('15.0%').closest('td');
    expect(netCostCell?.textContent).not.toContain('–');
    expect(spreadCell?.textContent).not.toContain('至');
  });
});
