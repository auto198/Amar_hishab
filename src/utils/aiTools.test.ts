import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppData } from '../types';
import {
  AI_HELP_EXAMPLES,
  AI_TOOL_SPECS,
  describeAiAction,
  findBestProductMatch,
  isQuickSaveEligible,
  normalizeBengaliStt,
  parseMultiLocal,
  toFormDraft,
  validateToolCalls,
} from './aiTools';
import { routeLocalCommand } from './localRouter';

const baseDb: AppData = {
  tx: [
    { id: 't1', type: 'income', amt: 1500, note: 'সার্ভিসিং', date: '2026-12-09' },
    { id: 't2', type: 'expense', amt: 500, note: 'বিদ্যুৎ বিল', cat: 'বিদ্যুৎ', date: '2026-12-09' },
  ],
  prods: [
    { id: 'p1', name: 'মটর', qty: 10, price: 6500, cost: 5000 },
    { id: 'p2', name: 'চার্জার', qty: 5, price: 700, cost: 500 },
    { id: 'p3', name: 'পুরনো ফ্যান', qty: 4, price: 1800, cost: 0, costUnknown: true },
  ],
  purchases: [],
  sales: [
    {
      id: 's1',
      productId: 'p1',
      productName: 'মটর',
      qty: 1,
      unitPrice: 6500,
      total: 6500,
      cogsPerUnit: 5000,
      totalCogs: 5000,
      costUnknown: false,
      date: '2026-12-08',
      customer: 'রহিম',
      paidNow: 2000,
      collections: [],
      debtId: 'd_mix_1',
    },
  ],
  debts: [
    {
      id: 'd1',
      kind: 'receive',
      debtType: 'loan_given',
      person: 'আবির',
      amt: 1000,
      paid: 200,
      note: 'ধার',
      date: '2026-12-08',
      phone: '01712345678',
      photo: '',
      pays: [{ id: 'p0', a: 200, date: '2026-12-08' }],
    },
    {
      id: 'd2',
      kind: 'pay',
      debtType: 'purchase_payable',
      person: 'কামাল',
      amt: 5000,
      paid: 1000,
      note: 'মাল ক্রয় বাকি',
      date: '2026-12-07',
      phone: '',
      photo: '',
      pays: [{ id: 'p1', a: 1000, date: '2026-12-07' }],
    },
    {
      id: 'd_mix_1',
      kind: 'receive',
      debtType: 'sale_receivable',
      person: 'রহিম',
      amt: 4500,
      paid: 0,
      note: 'মটর বিক্রি বাকি',
      date: '2026-12-08',
      phone: '',
      photo: '',
      pays: [],
      saleId: 's1',
    },
    {
      id: 'd_mix_2',
      kind: 'receive',
      debtType: 'loan_given',
      person: 'রহিম',
      amt: 1000,
      paid: 0,
      note: 'নগদ ধার',
      date: '2026-12-09',
      phone: '',
      photo: '',
      pays: [],
    },
  ],
};

// ─── 1. Bengali STT Normalization Tests ──────────────────────────────────────

test('STT 1: converts Bengali digits to ASCII', () => {
  assert.equal(normalizeBengaliStt('৫০০ টাকা'), '500 টাকা');
});

test('STT 2: normalizes দেড় হাজার to 1500', () => {
  assert.match(normalizeBengaliStt('দেড় হাজার টাকা খরচ'), /1500 টাকা খরচ/);
});

test('STT 3: normalizes আড়াই হাজার to 2500', () => {
  assert.match(normalizeBengaliStt('আড়াই হাজার টাকা পাবো'), /2500 টাকা পাবো/);
});

test('STT 4: normalizes সাড়ে তিন হাজার to 3500', () => {
  assert.match(normalizeBengaliStt('সাড়ে তিন হাজার টাকা'), /3500 টাকা/);
});

test('STT 5: normalizes দেড় লাখ to 150000', () => {
  assert.match(normalizeBengaliStt('দেড় লাখ টাকা'), /150000 টাকা/);
});

test('STT 6: normalizes পাঁচশো to 500', () => {
  assert.match(normalizeBengaliStt('পাঁচশো টাকা'), /500 টাকা/);
});

test('STT 7: combines compound numbers দুই হাজার পাঁচশো -> 2500', () => {
  assert.match(normalizeBengaliStt('দুই হাজার পাঁচশো টাকা'), /2500 টাকা/);
});

