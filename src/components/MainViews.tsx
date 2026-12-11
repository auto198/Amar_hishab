import React, { useEffect, useMemo, useState } from 'react';
import { fetchCachedAdvice, saveCachedAdvice } from '../firebase/store';
import type {
  AppConfig,
  AppData,
  ChatMessage,
  Debt,
  DebtKind,
  DebtType,
  FormDraft,
  FormIntent,
  MemoryBucket,
  PageKey,
  Product,
  ProductAlias,
  ReportRangeKey,
  ReportSelection,
  SpendBucket,
  Transaction,
  UserItemRule,
  UserProfile,
  UserSubscription,
} from '../types';
import { BUCKET_META } from '../utils/bucketClassifier';
import { getRuleSourceLabelBn } from '../utils/productMemory';
import {
  analyzeLegacyMigration,
  computeAccountingPeriodSummary,
  DEBT_TYPE_LABELS,
  getEffectiveDebtType,
  PAY_DEBT_TYPES,
  RECEIVE_DEBT_TYPES,
  round2,
  type AccountingLedgerItem,
} from '../utils/accounting';
import {
  buildAdvicePayload,
  computeCategoryBreakdown,
  computeComparisonMetrics,
  computeDailySeries,
  generateLocalInsights,
  type AdvicePayload,
} from '../utils/analytics';
import {
  bn,
  formatBnDate,
  leftDebt,
  money,
  rng,
  tb,
} from '../utils/bengali';
import { addDaysIso, computeReportRange, toIsoDate } from '../utils/dates';
import { printPdfReport } from '../utils/pdfReport';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Ico } from './Icons';
import { ReportCharts } from './ReportCharts';
import { VoiceInput } from './VoiceField';

const LedgerRow: React.FC<{
  item: AccountingLedgerItem;
  onEditTx?: (tx: Transaction) => void;
  onDeleteTx?: (id: string) => void;
}> = ({ item, onEditTx, onDeleteTx }) => {
  const isPositiveIncome = item.kind === 'income' && item.amt >= 0;
  const displayAmt = Math.abs(item.amt);
  const subLabel =
    item.subKind === 'product_cash_profit' || item.subKind === 'product_collection_profit'
      ? 'পণ্য বিক্রির আয়'
      : item.subKind === 'other_manual_income'
        ? 'অন্যান্য আয়'
        : item.subKind === 'service_collection_income'
          ? 'সার্ভিস পাওনা আদায়'
          : item.subKind === 'expense_payable_paid'
            ? `বাকি খরচ পরিশোধ${item.cat ? ` · ${item.cat}` : ''}`
            : item.cat || 'খরচ';

  return (
    <div className="row">
      <div className={`ic ${isPositiveIncome ? 'income' : 'expense'}`}>
        <Ico name={isPositiveIncome ? 'plus' : 'minus'} size={20} />
      </div>
      <div className="fl">
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <b>{item.title || '—'}</b>
          {item.personal && (
            <span
              className="bg"
              style={{
                background: '#F3E8FF',
                color: '#6D28D9',
                fontSize: '11px',
                padding: '2px 7px',
              }}
            >
              ব্যক্তিগত
            </span>
          )}
        </div>
        <small>
          {tb(item.date)} · {subLabel}
          {item.info ? ` · ${item.info}` : ''}
        </small>
      </div>
      <div className={`am ${isPositiveIncome ? 'income' : 'expense'}`}>
        {item.kind === 'income' ? (item.amt >= 0 ? '+' : '−') : '−'}
        {money(displayAmt)}
      </div>
      {item.editableTx && onEditTx && (
        <button
          type="button"
          className="x"
          style={{ minWidth: '44px', minHeight: '44px' }}
          aria-label={`এডিট ${item.title || 'লেনদেন'}`}
          onClick={() => onEditTx(item.editableTx!)}
        >
          <Ico name="edit" size={16} />
        </button>
      )}
      {item.editableTx && onDeleteTx && (
        <button
          type="button"
          className="x"
          style={{ minWidth: '44px', minHeight: '44px' }}
          aria-label={`মুছুন ${item.title || 'লেনদেন'}`}
          onClick={() => onDeleteTx(item.editableTx!.id)}
        >
          ✕
        </button>
      )}
    </div>
  );
};

