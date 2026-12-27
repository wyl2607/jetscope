'use client';

import { useState, useMemo } from 'react';
import { FigureValue } from '@/components/figure-value';
import { formatFigure, type Figure } from '@/lib/figure';

type PricePoint = {
  as_of: string;
  value: number; // figure-contract-lint-ignore: 时序图序列点，provenance 由外层 PriceTrendData 承载
};

type MarketEvent = {
  date: string;
  label: string;
  type: 'lufthansa' | 'breakeven' | 'shock';
};

type PriceTrendData = {
  metric_key: string;
  unit: string;
  latest_value: Figure;
  latest_as_of: string | null;
  change_pct_1d: Figure;
  change_pct_7d: Figure;
  change_pct_30d: Figure;
  quality?: string | null;
  points: PricePoint[];
};

type ChartLocale = 'zh' | 'de' | 'en';

type Props = {
  metrics: Record<string, PriceTrendData>;
  events?: MarketEvent[];
  isLoading?: boolean;
  error?: string | null;
  locale?: ChartLocale;
};

type TimeWindow = '1d' | '7d' | '30d' | 'all';

type MetricMeta = {
  label: string;
  shortLabel: string;
  axisUnit: string;
  explanation: string;
  comparison: string;
};

const TIME_WINDOWS: Array<{ key: TimeWindow; label: string; days: number | null }> = [ // figure-contract-lint-ignore: time window selector option, not a measurement
  { key: '1d', label: '近1天', days: 1 },
  { key: '7d', label: '近7天', days: 7 },
  { key: '30d', label: '近30天', days: 30 },
  { key: 'all', label: '全部历史', days: null }
];

const WINDOW_LABELS: Record<ChartLocale, Record<TimeWindow, string>> = {
  zh: { '1d': '近1天', '7d': '近7天', '30d': '近30天', all: '全部历史' },
  de: { '1d': 'Letzter Tag', '7d': 'Letzte 7 Tage', '30d': 'Letzte 30 Tage', all: 'Gesamte Historie' },
  en: { '1d': 'Last day', '7d': 'Last 7 days', '30d': 'Last 30 days', all: 'All history' }
};

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type WindowCopy = {
  heading: (label: string) => string;
  samples: (count: string, dates: string) => string;
  sampleJoiner: string;
  noDates: string;
  changeWithRange: (change: string, start: string, end: string) => string;
  changeOnly: (change: string) => string;
  note: string;
  coverage: (coverage: string, targetDays: string | null, accumulating: boolean) => string;
  axis: (unit: string) => string;
};