test('STT 8: combines compound numbers একশো বিশ -> 120', () => {
  assert.match(normalizeBengaliStt('একশো বিশ টাকা'), /120 টাকা/);
});

test('STT 9: normalizes সাড়ে চার শো to 450', () => {
  assert.match(normalizeBengaliStt('সাড়ে চার শো টাকা'), /450 টাকা/);
});

test('STT 10: normalizes দেড়শো to 150', () => {
  assert.match(normalizeBengaliStt('দেড়শো টাকা নাস্তা'), /150 টাকা নাস্তা/);
});

test('STT 11: normalizes spoken unit counts একটা, দুটো, তিনটি', () => {
  assert.match(normalizeBengaliStt('একটা মটর আর দুটো চার্জার'), /1 টা মটর আর 2 টা চার্জার/);
  assert.match(normalizeBengaliStt('তিনটি চার্জার বিক্রি'), /3 টা চার্জার বিক্রি/);
});

test('STT 12: repairs common STT misspellings বিক্রী, কিনছি, বিদুৎ, ভারা, নাসতা', () => {
  const out = normalizeBengaliStt('বিক্রী কিনছি বিদুৎ দোকান ভারা নাসতা সাভিসিং');
  assert.match(out, /বিক্রি/);
  assert.match(out, /কিনেছি/);
  assert.match(out, /বিদ্যুৎ/);
  assert.match(out, /দোকান ভাড়া/);
  assert.match(out, /নাস্তা/);
  assert.match(out, /সার্ভিসিং/);
});

test('STT 13: preserves Bangladeshi mobile numbers intact without merging', () => {
  const out = normalizeBengaliStt('আবিরকে ০১৭১২৩৪৫৬৭৮ নম্বরে ৫০০ টাকা ধার দিয়েছি');
  assert.match(out, /01712345678/);
  assert.match(out, /500/);
});

test('STT 14: normalizes পাঁচ হাজার দুইশো পঞ্চাশ -> 5250', () => {
  assert.match(normalizeBengaliStt('পাঁচ হাজার দুইশো পঞ্চাশ টাকা'), /5250 টাকা/);
});

test('STT 15: handles empty/whitespace string safely', () => {
  assert.equal(normalizeBengaliStt('   '), '');
});

// ─── 2. Local-First Router with Spoken Numbers Tests ────────────────────────

test('LocalRouter 16: clock and weekday answered from device clock', () => {
  const now = new Date(2026, 11, 10, 14, 30);
  const res1 = routeLocalCommand('আজ কি বার', baseDb, now);
  assert.equal(res1.handled, true);
  assert.match(res1.ans!, /বৃহস্পতিবার/);

  const res2 = routeLocalCommand('এখন কয়টা বাজে', baseDb, now);
  assert.equal(res2.handled, true);
  assert.match(res2.ans!, /২:৩০/);
});

test('LocalRouter 17: arithmetic handles spoken Bengali numbers আড়াই হাজার এর ১০%', () => {
  const res = routeLocalCommand('আড়াই হাজার এর ১০% কত', baseDb);
  assert.equal(res.handled, true);
  assert.match(res.ans!, /২৫০/);
});

test('LocalRouter 18: arithmetic handles পাঁচশো যোগ দুইশো কত', () => {
  const res = routeLocalCommand('পাঁচশো যোগ দুইশো কত', baseDb);
  assert.equal(res.handled, true);
  assert.match(res.ans!, /৭০০/);
});

test('LocalRouter 19: arithmetic handles দেড় হাজার থেকে তিনশো বাদ', () => {
  const res = routeLocalCommand('দেড় হাজার থেকে তিনশো বাদ', baseDb);
  assert.equal(res.handled, true);
  assert.match(res.ans!, /১,২০০/);
});

test('LocalRouter 20: yesterday query strictly isolates single day', () => {
  const now = new Date(2026, 11, 10, 10, 0); // 2026-12-10 -> yesterday is 2026-12-09
  const res = routeLocalCommand('গতকালের হিসাব', baseDb, now);
  assert.equal(res.handled, true);
  assert.match(res.ans!, /১,৫০০/);
  assert.match(res.ans!, /৫০০/);
});

test('LocalRouter 21: month report query triggers navigation to report page', () => {
  const now = new Date(2026, 11, 10, 10, 0);
  const res = routeLocalCommand('এই মাসের হিসাব দেখাও', baseDb, now);
  assert.equal(res.handled, true);
  assert.equal(res.navigateTo?.page, 'report');
  assert.equal(res.navigateTo?.selection.rangeKey, 'this_month');
});

