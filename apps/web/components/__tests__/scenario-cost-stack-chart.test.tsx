import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScenarioCostStackChart } from '@/components/scenario-cost-stack-chart';
import { toPathwayCostRow } from '@/lib/pathways-read-model';

describe('ScenarioCostStackChart', () => {
  const tippingPoint = {
    generatedAt: new Date().toISOString(),
    inputs: {
      fossilJetUsdPerL: 1.2,
      carbonPriceEurPerT: 80,
      subsidyUsdPerL: 0.2,
      blendRatePct: 2
    },
    effectiveFossilJetUsdPerL: 1.4,
    signal: 'inflection',
    pathways: [
      toPathwayCostRow(
        {
          pathway_key: 'hefa',
          display_name: 'HEFA',
          net_cost_low_usd_per_l: 1.9,
          net_cost_high_usd_per_l: 2.1,
          spread_low_pct: 8,
          spread_high_pct: 15,
          status: 'inflection'
        },
        { asOf: null, basis: 'assumption', method: 'test fixture pathway cost' }
      )
    ]
  };

  it('renders without crashing', () => {
    const { container } = render(
      <ScenarioCostStackChart tippingPoint={tippingPoint} selectedPathwayKey="hefa" />
    );

    expect(container.firstChild).not.toBeNull();
    expect(container).not.toHaveTextContent('（假设）');
    expect(container).toHaveTextContent('观察到的市场价格');
  });

  it('marks effective and pathway costs when the result is assumed', () => {
    const { container } = render(
      <ScenarioCostStackChart tippingPoint={tippingPoint} selectedPathwayKey="hefa" assumed />
    );

    expect(container).toHaveTextContent('$1.40/L（假设）');
    expect(container).toHaveTextContent('$2.00/L（假设）');
    expect(container).toHaveTextContent('净成本区间 1.90 USD/L–2.10 USD/L（假设）');
    expect(container).toHaveTextContent('观察到的市场价格');
  });

  it('marks only the spot jet value and changes its hint when jet is assumed alone', () => {
    const { container } = render(
      <ScenarioCostStackChart tippingPoint={tippingPoint} selectedPathwayKey="hefa" jetAssumed />
    );

    expect(container).toHaveTextContent('$1.20/L（假设）');
    expect(container).toHaveTextContent('假设输入，不是观察到的市场价格');
    expect(container).toHaveTextContent('$1.40/L');
    expect(container).not.toHaveTextContent('$1.40/L（假设）');
    expect(container).not.toHaveTextContent('净成本区间 1.90–2.10 USD/L（假设）');
  });
});
