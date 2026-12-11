import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppData, Debt, Product, Purchase, Sale } from '../types';
import {
  analyzeLegacyMigration,
  backfillUnknownCostSales,
  buildMigrationPayload,
  computeAccountingPeriodSummary,
  computePurchaseCosts,
  computeSaleCogsSnapshot,
  computeSaleProfitSummary,
  computeSaleRecognitionEvents,
  computeWeightedAverageCost,
  planDebtPayment,
  planDeletePurchase,
  planDeleteSale,
  recomputeWeightedCostFromHistory,
  removeDebtPaymentAndSyncSale,
} from './accounting';

function emptyAppData(overrides: Partial<AppData> = {}): AppData {
  return {
    tx: [],
    debts: [],
    prods: [],
    purchases: [],
    sales: [],
    ...overrides,
  };
}

test('A5.1: cash sale recognises full product profit immediately and never counts purchase as expense', () => {
  const charger: Product = {
    id: 'p1',
    name: 'চার্জার',
    qty: 4,
    price: 700,
    cost: 500,
  };
  const purchase: Purchase = {
    id: 'pur1',
    productId: 'p1',
    productName: 'চার্জার',
    qty: 5,
    unitCost: 500,
    totalCost: 2500,
    date: '2026-12-10',
    paidNow: 2500,
  };
  const sale: Sale = {
    id: 's1',
    productId: 'p1',
    productName: 'চার্জার',
    qty: 1,
    unitPrice: 700,
    total: 700,
    cogsPerUnit: 500,
    totalCogs: 500,
    costUnknown: false,
    date: '2026-12-10',
    paidNow: 700,
    collections: [],
  };

  const summary = computeAccountingPeriodSummary(
    emptyAppData({ prods: [charger], purchases: [purchase], sales: [sale] }),
    '2026-12-10',
    '2026-12-10',
  );

  assert.equal(summary.totalPurchasedAmount, 2500);
  assert.equal(summary.totalExpense, 0);
  assert.equal(summary.totalSalesAmount, 700);
  assert.equal(summary.totalSalesCogs, 500);
  assert.equal(summary.productProfitRecognised, 200);
  assert.equal(summary.cashSaleProductProfit, 200);
  assert.equal(summary.totalIncome, 200);
  assert.equal(summary.netProfit, 200);
});

test('A5.2: credit sale uses exact cost-first recovery across 300 + 300 + 100 collections', () => {
  // Cost 500, Sale 700 (Profit 200), paidNow = 0
  const sale: Sale = {
    id: 's_credit',
    productId: 'p1',
    productName: 'চার্জার',
    qty: 1,
    unitPrice: 700,
    total: 700,
    cogsPerUnit: 500,
    totalCogs: 500,
    costUnknown: false,
    date: '2026-12-01',
    customer: 'আবির',
    paidNow: 0,
    collections: [
      { id: 'c1', a: 300, date: '2026-12-02' },
      { id: 'c2', a: 300, date: '2026-12-03' },
      { id: 'c3', a: 100, date: '2026-12-04' },
    ],
  };

  const events = computeSaleRecognitionEvents(sale);
  assert.deepEqual(
    events.map((e) => ({ date: e.date, profit: e.profitRecognised })),
    [
      { date: '2026-12-01', profit: 0 }, // sale day: paidNow 0 -> profit 0
      { date: '2026-12-02', profit: 0 }, // pays 300 -> cost recovered 300, profit 0
      { date: '2026-12-03', profit: 100 }, // pays 300 (cum 600) -> profit 100
      { date: '2026-12-04', profit: 100 }, // pays final 100 (cum 700) -> profit 100
    ],
  );

  const summary = computeSaleProfitSummary(sale);
  assert.equal(summary.recognisedProfitTotal, 200);
  assert.equal(summary.unrecognisedProfit, 0);
  assert.equal(summary.status, 'collected');

  const day3 = computeAccountingPeriodSummary(
    emptyAppData({ sales: [sale] }),
    '2026-12-03',
    '2026-12-03',
  );
  assert.equal(day3.productProfitRecognised, 100);
  assert.equal(day3.creditCollectionProductProfit, 100);
});

