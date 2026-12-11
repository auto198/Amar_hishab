import type {
  AppData,
  Debt,
  DebtKind,
  DebtPayment,
  DebtType,
  Product,
  ProductPeriodKey,
  Purchase,
  Sale,
  SaleCollection,
  Transaction,
} from '../types';
import { addDaysIso, toIsoDate } from './dates';
import { money, tb } from './bengali';
import { resolveExpenseCategory } from './categories';

export const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

export const clamp = (val: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, val));

export const DEBT_TYPE_LABELS: Record<DebtType, string> = {
  sale_receivable: 'পাওনা-বিক্রি',
  service_receivable: 'পাওনা-সার্ভিস',
  loan_given: 'ধার দিয়েছি',
  purchase_payable: 'দেনা-ক্রয়',
  expense_payable: 'দেনা-খরচ',
  loan_taken: 'ধার নিয়েছি',
};

export const RECEIVE_DEBT_TYPES: DebtType[] = [
  'sale_receivable',
  'service_receivable',
  'loan_given',
];

export const PAY_DEBT_TYPES: DebtType[] = [
  'purchase_payable',
  'expense_payable',
  'loan_taken',
];

export function getDebtKindForType(debtType: DebtType): DebtKind {
  return RECEIVE_DEBT_TYPES.includes(debtType) ? 'receive' : 'pay';
}

export function getEffectiveDebtType(debt: Pick<Debt, 'kind' | 'debtType'>): DebtType {
  if (debt.debtType) return debt.debtType;
  // Safe default: legacy untyped debts behave as loans so past income never changes silently
  return debt.kind === 'pay' ? 'loan_taken' : 'loan_given';
}

export function isBusinessDebtType(t: DebtType): boolean {
  return t === 'sale_receivable' || t === 'service_receivable' || t === 'purchase_payable' || t === 'expense_payable';
}

export function isLoanDebtType(t: DebtType): boolean {
  return t === 'loan_given' || t === 'loan_taken';
}

export function computePurchaseCosts(params: {
  qty: number;
  unitCost?: number;
  totalCost?: number;
  isPerUnit: boolean;
}): { unitCost: number; totalCost: number } {
  const qty = Math.max(0, Number(params.qty) || 0);
  if (params.isPerUnit) {
    const unitCost = round2(Math.max(0, Number(params.unitCost) || 0));
    const totalCost = round2(unitCost * qty);
    return { unitCost, totalCost };
  }
  const totalCost = round2(Math.max(0, Number(params.totalCost) || 0));
  const unitCost = qty > 0 ? round2(totalCost / qty) : 0;
  return { unitCost, totalCost };
}

export function computeWeightedAverageCost(params: {
  currentQty: number;
  currentCost: number;
  currentCostUnknown?: boolean;
  addedQty: number;
  addedUnitCost: number;
}): { nextQty: number; nextCost: number; costUnknown: boolean } {
  const addedQty = Math.max(0, Number(params.addedQty) || 0);
  const addedUnitCost = Math.max(0, Number(params.addedUnitCost) || 0);
  const q0 = Math.max(0, Number(params.currentQty) || 0);
  const c0 = Math.max(0, Number(params.currentCost) || 0);

  if (addedQty <= 0) {
    return {
      nextQty: q0,
      nextCost: c0,
      costUnknown: Boolean(params.currentCostUnknown),
    };
  }

  const nextQty = round2(q0 + addedQty);
  const hasKnownBaseCost = q0 > 0 && !params.currentCostUnknown && c0 > 0;
  const nextCost = hasKnownBaseCost
    ? round2((q0 * c0 + addedQty * addedUnitCost) / nextQty)
    : round2(addedUnitCost);

  return {
    nextQty,
    nextCost,
    costUnknown: false,
  };
}

export function recomputeWeightedCostFromHistory(
  remainingPurchases: Purchase[],
  fallbackCost: number,
  fallbackUnknown: boolean,
): { cost: number; costUnknown: boolean } {
  if (remainingPurchases.length === 0) {
    return {
      cost: fallbackUnknown ? 0 : round2(Math.max(0, fallbackCost)),
      costUnknown: fallbackUnknown,
    };
  }
  const ordered = remainingPurchases.slice().sort((a, b) => a.date.localeCompare(b.date));
  let totalQ = 0;
  let totalV = 0;
  for (const p of ordered) {
    if (p.qty > 0) {
      totalQ += p.qty;
      totalV += p.qty * p.unitCost;
    }
  }
  if (totalQ <= 0) {
    return { cost: 0, costUnknown: fallbackUnknown };
  }
  return {
    cost: round2(totalV / totalQ),
    costUnknown: false,
  };
}

export function computeSaleCogsSnapshot(
  product: Pick<Product, 'cost' | 'costUnknown'>,
  qty: number,
): { cogsPerUnit: number | null; totalCogs: number | null; costUnknown: boolean } {
  const q = Math.max(0, Number(qty) || 0);
  const isUnknown = Boolean(product.costUnknown) || !(Number(product.cost) > 0);
  if (isUnknown) {
    return {
      cogsPerUnit: null,
      totalCogs: null,
      costUnknown: true,
    };
  }
  const cogsPerUnit = round2(product.cost);
  return {
    cogsPerUnit,
    totalCogs: round2(cogsPerUnit * q),
    costUnknown: false,
  };
}

