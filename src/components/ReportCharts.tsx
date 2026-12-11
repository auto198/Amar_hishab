import React, { useState } from 'react';
import type { CategoryBreakdownResult, ComparisonRow, DailyPoint, PeriodComparisonBundle } from '../utils/analytics';
import { money, tb } from '../utils/bengali';

interface ReportChartsProps {
  rangeLabel: string;
  dailySeries: DailyPoint[];
  categoryBreakdown: CategoryBreakdownResult;
  comparison: PeriodComparisonBundle;
}

export const ReportCharts: React.FC<ReportChartsProps> = ({
  rangeLabel,
  dailySeries,
  categoryBreakdown,
  comparison,
}) => {
  const [cmpTab, setCmpTab] = useState<'weekly' | 'monthly'>('weekly');

  const hasBarActivity = dailySeries.some((d) => d.income > 0 || d.expense > 0);
  const visibleBars = dailySeries.slice(-14);
  const maxBarVal = Math.max(
    1,
    ...visibleBars.flatMap((d) => [d.income, d.expense]),
  );

  // Profit line geometry
  const profitValues = dailySeries.map((d) => d.profit);
  const maxProfit = Math.max(100, ...profitValues, 0);
  const minProfit = Math.min(0, ...profitValues);
  const profitSpan = Math.max(1, maxProfit - minProfit);

  const lineWidth = 320;
  const lineHeight = 110;
  const padX = 14;
  const padY = 12;
  const usableW = lineWidth - padX * 2;
  const usableH = lineHeight - padY * 2;

  const yForProfit = (val: number) =>
    padY + usableH - ((val - minProfit) / profitSpan) * usableH;

  const zeroY = yForProfit(0);
  const linePoints = dailySeries.map((d, idx) => {
    const x =
      dailySeries.length <= 1
        ? lineWidth / 2
        : padX + (idx / (dailySeries.length - 1)) * usableW;
    const y = yForProfit(d.profit);
    return { x, y, point: d };
  });
  const polylineStr = linePoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  const activeRows: ComparisonRow[] =
    cmpTab === 'weekly' ? comparison.weekly : comparison.monthly;

  return (
    <>
      {/* Comparison Card */}
      <div className="card">
        <div className="rw">
          <b>তুলনামূলক হিসাব</b>
          <div className="tabs" style={{ padding: '3px', borderRadius: '12px' }}>
            <button
              type="button"
              className={cmpTab === 'weekly' ? 'on' : ''}
              style={{ minHeight: '44px', padding: '4px 10px', fontSize: '12.5px', borderRadius: '9px' }}
              onClick={() => setCmpTab('weekly')}
            >
              সাপ্তাহিক
            </button>
            <button
              type="button"
              className={cmpTab === 'monthly' ? 'on' : ''}
              style={{ minHeight: '44px', padding: '4px 10px', fontSize: '12.5px', borderRadius: '9px' }}
              onClick={() => setCmpTab('monthly')}
            >
              মাসিক
            </button>
          </div>
        </div>

        <small className="mu">
          {cmpTab === 'weekly' ? 'এই সপ্তাহ বনাম গত সপ্তাহ' : 'এই মাস বনাম গত মাস'}
        </small>

        <div className="grid">
          {activeRows.map((row) => {
            const arrow =
              row.direction === 'up' ? '↑' : row.direction === 'down' ? '↓' : '•';
            const badgeColor =
              row.direction === 'flat'
                ? 'var(--m)'
                : row.isGood
                  ? 'var(--g)'
                  : 'var(--o)';
            const badgeBg =
              row.direction === 'flat'
                ? '#f0f4f1'
                : row.isGood
                  ? '#e8f5ec'
                  : '#fff0ea';

            return (
              <div
                key={row.metric}
                className="st"
                style={{ padding: '10px', display: 'flex', flexDirection: 'column', gap: '4px' }}
              >
                <div className="rw">
                  <small>{row.label}</small>
                  <span
                    style={{
                      fontSize: '11.5px',
                      fontWeight: 700,
                      padding: '2px 7px',
                      borderRadius: '10px',
                      color: badgeColor,
                      background: badgeBg,
                    }}
                  >
                    {arrow}{' '}
                    {row.pctChange !== null
                      ? `${tb(row.pctChange)}%`
                      : row.diff === 0
                        ? '০%'
                        : money(Math.abs(row.diff))}
                  </span>
                </div>
                <b style={{ fontSize: '15px' }}>{money(row.current)}</b>
                <small style={{ fontSize: '11.5px' }}>আগে: {money(row.previous)}</small>
              </div>
            );
          })}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '2px' }}>
          {activeRows
            .filter((r) => r.current > 0 || r.previous > 0)
            .slice(0, 2)
            .map((r) => (
              <small key={r.metric} className={r.isGood ? 'gr' : 'ro'} style={{ fontWeight: 600 }}>
                • {r.sentence}
              </small>
            ))}
        </div>
      </div>

      {/* Daily Income vs Expense Bar Chart */}
      <div className="card">
        <div className="rw">
          <b>আয় বনাম খরচ ({rangeLabel})</b>
          <div style={{ display: 'flex', gap: '10px', fontSize: '12px' }}>
            <span className="gr">● আয়</span>
            <span className="ro">● খরচ</span>
          </div>
        </div>

        {!hasBarActivity ? (
          <p className="mu c" style={{ padding: '18px 0' }}>
            এই সময়ে কোনো আয় বা খরচের চার্ট ডেটা নেই
          </p>
        ) : (
          <svg
            viewBox="0 0 320 146"
            style={{ width: '100%', height: 'auto', overflow: 'visible' }}
            role="img"
            aria-label="দৈনিক আয় ও খরচের চার্ট"
          >
            <line x1="8" y1="16" x2="312" y2="16" stroke="#eff4f0" strokeDasharray="3 3" strokeWidth="1" />
            <text x="8" y="12" fontSize="9.5" fill="#6b7a70">
              সর্বোচ্চ: {money(maxBarVal)}
            </text>
            <line x1="8" y1="116" x2="312" y2="116" stroke="#dce5de" strokeWidth="1" />
            {visibleBars.map((d, idx) => {
              const slotW = 304 / Math.max(1, visibleBars.length);
              const barW = Math.min(14, Math.max(4, slotW * 0.34));
              const centerX = 8 + slotW * idx + slotW / 2;
              const incH = d.income > 0 ? Math.max(4, (d.income / maxBarVal) * 94) : 0;
              const expH = d.expense > 0 ? Math.max(4, (d.expense / maxBarVal) * 94) : 0;
              return (
                <g key={d.date}>
                  <title>{`${tb(d.date)}: আয় ${money(d.income)}, খরচ ${money(d.expense)}`}</title>
                  <rect
                    x={centerX - barW - 1}
                    y={116 - incH}
                    width={barW}
                    height={incH}
                    rx="3"
                    fill="#087A3C"
                  />
                  <rect
                    x={centerX + 1}
                    y={116 - expH}
                    width={barW}
                    height={expH}
                    rx="3"
                    fill="#F15A24"
                  />
                  <text
                    x={centerX}
                    y="133"
                    textAnchor="middle"
                    fontSize="9.5"
                    fill="#6b7a70"
                  >
                    {d.label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      {/* Profit Trend Line Chart */}
      <div className="card">
        <div className="rw">
          <b>লাভের ধারা</b>
          <small className="mu">শূন্য রেখার উপরে লাভ</small>
        </div>

        {!hasBarActivity || dailySeries.length === 0 ? (
          <p className="mu c" style={{ padding: '14px 0' }}>
            ট্রেন্ড দেখার মতো যথেষ্ট ডেটা নেই
          </p>
        ) : (
          <svg
            viewBox={`0 0 ${lineWidth} ${lineHeight}`}
            style={{ width: '100%', height: 'auto' }}
            role="img"
            aria-label="লাভের ট্রেন্ড লাইন"
          >
            <line
              x1={padX}
              y1={zeroY}
              x2={lineWidth - padX}
              y2={zeroY}
              stroke="#dce5de"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            {linePoints.length > 1 && (
              <polyline
                fill="none"
                stroke="#087A3C"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={polylineStr}
              />
            )}
            {linePoints.map((p) => (
              <circle
                key={p.point.date}
                cx={p.x}
                cy={p.y}
                r={linePoints.length > 14 ? 2.5 : 3.8}
                fill={p.point.profit >= 0 ? '#087A3C' : '#F15A24'}
              >
                <title>{`${tb(p.point.date)}: নিট লাভ ${money(p.point.profit)}`}</title>
              </circle>
            ))}
          </svg>
        )}
      </div>

      {/* Expense Breakdown by Category */}
      <div className="card">
        <div className="rw">
          <b>খাতভিত্তিক খরচ</b>
          <small className="mu">মোট {money(categoryBreakdown.totalExpense)}</small>
        </div>

        {categoryBreakdown.items.length === 0 ? (
          <p className="mu c" style={{ padding: '10px 0' }}>
            এই সময়ে কোনো খরচ নেই
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {categoryBreakdown.items.map((item) => (
              <div key={item.category}>
                <div className="rw" style={{ fontSize: '13.5px', marginBottom: '4px' }}>
                  <span>
                    <b>{item.category}</b>{' '}
                    <small className="mu">({tb(item.count)} বার)</small>
                  </span>
                  <span>
                    <b>{money(item.amount)}</b>{' '}
                    <small className="mu">({tb(item.pct)}%)</small>
                  </span>
                </div>
                <div className="pb">
                  <i
                    style={{
                      width: `${Math.max(4, item.pct)}%`,
                      background: item.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};