test('LocalRouter 22: product stock question handled locally', () => {
  const res = routeLocalCommand('মটর কয়টা আছে', baseDb);
  assert.equal(res.handled, true);
  assert.match(res.ans!, /১০ পিস/);
});

test('LocalRouter 23: receivable and payable summary queries handled locally', () => {
  const r1 = routeLocalCommand('কার কাছে পাবো', baseDb);
  assert.equal(r1.handled, true);
  assert.match(r1.ans!, /আবির/);

  const r2 = routeLocalCommand('কাকে দিতে হবে', baseDb);
  assert.equal(r2.handled, true);
  assert.match(r2.ans!, /কামাল/);
});

// ─── 3. Zod Tool Call Validation Tests ───────────────────────────────────────

test('ToolSpec 24: all 9 AI tools are registered', () => {
  assert.equal(AI_TOOL_SPECS.length, 9);
  const names = AI_TOOL_SPECS.map((t) => t.name);
  assert.ok(names.includes('add_purchase'));
  assert.ok(names.includes('add_sale'));
  assert.ok(names.includes('add_debt'));
  assert.ok(names.includes('pay_debt'));
});

test('Zod 25: validates add_other_income', () => {
  const res = validateToolCalls([
    { name: 'add_other_income', args: { amount: 1200, note: 'সার্ভিসিং' } },
  ]);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'add_other_income');
});

test('Zod 26: validates add_expense with auto-guessed category fallback', () => {
  const res = validateToolCalls([
    { name: 'add_expense', args: { amount: 800, note: 'বিদ্যুৎ বিল' } },
  ]);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'add_expense');
  if (res.actions[0].type === 'add_expense') {
    assert.equal(res.actions[0].category, 'বিদ্যুৎ');
  }
});

test('Zod 27: validates add_purchase computing totalCost from unitCost*qty', () => {
  const res = validateToolCalls([
    { name: 'add_purchase', args: { productName: 'মটর', qty: 5, unitCost: 5000 } },
  ]);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_purchase') {
    assert.equal(res.actions[0].totalCost, 25000);
    assert.equal(res.actions[0].paidNow, 25000);
  }
});

test('Zod 28: validates add_purchase computing unitCost from totalCost/qty + credit', () => {
  const res = validateToolCalls([
    {
      name: 'add_purchase',
      args: { productName: 'চার্জার', qty: 4, totalCost: 2000, paidNow: 500, supplier: 'কামাল' },
    },
  ]);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_purchase') {
    assert.equal(res.actions[0].unitCost, 500);
    assert.equal(res.actions[0].paidNow, 500);
    assert.equal(res.actions[0].supplier, 'কামাল');
  }
});

test('Zod 29: validates add_sale with unitPrice -> computes total & clamps paidNow', () => {
  const res = validateToolCalls([
    {
      name: 'add_sale',
      args: { productName: 'মটর', qty: 2, unitPrice: 6500, paidNow: 20000, customer: 'আবির' },
    },
  ]);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_sale') {
    assert.equal(res.actions[0].total, 13000);
    assert.equal(res.actions[0].paidNow, 13000);
  }
});

test('Zod 30: validates all 6 debtType values in add_debt', () => {
  const types = [
    'sale_receivable',
    'service_receivable',
    'loan_given',
    'purchase_payable',
    'expense_payable',
    'loan_taken',
  ] as const;

  const res = validateToolCalls(
    types.map((dt) => ({
      name: 'add_debt',
      args: { debtType: dt, person: 'করিমকে', amount: 500, phone: '০১৭১১১২২২৩৩' },
    })),
  );
  assert.equal(res.actions.length, 6);
  if (res.actions[0].type === 'add_debt') {
    assert.equal(res.actions[0].person, 'করিম'); // suffix stripped
    assert.equal(res.actions[0].phone, '01711122233');
  }
});

test('Zod 31: validates pay_debt with direction and filter', () => {
  const res = validateToolCalls([
    {
      name: 'pay_debt',
      args: { person: 'রহিমের', direction: 'receive', amount: 1500, debtTypeFilter: 'business' },
    },
  ]);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'pay_debt') {
    assert.equal(res.actions[0].person, 'রহিম');
    assert.equal(res.actions[0].debtTypeFilter, 'business');
  }
});

test('Zod 32: validates upsert_product including costUnknown default', () => {
  const res = validateToolCalls([
    { name: 'upsert_product', args: { productName: 'নতুন কেবল', qty: 20, price: 150 } },
  ]);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'upsert_product') {
    assert.equal(res.actions[0].costUnknown, true);
  }
});

