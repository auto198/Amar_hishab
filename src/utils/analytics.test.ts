import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppData } from '../types';
import { computeAccountingPeriodSummary } from './accounting';
import {
  buildAdvicePayload,
  computeCategoryBreakdown,
  computeComparisonMetrics,
  computeDailySeries,
  generateLocalInsights,
} from './analytics';

// Fixed Wednesday Dec 9, 2026
const fixedNow = new Date(2026, 11, 9, 12, 0, 0);

test('analytics handles empty transaction and product state safely', () => {
  const emptyDb: AppData = { tx: [], prods: [], debts: [], purchases: [], sales: [] };
  const breakdown = computeCategoryBreakdown(emptyDb, '2026-12-01', '2026-12-09');
  assert.equal(breakdown.totalExpense, 0);
  assert.equal(breakdown.items.length, 0);

  const cmp = computeComparisonMetrics(emptyDb, fixedNow);
  assert.equal(cmp.weekly.length, 4);
  assert.equal(cmp.weekly[0].pctChange, null);
  assert.match(cmp.weekly[0].sentence, /শূন্য/);

  const series = computeDailySeries(emptyDb, '2026-12-05', '2026-12-09');
  assert.equal(series.length, 5);
  assert.equal(series[0].income, 0);

  const insights = generateLocalInsights(emptyDb, { rangeKey: 'this_week' }, fixedNow);
  assert.ok(insights.length >= 1);
  assert.match(insights[0], /কোনো হিসাব নেই/);
});

test('comparison math excludes purchases from expenses, compares purchases separately, and assigns good/bad flags correctly', () => {
  const db: AppData = {
    tx: [
      // This week: Dec 5-9 -> income 2000, running expense 1200 (1000 bill + 200 transport), plus legacy buy 5000 (excluded from expense)
      { id: '1', type: 'income', amt: 2000, note: 'সার্ভিস', date: '2026-12-08' },
      { id: '2', type: 'expense', amt: 5000, note: 'মটর কেনা', k: 'buy', date: '2026-12-07' },
      { id: '3', type: 'expense', amt: 1000, note: 'বিদ্যুৎ বিল', date: '2026-12-09' },
      { id: '3b', type: 'expense', amt: 200, note: 'রিকশা ভাড়া', date: '2026-12-09' },
      // Last week: Nov 28 - Dec 4 -> income 1000, expense 1000, buy 0
      { id: '4', type: 'income', amt: 1000, note: 'আয়', date: '2026-12-01' },
      { id: '5', type: 'expense', amt: 1000, note: 'দোকান ভাড়া', cat: 'ভাড়া', date: '2026-12-02' },
    ],
    prods: [{ id: 'p1', name: 'মটর', qty: 2, price: 6000, cost: 5000 }],
    purchases: [
      {
        id: 'pur1',
        productId: 'p1',
        productName: 'মটর',
        qty: 1,
        unitCost: 1000,
        totalCost: 1000,
        date: '2026-12-07',
        paidNow: 1000,
      },
    ],
    sales: [],
    debts: [
      {
        id: 'd1',
        kind: 'receive',
        person: 'গোপনীয় নাম আবির',
        amt: 500,
        paid: 0,
        note: 'গোপন নোট',
        date: '2026-12-08',
        phone: '01799999999',
        photo: 'data:image/jpeg;base64,ABC',
        pays: [],
      },
    ],
  };

  const cmp = computeComparisonMetrics(db, fixedNow);
  const weekInc = cmp.weekly.find((r) => r.metric === 'income')!;
  const weekExp = cmp.weekly.find((r) => r.metric === 'expense')!;
  const weekBuy = cmp.weekly.find((r) => r.metric === 'buy')!;

  assert.equal(weekInc.pctChange, 100);
  assert.equal(weekInc.isGood, true); // income up -> good

  assert.equal(weekExp.current, 1200);
  assert.equal(weekExp.previous, 1000);
  assert.equal(weekExp.pctChange, 20);
  assert.equal(weekExp.direction, 'up');
  assert.equal(weekExp.isGood, false); // expense up -> bad
  assert.match(weekExp.sentence, /২০% বেশি/);

  // Last week had 0 product buy -> pctChange is null, no Infinity/NaN (this week: 1000 purchase + 5000 legacy buy = 6000)
  assert.equal(weekBuy.previous, 0);
  assert.equal(weekBuy.current, 6000);
  assert.equal(weekBuy.pctChange, null);
});