const WINDOW_COPY: Record<ChartLocale, WindowCopy> = {
  zh: {
    heading: (label) => `当前窗口：${label}`,
    samples: (count, dates) => `样本 ${count} 个，日期 ${dates}。`,
    sampleJoiner: '至',
    noDates: '暂无',
    changeWithRange: (change, start, end) =>
      `窗口内变化 ${change}（从首个样本 ${start} 算到 ${end}）。`,
    changeOnly: (change) => `窗口内变化 ${change}。`,
    note: '1日/7日/30日涨跌以往前相应天数的值为起点（取该日或之前最近同口径样本），起算日不同，数字可能不一致。',
    coverage: (coverage, targetDays, accumulating) => {
      const target = targetDays ? ` / 目标 ${targetDays} 天` : '';
      const status = accumulating
        ? ' 该窗口仍在积累中，未用模拟数据补齐。'
        : ' 当前窗口已有足够本地覆盖。';
      return `数据覆盖：本地历史约 ${coverage}${target}。${status}`;
    },
    axis: (unit) =>
      `左轴：${unit}；横轴：本地历史日期。若某个窗口样本不足，图表会保留可用历史点而不伪造数据。`
  },
  de: {
    heading: (label) => `Aktuelles Fenster: ${label}`,
    samples: (count, dates) =>
      count === '1' ? `Stichproben: 1, Datum ${dates}.` : `Stichproben: ${count}, Daten ${dates}.`,
    sampleJoiner: 'bis',
    noDates: 'n/a',
    changeWithRange: (change, start, end) =>
      `Veränderung im Fenster: ${change} (vom ersten Wert am ${start} bis zum letzten am ${end}).`,
    changeOnly: (change) => `Veränderung im Fenster: ${change}.`,
    note: 'Hinweis: 1-/7-/30-Tage-Änderungen starten beim letzten vergleichbaren Wert am oder vor dem jeweiligen Stichtag; da der Starttag abweicht, können die Zahlen voneinander abweichen.',
    coverage: (coverage, targetDays, accumulating) => {
      const target = targetDays ? ` / Ziel ${targetDays} Tage` : '';
      const status = accumulating
        ? ' Dieses Fenster wird noch aufgebaut; es wurden keine simulierten Daten ergänzt.'
        : ' Das aktuelle Fenster ist lokal ausreichend abgedeckt.';
      return `Datenabdeckung: lokale Historie ca. ${coverage}${target}.${status}`;
    },
    axis: (unit) =>
      `Linke Achse: ${unit}; X-Achse: Datum der lokalen Historie. Reicht ein Fenster nicht für genügend Punkte, zeigt das Diagramm verfügbare historische Punkte, ohne Daten zu erfinden.`
  },
  en: {
    heading: (label) => `Current window: ${label}`,
    samples: (count, dates) =>
      count === '1' ? `Samples: 1, date ${dates}.` : `Samples: ${count}, dates ${dates}.`,
    sampleJoiner: 'to',
    noDates: 'n/a',
    changeWithRange: (change, start, end) =>
      `Change in window: ${change} (from first sample on ${start} to last on ${end}).`,
    changeOnly: (change) => `Change in window: ${change}.`,
    note: 'Note: 1d/7d/30d changes start from the last comparable value on or before the respective prior date; because the start dates differ, the figures may not match.',
    coverage: (coverage, targetDays, accumulating) => {
      const target = targetDays ? ` / target ${targetDays} days` : '';
      const status = accumulating
        ? ' This window is still accumulating; no simulated data was filled in.'
        : ' The current window has sufficient local coverage.';
      return `Data coverage: local history approx. ${coverage}${target}.${status}`;
    },
    axis: (unit) =>
      `Left axis: ${unit}; horizontal axis: local history dates. If a window has too few samples, the chart keeps the available history points and does not invent data.`
  }
};

const METRIC_META: Record<string, MetricMeta> = {
  brent_usd_per_bbl: {
    label: '布伦特原油',
    shortLabel: '布伦特',
    axisUnit: 'USD/bbl',
    explanation: '全球原油基准价，用于判断航油成本压力是否由上游原油驱动。',
    comparison: '适合与全球航油、欧盟航油代理价一起看，确认炼厂价差是否正在扩大。'
  },
  jet_usd_per_l: {
    label: '全球航油均价',
    shortLabel: '全球航油',
    axisUnit: 'USD/L',
    explanation: '全球 Jet-A 价格，用来判断航空燃料的基准成本走势。',
    comparison: '和欧盟航油代理价对比，可以看欧洲区域是否出现额外供应溢价。'
  },
  jet_eu_proxy_usd_per_l: {
    label: '欧盟航油代理价',
    shortLabel: '欧盟航油',
    axisUnit: 'USD/L',
    explanation: '欧洲航油代理价格，更贴近本页的储备压力和 SAF 替代判断。',
    comparison: '和全球航油均价对比，可以识别欧洲本地紧张程度；和 SAF 成本对比可判断拐点距离。'
  },
  carbon_proxy_usd_per_t: {
    label: '碳价代理',
    shortLabel: '碳价',
    axisUnit: 'USD/tCO2',
    explanation: '碳成本会推高化石航油的有效成本，因此会提前 SAF 盈亏平衡点。',
    comparison: '可与欧盟 ETS 配额走势一起看，判断碳成本是否在加速进入燃油决策。'
  }
};