test('Zod 33: validates ask_clarification with options array', () => {
  const res = validateToolCalls([
    { name: 'ask_clarification', args: { question: 'এটি কি ধার?', options: ['হ্যাঁ, ধার', 'না, বিক্রি'] } },
  ]);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'ask_clarification') {
    assert.equal(res.actions[0].options?.length, 2);
  }
});

test('Zod 34: validates answer_question', () => {
  const res = validateToolCalls([
    { name: 'answer_question', args: { answer: 'আজকের লাভ ৳ ১,০০০।' } },
  ]);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'answer_question');
});

test('Zod 35: rejects invalid/zero amounts and unknown tool names safely', () => {
  const res = validateToolCalls([
    { name: 'add_expense', args: { amount: -100, note: 'বিল' } },
    { name: 'add_purchase', args: { productName: 'মটর', qty: 0, unitCost: 500 } },
    { name: 'unknown_hack', args: { foo: 'bar' } },
    { name: 'add_expense', args: { amount: 300, note: 'চা', date: 'bad-date' } },
  ]);
  assert.equal(res.invalidCount, 3);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_expense') {
    assert.equal(res.actions[0].date, undefined); // bad-date ignored cleanly
  }
});

test('Zod 36: validates multi-tool parallel batch in order', () => {
  const res = validateToolCalls([
    { name: 'add_expense', args: { amount: 200, note: 'চা নাস্তা' } },
    { name: 'add_debt', args: { debtType: 'loan_given', person: 'আবির', amount: 1500 } },
    { name: 'add_sale', args: { productName: 'চার্জার', qty: 2, total: 1400 } },
  ]);
  assert.equal(res.actions.length, 3);
  assert.deepEqual(
    res.actions.map((a) => a.type),
    ['add_expense', 'add_debt', 'add_sale'],
  );
});

// ─── 4. Multi-Action Local Parser Tests ──────────────────────────────────────

test('MultiLocal 37: splits compound expense + loan_given ("আর")', () => {
  const res = parseMultiLocal('আজ ২০০ টাকা চা নাস্তা খরচ আর রহিমকে দেড় হাজার টাকা ধার দিয়েছি', baseDb);
  assert.equal(res.actions.length, 2);
  assert.equal(res.actions[0].type, 'add_expense');
  assert.equal(res.actions[1].type, 'add_debt');
  if (res.actions[1].type === 'add_debt') {
    assert.equal(res.actions[1].debtType, 'loan_given');
    assert.equal(res.actions[1].amount, 1500);
    assert.equal(res.actions[1].person, 'রহিম');
  }
});

test('MultiLocal 38: splits purchase + electricity expense ("এবং")', () => {
  const res = parseMultiLocal('৫ টা মটর ৫ হাজার করে কিনেছি এবং বিদ্যুৎ বিল ৮০০ টাকা দিয়েছি', baseDb);
  assert.equal(res.actions.length, 2);
  assert.equal(res.actions[0].type, 'add_purchase');
  assert.equal(res.actions[1].type, 'add_expense');
  if (res.actions[0].type === 'add_purchase') {
    assert.equal(res.actions[0].qty, 5);
    assert.equal(res.actions[0].unitCost, 5000);
    assert.equal(res.actions[0].totalCost, 25000);
  }
});

test('MultiLocal 39: splits sale + other income ("এবং")', () => {
  const res = parseMultiLocal('২ টা চার্জার ৭০০ করে বিক্রি এবং সার্ভিসিং ৫০০ টাকা পেয়েছি', baseDb);
  assert.equal(res.actions.length, 2);
  assert.equal(res.actions[0].type, 'add_sale');
  assert.equal(res.actions[1].type, 'add_other_income');
  if (res.actions[0].type === 'add_sale') {
    assert.equal(res.actions[0].total, 1400);
  }
});

test('MultiLocal 40: detects purchase with total cost instead of per-unit', () => {
  const res = parseMultiLocal('৫ টা মটর ২৫ হাজার টাকায় মোট কিনেছি', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_purchase') {
    assert.equal(res.actions[0].unitCost, 5000);
    assert.equal(res.actions[0].totalCost, 25000);
  }
});

