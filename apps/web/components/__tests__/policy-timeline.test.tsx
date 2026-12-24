import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PolicyTimeline } from '@/components/policy-timeline';

describe('PolicyTimeline', () => {
  it('renders without crashing', () => {
    const { container } = render(<PolicyTimeline currentTimestamp={Date.now()} />);
    expect(container.firstChild).not.toBeNull();
  });

  it.each([
    ['zh', '距该里程碑还有', '年', '距下一里程碑还有'],
    ['de', 'Noch', 'bis zu diesem Meilenstein', 'bis zum nächsten Meilenstein']
  ] as const)(
    'counts years from the reference year to each future milestone in %s',
    (locale, prefix, suffix, oldWording) => {
      const { container } = render(
        <PolicyTimeline
          locale={locale}
          currentTimestamp={new Date('2026-12-24T12:00:00Z').getTime()}
        />
      );
      const text = container.textContent ?? '';

      const expected =
        locale === 'zh'
          ? ['距该里程碑还有 1 年', '距该里程碑还有 4 年', '距该里程碑还有 9 年', '距该里程碑还有 24 年']
          : [
              'Noch 1 Jahr bis zu diesem Meilenstein',
              'Noch 4 Jahre bis zu diesem Meilenstein',
              'Noch 9 Jahre bis zu diesem Meilenstein',
              'Noch 24 Jahre bis zu diesem Meilenstein'
            ];
      for (const copy of expected) {
        expect(text).toContain(copy);
      }
      expect(text).not.toContain(oldWording);
      expect(text).not.toContain(`${prefix} 0 ${suffix}`);
      if (locale === 'de') {
        expect(text).not.toContain('Noch 1 Jahre');
      }
      const counts = text.match(locale === 'zh' ? /距该里程碑还有/g : /Noch /g) ?? [];
      expect(counts).toHaveLength(4);
    }
  );

  describe('UTC reference year and date', () => {
    const restoreTz = (previousTz: string | undefined) => {
      if (previousTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTz;
      }
    };

    it('uses the UTC year and date around New Year in America/Los_Angeles', () => {
      const previousTz = process.env.TZ;
      try {
        process.env.TZ = 'America/Los_Angeles';
        const timestamp = new Date('2027-01-01T02:00:00Z').getTime();
        const date = new Date(timestamp);
        expect(date.getFullYear()).toBe(2026);
        expect(date.getUTCFullYear()).toBe(2027);
        expect(date.getFullYear()).not.toBe(date.getUTCFullYear());

        const { container } = render(<PolicyTimeline currentTimestamp={timestamp} />);
        const text = container.textContent ?? '';

        expect(text).toContain('2027/1/1');
        expect(text).toMatch(/2027\s*◆ 当前年份/);
        expect(text).not.toContain('距该里程碑还有 0 年');
        expect(text).toContain('距该里程碑还有 3 年');
        expect((text.match(/距该里程碑还有/g) ?? [])).toHaveLength(3);
      } finally {
        restoreTz(previousTz);
      }
    });

    it('uses the UTC year and date around New Year in Europe/Berlin', () => {
      const previousTz = process.env.TZ;
      try {
        process.env.TZ = 'Europe/Berlin';
        const timestamp = new Date('2026-12-31T23:30:00Z').getTime();
        const date = new Date(timestamp);
        expect(date.getFullYear()).toBe(2027);
        expect(date.getUTCFullYear()).toBe(2026);
        expect(date.getFullYear()).not.toBe(date.getUTCFullYear());

        const { container } = render(<PolicyTimeline currentTimestamp={timestamp} />);
        const text = container.textContent ?? '';

        expect(text).toContain('2026/12/31');
        expect(text).toMatch(/2026\s*◆ 当前年份/);
        expect(text).not.toContain('距该里程碑还有 0 年');
        expect(text).toContain('距该里程碑还有 1 年');
        expect((text.match(/距该里程碑还有/g) ?? [])).toHaveLength(4);
      } finally {
        restoreTz(previousTz);
      }
    });
  });

  it('renders German labels when locale is German', () => {
    const { getByText, queryByText } = render(
      <PolicyTimeline locale="de" currentTimestamp={new Date('2026-06-03T12:00:00Z').getTime()} />
    );

    // The heading moved to the wrapping Panel when this became a bare artifact,
    // so the locale is asserted through the copy the component still owns: the
    // reference-date line, the milestones and the current-year marker.
    expect(getByText(/Regulatorische Ziele auf Basis der Marktdaten vom/)).toBeTruthy();
    expect(getByText('EU SAF-Mandat tritt in Kraft')).toBeTruthy();
    expect(getByText('Aktuelles Jahr')).toBeTruthy();
    expect(queryByText('政策里程碑时间线')).toBeNull();
    expect(queryByText('Policy-Meilenstein-Zeitlinie')).toBeNull();
  });
});
