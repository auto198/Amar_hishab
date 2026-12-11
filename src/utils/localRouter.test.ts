import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppData } from '../types';
import { routeLocalCommand } from './localRouter';

const baseDb: AppData = {
  tx: [
    { id: 't1', type: 'income', amt: 1000, note: 'আজকের সার্ভিস', date: '2026-12-09' },
    { id: 't2', type: 'expense', amt: 200, note: 'আজকের চা নাস্তা', cat: 'খাবার', date: '2026-12-09' },
    { id: 't3', type: 'income', amt: 2500, note: 'গতকালের কাজ', date: '2026-12-08' },
    { id: 't4', type: 'expense', amt: 500, note: 'বিদ্যুৎ বিল', cat: 'বিদ্যুৎ', date: '2026-12-08' },
    { id: 't5', type: 'income', amt: 4000, note: '২ তারিখের বিক্রি', date: '2026-12-02' },
    { id: 't6', type: 'expense', amt: 800, note: 'দোকান ভাড়া', cat: 'ভাড়া', date: '2026-11-05' },
    { id: 't7', type: 'income', amt: 3000, note: 'বর্ষবরণ আয়', date: '2025-12-31' },
  ],
  prods: [{ id: 'p1', name: 'মটর', qty: 4, price: 6000, cost: 5000 }],
  debts: [
    {
      id: 'd1',
      kind: 'receive',
      person: 'আবির',
      amt: 900,
      paid: 200,
      note: 'বাকি',
      date: '2026-12-08',
      phone: '01711111111',
      photo: '',
      pays: [{ a: 200, date: '2026-12-08' }],
    },
  ],
  purchases: [],
  sales: [],
};

// Fixed clock: Wednesday Dec 9, 2026 at 14:35 local time
const fixedNow = new Date(2026, 11, 9, 14, 35, 0);

test('localRouter answers date, weekday, and time from device clock without Gemini', () => {
  const dayRes = routeLocalCommand('আজ কি বার', baseDb, fixedNow);
  assert.equal(dayRes.handled, true);
  assert.match(dayRes.ans!, /বুধবার/);
  assert.match(dayRes.ans!, /৯ ডিসেম্বর ২০২৬/);

  const dateRes = routeLocalCommand('আজকে কত তারিখ', baseDb, fixedNow);
  assert.equal(dateRes.handled, true);
  assert.match(dateRes.ans!, /৯ ডিসেম্বর ২০২৬/);

  const timeRes = routeLocalCommand('এখন কয়টা বাজে', baseDb, fixedNow);
  assert.equal(timeRes.handled, true);
  assert.match(timeRes.ans!, /দুপুর ২:৩৫/);
});

test('localRouter evaluates Bengali and English arithmetic safely', () => {
  const r1 = routeLocalCommand('৫০০ + ২০০ কত', baseDb, fixedNow);
  assert.equal(r1.handled, true);
  assert.match(r1.ans!, /৭০০/);

  const r2 = routeLocalCommand('১২ গুণ ৫', baseDb, fixedNow);
  assert.equal(r2.handled, true);
  assert.match(r2.ans!, /৬০/);

  const r3 = routeLocalCommand('১০০০ এর ১০%', baseDb, fixedNow);
  assert.equal(r3.handled, true);
  assert.match(r3.ans!, /১০০/);

  const r4 = routeLocalCommand('1200 + 300', baseDb, fixedNow);
  assert.equal(r4.handled, true);
  assert.match(r4.ans!, /১,৫০০/);
});

test('গতকালের হিসাব shows ONLY yesterday and never includes today', () => {
  const res = routeLocalCommand('গতকালের হিসাব', baseDb, fixedNow);
  assert.equal(res.handled, true);
  assert.match(res.ans!, /গতকালের কাজ/);
  assert.match(res.ans!, /মোট আয় ৳ ২,৫০০/);
  assert.match(res.ans!, /খরচ ৳ ৫০০/);
  assert.doesNotMatch(res.ans!, /আজকের সার্ভিস/);
  assert.doesNotMatch(res.ans!, /আজকের চা নাস্তা/);
});

test('explicit date queries ("এই মাসের ২ তারিখ", "১২ ডিসেম্বর", "গত মাসের ৫ তারিখ") answer exact single dates', () => {
  const r2 = routeLocalCommand('এই মাসের ২ তারিখের হিসাব', baseDb, fixedNow);
  assert.equal(r2.handled, true);
  assert.match(r2.ans!, /২ তারিখের বিক্রি/);
  assert.match(r2.ans!, /মোট আয় ৳ ৪,০০০/);
  assert.doesNotMatch(r2.ans!, /গতকালের কাজ/);

  const rNamed = routeLocalCommand('১২ ডিসেম্বরের হিসাব', baseDb, fixedNow);
  assert.equal(rNamed.handled, true);
  assert.match(rNamed.ans!, /১২ ডিসেম্বর ২০২৬/);
  assert.match(rNamed.ans!, /এই দিনে কোনো লেনদেন নেই/);

  const rPrevMonth = routeLocalCommand('গত মাসের ৫ তারিখ', baseDb, fixedNow);
  assert.equal(rPrevMonth.handled, true);
  assert.match(rPrevMonth.ans!, /৫ নভেম্বর ২০২৬/);
  assert.match(rPrevMonth.ans!, /দোকান ভাড়া/);
  assert.match(rPrevMonth.ans!, /খরচ ৳ ৮০০/);
});

