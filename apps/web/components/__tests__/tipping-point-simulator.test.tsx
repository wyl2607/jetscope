import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TippingPointSimulator } from '@/components/tipping-point-simulator';
import { assumed } from '@/lib/figure';
import { toPathwayCostRow } from '@/lib/pathways-read-model';

describe('TippingPointSimulator', () => {
  it('preserves the existing null-decision rendering for other pages', () => {
    render(<TippingPointSimulator tippingPoint={null} decision={null} reserveWeeks={assumed({ value: 3, unit: 'weeks', sourceId: 'test', method: 'fixture' })} />);
    expect(screen.getAllByText('0%')).toHaveLength(5);
    expect(screen.queryByText('分析结果暂不可用')).toBeNull();
  });

  it('renders without crashing', () => {
    const decision = {
      signal: 'cut_capacity',
      probabilities: {
        raise_fares: 0.2,
        cut_capacity: 0.3,
        buy_spot_saf: 0.1,
        sign_long_term_offtake: 0.25,
        ground_routes: 0.15
      }
    };

    const tippingPoint = {
      generatedAt: new Date().toISOString(),
      effectiveFossilJetUsdPerL: 1.3,
      signal: 'inflection',
      inputs: {
        fossilJetUsdPerL: 1.2,
        carbonPriceEurPerT: 80,
        subsidyUsdPerL: 0.2,
        blendRatePct: 2
      },
      pathways: [
        toPathwayCostRow(
          {
            pathway_key: 'hefa',
            display_name: 'HEFA',
            net_cost_low_usd_per_l: 1.8,
            net_cost_high_usd_per_l: 2.1,
            spread_low_pct: 10,
            spread_high_pct: 20,
            status: 'inflection'
          },
          { asOf: null, basis: 'assumption', method: 'test fixture pathway cost' }
        )
      ]
    };

    const { container } = render(
      <TippingPointSimulator
        tippingPoint={tippingPoint}
        decision={decision}
        reserveWeeks={assumed({
          value: 3.5,
          unit: 'weeks',
          sourceId: 'test',
          method: 'test fixture reserve',
          precision: 1
        })}
      />
    );

    expect(container.firstChild).not.toBeNull();
    expect(container.textContent).toContain('价差（对比含碳成本航油）');
    expect(container.textContent).not.toContain('价差（对比航油现价）');
  });

  it('marks the status and spread as requiring review for assumed inputs', () => {
    const { container } = render(
      <TippingPointSimulator
        tippingPoint={{
          generatedAt: null,
          effectiveFossilJetUsdPerL: 1.47,
          signal: 'premium',
          inputs: { fossilJetUsdPerL: 0.781, carbonPriceEurPerT: 95, subsidyUsdPerL: 0, blendRatePct: 6 },
          pathways: [toPathwayCostRow({ pathway_key: 'hefa', display_name: 'HEFA', net_cost_low_usd_per_l: 1.8, net_cost_high_usd_per_l: 2.2, spread_low_pct: 42, spread_high_pct: 42, status: 'premium' }, { asOf: null, basis: 'assumption', method: 'fixture' })]
        }}
        decision={{ signal: 'premium', probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 } }}
        reserveWeeks={assumed({ value: 3, unit: 'weeks', sourceId: 'test', method: 'fixture' })}
        assumed
      />
    );
    expect(container.textContent).toContain('需复核（含假设输入）');
    expect(container.querySelector('tbody tr:first-child td:last-child')?.textContent).toBe('1.80 USD/L（假设）');
    expect(container.textContent).toContain('概率基于假设输入计算');
    expect(container.textContent).not.toContain('premium');
  });
});
