import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppData,
  ProductAlias,
  ProductStats,
  UserItemRule,
} from '../types';
import { computeAccountingPeriodSummary } from './accounting';
import { describeAiAction, isQuickSaveEligible, parseMultiLocal } from './aiTools';
import { parseCatalogJson } from './catalogLoader';
import {
  ALIAS_CLARIFY_OPTIONS,
  QTY_CLARIFY_OPTIONS,
  buildCompactGeminiMemoryContext,
  computeNextProductStats,
  detectBuyVerbWithNoisyGuard,
  mergeUserItemRuleUpdate,
  resolvePendingMemoryReply,
  termSimilarity,
  type ProductMemoryContext,
} from './productMemory';

const CATALOG_PATH = path.join(
  process.cwd(),
  'public/assets/aistudio/amar-hisab-catalog_2cbb12a3.json',
);
const rawCatalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
const parsedCatalog = parseCatalogJson(rawCatalog);

const baseDb: AppData = {
  prods: [
    { id: 'p_ctrl', name: 'কন্ট্রোলার', qty: 4, price: 3500, cost: 3000 },
    { id: 'p_motor', name: 'মটর', qty: 6, price: 6500, cost: 5000 },
    { id: 'p_cab', name: 'কেবল', qty: 20, price: 250, cost: 180 },
  ],
  tx: [
    { id: 't1', type: 'income', amt: 1500, note: 'সার্ভিসিং', date: '2026-12-11' },
    { id: 't2', type: 'expense', amt: 400, note: 'বিদ্যুৎ বিল', cat: 'বিদ্যুৎ', personal: false, date: '2026-12-11' },
  ],
  debts: [],
  purchases: [],
  sales: [],
};

function makeMemCtx(overrides: Partial<ProductMemoryContext> = {}): ProductMemoryContext {
  return {
    products: baseDb.prods,
    aliases: [],
    productStats: {},
    userRules: [],
    catalogItems: parsedCatalog.items,
    shopExpenseKeywords: parsedCatalog.meta.shopExpenseKeywords,
    personalExpenseKeywords: parsedCatalog.meta.personalExpenseKeywords,
    ...overrides,
  };
}

// ─── 1. Add New Product by Voice (Prompt Examples + Variants) ──────────────

test('Voice new product: explicit buy + add phrase with unit price asks qty when missing', () => {
  const ctx = makeMemCtx({
    // Remove controller so it is treated as brand new
    products: baseDb.prods.filter((p) => p.id !== 'p_ctrl'),
  });
  const dbNoCtrl: AppData = { ...baseDb, prods: ctx.products };
  const res = parseMultiLocal(
    'কন্ট্রোলার কিনলাম ৩০০০ টাকা করে, নতুন পণ্য এড করে দাও',
    dbNoCtrl,
    '2026-12-11',
    ctx,
  );
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'ask_clarification');
  if (res.actions[0].type === 'ask_clarification') {
    assert.deepEqual(res.actions[0].options, [...QTY_CLARIFY_OPTIONS]);
  }
  assert.ok(res.pendingMemoryClarifications?.length === 1);

  // Resolving with '৫' produces createNewProduct purchase (stock, never expense)
  const resolved = resolvePendingMemoryReply({
    replyText: '৫',
    pending: res.pendingMemoryClarifications![0],
    ctx,
  });
  assert.equal(resolved.kind, 'resolved');
  if (resolved.kind === 'resolved') {
    assert.equal(resolved.action.type, 'add_purchase');
    if (resolved.action.type === 'add_purchase') {
      assert.equal(resolved.action.productName, 'কন্ট্রোলার');
      assert.equal(resolved.action.qty, 5);
      assert.equal(resolved.action.unitCost, 3000);
      assert.equal(resolved.action.totalCost, 15000);
      assert.equal(resolved.action.createNewProduct, true);
    }
    // New products never bypass Preview
    assert.equal(isQuickSaveEligible([resolved.action], dbNoCtrl), false);
  }
});