test('A5.3: below-cost loss sale recognises loss pro-rata with collections', () => {
  // Cost 500, Sale 400 (Loss -100)
  const lossSale: Sale = {
    id: 's_loss',
    productId: 'p1',
    productName: 'পুরনো পার্টস',
    qty: 1,
    unitPrice: 400,
    total: 400,
    cogsPerUnit: 500,
    totalCogs: 500,
    costUnknown: false,
    date: '2026-12-01',
    customer: 'রহিম',
    paidNow: 0,
    collections: [
      { id: 'c1', a: 200, date: '2026-12-02' }, // 50% collected -> -50
      { id: 'c2', a: 100, date: '2026-12-03' }, // 75% cum -> delta -25
      { id: 'c3', a: 100, date: '2026-12-04' }, // 100% cum -> delta -25
    ],
  };

  const events = computeSaleRecognitionEvents(lossSale);
  assert.deepEqual(
    events.map((e) => ({ date: e.date, profit: e.profitRecognised })),
    [
      { date: '2026-12-01', profit: 0 },
      { date: '2026-12-02', profit: -50 },
      { date: '2026-12-03', profit: -25 },
      { date: '2026-12-04', profit: -25 },
    ],
  );
  assert.equal(computeSaleProfitSummary(lossSale).recognisedProfitTotal, -100);
});

test('A5.4: multi-payment FIFO pays oldest open item first and asks clarification if loan & business mix', () => {
  const saleOld: Sale = {
    id: 's_old',
    productId: 'p1',
    productName: 'চার্জার',
    qty: 1,
    unitPrice: 700,
    total: 700,
    cogsPerUnit: 500,
    totalCogs: 500,
    costUnknown: false,
    date: '2026-12-01',
    customer: 'আবির',
    paidNow: 0,
    collections: [],
    debtId: 'd_old',
  };
  const dOld: Debt = {
    id: 'd_old',
    kind: 'receive',
    debtType: 'sale_receivable',
    person: 'আবির',
    amt: 700,
    paid: 0,
    note: 'চার্জার বাকি',
    date: '2026-12-01',
    phone: '',
    photo: '',
    pays: [],
    saleId: 's_old',
  };
  const dNew: Debt = {
    id: 'd_new',
    kind: 'receive',
    debtType: 'service_receivable',
    person: 'আবির',
    amt: 300,
    paid: 0,
    note: 'সার্ভিসিং বাকি',
    date: '2026-12-05',
    phone: '',
    photo: '',
    pays: [],
  };
  const dLoan: Debt = {
    id: 'd_loan',
    kind: 'receive',
    debtType: 'loan_given',
    person: 'আবির',
    amt: 500,
    paid: 0,
    note: 'নগদ ধার',
    date: '2026-12-06',
    phone: '',
    photo: '',
    pays: [],
  };

  // Ambiguous when loan + business receivables are open and filter not specified
  const askPlan = planDebtPayment({
    debts: [dNew, dOld, dLoan],
    sales: [saleOld],
    direction: 'receive',
    amount: 800,
    date: '2026-12-10',
    paymentIdPrefix: 'pay',
    personName: 'আবির',
  });
  assert.ok(askPlan.needsClarification);
  assert.equal(askPlan.needsClarification.options.length, 2);

  // Filtered to business: pays dOld (700) first -> profit 200, then remaining 100 to dNew -> income 100. Total income delta = 300!
  const bizPlan = planDebtPayment({
    debts: [dNew, dOld, dLoan],
    sales: [saleOld],
    direction: 'receive',
    amount: 800,
    date: '2026-12-10',
    paymentIdPrefix: 'pay',
    personName: 'আবির',
    typeFilter: 'business',
  });
  assert.equal(bizPlan.allocations.length, 2);
  assert.equal(bizPlan.allocations[0].debt.id, 'd_old');
  assert.equal(bizPlan.allocations[0].applied, 700);
  assert.equal(bizPlan.allocations[0].incomeDelta, 200);
  assert.equal(bizPlan.allocations[1].debt.id, 'd_new');
  assert.equal(bizPlan.allocations[1].applied, 100);
  assert.equal(bizPlan.allocations[1].incomeDelta, 100);
  assert.equal(bizPlan.incomeDeltaTotal, 300);

  // Loan repayment never touches income
  const loanPlan = planDebtPayment({
    debts: [dNew, dOld, dLoan],
    sales: [saleOld],
    direction: 'receive',
    amount: 500,
    date: '2026-12-10',
    paymentIdPrefix: 'pay',
    personName: 'আবির',
    typeFilter: 'loan',
  });
  assert.equal(loanPlan.incomeDeltaTotal, 0);
  assert.equal(loanPlan.expenseDeltaTotal, 0);
});

