"use client";

import { useState, useId } from "react";
import Link from "next/link";
import {
  BarChart3,
  PieChart,
  TrendingUp,
  ArrowUpRight,
  ArrowDownRight,
  Activity,
} from "lucide-react";
import {
  formatMoney,
  type AccountAnalyticsResult,
  type MoneyOverviewMetrics,
} from "@/lib/money-analytics";

const ALLOCATION_COLORS = [
  "#6366f1",
  "#10b981",
  "#0ea5e9",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
];

function formatCompactAxis(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

export function AccountsOverviewChart({
  metrics,
  showSplit = true,
}: {
  metrics: MoneyOverviewMetrics;
  showSplit?: boolean;
}) {
  const titleId = useId();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const accounts = metrics.allAccountsSeries;
  const maxAbs = Math.max(1, ...accounts.map((a) => Math.abs(a.balance)));

  const liquidPct = Math.max(0, Math.min(100, metrics.wealthSplit.liquidPercent));
  const invPct = Math.max(0, Math.min(100, metrics.wealthSplit.investmentPercent));
  const circumference = 2 * Math.PI * 38;
  const invDash = (invPct / 100) * circumference;

  return (
    <div className={`grid grid-cols-1 gap-4 ${showSplit ? "lg:grid-cols-3" : ""}`}>
      {/* All-Accounts Comparison Chart — fluid HTML/CSS bars so labels never clip on narrow viewports */}
      <figure
        aria-labelledby={titleId}
        className={`${showSplit ? "lg:col-span-2 " : ""}rounded-3xl bg-surface-container/70 border border-surface-container-high p-4 sm:p-6 shadow-md space-y-4 min-w-0`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3
              id={titleId}
              className="text-sm font-bold text-on-surface flex items-center gap-2"
            >
              <BarChart3 className="w-4 h-4 text-stitch-primary" aria-hidden="true" />
              All Accounts Overview
            </h3>
            <p className="text-[11px] text-on-surface-variant">
              Side-by-side comparison across liquid, investment &amp; credit accounts
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-on-surface-variant">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
              Liquid
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" aria-hidden="true" />
              Investment
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
              Credit
            </span>
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="py-10 text-center text-xs text-on-surface-variant border border-dashed border-surface-container-high rounded-2xl">
            Add an account to see the cross-account comparison graph.
          </div>
        ) : (
          <ul className="space-y-2.5">
            {accounts.map((acc, idx) => {
              const pctOfMax = Math.max(4, Math.round((Math.abs(acc.balance) / maxAbs) * 100));
              const isInv = acc.bucket === "investment";
              const isCredit = acc.bucket === "credit";
              const barColor =
                acc.balance < 0
                  ? "bg-rose-500"
                  : isInv
                  ? "bg-indigo-500"
                  : isCredit
                  ? "bg-amber-500"
                  : "bg-emerald-500";
              const dimmed = hoveredId !== null && hoveredId !== acc.id;

              return (
                <li key={acc.id}>
                  <Link
                    href={`/dashboard/money/accounts/${acc.id}`}
                    onMouseEnter={() => setHoveredId(acc.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onFocus={() => setHoveredId(acc.id)}
                    onBlur={() => setHoveredId(null)}
                    className={`block rounded-2xl border border-transparent hover:border-surface-container-high hover:bg-surface-container-low/70 p-2.5 -mx-1 transition-all ${
                      dimmed ? "opacity-60" : "opacity-100"
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2 text-xs mb-1.5">
                      <span className="font-semibold text-on-surface truncate">
                        {acc.name}{" "}
                        <span className="text-[10px] font-normal text-on-surface-variant capitalize">
                          ({acc.type})
                        </span>
                      </span>
                      <span className="font-bold text-on-surface tabular-nums shrink-0">
                        {formatMoney(acc.balance, acc.currency)}{" "}
                        <span className="text-[10px] font-medium text-on-surface-variant">
                          ({acc.sharePercent}%)
                        </span>
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-surface-container-high/80 overflow-hidden">
                      <div
                        className={`money-bar-grow h-full rounded-full ${barColor}`}
                        style={{ width: `${pctOfMax}%`, "--i": idx } as React.CSSProperties}
                      />
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        <figcaption className="text-[11px] text-on-surface-variant pt-1 border-t border-surface-container-high/70">
          Tap any account bar to inspect its balance trajectory &amp; breakdown.
        </figcaption>

        <table className="sr-only">
          <caption>Account Balances Overview</caption>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Type</th>
              <th scope="col">Balance</th>
              <th scope="col">Share</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((acc) => (
              <tr key={acc.id}>
                <td>{acc.name}</td>
                <td>{acc.type}</td>
                <td>{formatMoney(acc.balance, acc.currency)}</td>
                <td>{acc.sharePercent}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figure>

      {/* Wealth Allocation Donut */}
      {showSplit && (
      <figure className="rounded-3xl bg-surface-container/70 border border-surface-container-high p-4 sm:p-6 shadow-md flex flex-col justify-between space-y-4 min-w-0">
        <div>
          <h3 className="text-sm font-bold text-on-surface flex items-center gap-2">
            <PieChart className="w-4 h-4 text-indigo-400" aria-hidden="true" />
            Wealth Split
          </h3>
          <p className="text-[11px] text-on-surface-variant">
            Liquid Cash vs Investment Portfolio
          </p>
        </div>

        <div className="flex items-center justify-center py-1">
          <svg
            role="img"
            aria-label={`Wealth split: ${liquidPct}% Liquid Cash, ${invPct}% Investments`}
            viewBox="0 0 110 110"
            className="w-36 h-36"
          >
            <title>Liquid Cash vs Investment Portfolio Split</title>
            <circle
              cx="55"
              cy="55"
              r="38"
              fill="none"
              stroke="#10b981"
              strokeWidth="13"
              opacity={metrics.netWorth > 0 ? 0.92 : 0.25}
            />
            {invPct > 0 && (
              <circle
                cx="55"
                cy="55"
                r="38"
                fill="none"
                stroke="#6366f1"
                strokeWidth="13"
                strokeLinecap="round"
                strokeDasharray={`${invDash} ${circumference}`}
                transform="rotate(-90 55 55)"
              />
            )}
            <text
              x="55"
              y="51"
              textAnchor="middle"
              fill="currentColor"
              className="text-[9px] font-medium fill-on-surface-variant"
            >
              Invested
            </text>
            <text
              x="55"
              y="66"
              textAnchor="middle"
              fill="currentColor"
              className="text-[14px] font-extrabold fill-on-surface tabular-nums"
            >
              {invPct}%
            </text>
          </svg>
        </div>

        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between p-2.5 rounded-xl bg-surface-container-low/80 border border-surface-container-high">
            <span className="flex items-center gap-2 text-on-surface-variant">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" aria-hidden="true" />
              Liquid Cash
            </span>
            <span className="font-bold text-on-surface tabular-nums">
              {formatMoney(metrics.wealthSplit.liquidTotal, metrics.primaryCurrency)} ({liquidPct}%)
            </span>
          </div>
          <div className="flex items-center justify-between p-2.5 rounded-xl bg-surface-container-low/80 border border-surface-container-high">
            <span className="flex items-center gap-2 text-on-surface-variant">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" aria-hidden="true" />
              Investments
            </span>
            <span className="font-bold text-on-surface tabular-nums">
              {formatMoney(metrics.wealthSplit.investmentTotal, metrics.primaryCurrency)} ({invPct}%)
            </span>
          </div>
        </div>

        <figcaption className="sr-only">
          Liquid cash is {liquidPct}% and Investments are {invPct}% of total positive wealth.
        </figcaption>
      </figure>
      )}
    </div>
  );
}

export function CashflowTrendChart({
  metrics,
}: {
  metrics: MoneyOverviewMetrics;
}) {
  const titleId = useId();
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);
  const series = metrics.monthlyCashflow;
  const maxVal = Math.max(1, ...series.flatMap((m) => [m.income, m.expense]));
  const active = series.find((m) => m.monthKey === hoveredMonth) || null;

  return (
    <figure
      aria-labelledby={titleId}
      className="rounded-3xl bg-surface-container/70 border border-surface-container-high p-4 sm:p-6 shadow-md space-y-4 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3
            id={titleId}
            className="text-sm font-bold text-on-surface flex items-center gap-2"
          >
            <TrendingUp className="w-4 h-4 text-emerald-500" aria-hidden="true" />
            Monthly Cashflow Trend
          </h3>
          <p className="text-[11px] text-on-surface-variant">
            Spending &amp; income accounts only — investment deposits excluded
          </p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-on-surface-variant">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
            Income
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" aria-hidden="true" />
            Expense
          </span>
        </div>
      </div>

      <div className="min-h-8 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-surface-container-low/75 border border-surface-container-high text-xs">
        {active ? (
          <>
            <span className="font-semibold text-on-surface">{active.label}</span>
            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <span className="text-emerald-500 font-semibold">
                +{formatMoney(active.income, metrics.primaryCurrency)}
              </span>
              <span className="text-rose-500 font-semibold">
                −{formatMoney(active.expense, metrics.primaryCurrency)}
              </span>
              <span className="font-bold text-on-surface">
                Net: {formatMoney(active.net, metrics.primaryCurrency)}
              </span>
            </div>
          </>
        ) : (
          <span className="text-on-surface-variant text-[11px]">
            Hover or tap any month column · Savings rate: {metrics.savingsRatePercent}%
          </span>
        )}
      </div>

      <div className="w-full overflow-x-auto no-scrollbar">
        <svg
          role="img"
          aria-labelledby={`${titleId}-svg`}
          viewBox="0 0 600 190"
          className="w-full min-w-[320px] h-auto"
        >
          <title id={`${titleId}-svg`}>
            6-month liquid income vs expense cashflow trend
          </title>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const y = 148 - ratio * 120;
            return (
              <g key={ratio}>
                <line
                  x1={46}
                  y1={y}
                  x2={584}
                  y2={y}
                  stroke="currentColor"
                  className="stroke-surface-container-high"
                  strokeDasharray={ratio === 0 ? undefined : "3 3"}
                />
                <text
                  x={40}
                  y={y + 4}
                  textAnchor="end"
                  fill="currentColor"
                  className="text-[10px] fill-on-surface-variant"
                >
                  {formatCompactAxis(maxVal * ratio)}
                </text>
              </g>
            );
          })}

          {series.map((m, idx) => {
            const groupW = (584 - 56) / Math.max(1, series.length);
            const centerX = 56 + idx * groupW + groupW / 2;
            const incH = Math.max(3, Math.round((m.income / maxVal) * 120));
            const expH = Math.max(3, Math.round((m.expense / maxVal) * 120));
            const isHovered = hoveredMonth === m.monthKey;

            return (
              <g
                key={m.monthKey}
                tabIndex={0}
                onMouseEnter={() => setHoveredMonth(m.monthKey)}
                onMouseLeave={() => setHoveredMonth(null)}
                onClick={() => setHoveredMonth((prev) => (prev === m.monthKey ? null : m.monthKey))}
                onFocus={() => setHoveredMonth(m.monthKey)}
                onBlur={() => setHoveredMonth(null)}
                className="cursor-pointer focus:outline-none"
              >
                <rect
                  x={centerX - groupW / 2 + 4}
                  y={16}
                  width={groupW - 8}
                  height={148}
                  rx={10}
                  fill={isHovered ? "rgba(125,125,140,0.12)" : "transparent"}
                />
                <rect
                  x={centerX - 18}
                  y={148 - incH}
                  width={15}
                  height={incH}
                  rx={4}
                  fill="#10b981"
                  opacity={hoveredMonth && !isHovered ? 0.5 : 0.95}
                  className="money-col-grow"
                  style={{ "--i": idx } as React.CSSProperties}
                />
                <rect
                  x={centerX + 3}
                  y={148 - expH}
                  width={15}
                  height={expH}
                  rx={4}
                  fill="#f43f5e"
                  opacity={hoveredMonth && !isHovered ? 0.5 : 0.95}
                  className="money-col-grow"
                  style={{ "--i": idx } as React.CSSProperties}
                />
                <text
                  x={centerX}
                  y={170}
                  textAnchor="middle"
                  fill="currentColor"
                  className="text-[11px] font-medium fill-on-surface-variant"
                >
                  {m.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <table className="sr-only">
        <caption>Monthly Liquid Cashflow Summary</caption>
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">Income</th>
            <th scope="col">Expense</th>
            <th scope="col">Net</th>
          </tr>
        </thead>
        <tbody>
          {series.map((m) => (
            <tr key={m.monthKey}>
              <td>{m.label}</td>
              <td>{formatMoney(m.income, metrics.primaryCurrency)}</td>
              <td>{formatMoney(m.expense, metrics.primaryCurrency)}</td>
              <td>{formatMoney(m.net, metrics.primaryCurrency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export function InvestmentAllocationChart({
  metrics,
}: {
  metrics: MoneyOverviewMetrics;
}) {
  const titleId = useId();
  const items = metrics.investmentAllocation;
  const circumference = 2 * Math.PI * 38;

  return (
    <figure
      aria-labelledby={titleId}
      className="rounded-3xl bg-surface-container/70 border border-surface-container-high p-4 sm:p-6 shadow-md space-y-4 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3
            id={titleId}
            className="text-sm font-bold text-on-surface flex items-center gap-2"
          >
            <PieChart className="w-4 h-4 text-indigo-400" aria-hidden="true" />
            Portfolio Allocation &amp; Performance
          </h3>
          <p className="text-[11px] text-on-surface-variant">
            Distribution across investment accounts and individual asset holdings
          </p>
        </div>
        <span
          className={`text-xs font-bold px-2.5 py-1 rounded-full tabular-nums ${
            metrics.totalInvestmentNetReturn >= 0
              ? "bg-emerald-500/15 text-emerald-500"
              : "bg-rose-500/15 text-rose-500"
          }`}
        >
          ROI {metrics.investmentRoiPercent >= 0 ? "+" : ""}
          {metrics.investmentRoiPercent}%
        </span>
      </div>

      {items.length === 0 ? (
        <div className="py-8 text-center text-xs text-on-surface-variant border border-dashed border-surface-container-high rounded-2xl">
          Add an investment account or asset holding to visualize your portfolio allocation.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-center">
          <div className="flex items-center justify-center">
            <svg
              role="img"
              aria-label={`Investment portfolio allocation across ${items.length} positions`}
              viewBox="0 0 110 110"
              className="w-40 h-40"
            >
              <title>Investment Portfolio Allocation</title>
              {(() => {
                let cumulativePct = 0;
                return items.map((item, idx) => {
                  const pct = Math.max(0, item.sharePercent);
                  const dash = (pct / 100) * circumference;
                  const offset = -(cumulativePct / 100) * circumference;
                  cumulativePct += pct;
                  return (
                    <circle
                      key={item.id}
                      cx="55"
                      cy="55"
                      r="38"
                      fill="none"
                      stroke={ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length]}
                      strokeWidth="15"
                      strokeDasharray={`${dash} ${circumference}`}
                      strokeDashoffset={offset}
                      transform="rotate(-90 55 55)"
                    />
                  );
                });
              })()}
              <text
                x="55"
                y="51"
                textAnchor="middle"
                fill="currentColor"
                className="text-[9px] font-medium fill-on-surface-variant"
              >
                Portfolio
              </text>
              <text
                x="55"
                y="65"
                textAnchor="middle"
                fill="currentColor"
                className="text-[11px] font-extrabold fill-on-surface tabular-nums"
              >
                {formatCompactAxis(metrics.totalPortfolioValue)}
              </text>
            </svg>
          </div>

          <div className="md:col-span-2 space-y-2">
            {items.map((item, idx) => {
              const color = ALLOCATION_COLORS[idx % ALLOCATION_COLORS.length];
              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-surface-container-low/75 border border-surface-container-high text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3 h-3 rounded-sm shrink-0"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="font-semibold text-on-surface truncate">{item.name}</p>
                      <p className="text-[10px] text-on-surface-variant">
                        {item.category} · {item.sharePercent}% share
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p className="font-bold text-on-surface">
                      {formatMoney(item.currentValue, item.currency)}
                    </p>
                    {item.kind === "holding" && (
                      <p
                        className={`text-[10px] font-semibold inline-flex items-center gap-0.5 ${
                          item.gainLoss >= 0 ? "text-emerald-500" : "text-rose-500"
                        }`}
                      >
                        {item.gainLoss >= 0 ? (
                          <ArrowUpRight className="w-3 h-3" />
                        ) : (
                          <ArrowDownRight className="w-3 h-3" />
                        )}
                        {formatMoney(item.gainLoss, item.currency)} ({item.roiPercent}%)
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <table className="sr-only">
        <caption>Investment Portfolio Allocation</caption>
        <thead>
          <tr>
            <th scope="col">Position</th>
            <th scope="col">Category</th>
            <th scope="col">Current Value</th>
            <th scope="col">Share</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>{item.name}</td>
              <td>{item.category}</td>
              <td>{formatMoney(item.currentValue, item.currency)}</td>
              <td>{item.sharePercent}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export function AccountPerformanceChart({
  accountName,
  analytics,
}: {
  accountName: string;
  analytics: AccountAnalyticsResult;
}) {
  const balanceTitleId = useId();
  const activityTitleId = useId();
  const areaGradId = useId();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const points = analytics.balanceSeries;
  const activePoint =
    hoveredIdx !== null && points[hoveredIdx]
      ? points[hoveredIdx]
      : points[points.length - 1] || null;

  const balances = points.map((p) => p.balanceAfter);
  const minBal = balances.length > 0 ? Math.min(...balances) : 0;
  const maxBal = balances.length > 0 ? Math.max(...balances) : 100;
  const range = Math.max(1, maxBal - minBal);
  const padMin = minBal - range * 0.1;
  const padRange = Math.max(1, range * 1.2);

  const chartW = 560;
  const chartH = 165;
  const leftPad = 50;
  const rightPad = 16;
  const topPad = 16;
  const bottomPad = 24;
  const plotW = chartW - leftPad - rightPad;
  const plotH = chartH - topPad - bottomPad;

  const coords = points.map((pt, idx) => {
    const x =
      points.length <= 1
        ? leftPad + plotW / 2
        : leftPad + (idx / (points.length - 1)) * plotW;
    const y = topPad + plotH - ((pt.balanceAfter - padMin) / padRange) * plotH;
    return { x, y, pt, idx };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(topPad + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(topPad + plotH).toFixed(1)} Z`
      : "";

  const isInvestment = analytics.mode === "investment";
  const strokeColor = isInvestment ? "#6366f1" : "#10b981";
  const maxMonthVal = Math.max(
    1,
    ...analytics.monthlySeries.flatMap((m) => [m.primaryIn + m.secondaryIn, m.out])
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* 1. Account Running Balance Curve */}
      <figure
        aria-labelledby={balanceTitleId}
        className="rounded-3xl bg-surface-container/70 border border-surface-container-high p-4 sm:p-5 shadow-md space-y-3 min-w-0"
      >
        <div>
          <h3
            id={balanceTitleId}
            className="text-sm font-bold text-on-surface flex items-center gap-2"
          >
            <Activity className="w-4 h-4 text-stitch-primary" aria-hidden="true" />
            {isInvestment ? "Portfolio Value History" : "Account Balance Trajectory"}
          </h3>
          <p className="text-[11px] text-on-surface-variant">
            Chronological balance curve for {accountName}
          </p>
        </div>

        <div className="min-h-8 flex items-center justify-between px-3 py-1.5 rounded-xl bg-surface-container-low/75 border border-surface-container-high text-xs">
          {activePoint ? (
            <>
              <span className="truncate text-on-surface-variant">
                <strong className="text-on-surface">{activePoint.shortDate}:</strong>{" "}
                {activePoint.label}
              </span>
              <span className="font-bold text-stitch-primary shrink-0 ml-2 tabular-nums">
                {formatMoney(activePoint.balanceAfter, analytics.currency)}
              </span>
            </>
          ) : (
            <span className="text-on-surface-variant text-[11px]">
              Add entries to plot balance movement over time
            </span>
          )}
        </div>

        {points.length === 0 ? (
          <div className="py-10 text-center text-xs text-on-surface-variant border border-dashed border-surface-container-high rounded-2xl">
            No activity recorded yet for this account.
          </div>
        ) : (
          <svg
            role="img"
            aria-label={`Balance history line graph for ${accountName}`}
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full h-auto"
          >
            <title>Balance Trajectory for {accountName}</title>
            <defs>
              <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={strokeColor} stopOpacity="0.32" />
                <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
              </linearGradient>
            </defs>
            {[0, 0.5, 1].map((ratio) => {
              const y = topPad + plotH - ratio * plotH;
              const val = padMin + ratio * padRange;
              return (
                <g key={ratio}>
                  <line
                    x1={leftPad}
                    y1={y}
                    x2={chartW - rightPad}
                    y2={y}
                    stroke="currentColor"
                    className="stroke-surface-container-high"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={leftPad - 6}
                    y={y + 4}
                    textAnchor="end"
                    fill="currentColor"
                    className="text-[10px] fill-on-surface-variant"
                  >
                    {formatCompactAxis(val)}
                  </text>
                </g>
              );
            })}

            {areaPath && <path d={areaPath} fill={`url(#${areaGradId})`} />}
            {linePath && (
              <path
                d={linePath}
                pathLength={1}
                fill="none"
                stroke={strokeColor}
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="money-line-draw"
              />
            )}

            {coords.map((c) => {
              const isSelected = hoveredIdx === c.idx;
              return (
                <g
                  key={c.pt.id}
                  tabIndex={0}
                  onMouseEnter={() => setHoveredIdx(c.idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  onClick={() => setHoveredIdx((prev) => (prev === c.idx ? null : c.idx))}
                  onFocus={() => setHoveredIdx(c.idx)}
                  onBlur={() => setHoveredIdx(null)}
                  className="cursor-pointer focus:outline-none"
                >
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={isSelected ? 5.5 : 3.5}
                    fill={strokeColor}
                    stroke="#ffffff"
                    strokeWidth={isSelected ? 2 : 1}
                  />
                </g>
              );
            })}
          </svg>
        )}

        <table className="sr-only">
          <caption>Balance history for {accountName}</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Description</th>
              <th scope="col">Balance After</th>
            </tr>
          </thead>
          <tbody>
            {points.map((pt) => (
              <tr key={pt.id}>
                <td>{pt.shortDate}</td>
                <td>{pt.label}</td>
                <td>{formatMoney(pt.balanceAfter, analytics.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figure>

      {/* 2. Monthly Account Activity Graph */}
      <figure
        aria-labelledby={activityTitleId}
        className="rounded-3xl bg-surface-container/70 border border-surface-container-high p-4 sm:p-5 shadow-md space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3
              id={activityTitleId}
              className="text-sm font-bold text-on-surface flex items-center gap-2"
            >
              <BarChart3 className="w-4 h-4 text-indigo-400" aria-hidden="true" />
              {isInvestment ? "Capital vs Returns & Withdrawals" : "Monthly Inflow vs Outflow"}
            </h3>
            <p className="text-[11px] text-on-surface-variant">
              {isInvestment
                ? "Tracks invested capital, profit/dividends, and withdrawals separately"
                : "Monthly credits vs debits on this account"}
            </p>
          </div>
          <div className="flex items-center gap-2.5 text-[10px] text-on-surface-variant">
            <span className="inline-flex items-center gap-1">
              <span
                className={`w-2.5 h-2.5 rounded-sm ${isInvestment ? "bg-indigo-500" : "bg-emerald-500"}`}
                aria-hidden="true"
              />
              {isInvestment ? "Invested" : "Income"}
            </span>
            {isInvestment && (
              <span className="inline-flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" aria-hidden="true" />
                Return
              </span>
            )}
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" aria-hidden="true" />
              {isInvestment ? "Withdraw" : "Expense"}
            </span>
          </div>
        </div>

        <svg
          role="img"
          aria-label={`Monthly activity bar chart for ${accountName}`}
          viewBox="0 0 560 175"
          className="w-full h-auto"
        >
          <title>Monthly Activity Breakdown for {accountName}</title>
          {[0, 0.5, 1].map((ratio) => {
            const y = 136 - ratio * 112;
            return (
              <g key={ratio}>
                <line
                  x1={46}
                  y1={y}
                  x2={544}
                  y2={y}
                  stroke="currentColor"
                  className="stroke-surface-container-high"
                  strokeDasharray={ratio === 0 ? undefined : "3 3"}
                />
                <text
                  x={40}
                  y={y + 4}
                  textAnchor="end"
                  fill="currentColor"
                  className="text-[10px] fill-on-surface-variant"
                >
                  {formatCompactAxis(maxMonthVal * ratio)}
                </text>
              </g>
            );
          })}

          {analytics.monthlySeries.map((m, idx) => {
            const groupW = (544 - 56) / Math.max(1, analytics.monthlySeries.length);
            const cx = 56 + idx * groupW + groupW / 2;
            const inTotal = m.primaryIn + m.secondaryIn;
            const totalInH = Math.max(2, Math.round((inTotal / maxMonthVal) * 112));
            const primaryInH =
              inTotal > 0 ? Math.round((m.primaryIn / inTotal) * totalInH) : totalInH;
            const secondaryInH = Math.max(0, totalInH - primaryInH);
            const outH = Math.max(2, Math.round((m.out / maxMonthVal) * 112));

            return (
              <g key={m.monthKey}>
                <rect
                  x={cx - 17}
                  y={136 - primaryInH}
                  width={14}
                  height={primaryInH}
                  rx={3}
                  fill={isInvestment ? "#6366f1" : "#10b981"}
                  className="money-col-grow"
                  style={{ "--i": idx } as React.CSSProperties}
                />
                {isInvestment && secondaryInH > 0 && (
                  <rect
                    x={cx - 17}
                    y={136 - primaryInH - secondaryInH}
                    width={14}
                    height={secondaryInH}
                    rx={3}
                    fill="#10b981"
                    className="money-col-grow"
                    style={{ "--i": idx } as React.CSSProperties}
                  />
                )}
                <rect
                  x={cx + 3}
                  y={136 - outH}
                  width={14}
                  height={outH}
                  rx={3}
                  fill="#f43f5e"
                  className="money-col-grow"
                  style={{ "--i": idx } as React.CSSProperties}
                />
                <text
                  x={cx}
                  y={158}
                  textAnchor="middle"
                  fill="currentColor"
                  className="text-[11px] font-medium fill-on-surface-variant"
                >
                  {m.label}
                </text>
              </g>
            );
          })}
        </svg>

        <table className="sr-only">
          <caption>Monthly activity breakdown for {accountName}</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">{isInvestment ? "Invested" : "Income"}</th>
              {isInvestment && <th scope="col">Returns</th>}
              <th scope="col">{isInvestment ? "Withdrawn" : "Expense"}</th>
            </tr>
          </thead>
          <tbody>
            {analytics.monthlySeries.map((m) => (
              <tr key={m.monthKey}>
                <td>{m.label}</td>
                <td>{formatMoney(m.primaryIn, analytics.currency)}</td>
                {isInvestment && <td>{formatMoney(m.secondaryIn, analytics.currency)}</td>}
                <td>{formatMoney(m.out, analytics.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figure>
    </div>
  );
}