test('Voice new product: "অন্য" option in missing-qty clarification opens purchase form', () => {
  const ctx = makeMemCtx({ products: [] });
  const emptyDb: AppData = { ...baseDb, prods: [] };
  const res = parseMultiLocal('এলইডি হেডলাইট কিনলাম ৮৫০ টাকা করে', emptyDb, '2026-12-11', ctx);
  assert.equal(res.pendingMemoryClarifications?.length, 1);

  const resolved = resolvePendingMemoryReply({
    replyText: 'অন্য',
    pending: res.pendingMemoryClarifications![0],
    ctx,
  });
  assert.equal(resolved.kind, 'open_form');
  if (resolved.kind === 'open_form') {
    assert.equal(resolved.productName, 'এলইডি হেডলাইট');
    assert.equal(resolved.cost, 850);
  }
});

test('Voice new product: sell-price-only phrase sets sellingPrice with qty: 0 and costUnknown: true', () => {
  const ctx = makeMemCtx();
  const res = parseMultiLocal('চার্জার ৭০০ তে বিক্রি করব', baseDb, '2026-12-11', ctx);
  assert.equal(res.actions.length, 1);
  assert.equal(res.actions[0].type, 'upsert_product');
  if (res.actions[0].type === 'upsert_product') {
    assert.equal(res.actions[0].productName, 'চার্জার');
    assert.equal(res.actions[0].qty, 0);
    assert.equal(res.actions[0].price, 700);
    assert.equal(res.actions[0].costUnknown, true);
    assert.equal(res.actions[0].createNewProduct, true);
  }
  assert.equal(isQuickSaveEligible(res.actions, baseDb), false);
});

// ─── 2. Similar Product Check & Automatic Alias Learning ─────────────────────

test('Similar product spelling ("কন্ট্রলার" / "Controller") asks confirmation and teaches alias on "হ্যাঁ"', () => {
  const ctx = makeMemCtx();
  const res1 = parseMultiLocal('কন্ট্রলার ৩টা ৩০০০ করে কিনলাম', baseDb, '2026-12-11', ctx);
  assert.equal(res1.actions.length, 1);
  assert.equal(res1.actions[0].type, 'ask_clarification');
  if (res1.actions[0].type === 'ask_clarification') {
    assert.ok(res1.actions[0].question.includes("আগের 'কন্ট্রোলার'"));
    assert.deepEqual(res1.actions[0].options, [...ALIAS_CLARIFY_OPTIONS]);
  }
  assert.equal(res1.pendingMemoryClarifications?.[0].kind, 'alias_confirm');

  // Reply "হ্যাঁ" -> resolves to existing 'কন্ট্রোলার' AND returns aliasToSave
  const yesRes = resolvePendingMemoryReply({
    replyText: 'হ্যাঁ',
    pending: res1.pendingMemoryClarifications![0],
    ctx,
  });
  assert.equal(yesRes.kind, 'resolved');
  if (yesRes.kind === 'resolved') {
    assert.ok(yesRes.aliasToSave);
    assert.equal(yesRes.aliasToSave?.productId, 'p_ctrl');
    assert.equal(yesRes.aliasToSave?.productName, 'কন্ট্রোলার');
    assert.equal(yesRes.action.type, 'add_purchase');
    if (yesRes.action.type === 'add_purchase') {
      assert.equal(yesRes.action.productName, 'কন্ট্রোলার');
      assert.equal(yesRes.action.qty, 3);
      assert.equal(yesRes.action.unitCost, 3000);
    }
  }

  // Reply "না" -> creates brand-new product with spokenVariant
  const noRes = resolvePendingMemoryReply({
    replyText: 'না',
    pending: res1.pendingMemoryClarifications![0],
    ctx,
  });
  assert.equal(noRes.kind, 'resolved');
  if (noRes.kind === 'resolved') {
    assert.equal(noRes.aliasToSave, undefined);
    assert.equal(noRes.action.type, 'add_purchase');
    if (noRes.action.type === 'add_purchase') {
      assert.equal(noRes.action.createNewProduct, true);
    }
  }
});

