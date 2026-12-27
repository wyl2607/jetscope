import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TransitionReadinessDashboard } from '@/components/transition-readiness-dashboard';
import { derived, missing } from '@/lib/figure';
import { messagesFor } from '@/lib/i18n';

function stubReadinessFetches() {
  const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/pathways/compare')) {
      return { ok: true, json: async () => ({ rows: [] }) };
    }
    if (url.startsWith('/api/analysis/tipping-point')) {
      return {
        ok: true,
        json: async () => ({
          generated_at: null,
          signal: 'fossil_still_advantaged',
          inputs: { fossil_jet_usd_per_l: 1.2, carbon_price_eur_per_t: 80, subsidy_usd_per_l: 0.2, blend_rate_pct: 2 },
          effective_fossil_jet_usd_per_l: 1.3,
          pathways: []
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        generated_at: null,
        signal: 'incremental_adjustment',
        inputs: { fossil_jet_usd_per_l: 1.2, reserve_weeks: 4, carbon_price_eur_per_t: 80, pathway_key: 'hefa' },
        probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 }
      })
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const baseProps = {
  assumedInputs: [] as const,
  initialTippingPoint: {
    generated_at: null,
    signal: 'fossil_still_advantaged',
    inputs: { fossil_jet_usd_per_l: 1.2, carbon_price_eur_per_t: 80, subsidy_usd_per_l: 0.2, blend_rate_pct: 2 },
    effective_fossil_jet_usd_per_l: 1.3,
    pathways: []
  },
  initialDecision: {
    generated_at: null,
    signal: 'incremental_adjustment',
    inputs: { fossil_jet_usd_per_l: 1.2, reserve_weeks: 4, carbon_price_eur_per_t: 80, pathway_key: 'hefa' },
    probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 }
  },
  initialReserve: null,
  policyTargets: []
};

const derivedReference = derived({
  value: 0.781 / 1.0678,
  unit: 'EUR/L',
  sourceId: 'saf-tipping-model',
  asOf: '2026-12-22T00:00:00Z',
  precision: 4,
  method: 'EUR/L = EU jet USD/L ÷ ECB USD/EUR'
});

