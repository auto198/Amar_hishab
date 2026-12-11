import type { AppData, ExpenseCategory, ReportSelection, Transaction } from '../types';
import {
  computeAccountingPeriodSummary,
  isLegacyPurchaseTx,
  round2,
} from './accounting';
import { leftDebt, money, tb } from './bengali';
import {
  CATEGORY_COLORS,
  EXPENSE_CATEGORIES,
  resolveExpenseCategory,
} from './categories';
import {
  computeReportRange,
  enumerateDates,
  formatBnDateShort,
  getLastMonthBounds,
  getLastWeekBounds,
  getThisMonthBounds,
  getThisWeekBounds,
} from './dates';

export interface CategoryBreakdownItem {
  category: ExpenseCategory;
  amount: number;
  pct: number;
  count: number;
  color: string;
}

export interface CategoryBreakdownResult {
  totalExpense: number;
  shopExpense: number;
  personalExpense: number;
  items: CategoryBreakdownItem[];
}

export interface DailyPoint {
  date: string;
  label: string;
  income: number;
  expense: number;
  profit: number;
}

export interface ComparisonRow {
  metric: 'income' | 'expense' | 'profit' | 'buy';
  label: string;
  current: number;
  previous: number;
  diff: number;
  pctChange: number | null;
  direction: 'up' | 'down' | 'flat';
  isGood: boolean;
  sentence: string;
}

export interface PeriodComparisonBundle {
  weekly: ComparisonRow[];
  monthly: ComparisonRow[];
}

export interface AdvicePayload {
  adviceId: string;
  periodKey: string;
  periodLabel: string;
  income: number;
  productProfit: number;
  otherIncome: number;
  expense: number;
  profit: number;
  prevIncome: number;
  prevExpense: number;
  prevProfit: number;
  categories: Array<{ category: string; amount: number; pct: number }>;
  lowStockProducts: Array<{ name: string; qty: number }>;
  topSoldProducts: Array<{ name: string; soldQty: number; revenue: number; profit: number }>;
  receivableTotal: number;
  payableTotal: number;
}

function asAppData(input: AppData | Transaction[]): AppData {
  if (Array.isArray(input)) {
    return { tx: input, debts: [], prods: [], purchases: [], sales: [] };
  }
  return input;
}

export function filterTransactionsByRange(
  txs: Transaction[],
  fromIso: string,
  toIso: string,
): Transaction[] {
  return txs.filter((x) => x.date >= fromIso && x.date <= toIso);
}

export function computeCategoryBreakdown(
  input: AppData | Transaction[],
  fromIso: string,
  toIso: string,
  options?: { deductPersonalFromProfit?: boolean },
): CategoryBreakdownResult {
  const db = asAppData(input);
  const deductPersonal = options?.deductPersonalFromProfit !== false;
  const summary = computeAccountingPeriodSummary(db, fromIso, toIso, {
    deductPersonalFromProfit: deductPersonal,
  });
  const totals = new Map<ExpenseCategory, { amount: number; count: number }>();

  for (const item of summary.ledgerItems) {
    if (item.kind !== 'expense') continue;
    if (item.personal && !deductPersonal) continue;
    const rawCat = item.cat || resolveExpenseCategory(undefined, item.title);
    const cat = (EXPENSE_CATEGORIES as string[]).includes(rawCat)
      ? (rawCat as ExpenseCategory)
      : 'অন্যান্য';
    const cur = totals.get(cat) || { amount: 0, count: 0 };
    cur.amount = round2(cur.amount + (Number(item.amt) || 0));
    cur.count += 1;
    totals.set(cat, cur);
  }

  const totalExpense = round2(
    Array.from(totals.values()).reduce((a, b) => a + b.amount, 0),
  );
  const items: CategoryBreakdownItem[] = EXPENSE_CATEGORIES.filter((cat) => totals.has(cat))
    .map((cat) => {
      const entry = totals.get(cat)!;
      const pct = totalExpense > 0 ? Math.round((entry.amount / totalExpense) * 1000) / 10 : 0;
      return {
        category: cat,
        amount: entry.amount,
        pct,
        count: entry.count,
        color: CATEGORY_COLORS[cat],
      };
    })
    .sort((a, b) => b.amount - a.amount);

  return {
    totalExpense,
    shopExpense: summary.shopExpense,
    personalExpense: summary.personalExpense,
    items,
  };
}

