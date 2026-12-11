import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AppData, UserItemRule } from '../types';
import { computeAccountingPeriodSummary } from './accounting';
import { convertActionBucket, parseMultiLocal } from './aiTools';
import {
  BUCKET_CLARIFY_OPTIONS,
  buildGeminiCandidateContext,
  classifySpendingClause,
  normalizeItemKey,
  stripBengaliSuffixes,
  type BucketClassifierContext,
} from './bucketClassifier';
import { parseCatalogJson } from './catalogLoader';

const CATALOG_PATH = path.join(
  process.cwd(),
  'public/assets/aistudio/amar-hisab-catalog_2cbb12a3.json',
);

const rawCatalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
const parsedCatalog = parseCatalogJson(rawCatalog);

const sampleDb: AppData = {
  prods: [
    { id: 'p1', name: 'মটর', qty: 10, price: 6500, cost: 5000 },
    { id: 'p2', name: 'চার্জার', qty: 8, price: 750, cost: 550 },
  ],
  tx: [
    { id: 't1', type: 'income', amt: 2000, note: 'সার্ভিসিং', date: '2026-12-11' },
    { id: 't2', type: 'expense', amt: 800, note: 'বিদ্যুৎ বিল', cat: 'বিদ্যুৎ', personal: false, date: '2026-12-11' },
    { id: 't3', type: 'expense', amt: 500, note: 'বাজার', cat: 'খাবার', personal: true, date: '2026-12-11' },
  ],
  debts: [],
  purchases: [],
  sales: [],
};

function makeCtx(userRules: UserItemRule[] = []): BucketClassifierContext {
  return {
    products: sampleDb.prods,
    catalogItems: parsedCatalog.items,
    userRules,
    shopExpenseKeywords: parsedCatalog.meta.shopExpenseKeywords,
    personalExpenseKeywords: parsedCatalog.meta.personalExpenseKeywords,
  };
}

// ─── 1. Catalog Loader & Metadata Integrity ──────────────────────────────────

test('Catalog: loads all 375 items, 17 uncertain items, and keyword lists accurately', () => {
  assert.equal(parsedCatalog.items.length, 375);
  assert.equal(parsedCatalog.items.filter((i) => i.bucket === 'product').length, 166);
  assert.equal(parsedCatalog.items.filter((i) => i.bucket === 'personal').length, 169);
  assert.equal(parsedCatalog.items.filter((i) => i.bucket === 'ask').length, 40);
  assert.equal(parsedCatalog.items.filter((i) => i.uncertain).length, 17);
  assert.equal(parsedCatalog.meta.shopExpenseKeywords.length, 16);
  assert.equal(parsedCatalog.meta.personalExpenseKeywords.length, 12);
});

// ─── 2. Bengali Suffix Stripping & Normalization ─────────────────────────────

test('Bengali normalization: strips possessive/case suffixes and converts digits', () => {
  assert.equal(stripBengaliSuffixes('ব্যাটারির দাম'), 'ব্যাটারি দাম');
  assert.equal(stripBengaliSuffixes('ছেলের স্কুলের'), 'ছেলে স্কুল');
  assert.equal(normalizeItemKey('৫টা ব্যাটারির'), 'ব্যাটারি');
});

// ─── 3. Compact Gemini Context (Never Pastes Full Catalog) ───────────────────

test('Gemini candidate context is compact and never includes the 375-item catalog', () => {
  const ctx = makeCtx();
  const hints = buildGeminiCandidateContext('৩টা ব্যাটারি ৪০০০ করে এনেছি', ctx);
  const serialized = JSON.stringify(hints);
  assert.ok(hints.catalogCandidates.length > 0 && hints.catalogCandidates.length <= 6);
  assert.ok(serialized.length < 1500, `Expected compact hints <1500 chars, got ${serialized.length}`);
  assert.equal(hints.hasQtyOrUnitPrice, true);
});

// ─── 4. 46 Bengali Sentence Classification Suite ───────────────────────────────

interface SentenceCase {
  id: number;
  text: string;
  expectedAction: 'add_purchase' | 'add_expense' | 'ask_clarification' | 'add_other_income' | 'add_sale';
  expectedPersonal?: boolean;
  expectedAmount?: number;
  expectedQty?: number;
  expectedUnitCost?: number;
}