function metricMetaFor(metricKey: string, unit?: string): MetricMeta {
  if (METRIC_META[metricKey]) return METRIC_META[metricKey];
  if (metricKey.includes('ets')) {
    return {
      label: '欧盟 ETS 配额',
      shortLabel: 'EU ETS',
      axisUnit: unit || 'EUR/tCO2',
      explanation: '欧盟排放配额价格，是欧洲航空碳成本压力的重要参考。',
      comparison: '和碳价代理一起看，可以判断代理值是否偏离实际 ETS 市场。'
    };
  }
  if (metricKey.includes('rotterdam')) {
    return {
      label: '鹿特丹航油',
      shortLabel: '鹿特丹',
      axisUnit: unit || 'USD/L',
      explanation: '鹿特丹航油反映欧洲枢纽现货压力，可作为欧盟航油代理价的复核点。',
      comparison: '和欧盟航油代理价、全球航油均价对比，可以识别欧洲供应紧张是否局部放大。'
    };
  }
  if (metricKey.includes('germany')) {
    return {
      label: '德国价格溢价',
      shortLabel: '德国溢价',
      axisUnit: unit || '%',
      explanation: '德国市场溢价用于观察区域燃油成本是否高于全球基准。',
      comparison: '和欧盟航油代理价一起看，可以判断区域溢价是否和欧洲供应压力同步。'
    };
  }

  const humanized = metricKey
    .replace(/_/g, ' ')
    .replace(/\busd\b/gi, 'USD')
    .replace(/\beur\b/gi, 'EUR');
  return {
    label: humanized,
    shortLabel: humanized,
    axisUnit: unit || 'value',
    explanation: '该指标来自本地历史库，适合用于辅助判断趋势方向。',
    comparison: '建议和布伦特原油、全球航油、欧盟航油代理价放在同一决策语境中复核。'
  };
}

function finiteSortedPoints(points: PricePoint[]): PricePoint[] {
  return (points ?? [])
    .filter((point) => Number.isFinite(point.value) && !Number.isNaN(new Date(point.as_of).getTime()))
    .sort((a, b) => new Date(a.as_of).getTime() - new Date(b.as_of).getTime());
}

function coverageDaysFor(points: PricePoint[]): number {
  const finitePoints = finiteSortedPoints(points);
  if (finitePoints.length <= 1) return 0;

  const startTime = new Date(finitePoints[0].as_of).getTime();
  const endTime = new Date(finitePoints[finitePoints.length - 1].as_of).getTime();
  return Math.max(0, (endTime - startTime) / (24 * 60 * 60 * 1000));
}

function formatCoverageDays(days: number, locale: ChartLocale): string { // figure-contract-lint-ignore: internal formatter parameter, not a prop
  if (days >= 1) {
    const value = locale === 'de' ? days.toFixed(1).replace('.', ',') : days.toFixed(1);
    if (locale === 'de') return `${value} Tage`;
    if (locale === 'en') return `${value} days`;
    return `${value} 天`;
  }
  if (days > 0) {
    const minutes = Math.max(1, Math.round(days * 24 * 60));
    if (locale === 'de') return `${minutes} Minuten`;
    if (locale === 'en') return `${minutes} minutes`;
    return `${minutes} 分钟`;
  }
  if (locale === 'de') return 'unter 1 Minute';
  if (locale === 'en') return 'under 1 minute';
  return '不足 1 分钟';
}

function filterPointsByWindow(points: PricePoint[], timeWindow: TimeWindow): PricePoint[] {
  const finitePoints = finiteSortedPoints(points);
  const windowConfig = TIME_WINDOWS.find((item) => item.key === timeWindow);
  if (!windowConfig?.days || finitePoints.length <= 1) return finitePoints;

  const latestTime = Math.max(...finitePoints.map((point) => new Date(point.as_of).getTime()));
  const cutoffTime = latestTime - windowConfig.days * 24 * 60 * 60 * 1000;
  const windowPoints = finitePoints.filter((point) => new Date(point.as_of).getTime() >= cutoffTime);
  return windowPoints.length >= 2 ? windowPoints : finitePoints.slice(-Math.min(finitePoints.length, windowConfig.days));
}