test('category breakdown auto-guesses categories and local insights & PII-free advice payload work', () => {
  const db: AppData = {
    tx: [
      { id: '1', type: 'expense', amt: 600, note: 'কারেন্ট বিল', date: '2026-12-08' },
      { id: '2', type: 'expense', amt: 400, note: 'রিকশা ভাড়া', date: '2026-12-08' },
      { id: '4', type: 'expense', amt: 200, note: 'কারেন্ট বিল', date: '2026-12-01' },
    ],
    prods: [{ id: 'p1', name: 'মটর', qty: 1, price: 3000, cost: 2000 }],
    purchases: [],
    sales: [
      {
        id: 's1',
        productId: 'p1',
        productName: 'মটর',
        qty: 1,
        unitPrice: 3000,
        total: 3000,
        cogsPerUnit: 2000,
        totalCogs: 2000,
        costUnknown: false,
        date: '2026-12-08',
        paidNow: 3000,
        collections: [],
      },
    ],
    debts: [
      {
        id: 'd1',
        kind: 'receive',
        person: 'CustomerSecretName',
        amt: 800,
        paid: 0,
        note: 'PrivateNote',
        date: '2026-12-08',
        phone: '01712345678',
        photo: 'data:image/png;base64,SECRETPHOTO',
        pays: [],
      },
    ],
  };

  const breakdown = computeCategoryBreakdown(db, '2026-12-05', '2026-12-09');
  assert.equal(breakdown.totalExpense, 1000);
  assert.equal(breakdown.items[0].category, 'বিদ্যুৎ');
  assert.equal(breakdown.items[0].pct, 60);
  assert.equal(breakdown.items[1].category, 'যাতায়াত');
  assert.equal(breakdown.items[1].pct, 40);

  const insights = generateLocalInsights(db, { rangeKey: 'this_week' }, fixedNow);
  assert.ok(insights.length >= 2);
  assert.ok(insights.some((s) => s.includes('বিদ্যুৎ')));
  assert.ok(insights.some((s) => s.includes('কম স্টক সতর্কতা')));

  const payload = buildAdvicePayload(db, { rangeKey: 'this_week' }, fixedNow);
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /CustomerSecretName/);
  assert.doesNotMatch(serialized, /01712345678/);
  assert.doesNotMatch(serialized, /SECRETPHOTO/);
  assert.doesNotMatch(serialized, /PrivateNote/);
  assert.equal(payload.productProfit, 1000);
  assert.equal(payload.receivableTotal, 800);
});

test('accounting breakdown separates cash sale profit, credit collection profit, and product metrics', () => {
  const db: AppData = {
    tx: [
      { id: 't1', type: 'income', amt: 300, note: 'সার্ভিস', date: '2026-12-08' },
      { id: 't2', type: 'expense', amt: 150, note: 'চা নাস্তা', date: '2026-12-08' },
    ],
    prods: [
      { id: 'p1', name: 'চার্জার', qty: 4, price: 700, cost: 500 },
      { id: 'p2', name: 'কেবল', qty: 10, price: 250, cost: 150 },
    ],
    purchases: [],
    sales: [
      // Cash sale of চার্জার: 700 - 500 = 200 cashSaleProductProfit
      {
        id: 's1',
        productId: 'p1',
        productName: 'চার্জার',
        qty: 1,
        unitPrice: 700,
        total: 700,
        cogsPerUnit: 500,
        totalCogs: 500,
        costUnknown: false,
        date: '2026-12-08',
        paidNow: 700,
        collections: [],
      },
      // Credit sale of কেবল (sold 2 pcs for 500, cost 300): 200 paid at sale (cost-first -> 0 profit), 200 collected in period (cum 400 - 300 = 100 collection profit), 100 unrecognised
      {
        id: 's2',
        productId: 'p2',
        productName: 'কেবল',
        qty: 2,
        unitPrice: 250,
        total: 500,
        cogsPerUnit: 150,
        totalCogs: 300,
        costUnknown: false,
        date: '2026-12-01',
        customer: 'করিম',
        paidNow: 200,
        collections: [{ id: 'c1', a: 200, date: '2026-12-08' }],
      },
    ],
    debts: [],
  };

  const summary = computeAccountingPeriodSummary(db, '2026-12-05', '2026-12-09');
  assert.equal(summary.cashSaleProductProfit, 200);
  assert.equal(summary.creditCollectionProductProfit, 100);
  assert.equal(summary.productProfitRecognised, 300);
  assert.equal(summary.otherIncome, 300);
  assert.equal(summary.totalIncome, 600);
  assert.equal(summary.totalExpense, 150);
  assert.equal(summary.netProfit, 450);
  assert.equal(summary.unrecognisedProfitTotal, 100);
  assert.equal(summary.bestSellingProduct?.productName, 'চার্জার');
  assert.equal(summary.mostProfitableProduct?.productName, 'চার্জার');
});