test('A5.5: deleting a collection payment updates debt, sale collections, and reverts recognised profit', () => {
  const sale: Sale = {
    id: 's1',
    productId: 'p1',
    productName: 'চার্জার',
    qty: 1,
    unitPrice: 700,
    total: 700,
    cogsPerUnit: 500,
    totalCogs: 500,
    costUnknown: false,
    date: '2026-12-01',
    paidNow: 0,
    collections: [
      { id: 'c1', a: 300, date: '2026-12-02' },
      { id: 'c2', a: 300, date: '2026-12-03' },
    ],
    debtId: 'd1',
  };
  const debt: Debt = {
    id: 'd1',
    kind: 'receive',
    debtType: 'sale_receivable',
    person: 'আবির',
    amt: 700,
    paid: 600,
    note: '',
    date: '2026-12-01',
    phone: '',
    photo: '',
    pays: [
      { id: 'c1', a: 300, date: '2026-12-02' },
      { id: 'c2', a: 300, date: '2026-12-03' },
    ],
    saleId: 's1',
  };

  // Delete second payment (300) which had pushed cumulative from 300 to 600 (+100 profit)
  const reverted = removeDebtPaymentAndSyncSale({
    debt,
    paymentIndex: 1,
    sales: [sale],
  });
  assert.equal(reverted.nextDebt.paid, 300);
  assert.equal(reverted.nextDebt.pays.length, 1);
  assert.equal(reverted.nextSale?.collections.length, 1);
  assert.equal(reverted.incomeImpact, -100);
  assert.equal(computeSaleProfitSummary(reverted.nextSale!).recognisedProfitTotal, 0);
});

test('A5.6: weighted-average cost recalculates accurately after two purchases at different prices and preserves historical sale COGS', () => {
  // Purchase 1: 4 pcs @ 500
  const afterP1 = computeWeightedAverageCost({
    currentQty: 0,
    currentCost: 0,
    currentCostUnknown: true,
    addedQty: 4,
    addedUnitCost: 500,
  });
  assert.equal(afterP1.nextQty, 4);
  assert.equal(afterP1.nextCost, 500);

  // Sale 1: 1 pc sold when avg cost = 500 (cogs snapshotted = 500)
  const sale1Snap = computeSaleCogsSnapshot(
    { cost: afterP1.nextCost, costUnknown: afterP1.costUnknown },
    1,
  );
  assert.equal(sale1Snap.cogsPerUnit, 500);
  assert.equal(sale1Snap.totalCogs, 500);

  // Remaining stock = 3 pcs @ 500. Purchase 2: 3 pcs @ 700 => ((3*500) + (3*700)) / 6 = 600
  const afterP2 = computeWeightedAverageCost({
    currentQty: 3,
    currentCost: afterP1.nextCost,
    currentCostUnknown: afterP1.costUnknown,
    addedQty: 3,
    addedUnitCost: 700,
  });
  assert.equal(afterP2.nextQty, 6);
  assert.equal(afterP2.nextCost, 600);

  // Historical sale1Snap still stays 500 (immutable snapshot), while a new sale uses 600
  const sale2Snap = computeSaleCogsSnapshot(
    { cost: afterP2.nextCost, costUnknown: afterP2.costUnknown },
    1,
  );
  assert.equal(sale1Snap.cogsPerUnit, 500);
  assert.equal(sale2Snap.cogsPerUnit, 600);

  // If purchase 2 is deleted, remaining history recomputes back to 500
  const recomputed = recomputeWeightedCostFromHistory(
    [
      {
        id: 'pur1',
        productId: 'p1',
        productName: 'চার্জার',
        qty: 4,
        unitCost: 500,
        totalCost: 2000,
        date: '2026-12-01',
        paidNow: 2000,
      },
    ],
    0,
    true,
  );
  assert.equal(recomputed.cost, 500);
  assert.equal(recomputed.costUnknown, false);
});

test('A5.7: per-piece vs total purchase price computation', () => {
  // "৫টা চার্জার ৫০০ করে কিনলাম" -> per piece
  const perPiece = computePurchaseCosts({ qty: 5, unitCost: 500, isPerUnit: true });
  assert.deepEqual(perPiece, { unitCost: 500, totalCost: 2500 });

  // "৩টা মটর ১৫০০০ টাকায় কিনেছি" -> total price
  const totalPrice = computePurchaseCosts({ qty: 3, totalCost: 15000, isPerUnit: false });
  assert.deepEqual(totalPrice, { unitCost: 5000, totalCost: 15000 });
});

