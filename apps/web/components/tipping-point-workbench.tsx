'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import type { Route } from 'next';
import { useRouter, useSearchParams } from 'next/navigation';
import { AirlineDecisionMatrix } from '@/components/airline-decision-matrix';
import { FuelVsSafPriceChart } from '@/components/fuel-vs-saf-price-chart';
import { SafPathwayComparisonTable } from '@/components/saf-pathway-comparison-table';
import { ScenarioCostStackChart } from '@/components/scenario-cost-stack-chart';
import { TippingPointSimulator } from '@/components/tipping-point-simulator';
import { assumed, derived, missing, type Figure } from '@/lib/figure';
import {
  SAF_ALLOWANCE_MODES,
  type AirlineDecisionResponse,
  type DecisionReadModel,
  type SafAllowanceMode,
  type SafMarketCheck,
  type TippingPointReadModel,
  type TippingPointResponse,
  toDecisionReadModel,
  toTippingPointReadModel
} from '@/lib/product-read-model';
import { useCopyToClipboard } from '@/components/use-copy-to-clipboard';

const WORKBENCH_SOURCE_ID = 'saf-tipping-model';

/**
 * Extract a finite numeric seed for a control. Never launders null into 0 —
 * 0 weeks reserve is a crisis signal, not "unknown". Callers must pass a Figure
 * that already carries an assumed/observed value when the control needs a seed.
 */
function figureControlSeed(figure: Figure): number | null {
  return figure.value != null && Number.isFinite(figure.value) ? figure.value : null;
}

function fossilJetFigure(
  value: number, // figure-contract-lint-ignore: constructor input, not a display prop
  seed: Figure,
  userControlled: boolean
): Figure {
  if (!Number.isFinite(value)) {
    return missing({
      unit: 'USD/L',
      sourceId: seed.sourceId || WORKBENCH_SOURCE_ID,
      reason: '化石航油数据缺失',
      basis: 'assumption'
    });
  }
  if (!userControlled && seed.value != null && Math.abs(seed.value - value) < 1e-9) {
    return seed;
  }
  return assumed({
    value,
    unit: 'USD/L',
    sourceId: WORKBENCH_SOURCE_ID,
    precision: 2,
    method: '你的输入（假设值）'
  });
}

function effectiveFossilJetFigure(
  value: number, // figure-contract-lint-ignore: constructor input, not a display prop
  fossilJet: Figure
): Figure {
  if (!Number.isFinite(value)) {
    return missing({
      unit: 'USD/L',
      sourceId: WORKBENCH_SOURCE_ID,
      reason: '化石航油或碳价缺失，无法计算有效化石航油成本',
      basis: 'assumption'
    });
  }
  return derived({
    value,
    unit: 'USD/L',
    sourceId: WORKBENCH_SOURCE_ID,
    asOf: fossilJet.basis === 'assumption' ? null : fossilJet.asOf,
    precision: 2,
    method:
      'effective fossil jet = spot fossil jet + carbon price pressure at selected blend rate, minus subsidy (tipping-point model)'
  });
}

/**
 * Carry reserve through to child artifacts. Keep the seed's provenance when the
 * control still shows that value; once the user moves it, it is a scenario input.
 */
function reserveWeeksFigure(value: number, seed: Figure): Figure { // figure-contract-lint-ignore: constructor input, not a display prop
  if (!Number.isFinite(value)) {
    return missing({
      unit: 'weeks',
      sourceId: seed.sourceId || WORKBENCH_SOURCE_ID,
      reason: '储备周数未知',
      basis: 'assumption'
    });
  }
  if (seed.value != null && Number.isFinite(seed.value) && Math.abs(seed.value - value) < 1e-9) {
    return seed;
  }
  return assumed({
    value,
    unit: 'weeks',
    sourceId: seed.sourceId || WORKBENCH_SOURCE_ID,
    precision: 1,
    method: 'workbench reserve-weeks control (user-adjusted scenario input)'
  });
}

type Props = {
  initialTippingPoint: TippingPointReadModel | null;
  initialMarketCheck?: SafMarketCheck | null;
  initialDecision: DecisionReadModel | null;
  initialReserveWeeks: Figure;
  projectJetReference?: Figure;
  liveDefaults: {
    fossilJetUsdPerL: Figure;
    carbonPriceEurPerT: Figure;
    subsidyUsdPerL: Figure;
    blendRatePct: Figure;
    reserveWeeks: Figure;
    pathwayKey: string;
  };
};