export interface SaleRecognitionEvent {
  date: string;
  amountCollected: number;
  profitRecognised: number;
  source: 'cash_sale' | 'credit_initial' | 'collection';
}

export function computeSaleRecognitionEvents(sale: Sale): SaleRecognitionEvent[] {
  const total = Math.max(0, Number(sale.total) || 0);
  const paidNow = clamp(Number(sale.paidNow) || 0, 0, total);
  const sortedCollections = (sale.collections || [])
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  const rawEvents: Array<{ date: string; amount: number; source: SaleRecognitionEvent['source'] }> = [];
  const isFullCashAtSale = paidNow >= total && sortedCollections.length === 0;

  rawEvents.push({
    date: sale.date,
    amount: paidNow,
    source: isFullCashAtSale ? 'cash_sale' : 'credit_initial',
  });

  for (const c of sortedCollections) {
    const a = Math.max(0, Number(c.a) || 0);
    if (a > 0) {
      rawEvents.push({
        date: c.date,
        amount: a,
        source: 'collection',
      });
    }
  }

  if (sale.costUnknown || sale.totalCogs === null || sale.totalCogs === undefined) {
    return rawEvents.map((ev) => ({
      date: ev.date,
      amountCollected: ev.amount,
      profitRecognised: 0,
      source: ev.source,
    }));
  }

  const totalCogs = Math.max(0, Number(sale.totalCogs) || 0);
  const saleProfit = round2(total - totalCogs);
  let cumCollected = 0;
  let prevRecognised = 0;

  return rawEvents.map((ev, idx) => {
    cumCollected = round2(cumCollected + ev.amount);
    let nextRecognised: number;
    if (saleProfit >= 0) {
      // Cost-first recovery: recover COGS before recognising profit
      nextRecognised = round2(clamp(cumCollected - totalCogs, 0, saleProfit));
    } else {
      // Below-cost (loss) sale: recognise loss pro-rata with collections
      if (total <= 0) {
        nextRecognised = idx === 0 ? saleProfit : prevRecognised;
      } else {
        const ratio = clamp(cumCollected / total, 0, 1);
        nextRecognised = round2(saleProfit * ratio);
      }
    }
    const delta = round2(nextRecognised - prevRecognised);
    prevRecognised = nextRecognised;
    return {
      date: ev.date,
      amountCollected: ev.amount,
      profitRecognised: delta,
      source: ev.source,
    };
  });
}

export interface SaleProfitSummary {
  totalCollected: number;
  remainingDue: number;
  status: 'collected' | 'partial' | 'credit';
  statusLabel: 'আদায় হয়েছে' | 'আংশিক' | 'বাকি';
  totalExpectedProfit: number | null;
  recognisedProfitTotal: number;
  unrecognisedProfit: number;
}

export function computeSaleProfitSummary(sale: Sale): SaleProfitSummary {
  const events = computeSaleRecognitionEvents(sale);
  const totalCollected = round2(
    clamp(
      events.reduce((sum, ev) => sum + ev.amountCollected, 0),
      0,
      Math.max(0, sale.total),
    ),
  );
  const remainingDue = round2(Math.max(0, sale.total - totalCollected));
  const status: SaleProfitSummary['status'] =
    remainingDue <= 0 ? 'collected' : totalCollected > 0 ? 'partial' : 'credit';
  const statusLabel: SaleProfitSummary['statusLabel'] =
    status === 'collected' ? 'আদায় হয়েছে' : status === 'partial' ? 'আংশিক' : 'বাকি';

  const recognisedProfitTotal = round2(
    events.reduce((sum, ev) => sum + ev.profitRecognised, 0),
  );
  const totalExpectedProfit =
    sale.costUnknown || sale.totalCogs === null || sale.totalCogs === undefined
      ? null
      : round2(sale.total - sale.totalCogs);
  const unrecognisedProfit =
    totalExpectedProfit === null
      ? 0
      : round2(
          totalExpectedProfit >= 0
            ? Math.max(0, totalExpectedProfit - recognisedProfitTotal)
            : Math.min(0, totalExpectedProfit - recognisedProfitTotal),
        );

  return {
    totalCollected,
    remainingDue,
    status,
    statusLabel,
    totalExpectedProfit,
    recognisedProfitTotal,
    unrecognisedProfit,
  };
}

export interface AccountingLedgerItem {
  id: string;
  date: string;
  kind: 'income' | 'expense';
  subKind:
    | 'product_cash_profit'
    | 'product_collection_profit'
    | 'other_manual_income'
    | 'service_collection_income'
    | 'manual_expense'
    | 'expense_payable_paid';
  amt: number;
  title: string;
  info?: string;
  cat?: string;
  personal?: boolean;
  editableTx?: Transaction;
  saleId?: string;
  debtId?: string;
}

export interface ProductBreakdownMetric {
  productId: string;
  productName: string;
  soldQty: number;
  salesAmount: number;
  cogsAmount: number;
  recognisedProfit: number;
  hasUnknownCost: boolean;
}