test('A5.8: unknown cost product is excluded from profit and supplier payable vs expense payable behave properly', () => {
  const unknownSale: Sale = {
    id: 's_unk',
    productId: 'p2',
    productName: 'বাল্ব',
    qty: 2,
    unitPrice: 150,
    total: 300,
    cogsPerUnit: null,
    totalCogs: null,
    costUnknown: true,
    date: '2026-12-10',
    paidNow: 300,
    collections: [],
  };
  const supplierDebt: Debt = {
    id: 'd_sup',
    kind: 'pay',
    debtType: 'purchase_payable',
    person: 'রহিম সাপ্লায়ার',
    amt: 5000,
    paid: 5000,
    note: 'বাকিতে মাল',
    date: '2026-12-05',
    phone: '',
    photo: '',
    pays: [{ id: 'pay1', a: 5000, date: '2026-12-10' }],
  };
  const elecDebt: Debt = {
    id: 'd_elec',
    kind: 'pay',
    debtType: 'expense_payable',
    person: 'ডেসকো',
    amt: 800,
    paid: 800,
    note: 'বিদ্যুৎ বিল বাকি',
    cat: 'বিদ্যুৎ',
    date: '2026-12-01',
    phone: '',
    photo: '',
    pays: [{ id: 'pay2', a: 800, date: '2026-12-10' }],
  };

  const summary = computeAccountingPeriodSummary(
    emptyAppData({ sales: [unknownSale], debts: [supplierDebt, elecDebt] }),
    '2026-12-10',
    '2026-12-10',
  );

  // Unknown cost sale excluded from profit (0) and flagged; supplier repayment NOT expense; unpaid expense repayment IS expense (800)
  assert.equal(summary.productProfitRecognised, 0);
  assert.equal(summary.unknownCostSaleCount, 1);
  assert.equal(summary.expensePayablePaid, 800);
  assert.equal(summary.totalExpense, 800);
  assert.equal(summary.netProfit, -800);
});

test('A5.9: legacy migration defaults untyped debts to loan so past income never changes silently', () => {
  const plan = analyzeLegacyMigration(
    emptyAppData({
      prods: [{ id: 'p1', name: 'মটর', qty: 2, price: 6000, cost: 5000 }],
      tx: [
        { id: 't1', type: 'expense', amt: 10000, note: 'মটর × ২ কেনা', cat: 'পণ্য কেনা', date: '2026-12-01', pid: 'p1', q: 2, k: 'buy' },
        { id: 't2', type: 'income', amt: 6000, note: 'মটর × ১ বিক্রি', date: '2026-12-02', pid: 'p1', q: 1 },
      ],
      debts: [
        { id: 'd1', kind: 'receive', person: 'করিম', amt: 500, paid: 0, note: '', date: '2026-12-02', phone: '', photo: '', pays: [] },
        { id: 'd2', kind: 'pay', person: 'জামাল', amt: 300, paid: 0, note: '', date: '2026-12-02', phone: '', photo: '', pays: [] },
      ],
    }),
  );

  assert.equal(plan.needsMigration, true);
  assert.equal(plan.buyTxsToConvert.length, 1);
  assert.equal(plan.buyTxsToConvert[0].unitCost, 5000);
  assert.equal(plan.saleTxsToConvert.length, 1);
  assert.equal(plan.saleTxsToConvert[0].cogsPerUnit, 5000);
  assert.equal(plan.untypedDebts[0].defaultType, 'loan_given');
  assert.equal(plan.untypedDebts[1].defaultType, 'loan_taken');

  let seq = 0;
  const payload = buildMigrationPayload({
    db: emptyAppData({
      prods: [{ id: 'p1', name: 'মটর', qty: 2, price: 6000, cost: 5000 }],
      tx: [
        { id: 't1', type: 'expense', amt: 10000, note: 'মটর × ২ কেনা', cat: 'পণ্য কেনা', date: '2026-12-01', pid: 'p1', q: 2, k: 'buy' },
        { id: 't2', type: 'income', amt: 6000, note: 'মটর × ১ বিক্রি', date: '2026-12-02', pid: 'p1', q: 1 },
      ],
      debts: [
        { id: 'd1', kind: 'receive', person: 'করিম', amt: 500, paid: 0, note: '', date: '2026-12-02', phone: '', photo: '', pays: [] },
      ],
    }),
    plan,
    debtTypeOverrides: { d1: 'sale_receivable' },
    generateId: () => `mig_${++seq}`,
  });

  assert.equal(payload.newPurchases.length, 1);
  assert.equal(payload.newSales.length, 1);
  assert.equal(payload.txIdsToDelete.length, 2);
  assert.equal(payload.updatedDebts[0].debtType, 'sale_receivable');
});