const BENGALI_SENTENCES: SentenceCase[] = [
  // ── 6 Explicit Prompt Sentences ──
  { id: 1, text: 'বাজার করলাম ৫০০', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 500 },
  { id: 2, text: '৩টা ব্যাটারি ৪০০০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 3, expectedUnitCost: 4000, expectedAmount: 12000 },
  { id: 3, text: 'চা-নাস্তা ১২০', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 120 },
  { id: 4, text: 'ইঞ্জিন অয়েল ২ লিটার কিনলাম', expectedAction: 'ask_clarification' },
  { id: 5, text: 'ছেলের স্কুল ফি ২০০০', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 2000 },
  { id: 6, text: 'বিদ্যুৎ বিল ৮০০', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 800 },

  // ── Product Purchases (Stock, NEVER expense) ──
  { id: 7, text: '৫টা ব্যাটারি ৪০০০ করে', expectedAction: 'add_purchase', expectedQty: 5, expectedUnitCost: 4000, expectedAmount: 20000 },
  { id: 8, text: '১০টা ব্রেক শু ৩০০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 10, expectedUnitCost: 300, expectedAmount: 3000 },
  { id: 9, text: '৪টা কন্ট্রোলার ২৫০০ করে কিনলাম', expectedAction: 'add_purchase', expectedQty: 4, expectedUnitCost: 2500, expectedAmount: 10000 },
  { id: 10, text: '৬টা হর্ন ৩৫০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 6, expectedUnitCost: 350, expectedAmount: 2100 },
  { id: 11, text: '২টা টায়ার ১৮০০ করে কিনেছি', expectedAction: 'add_purchase', expectedQty: 2, expectedUnitCost: 1800, expectedAmount: 3600 },
  { id: 12, text: '১২টা টিউব ২৫০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 12, expectedUnitCost: 250, expectedAmount: 3000 },
  { id: 13, text: '৫টা হেডলাইট ৬০০ করে কিনেছি', expectedAction: 'add_purchase', expectedQty: 5, expectedUnitCost: 600, expectedAmount: 3000 },
  { id: 14, text: '৮টা বিয়ারিং ২০০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 8, expectedUnitCost: 200, expectedAmount: 1600 },
  { id: 15, text: '৩টা আর্মেচার ১২০০ করে কিনলাম', expectedAction: 'add_purchase', expectedQty: 3, expectedUnitCost: 1200, expectedAmount: 3600 },
  { id: 16, text: '২০টা ফিউজ ২০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 20, expectedUnitCost: 20, expectedAmount: 400 },
  { id: 17, text: '৩টা ব্যটারি ৪২০০ করে এনেছি', expectedAction: 'add_purchase', expectedQty: 3, expectedUnitCost: 4200, expectedAmount: 12600 }, // STT variant ব্যটারি
  { id: 18, text: '৪টা চার্জার ৫৫০ করে কিনলাম', expectedAction: 'add_purchase', expectedQty: 4, expectedUnitCost: 550, expectedAmount: 2200 },
  { id: 19, text: '৫ টা মটর ৫ হাজার করে কিনেছি', expectedAction: 'add_purchase', expectedQty: 5, expectedUnitCost: 5000, expectedAmount: 25000 },

  // ── Shop Running Expenses (personal: false) ──
  { id: 20, text: 'দোকান ভাড়া ৮০০০ দিলাম', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 8000 },
  { id: 21, text: 'কর্মচারীর বেতন ৭০০০ দিয়েছি', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 7000 },
  { id: 22, text: 'গ্যাস বিল ৯৫০ টাকা', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 950 },
  { id: 23, text: 'পানির বিল ৪০০ দিয়েছি', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 400 },
  { id: 24, text: 'দোকানের ইন্টারনেট বিল ৭০০', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 700 },
  { id: 25, text: 'মোবাইল রিচার্জ ২০০ টাকা', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 200 },
  { id: 26, text: 'রিকশা ভাড়া ১৫০ টাকা', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 150 },
  { id: 27, text: 'মাল আনার ট্রাক ভাড়া ১৫০০', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 1500 },
  { id: 28, text: 'দোকানের ঝাড়ু ও পরিষ্কার ১০০', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 100 },
  { id: 29, text: 'কুরিয়ার খরচ ৩০০ টাকা', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 300 },
  { id: 30, text: 'শ্রমিক মিস্ত্রি বেতন ৫০০', expectedAction: 'add_expense', expectedPersonal: false, expectedAmount: 500 },

  // ── Personal Expenses (personal: true) ──
  { id: 31, text: 'সংসার খরচ ২৫০০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 2500 },
  { id: 32, text: 'ওষুধ কিনেছি ৪৫০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 450 },
  { id: 33, text: 'ওষুদ কিনলাম ৩০০', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 300 }, // STT variant ওষুদ
  { id: 34, text: 'ডাক্তার দেখাতে ৮০০ খরচ', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 800 },
  { id: 35, text: 'বাসা ভাড়া ১০০০০ দিলাম', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 10000 },
  { id: 36, text: 'মিনিকেট চাল ৫ কেজি ৪০০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 400 },
  { id: 37, text: 'সয়াবিন তেল ২ লিটার ৩৮০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 380 },
  { id: 38, text: 'রুই মাছ ৭০০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 700 },
  { id: 39, text: 'মুরগির মাংস ৪২০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 420 },
  { id: 40, text: 'মেয়ের বই খাতা ১২০০', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 1200 },
  { id: 41, text: 'নিজের জন্য পাঞ্জাবি ১৫০০', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 1500 },
  { id: 42, text: 'সাবান ও শ্যাম্পু ৩২০ টাকা', expectedAction: 'add_expense', expectedPersonal: true, expectedAmount: 320 },

  // ── Ask / Ambiguous / Unknown Items (3 tappable options) ──
  { id: 43, text: 'চিনি ১০০ টাকা কিনলাম', expectedAction: 'ask_clarification' },
  { id: 44, text: 'চা পাতা ২০০ টাকা কিনলাম', expectedAction: 'ask_clarification' },
  { id: 45, text: 'কলম ১২০ টাকা', expectedAction: 'ask_clarification' },
  { id: 46, text: 'জাদুর স্প্রে ৫০০ টাকা', expectedAction: 'ask_clarification' },

  // ── Income & Sales ──
  { id: 47, text: 'সার্ভিসিং বাবদ ১ হাজার টাকা পেয়েছি', expectedAction: 'add_other_income', expectedAmount: 1000 },
  { id: 48, text: '২টা চার্জার ৭৫০ করে বিক্রি করেছি', expectedAction: 'add_sale', expectedAmount: 1500 },
];

for (const tc of BENGALI_SENTENCES) {
  test(`Sentence #${tc.id}: "${tc.text}" -> ${tc.expectedAction}`, () => {
    const ctx = makeCtx();
    const res = parseMultiLocal(tc.text, sampleDb, '2026-12-11', ctx);
    assert.equal(res.actions.length, 1);
    const act = res.actions[0];
    assert.equal(act.type, tc.expectedAction);

    if (act.type === 'add_expense') {
      if (tc.expectedPersonal !== undefined) {
        assert.equal(Boolean(act.personal), tc.expectedPersonal);
      }
      if (tc.expectedAmount !== undefined) {
        assert.equal(act.amount, tc.expectedAmount);
      }
    } else if (act.type === 'add_purchase') {
      if (tc.expectedQty !== undefined) assert.equal(act.qty, tc.expectedQty);
      if (tc.expectedUnitCost !== undefined) assert.equal(act.unitCost, tc.expectedUnitCost);
      if (tc.expectedAmount !== undefined) assert.equal(act.totalCost, tc.expectedAmount);
    } else if (act.type === 'add_other_income') {
      if (tc.expectedAmount !== undefined) assert.equal(act.amount, tc.expectedAmount);
    } else if (act.type === 'add_sale') {
      if (tc.expectedAmount !== undefined) assert.equal(act.total, tc.expectedAmount);
    } else if (act.type === 'ask_clarification') {
      assert.deepEqual(act.options, [...BUCKET_CLARIFY_OPTIONS]);
    }
  });
}

// ─── 5. Learning Override (user_item_rules) & Preview Bucket Switching ───────

test('Learning override: saved user_item_rules bypass ask and override catalog', () => {
  const learnedRules: UserItemRule[] = [
    {
      id: 'u_rule_1',
      uid: 'u1',
      normalizedItem: normalizeItemKey('ইঞ্জিন অয়েল'),
      displayName: 'ইঞ্জিন অয়েল',
      bucket: 'product',
    },
    {
      id: 'u_rule_2',
      uid: 'u1',
      normalizedItem: normalizeItemKey('চা পাতা'),
      displayName: 'চা পাতা',
      bucket: 'shop_expense',
      category: 'খাবার',
    },
  ];
  const ctx = makeCtx(learnedRules);

  const oilRes = parseMultiLocal('ইঞ্জিন অয়েল ২ লিটার ৯০০ টাকা কিনলাম', sampleDb, '2026-12-11', ctx);
  assert.equal(oilRes.actions.length, 1);
  assert.equal(oilRes.actions[0].type, 'add_purchase');

  const teaRes = parseMultiLocal('চা পাতা ২০০ টাকা কিনলাম', sampleDb, '2026-12-11', ctx);
  assert.equal(teaRes.actions.length, 1);
  assert.equal(teaRes.actions[0].type, 'add_expense');
  if (teaRes.actions[0].type === 'add_expense') {
    assert.equal(teaRes.actions[0].personal, false);
    assert.equal(teaRes.actions[0].category, 'খাবার');
  }
});

test('Preview 1-tap switcher: convertActionBucket converts seamlessly across all 3 buckets', () => {
  const purchaseAct = classifySpendingClause('৩টা ব্যাটারি ৪০০০ করে এনেছি', makeCtx()).action!;
  assert.equal(purchaseAct.type, 'add_purchase');

  const asShop = convertActionBucket(purchaseAct, 'shop_expense', sampleDb);
  assert.equal(asShop.type, 'add_expense');
  if (asShop.type === 'add_expense') {
    assert.equal(asShop.personal, false);
    assert.equal(asShop.amount, 12000);
  }

  const asPersonal = convertActionBucket(asShop, 'personal_expense', sampleDb);
  assert.equal(asPersonal.type, 'add_expense');
  if (asPersonal.type === 'add_expense') {
    assert.equal(asPersonal.personal, true);
    assert.equal(asPersonal.amount, 12000);
  }

  const backToProduct = convertActionBucket(asPersonal, 'product', sampleDb);
  assert.equal(backToProduct.type, 'add_purchase');
  if (backToProduct.type === 'add_purchase') {
    assert.equal(backToProduct.totalCost, 12000);
  }
});

test('Multi-clause: handles personal + shop + product purchase together cleanly', () => {
  const ctx = makeCtx();
  const res = parseMultiLocal(
    'বাজার করলাম ৫০০ এবং বিদ্যুৎ বিল ৮০০ এবং ৩টা ব্যাটারি ৪০০০ করে এনেছি',
    sampleDb,
    '2026-12-11',
    ctx,
  );
  assert.equal(res.actions.length, 3);
  assert.equal(res.actions[0].type, 'add_expense');
  assert.equal(res.actions[1].type, 'add_expense');
  assert.equal(res.actions[2].type, 'add_purchase');
  if (res.actions[0].type === 'add_expense') assert.equal(res.actions[0].personal, true);
  if (res.actions[1].type === 'add_expense') assert.equal(res.actions[1].personal, false);
});

test('Accounting: deductPersonalFromProfit toggles personal expense deduction accurately', () => {
  const withDeduct = computeAccountingPeriodSummary(sampleDb, '2026-12-11', '2026-12-11', {
    deductPersonalFromProfit: true,
  });
  assert.equal(withDeduct.shopExpense, 800);
  assert.equal(withDeduct.personalExpense, 500);
  assert.equal(withDeduct.totalExpense, 1300);
  assert.equal(withDeduct.netProfit, 700); // 2000 - (800 + 500)

  const withoutDeduct = computeAccountingPeriodSummary(sampleDb, '2026-12-11', '2026-12-11', {
    deductPersonalFromProfit: false,
  });
  assert.equal(withoutDeduct.shopExpense, 800);
  assert.equal(withoutDeduct.personalExpense, 500);
  assert.equal(withoutDeduct.totalExpense, 800);
  assert.equal(withoutDeduct.netProfit, 1200); // 2000 - 800
});