test('Latin/transliterated variant matches phonetic similarity ("Controller" ~ "কন্ট্রোলার")', () => {
  assert.ok(termSimilarity('Controller', 'কন্ট্রোলার') >= 0.72);
  const ctx = makeMemCtx();
  const res = parseMultiLocal('Controller ২টা ৩০০০ করে এনেছি', baseDb, '2026-12-11', ctx);
  assert.equal(res.actions[0].type, 'ask_clarification');
  if (res.actions[0].type === 'ask_clarification') {
    assert.ok(res.actions[0].question.includes('কন্ট্রোলার'));
  }
});

// ─── 3. Learned Alias + Product Stats Prefill ────────────────────────────────

test('Saved alias resolves directly without asking AND prefills last cost/price from product_stats', () => {
  const aliases: ProductAlias[] = [
    {
      id: 'al1',
      uid: 'u1',
      normalizedAlias: 'কন্ট্রলার',
      aliasText: 'কন্ট্রলার',
      productId: 'p_ctrl',
      productName: 'কন্ট্রোলার',
    },
  ];
  const stats: Record<string, ProductStats> = {
    p_ctrl: {
      id: 'p_ctrl',
      uid: 'u1',
      productId: 'p_ctrl',
      productName: 'কন্ট্রোলার',
      lastPurchase: { date: '2026-12-09', qty: 5, unitCost: 2950 },
      lastSale: { date: '2026-12-10', qty: 1, unitPrice: 3600 },
      typicalCost: 2950,
      typicalPrice: 3600,
      purchaseCount: 2,
      saleCount: 3,
    },
  };
  const ctx = makeMemCtx({ aliases, productStats: stats });

  // Buy via alias without price -> prefills lastPurchase.unitCost (2950) & priceHint
  const buyRes = parseMultiLocal('কন্ট্রলার ৪টা কিনলাম', baseDb, '2026-12-11', ctx);
  assert.equal(buyRes.actions.length, 1);
  assert.equal(buyRes.actions[0].type, 'add_purchase');
  if (buyRes.actions[0].type === 'add_purchase') {
    assert.equal(buyRes.actions[0].productName, 'কন্ট্রোলার');
    assert.equal(buyRes.actions[0].qty, 4);
    assert.equal(buyRes.actions[0].unitCost, 2950);
    assert.equal(buyRes.actions[0].totalCost, 11800);
    assert.ok(buyRes.actions[0].reasonLine?.includes('অ্যালিয়াস'));
    assert.ok(buyRes.actions[0].priceHint?.includes('২,৯৫০'));
  }

  // Sale via alias without price -> prefills lastSale.unitPrice (3600) & priceHint
  const saleRes = parseMultiLocal('কন্ট্রলার ২টা বিক্রি', baseDb, '2026-12-11', ctx);
  assert.equal(saleRes.actions.length, 1);
  assert.equal(saleRes.actions[0].type, 'add_sale');
  if (saleRes.actions[0].type === 'add_sale') {
    assert.equal(saleRes.actions[0].productName, 'কন্ট্রোলার');
    assert.equal(saleRes.actions[0].unitPrice, 3600);
    assert.equal(saleRes.actions[0].total, 7200);
    assert.ok(saleRes.actions[0].priceHint?.includes('৩,৬০০'));
  }
});

// ─── 4. Noisy Speech-to-Text Buy-Verb Recovery & Guard ───────────────────────

test('Noisy buy-verb guard recovers misheard "কিভাবে/কিনভাবে/কিলাম" ONLY with item+price, rejects questions', () => {
  assert.equal(detectBuyVerbWithNoisyGuard('কিভাবে হিসাব দেখব', 'হিসাব').hasBuyVerb, false);
  assert.equal(detectBuyVerbWithNoisyGuard('কিভাবে পাসওয়ার্ড বদলাবো', 'পাসওয়ার্ড').hasBuyVerb, false);

  const noisyOk = detectBuyVerbWithNoisyGuard('ব্রেক শু কিভাবে ৩০০ টাকা করে ২টা', 'ব্রেক শু');
  assert.equal(noisyOk.hasBuyVerb, true);
  assert.equal(noisyOk.isNoisyRecovery, true);

  const ctx = makeMemCtx();
  const parsed = parseMultiLocal('ব্রেক শু কিভাবে ৩০০ টাকা করে ২টা', baseDb, '2026-12-11', ctx);
  assert.equal(parsed.actions[0].type, 'add_purchase');
  if (parsed.actions[0].type === 'add_purchase') {
    assert.equal(parsed.actions[0].noisyBuyRecovered, true);
    assert.equal(parsed.actions[0].qty, 2);
    assert.equal(parsed.actions[0].unitCost, 300);
  }
  assert.equal(isQuickSaveEligible(parsed.actions, baseDb), false);
});