test('A5.10: product cost backfill updates historical unknown-cost sales and delete planners revert stock & debts safely', () => {
  const unknownSale: Sale = {
    id: 's1',
    productId: 'p1',
    productName: 'বাল্ব',
    qty: 2,
    unitPrice: 150,
    total: 300,
    cogsPerUnit: null,
    totalCogs: null,
    costUnknown: true,
    date: '2026-12-10',
    paidNow: 300,
    collections: [],
    debtId: 'd_sale',
  };

  const backfilled = backfillUnknownCostSales({
    productId: 'p1',
    unitCost: 100,
    sales: [unknownSale],
  });
  assert.equal(backfilled.length, 1);
  assert.equal(backfilled[0].costUnknown, false);
  assert.equal(backfilled[0].totalCogs, 200);
  assert.equal(computeSaleProfitSummary(backfilled[0]).recognisedProfitTotal, 100);

  const saleDel = planDeleteSale({
    sale: backfilled[0],
    products: [{ id: 'p1', name: 'বাল্ব', qty: 3, price: 150, cost: 100 }],
    debts: [
      { id: 'd_sale', kind: 'receive', debtType: 'sale_receivable', person: 'কামাল', amt: 300, paid: 300, note: '', date: '2026-12-10', phone: '', photo: '', pays: [], saleId: 's1' },
    ],
  });
  assert.equal(saleDel.nextProduct?.qty, 5);
  assert.equal(saleDel.linkedDebt?.id, 'd_sale');
  assert.equal(saleDel.recognisedProfitLost, 100);

  const purDel = planDeletePurchase({
    purchase: {
      id: 'pur2',
      productId: 'p1',
      productName: 'বাল্ব',
      qty: 5,
      unitCost: 120,
      totalCost: 600,
      date: '2026-12-10',
      paidNow: 0,
      debtId: 'd_pur',
    },
    products: [{ id: 'p1', name: 'বাল্ব', qty: 3, price: 150, cost: 110 }],
    allPurchases: [
      { id: 'pur1', productId: 'p1', productName: 'বাল্ব', qty: 4, unitCost: 90, totalCost: 360, date: '2026-12-01', paidNow: 360 },
      { id: 'pur2', productId: 'p1', productName: 'বাল্ব', qty: 5, unitCost: 120, totalCost: 600, date: '2026-12-10', paidNow: 0, debtId: 'd_pur' },
    ],
    debts: [
      { id: 'd_pur', kind: 'pay', debtType: 'purchase_payable', person: 'মহাজন', amt: 600, paid: 0, note: '', date: '2026-12-10', phone: '', photo: '', pays: [], purchaseId: 'pur2' },
    ],
  });
  assert.equal(purDel.stockWouldGoNegative, true);
  assert.equal(purDel.nextProduct?.qty, 0);
  assert.equal(purDel.nextProduct?.cost, 90);
  assert.equal(purDel.linkedDebt?.id, 'd_pur');
});

test('A5.11: loss-sale ledger adjustment reduces product profit without double-counting in totalExpense', () => {
  const lossSale: Sale = {
    id: 's_loss',
    productId: 'p1',
    productName: 'পার্টস',
    qty: 1,
    unitPrice: 400,
    total: 400,
    cogsPerUnit: 500,
    totalCogs: 500,
    costUnknown: false,
    date: '2026-12-10',
    paidNow: 400,
    collections: [],
  };
  const summary = computeAccountingPeriodSummary(
    emptyAppData({ sales: [lossSale] }),
    '2026-12-10',
    '2026-12-10',
  );
  assert.equal(summary.productProfitRecognised, -100);
  assert.equal(summary.totalIncome, -100);
  assert.equal(summary.totalExpense, 0);
  assert.equal(summary.netProfit, -100);
  assert.equal(summary.ledgerItems.filter((l) => l.kind === 'expense').length, 0);
});
