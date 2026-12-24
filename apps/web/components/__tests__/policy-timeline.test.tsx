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