test('MultiLocal 41: detects credit purchase with partial cash & supplier', () => {
  const res = parseMultiLocal('সাপ্লায়ার কামালের কাছ থেকে ৪ টা চার্জার ৫০০ করে বাকিতে কিনেছি নগদ ৫০০', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_purchase') {
    assert.equal(res.actions[0].supplier, 'কামাল');
    assert.equal(res.actions[0].totalCost, 2000);
    assert.equal(res.actions[0].paidNow, 500);
  }
});

test('MultiLocal 42: detects credit sale with customer and zero cash', () => {
  const res = parseMultiLocal('রহিমের কাছে ১ টা মটর ৬৫০০ টাকায় বাকি বিক্রি', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_sale') {
    assert.equal(res.actions[0].productName, 'মটর');
    assert.equal(res.actions[0].customer, 'রহিম');
    assert.equal(res.actions[0].paidNow, 0);
    assert.equal(res.actions[0].total, 6500);
  }
});

test('MultiLocal 43: detects service_receivable', () => {
  const res = parseMultiLocal('সালামের কাছে সার্ভিস কাজের ৫০০ টাকা পাবো', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_debt') {
    assert.equal(res.actions[0].debtType, 'service_receivable');
    assert.equal(res.actions[0].person, 'সালাম');
    assert.equal(res.actions[0].amount, 500);
  }
});

test('MultiLocal 44: detects loan_taken ("আমার কাছে ... পাবে")', () => {
  const res = parseMultiLocal('আসিফ আমার কাছে দেড় হাজার টাকা পাবে', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_debt') {
    assert.equal(res.actions[0].debtType, 'loan_taken');
    assert.equal(res.actions[0].person, 'আসিফ');
    assert.equal(res.actions[0].amount, 1500);
  }
});

test('MultiLocal 45: detects expense_payable when expense due is owed', () => {
  const res = parseMultiLocal('বাড়িওয়ালার কাছ থেকে দোকান ভাড়া ৫ হাজার টাকা দিতে হবে', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_debt') {
    assert.equal(res.actions[0].debtType, 'expense_payable');
    assert.equal(res.actions[0].category, 'ভাড়া');
  }
});

test('MultiLocal 46: detects pay_debt receive when known debtor pays', () => {
  const res = parseMultiLocal('আবির ৫০০ টাকা দিয়েছে', baseDb);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'pay_debt');
  if (res.actions[0].type === 'pay_debt') {
    assert.equal(res.actions[0].direction, 'receive');
    assert.equal(res.actions[0].person, 'আবির');
    assert.equal(res.actions[0].amount, 500);
  }
});

test('MultiLocal 47: detects pay_debt pay when paying known supplier', () => {
  const res = parseMultiLocal('কামালকে ২ হাজার টাকা পরিশোধ করেছি', baseDb);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'pay_debt');
  if (res.actions[0].type === 'pay_debt') {
    assert.equal(res.actions[0].direction, 'pay');
    assert.equal(res.actions[0].person, 'কামাল');
    assert.equal(res.actions[0].amount, 2000);
  }
});

test('MultiLocal 48: does NOT confuse electricity bill payment with pay_debt', () => {
  const res = parseMultiLocal('বিদ্যুৎ বিল ১ হাজার টাকা দিয়েছি', baseDb);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'add_expense');
});

test('MultiLocal 49: extracts phone into add_debt cleanly', () => {
  const res = parseMultiLocal('সুমনকে ৮০০ টাকা ধার দিয়েছি 01812345678', baseDb);
  assert.equal(res.actions.length, 1);
  if (res.actions[0].type === 'add_debt') {
    assert.equal(res.actions[0].phone, '01812345678');
    assert.equal(res.actions[0].amount, 800);
  }
});

test('MultiLocal 50: handles upsert_product without purchase cash expense', () => {
  const res = parseMultiLocal('স্টকে ১০ টা কেবল যোগ করো দাম ২০০ টাকা', baseDb);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'upsert_product');
});

test('MultiLocal 51: handles noisy STT comma-separated multi clauses', () => {
  const res = parseMultiLocal('চা নাস্তা ১৫০ টাকা, রিকশা ভাড়া ২০০ টাকা', baseDb);
  assert.equal(res.actions.length, 2);
  assert.equal(res.actions[0].type, 'add_expense');
  assert.equal(res.actions[1].type, 'add_expense');
});

// ─── 5. Preview Descriptors, Clarifications, Quick-Save & Examples ───────────

test('Describe 52: purchase badge reminds user purchases are not expenses', () => {
  const desc = describeAiAction(
    { type: 'add_purchase', productName: 'মটর', qty: 2, unitCost: 5000, totalCost: 10000, paidNow: 10000 },
    baseDb,
  );
  assert.match(desc.impactText, /খরচে যোগ হয় না/);
  assert.equal(desc.editable, true);
});