export const HomeView: React.FC<{
  profile: UserProfile;
  db: AppData;
  pinnedNotesCount?: number;
  onOpenNotes?: () => void;
  onNavigateDebts?: (k: DebtKind) => void;
  onNavigateProds?: () => void;
  onOpenForm: (type: FormIntent, o?: Partial<FormDraft>) => void;
  onGoProdsAndToast: () => void;
  onEditTx: (tx: Transaction) => void;
  onDeleteTx: (id: string) => void;
  onOpenLegacyMigration?: () => void;
}> = ({
  profile,
  db,
  pinnedNotesCount = 0,
  onOpenNotes,
  onNavigateDebts,
  onNavigateProds,
  onOpenForm,
  onGoProdsAndToast,
  onEditTx,
  onDeleteTx,
  onOpenLegacyMigration,
}) => {
  const deductPersonal = profile.deductPersonalFromProfit !== false;
  const r = rng('today');
  const todaySummary = useMemo(
    () => computeAccountingPeriodSummary(db, r[0], r[1], { deductPersonalFromProfit: deductPersonal }),
    [db, r[0], r[1], deductPersonal],
  );
  const allSummary = useMemo(
    () =>
      computeAccountingPeriodSummary(db, '0000-01-01', '9999-12-31', {
        deductPersonalFromProfit: deductPersonal,
      }),
    [db, deductPersonal],
  );
  const legacyNeedsMigration = useMemo(
    () => analyzeLegacyMigration(db).needsMigration,
    [db],
  );
  const lowStockCount = useMemo(
    () => db.prods.filter((p) => p.qty <= (p.lowStockThreshold ?? 2)).length,
    [db.prods],
  );
  const totalReceivable = useMemo(() => leftDebt(db.debts, 'receive'), [db.debts]);
  const totalPayable = useMemo(() => leftDebt(db.debts, 'pay'), [db.debts]);
  const recent = allSummary.ledgerItems.slice(-6).reverse();

  return (
    <>
      <div>
        <small className="mu">
          {new Date().toLocaleDateString('bn-BD', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}
        </small>
        <h2>স্বাগতম, {profile.name} 👋</h2>
      </div>

      {legacyNeedsMigration && onOpenLegacyMigration && (
        <div
          className="card"
          style={{ background: '#fff8ef', borderColor: '#f5cfa8' }}
        >
          <div className="rw">
            <b style={{ fontSize: '15px', color: '#9c4308' }}>
              পুরনো হিসাব নতুন নিয়মে রূপান্তর বাকি
            </b>
            <button
              type="button"
              className="chip on"
              style={{ background: 'var(--o)', borderColor: 'var(--o)', minHeight: '44px' }}
              onClick={onOpenLegacyMigration}
            >
              আপডেট করুন
            </button>
          </div>
          <small className="mu">
            পুরনো পণ্য কেনা ও বিক্রি নতুন লাভ-ক্ষতি নিয়মে সাজিয়ে নিন।
          </small>
        </div>
      )}

      <div className="hero">
        <small>আজকের নিট লাভ</small>
        <h1>{money(todaySummary.netProfit)}</h1>
        <small style={{ fontSize: '12px' }}>
          পণ্য বিক্রির আয় + অন্যান্য আয় = মোট আয় − খরচ = নিট লাভ
        </small>
        <div className="grid">
          <div>
            <small>পণ্য বিক্রির আয়</small>
            <b>{money(todaySummary.productProfitRecognised)}</b>
            {(todaySummary.cashSaleProductProfit !== 0 ||
              todaySummary.creditCollectionProductProfit !== 0) && (
              <small style={{ fontSize: '11px', display: 'block', marginTop: '2px' }}>
                নগদ {money(todaySummary.cashSaleProductProfit)} · বাকি আদায়{' '}
                {money(todaySummary.creditCollectionProductProfit)}
              </small>
            )}
          </div>
          <div>
            <small>অন্যান্য আয়</small>
            <b>{money(todaySummary.otherIncome)}</b>
          </div>
          <div>
            <small>মোট আয়</small>
            <b>{money(todaySummary.totalIncome)}</b>
          </div>
          <div>
            <small>খরচ</small>
            <b>{money(todaySummary.totalExpense)}</b>
            {todaySummary.personalExpense > 0 && (
              <small style={{ fontSize: '11px', display: 'block', marginTop: '2px' }}>
                দোকান {money(todaySummary.shopExpense)} · ব্যক্তিগত {money(todaySummary.personalExpense)}
              </small>
            )}
          </div>
        </div>
        {allSummary.unrecognisedProfitTotal > 0 && (
          <small style={{ color: '#e6f7ed', fontSize: '12px' }}>
            বাকি বিক্রি আদায় হলে আরও {money(allSummary.unrecognisedProfitTotal)} লাভ আয়ে যোগ হবে
          </small>
        )}
        {todaySummary.unknownCostSaleCount > 0 && (
          <small style={{ color: '#ffe3c4' }}>
            ⚠ আজকের {tb(todaySummary.unknownCostSaleCount)}টি বিক্রির কেনা দাম অজানা
          </small>
        )}
      </div>

      <h3>দ্রুত কাজ</h3>
      <div className="grid">
        <button type="button" className="qa" onClick={() => onOpenForm('income')}>
          <i>
            <Ico name="plus" />
          </i>
          অন্যান্য আয়
        </button>
        <button type="button" className="qa o" onClick={() => onOpenForm('expense')}>
          <i>
            <Ico name="minus" />
          </i>
          খরচ যোগ
        </button>
        <button
          type="button"
          className="qa"
          onClick={() => (db.prods.length ? onOpenForm('sale') : onGoProdsAndToast())}
        >
          <i>
            <Ico name="cart" />
          </i>
          পণ্য বিক্রি
        </button>
        <button type="button" className="qa o" onClick={() => onOpenForm('buy')}>
          <i>
            <Ico name="box" />
          </i>
          পণ্য কেনা
        </button>
      </div>

      <h3>ব্যবসার বর্তমান অবস্থা</h3>
      <div className="grid">
        <button
          type="button"
          className="st"
          style={{ textAlign: 'left', minHeight: '44px' }}
          onClick={() => onNavigateProds?.()}
        >
          <small>আজকের বিক্রি ও ক্রয়</small>
          <b>{money(todaySummary.totalSalesAmount)}</b>
          <small style={{ marginTop: '2px' }}>
            আজ ক্রয়: {money(todaySummary.totalPurchasedAmount)}
          </small>
        </button>
        <button
          type="button"
          className="st"
          style={{ textAlign: 'left', minHeight: '44px' }}
          onClick={() => onNavigateProds?.()}
        >
          <small>স্টক মূল্য ({tb(db.prods.length)}টি পণ্য)</small>
          <b className="gr">{money(todaySummary.stockValue)}</b>
          <small
            style={{
              marginTop: '2px',
              color: lowStockCount > 0 ? 'var(--o)' : 'var(--m)',
            }}
          >
            {lowStockCount > 0 ? `⚠ ${tb(lowStockCount)}টি কম স্টক` : 'স্টক পর্যাপ্ত'}
          </small>
        </button>
        <button
          type="button"
          className="st"
          style={{ textAlign: 'left', minHeight: '44px' }}
          onClick={() => onNavigateDebts?.('receive')}
        >
          <small>মোট পাওনা (বাকি পাবো)</small>
          <b className="gr">{money(totalReceivable)}</b>
        </button>
        <button
          type="button"
          className="st"
          style={{ textAlign: 'left', minHeight: '44px' }}
          onClick={() => onNavigateDebts?.('pay')}
        >
          <small>মোট দেনা (বাকি দেবো)</small>
          <b className="ro">{money(totalPayable)}</b>
        </button>
      </div>

      {pinnedNotesCount > 0 && onOpenNotes && (
        <button
          type="button"
          className="row"
          style={{ textAlign: 'left', minHeight: '48px', width: '100%' }}
          onClick={onOpenNotes}
        >
          <span className="ic income" aria-hidden="true">
            <Ico name="note" size={18} />
          </span>
          <span className="fl">
            <b>📌 পিন করা নোট ({tb(pinnedNotesCount)}টি)</b>
            <small>নোটপ্যাড দেখতে ট্যাপ করুন</small>
          </span>
          <span className="mu" style={{ fontWeight: 700, fontSize: '18px' }}>
            ›
          </span>
        </button>
      )}

      <h3>সাম্প্রতিক আয়-খরচ</h3>
      {recent.length > 0 ? (
        recent.map((item) => (
          <LedgerRow
            key={item.id}
            item={item}
            onEditTx={onEditTx}
            onDeleteTx={onDeleteTx}
          />
        ))
      ) : (
        <p className="mu c">এখনো কোনো আয় বা খরচ নেই। মাইক চেপে বলুন!</p>
      )}
    </>
  );
};

export const TransactionsView: React.FC<{
  db: AppData;
  deductPersonalFromProfit?: boolean;
  onEditTx: (tx: Transaction) => void;
  onDeleteTx: (id: string) => void;
}> = ({ db, deductPersonalFromProfit = true, onEditTx, onDeleteTx }) => {
  const [search, setSearch] = useState('');
  const [tf, setTf] = useState<'all' | 'income' | 'expense' | 'personal'>('all');

  const summary = useMemo(
    () =>
      computeAccountingPeriodSummary(db, '0000-01-01', '9999-12-31', {
        deductPersonalFromProfit,
      }),
    [db, deductPersonalFromProfit],
  );

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return summary.ledgerItems
      .filter((x) => {
        if (tf === 'personal') {
          if (x.kind !== 'expense' || !x.personal) return false;
        } else if (tf !== 'all' && x.kind !== tf) {
          return false;
        }
        if (!q) return true;
        return (
          x.title.toLowerCase().includes(q) ||
          (x.info || '').toLowerCase().includes(q) ||
          (x.cat || '').toLowerCase().includes(q) ||
          x.date.includes(q)
        );
      })
      .slice()
      .reverse();
  }, [summary.ledgerItems, tf, search]);

  return (
    <>
      <h2>আয় ও খরচ (লেনদেন)</h2>
      <VoiceInput
        aria-label="লেনদেন খুঁজুন"
        voiceLabel="লেনদেন খুঁজুন"
        placeholder="খুঁজুন…"
        value={search}
        onValueChange={setSearch}
      />
      <div className="chips">
        {([
          ['all', 'সব'],
          ['income', 'আয়'],
          ['expense', 'খরচ'],
          ['personal', 'ব্যক্তিগত'],
        ] as const).map(([k, l]) => (
          <button
            key={k}
            type="button"
            className={`chip ${tf === k ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => setTf(k)}
          >
            {l}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {list.length > 0 ? (
          list.map((item) => (
            <LedgerRow
              key={item.id}
              item={item}
              onEditTx={onEditTx}
              onDeleteTx={onDeleteTx}
            />
          ))
        ) : (
          <p className="mu c">কিছু পাওয়া যায়নি</p>
        )}
      </div>
    </>
  );
};

export const DebtsView: React.FC<{
  db: AppData;
  dt: DebtKind;
  setDt: (k: DebtKind) => void;
  onOpenForm: (type: FormIntent) => void;
  onOpenPay: (d: Debt) => void;
  onEditDebt: (d: Debt) => void;
  onDeleteDebt: (id: string) => void;
  onDeleteDebtPayment: (d: Debt, paymentIndex: number) => void;
}> = ({
  db,
  dt,
  setDt,
  onOpenForm,
  onOpenPay,
  onEditDebt,
  onDeleteDebt,
  onDeleteDebtPayment,
}) => {
  const [typeFilter, setTypeFilter] = useState<'all' | DebtType>('all');

  const kindDebts = db.debts.filter((d) => d.kind === dt);
  const filtered = kindDebts.filter(
    (d) => typeFilter === 'all' || getEffectiveDebtType(d) === typeFilter,
  );
  const totalLeft = round2(
    filtered.reduce((a, d) => a + Math.max(0, d.amt - d.paid), 0),
  );
  const subFilterTypes = dt === 'receive' ? RECEIVE_DEBT_TYPES : PAY_DEBT_TYPES;

  return (
    <>
      <div className="tabs">
        <button
          type="button"
          className={dt === 'receive' ? 'on' : ''}
          style={{ minHeight: '44px' }}
          onClick={() => {
            setDt('receive');
            setTypeFilter('all');
          }}
        >
          আমার পাওনা
        </button>
        <button
          type="button"
          className={dt === 'pay' ? 'on' : ''}
          style={{ minHeight: '44px' }}
          onClick={() => {
            setDt('pay');
            setTypeFilter('all');
          }}
        >
          আমার দেনা
        </button>
      </div>

      <div className="chips" role="group" aria-label="বাকির ধরন ফিল্টার">
        <button
          type="button"
          className={`chip ${typeFilter === 'all' ? 'on' : ''}`}
          style={{ minHeight: '44px' }}
          onClick={() => setTypeFilter('all')}
        >
          সব
        </button>
        {subFilterTypes.map((dtKey) => (
          <button
            key={dtKey}
            type="button"
            className={`chip ${typeFilter === dtKey ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => setTypeFilter(dtKey)}
          >
            {DEBT_TYPE_LABELS[dtKey]}
          </button>
        ))}
      </div>

      <div className="card big">
        <small className="mu">মোট বাকি</small>
        <h2 className={dt === 'pay' ? 'ro' : 'gr'}>{money(totalLeft)}</h2>
      </div>

      <button type="button" className="btn l" onClick={() => onOpenForm(dt)}>
        + নতুন যোগ করুন
      </button>

      {filtered.length > 0 ? (
        filtered
          .slice()
          .reverse()
          .map((d) => {
            const leftAmt = round2(Math.max(0, d.amt - d.paid));
            const pct = d.amt > 0 ? Math.min(100, (d.paid / d.amt) * 100) : 0;
            const effType = getEffectiveDebtType(d);
            return (
              <div key={d.id} className="card">
                <div className="rw">
                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center', minWidth: 0 }}>
                    {d.photo ? (
                      <img className="avt" src={d.photo} alt={d.person} />
                    ) : (
                      <div className="avt">{(d.person || '?')[0]}</div>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <b style={{ fontSize: '18px', display: 'block' }}>{d.person}</b>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginTop: '2px' }}>
                        <span className={`bg ${effType === 'expense_payable' ? 'lw' : ''}`}>
                          {DEBT_TYPE_LABELS[effType]}
                        </span>
                        {effType === 'expense_payable' && d.cat && (
                          <small className="mu">{d.cat}</small>
                        )}
                        {d.phone && (
                          <a
                            href={`tel:${d.phone}`}
                            style={{ color: 'var(--g)', fontSize: '13px', textDecoration: 'none' }}
                          >
                            📞 {tb(d.phone)}
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                  <b>{money(leftAmt)}</b>
                </div>

                <small className="mu">
                  {tb(d.date)} · {d.note ? `${d.note} · ` : ''}মোট {money(d.amt)} ·{' '}
                  {dt === 'pay' ? 'দিয়েছি' : 'পেয়েছি'} {money(d.paid)}
                </small>

                <div className="pb">
                  <i style={{ width: `${pct}%` }} />
                </div>

                {d.pays && d.pays.length > 0 && (
                  <div
                    style={{
                      background: '#f6faf7',
                      borderRadius: '12px',
                      padding: '8px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                    }}
                  >
                    <small className="mu" style={{ fontWeight: 600 }}>
                      পরিশোধের ইতিহাস ({tb(d.pays.length)}টি)
                    </small>
                    {d.pays.map((pay, idx) => (
                      <div key={pay.id || `${d.id}_p_${idx}`} className="rw" style={{ fontSize: '13px' }}>
                        <span>
                          {tb(pay.date)} — <b>{money(pay.a)}</b>
                        </span>
                        <button
                          type="button"
                          className="x"
                          style={{ minWidth: '44px', minHeight: '44px' }}
                          aria-label={`${d.person}-এর ${tb(pay.date)} তারিখের পেমেন্ট মুছুন`}
                          onClick={() => onDeleteDebtPayment(d, idx)}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="rw">
                  {leftAmt > 0 ? (
                    <button
                      type="button"
                      className="chip on"
                      style={{ minHeight: '44px' }}
                      onClick={() => onOpenPay(d)}
                    >
                      পেমেন্ট {dt === 'pay' ? 'দিন' : 'নিন'}
                    </button>
                  ) : (
                    <small className="gr">✅ পরিশোধিত</small>
                  )}
                  <span>
                    <button
                      type="button"
                      className="x"
                      style={{ minWidth: '44px', minHeight: '44px' }}
                      aria-label={`এডিট ${d.person}`}
                      onClick={() => onEditDebt(d)}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="x"
                      style={{ minWidth: '44px', minHeight: '44px' }}
                      aria-label={`মুছুন ${d.person}`}
                      onClick={() => onDeleteDebt(d.id)}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              </div>
            );
          })
      ) : (
        <p className="mu c">কোনো হিসাব নেই</p>
      )}
    </>
  );
};

const REPORT_CHIPS: Array<[ReportRangeKey, string]> = [
  ['today', 'আজ'],
  ['yest', 'গতকাল'],
  ['this_week', 'এই সপ্তাহ'],
  ['last_week', 'গত সপ্তাহ'],
  ['this_month', 'এই মাস'],
  ['last_month', 'গত মাস'],
  ['custom', 'কাস্টম'],
];

export const ReportsView: React.FC<{
  uid: string;
  isOnline: boolean;
  profile: UserProfile;
  db: AppData;
  reportSelection: ReportSelection;
  onChangeReportSelection: (sel: ReportSelection) => void;
  onEditTx: (tx: Transaction) => void;
  onDeleteTx: (id: string) => void;
  onFetchAiAdvice: (payload: AdvicePayload) => Promise<string[] | null>;
  onToast: (msg: string) => void;
}> = ({
  uid,
  isOnline,
  profile,
  db,
  reportSelection,
  onChangeReportSelection,
  onEditTx,
  onDeleteTx,
  onFetchAiAdvice,
  onToast,
}) => {
  const deductPersonal = profile.deductPersonalFromProfit !== false;
  const computed = computeReportRange(reportSelection);
  const summary = useMemo(
    () =>
      computeAccountingPeriodSummary(db, computed.from, computed.to, {
        deductPersonalFromProfit: deductPersonal,
      }),
    [db, computed.from, computed.to, deductPersonal],
  );

  const dailySeries = computeDailySeries(db, computed.from, computed.to, {
    deductPersonalFromProfit: deductPersonal,
  });
  const categoryBreakdown = computeCategoryBreakdown(db, computed.from, computed.to, {
    deductPersonalFromProfit: deductPersonal,
  });
  const comparison = computeComparisonMetrics(db, new Date(), {
    deductPersonalFromProfit: deductPersonal,
  });
  const localInsights = generateLocalInsights(db, reportSelection, new Date(), {
    deductPersonalFromProfit: deductPersonal,
  });
  const advicePayload = buildAdvicePayload(db, reportSelection, new Date(), {
    deductPersonalFromProfit: deductPersonal,
  });

  const [aiTips, setAiTips] = useState<string[] | null>(null);
  const [adviceBusy, setAdviceBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setAiTips(null);
    void fetchCachedAdvice(uid, advicePayload.adviceId).then((cached) => {
      if (active && cached?.tips?.length) {
        setAiTips(cached.tips);
      }
    });
    return () => {
      active = false;
    };
  }, [uid, advicePayload.adviceId]);

  const handleRequestAiAdvice = async () => {
    if (adviceBusy) return;
    setAdviceBusy(true);
    try {
      const cached = await fetchCachedAdvice(uid, advicePayload.adviceId);
      if (cached?.tips?.length) {
        setAiTips(cached.tips);
        return;
      }
      if (!isOnline) {
        onToast('অফলাইনে আছেন — উপরের সহজ বিশ্লেষণ দেখুন');
        return;
      }
      const tips = await onFetchAiAdvice(advicePayload);
      if (tips && tips.length > 0) {
        setAiTips(tips);
        void saveCachedAdvice(uid, advicePayload.adviceId, advicePayload.periodKey, tips).catch(
          () => {},
        );
      } else {
        onToast('AI পরামর্শ এখন পাওয়া যায়নি — সহজ বিশ্লেষণ চালু আছে');
      }
    } finally {
      setAdviceBusy(false);
    }
  };

  const todayIso = toIsoDate(new Date());

  return (
    <>
      <h2>রিপোর্ট</h2>
      <div className="chips">
        {REPORT_CHIPS.map(([k, l]) => (
          <button
            key={k}
            type="button"
            className={`chip ${reportSelection.rangeKey === k ? 'on' : ''}`}
            style={{ minHeight: '44px' }}
            onClick={() => {
              if (k === 'custom') {
                onChangeReportSelection({
                  rangeKey: 'custom',
                  customFrom: reportSelection.customFrom || addDaysIso(todayIso, -6),
                  customTo: reportSelection.customTo || todayIso,
                });
              } else {
                onChangeReportSelection({ rangeKey: k });
              }
            }}
          >
            {l}
          </button>
        ))}
      </div>

      {reportSelection.rangeKey === 'custom' && (
        <div className="grid">
          <label>
            শুরু তারিখ
            <VoiceInput
              voiceLabel="শুরু তারিখ"
              type="date"
              value={computed.from}
              max={computed.to}
              onValueChange={(val) =>
                onChangeReportSelection({
                  rangeKey: 'custom',
                  customFrom: val || computed.from,
                  customTo: computed.to,
                })
              }
            />
          </label>
          <label>
            শেষ তারিখ
            <VoiceInput
              voiceLabel="শেষ তারিখ"
              type="date"
              value={computed.to}
              min={computed.from}
              onValueChange={(val) =>
                onChangeReportSelection({
                  rangeKey: 'custom',
                  customFrom: computed.from,
                  customTo: val || computed.to,
                })
              }
            />
          </label>
        </div>
      )}

      <div className="hero">
        <small>
          {computed.label} ({tb(computed.from)} – {tb(computed.to)}) · নিট লাভ
        </small>
        <h1>{money(summary.netProfit)}</h1>
        <div className="grid">
          <div>
            <small>পণ্য বিক্রির আয়</small>
            <b>{money(summary.productProfitRecognised)}</b>
          </div>
          <div>
            <small>অন্যান্য আয়</small>
            <b>{money(summary.otherIncome)}</b>
          </div>
          <div>
            <small>মোট আয়</small>
            <b>{money(summary.totalIncome)}</b>
          </div>
          <div>
            <small>খরচ (পণ্য ক্রয় বাদে)</small>
            <b>{money(summary.totalExpense)}</b>
            {summary.personalExpense > 0 && (
              <small style={{ fontSize: '11px', display: 'block', marginTop: '2px' }}>
                দোকান {money(summary.shopExpense)} · ব্যক্তিগত {money(summary.personalExpense)}
              </small>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="rw">
          <b>আয় ও লাভের পূর্ণ বিবরণ</b>
          <span className="bg">{computed.label}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '14px' }}>
          <div className="rw">
            <span className="mu">নগদ বিক্রির আয়</span>
            <b className="gr">{money(summary.cashSaleProductProfit)}</b>
          </div>
          <div className="rw">
            <span className="mu">বাকি বিক্রি আদায় থেকে আয়</span>
            <b className="gr">{money(summary.creditCollectionProductProfit)}</b>
          </div>
          <div className="rw">
            <span className="mu">
              অন্যান্য আয়
              {summary.serviceCollectionIncome > 0
                ? ` (সার্ভিস আদায় ${money(summary.serviceCollectionIncome)} সহ)`
                : ''}
            </span>
            <b className="gr">{money(summary.otherIncome)}</b>
          </div>
          <div
            className="rw"
            style={{ borderTop: '1px dashed var(--ln)', paddingTop: '6px', marginTop: '2px' }}
          >
            <b>মোট আয়</b>
            <b className="gr">{money(summary.totalIncome)}</b>
          </div>
          <div className="rw">
            <span className="mu">দোকান পরিচালনার খরচ (পণ্য ক্রয় ব্যতীত)</span>
            <b className="ro">− {money(summary.shopExpense)}</b>
          </div>
          <div className="rw">
            <span className="mu">
              ব্যক্তিগত খরচ{' '}
              <small>
                ({summary.personalExpenseDeducted ? 'নিট লাভ থেকে বাদ' : 'নিট লাভ থেকে বাদ নয়'})
              </small>
            </span>
            <b style={{ color: '#6D28D9' }}>
              {summary.personalExpenseDeducted ? '− ' : ''}
              {money(summary.personalExpense)}
            </b>
          </div>
          <div
            className="rw"
            style={{ borderTop: '1.5px solid var(--ln)', paddingTop: '6px', marginTop: '2px' }}
          >
            <b style={{ fontSize: '15px' }}>নিট লাভ</b>
            <b className={summary.netProfit >= 0 ? 'gr' : 'ro'} style={{ fontSize: '16px' }}>
              {money(summary.netProfit)}
            </b>
          </div>
        </div>
        <div
          style={{
            background: '#f6faf7',
            borderRadius: '12px',
            padding: '8px 10px',
            fontSize: '12.5px',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
          }}
        >
          <div className="rw">
            <span className="mu">মোট বিক্রি</span>
            <b>{money(summary.totalSalesAmount)}</b>
          </div>
          <div className="rw">
            <span className="mu">বিক্রিত পণ্যের ক্রয়মূল্য (COGS)</span>
            <b>{money(summary.totalSalesCogs)}</b>
          </div>
          {summary.unrecognisedProfitTotal > 0 && (
            <div className="rw">
              <span className="mu">অনাদায়ী বাকি লাভ (পরে যোগ হবে)</span>
              <b className="ro">{money(summary.unrecognisedProfitTotal)}</b>
            </div>
          )}
        </div>
      </div>

      <div className="grid">
        <div className="st">
          <small>মোট ক্রয় (তথ্য)</small>
          <b>{money(summary.totalPurchasedAmount)}</b>
        </div>
        <div className="st">
          <small>স্টকে আটকে থাকা টাকা</small>
          <b className="gr">{money(summary.stockValue)}</b>
        </div>
        <div className="st">
          <small>মোট পাওনা</small>
          <b className="gr">{money(leftDebt(db.debts, 'receive'))}</b>
        </div>
        <div className="st">
          <small>মোট দেনা</small>
          <b className="ro">{money(leftDebt(db.debts, 'pay'))}</b>
        </div>
      </div>

      <ReportCharts
        rangeLabel={computed.label}
        dailySeries={dailySeries}
        categoryBreakdown={categoryBreakdown}
        comparison={comparison}
      />

      {summary.productMetrics.length > 0 && (
        <div className="card">
          <div className="rw">
            <b>পণ্যভিত্তিক বিক্রি ও লাভ</b>
            <span className="bg">{tb(summary.productMetrics.length)}টি পণ্য</span>
          </div>
          {(summary.bestSellingProduct || summary.mostProfitableProduct) && (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {summary.bestSellingProduct && (
                <span className="bg">
                  🏆 বেশি বিক্রি: {summary.bestSellingProduct.productName} ({tb(summary.bestSellingProduct.soldQty)} পিস)
                </span>
              )}
              {summary.mostProfitableProduct && (
                <span className="bg">
                  💰 বেশি লাভ: {summary.mostProfitableProduct.productName} ({money(summary.mostProfitableProduct.recognisedProfit)})
                </span>
              )}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '4px' }}>
            {summary.productMetrics
              .slice()
              .sort((a, b) => b.recognisedProfit - a.recognisedProfit || b.salesAmount - a.salesAmount)
              .slice(0, 12)
              .map((pm) => (
                <div
                  key={pm.productId}
                  style={{
                    borderTop: '1px solid var(--ln)',
                    paddingTop: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px',
                  }}
                >
                  <div className="rw">
                    <b style={{ fontSize: '14.5px' }}>
                      {pm.productName}
                      {pm.hasUnknownCost ? ' ⚠' : ''}
                    </b>
                    <b className={pm.recognisedProfit >= 0 ? 'gr' : 'ro'}>
                      {money(pm.recognisedProfit)}
                    </b>
                  </div>
                  <div className="rw" style={{ fontSize: '12px' }}>
                    <span className="mu">
                      বিক্রি {tb(pm.soldQty)} পিস · {money(pm.salesAmount)}
                    </span>
                    <span className="mu">
                      খরচ(COGS): {pm.hasUnknownCost ? 'অজানা' : money(pm.cogsAmount)}
                    </span>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* Local Insights */}
      <div className="card">
        <div className="rw">
          <b>সহজ বিশ্লেষণ</b>
          <span className="bg">ফ্রি</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '14px' }}>
          {localInsights.map((line, idx) => (
            <div key={idx}>• {line}</div>
          ))}
        </div>

        <button
          type="button"
          className="btn l"
          style={{ display: 'flex', gap: '8px', justifyContent: 'center', alignItems: 'center' }}
          disabled={adviceBusy}
          onClick={() => void handleRequestAiAdvice()}
        >
          <Ico name="sparkles" size={18} />
          {adviceBusy ? 'পরামর্শ তৈরি হচ্ছে…' : aiTips ? 'AI পরামর্শ দেখুন' : 'AI পরামর্শ'}
        </button>

        {aiTips && aiTips.length > 0 && (
          <div className="info" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <b>ব্যবসায়িক AI পরামর্শ ({computed.label})</b>
            {aiTips.map((tip, idx) => (
              <div key={idx}>
                {tb(idx + 1)}. {tip}
              </div>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        className="btn"
        style={{ display: 'flex', gap: '8px', justifyContent: 'center', alignItems: 'center' }}
        onClick={() =>
          printPdfReport({
            biz: profile.biz,
            name: profile.name,
            selection: reportSelection,
            db,
            deductPersonalFromProfit: deductPersonal,
            aiTips,
            onStart: () => onToast('রিপোর্ট তৈরি হচ্ছে…'),
          })
        }
      >
        <Ico name="pdf" size={20} /> PDF রিপোর্ট ডাউনলোড
      </button>
      <p className="mu c" style={{ fontSize: '12px' }}>
        প্রিন্ট স্ক্রিনে “PDF হিসেবে সংরক্ষণ করুন” বেছে নিন
      </p>

      <h3>আয়-খরচ তালিকা ({tb(summary.ledgerItems.length)}টি)</h3>
      {summary.ledgerItems.length > 0 ? (
        summary.ledgerItems
          .slice()
          .reverse()
          .slice(0, 30)
          .map((item) => (
            <LedgerRow
              key={item.id}
              item={item}
              onEditTx={onEditTx}
              onDeleteTx={onDeleteTx}
            />
          ))
      ) : (
        <p className="mu c">এই সময়ে কোনো আয় বা খরচ নেই</p>
      )}
    </>
  );
};

export const ChatView: React.FC<{
  chat: ChatMessage[];
  quickSaveEnabled: boolean;
  logCount: number;
  onToggleQuickSave: () => void;
  onOpenHelp: () => void;
  onOpenLog: () => void;
  onSend: (text: string) => void;
  onOpenVoice: () => void;
  onOpenActionDraft: (draft: FormDraft) => void;
  onOpenPreviewActions: (actions: NonNullable<ChatMessage['actions']>, userText: string) => void;
}> = ({
  chat,
  quickSaveEnabled,
  logCount,
  onToggleQuickSave,
  onOpenHelp,
  onOpenLog,
  onSend,
  onOpenVoice,
  onOpenActionDraft,
  onOpenPreviewActions,
}) => {
  const [input, setInput] = useState('');
  const quick = ['আজকের হিসাব', 'এই মাসের লাভ', 'কার কাছে পাবো', 'কাকে দিতে হবে', 'স্টক কত'];

  const send = () => {
    const t = input.trim();
    if (!t) return;
    setInput('');
    onSend(t);
  };

  return (
    <>
      <div className="rw" style={{ gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`chip ${quickSaveEnabled ? 'on' : ''}`}
          style={{ minHeight: '44px', padding: '0 12px' }}
          aria-pressed={quickSaveEnabled}
          onClick={onToggleQuickSave}
        >
          ⚡ দ্রুত সেভ: {quickSaveEnabled ? 'চালু' : 'বন্ধ'}
        </button>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className="chip"
            style={{ minHeight: '44px', padding: '0 12px' }}
            onClick={onOpenLog}
          >
            📜 লগ ({tb(logCount)})
          </button>
          <button
            type="button"
            className="chip"
            aria-label="উদাহরণ দেখুন"
            style={{ minHeight: '44px', minWidth: '44px', padding: '0 12px' }}
            onClick={onOpenHelp}
          >
            ? উদাহরণ
          </button>
        </div>
      </div>

      <div className="chips">
        {quick.map((q) => (
          <button key={q} type="button" className="chip" onClick={() => onSend(q)}>
            {q}
          </button>
        ))}
      </div>

      <div className="ch">
        {chat.map((m, idx) => (
          <div key={idx} className={`bub ${m.u ? 'u' : ''}`}>
            {m.t}
            {m.actions && m.actions.length > 0 && (
              <button
                type="button"
                className="btn"
                style={{ marginTop: '8px', padding: '9px', minHeight: '44px' }}
                onClick={() => {
                  const prevUserMsg =
                    chat
                      .slice(0, idx)
                      .reverse()
                      .find((x) => x.u === 1)?.t || m.t;
                  onOpenPreviewActions(m.actions!, prevUserMsg);
                }}
              >
                {m.actions.length > 1
                  ? `দেখে একসাথে সেভ করুন (${tb(m.actions.length)}টি)`
                  : 'দেখে সেভ করুন'}
              </button>
            )}
            {!m.actions && m.act && (
              <button
                type="button"
                className="btn"
                style={{ marginTop: '8px', padding: '9px', minHeight: '44px' }}
                onClick={() => onOpenActionDraft({ ...m.act! })}
              >
                দেখে সেভ করুন
              </button>
            )}
            {m.clarification && m.clarification.options.length > 0 && (
              <div className="chips" style={{ marginTop: '8px' }}>
                {m.clarification.options.map((opt, oIdx) => (
                  <button
                    key={oIdx}
                    type="button"
                    className="btn l"
                    style={{
                      minHeight: '44px',
                      padding: '8px 12px',
                      fontSize: '13.5px',
                      width: 'auto',
                    }}
                    onClick={() => {
                      const prevUserMsg =
                        chat
                          .slice(0, idx)
                          .reverse()
                          .find((x) => x.u === 1)?.t || '';
                      onSend(prevUserMsg ? `${prevUserMsg} (${opt})` : opt);
                    }}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <div style={{ height: '60px' }} />

      <div className="cin">
        <input
          aria-label="প্রশ্ন বা হিসাব লিখুন"
          placeholder="প্রশ্ন বা হিসাব লিখুন…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') send();
          }}
        />
        <button type="button" className="mc" aria-label="ভয়েস" onClick={onOpenVoice}>
          <Ico name="mic" size={22} />
        </button>
        <button type="button" aria-label="পাঠান" onClick={send}>
          ➤
        </button>
      </div>
    </>
  );
};

export const SettingsView: React.FC<{
  profile: UserProfile;
  sub: UserSubscription | null;
  isAdmin: boolean;
  pendingPaymentCount?: number;
  isEmailProvider: boolean;
  config: AppConfig;
  legacyNeedsMigration?: boolean;
  notesCount?: number;
  pinnedNotesCount?: number;
  userItemRules?: UserItemRule[];
  productAliases?: ProductAlias[];
  prods?: Product[];
  onToggleDeductPersonal?: (val: boolean) => Promise<void>;
  onUpdateItemRule?: (rule: UserItemRule, bucket: SpendBucket | MemoryBucket) => Promise<void>;
  onDeleteItemRule?: (ruleId: string) => Promise<void>;
  onUpdateProductAlias?: (
    alias: ProductAlias,
    nextProductId: string,
    nextAliasText?: string,
  ) => Promise<void>;
  onDeleteProductAlias?: (aliasId: string) => Promise<void>;
  onClearAllRulesAndAliases?: () => void;
  onOpenNotes?: () => void;
  onOpenLegacyMigration?: () => void;
  onOpenCalc: () => void;
  onOpenPay: () => void;
  onOpenAdmin: () => void;
  onSaveProfile: (name: string, biz: string, ph: string) => Promise<void>;
  onChangePassword: (currentPw: string, newPw: string) => Promise<void>;
  onBackup: () => void;
  onRestore: (file: File) => void;
  onLogout: () => void;
  onWipeData: () => void;
  onDeleteAccount: () => void;
  onSetPage?: (p: PageKey) => void;
}> = ({
  profile,
  sub,
  isAdmin,
  pendingPaymentCount = 0,
  isEmailProvider,
  config,
  legacyNeedsMigration = false,
  notesCount = 0,
  pinnedNotesCount = 0,
  userItemRules = [],
  productAliases = [],
  prods = [],
  onToggleDeductPersonal,
  onUpdateItemRule,
  onDeleteItemRule,
  onUpdateProductAlias,
  onDeleteProductAlias,
  onClearAllRulesAndAliases,
  onOpenNotes,
  onOpenLegacyMigration,
  onOpenCalc,
  onOpenPay,
  onOpenAdmin,
  onSaveProfile,
  onChangePassword,
  onBackup,
  onRestore,
  onLogout,
  onWipeData,
  onDeleteAccount,
}) => {
  const deductPersonal = profile.deductPersonalFromProfit !== false;
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
  const [aliasEditText, setAliasEditText] = useState('');
  const [aliasEditPid, setAliasEditPid] = useState('');
  const [name, setName] = useState(profile.name);
  const [biz, setBiz] = useState(profile.biz);
  const [ph, setPh] = useState(profile.ph);
  const [profileErr, setProfileErr] = useState('');
  const [saving, setSaving] = useState(false);

  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    setName(profile.name);
    setBiz(profile.biz);
    setPh(profile.ph);
  }, [profile.name, profile.biz, profile.ph]);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileErr('');
    const cleanPhone = bn(ph).replace(/\D/g, '');
    if (!biz.trim()) {
      setProfileErr('ব্যবসার নাম দিন');
      return;
    }
    if (!name.trim()) {
      setProfileErr('মালিকের নাম দিন');
      return;
    }
    if (cleanPhone && !/^\d{11}$/.test(cleanPhone)) {
      setProfileErr('১১ ডিজিটের মোবাইল নম্বর দিন');
      return;
    }
    setSaving(true);
    try {
      await onSaveProfile(name.trim(), biz.trim(), cleanPhone);
    } finally {
      setSaving(false);
    }
  };

  const handlePwSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwErr('');
    if (!curPw) {
      setPwErr('বর্তমান পাসওয়ার্ড দিন');
      return;
    }
    if (newPw.length < 6) {
      setPwErr('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের দিন');
      return;
    }
    setPwBusy(true);
    try {
      await onChangePassword(curPw, newPw);
      setCurPw('');
      setNewPw('');
    } finally {
      setPwBusy(false);
    }
  };

  const subStatusLabel = isAdmin
    ? 'অ্যাডমিন (সীমাহীন)'
    : sub?.status === 'active'
      ? 'সক্রিয়'
      : sub?.status === 'trial'
        ? 'ফ্রি ট্রায়াল'
        : sub?.status === 'cancelled'
          ? 'বাতিল'
          : 'মেয়াদ শেষ';

  return (
    <>
      <h2>সেটিংস</h2>

      {legacyNeedsMigration && onOpenLegacyMigration && (
        <button
          type="button"
          className="btn o"
          onClick={onOpenLegacyMigration}
        >
          পুরনো হিসাব নতুন নিয়মে রূপান্তর (মাইগ্রেশন)
        </button>
      )}

      <button
        type="button"
        className="card"
        style={{ flexDirection: 'row', alignItems: 'center', gap: '12px', textAlign: 'left' }}
        onClick={onOpenCalc}
      >
        <span className="ib">
          <Ico name="calc" />
        </span>
        <span>
          <b>ক্যালকুলেটর</b>
          <small className="mu" style={{ display: 'block' }}>
            দ্রুত হিসাব করুন, ফলাফল আয়/খরচে যোগ করুন
          </small>
        </span>
      </button>

      {onOpenNotes && (
        <button
          type="button"
          className="card"
          style={{ flexDirection: 'row', alignItems: 'center', gap: '12px', textAlign: 'left', minHeight: '64px' }}
          onClick={onOpenNotes}
        >
          <span className="ib">
            <Ico name="note" />
          </span>
          <span style={{ flex: 1 }}>
            <span className="rw">
              <b>নোটপ্যাড</b>
              <span className="bg">
                {tb(notesCount)}টি
                {pinnedNotesCount > 0 ? ` · 📌 ${tb(pinnedNotesCount)}` : ''}
              </span>
            </span>
            <small className="mu" style={{ display: 'block' }}>
              কাজের তালিকা, ফোন নম্বর ও জরুরি নোট সেভ রাখুন
            </small>
          </span>
        </button>
      )}

      {isAdmin && (
        <button
          type="button"
          className="btn"
          style={{
            background: 'var(--d)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            gap: '8px',
          }}
          onClick={onOpenAdmin}
        >
          <span>অ্যাডমিন প্যানেল খুলুন</span>
          {pendingPaymentCount > 0 && (
            <span className="bg lw" data-testid="settings-admin-pending-badge">
              {tb(pendingPaymentCount)} অপেক্ষমাণ
            </span>
          )}
        </button>
      )}

      <div className="card">
        <div className="rw">
          <b>সাবস্ক্রিপশন স্ট্যাটাস</b>
          <span className={`bg ${!isAdmin && (!sub || sub.expiryMs <= Date.now()) ? 'lw' : ''}`}>
            {subStatusLabel}
          </span>
        </div>
        <small className="mu">
          {isAdmin
            ? 'অ্যাডমিন একাউন্টের জন্য পেমেন্ট প্রয়োজন নেই'
            : sub
              ? `মেয়াদ: ${formatBnDate(sub.expiryMs)}`
              : 'কোনো সক্রিয় সাবস্ক্রিপশন নেই'}
        </small>
        {!isAdmin && (
          <button type="button" className="btn" onClick={onOpenPay}>
            নবায়ন করুন ({money(config.price)} / মাস)
          </button>
        )}
      </div>

      {!isInstalled && isInstallable && (
        <button type="button" className="btn l" onClick={() => void install()}>
          📲 অ্যাপ হিসেবে ফোনে ইনস্টল করুন
        </button>
      )}
      {!isInstalled && !isInstallable && isIOS && (
        <button type="button" className="btn l" onClick={() => setShowIOSGuide(true)}>
          📲 iPhone/iPad-এ ইনস্টল নির্দেশিকা
        </button>
      )}

      {showIOSGuide && (
        <div className="card">
          <b>iPhone / iPad-এ ইনস্টল করুন</b>
          <small className="mu">
            ১. Safari-র নিচে Share বাটনে ট্যাপ করুন।
            <br />
            ২. “Add to Home Screen” বেছে নিন।
          </small>
          <button type="button" className="btn l" onClick={() => setShowIOSGuide(false)}>
            বন্ধ করুন
          </button>
        </div>
      )}

      {onToggleDeductPersonal && (
        <div className="card">
          <div className="rw" style={{ gap: '10px' }}>
            <div style={{ flex: 1 }}>
              <b>ব্যক্তিগত খরচ নিট লাভ থেকে বাদ যাবে</b>
              <small className="mu" style={{ display: 'block', marginTop: '2px' }}>
                {deductPersonal
                  ? 'চালু: বাজার/ব্যক্তিগত খরচ নিট লাভ থেকে বিয়োগ হচ্ছে'
                  : 'বন্ধ: শুধু দোকানের খরচ নিট লাভ থেকে বিয়োগ হচ্ছে'}
              </small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={deductPersonal}
              aria-label="ব্যক্তিগত খরচ নিট লাভ থেকে বাদ দিন"
              className={`chip ${deductPersonal ? 'on' : ''}`}
              style={{ minHeight: '44px', minWidth: '72px' }}
              onClick={() => void onToggleDeductPersonal(!deductPersonal)}
            >
              {deductPersonal ? 'চালু (হ্যাঁ)' : 'বন্ধ (না)'}
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="rw" style={{ gap: '8px' }}>
          <div style={{ flex: 1 }}>
            <b>আমার শেখানো নিয়ম</b>
            <small className="mu" style={{ display: 'block', marginTop: '2px' }}>
              নিয়ম {tb(userItemRules.length)}টি · পণ্যের অ্যালিয়াস {tb(productAliases.length)}টি
            </small>
          </div>
          <button
            type="button"
            className="chip"
            data-testid="settings-rules-toggle"
            style={{ minHeight: '44px' }}
            onClick={() => setRulesExpanded((v) => !v)}
          >
            {rulesExpanded ? 'লুকান' : 'দেখুন'}
          </button>
        </div>
        {rulesExpanded && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '6px' }}>
            {userItemRules.length === 0 && productAliases.length === 0 ? (
              <small className="mu">
                এখনো কোনো শেখানো নিয়ম বা অ্যালিয়াস নেই — ভয়েস বা চ্যাটে হিসাব কনফার্ম করলে এখানে জমা হবে।
              </small>
            ) : (
              <>
                {userItemRules.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <small className="mu" style={{ fontWeight: 700 }}>
                      আইটেম নিয়ম ({tb(userItemRules.length)}টি)
                    </small>
                    {userItemRules.map((rule) => {
                      const meta = BUCKET_META[rule.bucket] || BUCKET_META.shop_expense;
                      return (
                        <div
                          key={rule.id}
                          style={{
                            borderTop: '1px solid var(--ln)',
                            paddingTop: '8px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                          }}
                        >
                          <div className="rw" style={{ gap: '8px', alignItems: 'flex-start' }}>
                            <div style={{ flex: 1 }}>
                              <div>
                                <b style={{ fontSize: '14px' }}>{rule.displayName}</b>
                                <span
                                  className="bg"
                                  style={{
                                    marginLeft: '6px',
                                    background: meta.bg,
                                    color: meta.color,
                                    border: `1px solid ${meta.border}`,
                                  }}
                                >
                                  {meta.label}
                                </span>
                                {rule.conflict && (
                                  <span
                                    className="bg"
                                    style={{
                                      marginLeft: '4px',
                                      background: '#fff0ea',
                                      color: '#9c4308',
                                    }}
                                  >
                                    দ্বন্দ্ব
                                  </span>
                                )}
                              </div>
                              <small className="mu" style={{ fontSize: '11.5px', display: 'block' }}>
                                {getRuleSourceLabelBn(rule.source)} · {tb(rule.count || 1)} বার ব্যবহৃত
                              </small>
                            </div>
                            {onDeleteItemRule && (
                              <button
                                type="button"
                                className="x"
                                style={{ minWidth: '44px', minHeight: '44px' }}
                                aria-label={`মুছুন ${rule.displayName}`}
                                onClick={() => void onDeleteItemRule(rule.id)}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                          {onUpdateItemRule && (
                            <div className="chips" style={{ marginTop: 0 }}>
                              {(
                                [
                                  'product_purchase',
                                  'product_sale',
                                  'shop_expense',
                                  'personal_expense',
                                  'other_income',
                                ] as const
                              ).map((bKey) => {
                                const bm = BUCKET_META[bKey];
                                const active =
                                  rule.bucket === bKey ||
                                  (rule.bucket === 'product' && bKey === 'product_purchase');
                                return (
                                  <button
                                    key={bKey}
                                    type="button"
                                    className={`chip ${active ? 'on' : ''}`}
                                    style={{
                                      minHeight: '44px',
                                      fontSize: '12px',
                                      ...(active
                                        ? {
                                            background: bm.color,
                                            borderColor: bm.color,
                                            color: '#fff',
                                          }
                                        : {}),
                                    }}
                                    onClick={() => {
                                      if (!active) void onUpdateItemRule(rule, bKey);
                                    }}
                                  >
                                    {bm.shortLabel}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {productAliases.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <small className="mu" style={{ fontWeight: 700, marginTop: '4px' }}>
                      পণ্যের অ্যালিয়াস ({tb(productAliases.length)}টি)
                    </small>
                    {productAliases.map((al) => {
                      const isEditing = editingAliasId === al.id;
                      return (
                        <div
                          key={al.id}
                          style={{
                            borderTop: '1px solid var(--ln)',
                            paddingTop: '8px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                          }}
                        >
                          <div className="rw" style={{ gap: '8px', alignItems: 'center' }}>
                            <div style={{ flex: 1 }}>
                              <b style={{ fontSize: '14px' }}>“{al.aliasText}”</b>{' '}
                              <span className="mu">→</span>{' '}
                              <span className="bg">{al.productName}</span>
                            </div>
                            {onUpdateProductAlias && prods.length > 0 && (
                              <button
                                type="button"
                                className="chip"
                                style={{ minWidth: '44px', minHeight: '44px', padding: '0 10px' }}
                                aria-label={`এডিট ${al.aliasText}`}
                                onClick={() => {
                                  if (isEditing) {
                                    setEditingAliasId(null);
                                  } else {
                                    setEditingAliasId(al.id);
                                    setAliasEditText(al.aliasText);
                                    setAliasEditPid(al.productId || prods[0]?.id || '');
                                  }
                                }}
                              >
                                ✏️
                              </button>
                            )}
                            {onDeleteProductAlias && (
                              <button
                                type="button"
                                className="x"
                                style={{ minWidth: '44px', minHeight: '44px' }}
                                aria-label={`মুছুন ${al.aliasText}`}
                                onClick={() => void onDeleteProductAlias(al.id)}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                          {isEditing && onUpdateProductAlias && (
                            <div
                              style={{
                                background: '#f8faf8',
                                border: '1px solid var(--ln)',
                                borderRadius: '10px',
                                padding: '8px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '6px',
                              }}
                            >
                              <label style={{ fontSize: '12px' }}>
                                মুখের উচ্চারণ / অ্যালিয়াস
                                <input
                                  value={aliasEditText}
                                  onChange={(e) => setAliasEditText(e.target.value)}
                                />
                              </label>
                              <label style={{ fontSize: '12px' }}>
                                কোন পণ্য?
                                <select
                                  value={aliasEditPid}
                                  onChange={(e) => setAliasEditPid(e.target.value)}
                                >
                                  {prods.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div className="grid">
                                <button
                                  type="button"
                                  className="btn l"
                                  style={{ minHeight: '44px' }}
                                  onClick={() => setEditingAliasId(null)}
                                >
                                  বাতিল
                                </button>
                                <button
                                  type="button"
                                  className="btn"
                                  style={{ minHeight: '44px' }}
                                  onClick={() => {
                                    if (aliasEditPid) {
                                      void onUpdateProductAlias(al, aliasEditPid, aliasEditText);
                                    }
                                    setEditingAliasId(null);
                                  }}
                                >
                                  সেভ
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {onClearAllRulesAndAliases && (
                  <button
                    type="button"
                    className="btn r"
                    data-testid="settings-clear-all-rules"
                    style={{ minHeight: '44px', marginTop: '4px' }}
                    onClick={onClearAllRulesAndAliases}
                  >
                    সব নিয়ম ও অ্যালিয়াস মুছুন
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <form onSubmit={handleProfileSave} className="card">
        <b>প্রোফাইল তথ্য</b>
        <label>
          ব্যবসার নাম
          <VoiceInput voiceLabel="ব্যবসার নাম" value={biz} onValueChange={setBiz} />
        </label>
        <label>
          মালিকের নাম
          <VoiceInput voiceLabel="মালিকের নাম" value={name} onValueChange={setName} />
        </label>
        <label>
          মোবাইল নম্বর
          <VoiceInput
            voiceLabel="মোবাইল নম্বর"
            voiceMode="phone"
            inputMode="numeric"
            value={ph}
            onValueChange={setPh}
          />
        </label>
        <label>
          ইমেইল
          <input value={profile.email} disabled />
        </label>
        {profileErr && (
          <div className="er" role="alert">
            {profileErr}
          </div>
        )}
        <button type="submit" className="btn" disabled={saving}>
          {saving ? 'সেভ হচ্ছে…' : 'সেভ করুন'}
        </button>
      </form>

      {isEmailProvider && (
        <form onSubmit={handlePwSubmit} className="card">
          <b>পাসওয়ার্ড পরিবর্তন</b>
          <label>
            বর্তমান পাসওয়ার্ড
            <VoiceInput
              voiceLabel="বর্তমান পাসওয়ার্ড"
              voiceMode="text"
              type="password"
              value={curPw}
              onValueChange={setCurPw}
              placeholder="বর্তমান পাসওয়ার্ড"
            />
          </label>
          <label>
            নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)
            <VoiceInput
              voiceLabel="নতুন পাসওয়ার্ড"
              voiceMode="text"
              type="password"
              value={newPw}
              onValueChange={setNewPw}
              placeholder="নতুন পাসওয়ার্ড"
            />
          </label>
          {pwErr && (
            <div className="er" role="alert">
              {pwErr}
            </div>
          )}
          <button type="submit" className="btn l" disabled={pwBusy}>
            {pwBusy ? 'পরিবর্তন হচ্ছে…' : 'পাসওয়ার্ড পরিবর্তন করুন'}
          </button>
        </form>
      )}

      <div className="card">
        <b>ডেটা ব্যাকআপ</b>
        <small className="mu">
          পুরনো বা নতুন JSON ব্যাকআপ ফাইল থেকে সব হিসাব ইমপোর্ট বা ডাউনলোড করুন।
        </small>
        <button type="button" className="btn l" onClick={onBackup}>
          ব্যাকআপ ডাউনলোড
        </button>
        <label className="btn l c" style={{ cursor: 'pointer' }}>
          রিস্টোর করুন
          <input
            type="file"
            accept=".json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onRestore(f);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {config.whatsappNumber && (
        <a
          href={`https://wa.me/${config.whatsappNumber.replace(/\D/g, '')}`}
          target="_blank"
          rel="noopener noreferrer"
          className="btn l c"
          style={{ textDecoration: 'none', display: 'block' }}
        >
          সাপোর্টে হোয়াটসঅ্যাপ করুন
        </a>
      )}

      <button
        type="button"
        className="btn l"
        style={{ display: 'flex', gap: '8px', justifyContent: 'center', alignItems: 'center' }}
        onClick={onLogout}
      >
        <Ico name="logout" size={20} /> লগআউট
      </button>

      <button
        type="button"
        className="btn r"
        style={{ display: 'flex', gap: '8px', justifyContent: 'center', alignItems: 'center' }}
        onClick={onWipeData}
      >
        <Ico name="trash" size={20} /> সব ডেটা মুছুন
      </button>

      <button
        type="button"
        className="btn r"
        style={{ display: 'flex', gap: '8px', justifyContent: 'center', alignItems: 'center' }}
        onClick={onDeleteAccount}
      >
        <Ico name="userMinus" size={20} /> একাউন্ট ও সব ডেটা ডিলিট করুন
      </button>

      <p className="mu c" style={{ fontSize: '12px' }}>
        আমার হিসাব · সংস্করণ ২.০
      </p>
    </>
  );
};