export function computeDailySeries(
  input: AppData | Transaction[],
  fromIso: string,
  toIso: string,
  options?: { deductPersonalFromProfit?: boolean },
): DailyPoint[] {
  const db = asAppData(input);
  const deductPersonal = options?.deductPersonalFromProfit !== false;
  const days = enumerateDates(fromIso, toIso, 93);
  if (days.length === 0) return [];

  const summary = computeAccountingPeriodSummary(db, fromIso, toIso, {
    deductPersonalFromProfit: deductPersonal,
  });
  const byDay = new Map<string, { income: number; expense: number }>();
  for (const d of days) {
    byDay.set(d, { income: 0, expense: 0 });
  }
  for (const item of summary.ledgerItems) {
    const slot = byDay.get(item.date);
    if (!slot) continue;
    if (item.kind === 'income') {
      slot.income = round2(slot.income + item.amt);
    } else if (!item.personal || deductPersonal) {
      slot.expense = round2(slot.expense + item.amt);
    }
  }

  if (days.length <= 31) {
    return days.map((d) => {
      const s = byDay.get(d)!;
      const dayNum = d.slice(8, 10);
      return {
        date: d,
        label: tb(Number(dayNum)),
        income: s.income,
        expense: s.expense,
        profit: round2(s.income - s.expense),
      };
    });
  }

  const buckets: DailyPoint[] = [];
  for (let i = 0; i < days.length; i += 7) {
    const chunk = days.slice(i, i + 7);
    let inc = 0;
    let exp = 0;
    for (const d of chunk) {
      const s = byDay.get(d)!;
      inc += s.income;
      exp += s.expense;
    }
    buckets.push({
      date: chunk[0],
      label: formatBnDateShort(chunk[0]).split(' ')[0],
      income: round2(inc),
      expense: round2(exp),
      profit: round2(inc - exp),
    });
  }
  return buckets;
}

function summarizePeriodTotals(
  db: AppData,
  fromIso: string,
  toIso: string,
  deductPersonalFromProfit = true,
) {
  const summary = computeAccountingPeriodSummary(db, fromIso, toIso, {
    deductPersonalFromProfit,
  });
  // Also include legacy unmigrated purchase spend in informational 'buy' comparison if present
  const legacyBuy = filterTransactionsByRange(db.tx, fromIso, toIso)
    .filter(isLegacyPurchaseTx)
    .reduce((a, x) => a + (Number(x.amt) || 0), 0);
  return {
    income: summary.totalIncome,
    expense: summary.totalExpense,
    profit: summary.netProfit,
    buy: round2(summary.totalPurchasedAmount + legacyBuy),
  };
}

function buildComparisonRow(params: {
  metric: ComparisonRow['metric'];
  label: string;
  current: number;
  previous: number;
  curPeriodPhrase: string;
  prevPeriodPhrase: string;
}): ComparisonRow {
  const { metric, label, current, previous, curPeriodPhrase, prevPeriodPhrase } = params;
  const diff = round2(current - previous);
  const direction: ComparisonRow['direction'] = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';

  let pctChange: number | null = null;
  if (previous !== 0) {
    pctChange = Math.round((Math.abs(diff) / Math.abs(previous)) * 100);
  }

  const isGood =
    metric === 'expense' || metric === 'buy' ? diff <= 0 : diff >= 0;

  let sentence: string;
  if (previous === 0 && current === 0) {
    sentence = `${curPeriodPhrase} এবং ${prevPeriodPhrase} ${label} শূন্য।`;
  } else if (previous === 0) {
    sentence = `${prevPeriodPhrase} কোনো ${label} ছিল না; ${curPeriodPhrase} ${money(current)}।`;
  } else if (diff === 0) {
    sentence = `${curPeriodPhrase} ${label} ${prevPeriodPhrase}-এর সমান।`;
  } else {
    const cmpWord = diff > 0 ? 'বেশি' : 'কম';
    const pctText = pctChange !== null ? `${tb(pctChange)}%` : money(Math.abs(diff));
    sentence = `${curPeriodPhrase} ${label} ${prevPeriodPhrase}-এর চেয়ে ${pctText} ${cmpWord}।`;
  }

  return {
    metric,
    label,
    current,
    previous,
    diff,
    pctChange,
    direction,
    isGood,
    sentence,
  };
}

