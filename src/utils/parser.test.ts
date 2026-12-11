import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppData } from '../types';
import { bn, evalCalcExpr, money, saleInfo, tb } from './bengali';
import { mapAiJsonToResult, parseLocal } from './parser';
import { computeRenewedExpiryMs, computeSubscriptionAccess, OFFLINE_GRACE_MS } from './subscription';

const sampleDb: AppData = {
  tx: [
    { id: 't1', type: 'income', amt: 1500, note: 'সার্ভিসিং', date: '2026-12-09' },
    { id: 't2', type: 'expense', amt: 500, note: 'বিদ্যুৎ বিল', date: '2026-12-09' },
  ],
  prods: [{ id: 'p1', name: 'মটর', qty: 10, price: 6000, cost: 5000 }],
  debts: [
    {
      id: 'd1',
      kind: 'receive',
      person: 'আবির',
      amt: 1000,
      paid: 200,
      note: 'বাকি',
      date: '2026-12-09',
      phone: '01712345678',
      photo: '',
      pays: [{ a: 200, date: '2026-12-09' }],
    },
  ],
  purchases: [],
  sales: [],
};

test('Bengali digit and currency formatting', () => {
  assert.equal(tb('12345'), '১২৩৪৫');
  assert.equal(bn('৫০০'), '500');
  assert.equal(money(1500), '৳ ১,৫০০');
});

test('saleInfo calculates extra-over-price and profit', () => {
  const info = saleInfo(sampleDb.prods[0], 2, 13000);
  assert.match(info, /১,০০০ বেশি/);
  assert.match(info, /লাভ ৳ ৩,০০০/);
});

test('parseLocal distinguishes পাওনা (receive) and দেনা (pay) and extracts BD phone', () => {
  const r1 = parseLocal('আবিরের কাছে ৫০০ টাকা পাবো 01712345678', sampleDb, '2026-12-09');
  assert.equal(r1.S?.type, 'receive');
  assert.equal(r1.S?.person, 'আবির');
  assert.equal(r1.S?.amt, 500);
  assert.equal(r1.S?.phone, '01712345678');

  const r2 = parseLocal('আসিফ আমার কাছে ৪০০ টাকা পাবে', sampleDb, '2026-12-09');
  assert.equal(r2.S?.type, 'pay');
  assert.equal(r2.S?.person, 'আসিফ');
  assert.equal(r2.S?.amt, 400);
});

test('parseLocal handles buy per-piece and total, and sale of existing product', () => {
  const buyPer = parseLocal('৫ টা মটর ৫০০০ করে কিনেছি', sampleDb, '2026-12-09');
  assert.equal(buyPer.S?.type, 'buy');
  assert.equal(buyPer.S?.qty, 5);
  assert.equal(buyPer.S?.cost, 5000);

  const buyTotal = parseLocal('৫ টা মটর ২৫০০০ টাকায় মোট কিনেছি', sampleDb, '2026-12-09');
  assert.equal(buyTotal.S?.type, 'buy');
  assert.equal(buyTotal.S?.qty, 5);
  assert.equal(buyTotal.S?.cost, 5000);

  const sale = parseLocal('২ টা মটর ৬৫০০ করে বিক্রি', sampleDb, '2026-12-09');
  assert.equal(sale.S?.type, 'sale');
  assert.equal(sale.S?.pid, 'p1');
  assert.equal(sale.S?.qty, 2);
  assert.equal(sale.S?.amt, 13000);
});

test('parseLocal answers questions about today totals and product stock', () => {
  const ansToday = parseLocal('আজকের হিসাব', sampleDb, '2026-12-09');
  assert.ok(ansToday.ans);
  assert.match(ansToday.ans!, /আয় ৳ ১,৫০০/);
  assert.match(ansToday.ans!, /লাভ ৳ ১,০০০/);

  const ansProd = parseLocal('মটর কয়টা আছে', sampleDb, '2026-12-09');
  assert.ok(ansProd.ans);
  assert.match(ansProd.ans!, /১০ পিস/);
});

test('mapAiJsonToResult converts Gemini JSON into form draft or answer', () => {
  const mapped = mapAiJsonToResult(
    { intent: 'receive', person: 'করিম', amt: 750, phone: '01812345678' },
    'করিমের কাছে ৭৫০ পাবো',
    sampleDb,
  );
  assert.equal(mapped?.S?.type, 'receive');
  assert.equal(mapped?.S?.person, 'করিম');
  assert.equal(mapped?.S?.amt, 750);
  assert.equal(mapped?.S?.phone, '01812345678');
});

test('evalCalcExpr evaluates calculator arithmetic safely', () => {
  assert.equal(evalCalcExpr('500+250*2'), 1000);
  assert.equal(evalCalcExpr('(1000-200)/4'), 200);
  assert.equal(evalCalcExpr('alert(1)'), null);
});

test('subscription access enforces active/trial, admin bypass, offline grace, and renewal math', () => {
  const now = 1_700_000_000_000;
  assert.equal(
    computeSubscriptionAccess({ sub: null, isAdmin: true, isOnline: true, nowMs: now }).allowed,
    true,
  );

  const expiredSub = {
    uid: 'u1',
    status: 'trial' as const,
    expiryMs: now - 1000,
    trialUsed: true,
    updatedBy: 'u1',
  };
  assert.equal(
    computeSubscriptionAccess({ sub: expiredSub, isAdmin: false, isOnline: true, nowMs: now }).allowed,
    false,
  );
  assert.equal(
    computeSubscriptionAccess({
      sub: expiredSub,
      isAdmin: false,
      isOnline: false,
      nowMs: now,
      lastOnlineValidAtMs: now - OFFLINE_GRACE_MS / 2,
    }).reason,
    'offline_grace',
  );

  // Renewal sets expiry = max(now, currentExpiry) + 30 days
  const futureExpiry = now + 5 * 86400_000;
  assert.equal(computeRenewedExpiryMs(futureExpiry, now), futureExpiry + 30 * 86400_000);
  assert.equal(computeRenewedExpiryMs(now - 5 * 86400_000, now), now + 30 * 86400_000);
});
