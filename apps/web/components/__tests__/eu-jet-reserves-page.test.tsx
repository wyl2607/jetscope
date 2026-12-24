import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import EuJetReserveCrisisPage from '@/app/crisis/eu-jet-reserves/page';

vi.mock('@/lib/product-read-model', () => ({ getDashboardReadModel: vi.fn(async () => ({
  market: { generated_at: null, values: {}, source_status: {} }, reserve: null, isFallback: true
})) }));
vi.mock('@/lib/price-trend-chart-read-model', () => ({ getPriceTrendChartReadModel: vi.fn(async () => ({ metrics: [] })) }));
vi.mock('@/components/price-trends-chart', () => ({ PriceTrendsChart: () => null }));

describe('EU jet reserves scenario table', () => {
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
});