describe('TransitionReadinessDashboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders without crashing', () => {
    const { container } = render(
      <TransitionReadinessDashboard
        assumedInputs={[]}
        initialTippingPoint={{
          generated_at: new Date().toISOString(),
          signal: 'inflection',
          inputs: {
            fossil_jet_usd_per_l: 1.2,
            carbon_price_eur_per_t: 80,
            subsidy_usd_per_l: 0.2,
            blend_rate_pct: 2
          },
          effective_fossil_jet_usd_per_l: 1.3,
          pathways: [
            {
              pathway_key: 'hefa',
              display_name: 'HEFA',
              net_cost_low_usd_per_l: 1.8,
              net_cost_high_usd_per_l: 2.1,
              spread_low_pct: 8,
              spread_high_pct: 15,
              status: 'inflection'
            }
          ]
        }}
        initialDecision={{
          generated_at: new Date().toISOString(),
          signal: 'cut_capacity',
          inputs: {
            fossil_jet_usd_per_l: 1.2,
            reserve_weeks: 4,
            carbon_price_eur_per_t: 80,
            pathway_key: 'hefa'
          },
          probabilities: {
            raise_fares: 0.2,
            cut_capacity: 0.3,
            buy_spot_saf: 0.1,
            sign_long_term_offtake: 0.25,
            ground_routes: 0.15
          }
        }}
        initialReserve={{
          coverage_weeks: 4,
          coverage_days: 28,
          region: 'eu',
          stress_level: 'normal',
          estimated_supply_gap_pct: 5,
          source_type: 'model',
          source_name: 'mock',
          generated_at: new Date().toISOString(),
          confidence_score: 0.85
        }}
        policyTargets={[
          {
            year: 2030,
            saf_share_pct: derived({
              value: 6,
              unit: '%',
              sourceId: 'policy-targets',
              asOf: null,
              precision: 1,
              method: 'RefuelEU mandatory SAF blending target (statutory mandate, not a scenario assumption)'
            }),
            synthetic_share_pct: derived({
              value: 1.2,
              unit: '%',
              sourceId: 'policy-targets',
              asOf: null,
              precision: 1,
              method: 'RefuelEU mandatory synthetic aviation fuel blending target (statutory mandate, not a scenario assumption)'
            }),
            label: 'Target'
          }
        ]}
        projectJetReference={derivedReference}
      />
    );

    expect(container.firstChild).not.toBeNull();
    expect(screen.getByRole('columnheader', { name: '价差（对比含碳成本航油）' })).toBeInTheDocument();
    expect(container.textContent).not.toContain('价差（对比航油现价）');
    expect(screen.getByText('最优路径').closest('article')).toHaveTextContent('价差（对比含碳成本航油） 8.0% 至 15.0%');
    expect(screen.getByText('最接近临界点').parentElement?.parentElement).toHaveTextContent('当前价差（对比含碳成本航油） 8.0% 至 15.0%');
  });

  it('loads pathway metadata from the existing comparison API', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/pathways/compare')) {
        return { ok: true, json: async () => ({ rows: [] }) };
      }
      if (url.startsWith('/api/analysis/tipping-point')) {
        return {
          ok: true,
          json: async () => ({
            generated_at: null,
            signal: 'fossil_still_advantaged',
            inputs: { fossil_jet_usd_per_l: 1.2, carbon_price_eur_per_t: 80, subsidy_usd_per_l: 0.2, blend_rate_pct: 2 },
            effective_fossil_jet_usd_per_l: 1.3,
            pathways: []
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          generated_at: null,
          signal: 'incremental_adjustment',
          inputs: { fossil_jet_usd_per_l: 1.2, reserve_weeks: 4, carbon_price_eur_per_t: 80, pathway_key: 'hefa' },
          probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 }
        })
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <TransitionReadinessDashboard
        assumedInputs={[]}
        initialTippingPoint={{
          generated_at: null,
          signal: 'fossil_still_advantaged',
          inputs: { fossil_jet_usd_per_l: 1.2, carbon_price_eur_per_t: 80, subsidy_usd_per_l: 0.2, blend_rate_pct: 2 },
          effective_fossil_jet_usd_per_l: 1.3,
          pathways: []
        }}
        initialDecision={{
          generated_at: null,
          signal: 'incremental_adjustment',
          inputs: { fossil_jet_usd_per_l: 1.2, reserve_weeks: 4, carbon_price_eur_per_t: 80, pathway_key: 'hefa' },
          probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 }
        }}
        initialReserve={null}
        policyTargets={[]}
        projectJetReference={derivedReference}
      />
    );

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/pathways/compare'))).toBe(true);
    });
  });

  it('shows the derived EUR/L jet reference instead of reporting it missing', async () => {
    const fetchMock = stubReadinessFetches();

    render(<TransitionReadinessDashboard {...baseProps} projectJetReference={derivedReference} />);

    expect(screen.getByText('0.7314 EUR/L')).toBeInTheDocument();
    expect(screen.queryByText(/航煤参考价缺失/)).toBeNull();

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/pathways/compare'))).toBe(true);
    });
  });

  it('reports a missing jet reference without inventing a EUR/L value', async () => {
    const fetchMock = stubReadinessFetches();
    const reference = missing({
      unit: 'EUR/L',
      sourceId: 'saf-tipping-model',
      reason: messagesFor('zh').saf_project_economics.missing_reference
    });

    render(<TransitionReadinessDashboard {...baseProps} projectJetReference={reference} />);

    expect(screen.getByText(/航煤参考价缺失/)).toBeInTheDocument();
    expect(screen.queryByText(/\d+\.\d+ EUR\/L/)).toBeNull();

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/pathways/compare'))).toBe(true);
    });
  });
});