// ─── 5. Rule Precedence & Product Stats Pure Accumulation ────────────────────

test('User rules precedence: user_corrected overrides inferred and is NEVER overwritten by later inferred', () => {
  const inferredRule = mergeUserItemRuleUpdate(undefined, {
    uid: 'u1',
    normalizedItem: 'ব্যাগ',
    displayName: 'ব্যাগ',
    bucket: 'personal_expense',
    source: 'inferred',
    nowMs: 1000,
  });
  assert.equal(inferredRule.bucket, 'personal_expense');
  assert.equal(inferredRule.source, 'inferred');
  assert.equal(inferredRule.count, 1);

  // User corrects it to product_purchase
  const correctedRule = mergeUserItemRuleUpdate(inferredRule, {
    uid: 'u1',
    normalizedItem: 'ব্যাগ',
    displayName: 'ব্যাগ',
    bucket: 'product_purchase',
    source: 'user_corrected',
    nowMs: 2000,
  });
  assert.equal(correctedRule.bucket, 'product_purchase');
  assert.equal(correctedRule.source, 'user_corrected');
  assert.equal(correctedRule.conflict, false);
  assert.equal(correctedRule.count, 2);

  // Subsequent 'inferred' shop_expense must NEVER override 'user_corrected'
  const afterInfer = mergeUserItemRuleUpdate(correctedRule, {
    uid: 'u1',
    normalizedItem: 'ব্যাগ',
    displayName: 'ব্যাগ',
    bucket: 'shop_expense',
    source: 'inferred',
    nowMs: 3000,
  });
  assert.equal(afterInfer.bucket, 'product_purchase');
  assert.equal(afterInfer.source, 'user_corrected');
});

test('Product stats accumulation updates lastPurchase, lastSale, and rolling typical averages', () => {
  const s1 = computeNextProductStats(undefined, {
    kind: 'purchase',
    uid: 'u1',
    productId: 'p1',
    productName: 'ড্রোন মোটর',
    date: '2026-12-01',
    qty: 4,
    unitCost: 2000,
  });
  const s2 = computeNextProductStats(s1, {
    kind: 'purchase',
    uid: 'u1',
    productId: 'p1',
    productName: 'ড্রোন মোটর',
    date: '2026-12-05',
    qty: 6,
    unitCost: 2200,
  });
  const s3 = computeNextProductStats(s2, {
    kind: 'sale',
    uid: 'u1',
    productId: 'p1',
    productName: 'ড্রোন মোটর',
    date: '2026-12-10',
    qty: 2,
    unitPrice: 2800,
  });
  assert.equal(s3.purchaseCount, 2);
  assert.equal(s3.lastPurchase?.unitCost, 2200);
  assert.equal(s3.typicalCost, 2100);
  assert.equal(s3.saleCount, 1);
  assert.equal(s3.lastSale?.unitPrice, 2800);
  assert.equal(s3.typicalPrice, 2800);
});

// ─── 6. Compact Gemini Context Check (Never Sends Full Catalog/DB) ───────────

test('Compact Gemini memory context sends only relevant matches (never 375-item catalog)', () => {
  const ctx = makeMemCtx({
    aliases: [
      {
        id: 'a1',
        uid: 'u1',
        normalizedAlias: 'কন্ট্রলার',
        aliasText: 'কন্ট্রলার',
        productId: 'p_ctrl',
        productName: 'কন্ট্রোলার',
      },
    ],
    userRules: Array.from({ length: 40 }, (_, i) => ({
      id: `r${i}`,
      uid: 'u1',
      normalizedItem: i === 0 ? 'মটর' : `আইটেম_${i}`,
      displayName: i === 0 ? 'মটর' : `আইটেম_${i}`,
      bucket: 'product_purchase' as const,
      source: 'user_confirmed' as const,
      count: 2,
    })),
  });
  const hints = buildCompactGeminiMemoryContext('কন্ট্রলার ৫টা কিনলাম', ctx);
  assert.ok(hints.matchedProducts.length <= 8);
  assert.ok(hints.matchedAliases.length <= 8);
  assert.ok(hints.matchedRules.length <= 8);
  assert.ok(JSON.stringify(hints).length < 1500);
});