export interface AccountingPeriodSummary {
  fromIso: string;
  toIso: string;
  // Income breakdown
  productProfitRecognised: number;
  cashSaleProductProfit: number;
  creditCollectionProductProfit: number;
  otherIncome: number;
  manualOtherIncome: number;
  serviceCollectionIncome: number;
  totalIncome: number;
  // Expense breakdown (purchases excluded!)
  manualExpense: number;
  shopExpense: number;
  personalExpense: number;
  personalExpenseDeducted: boolean;
  expensePayablePaid: number;
  totalExpense: number;
  // Bottom line
  netProfit: number;
  // Products metrics in range
  totalPurchasedAmount: number;
  totalPurchasedQty: number;
  totalSalesAmount: number;
  totalSalesCogs: number;
  unrecognisedProfitTotal: number;
  outstandingProductReceivables: number;
  stockValue: number;
  unknownCostProductCount: number;
  unknownCostSaleCount: number;
  productMetrics: ProductBreakdownMetric[];
  bestSellingProduct: ProductBreakdownMetric | null;
  mostProfitableProduct: ProductBreakdownMetric | null;
  ledgerItems: AccountingLedgerItem[];
}

export function isLegacyPurchaseTx(tx: Transaction): boolean {
  return tx.type === 'expense' && (tx.k === 'buy' || tx.cat === 'পণ্য কেনা');
}