test('Describe 53: cash sale calculates product profit accurately', () => {
  const desc = describeAiAction(
    { type: 'add_sale', productName: 'মটর', qty: 2, total: 13000, paidNow: 13000 },
    baseDb,
  );
  assert.match(desc.impactText, /৩,০০০/);
  assert.equal(desc.warningText, undefined);
});

test('Describe 54: unknown-cost product sale flags warning impact ৳ ০', () => {
  const desc = describeAiAction(
    { type: 'add_sale', productName: 'পুরনো ফ্যান', qty: 1, total: 1800, paidNow: 1800 },
    baseDb,
  );
  assert.match(desc.impactText, /কেনা দাম অজানা/);
});

test('Describe 55: overstock sale emits warning text', () => {
  const desc = describeAiAction(
    { type: 'add_sale', productName: 'চার্জার', qty: 20, total: 14000, paidNow: 14000 },
    baseDb,
  );
  assert.ok(desc.warningText);
  assert.match(desc.warningText!, /স্টকে আছে/);
});

test('Describe 56: missing product in add_sale produces selectable product clarification', () => {
  const desc = describeAiAction(
    { type: 'add_sale', productName: 'অজানা যন্ত্র', qty: 1, total: 500 },
    baseDb,
  );
  assert.ok(desc.clarification);
  assert.ok(desc.clarification!.options.length >= 2);
});

test('Describe 57: pay_debt for person with mixed business + loan debts triggers clarification', () => {
  const desc = describeAiAction(
    { type: 'pay_debt', person: 'রহিম', direction: 'receive', amount: 1000 },
    baseDb,
  );
  assert.ok(desc.clarification);
  assert.equal(desc.clarification!.options.length, 2);

  // Applying selected option resolves cleanly without further clarification
  const resolved = describeAiAction(desc.clarification!.options[0].updatedAction, baseDb);
  assert.equal(resolved.clarification, undefined);
});

test('QuickSave 58: eligible only for single unambiguous non-warning action', () => {
  assert.equal(
    isQuickSaveEligible([{ type: 'add_expense', amount: 200, note: 'চা', category: 'খাবার' }], baseDb),
    true,
  );
  assert.equal(
    isQuickSaveEligible(
      [
        { type: 'add_expense', amount: 200, note: 'চা' },
        { type: 'add_other_income', amount: 500, note: 'সার্ভিস' },
      ],
      baseDb,
    ),
    false,
  );
  assert.equal(
    isQuickSaveEligible([{ type: 'pay_debt', person: 'রহিম', direction: 'receive', amount: 1000 }], baseDb),
    false, // ambiguous mixed debt
  );
  assert.equal(
    isQuickSaveEligible([{ type: 'answer_question', answer: 'হ্যালো' }], baseDb),
    false,
  );
});

test('toFormDraft 59: converts editable actions accurately into FormDraft', () => {
  const d1 = toFormDraft(
    { type: 'add_debt', debtType: 'service_receivable', person: 'সালাম', amount: 900, phone: '01700000000' },
    baseDb,
  );
  assert.equal(d1?.type, 'receive');
  assert.equal(d1?.debtType, 'service_receivable');
  assert.equal(d1?.amt, 900);

  const d2 = toFormDraft(
    { type: 'add_purchase', productName: 'মটর', qty: 3, unitCost: 5000, paidNow: 5000, supplier: 'কামাল' },
    baseDb,
  );
  assert.equal(d2?.type, 'buy');
  assert.equal(d2?.cost, 5000);
  assert.equal(d2?.supplier, 'কামাল');
  assert.equal(d2?.paidNow, 5000);
});

test('findBestProductMatch 60: finds exact or substring match case-insensitively', () => {
  assert.equal(findBestProductMatch('মটর', baseDb.prods)?.id, 'p1');
  assert.equal(findBestProductMatch('৫ টা চার্জার', baseDb.prods)?.id, 'p2');
});

test('AI_HELP_EXAMPLES 61: provides exactly 12 non-empty Bengali examples', () => {
  assert.equal(AI_HELP_EXAMPLES.length, 12);
  for (const ex of AI_HELP_EXAMPLES) {
    assert.ok(ex.category.trim().length > 0);
    assert.ok(ex.command.trim().length > 0);
    assert.ok(ex.hint.trim().length > 0);
  }
});