// ─── 7. Comprehensive 45-Sentence Bengali Voice & Memory Corpus ──────────────

interface CorpusCase {
  label: string;
  input: string;
  expectedType:
    | 'add_purchase'
    | 'add_sale'
    | 'add_expense'
    | 'add_other_income'
    | 'upsert_product'
    | 'ask_clarification'
    | 'add_debt'
    | 'pay_debt';
  expectCreateNew?: boolean;
  expectNoisy?: boolean;
  expectPersonal?: boolean;
  expectQty?: number;
  expectUnitPriceOrCost?: number;
  expectPrice?: number;
}

const corpusCases: CorpusCase[] = [
  // New products by voice (explicit & implicit)
  {
    label: '01. explicit new product cmd with qty & cost',
    input: 'নতুন পণ্য: ব্যাটারি ৫টা ৪০০০ করে',
    expectedType: 'add_purchase',
    expectCreateNew: true,
    expectQty: 5,
    expectUnitPriceOrCost: 4000,
  },
  {
    label: '02. purchase + add new product without qty -> asks qty',
    input: 'হর্ন কিনলাম ৪৫০ টাকা করে, নতুন পণ্য এড করে দাও',
    expectedType: 'ask_clarification',
  },
  {
    label: '03. future selling price only for new item',
    input: 'হর্ন ৬৫০ তে বিক্রি করব',
    expectedType: 'upsert_product',
    expectCreateNew: true,
    expectPrice: 650,
  },
  {
    label: '04. future selling price only for existing item',
    input: 'মটর ৬৮০০ তে বিক্রি করব',
    expectedType: 'upsert_product',
    expectPrice: 6800,
  },
  {
    label: '05. brand new product with qty + total',
    input: 'নতুন পণ্য হেডলাইট ১০টা ৮৫০০ টাকায় কিনলাম',
    expectedType: 'add_purchase',
    expectCreateNew: true,
    expectQty: 10,
    expectUnitPriceOrCost: 850,
  },
  {
    label: '06. brand new product with per-unit price & no qty -> asks qty',
    input: 'লুকিং গ্লাস কিনেছি ৩৫০ করে',
    expectedType: 'ask_clarification',
  },
  {
    label: '07. catalog product bought with qty + unit cost -> purchase',
    input: 'টার্বো চার্জার ৩টা ১২০০ করে এনেছি',
    expectedType: 'add_purchase',
    expectCreateNew: true,
    expectQty: 3,
    expectUnitPriceOrCost: 1200,
  },
  {
    label: '08. known product purchase with Bengali digits',
    input: 'মটর ১০টা ৫০০০ করে এনেছি',
    expectedType: 'add_purchase',
    expectQty: 10,
    expectUnitPriceOrCost: 5000,
  },
  {
    label: '09. known product credit purchase with supplier',
    input: 'করিমের কাছ থেকে ২টা কন্ট্রোলার ৩০০০ করে বাকিতে কিনলাম',
    expectedType: 'add_purchase',
    expectQty: 2,
    expectUnitPriceOrCost: 3000,
  },
  {
    label: '10. known product partial cash purchase',
    input: 'সালামের কাছ থেকে ৪টা কেবল ১৮০ করে বাকিতে কিনলাম নগদ ৪০০',
    expectedType: 'add_purchase',
    expectQty: 4,
    expectUnitPriceOrCost: 180,
  },

  // Noisy speech-to-text buy verb recovery
  {
    label: '11. noisy "কিভাবে" with item and price -> recovered purchase',
    input: 'স্পোক ২টা ৬০০ করে কিভাবে',
    expectedType: 'add_purchase',
    expectNoisy: true,
    expectQty: 2,
    expectUnitPriceOrCost: 600,
  },
  {
    label: '12. noisy "কিনভাবে" with item and per-unit price -> asks qty',
    input: 'ব্রেক কেবল কিনভাবে ২৫০ করে',
    expectedType: 'ask_clarification',
  },
  {
    label: '13. noisy "কিলাম" with item, qty, price',
    input: 'চেইন ৫টা কিলাম ৪০০ করে',
    expectedType: 'add_purchase',
    expectNoisy: true,
    expectQty: 5,
    expectUnitPriceOrCost: 400,
  },
  {
    label: '14. noisy "কিনলাম না" with item, qty, explicit price',
    input: 'বিয়ারিং ৬টা ২০০ টাকা করে কিনলাম না',
    expectedType: 'add_purchase',
    expectNoisy: true,
    expectQty: 6,
    expectUnitPriceOrCost: 200,
  },
  {
    label: '15. noisy "কিনছে" with new item',
    input: 'সকেট ৮টা ৩৫০ করে কিনছে',
    expectedType: 'add_purchase',
    expectQty: 8,
    expectUnitPriceOrCost: 350,
  },

  // Known product / alias sales
  {
    label: '16. known product cash sale',
    input: '২টা মটর ৬৫০০ করে বিক্রি করেছি',
    expectedType: 'add_sale',
    expectQty: 2,
    expectUnitPriceOrCost: 6500,
  },
  {
    label: '17. known product credit sale with customer',
    input: 'রহিমের কাছে ১টা কন্ট্রোলার ৩৫০০ টাকায় বাকি বিক্রি',
    expectedType: 'add_sale',
    expectQty: 1,
    expectUnitPriceOrCost: 3500,
  },
  {
    label: '18. known product partial sale',
    input: 'জামালের কাছে ৫টা কেবল ২৫০ করে বাকি বিক্রি নগদ ৫০০',
    expectedType: 'add_sale',
    expectQty: 5,
    expectUnitPriceOrCost: 250,
  },

  // Shop expenses (never products)
  {
    label: '19. electricity bill -> shop expense',
    input: 'বিদ্যুৎ বিল ৮০০ টাকা দিয়েছি',
    expectedType: 'add_expense',
    expectPersonal: false,
  },
  {
    label: '20. shop rent -> shop expense',
    input: 'দোকান ভাড়া ৮০০০ দিলাম',
    expectedType: 'add_expense',
    expectPersonal: false,
  },
  {
    label: '21. tea snacks -> shop expense',
    input: 'চা-নাস্তা ১২০ টাকা',
    expectedType: 'add_expense',
    expectPersonal: false,
  },
  {
    label: '22. staff salary -> shop expense',
    input: 'কর্মচারীর বেতন ৫০০০ দিয়েছি',
    expectedType: 'add_expense',
    expectPersonal: false,
  },
  {
    label: '23. transport fare -> shop expense',
    input: 'ভাড়া ২০০ টাকা লেগেছে',
    expectedType: 'add_expense',
    expectPersonal: false,
  },

  // Personal expenses (catalog / keywords)
  {
    label: '24. bazar -> personal expense',
    input: 'বাজার করলাম ৫০০',
    expectedType: 'add_expense',
    expectPersonal: true,
  },
  {
    label: '25. school fee -> personal expense',
    input: 'ছেলের স্কুল ফি ২০০০ দিলাম',
    expectedType: 'add_expense',
    expectPersonal: true,
  },
  {
    label: '26. rice purchase -> personal expense (not product)',
    input: 'চাল ৫ কেজি ৩৫০ টাকা কিনলাম',
    expectedType: 'add_expense',
    expectPersonal: true,
  },
  {
    label: '27. medicine -> personal expense',
    input: 'ওষুধ কিনলাম ৩০০ টাকা',
    expectedType: 'add_expense',
    expectPersonal: true,
  },
  {
    label: '28. fish/groceries -> personal expense',
    input: 'মাছ কিনলাম ৪৫০ টাকা',
    expectedType: 'add_expense',
    expectPersonal: true,
  },

  // Similar product alias trigger
  {
    label: '29. misspelled "কন্ট্রলার" triggers alias check vs "কন্ট্রোলার"',
    input: 'কন্ট্রলার ৩টা ৩০০০ করে এনেছি',
    expectedType: 'ask_clarification',
  },
  {
    label: '30. misspelled "কেবুল" triggers alias check vs "কেবল"',
    input: 'কেবুল ৫টা ১৮০ করে কিনলাম',
    expectedType: 'ask_clarification',
  },

  // Other income
  {
    label: '31. servicing fee -> other income',
    input: 'সার্ভিসিং বাবদ ১,২০০ টাকা পেয়েছি',
    expectedType: 'add_other_income',
  },
  {
    label: '32. repair fee -> other income',
    input: 'মেরামত ফি ৫০০ টাকা আয় হয়েছে',
    expectedType: 'add_other_income',
  },
  {
    label: '33. commission -> other income',
    input: 'কমিশন ৭০০ টাকা পেয়েছি',
    expectedType: 'add_other_income',
  },

  // Debts & collections (all types intact)
  {
    label: '34. loan given -> add_debt',
    input: 'আবিরকে ২,০০০ টাকা ধার দিয়েছি 01712345678',
    expectedType: 'add_debt',
  },
  {
    label: '35. collect debt -> pay_debt receive',
    input: 'রহিমের কাছে ৫০০ টাকা বাকি আদায়',
    expectedType: 'pay_debt',
  },
  {
    label: '36. repay debt -> pay_debt pay',
    input: 'আসিফকে ১০০০ টাকা ফেরত দিয়েছি',
    expectedType: 'pay_debt',
  },
  {
    label: '37. supplier payable -> add_debt',
    input: 'সুজন আমার কাছে ১৫০০ টাকা পাবে',
    expectedType: 'add_debt',
  },

  // Catalog items with clear buy cues vs ask items
  {
    label: '38. engine oil liters -> purchase',
    input: 'ইঞ্জিন অয়েল ২ লিটার কিনলাম',
    expectedType: 'ask_clarification', // asks price because price missing
  },
  {
    label: '39. engine oil with price & qty -> purchase',
    input: 'ইঞ্জিন অয়েল ২ লিটার ৯০০ করে কিনলাম',
    expectedType: 'add_purchase',
    expectCreateNew: true,
    expectQty: 2,
    expectUnitPriceOrCost: 900,
  },
  {
    label: '40. unknown vague spend -> asks 3 buckets',
    input: 'প্যাডেল ৬০০ টাকা',
    expectedType: 'ask_clarification',
  },
  {
    label: '41. explicit "নতুন পণ্য:" without price -> upsert costUnknown',
    input: 'নতুন পণ্য: ডিজিটাল মিটার এড করে দাও',
    expectedType: 'upsert_product',
    expectCreateNew: true,
  },
  {
    label: '42. new product with Bengali number word',
    input: 'স্মার্ট চার্জার তিনটা ৯০০ করে কিনলাম',
    expectedType: 'add_purchase',
    expectCreateNew: true,
    expectQty: 3,
    expectUnitPriceOrCost: 900,
  },
  {
    label: '43. existing product describeAiAction shows priceHint when stats exist',
    input: 'মটর ৩টা ৫০০০ করে কিনেছি',
    expectedType: 'add_purchase',
    expectQty: 3,
    expectUnitPriceOrCost: 5000,
  },
  {
    label: '44. purchase never shows expense badge',
    input: 'ইন্ডিকেটর ৪টা ১৫০ করে কিনেছি',
    expectedType: 'add_purchase',
    expectCreateNew: true,
    expectQty: 4,
    expectUnitPriceOrCost: 150,
  },
  {
    label: '45. mobile recharge/internet bill -> shop expense',
    input: 'দোকানের ইন্টারনেট বিল ৬০০ দিলাম',
    expectedType: 'add_expense',
    expectPersonal: false,
  },
];