export function computeAccountingPeriodSummary(
  db: AppData,
  fromIso: string,
  toIso: string,
  options?: { deductPersonalFromProfit?: boolean },
): AccountingPeriodSummary {
  const deductPersonalFromProfit = options?.deductPersonalFromProfit !== false;
  let cashSaleProductProfit = 0;
  let creditCollectionProductProfit = 0;
  let manualOtherIncome = 0;
  let serviceCollectionIncome = 0;
  let shopManualExpense = 0;
  let personalExpense = 0;
  let expensePayablePaid = 0;

  let totalPurchasedAmount = 0;
  let totalPurchasedQty = 0;
  let totalSalesAmount = 0;
  let totalSalesCogs = 0;
  let unknownCostSaleCount = 0;

  const prodMetricMap = new Map<string, ProductBreakdownMetric>();
  const ensureProdMetric = (productId: string, productName: string): ProductBreakdownMetric => {
    const existing = prodMetricMap.get(productId);
    if (existing) return existing;
    const item: ProductBreakdownMetric = {
      productId,
      productName,
      soldQty: 0,
      salesAmount: 0,
      cogsAmount: 0,
      recognisedProfit: 0,
      hasUnknownCost: false,
    };
    prodMetricMap.set(productId, item);
    return item;
  };

  const ledgerItems: AccountingLedgerItem[] = [];
  const inPeriod = (date: string) => date >= fromIso && date <= toIso;

  // 1. Purchases (info only, NEVER expenses)
  for (const p of db.purchases || []) {
    if (inPeriod(p.date)) {
      totalPurchasedAmount += Number(p.totalCost) || 0;
      totalPurchasedQty += Number(p.qty) || 0;
    }
  }

  // 2. Sales & cash-basis profit recognition
  let unrecognisedProfitTotal = 0;
  let outstandingProductReceivables = 0;
  const migratedSaleTxIds = new Set<string>();

  for (const s of db.sales || []) {
    if (s.migratedFromTxId) migratedSaleTxIds.add(s.migratedFromTxId);

    const summary = computeSaleProfitSummary(s);
    outstandingProductReceivables += summary.remainingDue;
    unrecognisedProfitTotal += summary.unrecognisedProfit;

    const pm = ensureProdMetric(s.productId, s.productName);
    if (s.costUnknown) {
      pm.hasUnknownCost = true;
    }

    if (inPeriod(s.date)) {
      totalSalesAmount += Number(s.total) || 0;
      if (s.costUnknown) {
        unknownCostSaleCount += 1;
      } else if (typeof s.totalCogs === 'number') {
        totalSalesCogs += s.totalCogs;
      }
      pm.soldQty += s.qty;
      pm.salesAmount += s.total;
      if (typeof s.totalCogs === 'number') pm.cogsAmount += s.totalCogs;
    }

    const events = computeSaleRecognitionEvents(s);
    for (let idx = 0; idx < events.length; idx++) {
      const ev = events[idx];
      if (!inPeriod(ev.date)) continue;

      if (ev.source === 'cash_sale' || ev.source === 'credit_initial') {
        cashSaleProductProfit += ev.profitRecognised;
      } else {
        creditCollectionProductProfit += ev.profitRecognised;
      }
      pm.recognisedProfit += ev.profitRecognised;

      if (ev.profitRecognised !== 0) {
        ledgerItems.push({
          id: `sale_${s.id}_${idx}`,
          date: ev.date,
          kind: 'income',
          subKind:
            ev.source === 'collection' ? 'product_collection_profit' : 'product_cash_profit',
          amt: ev.profitRecognised,
          title:
            ev.source === 'collection'
              ? `বিক্রি আদায় ${ev.profitRecognised >= 0 ? 'লাভ' : 'ক্ষতি'}: ${s.productName}${s.customer ? ` (${s.customer})` : ''}`
              : `পণ্য বিক্রির ${ev.profitRecognised >= 0 ? 'আয়' : 'ক্ষতি'}: ${s.productName} × ${tb(s.qty)}`,
          info: `বিক্রি ${money(s.total)} · খরচ(COGS) ${
            s.costUnknown || s.totalCogs === null ? '⚠ অজানা' : money(s.totalCogs)
          }`,
          saleId: s.id,
        });
      }
    }
  }

  // 3. Manual Transactions (income = অন্যান্য আয়; expenses exclude product purchases!)
  for (const x of db.tx || []) {
    if (!inPeriod(x.date)) continue;
    if (isLegacyPurchaseTx(x)) {
      // Purchases NEVER appear in expenses
      continue;
    }
    if (x.type === 'income') {
      if (x.pid && migratedSaleTxIds.has(x.id)) {
        // Already converted to a Sale doc
        continue;
      }
      manualOtherIncome += Number(x.amt) || 0;
      ledgerItems.push({
        id: `tx_${x.id}`,
        date: x.date,
        kind: 'income',
        subKind: 'other_manual_income',
        amt: Number(x.amt) || 0,
        title: x.note || 'অন্যান্য আয়',
        info: x.info,
        editableTx: x,
      });
    } else {
      const expAmt = Number(x.amt) || 0;
      const isPersonal = Boolean(x.personal);
      if (isPersonal) {
        personalExpense += expAmt;
      } else {
        shopManualExpense += expAmt;
      }
      ledgerItems.push({
        id: `tx_${x.id}`,
        date: x.date,
        kind: 'expense',
        subKind: 'manual_expense',
        amt: expAmt,
        title: x.note || (isPersonal ? 'ব্যক্তিগত খরচ' : 'খরচ'),
        info: x.info,
        cat: resolveExpenseCategory(x.cat, x.note, x.k),
        personal: isPersonal,
        editableTx: x,
      });
    }
  }

  // 4. Typed Debt Payments (cash-basis: service_receivable -> income, expense_payable -> expense)
  for (const d of db.debts || []) {
    const dt = getEffectiveDebtType(d);
    if (dt === 'service_receivable') {
      for (let i = 0; i < (d.pays || []).length; i++) {
        const pay = d.pays[i];
        if (!inPeriod(pay.date) || !(pay.a > 0)) continue;
        serviceCollectionIncome += pay.a;
        ledgerItems.push({
          id: `debt_${d.id}_${pay.id || i}`,
          date: pay.date,
          kind: 'income',
          subKind: 'service_collection_income',
          amt: pay.a,
          title: `সার্ভিস পাওনা আদায়: ${d.person}`,
          info: d.note || 'পাওনা-সার্ভিস',
          debtId: d.id,
        });
      }
    } else if (dt === 'expense_payable') {
      for (let i = 0; i < (d.pays || []).length; i++) {
        const pay = d.pays[i];
        if (!inPeriod(pay.date) || !(pay.a > 0)) continue;
        expensePayablePaid += pay.a;
        ledgerItems.push({
          id: `debt_${d.id}_${pay.id || i}`,
          date: pay.date,
          kind: 'expense',
          subKind: 'expense_payable_paid',
          amt: pay.a,
          title: `বাকি খরচ পরিশোধ: ${d.person}`,
          info: d.note || 'দেনা-খরচ',
          cat: resolveExpenseCategory(d.cat, d.note),
          debtId: d.id,
        });
      }
    }
    // loan_given, loan_taken, purchase_payable NEVER touch income or expense!
    // sale_receivable profit is already tracked cleanly via Sale recognition events.
  }

  const productProfitRecognised = round2(cashSaleProductProfit + creditCollectionProductProfit);
  const otherIncome = round2(manualOtherIncome + serviceCollectionIncome);
  const totalIncome = round2(productProfitRecognised + otherIncome);
  const manualExpense = round2(shopManualExpense + personalExpense);
  const shopExpense = round2(shopManualExpense + expensePayablePaid);
  const personalExpenseRounded = round2(personalExpense);
  const totalExpense = round2(
    deductPersonalFromProfit ? shopExpense + personalExpenseRounded : shopExpense,
  );
  const netProfit = round2(totalIncome - totalExpense);

  const stockValue = round2(
    (db.prods || []).reduce((sum, p) => {
      if (p.costUnknown || !(p.cost > 0)) return sum;
      return sum + p.qty * p.cost;
    }, 0),
  );
  const unknownCostProductCount = (db.prods || []).filter(
    (p) => p.qty > 0 && (p.costUnknown || !(p.cost > 0)),
  ).length;

  const productMetrics = Array.from(prodMetricMap.values()).map((m) => ({
    ...m,
    salesAmount: round2(m.salesAmount),
    cogsAmount: round2(m.cogsAmount),
    recognisedProfit: round2(m.recognisedProfit),
  }));

  const bestSellingProduct =
    productMetrics.slice().sort((a, b) => b.soldQty - a.soldQty || b.salesAmount - a.salesAmount)[0] ||
    null;
  const mostProfitableProduct =
    productMetrics
      .filter((m) => !m.hasUnknownCost || m.recognisedProfit !== 0)
      .slice()
      .sort((a, b) => b.recognisedProfit - a.recognisedProfit)[0] || null;

  ledgerItems.sort((a, b) => a.date.localeCompare(b.date));

  return {
    fromIso,
    toIso,
    productProfitRecognised,
    cashSaleProductProfit: round2(cashSaleProductProfit),
    creditCollectionProductProfit: round2(creditCollectionProductProfit),
    otherIncome,
    manualOtherIncome: round2(manualOtherIncome),
    serviceCollectionIncome: round2(serviceCollectionIncome),
    totalIncome,
    manualExpense,
    shopExpense,
    personalExpense: personalExpenseRounded,
    personalExpenseDeducted: deductPersonalFromProfit,
    expensePayablePaid: round2(expensePayablePaid),
    totalExpense,
    netProfit,
    totalPurchasedAmount: round2(totalPurchasedAmount),
    totalPurchasedQty: round2(totalPurchasedQty),
    totalSalesAmount: round2(totalSalesAmount),
    totalSalesCogs: round2(totalSalesCogs),
    unrecognisedProfitTotal: round2(unrecognisedProfitTotal),
    outstandingProductReceivables: round2(outstandingProductReceivables),
    stockValue,
    unknownCostProductCount,
    unknownCostSaleCount,
    productMetrics,
    bestSellingProduct,
    mostProfitableProduct,
    ledgerItems,
  };
}

