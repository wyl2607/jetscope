import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GermanyRoadFuelsPanel } from '@/components/germany-road-fuels-panel';
import type { RoadFuelsGermany } from '@/lib/road-fuels-read-model';

const baseInflation: NonNullable<RoadFuelsGermany['inflation']> = {
  period: '2026-08',
  published_at: '2026-09-10',
  cpi_yoy_pct: 2.9,
  energy_yoy_pct: 10.5,
  motor_fuels_yoy_pct: 27.7,
  heating_oil_yoy_pct: 49.6,
  cpi_ex_heating_oil_and_motor_fuels_yoy_pct: 2.0,
  motor_fuels_weight_per_mille: 30.46,
  motor_fuels_contribution_pp: 0.84,
  age_days: 13,
  stale: false,
  source_name: 'Destatis press release 320/2026',
  source_url: 'https://www.destatis.de/EN/Press/2026/09/PE26_320_611.html'
};

const base: RoadFuelsGermany = {
  generated_at: '2026-12-23T12:00:00Z',
  pump: null,
  inflation: baseInflation,
  cost_per_100km: {
    assumptions: { diesel_l_per_100km: 6, petrol_l_per_100km: 7, ev_kwh_per_100km: 18 },
    diesel_eur: null,
    petrol_eur: null,
    ev_home_eur: null,
    ev_home_reference_eur: null,
    electricity: null,
    electricity_reference: null
  }
};

function staleData(): RoadFuelsGermany {
  return { ...base, inflation: { ...baseInflation, age_days: 60, stale: true } };
}

const pump = {
  week: '2026-12-22',
  fetched_at: '2026-12-23T12:00:00Z',
  source_name: 'ADAC',
  source_url: 'https://www.adac.de/',
  euro95: {
    with_tax_eur_per_l: 1.789,
    ex_tax_eur_per_l: 1.1,
    tax_share_pct: 38.5,
    change_4w_pct: 1.2,
    change_52w_pct: null
  },
  diesel: {
    with_tax_eur_per_l: 1.659,
    ex_tax_eur_per_l: 1.05,
    tax_share_pct: 36.7,
    change_4w_pct: -0.5,
    change_52w_pct: 2.3
  }
};

describe('GermanyRoadFuelsPanel', () => {
  it.each(['zh', 'en', 'de'] as const)('wraps both tables in a horizontal scroll container (%s)', (locale) => {
    render(<GermanyRoadFuelsPanel locale={locale} data={{ ...base, pump }} />);

    const tables = screen.getAllByRole('table');
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      expect(table.parentElement?.className).toContain('overflow-x-auto');
    }
  });

  it('shows the stale notice in English when inflation is stale', () => {
    render(<GermanyRoadFuelsPanel locale="en" data={staleData()} />);

    expect(
      screen.getByText('Stale: German CPI for 2026-08 is 60 days old, counted from the end of the data month.')
    ).toBeTruthy();
  });

  it('shows the stale notice in Chinese when inflation is stale', () => {
    render(<GermanyRoadFuelsPanel locale="zh" data={staleData()} />);

    expect(screen.getByText('数据陈旧：2026-08 德国 CPI 已过去 60 天（按该月月底计算）。')).toBeTruthy();
  });

  it('shows the stale notice in German when inflation is stale', () => {
    render(<GermanyRoadFuelsPanel locale="de" data={staleData()} />);

    expect(screen.getByText('Veraltet: Deutscher CPI für 2026-08 ist 60 Tage alt (gerechnet ab Monatsende).')).toBeTruthy();
  });

  it('does not show the notice when inflation is not stale', () => {
    render(<GermanyRoadFuelsPanel locale="en" data={base} />);

    expect(screen.queryByText(/Stale:/)).toBeNull();
    expect(screen.getByText(/2026-08: German CPI 2\.9% YoY/)).toBeTruthy();
  });
});