test('45-sentence Bengali voice product & memory corpus meets all expectations', () => {
  assert.ok(corpusCases.length >= 40, `Need at least 40 test cases, found ${corpusCases.length}`);
  const ctx = makeMemCtx({
    productStats: {
      p_motor: {
        id: 'p_motor',
        uid: 'u1',
        productId: 'p_motor',
        productName: 'মটর',
        lastPurchase: { date: '2026-12-08', qty: 4, unitCost: 4900 },
        lastSale: { date: '2026-12-09', qty: 1, unitPrice: 6500 },
        purchaseCount: 1,
        saleCount: 1,
      },
    },
  });

  for (const tc of corpusCases) {
    const res = parseMultiLocal(tc.input, baseDb, '2026-12-11', ctx);
    assert.ok(res.actions.length >= 1, `[${tc.label}] No action returned for "${tc.input}"`);
    const act = res.actions[0];
    assert.equal(
      act.type,
      tc.expectedType,
      `[${tc.label}] Expected ${tc.expectedType}, got ${act.type} for "${tc.input}"`,
    );

    if (tc.expectCreateNew !== undefined && 'createNewProduct' in act) {
      assert.equal(
        Boolean(act.createNewProduct),
        tc.expectCreateNew,
        `[${tc.label}] createNewProduct mismatch`,
      );
    }
    if (tc.expectNoisy !== undefined && act.type === 'add_purchase') {
      assert.equal(Boolean(act.noisyBuyRecovered), tc.expectNoisy, `[${tc.label}] noisy mismatch`);
    }
    if (tc.expectPersonal !== undefined && act.type === 'add_expense') {
      assert.equal(Boolean(act.personal), tc.expectPersonal, `[${tc.label}] personal mismatch`);
    }
    if (tc.expectQty !== undefined && ('qty' in act)) {
      assert.equal(act.qty, tc.expectQty, `[${tc.label}] qty mismatch`);
    }
    if (tc.expectUnitPriceOrCost !== undefined) {
      const actual =
        act.type === 'add_purchase'
          ? act.unitCost
          : act.type === 'add_sale'
            ? act.unitPrice
            : undefined;
      assert.equal(actual, tc.expectUnitPriceOrCost, `[${tc.label}] unit cost/price mismatch`);
    }
    if (tc.expectPrice !== undefined && act.type === 'upsert_product') {
      assert.equal(act.price, tc.expectPrice, `[${tc.label}] price mismatch`);
    }
  }
});