export function getProductPeriodBounds(
  period: ProductPeriodKey,
  now: Date = new Date(),
): { from: string; to: string; label: string } {
  const todayIso = toIsoDate(now);
  if (period === 'today') return { from: todayIso, to: todayIso, label: 'আজ' };
  if (period === 'week') {
    const dayOfWeek = now.getDay(); // 0 Sun..6 Sat; week starts Sat in BD (or 6 days back)
    const diffFromSat = (dayOfWeek + 1) % 7;
    return {
      from: addDaysIso(todayIso, -diffFromSat),
      to: todayIso,
      label: 'এই সপ্তাহ',
    };
  }
  if (period === 'month') {
    return {
      from: todayIso.slice(0, 8) + '01',
      to: todayIso,
      label: 'এই মাস',
    };
  }
  return { from: '0000-01-01', to: '9999-12-31', label: 'সব সময়' };
}

export interface DebtPaymentAllocation {
  debt: Debt;
  debtType: DebtType;
  applied: number;
  incomeDelta: number;
  expenseDelta: number;
  nextDebt: Debt;
  nextSale?: Sale;
}

export interface DebtPaymentPlanResult {
  needsClarification?: {
    question: string;
    options: Array<{ label: string; filter: 'business' | 'loan' }>;
  };
  allocations: DebtPaymentAllocation[];
  totalApplied: number;
  excessAmount: number;
  incomeDeltaTotal: number;
  expenseDeltaTotal: number;
  previewText: string;
}

export function computeSingleDebtPaymentEffect(params: {
  debt: Debt;
  amount: number;
  date: string;
  paymentId: string;
  sales: Sale[];
}): DebtPaymentAllocation | null {
  const { debt, amount, date, paymentId, sales } = params;
  const remaining = round2(Math.max(0, debt.amt - debt.paid));
  const applied = round2(Math.min(Math.max(0, amount), remaining));
  if (applied <= 0) return null;

  const debtType = getEffectiveDebtType(debt);
  const nextPay: DebtPayment = { id: paymentId, a: applied, date };
  const nextDebt: Debt = {
    ...debt,
    paid: round2(debt.paid + applied),
    pays: [...(debt.pays || []), nextPay],
  };

  let incomeDelta = 0;
  let expenseDelta = 0;
  let nextSale: Sale | undefined;

  if (debtType === 'sale_receivable') {
    const linkedSale = sales.find(
      (s) => s.id === debt.saleId || s.debtId === debt.id,
    );
    if (linkedSale) {
      const prevRec = computeSaleProfitSummary(linkedSale).recognisedProfitTotal;
      const newCollection: SaleCollection = { id: paymentId, a: applied, date };
      const updatedSale: Sale = {
        ...linkedSale,
        collections: [...(linkedSale.collections || []), newCollection],
      };
      const nextRec = computeSaleProfitSummary(updatedSale).recognisedProfitTotal;
      incomeDelta = round2(nextRec - prevRec);
      nextSale = updatedSale;
    }
  } else if (debtType === 'service_receivable') {
    incomeDelta = applied;
  } else if (debtType === 'expense_payable') {
    expenseDelta = applied;
  }

  return {
    debt,
    debtType,
    applied,
    incomeDelta,
    expenseDelta,
    nextDebt,
    nextSale,
  };
}