function formatDateLabel(value?: string): string {
  if (!value) return '暂无';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function formatWindowDate(value: string | undefined, locale: ChartLocale, fallback: string): string {
  if (!value) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const day = parsed.getUTCDate();
  const month = parsed.getUTCMonth();
  const year = parsed.getUTCFullYear();
  if (locale === 'zh') {
    return `${year}/${String(month + 1).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
  }
  if (locale === 'de') {
    return `${String(day).padStart(2, '0')}.${String(month + 1).padStart(2, '0')}.${year}`;
  }
  return `${day} ${EN_MONTHS[month]} ${year}`;
}

// LineChart component
function LineChart({
  points,
  width = 600,
  height = 300,
  metricKey,
  events = []
}: {
  points: PricePoint[];
  width?: number; // figure-contract-lint-ignore: SVG canvas geometry, not a measurement
  height?: number; // figure-contract-lint-ignore: SVG canvas geometry, not a measurement
  metricKey: string;
  events?: MarketEvent[];
}) {
  const metricMeta = metricMetaFor(metricKey);
  const finitePoints = finiteSortedPoints(points);

  if (finitePoints.length === 0) {
    return (
      <div
        className="flex items-center justify-center rounded-lg border border-line bg-surface-muted p-4 text-muted"
        style={{ width, height }}
      >
        历史点暂不可用
      </div>
    );
  }

  const padding = { top: 20, right: 40, bottom: 40, left: 60 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;

  // Find min/max for scaling
  const values = finitePoints.map((p) => p.value);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const valueRange = maxValue - minValue;
  const safeYRange = valueRange > 0 ? valueRange : Math.max(Math.abs(maxValue) * 0.1, 1);
  const paddingRange = safeYRange * 0.1;

  const yMin = valueRange > 0 ? minValue - paddingRange : minValue - safeYRange / 2;
  const yMax = valueRange > 0 ? maxValue + paddingRange : maxValue + safeYRange / 2;
  const chartYRange = yMax - yMin;

  // Convert data points to pixel coordinates
  const getX = (index: number) => padding.left + (index / (finitePoints.length - 1 || 1)) * chartWidth; // figure-contract-lint-ignore: chart coordinate mapping, not a measurement
  const getY = (value: number) => padding.top + chartHeight - ((value - yMin) / chartYRange) * chartHeight; // figure-contract-lint-ignore: chart coordinate mapping, not a measurement

  const formatAxisValue = (value: number) => { // figure-contract-lint-ignore: internal formatter parameter, not a prop
    if (metricMeta.axisUnit.includes('%')) return `${value.toFixed(1)}%`;
    if (metricMeta.axisUnit.includes('/L')) return value.toFixed(2);
    return value.toFixed(0);
  };

  // Generate SVG path for line
  const pathData = finitePoints
    .map((point, index) => {
      const x = getX(index);
      const y = getY(point.value);
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`;
    })
    .join(' ');

  // Parse dates for event markers
  const pointDates = finitePoints.map((p) => new Date(p.as_of).toISOString().split('T')[0]);
  const startDate = pointDates[0];
  const endDate = pointDates[pointDates.length - 1] ?? startDate;

  return (
    <svg width={width} height={height} className="rounded-lg bg-surface">
      {/* Grid lines */}
      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
        <line
          key={`grid-${ratio}`}
          x1={padding.left}
          y1={padding.top + chartHeight * ratio}
          x2={width - padding.right}
          y2={padding.top + chartHeight * ratio}
          className="stroke-line"
          strokeWidth="1"
          strokeDasharray="4"
        />
      ))}

      {/* Y-axis labels */}
      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
        const value = yMax - (yMax - yMin) * ratio;
        return (
          <text
            key={`label-${ratio}`}
            x={padding.left - 10}
            y={padding.top + chartHeight * ratio + 5}
            textAnchor="end"
            fontSize="12"
            className="fill-muted"
          >
            {formatAxisValue(value)}
          </text>
        );
      })}

      {/* Y-axis */}
      <line className="stroke-line-strong" x1={padding.left} y1={padding.top} x2={padding.left} y2={padding.top + chartHeight} strokeWidth="2" />
      <text className="fill-muted" x={padding.left} y={12} fontSize="11">
        左轴：{metricMeta.axisUnit}
      </text>

      {/* X-axis */}
      <line className="stroke-line-strong" x1={padding.left} y1={padding.top + chartHeight} x2={width - padding.right} y2={padding.top + chartHeight} strokeWidth="2" />
      <text className="fill-muted" x={width - padding.right} y={padding.top + chartHeight - 8} textAnchor="end" fontSize="11">
        横轴：日期
      </text>

      {/* Data points */}
      {finitePoints.map((point, index) => (
        <circle
          key={`point-${index}`}
          cx={getX(index)}
          cy={getY(point.value)}
          r="3"
          className="fill-accent stroke-line-strong"
          strokeWidth="1"
        />
      ))}

      {/* Line path */}
      <path d={pathData} className="stroke-accent fill-none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

      {/* Event markers */}
      {events
        .filter((event) => {
          const eventDate = event.date.split('T')[0];
          return eventDate >= startDate && eventDate <= endDate;
        })
        .map((event, idx) => {
          const eventDate = event.date.split('T')[0];
          const pointIndex = pointDates.indexOf(eventDate);
          if (pointIndex === -1) return null;

          const x = getX(pointIndex);
          const eventColors: Record<MarketEvent['type'], string> = {
            lufthansa: 'fill-warning',
            breakeven: 'fill-success',
            shock: 'fill-danger'
          };

          return (
            <g key={`event-${idx}`}>
              <circle className={eventColors[event.type]} cx={x} cy={padding.top + chartHeight + 10} r="5" opacity="0.7" />
              <text className="fill-muted truncate" x={x} y={padding.top + chartHeight + 25} textAnchor="middle" fontSize="10">
                {event.label.substring(0, 8)}
              </text>
            </g>
          );
        })}

      {/* X-axis labels (start and end dates) */}
      <text className="fill-muted" x={padding.left} y={height - 8} fontSize="12">
        {formatDateLabel(startDate)}
      </text>
      <text className="fill-muted" x={width - padding.right} y={height - 8} textAnchor="end" fontSize="12">
        {formatDateLabel(endDate)}
      </text>
    </svg>
  );
}