const PATHWAY_KEYS = ['hefa', 'atj', 'ft', 'ptl'] as const;

// EU ETS SAF allowances (Directive 2003/87/EC Art. 3c(6)); off unless the reader opts in.
const ALLOWANCE_LABELS: Record<SafAllowanceMode, string> = {
  none: '不计入',
  statutory: '法定比例（HEFA/ATJ 50%，FT 70%，PtL 95%）',
  remote_airport: '偏远机场 100%'
};

function allowanceMode(value: string | null): SafAllowanceMode {
  return SAF_ALLOWANCE_MODES.includes(value as SafAllowanceMode) ? (value as SafAllowanceMode) : 'none';
}

function finiteNumber(value: string | null, fallback: number, min = 0, max = Number.POSITIVE_INFINITY): number { // figure-contract-lint-ignore: input parsing helper, not a prop
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function boundedNumber(value: string, fallback: number, min: number, max = Number.POSITIVE_INFINITY): number { // figure-contract-lint-ignore: input clamping helper, not a prop
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function formatNumber(value: number, digits = 2): string { // figure-contract-lint-ignore: internal formatter parameter, not a prop
  return value.toFixed(digits);
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body?.detail ?? body?.error ?? `HTTP ${response.status}`);
  }
  return body as T;
}

export function TippingPointWorkbench({
  initialTippingPoint,
  initialMarketCheck = null,
  initialDecision,
  initialReserveWeeks,
  projectJetReference,
  liveDefaults
}: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const { isCopied, copyText, copy, dismissError } = useCopyToClipboard();

  const fossilSeed = figureControlSeed(liveDefaults.fossilJetUsdPerL);
  const carbonSeed = figureControlSeed(liveDefaults.carbonPriceEurPerT);
  const subsidySeed = figureControlSeed(liveDefaults.subsidyUsdPerL);
  const blendSeed = figureControlSeed(liveDefaults.blendRatePct);
  const reserveSeed =
    figureControlSeed(liveDefaults.reserveWeeks) ?? figureControlSeed(initialReserveWeeks);
  const reserveDefaultFigure =
    liveDefaults.reserveWeeks.value != null ? liveDefaults.reserveWeeks : initialReserveWeeks;
  const figureNeedsReview = (figure: Figure) => figure.value == null || figure.basis === 'assumption';
  const tippingAssumed =
    figureNeedsReview(liveDefaults.fossilJetUsdPerL) ||
    figureNeedsReview(liveDefaults.carbonPriceEurPerT);
  const decisionAssumed =
    tippingAssumed ||
    figureNeedsReview(liveDefaults.reserveWeeks) ||
    figureNeedsReview(reserveDefaultFigure);

  const [fossilJetUsdPerL, setFossilJetUsdPerL] = useState(() =>
    fossilSeed == null ? finiteNumber(searchParams.get('fuel'), Number.NaN, 0.1) : finiteNumber(searchParams.get('fuel'), fossilSeed, 0.1)
  );
  const [fossilJetUserControlled, setFossilJetUserControlled] = useState(() => {
    const raw = searchParams.get('fuel');
    if (raw === null) return false;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0.1;
  });
  const [carbonPriceEurPerT, setCarbonPriceEurPerT] = useState(() =>
    carbonSeed == null ? finiteNumber(searchParams.get('carbon'), Number.NaN) : finiteNumber(searchParams.get('carbon'), carbonSeed)
  );
  const [subsidyUsdPerL, setSubsidyUsdPerL] = useState(() =>
    subsidySeed == null ? finiteNumber(searchParams.get('subsidy'), Number.NaN) : finiteNumber(searchParams.get('subsidy'), subsidySeed)
  );
  const [blendRatePct, setBlendRatePct] = useState(() =>
    blendSeed == null ? finiteNumber(searchParams.get('blend'), Number.NaN, 0, 100) : finiteNumber(searchParams.get('blend'), blendSeed, 0, 100)
  );
  const [reserveWeeks, setReserveWeeks] = useState(() =>
    reserveSeed == null
      ? finiteNumber(searchParams.get('reserve'), Number.NaN, 0.1)
      : finiteNumber(searchParams.get('reserve'), reserveSeed, 0.1)
  );
  const [pathwayKey, setPathwayKey] = useState(() => {
    const raw = searchParams.get('pathway') ?? liveDefaults.pathwayKey;
    return PATHWAY_KEYS.includes(raw as (typeof PATHWAY_KEYS)[number]) ? raw : liveDefaults.pathwayKey;
  });
  const [safAllowance, setSafAllowance] = useState<SafAllowanceMode>(() => allowanceMode(searchParams.get('allowance')));
  const [tippingPoint, setTippingPoint] = useState<TippingPointReadModel | null>(initialTippingPoint);
  const [marketCheck, setMarketCheck] = useState<SafMarketCheck | null>(initialMarketCheck);
  const [decision, setDecision] = useState<DecisionReadModel | null>(initialDecision);
  const [status, setStatus] = useState('就绪');
  const [error, setError] = useState<string | null>(null);
  const [adminToken, setAdminToken] = useState('');
  const [scenarioName, setScenarioName] = useState('SAF 拐点情景');

  const query = useMemo(() => {
    const params = new URLSearchParams({ pathway: pathwayKey });
    if (Number.isFinite(fossilJetUsdPerL)) params.set('fuel', formatNumber(fossilJetUsdPerL, 3));
    if (Number.isFinite(carbonPriceEurPerT)) params.set('carbon', formatNumber(carbonPriceEurPerT, 2));
    if (Number.isFinite(subsidyUsdPerL)) params.set('subsidy', formatNumber(subsidyUsdPerL, 3));
    if (Number.isFinite(blendRatePct)) params.set('blend', formatNumber(blendRatePct, 2));
    if (Number.isFinite(reserveWeeks)) params.set('reserve', formatNumber(reserveWeeks, 2));
    if (safAllowance !== 'none') params.set('allowance', safAllowance);
    return params.toString();
  }, [blendRatePct, carbonPriceEurPerT, fossilJetUsdPerL, pathwayKey, reserveWeeks, safAllowance, subsidyUsdPerL]);

  const pathways = tippingPoint?.pathways ?? [];
  const selectedPathway = pathways.find((item) => item.pathway_key === pathwayKey) ?? pathways[0] ?? null;
  const selectedPathwayKey = selectedPathway?.pathway_key ?? pathwayKey;
  const saveDisabledReason = !adminToken ? '输入管理令牌后可保存情景' : null;
  const carbonMissing = !Number.isFinite(carbonPriceEurPerT);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      startTransition(() => {
        router.replace(`/crisis/saf-tipping-point?${query}` as Route, { scroll: false });
      });
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [query, router, startTransition]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      const missingControlNames = [
        !Number.isFinite(fossilJetUsdPerL) ? '化石航油' : null,
        !Number.isFinite(carbonPriceEurPerT) ? '碳价' : null,
        !Number.isFinite(subsidyUsdPerL) ? '补贴' : null,
        !Number.isFinite(blendRatePct) ? '掺混比例' : null,
        !Number.isFinite(reserveWeeks) ? '储备周数' : null
      ].filter((label): label is string => label !== null);
      if (missingControlNames.length > 0) {
        setStatus('等待补全输入');
        setError(`缺少必需输入：${missingControlNames.join('、')}。填写后可计算分析结果。`);
        return;
      }
      setStatus('正在重新计算分析...');
      setError(null);
      try {
        const analysisParams = new URLSearchParams({
          fossil_jet_usd_per_l: String(fossilJetUsdPerL),
          carbon_price_eur_per_t: String(carbonPriceEurPerT),
          subsidy_usd_per_l: String(subsidyUsdPerL),
          blend_rate_pct: String(blendRatePct),
          saf_allowance: safAllowance
        });
        const decisionParams = new URLSearchParams({
          fossil_jet_usd_per_l: String(fossilJetUsdPerL),
          reserve_weeks: String(Math.max(0.1, reserveWeeks)),
          carbon_price_eur_per_t: String(carbonPriceEurPerT),
          pathway_key: selectedPathwayKey,
          saf_allowance: safAllowance
        });
        const [nextTippingPoint, nextDecision] = await Promise.all([
          fetch(`/api/analysis/tipping-point?${analysisParams}`, { cache: 'no-store', signal: controller.signal }).then(
            (response) => parseJsonResponse<TippingPointResponse>(response)
          ),
          fetch(`/api/analysis/airline-decision?${decisionParams}`, { cache: 'no-store', signal: controller.signal }).then(
            (response) => parseJsonResponse<AirlineDecisionResponse>(response)
          )
        ]);
        setTippingPoint(toTippingPointReadModel(nextTippingPoint));
        setMarketCheck(nextTippingPoint.market_check ?? null);
        setDecision(toDecisionReadModel(nextDecision));
        setStatus('分析已更新');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError('分析服务暂时不可用，当前结果保留为本地情景基线。请确认 API 已启动后再重新计算。');
        setStatus('使用情景基线');
      }
    }, 350);

    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [blendRatePct, carbonPriceEurPerT, fossilJetUsdPerL, reserveWeeks, safAllowance, selectedPathwayKey, subsidyUsdPerL]);

  function useLiveValues() {
    // Only apply known values — never write 0 as a stand-in for missing.
    const nextFuel = figureControlSeed(liveDefaults.fossilJetUsdPerL);
    const nextCarbon = figureControlSeed(liveDefaults.carbonPriceEurPerT);
    const nextSubsidy = figureControlSeed(liveDefaults.subsidyUsdPerL);
    const nextBlend = figureControlSeed(liveDefaults.blendRatePct);
    const nextReserve = figureControlSeed(liveDefaults.reserveWeeks);
    if (nextFuel != null) {
      setFossilJetUsdPerL(nextFuel);
      setFossilJetUserControlled(false);
    }
    if (nextCarbon != null) setCarbonPriceEurPerT(nextCarbon);
    if (nextSubsidy != null) setSubsidyUsdPerL(nextSubsidy);
    if (nextBlend != null) setBlendRatePct(nextBlend);
    if (nextReserve != null) setReserveWeeks(nextReserve);
    setPathwayKey(liveDefaults.pathwayKey);
    setStatus(
      nextFuel == null || nextCarbon == null || nextSubsidy == null || nextBlend == null || nextReserve == null
        ? '已应用可用的实时默认值（部分输入仍未知）'
        : '已应用实时市场默认值'
    );
  }

  function handleAdminTokenChange(value: string) {
    setAdminToken(value);
  }

  async function postScenario() {
    const trimmed = scenarioName.trim();
    if (!trimmed) {
      setError('情景名称不能为空');
      return;
    }
    setStatus('正在保存情景...');
    setError(null);
    try {
      // Midpoint is unknown when either band end is null — never launder into 0.
      const low = selectedPathway?.netCostLow.value ?? null;
      const high = selectedPathway?.netCostHigh.value ?? null;
      if (selectedPathway && (low == null || high == null)) {
        setError('所选路径净成本未知，无法写入 baseCostUsdPerLiter。');
        setStatus('保存失败');
        return;
      }
      const payload = {
        name: trimmed,
        preferences: {
          schema_version: 1,
          crudeSource: 'manual',
          carbonSource: 'manual',
          benchmarkMode: 'live-jet-spot',
          carbonPriceEurPerTonne: carbonPriceEurPerT,
          subsidyUsdPerLiter: subsidyUsdPerL,
          tippingPoint: {
            fossilJetUsdPerL,
            carbonPriceEurPerT,
            blendRatePct,
            reserveWeeks,
            pathwayKey: selectedPathwayKey,
            signal: tippingPoint?.signal ?? 'unknown'
          }
        },
        route_edits:
          selectedPathway && low != null && high != null
            ? {
                [selectedPathway.pathway_key]: {
                  name: selectedPathway.display_name,
                  pathway: selectedPathway.pathway_key,
                  baseCostUsdPerLiter: Number(((low + high) / 2).toFixed(4)),
                  co2SavingsKgPerLiter: 0
                }
              }
            : {}
      };
      const response = await fetch('/api/scenarios', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-token': adminToken
        },
        body: JSON.stringify(payload)
      });
      const body = await response.json();
      if (!response.ok) {
        throw new Error(body?.detail ?? body?.error ?? `HTTP ${response.status}`);
      }
      setStatus(`已保存情景“${body.name}”`);
    } catch (err) {
      setError('情景暂时无法保存。请确认管理令牌和 API 服务可用后再试。');
      setStatus('保存失败');
    }
  }

  return (
    <div className="space-y-6 tabular-nums">
      <section>
        <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
          <p className="max-w-2xl text-sm leading-6 text-muted">
            调整市场与政策假设。结果通过现有 FastAPI 分析合约重新计算，URL 会保持可分享。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-ink transition hover:border-accent hover:bg-accent-soft"
              onClick={useLiveValues}
            >
              使用实时值
            </button>
            <button
              type="button"
              className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-ink transition hover:border-accent hover:bg-accent-soft"
              onClick={() => copy(window.location.href)}
            >
              {isCopied ? '已复制' : '复制分享链接'}
            </button>
            <span className="rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-muted" aria-live="polite">
              {isPending ? '正在更新 URL...' : status}
            </span>
          </div>
        </div>

        {error ? (
          <p className="mb-4 rounded-xl border border-warning bg-warning-soft px-3 py-2 text-xs text-warning">
            {error}
          </p>
        ) : null}

        {copyText ? (
          <div className="mb-4 flex items-center justify-between rounded-xl border border-warning bg-warning-soft px-3 py-2 text-xs text-warning">
            <span>您的浏览器不支持自动复制，请手动复制以下链接：</span>
            <input
              readOnly
              value={copyText}
              className="ml-2 flex-1 rounded bg-surface px-2 py-1 text-ink"
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              onClick={dismissError}
              className="ml-2 text-warning hover:text-ink"
            >
              关闭
            </button>
          </div>
        ) : null}

        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            <span>化石航油 USD/L</span>
            {fossilJetUserControlled ? (
              <span className="ml-2 normal-case tracking-normal text-warning">你的输入（假设值）</span>
            ) : !Number.isFinite(fossilJetUsdPerL) ? (
              <span className="ml-2 normal-case tracking-normal text-warning">数据缺失</span>
            ) : liveDefaults.fossilJetUsdPerL.basis === 'assumption' ? (
              <span className="ml-2 normal-case tracking-normal text-warning">假设值</span>
            ) : null}
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              type="number"
              min="0.1"
              step="0.01"
              value={Number.isFinite(fossilJetUsdPerL) ? fossilJetUsdPerL : ''}
              onChange={(event) => {
                setFossilJetUserControlled(true);
                setFossilJetUsdPerL((current) => boundedNumber(event.target.value, current, 0.1));
              }}
            />
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            <span>碳价 EUR/t</span>
            {!Number.isFinite(carbonPriceEurPerT) ? (
              <span className="ml-2 normal-case tracking-normal text-warning">数据缺失</span>
            ) : liveDefaults.carbonPriceEurPerT.basis === 'assumption' ? (
              <span className="ml-2 normal-case tracking-normal text-warning">假设值</span>
            ) : null}
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              type="number"
              min="0"
              step="1"
              value={Number.isFinite(carbonPriceEurPerT) ? carbonPriceEurPerT : ''}
              onChange={(event) => setCarbonPriceEurPerT((current) => boundedNumber(event.target.value, current, 0))}
            />
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            补贴 USD/L
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              type="number"
              min="0"
              step="0.01"
              value={Number.isFinite(subsidyUsdPerL) ? subsidyUsdPerL : ''}
              onChange={(event) => setSubsidyUsdPerL((current) => boundedNumber(event.target.value, current, 0))}
            />
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            掺混比例 %
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              type="number"
              min="0"
              max="100"
              step="1"
              value={Number.isFinite(blendRatePct) ? blendRatePct : ''}
              onChange={(event) => setBlendRatePct((current) => boundedNumber(event.target.value, current, 0, 100))}
            />
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            {!Number.isFinite(reserveWeeks)
              ? '储备周数（缺失）'
              : reserveDefaultFigure.basis === 'assumption' || reserveDefaultFigure.value == null
                ? '储备周数（假设）'
                : '储备周数'}
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              type="number"
              min="0.1"
              step="0.1"
              value={Number.isFinite(reserveWeeks) ? reserveWeeks : ''}
              onChange={(event) => setReserveWeeks((current) => boundedNumber(event.target.value, Number.isFinite(current) ? current : 0.1, 0.1))}
            />
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            已选路径
            <select
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              value={selectedPathwayKey}
              onChange={(event) => setPathwayKey(event.target.value)}
            >
              {PATHWAY_KEYS.map((key) => (
                <option key={key} value={key}>{key.toUpperCase()}</option>
              ))}
            </select>
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            <span>ETS SAF 配额</span>
            {safAllowance !== 'none' ? (
              <span className="ml-2 normal-case tracking-normal text-warning">情景</span>
            ) : null}
            <select
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              value={safAllowance}
              onChange={(event) => setSafAllowance(allowanceMode(event.target.value))}
            >
              {SAF_ALLOWANCE_MODES.map((mode) => (
                <option key={mode} value={mode}>{ALLOWANCE_LABELS[mode]}</option>
              ))}
            </select>
          </label>
        </div>

        {marketCheck ? (
          <p className="mt-4 text-sm leading-6 text-muted">
            HEFA 采购参考价 {formatNumber(marketCheck.saf_usd_per_l, 3)} USD/L（{marketCheck.source_name}，{marketCheck.period}）
            {marketCheck.allowance_support_usd_per_l
              ? `，扣除 ETS 配额补贴 ${formatNumber(marketCheck.allowance_support_usd_per_l, 3)} USD/L（剩余价差的 ${formatNumber(marketCheck.allowance_coverage_pct ?? 0, 0)}%）`
              : ''}
            ，对比化石航油含 EU ETS 成本 {formatNumber(marketCheck.fossil_with_ets_usd_per_l, 3)} USD/L：溢价{' '}
            {marketCheck.premium_pct >= 0 ? '+' : ''}
            {formatNumber(marketCheck.premium_pct, 1)}%。
            {safAllowance !== 'none'
              ? ' 配额补贴按年事后发放，2024–2030 年总量 2000 万个封顶，申请超额时统一按比例削减；ATJ、FT 的档位取决于原料，这里是假设。'
              : ''}
          </p>
        ) : null}

        <div className="mt-5 grid gap-6 lg:grid-cols-[1fr_0.7fr_auto]">
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            情景名称
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              value={scenarioName}
              onChange={(event) => setScenarioName(event.target.value)}
            />
          </label>
          <label className="text-xs uppercase tracking-[0.18em] text-muted">
            管理令牌
            <input
              className="mt-1 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:bg-accent-soft"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={adminToken}
              onChange={(event) => handleAdminTokenChange(event.target.value)}
              placeholder="x-admin-token"
            />
          </label>
          <button
            type="button"
            className="self-end rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-surface transition hover:bg-ink disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-subtle"
            onClick={postScenario}
            disabled={Boolean(saveDisabledReason)}
            aria-disabled={Boolean(saveDisabledReason)}
            title={saveDisabledReason ?? '保存当前情景'}
          >
            保存情景
          </button>
        </div>
        {saveDisabledReason ? (
          <p className="mt-2 text-xs text-muted">{saveDisabledReason}</p>
        ) : null}
      </section>

      <section>
        <FuelVsSafPriceChart
          fossilJetUsdPerL={fossilJetFigure(
            tippingPoint?.inputs.fossilJetUsdPerL ?? fossilJetUsdPerL,
            liveDefaults.fossilJetUsdPerL,
            fossilJetUserControlled
          )}
          effectiveFossilJetUsdPerL={carbonMissing
            ? missing({
                unit: 'USD/L',
                sourceId: WORKBENCH_SOURCE_ID,
                reason: '碳价缺失，无法计算有效化石航油成本',
                basis: 'assumption'
              })
            : tippingPoint?.effectiveFossilJetUsdPerL == null ||
                !Number.isFinite(tippingPoint.effectiveFossilJetUsdPerL)
              ? missing({
                  unit: 'USD/L',
                  sourceId: WORKBENCH_SOURCE_ID,
                  reason: '尚无计算结果，无法显示有效化石航油成本',
                  basis: 'assumption'
                })
              : effectiveFossilJetFigure(
                  tippingPoint.effectiveFossilJetUsdPerL,
                  fossilJetFigure(
                    tippingPoint.inputs.fossilJetUsdPerL ?? fossilJetUsdPerL,
                    liveDefaults.fossilJetUsdPerL,
                    fossilJetUserControlled
                  )
                )}
          pathways={pathways}
          assumed={tippingAssumed}
        />
      </section>
      <section>
        <TippingPointSimulator
          tippingPoint={tippingPoint}
          decision={decision}
          reserveWeeks={reserveWeeksFigure(reserveWeeks, reserveDefaultFigure)}
          assumed={tippingAssumed}
          decisionAssumed={decisionAssumed}
        />
      </section>
      <section>
        <AirlineDecisionMatrix
          decision={decision}
          reserveWeeks={reserveWeeksFigure(reserveWeeks, reserveDefaultFigure)}
          pathwayKey={selectedPathwayKey}
          assumed={decisionAssumed}
        />
      </section>
      <section>
        <SafPathwayComparisonTable spreadBase="with_carbon" pathways={pathways} selectedPathwayKey={selectedPathwayKey} projectJetReference={projectJetReference} assumed={tippingAssumed} fx={tippingPoint?.fx} />
      </section>
      <section>
        <ScenarioCostStackChart
          tippingPoint={tippingPoint}
          selectedPathwayKey={selectedPathwayKey}
          assumed={tippingAssumed}
          jetAssumed={figureNeedsReview(liveDefaults.fossilJetUsdPerL)}
        />
      </section>
    </div>
  );
}