export function normalizePersonKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function planDebtPayment(params: {
  debts: Debt[];
  sales: Sale[];
  direction: DebtKind;
  amount: number;
  date: string;
  paymentIdPrefix: string;
  targetDebtId?: string;
  personName?: string;
  typeFilter?: 'business' | 'loan' | DebtType;
}): DebtPaymentPlanResult {
  const {
    debts,
    sales,
    direction,
    amount,
    date,
    paymentIdPrefix,
    targetDebtId,
    personName,
    typeFilter,
  } = params;

  const buildPreviewText = (inc: number, exp: number): string => {
    if (inc > 0 && exp === 0) return `আজকের আয়ে যোগ হবে ${money(inc)}`;
    if (inc < 0) return `ক্ষতি সমন্বয় হবে ${money(Math.abs(inc))}`;
    if (exp > 0 && inc === 0) return `আজকের খরচে যোগ হবে ${money(exp)}`;
    return 'আয় বা খরচে কোনো পরিবর্তন হবে না (ধার / পণ্য ক্রয় বাকি)';
  };

  if (targetDebtId) {
    const target = debts.find((d) => d.id === targetDebtId);
    if (!target) {
      return {
        allocations: [],
        totalApplied: 0,
        excessAmount: amount,
        incomeDeltaTotal: 0,
        expenseDeltaTotal: 0,
        previewText: buildPreviewText(0, 0),
      };
    }
    const eff = computeSingleDebtPaymentEffect({
      debt: target,
      amount,
      date,
      paymentId: `${paymentIdPrefix}_0`,
      sales,
    });
    if (!eff) {
      return {
        allocations: [],
        totalApplied: 0,
        excessAmount: amount,
        incomeDeltaTotal: 0,
        expenseDeltaTotal: 0,
        previewText: buildPreviewText(0, 0),
      };
    }
    return {
      allocations: [eff],
      totalApplied: eff.applied,
      excessAmount: round2(Math.max(0, amount - eff.applied)),
      incomeDeltaTotal: eff.incomeDelta,
      expenseDeltaTotal: eff.expenseDelta,
      previewText: buildPreviewText(eff.incomeDelta, eff.expenseDelta),
    };
  }

  const pKey = normalizePersonKey(personName || '');
  let candidates = debts.filter(
    (d) => d.kind === direction && d.amt > d.paid && (!pKey || normalizePersonKey(d.person) === pKey),
  );

  if (!typeFilter && candidates.length > 1) {
    const hasLoan = candidates.some((d) => isLoanDebtType(getEffectiveDebtType(d)));
    const hasBusiness = candidates.some((d) => isBusinessDebtType(getEffectiveDebtType(d)));
    if (hasLoan && hasBusiness) {
      const displayPerson = candidates[0].person;
      return {
        needsClarification: {
          question:
            direction === 'receive'
              ? `${displayPerson}-এর কোন পাওনাটা দিচ্ছেন?`
              : `${displayPerson}-এর কোন দেনাটা দিচ্ছেন?`,
          options:
            direction === 'receive'
              ? [
                  { label: 'বাকি বিক্রি / সার্ভিস', filter: 'business' },
                  { label: 'ধার ফেরত', filter: 'loan' },
                ]
              : [
                  { label: 'বাকি ক্রয় / খরচ', filter: 'business' },
                  { label: 'ধার পরিশোধ', filter: 'loan' },
                ],
        },
        allocations: [],
        totalApplied: 0,
        excessAmount: amount,
        incomeDeltaTotal: 0,
        expenseDeltaTotal: 0,
        previewText: '',
      };
    }
  }

  if (typeFilter === 'business') {
    candidates = candidates.filter((d) => isBusinessDebtType(getEffectiveDebtType(d)));
  } else if (typeFilter === 'loan') {
    candidates = candidates.filter((d) => isLoanDebtType(getEffectiveDebtType(d)));
  } else if (typeFilter) {
    candidates = candidates.filter((d) => getEffectiveDebtType(d) === typeFilter);
  }

  // FIFO: oldest date first, then stable array order
  candidates.sort((a, b) => a.date.localeCompare(b.date));

  let remainingToApply = round2(Math.max(0, amount));
  const allocations: DebtPaymentAllocation[] = [];
  let runningSales = sales.slice();

  for (let idx = 0; idx < candidates.length && remainingToApply > 0; idx++) {
    const debt = candidates[idx];
    const eff = computeSingleDebtPaymentEffect({
      debt,
      amount: remainingToApply,
      date,
      paymentId: `${paymentIdPrefix}_${idx}`,
      sales: runningSales,
    });
    if (!eff) continue;
    allocations.push(eff);
    remainingToApply = round2(remainingToApply - eff.applied);
    if (eff.nextSale) {
      runningSales = runningSales.map((s) => (s.id === eff.nextSale!.id ? eff.nextSale! : s));
    }
  }

  const totalApplied = round2(allocations.reduce((s, a) => s + a.applied, 0));
  const incomeDeltaTotal = round2(allocations.reduce((s, a) => s + a.incomeDelta, 0));
  const expenseDeltaTotal = round2(allocations.reduce((s, a) => s + a.expenseDelta, 0));

  return {
    allocations,
    totalApplied,
    excessAmount: remainingToApply,
    incomeDeltaTotal,
    expenseDeltaTotal,
    previewText: buildPreviewText(incomeDeltaTotal, expenseDeltaTotal),
  };
}