// Skeleton loader
function ChartSkeleton() {
  return (
    <div className="animate-pulse space-y-4">
      <div className="h-64 rounded-lg bg-surface-muted"></div>
      <div className="h-6 rounded bg-surface-muted"></div>
    </div>
  );
}

export function PriceTrendsChart({ metrics, events = [], isLoading = false, error = null, locale = 'zh' }: Props) {
  const [selectedMetric, setSelectedMetric] = useState<string>(
    Object.keys(metrics).find((k) => k === 'brent_usd_per_bbl') || Object.keys(metrics)[0] || 'brent_usd_per_bbl'
  );
  const [timeWindow, setTimeWindow] = useState<TimeWindow>('30d');

  const metricKeys = useMemo(() => Object.keys(metrics), [metrics]);

  if (isLoading) {
    return <ChartSkeleton />;
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-warning bg-warning-soft p-6 text-warning">
        <p className="font-medium">价格趋势历史暂不可用</p>
        <p className="mt-1 text-sm text-warning">
          上方仍显示当前回退估算。将趋势变化用于决策前，请先复核来源质量。
        </p>
      </div>
    );
  }

  if (!metricKeys.length) {
    return (
      <div className="rounded-2xl border border-line bg-surface-muted p-6 text-muted">
        <p>暂无可用指标</p>
      </div>
    );
  }

  const data = metrics[selectedMetric];

  if (!data) {
    return (
      <div className="rounded-2xl border border-line bg-surface-muted p-6 text-muted">
        <p>所选指标暂无数据</p>
      </div>
    );
  }

  const selectedMeta = metricMetaFor(selectedMetric, data.unit);
  const windowPoints = filterPointsByWindow(data.points || [], timeWindow);
  const localCoverageDays = coverageDaysFor(data.points || []);
  const firstPoint = windowPoints[0] ?? null;
  const lastPoint = windowPoints[windowPoints.length - 1] ?? null;
  const hasWindowRange = windowPoints.length >= 2 && firstPoint != null && lastPoint != null;
  const windowChange = hasWindowRange && Math.abs(firstPoint.value) > 1e-9
    ? ((lastPoint.value - firstPoint.value) / firstPoint.value) * 100
    : null;
  const activeWindow = TIME_WINDOWS.find((item) => item.key === timeWindow);
  const activeWindowLabel = WINDOW_LABELS[locale][timeWindow] ?? activeWindow?.label ?? '当前窗口';
  const activeWindowNeedsMoreHistory = Boolean(activeWindow?.days && localCoverageDays < activeWindow.days);
  const windowCopy = WINDOW_COPY[locale];
  const firstWindowDate = formatWindowDate(firstPoint?.as_of, locale, windowCopy.noDates);
  const lastWindowDate = formatWindowDate(lastPoint?.as_of, locale, windowCopy.noDates);
  const sampleDates = windowPoints.length === 0
    ? windowCopy.noDates
    : windowPoints.length === 1
      ? firstWindowDate
      : `${firstWindowDate} ${windowCopy.sampleJoiner} ${lastWindowDate}`;

  const getChangeClass = (figure: Figure) => {
    if (figure.value == null) return 'text-muted';
    const magnitude = Math.abs(figure.value);
    if (magnitude >= 20) return 'text-danger';
    if (magnitude >= 10) return 'text-warning';
    return 'text-success';
  };

  /** Signed percent for known rates; unknown stays "—" (never 0). */
  const formatChangeFigure = (figure: Figure) => {
    if (figure.value == null) return formatFigure(figure);
    const sign = figure.value > 0 ? '+' : '';
    return `${sign}${figure.value.toFixed(2)}%`;
  };

  const formatWindowChange = (value: number | null) => { // figure-contract-lint-ignore: window-local arithmetic display, not a prop
    if (value == null) return '—';
    const sign = value > 0 ? '+' : '';
    return `${sign}${value.toFixed(2)}%`;
  };

  return (
    // Bare artifact: card, title and why-line come from the wrapping Panel.
    // The current-metric explainer stays: it changes with the selected series,
    // so it is data, not a heading.
    <div>
      <div className="mb-6 grid gap-4 lg:grid-cols-[1fr_0.75fr]">
        <p className="text-sm leading-6 text-muted">
          切换指标和时间窗口：左轴是当前指标的单位，横轴是本地历史库的日期。
        </p>
        <div className="rounded-xl border border-accent bg-surface p-4 text-sm text-muted">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">当前指标</p>
          <p className="mt-2 font-semibold text-ink">{selectedMeta.label}</p>
          <p className="mt-2 leading-6">{selectedMeta.explanation}</p>
          <p className="mt-2 text-xs leading-5 text-muted">{selectedMeta.comparison}</p>
        </div>
      </div>

      {/* Metric selector */}
      <div className="mb-6 flex flex-wrap gap-2">
        {metricKeys.map((key) => {
          const metric = metrics[key];
          const meta = metricMetaFor(key, metric.unit);
          const isSelected = key === selectedMetric;
          return (
            <button
              key={key}
              onClick={() => setSelectedMetric(key)}
              aria-pressed={isSelected}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                isSelected ? 'bg-accent text-surface hover:bg-ink' : 'border border-line bg-surface text-muted hover:border-line-strong hover:bg-surface-muted'
              }`}
            >
              {meta.shortLabel}
            </button>
          );
        })}
      </div>

      <div className="mb-6 flex flex-wrap gap-2" aria-label="时间窗口">
        {TIME_WINDOWS.map((item) => {
          const isSelected = item.key === timeWindow;
          const isAccumulating = Boolean(item.days && localCoverageDays < item.days);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTimeWindow(item.key)}
              aria-pressed={isSelected}
              className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                isSelected ? 'bg-ink text-surface' : 'border border-line bg-surface text-muted hover:border-line-strong hover:bg-surface-muted'
              }`}
            >
              <span>{item.label}</span>
              {isAccumulating ? <span className="ml-1 opacity-75">积累中</span> : null}
            </button>
          );
        })}
      </div>

      {/* Chart */}
      <div className="mb-6 overflow-x-auto">
        <LineChart points={windowPoints} metricKey={selectedMetric} events={events} width={600} height={300} />
      </div>

      <div className="mb-6 rounded-xl border border-line bg-surface p-4 text-sm text-muted">
        <p className="font-semibold text-ink">{windowCopy.heading(activeWindowLabel)}</p>
        <p className="mt-1">
          {windowCopy.samples(String(windowPoints.length), sampleDates)}{' '}
          {hasWindowRange && windowChange != null
            ? windowCopy.changeWithRange(formatWindowChange(windowChange), firstWindowDate, lastWindowDate)
            : windowCopy.changeOnly(formatWindowChange(windowChange))}
        </p>
        <p className="mt-1 text-xs text-muted">{windowCopy.note}</p>
        <p className={activeWindowNeedsMoreHistory ? 'mt-2 text-sm font-medium text-warning' : 'mt-2 text-sm font-medium text-success'}>
          {windowCopy.coverage(
            formatCoverageDays(localCoverageDays, locale),
            activeWindow?.days ? String(activeWindow.days) : null,
            activeWindowNeedsMoreHistory
          )}
        </p>
        <p className="mt-1 text-xs text-muted">{windowCopy.axis(selectedMeta.axisUnit)}</p>
      </div>

      {/* Metrics display */}
      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-lg border border-line bg-surface p-4">
          <p className="text-sm text-muted">最新值</p>
          <p className="mt-2 text-2xl font-semibold text-ink" data-testid="price-trend-latest">
            <FigureValue figure={data.latest_value} locale="zh" size="inline" showTimestamp={false} />
          </p>
          <p className="mt-1 text-xs text-muted">
            截至 {data.latest_as_of ? new Date(data.latest_as_of).toLocaleString('zh-CN', { timeZone: 'UTC', timeZoneName: 'short' }) : '暂无数据'}
            {data.quality ? ` · ${data.quality}` : ''}
          </p>
        </div>

        <div className="rounded-lg border border-line bg-surface p-4">
          <p className="text-sm text-muted">1日</p>
          <p className={`mt-2 text-xl font-semibold ${getChangeClass(data.change_pct_1d)}`}>
            {formatChangeFigure(data.change_pct_1d)}
          </p>
          {data.change_pct_1d.value == null && data.change_pct_1d.reason ? (
            <p className="mt-1 text-xs text-muted">{data.change_pct_1d.reason}</p>
          ) : null}
        </div>

        <div className="rounded-lg border border-line bg-surface p-4">
          <p className="text-sm text-muted">7日</p>
          <p className={`mt-2 text-xl font-semibold ${getChangeClass(data.change_pct_7d)}`}>
            {formatChangeFigure(data.change_pct_7d)}
          </p>
          {data.change_pct_7d.value == null && data.change_pct_7d.reason ? (
            <p className="mt-1 text-xs text-muted">{data.change_pct_7d.reason}</p>
          ) : null}
        </div>

        <div className="rounded-lg border border-line bg-surface p-4">
          <p className="text-sm text-muted">30日</p>
          <p className={`mt-2 text-xl font-semibold ${getChangeClass(data.change_pct_30d)}`}>
            {formatChangeFigure(data.change_pct_30d)}
          </p>
          {data.change_pct_30d.value == null && data.change_pct_30d.reason ? (
            <p className="mt-1 text-xs text-muted">{data.change_pct_30d.reason}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