export function computeComparisonMetrics(
  input: AppData | Transaction[],
  now: Date = new Date(),
  options?: { deductPersonalFromProfit?: boolean },
): PeriodComparisonBundle {
  const db = asAppData(input);
  const deductPersonal = options?.deductPersonalFromProfit !== false;
  const tw = getThisWeekBounds(now);
  const lw = getLastWeekBounds(now);
  const curW = summarizePeriodTotals(db, tw.from, tw.to, deductPersonal);
  const prevW = summarizePeriodTotals(db, lw.from, lw.to, deductPersonal);

  const tm = getThisMonthBounds(now);
  const lm = getLastMonthBounds(now);
  const curM = summarizePeriodTotals(db, tm.from, tm.to, deductPersonal);
  const prevM = summarizePeriodTotals(db, lm.from, lm.to, deductPersonal);

  const weekly: ComparisonRow[] = [
    buildComparisonRow({
      metric: 'income',
      label: 'আয়',
      current: curW.income,
      previous: prevW.income,
      curPeriodPhrase: 'এই সপ্তাহে',
      prevPeriodPhrase: 'গত সপ্তাহের',
    }),
    buildComparisonRow({
      metric: 'expense',
      label: 'খরচ',
      current: curW.expense,
      previous: prevW.expense,
      curPeriodPhrase: 'এই সপ্তাহে',
      prevPeriodPhrase: 'গত সপ্তাহের',
    }),
    buildComparisonRow({
      metric: 'profit',
      label: 'নিট লাভ',
      current: curW.profit,
      previous: prevW.profit,
      curPeriodPhrase: 'এই সপ্তাহে',
      prevPeriodPhrase: 'গত সপ্তাহের',
    }),
    buildComparisonRow({
      metric: 'buy',
      label: 'পণ্য কেনা',
      current: curW.buy,
      previous: prevW.buy,
      curPeriodPhrase: 'এই সপ্তাহে',
      prevPeriodPhrase: 'গত সপ্তাহের',
    }),
  ];

  const monthly: ComparisonRow[] = [
    buildComparisonRow({
      metric: 'income',
      label: 'আয়',
      current: curM.income,
      previous: prevM.income,
      curPeriodPhrase: 'এই মাসে',
      prevPeriodPhrase: 'গত মাসের',
    }),
    buildComparisonRow({
      metric: 'expense',
      label: 'খরচ',
      current: curM.expense,
      previous: prevM.expense,
      curPeriodPhrase: 'এই মাসে',
      prevPeriodPhrase: 'গত মাসের',
    }),
    buildComparisonRow({
      metric: 'profit',
      label: 'নিট লাভ',
      current: curM.profit,
      previous: prevM.profit,
      curPeriodPhrase: 'এই মাসে',
      prevPeriodPhrase: 'গত মাসের',
    }),
    buildComparisonRow({
      metric: 'buy',
      label: 'পণ্য কেনা',
      current: curM.buy,
      previous: prevM.buy,
      curPeriodPhrase: 'এই মাসে',
      prevPeriodPhrase: 'গত মাসের',
    }),
  ];

  return { weekly, monthly };
}