export function removeDebtPaymentAndSyncSale(params: {
  debt: Debt;
  paymentIndex: number;
  sales: Sale[];
}): {
  nextDebt: Debt;
  nextSale?: Sale;
  incomeImpact: number;
  expenseImpact: number;
} {
  const { debt, paymentIndex, sales } = params;
  const targetPay = (debt.pays || [])[paymentIndex];
  if (!targetPay) {
    return { nextDebt: debt, incomeImpact: 0, expenseImpact: 0 };
  }

  const nextPays = (debt.pays || []).filter((_, idx) => idx !== paymentIndex);
  const nextPaid = round2(
    Math.min(
      debt.amt,
      Math.max(0, (debt.paid || 0) - (Number(targetPay.a) || 0)),
    ),
  );
  const nextDebt: Debt = {
    ...debt,
    paid: nextPaid,
    pays: nextPays,
  };

  const dt = getEffectiveDebtType(debt);
  let incomeImpact = 0;
  let expenseImpact = 0;
  let nextSale: Sale | undefined;

  if (dt === 'sale_receivable') {
    const linkedSale = sales.find((s) => s.id === debt.saleId || s.debtId === debt.id);
    if (linkedSale) {
      const prevRec = computeSaleProfitSummary(linkedSale).recognisedProfitTotal;
      let removed = false;
      const nextCollections = (linkedSale.collections || []).filter((c) => {
        if (!removed && targetPay.id && c.id === targetPay.id) {
          removed = true;
          return false;
        }
        return true;
      });
      // Fallback match by date+amount if older payment had no id
      const finalCollections = removed
        ? nextCollections
        : (linkedSale.collections || []).filter((c) => {
            if (!removed && c.date === targetPay.date && c.a === targetPay.a) {
              removed = true;
              return false;
            }
            return true;
          });
      const updatedSale: Sale = {
        ...linkedSale,
        collections: finalCollections,
      };
      const nextRec = computeSaleProfitSummary(updatedSale).recognisedProfitTotal;
      incomeImpact = round2(nextRec - prevRec);
      nextSale = updatedSale;
    }
  } else if (dt === 'service_receivable') {
    incomeImpact = -round2(targetPay.a);
  } else if (dt === 'expense_payable') {
    expenseImpact = -round2(targetPay.a);
  }

  return {
    nextDebt,
    nextSale,
    incomeImpact,
    expenseImpact,
  };
}

export interface LegacyMigrationPlan {
  buyTxsToConvert: Array<{
    tx: Transaction;
    productId: string;
    productName: string;
    qty: number;
    unitCost: number;
    totalCost: number;
  }>;
  saleTxsToConvert: Array<{
    tx: Transaction;
    productId: string;
    productName: string;
    qty: number;
    unitPrice: number;
    total: number;
    cogsPerUnit: number | null;
    totalCogs: number | null;
    costUnknown: boolean;
  }>;
  untypedDebts: Array<{
    debt: Debt;
    defaultType: DebtType;
  }>;
  needsMigration: boolean;
}

export function analyzeLegacyMigration(db: AppData): LegacyMigrationPlan {
  const existingMigratedPurchaseTxIds = new Set(
    (db.purchases || []).map((p) => p.migratedFromTxId).filter(Boolean),
  );
  const existingMigratedSaleTxIds = new Set(
    (db.sales || []).map((s) => s.migratedFromTxId).filter(Boolean),
  );

  const buyTxsToConvert = (db.tx || [])
    .filter((tx) => isLegacyPurchaseTx(tx) && !existingMigratedPurchaseTxIds.has(tx.id))
    .map((tx) => {
      const prod = tx.pid ? db.prods.find((p) => p.id === tx.pid) : undefined;
      const qty = Math.max(1, Number(tx.q) || 1);
      const totalCost = round2(Math.max(0, Number(tx.amt) || 0));
      const unitCost = qty > 0 ? round2(totalCost / qty) : totalCost;
      const fallbackName = tx.note.split('×')[0].replace(/কেনা/g, '').trim() || 'পণ্য';
      return {
        tx,
        productId: prod?.id || tx.pid || `legacy_${tx.id}`,
        productName: prod?.name || fallbackName,
        qty,
        unitCost,
        totalCost,
      };
    });

  const saleTxsToConvert = (db.tx || [])
    .filter(
      (tx) =>
        tx.type === 'income' &&
        Boolean(tx.pid) &&
        !tx.migrated &&
        !existingMigratedSaleTxIds.has(tx.id),
    )
    .map((tx) => {
      const prod = db.prods.find((p) => p.id === tx.pid);
      const qty = Math.max(1, Number(tx.q) || 1);
      const total = round2(Math.max(0, Number(tx.amt) || 0));
      const unitPrice = qty > 0 ? round2(total / qty) : total;
      const cogsSnap = prod
        ? computeSaleCogsSnapshot(prod, qty)
        : { cogsPerUnit: null, totalCogs: null, costUnknown: true };
      const fallbackName = tx.note.split('×')[0].replace(/বিক্রি/g, '').trim() || 'পণ্য';

      return {
        tx,
        productId: prod?.id || tx.pid!,
        productName: prod?.name || fallbackName,
        qty,
        unitPrice,
        total,
        cogsPerUnit: cogsSnap.cogsPerUnit,
        totalCogs: cogsSnap.totalCogs,
        costUnknown: cogsSnap.costUnknown,
      };
    });

  const untypedDebts = (db.debts || [])
    .filter((d) => !d.debtType)
    .map((debt) => ({
      debt,
      defaultType: (debt.kind === 'pay' ? 'loan_taken' : 'loan_given') as DebtType,
    }));

  const needsMigration =
    buyTxsToConvert.length > 0 ||
    saleTxsToConvert.length > 0 ||
    untypedDebts.length > 0;

  return {
    buyTxsToConvert,
    saleTxsToConvert,
    untypedDebts,
    needsMigration,
  };
}