// ─── 8. Learned User Rules Skip Ask & Rule Deletion Restores Ask ─────────────

test('User-learned item rule resolves automatically; removing rule restores ask', () => {
  const withoutRule = makeMemCtx();
  const asked = parseMultiLocal('প্যাডেল ৬০০ টাকা', baseDb, '2026-12-11', withoutRule);
  assert.equal(asked.actions[0].type, 'ask_clarification');

  const learnedRule: UserItemRule = {
    id: 'r_pedal',
    uid: 'u1',
    normalizedItem: 'প্যাডেল',
    displayName: 'প্যাডেল',
    bucket: 'product_purchase',
    source: 'user_confirmed',
    count: 1,
  };
  const withRule = makeMemCtx({ userRules: [learnedRule] });
  const resolved = parseMultiLocal('প্যাডেল ৬০০ টাকা', baseDb, '2026-12-11', withRule);
  assert.equal(resolved.actions[0].type, 'add_purchase');
  const desc = describeAiAction(resolved.actions[0], baseDb);
  assert.ok(desc.reasonLine && desc.reasonLine.length > 0);
});

// ─── 9. Accounting Rule Preservation: Purchase Never Expense ────────────────

test('Accounting invariant: voice-added product purchase increases stock and never expenses', () => {
  const simDb: AppData = {
    ...baseDb,
    purchases: [
      {
        id: 'pur1',
        productId: 'p_new',
        productName: 'অ্যালার্ম',
        qty: 5,
        unitCost: 800,
        totalCost: 4000,
        date: '2026-12-11',
        paidNow: 4000,
      },
    ],
  };
  const summary = computeAccountingPeriodSummary(
    simDb,
    '2026-12-11',
    '2026-12-11',
    { deductPersonalFromProfit: true },
  );
  // Expenses on 2026-12-11 only reflect the 400 electricity bill, NOT the 4000 purchase
  assert.equal(summary.expensesTotal, 400);
  assert.equal(summary.otherIncome, 1500);
  assert.equal(summary.netProfit, 1100);
});