export function generateLocalInsights(
  db: AppData,
  selection: ReportSelection,
  now: Date = new Date(),
  options?: { deductPersonalFromProfit?: boolean },
): string[] {
  const deductPersonal = options?.deductPersonalFromProfit !== false;
  const computed = computeReportRange(selection, now);
  const summary = computeAccountingPeriodSummary(db, computed.from, computed.to, {
    deductPersonalFromProfit: deductPersonal,
  });
  const insights: string[] = [];

  if (summary.ledgerItems.length === 0 && summary.totalSalesAmount === 0) {
    insights.push(`${computed.label} সময়ে কোনো হিসাব নেই — আয়, বিক্রি বা খরচ যোগ করলে বিশ্লেষণ দেখা যাবে।`);
  } else {
    const curCats = computeCategoryBreakdown(db, computed.from, computed.to, {
      deductPersonalFromProfit: deductPersonal,
    });
    if (computed.prevRange && curCats.items.length > 0) {
      const prevCats = computeCategoryBreakdown(
        db,
        computed.prevRange.from,
        computed.prevRange.to,
        { deductPersonalFromProfit: deductPersonal },
      );
      const prevMap = new Map(prevCats.items.map((c) => [c.category, c.amount]));
      let topJumpCat = curCats.items[0];
      let topJumpDiff = -Infinity;
      for (const item of curCats.items) {
        const diff = item.amount - (prevMap.get(item.category) || 0);
        if (diff > topJumpDiff) {
          topJumpDiff = diff;
          topJumpCat = item;
        }
      }
      const prevAmt = prevMap.get(topJumpCat.category) || 0;
      if (topJumpDiff > 0 && prevAmt > 0) {
        const pct = Math.round((topJumpDiff / prevAmt) * 100);
        insights.push(
          `${topJumpCat.category} খাতে খরচ ${computed.prevRange.label}-এর চেয়ে ${tb(pct)}% বেড়েছে (${money(topJumpCat.amount)})।`,
        );
      } else {
        insights.push(
          `সবচেয়ে বেশি খরচ হয়েছে ${curCats.items[0].category} খাতে — ${money(curCats.items[0].amount)} (${tb(curCats.items[0].pct)}%)।`,
        );
      }
    } else if (curCats.items.length > 0) {
      insights.push(
        `সবচেয়ে বেশি খরচ হয়েছে ${curCats.items[0].category} খাতে — ${money(curCats.items[0].amount)}।`,
      );
    }

    const dayProfit = new Map<string, { income: number; expense: number; profit: number }>();
    for (const item of summary.ledgerItems) {
      const slot = dayProfit.get(item.date) || { income: 0, expense: 0, profit: 0 };
      if (item.kind === 'income') slot.income += item.amt;
      else slot.expense += item.amt;
      slot.profit = slot.income - slot.expense;
      dayProfit.set(item.date, slot);
    }
    const entries = Array.from(dayProfit.entries());
    if (entries.length >= 2) {
      entries.sort((a, b) => b[1].profit - a[1].profit);
      const best = entries[0];
      insights.push(
        `সবচেয়ে বেশি লাভের দিন ছিল ${formatBnDateShort(best[0])} (${money(best[1].profit)})।`,
      );
    }

    if (summary.mostProfitableProduct) {
      const mp = summary.mostProfitableProduct;
      insights.push(
        `সবচেয়ে লাভজনক পণ্য: ${mp.productName} (বিক্রি ${tb(mp.soldQty)} পিস, লাভ ${money(mp.recognisedProfit)})।`,
      );
    }
  }

  const lowStock = (db.prods || []).filter((p) => p.qty <= (p.lowStockThreshold ?? 2));
  if (lowStock.length > 0) {
    const names = lowStock
      .slice(0, 3)
      .map((p) => `${p.name} (${tb(p.qty)} পিস)`)
      .join(', ');
    insights.push(`কম স্টক সতর্কতা: ${names}।`);
  }

  if (insights.length < 4) {
    const recv = leftDebt(db.debts, 'receive');
    if (recv > 0) {
      insights.push(`বাকি পাওনা আদায় বাকি আছে মোট ${money(recv)}।`);
    }
  }

  return insights.slice(0, 4);
}

export function buildAdvicePayload(
  db: AppData,
  selection: ReportSelection,
  now: Date = new Date(),
  options?: { deductPersonalFromProfit?: boolean },
): AdvicePayload {
  const deductPersonal = options?.deductPersonalFromProfit !== false;
  const computed = computeReportRange(selection, now);
  const curSummary = computeAccountingPeriodSummary(db, computed.from, computed.to, {
    deductPersonalFromProfit: deductPersonal,
  });
  const prevSummary = computed.prevRange
    ? computeAccountingPeriodSummary(db, computed.prevRange.from, computed.prevRange.to, {
        deductPersonalFromProfit: deductPersonal,
      })
    : null;
  const breakdown = computeCategoryBreakdown(db, computed.from, computed.to, {
    deductPersonalFromProfit: deductPersonal,
  });

  const periodKey = `${computed.rangeKey}_${computed.from}_${computed.to}_v2`;
  const adviceId = periodKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);

  return {
    adviceId,
    periodKey,
    periodLabel: computed.label,
    income: curSummary.totalIncome,
    productProfit: curSummary.productProfitRecognised,
    otherIncome: curSummary.otherIncome,
    expense: curSummary.totalExpense,
    profit: curSummary.netProfit,
    prevIncome: prevSummary?.totalIncome || 0,
    prevExpense: prevSummary?.totalExpense || 0,
    prevProfit: prevSummary?.netProfit || 0,
    categories: breakdown.items.map((c) => ({
      category: c.category,
      amount: c.amount,
      pct: c.pct,
    })),
    lowStockProducts: (db.prods || [])
      .filter((p) => p.qty <= (p.lowStockThreshold ?? 3))
      .slice(0, 6)
      .map((p) => ({ name: p.name.slice(0, 40), qty: p.qty })),
    topSoldProducts: curSummary.productMetrics
      .slice()
      .sort((a, b) => b.recognisedProfit - a.recognisedProfit || b.salesAmount - a.salesAmount)
      .slice(0, 5)
      .map((p) => ({
        name: p.productName.slice(0, 40),
        soldQty: p.soldQty,
        revenue: p.salesAmount,
        profit: p.recognisedProfit,
      })),
    receivableTotal: leftDebt(db.debts, 'receive'),
    payableTotal: leftDebt(db.debts, 'pay'),
  };
}