export function backfillUnknownCostSales(params: {
  productId: string;
  unitCost: number;
  sales: Sale[];
}): Sale[] {
  const unitCost = round2(Math.max(0, Number(params.unitCost) || 0));
  if (unitCost <= 0) return [];
  const updated: Sale[] = [];
  for (const s of params.sales) {
    if (s.productId === params.productId && (s.costUnknown || s.cogsPerUnit === null)) {
      updated.push({
        ...s,
        cogsPerUnit: unitCost,
        totalCogs: round2(unitCost * s.qty),
        costUnknown: false,
      });
    }
  }
  return updated;
}

export function planDeletePurchase(params: {
  purchase: Purchase;
  products: Product[];
  allPurchases: Purchase[];
  debts: Debt[];
}): {
  nextProduct?: Product;
  stockWouldGoNegative: boolean;
  linkedDebt?: Debt;
} {
  const { purchase, products, allPurchases, debts } = params;
  const prod = products.find((p) => p.id === purchase.productId);
  const remainingPurchases = allPurchases.filter((p) => p.id !== purchase.id);
  const stockWouldGoNegative = prod ? prod.qty < purchase.qty : false;

  let nextProduct: Product | undefined;
  if (prod) {
    const nextQty = round2(Math.max(0, prod.qty - purchase.qty));
    const recomputed = recomputeWeightedCostFromHistory(
      remainingPurchases.filter((p) => p.productId === prod.id),
      prod.cost,
      Boolean(prod.costUnknown),
    );
    nextProduct = {
      ...prod,
      qty: nextQty,
      cost: recomputed.cost,
      costUnknown: recomputed.costUnknown,
    };
  }

  const linkedDebt = debts.find(
    (d) =>
      (purchase.debtId && d.id === purchase.debtId) ||
      d.purchaseId === purchase.id,
  );

  return {
    nextProduct,
    stockWouldGoNegative,
    linkedDebt,
  };
}

export function planDeleteSale(params: {
  sale: Sale;
  products: Product[];
  debts: Debt[];
}): {
  nextProduct?: Product;
  linkedDebt?: Debt;
  recognisedProfitLost: number;
} {
  const { sale, products, debts } = params;
  const prod = products.find((p) => p.id === sale.productId);
  const nextProduct = prod
    ? { ...prod, qty: round2(Math.max(0, prod.qty + sale.qty)) }
    : undefined;

  const linkedDebt = debts.find(
    (d) => (sale.debtId && d.id === sale.debtId) || d.saleId === sale.id,
  );

  const summary = computeSaleProfitSummary(sale);

  return {
    nextProduct,
    linkedDebt,
    recognisedProfitLost: summary.recognisedProfitTotal,
  };
}

export function buildMigrationPayload(params: {
  db: AppData;
  plan: LegacyMigrationPlan;
  debtTypeOverrides: Record<string, DebtType>;
  generateId: () => string;
}): {
  newProducts: Product[];
  newPurchases: Purchase[];
  newSales: Sale[];
  updatedDebts: Debt[];
  txIdsToDelete: string[];
} {
  const { db, plan, debtTypeOverrides, generateId } = params;
  const newProductMap = new Map<string, Product>();
  const newPurchases: Purchase[] = [];
  const newSales: Sale[] = [];
  const updatedDebts: Debt[] = [];
  const txIdsToDelete: string[] = [];

  for (const item of plan.buyTxsToConvert) {
    const prodExists =
      db.prods.some((p) => p.id === item.productId) || newProductMap.has(item.productId);
    if (!prodExists) {
      newProductMap.set(item.productId, {
        id: item.productId,
        name: item.productName,
        qty: item.qty,
        price: item.unitCost,
        cost: item.unitCost,
        costUnknown: item.unitCost <= 0,
      });
    }
    newPurchases.push({
      id: generateId(),
      productId: item.productId,
      productName: item.productName,
      qty: item.qty,
      unitCost: item.unitCost,
      totalCost: item.totalCost,
      date: item.tx.date,
      paidNow: item.totalCost,
      migratedFromTxId: item.tx.id,
    });
    txIdsToDelete.push(item.tx.id);
  }

  for (const item of plan.saleTxsToConvert) {
    const prodExists =
      db.prods.some((p) => p.id === item.productId) || newProductMap.has(item.productId);
    if (!prodExists) {
      newProductMap.set(item.productId, {
        id: item.productId,
        name: item.productName,
        qty: 0,
        price: item.unitPrice,
        cost: 0,
        costUnknown: true,
      });
    }
    newSales.push({
      id: generateId(),
      productId: item.productId,
      productName: item.productName,
      qty: item.qty,
      unitPrice: item.unitPrice,
      total: item.total,
      cogsPerUnit: item.cogsPerUnit,
      totalCogs: item.totalCogs,
      costUnknown: item.costUnknown,
      date: item.tx.date,
      paidNow: item.total,
      collections: [],
      migratedFromTxId: item.tx.id,
    });
    txIdsToDelete.push(item.tx.id);
  }

  for (const entry of plan.untypedDebts) {
    const assigned = debtTypeOverrides[entry.debt.id] || entry.defaultType;
    updatedDebts.push({
      ...entry.debt,
      kind: getDebtKindForType(assigned),
      debtType: assigned,
    });
  }

  return {
    newProducts: Array.from(newProductMap.values()),
    newPurchases,
    newSales,
    updatedDebts,
    txIdsToDelete,
  };
}