test('month-start and year-boundary গতকাল works on 1st of month and Jan 1', () => {
  // March 1, 2024 (leap year) -> yesterday is Feb 29, 2024
  const leapMar1 = new Date(2024, 2, 1, 10, 0, 0);
  const leapDb: AppData = {
    tx: [
      { id: 'l1', type: 'income', amt: 777, note: 'লিপ ইয়ার কাজ', date: '2024-02-29' },
      { id: 'l2', type: 'income', amt: 999, note: '১ মার্চ কাজ', date: '2024-03-01' },
    ],
    prods: [],
    debts: [],
    purchases: [],
    sales: [],
  };
  const rLeap = routeLocalCommand('গতকালের হিসাব', leapDb, leapMar1);
  assert.equal(rLeap.handled, true);
  assert.match(rLeap.ans!, /লিপ ইয়ার কাজ/);
  assert.doesNotMatch(rLeap.ans!, /১ মার্চ কাজ/);

  // Jan 1, 2026 -> yesterday is Dec 31, 2025
  const jan1 = new Date(2026, 0, 1, 9, 0, 0);
  const rJan1 = routeLocalCommand('গতকালের হিসাব', baseDb, jan1);
  assert.equal(rJan1.handled, true);
  assert.match(rJan1.ans!, /৩১ ডিসেম্বর ২০২৫/);
  assert.match(rJan1.ans!, /বর্ষবরণ আয়/);
});

test('week, month, and X-days queries summarize AND trigger navigation to Reports page', () => {
  const rThisWeek = routeLocalCommand('এই সপ্তাহের হিসাব', baseDb, fixedNow);
  assert.equal(rThisWeek.handled, true);
  assert.equal(rThisWeek.navigateTo?.page, 'report');
  assert.equal(rThisWeek.navigateTo?.selection.rangeKey, 'this_week');
  assert.match(rThisWeek.ans!, /আয় ৳ ৩,৫০০/);

  const rLastWeek = routeLocalCommand('গত সপ্তাহের হিসাব', baseDb, fixedNow);
  assert.equal(rLastWeek.handled, true);
  assert.equal(rLastWeek.navigateTo?.page, 'report');
  assert.equal(rLastWeek.navigateTo?.selection.rangeKey, 'last_week');
  assert.match(rLastWeek.ans!, /আয় ৳ ৪,০০০/); // Dec 2 was in last week (Nov 28 - Dec 4)

  const rMonth = routeLocalCommand('এই মাসের হিসাব', baseDb, fixedNow);
  assert.equal(rMonth.handled, true);
  assert.equal(rMonth.navigateTo?.selection.rangeKey, 'this_month');

  const rLastMonth = routeLocalCommand('গত মাসের হিসাব', baseDb, fixedNow);
  assert.equal(rLastMonth.handled, true);
  assert.equal(rLastMonth.navigateTo?.selection.rangeKey, 'last_month');
  assert.match(rLastMonth.ans!, /খরচ ৳ ৮০০/);

  const r10Days = routeLocalCommand('১০ দিনের হিসাব', baseDb, fixedNow);
  assert.equal(r10Days.handled, true);
  assert.equal(r10Days.navigateTo?.selection.rangeKey, 'custom');
  assert.equal(r10Days.navigateTo?.selection.customFrom, '2026-11-30');
  assert.equal(r10Days.navigateTo?.selection.customTo, '2026-12-09');
});

test('stock, debt, and ambiguous/transaction inputs route appropriately', () => {
  const rStock = routeLocalCommand('মটর কয়টা আছে', baseDb, fixedNow);
  assert.equal(rStock.handled, true);
  assert.match(rStock.ans!, /৪ পিস/);

  const rDebt = routeLocalCommand('কার কাছে পাবো', baseDb, fixedNow);
  assert.equal(rDebt.handled, true);
  assert.match(rDebt.ans!, /আবির/);
  assert.match(rDebt.ans!, /৭০০/);

  // New transaction entry should pass through to Gemini / local parser fallback (not answered locally)
  const rEntry = routeLocalCommand('আজকে ৫০০ টাকা বিদ্যুৎ বিল দিয়েছি', baseDb, fixedNow);
  assert.equal(rEntry.handled, false);
});
