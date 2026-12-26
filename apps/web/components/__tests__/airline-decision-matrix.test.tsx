import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AirlineDecisionMatrix } from '@/components/airline-decision-matrix';
import { assumed } from '@/lib/figure';

describe('AirlineDecisionMatrix', () => {
  it('preserves the existing empty state for callers outside the scenarios dashboard', () => {
    render(<AirlineDecisionMatrix decision={null} reserveWeeks={assumed({ value: 3, unit: 'weeks', sourceId: 'test', method: 'fixture' })} pathwayKey="hefa" />);
    expect(screen.getByText('决策模型暂不可用。')).toBeInTheDocument();
  });

  it('renders without crashing', () => {
    const decision = {
      signal: 'cut_capacity',
      saf_premium_pct: 18.2,
      saf_premium_basis: 'market_reference' as const,
      saf_reference_period: '2025',
      method: 'heuristic_scenario' as const,
      probabilities: {
        raise_fares: 0.2,
        cut_capacity: 0.3,
        buy_spot_saf: 0.1,
        sign_long_term_offtake: 0.25,
        ground_routes: 0.15
      }
    };

    const { container } = render(
      <AirlineDecisionMatrix
        decision={decision}
        reserveWeeks={assumed({
          value: 3.2,
          unit: 'weeks',
          sourceId: 'test',
          method: 'test fixture reserve',
          precision: 1
        })}
        pathwayKey="hefa"
      />
    );

    expect(container.firstChild).not.toBeNull();
    expect(screen.getByText('+18.2%')).toHaveClass('whitespace-nowrap');
    expect(screen.getByText(/SAF 买方溢价/)).toHaveTextContent('SAF 买方溢价（对比含碳成本航油）+18.2%（EASA 2025 市场参考价）· 概率为启发式情景，不是观测');
  });

  it('uses container-sized card columns and keeps body copy below the title row', () => {
    render(
      <AirlineDecisionMatrix
        decision={{
          signal: 'cut_capacity',
          probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 }
        }}
        reserveWeeks={assumed({ value: 3, unit: 'weeks', sourceId: 'test', method: 'fixture' })}
        pathwayKey="hefa"
      />
    );

    const grid = Array.from(document.querySelectorAll('div')).find((element) =>
      element.className.split(/\s+/).includes('@min-[20rem]:grid-cols-2')
    );
    expect(grid).toHaveClass('grid-cols-1', '@min-[20rem]:grid-cols-2', '@min-[36rem]:grid-cols-3');
    expect(grid?.parentElement).toHaveClass('@container');

    const title = screen.getByRole('heading', { name: '提高票价' });
    const body = screen.getByText('将燃油与碳成本压力传导到票价。');
    expect(title.parentElement).not.toContainElement(body);
    expect(body.parentElement).toBe(title.closest('article'));
  });

  it('shows the applied EU ETS SAF allowance coverage in the premium basis line', () => {
    const decision = {
      signal: 'incremental_adjustment',
      saf_premium_pct: 28.4,
      saf_premium_basis: 'production_cost' as const,
      saf_reference_period: null,
      saf_allowance_coverage_pct: 50,
      method: 'heuristic_scenario' as const,
      probabilities: {
        raise_fares: 0.2,
        cut_capacity: 0.3,
        buy_spot_saf: 0.1,
        sign_long_term_offtake: 0.25,
        ground_routes: 0.15
      }
    };

    render(
      <AirlineDecisionMatrix
        decision={decision}
        reserveWeeks={assumed({
          value: 3.2,
          unit: 'weeks',
          sourceId: 'test',
          method: 'test fixture reserve',
          precision: 1
        })}
        pathwayKey="hefa"
      />
    );

    expect(
      screen.getByText(/SAF 买方溢价/)
    ).toHaveTextContent('SAF 买方溢价（对比含碳成本航油）+28.4%（生产成本估算，已计 EU ETS SAF 配额补贴 50%）· 概率为启发式情景，不是观测');
  });

  it('marks the decision badge and probabilities as assumed when inputs are assumed', () => {
    render(
      <AirlineDecisionMatrix
        decision={{
          signal: 'cut_capacity',
          probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 },
          saf_premium_pct: 18.2,
          saf_premium_basis: 'market_reference',
          saf_reference_period: '2025'
        }}
        reserveWeeks={assumed({ value: 3, unit: 'weeks', sourceId: 'test', method: 'fixture' })}
        pathwayKey="hefa"
        assumed
      />
    );
    expect(screen.getByText('需复核（含假设输入）')).toBeInTheDocument();
    expect(screen.getByText(/SAF 买方溢价/)).toHaveTextContent('SAF 买方溢价（对比含碳成本航油）+18.2%（假设）（EASA 2025 市场参考价）');
    expect(screen.getByText(/概率基于假设输入计算/)).toBeInTheDocument();
  });
  it('marks probabilities without premium metadata when the decision is assumed', () => {
    render(
      <AirlineDecisionMatrix
        decision={{
          signal: 'cut_capacity',
          probabilities: { raise_fares: 0.2, cut_capacity: 0.3, buy_spot_saf: 0.1, sign_long_term_offtake: 0.25, ground_routes: 0.15 },
        }}
        reserveWeeks={assumed({ value: 3, unit: 'weeks', sourceId: 'test', method: 'fixture' })}
        pathwayKey="hefa"
        assumed
      />
    );
    expect(screen.getByText('需复核（含假设输入）')).toBeInTheDocument();
    expect(screen.getByText(/概率基于假设输入计算/)).toBeInTheDocument();
  });
});
