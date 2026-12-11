import { z } from 'zod';
import type {
  AppData,
  DebtType,
  ExpenseCategory,
  FormDraft,
  PendingBucketClarification,
  PendingMemoryClarification,
  Product,
  ProductAlias,
  ProductStats,
  SpendBucket,
} from '../types';
import {
  computePurchaseCosts,
  computeSaleCogsSnapshot,
  DEBT_TYPE_LABELS,
  getEffectiveDebtType,
  normalizePersonKey,
  planDebtPayment,
  round2,
} from './accounting';
import { bn, day, money, tb } from './bengali';
import {
  BUCKET_META,
  classifySpendingClause,
  convertActionBucket,
  normalizeItemKey,
  type BucketClassifierContext,
} from './bucketClassifier';
import { guessExpenseCategory, RUNNING_EXPENSE_CATEGORIES } from './categories';
import {
  parseVoiceProductAndMemory,
  type ProductMemoryContext,
} from './productMemory';

export { convertActionBucket, type BucketClassifierContext, type ProductMemoryContext };

// ─── Bengali STT Normalization ───────────────────────────────────────────────

const WORD_UNITS: Record<string, number> = {
  শূন্য: 0,
  এক: 1,
  একে: 1,
  দুই: 2,
  দু: 2,
  তিন: 3,
  চার: 4,
  পাঁচ: 5,
  পাচ: 5,
  ছয়: 6,
  ছয়: 6,
  সাত: 7,
  আট: 8,
  নয়: 9,
  নয়: 9,
  দশ: 10,
  এগারো: 11,
  এগার: 11,
  বারো: 12,
  তেরো: 13,
  তের: 13,
  চৌদ্দ: 14,
  পনেরো: 15,
  পনের: 15,
  ষোল: 16,
  ষোলো: 16,
  সতেরো: 17,
  সতের: 17,
  আঠারো: 18,
  আঠার: 18,
  উনিশ: 19,
  বিশ: 20,
  কুড়ি: 20,
  একুশ: 21,
  বাইশ: 22,
  তেইশ: 23,
  চব্বিশ: 24,
  পঁচিশ: 25,
  পচিশ: 25,
  ছাব্বিশ: 26,
  সাতাশ: 27,
  আঠাশ: 28,
  ঊনত্রিশ: 29,
  ত্রিশ: 30,
  পঁয়ত্রিশ: 35,
  পয়ত্রিশ: 35,
  চল্লিশ: 40,
  পঁয়তাল্লিশ: 45,
  পয়তাল্লিশ: 45,
  পঞ্চাশ: 50,
  পঞ্চাশটা: 50,
  ষাট: 60,
  সত্তর: 70,
  পঁচাত্তর: 75,
  আশি: 80,
  নব্বই: 90,
};

const STT_CORRECTIONS: Array<[RegExp, string]> = [
  [/বিক্রী|বিকিরি|বিকরী/g, 'বিক্রি'],
  [/বেঁচি|বেঁচেছি|বেচসি|বেচছি|বেচেসি/g, 'বেচেছি'],
  [/কিনছি|কিনসি|কিনেসি|কিনলাম|কিনল/g, 'কিনেছি'],
  [/দিছি|দিসি|দিয়েসি|দিয়েছি/g, 'দিয়েছি'],
  [/পাইছি|পাইসি|পাইলাম|পেয়েসি|পেয়েছি/g, 'পেয়েছি'],
  [/নিছি|নিসি|নিসী|নিয়েসি|নিয়েছি/g, 'নিয়েছি'],
  [/পাইবো|পাওবো|পাবো|পাব|পাওনা/g, '$&'], // preserved
  [/বিদুৎ|বিদ্যুত|কারেন|কারেন্ট/g, 'বিদ্যুৎ'],
  [/ভারা/g, 'ভাড়া'],
  [/নাসতা|নাস্তার|নাসতার/g, 'নাস্তা'],
  [/সাভিসিং|সারভিসিং|সার্ভিসিন/g, 'সার্ভিসিং'],
  [/কস্টোমার|কাস্টোমার|কাসটমার/g, 'কাস্টমার'],
  [/সাপলায়ার|সাপ্লাইয়ার/g, 'সাপ্লায়ার'],
  [/বাকিতে|বাকী|বাকীতে/g, 'বাকি'],
  [/হাজর|হাজারে/g, 'হাজার'],
  [/শো|শত/g, 'শো'],
];

const BN_NUM_WORD_KEYS = Object.keys(WORD_UNITS).sort((a, b) => b.length - a.length);
const NUM_WORD_GROUP = BN_NUM_WORD_KEYS.join('|');

function resolveSmallWordOrDigit(tok: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(tok)) return Number(tok);
  if (tok in WORD_UNITS) return WORD_UNITS[tok];
  return null;
}

/**
 * Normalizes noisy Bengali voice transcripts and spoken numbers into clean digits + canonical words.
 */
export function normalizeBengaliStt(raw: string): string {
  let t = bn(String(raw || ''))
    .normalize('NFC')
    .replace(/[\u200c\u200d]/g, '')
    .replace(/৳\s*/g, '৳')
    .replace(/[,।]+/g, ' , ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!t) return '';

  // Common STT misspellings/homophones (keep phone numbers intact)
  t = t
    .replace(/বিক্রী|বিকিরি|বিকরী/g, 'বিক্রি')
    .replace(/বেঁচি|বেঁচেছি|বেচসি|বেচছি|বেচেসি/g, 'বেচেছি')
    .replace(/কিনছি|কিনসি|কিনেসি/g, 'কিনেছি')
    .replace(/দিছি|দিসি|দিয়েসি/g, 'দিয়েছি')
    .replace(/পাইছি|পাইসি|পেয়েসি/g, 'পেয়েছি')
    .replace(/নিছি|নিসি|নিসী|নিয়েসি/g, 'নিয়েছি')
    .replace(/পাইবো|পাওবো/g, 'পাবো')
    .replace(/বিদুৎ|বিদ্যুত|কারেন্ট/g, 'বিদ্যুৎ')
    .replace(/দোকান\s*ভারা|বাড়ি\s*ভারা|ভারা(?=\s|$)/g, (m) => m.replace('ভারা', 'ভাড়া'))
    .replace(/নাসতা/g, 'নাস্তা')
    .replace(/সাভিসিং|সারভিসিং|সার্ভিসিন/g, 'সার্ভিসিং')
    .replace(/কস্টোমার|কাস্টোমার|কাসটমার/g, 'কাস্টমার')
    .replace(/সাপলায়ার|সাপ্লাইয়ার/g, 'সাপ্লায়ার')
    .replace(/বাকীতে|বাকী/g, 'বাকি')
    .replace(/ব্যটারি|ব্যাটারী|বেটারি/g, 'ব্যাটারি')
    .replace(/ওষুদ|অসুধ|ঔষধ|ওশুধ/g, 'ওষুধ')
    .replace(/ইন্জিন|এনজিন/g, 'ইঞ্জিন')
    .replace(/অয়েল/g, 'অয়েল')
    .replace(/নাশতা/g, 'নাস্তা');

  // Spoken fractional multipliers: দেড় / আড়াই / সাড়ে
  t = t
    .replace(/দেড়\s*(?:লাখ|লক্ষ)/g, '150000')
    .replace(/আড়াই\s*(?:লাখ|লক্ষ)/g, '250000')
    .replace(/দেড়\s*হাজার/g, '1500')
    .replace(/আড়াই\s*হাজার/g, '2500')
    .replace(/দেড়\s*(?:শো|শত|শ)(?=\s|$|[টাটিপিস])/g, '150')
    .replace(/আড়াই\s*(?:শো|শত|শ)(?=\s|$|[টাটিপিস])/g, '250')
    .replace(
      new RegExp(`সাড়ে\\s*(\\d+|${NUM_WORD_GROUP})\\s*(?:লাখ|লক্ষ)`, 'g'),
      (_m, w) => {
        const v = resolveSmallWordOrDigit(w);
        return v !== null ? String(Math.round((v + 0.5) * 100000)) : _m;
      },
    )
    .replace(
      new RegExp(`সাড়ে\\s*(\\d+|${NUM_WORD_GROUP})\\s*হাজার`, 'g'),
      (_m, w) => {
        const v = resolveSmallWordOrDigit(w);
        return v !== null ? String(Math.round((v + 0.5) * 1000)) : _m;
      },
    )
    .replace(
      new RegExp(`সাড়ে\\s*(\\d+|${NUM_WORD_GROUP})\\s*(?:শো|শত|শ)(?=\\s|$|[টাটিপিস])`, 'g'),
      (_m, w) => {
        const v = resolveSmallWordOrDigit(w);
        return v !== null ? String(Math.round((v + 0.5) * 100)) : _m;
      },
    );

  // Attached unit words like "একটা", "দুটো", "তিনটি", "পাঁচশো"
  t = t
    .replace(/(^|\s)(?:এক|একটা|একটি|১টা)(?=\s|$)/g, (m, sp, offset, full) => {
      const rest = full.slice(offset + m.length).trim();
      if (/^(?:মাস|সপ্তাহ|দিন|বছর)/.test(rest) && m.trim() === 'এক') return `${sp}1`;
      if (m.trim() === 'এক') return `${sp}এক`;
      return `${sp}1 টা`;
    })
    .replace(/(^|\s)(?:দুইটা|দুটো|দুটা|দুটি)(?=\s|$)/g, '$12 টা')
    .replace(/(^|\s)(?:তিনটা|তিনটে|তিনটি)(?=\s|$)/g, '$13 টা')
    .replace(/(^|\s)(?:চারটা|চারটে|চারটি)(?=\s|$)/g, '$14 টা')
    .replace(/(^|\s)(?:পাঁচটা|পাঁচটি)(?=\s|$)/g, '$15 টা');

  // Scale words with preceding digit or word: <n> লাখ, <n> হাজার, <n> শো/শত
  t = t.replace(
    new RegExp(`(^|\\s)(\\d+(?:\\.\\d+)?|${NUM_WORD_GROUP})\\s*(?:লাখ|লক্ষ)(?=\\s|$)`, 'g'),
    (_m, sp, w) => {
      const v = resolveSmallWordOrDigit(w);
      return v !== null ? `${sp}${Math.round(v * 100000)}` : _m;
    },
  );

  t = t.replace(
    new RegExp(`(^|\\s)(\\d+(?:\\.\\d+)?|${NUM_WORD_GROUP})\\s*হাজার(?=\\s|$)`, 'g'),
    (_m, sp, w) => {
      const v = resolveSmallWordOrDigit(w);
      return v !== null ? `${sp}${Math.round(v * 1000)}` : _m;
    },
  );

  // Joined <word>শো / <word>শত or spaced <word/digit> শো/শত -> * 100
  t = t.replace(
    new RegExp(`(^|\\s)(\\d+|${NUM_WORD_GROUP})\\s*(?:শো|শত|শ)(?=\\s|$|টাকা)`, 'g'),
    (_m, sp, w) => {
      const v = resolveSmallWordOrDigit(w);
      return v !== null ? `${sp}${v * 100}` : _m;
    },
  );

  // Remaining standalone number words followed by unit / currency / math operator / verb
  t = t.replace(
    new RegExp(
      `(^|\\s)(${NUM_WORD_GROUP})(?=\\s+(?:টাকা|পিস|টা|টি|খানা|কেজি|লিটার|জন|দিন|সপ্তাহ|মাস|করে|দরে|যোগ|বিয়োগ|গুণ|ভাগ|এর|\\+|\\-|\\*|×|÷|/|\\d+)|$)`,
      'g',
    ),
    (_m, sp, w) => {
      const v = resolveSmallWordOrDigit(w);
      return v !== null ? `${sp}${v}` : _m;
    },
  );

  // Combine adjacent compound numeric components like "5000 200 50" -> "5250", "200 50" -> "250"
  // Only when strictly descending decimal magnitudes (>=1000 followed by <1000, or >=100 followed by <100)
  // Never merge phone numbers or standalone separated clauses.
  for (let pass = 0; pass < 3; pass++) {
    t = t.replace(/\b(\d+)\s+(\d+)\b/g, (full, aStr, bStr) => {
      if (aStr.startsWith('0') || bStr.startsWith('0')) return full;
      const a = Number(aStr);
      const b = Number(bStr);
      if (a >= 1000 && b > 0 && b < 1000 && a % 1000 === 0) {
        return String(a + b);
      }
      if (a >= 100 && b > 0 && b < 100 && a % 100 === 0) {
        return String(a + b);
      }
      return full;
    });
  }

  // Re-attach ৳ cleanly and clean spacing around commas
  t = t.replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
  return t;
}

// Keep unused pattern list referenced cleanly if needed, or remove dead constant
void STT_CORRECTIONS;

// ─── Zod Schemas & Shared Action Types ───────────────────────────────────────

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DebtTypeValues = [
  'sale_receivable',
  'service_receivable',
  'loan_given',
  'purchase_payable',
  'expense_payable',
  'loan_taken',
] as const;

const ExpenseCatValues = RUNNING_EXPENSE_CATEGORIES as unknown as readonly [
  ExpenseCategory,
  ...ExpenseCategory[],
];

function cleanDateOpt(v?: string): string | undefined {
  if (!v) return undefined;
  const s = bn(String(v)).trim();
  return ISO_DATE_RE.test(s) ? s : undefined;
}

function cleanPositive(v: unknown, max = 100_000_000): number | undefined {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return round2(Math.min(n, max));
}

function cleanNonNegative(v: unknown, max = 100_000_000): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return round2(Math.min(n, max));
}

function cleanPhone(v?: string): string | undefined {
  if (!v) return undefined;
  const digits = bn(String(v)).replace(/\D/g, '');
  return digits.length >= 6 && digits.length <= 15 ? digits : undefined;
}

export const AddOtherIncomeSchema = z.object({
  amount: z.coerce.number().positive(),
  note: z.string().trim().min(1).max(160),
  date: z.string().optional(),
  reasonLine: z.string().optional(),
  priceHint: z.string().optional(),
  isInferred: z.boolean().optional(),
  wasCorrected: z.boolean().optional(),
  skipAutoRuleLearn: z.boolean().optional(),
});

export const AddExpenseSchema = z.object({
  amount: z.coerce.number().positive(),
  note: z.string().trim().min(1).max(160),
  category: z.enum(ExpenseCatValues).optional(),
  personal: z.boolean().optional(),
  bucket: z.enum(['product', 'shop_expense', 'personal_expense']).optional(),
  matchedItemKey: z.string().trim().max(150).optional(),
  matchedItemName: z.string().trim().max(150).optional(),
  date: z.string().optional(),
  reasonLine: z.string().optional(),
  priceHint: z.string().optional(),
  isInferred: z.boolean().optional(),
  wasCorrected: z.boolean().optional(),
  skipAutoRuleLearn: z.boolean().optional(),
});

export const AddPurchaseSchema = z.object({
  productName: z.string().trim().min(1).max(120),
  qty: z.coerce.number().positive().max(1_000_000),
  unitCost: z.coerce.number().nonnegative().optional(),
  totalCost: z.coerce.number().nonnegative().optional(),
  paidNow: z.coerce.number().nonnegative().optional(),
  supplier: z.string().trim().max(120).optional(),
  sellingPrice: z.coerce.number().nonnegative().optional(),
  matchedItemKey: z.string().trim().max(150).optional(),
  matchedItemName: z.string().trim().max(150).optional(),
  date: z.string().optional(),
  createNewProduct: z.boolean().optional(),
  noisyBuyRecovered: z.boolean().optional(),
  reasonLine: z.string().optional(),
  priceHint: z.string().optional(),
  isInferred: z.boolean().optional(),
  wasCorrected: z.boolean().optional(),
  skipAutoRuleLearn: z.boolean().optional(),
});

export const AddSaleSchema = z.object({
  productName: z.string().trim().min(1).max(120),
  qty: z.coerce.number().positive().max(1_000_000),
  unitPrice: z.coerce.number().nonnegative().optional(),
  total: z.coerce.number().nonnegative().optional(),
  paidNow: z.coerce.number().nonnegative().optional(),
  customer: z.string().trim().max(120).optional(),
  date: z.string().optional(),
  reasonLine: z.string().optional(),
  priceHint: z.string().optional(),
  isInferred: z.boolean().optional(),
  wasCorrected: z.boolean().optional(),
  skipAutoRuleLearn: z.boolean().optional(),
});

export const AddDebtSchema = z.object({
  debtType: z.enum(DebtTypeValues),
  person: z.string().trim().min(1).max(120),
  amount: z.coerce.number().positive(),
  note: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(30).optional(),
  category: z.enum(ExpenseCatValues).optional(),
  date: z.string().optional(),
});

export const PayDebtSchema = z.object({
  person: z.string().trim().min(1).max(120),
  direction: z.enum(['receive', 'pay']),
  amount: z.coerce.number().positive(),
  debtTypeFilter: z.enum(['business', 'loan', ...DebtTypeValues]).optional(),
  date: z.string().optional(),
});

export const UpsertProductSchema = z.object({
  productName: z.string().trim().min(1).max(120),
  qty: z.coerce.number().nonnegative().optional(),
  price: z.coerce.number().nonnegative().optional(),
  cost: z.coerce.number().nonnegative().optional(),
  costUnknown: z.boolean().optional(),
  createNewProduct: z.boolean().optional(),
  reasonLine: z.string().optional(),
  priceHint: z.string().optional(),
  isInferred: z.boolean().optional(),
  wasCorrected: z.boolean().optional(),
  skipAutoRuleLearn: z.boolean().optional(),
});

export const AskClarificationSchema = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(100)).max(5).optional(),
  pendingClarification: z
    .object({
      rawText: z.string(),
      normalizedItemKey: z.string(),
      displayItemName: z.string(),
      amount: z.number(),
      qty: z.number(),
      unitCost: z.number().optional(),
      totalCost: z.number().optional(),
      isPerUnit: z.boolean().optional(),
      date: z.string().optional(),
    })
    .optional(),
  pendingMemoryClarification: z.custom<PendingMemoryClarification>().optional(),
});

export const AnswerQuestionSchema = z.object({
  answer: z.string().trim().min(1).max(1500),
});

export type AiAction =
  | ({ type: 'add_other_income' } & z.infer<typeof AddOtherIncomeSchema>)
  | ({ type: 'add_expense' } & z.infer<typeof AddExpenseSchema>)
  | ({ type: 'add_purchase' } & z.infer<typeof AddPurchaseSchema>)
  | ({ type: 'add_sale' } & z.infer<typeof AddSaleSchema>)
  | ({ type: 'add_debt' } & z.infer<typeof AddDebtSchema>)
  | ({ type: 'pay_debt' } & z.infer<typeof PayDebtSchema>)
  | ({ type: 'upsert_product' } & z.infer<typeof UpsertProductSchema>)
  | ({ type: 'ask_clarification' } & z.infer<typeof AskClarificationSchema>)
  | ({ type: 'answer_question' } & z.infer<typeof AnswerQuestionSchema>);

// ─── Shared Tool Specs (Framework-Agnostic for Server FunctionDeclaration) ───

export type AiToolParamType = 'STRING' | 'NUMBER' | 'BOOLEAN' | 'ARRAY' | 'OBJECT';

export interface AiToolPropertySpec {
  type: AiToolParamType;
  description: string;
  enum?: string[];
  itemsType?: AiToolParamType;
}

export interface AiToolSpec {
  name: AiAction['type'];
  description: string;
  parameters: {
    type: 'OBJECT';
    properties: Record<string, AiToolPropertySpec>;
    required: string[];
  };
}

export const AI_TOOL_SPECS: AiToolSpec[] = [
  {
    name: 'add_other_income',
    description:
      'Record non-product income such as servicing, labour charge, commission, or repair fee ("অন্যান্য আয়"). NEVER use for product sales or loan repayments.',
    parameters: {
      type: 'OBJECT',
      properties: {
        amount: { type: 'NUMBER', description: 'Total cash amount received in BDT' },
        note: { type: 'STRING', description: 'Short Bengali label (e.g. সার্ভিসিং, কমিশন)' },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD date if specified' },
      },
      required: ['amount', 'note'],
    },
  },
  {
    name: 'add_expense',
    description:
      'Record running shop expense (personal: false — electricity bill, rent, salary, tea/snacks, shop transport, repair) OR personal/family expense (personal: true — bazar, groceries, medicine, school fee, clothes). NEVER use for buying inventory/products or paying supplier credit.',
    parameters: {
      type: 'OBJECT',
      properties: {
        amount: { type: 'NUMBER', description: 'Expense amount in BDT' },
        note: { type: 'STRING', description: 'Short Bengali label (e.g. বিদ্যুৎ বিল, চা নাস্তা, বাজার)' },
        category: {
          type: 'STRING',
          description: 'Expense category',
          enum: [...RUNNING_EXPENSE_CATEGORIES],
        },
        personal: {
          type: 'BOOLEAN',
          description: 'True for personal/family/home expenses, false for shop running expenses',
        },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD date if specified' },
      },
      required: ['amount', 'note'],
    },
  },
  {
    name: 'add_purchase',
    description:
      'Record buying product inventory/stock ("পণ্য কেনা"). Also creates a new product automatically if it does not exist yet (set createNewProduct: true). Adds stock and computes weighted-average cost; never an expense. Supports partial/credit purchase with supplier.',
    parameters: {
      type: 'OBJECT',
      properties: {
        productName: { type: 'STRING', description: 'Name of product bought' },
        qty: { type: 'NUMBER', description: 'Quantity bought (pieces/units)' },
        unitCost: {
          type: 'NUMBER',
          description: 'Cost per unit if stated ("৫০০০ করে" -> 5000)',
        },
        totalCost: {
          type: 'NUMBER',
          description: 'Total purchase cost if stated ("মোট ২৫০০০ টাকায়" -> 25000)',
        },
        paidNow: {
          type: 'NUMBER',
          description: 'Cash paid immediately; omit if full cash, 0 if all credit',
        },
        supplier: { type: 'STRING', description: 'Supplier name if credit/partial purchase' },
        sellingPrice: { type: 'NUMBER', description: 'Optional selling price per unit' },
        createNewProduct: {
          type: 'BOOLEAN',
          description: 'True when adding a brand new product that does not exist yet',
        },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD date' },
      },
      required: ['productName', 'qty'],
    },
  },
  {
    name: 'add_sale',
    description:
      'Record selling a stocked product ("পণ্য বিক্রি"). Recognises profit cash-basis. Supports cash, partial, or full credit sale to customer.',
    parameters: {
      type: 'OBJECT',
      properties: {
        productName: { type: 'STRING', description: 'Product name matching catalog' },
        qty: { type: 'NUMBER', description: 'Quantity sold' },
        unitPrice: { type: 'NUMBER', description: 'Selling price per piece if stated' },
        total: { type: 'NUMBER', description: 'Total sale price if stated' },
        paidNow: {
          type: 'NUMBER',
          description: 'Cash collected at sale; omit for full cash, 0 for credit sale',
        },
        customer: { type: 'STRING', description: 'Customer name (required if credit/partial)' },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD date' },
      },
      required: ['productName', 'qty'],
    },
  },
  {
    name: 'add_debt',
    description:
      'Create a new receivable (পাওনা) or payable (দেনা) record using the exact 6 debt types. Carefully distinguish: পাবো/দিয়েছি (receivable) vs পাবে/দিতে হবে/নিয়েছি (payable), and business vs personal loan.',
    parameters: {
      type: 'OBJECT',
      properties: {
        debtType: {
          type: 'STRING',
          description:
            'sale_receivable (বাকি বিক্রি), service_receivable (সার্ভিস পাওনা), loan_given (ধার দিয়েছি), purchase_payable (মাল ক্রয় বাকি), expense_payable (খরচ বকেয়া), loan_taken (ধার নিয়েছি)',
          enum: [...DebtTypeValues],
        },
        person: { type: 'STRING', description: 'Person/party name without Bengali case suffix' },
        amount: { type: 'NUMBER', description: 'Debt amount in BDT' },
        note: { type: 'STRING', description: 'Optional Bengali description' },
        phone: { type: 'STRING', description: 'Optional phone digits only (e.g. 01712345678)' },
        category: {
          type: 'STRING',
          description: 'Expense category if debtType is expense_payable',
          enum: [...RUNNING_EXPENSE_CATEGORIES],
        },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD date' },
      },
      required: ['debtType', 'person', 'amount'],
    },
  },
  {
    name: 'pay_debt',
    description:
      'Record receiving payment from someone ("আবির ৫০০ দিয়েছে") or paying back someone ("করিমকে ৫০০ দিয়েছি") against existing debts (FIFO).',
    parameters: {
      type: 'OBJECT',
      properties: {
        person: { type: 'STRING', description: 'Debtor or creditor name' },
        direction: {
          type: 'STRING',
          description: 'receive if collecting money owed to me; pay if paying money I owe',
          enum: ['receive', 'pay'],
        },
        amount: { type: 'NUMBER', description: 'Payment amount in BDT' },
        debtTypeFilter: {
          type: 'STRING',
          description: 'Optional filter: business or loan or specific debtType',
          enum: ['business', 'loan', ...DebtTypeValues],
        },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD date' },
      },
      required: ['person', 'direction', 'amount'],
    },
  },
  {
    name: 'upsert_product',
    description:
      'Add or update product catalog details/initial stock without creating a purchase cash outflow. Use qty: 0 and costUnknown: true when user only sets a future selling price ("চার্জার ৭০০ তে বিক্রি করব").',
    parameters: {
      type: 'OBJECT',
      properties: {
        productName: { type: 'STRING', description: 'Product name' },
        qty: { type: 'NUMBER', description: 'Stock quantity (use 0 when only setting price)' },
        price: { type: 'NUMBER', description: 'Selling price per piece' },
        cost: { type: 'NUMBER', description: 'Unit purchase cost if known' },
        costUnknown: { type: 'BOOLEAN', description: 'True if cost is unknown' },
        createNewProduct: { type: 'BOOLEAN', description: 'True when adding a brand new product' },
      },
      required: ['productName'],
    },
  },
  {
    name: 'ask_clarification',
    description:
      'Ask the user a brief Bengali question when the input is ambiguous (missing amount, unclear buy vs expense, or unclear loan vs business debt).',
    parameters: {
      type: 'OBJECT',
      properties: {
        question: { type: 'STRING', description: 'Short, polite Bengali question' },
        options: {
          type: 'ARRAY',
          itemsType: 'STRING',
          description: '2 to 4 short clickable Bengali answer choices',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'answer_question',
    description:
      'Answer a read-only question in Bengali using ONLY the provided App data (profit, sales, stock, receivables, payables). Use Bengali digits and ৳.',
    parameters: {
      type: 'OBJECT',
      properties: {
        answer: { type: 'STRING', description: 'Concise, accurate Bengali answer' },
      },
      required: ['answer'],
    },
  },
];

// ─── Tool Call Validator (Zod) ────────────────────────────────────────────────

export function validateToolCalls(
  calls: Array<{ name?: string; args?: unknown }>,
): { actions: AiAction[]; invalidCount: number } {
  const actions: AiAction[] = [];
  let invalidCount = 0;

  for (const call of calls) {
    const name = call?.name;
    const rawArgs = call?.args && typeof call.args === 'object' ? call.args : {};

    switch (name) {
      case 'add_other_income': {
        const res = AddOtherIncomeSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const amt = cleanPositive(res.data.amount);
        if (!amt) {
          invalidCount++;
          break;
        }
        actions.push({
          type: 'add_other_income',
          amount: amt,
          note: res.data.note,
          date: cleanDateOpt(res.data.date),
        });
        break;
      }
      case 'add_expense': {
        const res = AddExpenseSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const amt = cleanPositive(res.data.amount);
        if (!amt) {
          invalidCount++;
          break;
        }
        const isPersonal = res.data.personal === true || res.data.bucket === 'personal_expense';
        actions.push({
          type: 'add_expense',
          amount: amt,
          note: res.data.note,
          category: res.data.category || guessExpenseCategory(res.data.note),
          personal: isPersonal,
          bucket: res.data.bucket || (isPersonal ? 'personal_expense' : 'shop_expense'),
          ...(res.data.matchedItemKey ? { matchedItemKey: res.data.matchedItemKey } : {}),
          ...(res.data.matchedItemName ? { matchedItemName: res.data.matchedItemName } : {}),
          date: cleanDateOpt(res.data.date),
        });
        break;
      }
      case 'add_purchase': {
        const res = AddPurchaseSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const qty = cleanPositive(res.data.qty, 1_000_000);
        if (!qty) {
          invalidCount++;
          break;
        }
        const rawUnit = cleanNonNegative(res.data.unitCost);
        const rawTotal = cleanNonNegative(res.data.totalCost);
        let unitCost = rawUnit;
        let totalCost = rawTotal;
        if ((unitCost === undefined || unitCost <= 0) && totalCost && totalCost > 0) {
          unitCost = computePurchaseCosts({ qty, totalCost, isPerUnit: false }).unitCost;
        } else if (unitCost && unitCost > 0 && (totalCost === undefined || totalCost <= 0)) {
          totalCost = computePurchaseCosts({ qty, unitCost, isPerUnit: true }).totalCost;
        }
        if (!unitCost || unitCost <= 0 || !totalCost || totalCost <= 0) {
          invalidCount++;
          break;
        }
        const paidNowRaw = cleanNonNegative(res.data.paidNow);
        const paidNow =
          paidNowRaw !== undefined ? Math.min(totalCost, paidNowRaw) : totalCost;
        actions.push({
          type: 'add_purchase',
          productName: res.data.productName,
          qty,
          unitCost,
          totalCost,
          paidNow,
          supplier: res.data.supplier?.trim() || undefined,
          sellingPrice: cleanNonNegative(res.data.sellingPrice),
          ...(res.data.createNewProduct ? { createNewProduct: true } : {}),
          ...(res.data.noisyBuyRecovered ? { noisyBuyRecovered: true } : {}),
          ...(res.data.reasonLine ? { reasonLine: res.data.reasonLine } : {}),
          ...(res.data.priceHint ? { priceHint: res.data.priceHint } : {}),
          ...(res.data.matchedItemKey ? { matchedItemKey: res.data.matchedItemKey } : {}),
          ...(res.data.matchedItemName ? { matchedItemName: res.data.matchedItemName } : {}),
          date: cleanDateOpt(res.data.date),
        });
        break;
      }
      case 'add_sale': {
        const res = AddSaleSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const qty = cleanPositive(res.data.qty, 1_000_000);
        if (!qty) {
          invalidCount++;
          break;
        }
        const rawUnit = cleanNonNegative(res.data.unitPrice);
        const rawTotal = cleanNonNegative(res.data.total);
        const unitPrice =
          rawUnit && rawUnit > 0
            ? rawUnit
            : rawTotal && rawTotal > 0
              ? round2(rawTotal / qty)
              : undefined;
        const total =
          rawTotal && rawTotal > 0
            ? rawTotal
            : unitPrice && unitPrice > 0
              ? round2(unitPrice * qty)
              : undefined;
        const paidNowRaw = cleanNonNegative(res.data.paidNow);
        const paidNow =
          total !== undefined
            ? paidNowRaw !== undefined
              ? Math.min(total, paidNowRaw)
              : total
            : paidNowRaw;
        actions.push({
          type: 'add_sale',
          productName: res.data.productName,
          qty,
          unitPrice,
          total,
          paidNow,
          customer: res.data.customer?.trim() || undefined,
          ...(res.data.reasonLine ? { reasonLine: res.data.reasonLine } : {}),
          ...(res.data.priceHint ? { priceHint: res.data.priceHint } : {}),
          date: cleanDateOpt(res.data.date),
        });
        break;
      }
      case 'add_debt': {
        const res = AddDebtSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const amount = cleanPositive(res.data.amount);
        if (!amount) {
          invalidCount++;
          break;
        }
        actions.push({
          type: 'add_debt',
          debtType: res.data.debtType,
          person: res.data.person.replace(/(?:ের|কে)$/, '').trim() || res.data.person,
          amount,
          note: res.data.note?.trim() || undefined,
          phone: cleanPhone(res.data.phone),
          category:
            res.data.debtType === 'expense_payable'
              ? res.data.category || guessExpenseCategory(res.data.note || '')
              : undefined,
          date: cleanDateOpt(res.data.date),
        });
        break;
      }
      case 'pay_debt': {
        const res = PayDebtSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const amount = cleanPositive(res.data.amount);
        if (!amount) {
          invalidCount++;
          break;
        }
        actions.push({
          type: 'pay_debt',
          person: res.data.person.replace(/(?:ের|কে)$/, '').trim() || res.data.person,
          direction: res.data.direction,
          amount,
          debtTypeFilter: res.data.debtTypeFilter,
          date: cleanDateOpt(res.data.date),
        });
        break;
      }
      case 'upsert_product': {
        const res = UpsertProductSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        const cost = cleanNonNegative(res.data.cost);
        actions.push({
          type: 'upsert_product',
          productName: res.data.productName,
          qty: cleanNonNegative(res.data.qty) ?? 1,
          price: cleanNonNegative(res.data.price) ?? 0,
          cost: cost ?? 0,
          costUnknown: res.data.costUnknown ?? !(cost && cost > 0),
          ...(res.data.createNewProduct ? { createNewProduct: true } : {}),
          ...(res.data.reasonLine ? { reasonLine: res.data.reasonLine } : {}),
        });
        break;
      }
      case 'ask_clarification': {
        const res = AskClarificationSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        actions.push({
          type: 'ask_clarification',
          question: res.data.question,
          options: res.data.options?.filter(Boolean),
          ...(res.data.pendingClarification
            ? { pendingClarification: res.data.pendingClarification }
            : {}),
        });
        break;
      }
      case 'answer_question': {
        const res = AnswerQuestionSchema.safeParse(rawArgs);
        if (!res.success) {
          invalidCount++;
          break;
        }
        actions.push({
          type: 'answer_question',
          answer: res.data.answer,
        });
        break;
      }
      default:
        invalidCount++;
        break;
    }
  }

  return { actions, invalidCount };
}

// ─── Multi-Action Local Parser (Offline + Deterministic Fallback) ────────────

const STOP = new Set(
  'আজ আজকে গতকাল পরশু টাকা করেছি করেছ করে পেয়েছি পেলাম দিয়েছি দিলাম বিক্রি বিক্রির বিক্রয় খরচ খরচের হয়েছে আমি আমার ৳ কিনেছি কিনলাম কিনে ক্রয় এনেছি আনলাম করলাম পাব পাবো পাই পায় পায পাবে পাবেন কাছে কাছ থেকে দেব দিব দিতে হবে এবং আর ও টা টি পিস খানা জোড়া কেজি লিটার যোগ এড করো করুন স্টকে পণ্য দাম নিয়েছি ধার কেনা প্রতি দরে মোট টাকায় দিয়ে আমাকে আমাদের বাকি বাকিতে নগদ নগদে সাপ্লায়ার মহাজন কাস্টমার শোধ ফেরত পরিষোধ পরিশোধ'.split(
    ' ',
  ),
);

const stripCaseSuffix = (w = '', db?: AppData): string => {
  const s = w.trim();
  if (!s) return '';
  if (db?.debts.some((d) => normalizePersonKey(d.person) === normalizePersonKey(s))) {
    return s;
  }
  const withoutErKe = s.replace(/(?:ের|কে)$/, '').trim();
  if (withoutErKe !== s) return withoutErKe;
  if (s.endsWith('র') && s.length > 2) {
    const withoutR = s.slice(0, -1).trim();
    if (db?.debts.some((d) => normalizePersonKey(d.person) === normalizePersonKey(withoutR))) {
      return withoutR;
    }
    if (/[াুূেৈোৌ]$/.test(withoutR)) {
      return withoutR;
    }
  }
  return s;
};

export function findBestProductMatch(queryName: string, prods: Product[]): Product | undefined {
  const q = normalizePersonKey(queryName);
  if (!q) return undefined;
  return (
    prods.find((p) => normalizePersonKey(p.name) === q) ||
    prods.find((p) => q.includes(normalizePersonKey(p.name))) ||
    prods.find((p) => normalizePersonKey(p.name).includes(q))
  );
}

function splitMultiClauses(normalizedText: string): string[] {
  // Split on explicit Bengali clause conjunctions (" এবং ", " আর ", "; ", "\n")
  // Also split on comma when both sides have at least 2 words and a number.
  const rough = normalizedText
    .split(/\s+(?:এবং|আর)\s+|;\s*|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: string[] = [];
  for (const part of rough) {
    const commaParts = part.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);
    if (
      commaParts.length > 1 &&
      commaParts.every((cp) => /\d+/.test(cp) && cp.split(' ').length >= 2) &&
      !commaParts.some((cp) => /^(?:নগদ|বাকি|পাবো|পাবে)/.test(cp) && commaParts.length === 2 && !/বিক্রি|কিনেছি|খরচ|আয়/.test(cp))
    ) {
      out.push(...commaParts);
    } else {
      out.push(part);
    }
  }
  return out;
}

export type LocalParseContext = BucketClassifierContext & {
  aliases?: ProductAlias[];
  productStats?: Record<string, ProductStats> | ProductStats[];
};

function parseSingleClauseLocal(
  clauseRaw: string,
  db: AppData,
  baseDay?: string,
  classifierCtx?: LocalParseContext,
): {
  action: AiAction;
  pendingClarification?: PendingBucketClarification;
  pendingMemoryClarification?: PendingMemoryClarification;
} | null {
  const t = normalizeBengaliStt(clauseRaw);
  if (!t) return null;

  const phoneMatch = t.match(/01[3-9]\d{8}/);
  const phone = phoneMatch ? phoneMatch[0] : undefined;
  const clean = t.replace(/01[3-9]\d{8}/g, ' ').replace(/\s+/g, ' ').trim();

  const words = clean.split(' ').filter(Boolean);
  const qtyMatch = clean.match(/(\d+(?:\.\d+)?)\s*(?:টা|টি|পিস|খানা|জোড়া|কেজি|লিটার)/);
  const qty = qtyMatch ? Number(qtyMatch[1]) : 1;

  // Extract explicit cash-paid-now if partial payment is mentioned ("নগদ ৫০০", "৫০০ নগদ", "অ্যাডভান্স ৫০০")
  let paidNowExplicit: number | undefined;
  let cleanForMainAmt = clean;
  const partialMatch =
    clean.match(/(?:নগদ|অ্যাডভান্স|জমা)\s*(\d+(?:\.\d+)?)\s*(?:টাকা|৳)?/) ||
    clean.match(/(\d+(?:\.\d+)?)\s*(?:টাকা|৳)?\s*(?:নগদ|অ্যাডভান্স|জমা)/);
  if (partialMatch && /(?:বাকি|আংশিক)/.test(clean)) {
    paidNowExplicit = Number(partialMatch[1]);
    cleanForMainAmt = clean.replace(partialMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  const amtMatch =
    cleanForMainAmt.match(/(\d+(?:\.\d+)?)\s*(?:টাকা|৳)/) ||
    cleanForMainAmt.match(/৳(\d+(?:\.\d+)?)/);
  const qtyStr = qtyMatch ? qtyMatch[1] : '';
  const allNums = [...cleanForMainAmt.matchAll(/\b(\d+(?:\.\d+)?)\b/g)]
    .map((m) => Number(m[1]))
    .filter((n) => !qtyMatch || n !== Number(qtyStr));
  const amt = amtMatch ? Number(amtMatch[1]) : allNums[0] || 0;

  const perUnit = /করে|প্রতি|দরে|পিস দাম/.test(clean) && !/মোট/.test(clean);
  const meaningfulWords = words.filter((x) => !STOP.has(x) && !/^\d+(?:\.\d+)?$/.test(x));
  const note = meaningfulWords.join(' ');
  const kachIdx = words.findIndex((x) => x.startsWith('কাছ'));
  const firstCandidate = words.find(
    (x) => !STOP.has(x) && !/^\d+(?:\.\d+)?$/.test(x) && !x.startsWith('আমা'),
  );

  // 1. Legacy catalog stock upsert without purchase cash flow (e.g. "স্টকে ১০ টা কেবল যোগ করো দাম ২০০ টাকা")
  const hasExplicitNewProdCmd = /নতুন\s*(?:পণ্য|প্রোডাক্ট|মাল)|এড\s*কর/.test(clean);
  const hasBuyOrPriceOnlyCmd =
    /কিনে|কিনলাম|এনেছি|আনলাম|ক্রয়|কিনছি|কিনভাবে|কিলাম|বিক্রি\s*করবো?|বেচবো?/.test(clean);
  if (
    !hasExplicitNewProdCmd &&
    !hasBuyOrPriceOnlyCmd &&
    /পণ্য|স্টক/.test(clean) &&
    /যোগ|এড|আছে|রাখ/.test(clean) &&
    !/কয়|কত/.test(clean)
  ) {
    const cMatch = clean.match(/কেনা(?: দাম)?\s*(\d+(?:\.\d+)?)/);
    const t2 = clean.replace(/কেনা(?: দাম)?\s*\d+(?:\.\d+)?\s*(?:টাকা)?/, '');
    const pMatch = t2.match(/(\d+(?:\.\d+)?)\s*(?:টাকা|৳)/);
    const prodName = note || 'পণ্য';
    const costVal = cMatch ? Number(cMatch[1]) : 0;
    return {
      action: {
        type: 'upsert_product',
        productName: prodName,
        qty,
        price: pMatch ? Number(pMatch[1]) : 0,
        cost: costVal,
        costUnknown: costVal <= 0,
      },
    };
  }

  // 1b. New Product by Voice + Per-User Product Memory (aliases, product_stats, noisy buy verbs, missing qty, similar product)
  const memCtx: ProductMemoryContext = {
    products: classifierCtx?.products || db.prods,
    aliases: classifierCtx?.aliases || [],
    productStats: classifierCtx?.productStats || {},
    userRules: classifierCtx?.userRules || [],
    catalogItems: classifierCtx?.catalogItems || [],
    shopExpenseKeywords: classifierCtx?.shopExpenseKeywords,
    personalExpenseKeywords: classifierCtx?.personalExpenseKeywords,
  };
  const memParsed = parseVoiceProductAndMemory(t, memCtx, baseDay);
  if (memParsed && memParsed.handled && memParsed.actions.length > 0) {
    return {
      action: memParsed.actions[0],
      pendingMemoryClarification: memParsed.pendingMemoryClarification,
    };
  }

  const matchedProd = findBestProductMatch(clean, db.prods);

  // 2. Debt repayment / collection ("আবির ৫০০ টাকা দিয়েছে", "আবিরের বাকি ৫০০ আদায়", "করিমকে ৫০০ দিয়েছি")
  const keWord = words.find((x) => /কে$/.test(x) && x.length > 2 && !/আমাকে|তাকে/.test(x));
  const isLoanCreate = /ধার\s*দিয়েছি|হাওলাত\s*দিয়েছি|ধার\s*নিয়েছি|হাওলাত\s*নিয়েছি/.test(clean);
  const isExpenseCue = Boolean(
    guessExpenseCategory(note) !== 'অন্যান্য' ||
      /বিল|ভাড়া|বেতন|নাস্তা|খাবার|যাতায়াত|মেরামত|খরচ|চা|পেট্রোল|ডিজেল|গ্যাস/.test(clean),
  );

  if (amt > 0 && !isLoanCreate && !matchedProd) {
    const personBeforeGave =
      words.length >= 2 && /দিয়েছে|দিছে|শোধ করেছে|ফেরত দিয়েছে|আদায়/.test(clean)
        ? stripCaseSuffix(firstCandidate || '', db)
        : kachIdx > 0 && /পেয়েছি|আদায়|ফেরত/.test(clean) && !/^আমা|^আমি/.test(words[kachIdx - 1])
          ? stripCaseSuffix(words[kachIdx - 1], db)
          : '';

    const hasReceiveDebtForPerson =
      personBeforeGave &&
      db.debts.some(
        (d) =>
          d.kind === 'receive' &&
          d.amt > d.paid &&
          normalizePersonKey(d.person) === normalizePersonKey(personBeforeGave),
      );

    if (
      personBeforeGave &&
      (hasReceiveDebtForPerson || /বাকি|পাওনা|ধার|শোধ|ফেরত/.test(clean)) &&
      !/সার্ভিসিং|বিক্রি/.test(clean)
    ) {
      return {
        action: {
          type: 'pay_debt',
          person: personBeforeGave,
          direction: 'receive',
          amount: amt,
          date: baseDay,
        },
      };
    }

    if (keWord && !isExpenseCue && /দিয়েছি|পরিশোধ|শোধ|ফেরত/.test(clean)) {
      const targetName = stripCaseSuffix(keWord, db);
      const hasPayDebtForPerson = db.debts.some(
        (d) =>
          d.kind === 'pay' &&
          d.amt > d.paid &&
          normalizePersonKey(d.person) === normalizePersonKey(targetName),
      );
      if (hasPayDebtForPerson || /বাকি|দেনা|ধার|শোধ|ফেরত/.test(clean)) {
        return {
          action: {
            type: 'pay_debt',
            person: targetName,
            direction: 'pay',
            amount: amt,
            date: baseDay,
          },
        };
      }
    }
  }

  // 3. Debt creation across all 6 typed debts
  const thirdPersonReceives = /পাবে|পাবেন|পায|পাইবে|পাচ্ছে/.test(clean);
  const firstPersonReceives = /পাবো|পাব|পাই|পাচ্ছি|পাওনা/.test(clean.replace(/পাবে/g, ''));

  if (amt > 0 && thirdPersonReceives && !/পেয়েছে/.test(clean)) {
    const person = stripCaseSuffix(firstCandidate || '', db) || 'পাওনাদার';
    const debtType: DebtType = /মাল|পণ্য|ক্রয়/.test(clean)
      ? 'purchase_payable'
      : isExpenseCue
        ? 'expense_payable'
        : 'loan_taken';
    return {
      action: {
        type: 'add_debt',
        debtType,
        person,
        amount: amt,
        note: note || undefined,
        phone,
        ...(debtType === 'expense_payable' ? { category: guessExpenseCategory(note) } : {}),
        date: baseDay,
      },
    };
  }

  if (amt > 0 && (firstPersonReceives || /ধার\s*দিয়েছি|হাওলাত\s*দিয়েছি/.test(clean)) && !matchedProd) {
    const person =
      kachIdx > 0 && !/^আমা|^আমি/.test(words[kachIdx - 1])
        ? stripCaseSuffix(words[kachIdx - 1], db)
        : keWord
          ? stripCaseSuffix(keWord, db)
          : stripCaseSuffix(firstCandidate || '', db) || 'কাস্টমার';
    const debtType: DebtType = /বিক্রি|মাল|পণ্য/.test(clean)
      ? 'sale_receivable'
      : /সার্ভিস|কাজ|মেরামত/.test(clean)
        ? 'service_receivable'
        : 'loan_given';
    return {
      action: {
        type: 'add_debt',
        debtType,
        person,
        amount: amt,
        note: note || undefined,
        phone,
        date: baseDay,
      },
    };
  }

  if (
    amt > 0 &&
    !matchedProd &&
    /দিতে হবে|দেব|দিব|ধার নিয়েছি|হাওলাত নিয়েছি|বাকি(?:তে)? নিয়েছি/.test(clean)
  ) {
    const person =
      kachIdx > 0 && !/^আমা|^আমি/.test(words[kachIdx - 1])
        ? stripCaseSuffix(words[kachIdx - 1], db)
        : keWord
          ? stripCaseSuffix(keWord, db)
          : stripCaseSuffix(firstCandidate || '', db) || 'মহাজন';
    const debtType: DebtType = /মাল|পণ্য|ক্রয়/.test(clean)
      ? 'purchase_payable'
      : isExpenseCue
        ? 'expense_payable'
        : 'loan_taken';
    return {
      action: {
        type: 'add_debt',
        debtType,
        person,
        amount: amt,
        note: note || undefined,
        phone,
        ...(debtType === 'expense_payable' ? { category: guessExpenseCategory(note) } : {}),
        date: baseDay,
      },
    };
  }

  // 4. Known user product purchase shortcut ("৫ টা মটর ৫০০০ করে কিনেছি", "৪ টা চার্জার ৫০০ করে বাকিতে কিনেছি নগদ ৫০০")
  const hasBuyVerb = /কিনেছি|কিনলাম|ক্রয়|কেনা হয়েছে|এনেছি|আনলাম/.test(clean);
  if (amt > 0 && hasBuyVerb && matchedProd) {
    const unitCost = perUnit ? amt : round2(amt / qty);
    const totalCost = perUnit ? round2(amt * qty) : amt;
    const supplier =
      kachIdx > 0 && !/^আমা|^আমি/.test(words[kachIdx - 1])
        ? stripCaseSuffix(words[kachIdx - 1], db)
        : undefined;
    const isCredit = /বাকি/.test(clean);
    const paidNow = isCredit ? paidNowExplicit ?? 0 : totalCost;
    const prodName = matchedProd.name;
    return {
      action: {
        type: 'add_purchase',
        productName: prodName,
        qty,
        unitCost,
        totalCost,
        paidNow,
        supplier,
        sellingPrice: matchedProd.price || undefined,
        matchedItemKey: normalizeItemKey(prodName),
        matchedItemName: prodName,
        date: baseDay,
      },
    };
  }

  // 5. Product Sale ("২ টা মটর ৬৫০০ করে বিক্রি", "রহিমের কাছে ২ টা মটর বিক্রি")
  if (matchedProd && /বিক্রি|বেচেছি|বেচ/.test(clean)) {
    const computedTotal = perUnit && qtyMatch && amt > 0 ? round2(amt * qty) : amt > 0 ? amt : undefined;
    const effectiveTotal = computedTotal ?? round2(matchedProd.price * qty);
    const customer =
      kachIdx > 0 && !/^আমা|^আমি/.test(words[kachIdx - 1])
        ? stripCaseSuffix(words[kachIdx - 1], db)
        : keWord
          ? stripCaseSuffix(keWord, db)
          : undefined;
    const isCredit = /বাকি/.test(clean);
    const paidNow = isCredit
      ? paidNowExplicit ?? 0
      : effectiveTotal;
    return {
      action: {
        type: 'add_sale',
        productName: matchedProd.name,
        qty,
        unitPrice: effectiveTotal > 0 ? round2(effectiveTotal / qty) : undefined,
        total: effectiveTotal > 0 ? effectiveTotal : undefined,
        paidNow,
        customer,
        date: baseDay,
      },
    };
  }

  // 6. Other Income (servicing / labour / non-product sale)
  if (amt > 0 && /পেয়েছি|বিক্রি|আয়|ইনকাম/.test(clean)) {
    const incomeNote =
      (note || clauseRaw.trim()) + (/বিক্রি/.test(clean) && !/বিক্রি/.test(note) ? ' বিক্রি' : '');
    return {
      action: {
        type: 'add_other_income',
        amount: amt,
        note: incomeNote || 'অন্যান্য আয়',
        date: baseDay,
      },
    };
  }

  // 7. Bucket Classifier for spend / purchase commands (and amount-less buy commands like "ইঞ্জিন অয়েল ২ লিটার কিনলাম")
  if (amt > 0 || hasBuyVerb) {
    const effectiveCtx: BucketClassifierContext = classifierCtx || {
      products: db.prods,
      catalogItems: [],
      userRules: [],
    };
    const cls = classifySpendingClause(t, effectiveCtx, undefined, () => baseDay);

    if (cls.kind === 'ask' && cls.action) {
      if (cls.action.type === 'ask_clarification' && cls.pendingClarification) {
        return {
          action: {
            ...cls.action,
            pendingClarification: cls.pendingClarification,
          },
          pendingClarification: cls.pendingClarification,
        };
      }
      return { action: cls.action, pendingClarification: cls.pendingClarification };
    }

    if (cls.kind === 'resolved' && cls.action) {
      // Guard: if resolved purchase/expense lacks a price, ask user for the amount
      const resolvedAmt =
        cls.action.type === 'add_purchase'
          ? cls.action.totalCost ?? 0
          : cls.action.type === 'add_expense'
            ? cls.action.amount
            : 0;
      if (resolvedAmt <= 0) {
        return {
          action: {
            type: 'ask_clarification',
            question: `“${cls.entities.itemPhrase || clauseRaw.trim()}” — কত টাকা লেগেছে?`,
            options: [],
          },
        };
      }
      return { action: cls.action };
    }
  }

  if (!amt) return null;

  // Fallback running shop expense
  const expNote = note || clauseRaw.trim() || 'খরচ';
  return {
    action: {
      type: 'add_expense',
      amount: amt,
      note: expNote,
      category: guessExpenseCategory(expNote),
      personal: false,
      bucket: 'shop_expense',
      matchedItemKey: normalizeItemKey(expNote),
      matchedItemName: expNote,
      date: baseDay,
    },
  };
}

export function parseMultiLocal(
  rawText: string,
  db: AppData,
  baseDay?: string,
  classifierCtx?: LocalParseContext,
): {
  actions: AiAction[];
  pendingClarifications?: PendingBucketClarification[];
  pendingMemoryClarifications?: PendingMemoryClarification[];
} {
  const normalized = normalizeBengaliStt(rawText);
  if (!normalized) return { actions: [] };

  const clauses = splitMultiClauses(normalized);
  const actions: AiAction[] = [];
  const pendingClarifications: PendingBucketClarification[] = [];
  const pendingMemoryClarifications: PendingMemoryClarification[] = [];

  for (const clause of clauses) {
    const parsed = parseSingleClauseLocal(clause, db, baseDay, classifierCtx);
    if (parsed) {
      actions.push(parsed.action);
      if (parsed.pendingClarification) {
        pendingClarifications.push(parsed.pendingClarification);
      }
      if (parsed.pendingMemoryClarification) {
        pendingMemoryClarifications.push(parsed.pendingMemoryClarification);
      }
    }
  }

  if (actions.length === 0) {
    const single = parseSingleClauseLocal(normalized, db, baseDay, classifierCtx);
    if (single) {
      actions.push(single.action);
      if (single.pendingClarification) {
        pendingClarifications.push(single.pendingClarification);
      }
      if (single.pendingMemoryClarification) {
        pendingMemoryClarifications.push(single.pendingMemoryClarification);
      }
    }
  }

  return {
    actions,
    ...(pendingClarifications.length > 0 ? { pendingClarifications } : {}),
    ...(pendingMemoryClarifications.length > 0 ? { pendingMemoryClarifications } : {}),
  };
}

// ─── Accounting Preview, Clarifications & Draft Mapping ──────────────────────

export interface DescribedAiAction {
  action: AiAction;
  title: string;
  subtitle: string;
  badge: string;
  tone: 'green' | 'orange' | 'neutral';
  impactText: string;
  warningText?: string;
  reasonLine?: string;
  priceHint?: string;
  isInferred?: boolean;
  bucketInfo?: {
    bucket: SpendBucket;
    label: string;
    color: string;
    bg: string;
    border: string;
    switchable: boolean;
    itemKey: string;
    itemName: string;
    category?: ExpenseCategory;
  };
  clarification?: {
    question: string;
    options: Array<{ label: string; updatedAction: AiAction }>;
  };
  editable: boolean;
}

export function describeAiAction(action: AiAction, db: AppData): DescribedAiAction {
  const todayStr = day();

  switch (action.type) {
    case 'add_other_income':
      return {
        action,
        title: `অন্যান্য আয়: ${action.note}`,
        subtitle: `${money(action.amount)}${action.date ? ` · ${tb(action.date)}` : ''}`,
        badge: 'অন্যান্য আয়',
        tone: 'green',
        impactText: `মোট আয়ে ${money(action.amount)} যোগ হবে`,
        reasonLine: action.reasonLine,
        isInferred: action.isInferred,
        editable: true,
      };

    case 'add_expense': {
      const cat = action.category || guessExpenseCategory(action.note);
      const isPersonal = action.personal === true || action.bucket === 'personal_expense';
      const bucket: SpendBucket = isPersonal ? 'personal_expense' : 'shop_expense';
      const meta = BUCKET_META[bucket];
      const itemName = action.matchedItemName || action.note;
      const itemKey = action.matchedItemKey || normalizeItemKey(itemName);
      return {
        action,
        title: isPersonal ? `ব্যক্তিগত খরচ: ${action.note}` : `দোকান খরচ: ${action.note}`,
        subtitle: `${money(action.amount)} · খাত: ${cat}${action.date ? ` · ${tb(action.date)}` : ''}`,
        badge: meta.label,
        tone: 'orange',
        impactText: isPersonal
          ? `ব্যক্তিগত খরচে ${money(action.amount)} যোগ হবে (আলাদা দেখানো হবে)`
          : `দোকান খরচে ${money(action.amount)} যোগ হবে`,
        reasonLine: action.reasonLine,
        isInferred: action.isInferred,
        bucketInfo: {
          bucket,
          label: meta.label,
          color: meta.color,
          bg: meta.bg,
          border: meta.border,
          switchable: true,
          itemKey,
          itemName,
          category: cat,
        },
        editable: true,
      };
    }

    case 'add_purchase': {
      const matched = findBestProductMatch(action.productName, db.prods);
      const totalCost =
        action.totalCost ?? round2((action.unitCost || 0) * action.qty);
      const unitCost =
        action.unitCost ?? (action.qty > 0 ? round2(totalCost / action.qty) : 0);
      const paidNow =
        action.paidNow !== undefined ? Math.min(totalCost, action.paidNow) : totalCost;
      const due = round2(Math.max(0, totalCost - paidNow));
      const needsSupplier = due > 0 && !action.supplier;
      const meta = BUCKET_META.product;
      const itemName = action.matchedItemName || (matched ? matched.name : action.productName);
      const itemKey = action.matchedItemKey || normalizeItemKey(itemName);
      const isNewProd = Boolean(action.createNewProduct) && !matched;
      return {
        action,
        title: isNewProd
          ? `নতুন পণ্য + ক্রয়: ${action.productName} × ${tb(action.qty)}`
          : `পণ্য ক্রয়: ${matched ? matched.name : action.productName} × ${tb(action.qty)}`,
        subtitle: `মোট ${money(totalCost)} (${money(unitCost)}/পিস)${
          due > 0
            ? ` · নগদ ${money(paidNow)} · বাকি ${money(due)}${
                action.supplier ? ` (${action.supplier})` : ''
              }`
            : ''
        }`,
        badge: isNewProd ? 'নতুন পণ্য' : meta.label,
        tone: 'neutral',
        impactText: isNewProd
          ? `নতুন পণ্য তৈরি হবে · স্টক +${tb(action.qty)} পিস · পণ্য ক্রয় খরচে যোগ হয় না`
          : due > 0
            ? `স্টক +${tb(action.qty)} পিস · ${money(due)} দেনা-ক্রয় যুক্ত হবে (খরচে নয়)`
            : `স্টক +${tb(action.qty)} পিস · পণ্য ক্রয় খরচে যোগ হয় না`,
        warningText: needsSupplier ? 'বাকি ক্রয়ে সাপ্লায়ারের নাম দিন' : undefined,
        reasonLine: action.reasonLine,
        priceHint: action.priceHint,
        isInferred: action.isInferred,
        bucketInfo: {
          bucket: 'product',
          label: meta.label,
          color: meta.color,
          bg: meta.bg,
          border: meta.border,
          switchable: true,
          itemKey,
          itemName,
        },
        editable: true,
      };
    }

    case 'add_sale': {
      const matched = findBestProductMatch(action.productName, db.prods);
      if (!matched) {
        const similar = db.prods.slice(0, 3);
        return {
          action,
          title: `পণ্য বিক্রি: ${action.productName} × ${tb(action.qty)}`,
          subtitle: 'এই পণ্যটি স্টক তালিকায় খুঁজে পাওয়া যায়নি',
          badge: 'পণ্য বিক্রি',
          tone: 'orange',
          impactText: 'আগে পণ্যটি বেছে নিন বা যোগ করুন',
          warningText: 'পণ্য খুঁজে পাওয়া যায়নি',
          clarification: similar.length
            ? {
                question: `“${action.productName}” নামে পণ্য নেই — কোনটি বিক্রি করেছেন?`,
                options: similar.map((p) => ({
                  label: `${p.name} (স্টক ${tb(p.qty)})`,
                  updatedAction: { ...action, productName: p.name },
                })),
              }
            : undefined,
          editable: false,
        };
      }

      const total = action.total ?? round2(matched.price * action.qty);
      const paidNow =
        action.paidNow !== undefined ? Math.min(total, action.paidNow) : total;
      const due = round2(Math.max(0, total - paidNow));
      const snap = computeSaleCogsSnapshot(matched, action.qty);
      const overStock = action.qty > matched.qty;
      const needsCustomer = due > 0 && !action.customer;

      return {
        action,
        title: `পণ্য বিক্রি: ${matched.name} × ${tb(action.qty)}`,
        subtitle: `মোট ${money(total)}${
          due > 0
            ? ` · নগদ ${money(paidNow)} · বাকি ${money(due)}${
                action.customer ? ` (${action.customer})` : ''
              }`
            : ' · নগদ'
        }`,
        badge: 'পণ্য বিক্রি',
        tone: 'green',
        impactText: snap.costUnknown
          ? 'কেনা দাম অজানা — লাভ ৳ ০ ধরা হবে'
          : due > 0
            ? `কেনা খরচ ${money(snap.totalCogs || 0)} উঠে এলে লাভ আয়ে যোগ হবে · পাওনা ${money(due)}`
            : `পণ্য বিক্রির আয় ${money(round2(total - (snap.totalCogs || 0)))} যোগ হবে`,
        warningText: overStock
          ? `সতর্কতা: স্টকে আছে ${tb(matched.qty)} পিস`
          : needsCustomer
            ? 'বাকি বিক্রিতে কাস্টমারের নাম দিন'
            : undefined,
        reasonLine: action.reasonLine,
        priceHint: action.priceHint,
        editable: true,
      };
    }

    case 'add_debt': {
      const dtLabel = DEBT_TYPE_LABELS[action.debtType];
      const impactMap: Record<DebtType, string> = {
        sale_receivable: 'বাকি বিক্রি (পাওনা) — আদায় হলে লাভ আয়ে যোগ হবে',
        service_receivable: 'সার্ভিস পাওনা — আদায় হলে অন্যান্য আয়ে যোগ হবে',
        loan_given: 'ধার দিয়েছেন — আয় বা খরচে যোগ হয় না',
        purchase_payable: 'মহাজনের ক্রয় বাকি — পরিশোধে খরচে যোগ হয় না',
        expense_payable: 'বকেয়া খরচ — পরিশোধ করলে খরচে যোগ হবে',
        loan_taken: 'ধার নিয়েছেন — আয় বা খরচে যোগ হয় না',
      };
      return {
        action,
        title: `${dtLabel}: ${action.person}`,
        subtitle: `${money(action.amount)}${action.phone ? ` · ${tb(action.phone)}` : ''}${
          action.note ? ` · ${action.note}` : ''
        }`,
        badge: dtLabel,
        tone: action.debtType === 'loan_given' || action.debtType === 'sale_receivable' || action.debtType === 'service_receivable'
          ? 'green'
          : 'orange',
        impactText: impactMap[action.debtType],
        editable: true,
      };
    }

    case 'pay_debt': {
      const plan = planDebtPayment({
        debts: db.debts,
        sales: db.sales,
        direction: action.direction,
        amount: action.amount,
        date: action.date || todayStr,
        paymentIdPrefix: 'ai_preview',
        personName: action.person,
        typeFilter: action.debtTypeFilter,
      });

      if (plan.needsClarification) {
        return {
          action,
          title: `${action.direction === 'receive' ? 'পাওনা আদায়' : 'দেনা পরিশোধ'}: ${action.person}`,
          subtitle: money(action.amount),
          badge: 'বাকি পেমেন্ট',
          tone: 'neutral',
          impactText: plan.needsClarification.question,
          clarification: {
            question: plan.needsClarification.question,
            options: plan.needsClarification.options.map((opt) => ({
              label: opt.label,
              updatedAction: { ...action, debtTypeFilter: opt.filter },
            })),
          },
          editable: false,
        };
      }

      if (plan.allocations.length === 0) {
        const dtLabel = action.direction === 'receive' ? 'পাওনা' : 'দেনা';
        return {
          action,
          title: `${dtLabel} পেমেন্ট: ${action.person}`,
          subtitle: money(action.amount),
          badge: 'বাকি পেমেন্ট',
          tone: 'orange',
          impactText: `${action.person}-এর কোনো বাকি ${dtLabel} খুঁজে পাওয়া যায়নি`,
          warningText: `${action.person}-এর নামে খোলা ${dtLabel} নেই`,
          editable: false,
        };
      }

      const appliedTypes = Array.from(
        new Set(plan.allocations.map((a) => DEBT_TYPE_LABELS[getEffectiveDebtType(a.debt)])),
      ).join(', ');

      return {
        action,
        title: `${action.direction === 'receive' ? 'পাওনা আদায়' : 'দেনা পরিশোধ'}: ${action.person}`,
        subtitle: `${money(plan.totalApplied)} (${appliedTypes})`,
        badge: action.direction === 'receive' ? 'আদায়' : 'পরিশোধ',
        tone: action.direction === 'receive' ? 'green' : 'orange',
        impactText: plan.previewText,
        warningText:
          plan.excessAmount > 0
            ? `বাকির চেয়ে অতিরিক্ত ${money(plan.excessAmount)} প্রয়োগ হবে না`
            : undefined,
        editable: false,
      };
    }

    case 'upsert_product': {
      const qtyVal = action.qty ?? 1;
      const isSellPriceOnly = qtyVal === 0 && (action.price ?? 0) > 0 && action.costUnknown;
      return {
        action,
        title: action.createNewProduct
          ? `নতুন পণ্য: ${action.productName}`
          : `পণ্য তালিকা: ${action.productName}`,
        subtitle: isSellPriceOnly
          ? `বিক্রয়মূল্য ${money(action.price ?? 0)} · স্টক ০ পিস (ক্রয় নেই)`
          : `স্টক ${tb(qtyVal)} পিস · বিক্রি ${money(action.price ?? 0)}${
              action.costUnknown || !(action.cost && action.cost > 0)
                ? ' · কেনা দাম অজানা'
                : ` · কেনা ${money(action.cost)}`
            }`,
        badge: action.createNewProduct ? 'নতুন পণ্য' : 'পণ্য আপডেট',
        tone: 'neutral',
        impactText: isSellPriceOnly
          ? 'নতুন পণ্যের বিক্রয়মূল্য সেট হবে (কোনো ক্রয় বা খরচ নয়)'
          : 'পণ্যের স্টক ও দাম আপডেট হবে (খরচে নয়)',
        reasonLine: action.reasonLine,
        priceHint: action.priceHint,
        editable: true,
      };
    }

    case 'ask_clarification':
      return {
        action,
        title: 'স্পষ্টীকরণ প্রয়োজন',
        subtitle: action.question,
        badge: 'প্রশ্ন',
        tone: 'neutral',
        impactText: 'একটি বিকল্প বেছে নিন',
        editable: false,
      };

    case 'answer_question':
      return {
        action,
        title: 'উত্তর',
        subtitle: action.answer,
        badge: 'তথ্য',
        tone: 'neutral',
        impactText: 'কোনো ডেটা পরিবর্তন হবে না',
        editable: false,
      };
  }
}

export function toFormDraft(action: AiAction, db: AppData): FormDraft | null {
  const baseDate =
    'date' in action && typeof action.date === 'string' && action.date ? action.date : day();

  const blank = (type: FormDraft['type'], extra: Partial<FormDraft>): FormDraft => ({
    type,
    amt: 0,
    note: '',
    person: '',
    pid: db.prods[0]?.id || '',
    qty: 1,
    name: '',
    cost: 0,
    price: 0,
    phone: '',
    photo: '',
    date: baseDate,
    ...extra,
  });

  switch (action.type) {
    case 'add_other_income':
      return blank('income', { amt: action.amount, note: action.note });
    case 'add_expense':
      return blank('expense', {
        amt: action.amount,
        note: action.note,
        cat: action.category || guessExpenseCategory(action.note),
        personal: Boolean(action.personal || action.bucket === 'personal_expense'),
      });
    case 'add_purchase': {
      const prod = findBestProductMatch(action.productName, db.prods);
      const total = action.totalCost ?? round2((action.unitCost || 0) * action.qty);
      const unitCost = action.unitCost ?? (action.qty > 0 ? round2(total / action.qty) : 0);
      return blank('buy', {
        name: prod ? prod.name : action.productName,
        qty: action.qty,
        cost: unitCost,
        price: action.sellingPrice ?? prod?.price ?? 0,
        supplier: action.supplier,
        paidNow: action.paidNow,
        cat: 'পণ্য কেনা',
      });
    }
    case 'add_sale': {
      const prod = findBestProductMatch(action.productName, db.prods);
      const total = action.total ?? (prod ? round2(prod.price * action.qty) : 0);
      return blank('sale', {
        pid: prod?.id || db.prods[0]?.id || '',
        qty: action.qty,
        amt: total,
        person: action.customer || '',
        paidNow: action.paidNow,
      });
    }
    case 'add_debt':
      return blank(
        action.debtType === 'sale_receivable' ||
          action.debtType === 'service_receivable' ||
          action.debtType === 'loan_given'
          ? 'receive'
          : 'pay',
        {
          debtType: action.debtType,
          person: action.person,
          amt: action.amount,
          note: action.note || '',
          phone: action.phone || '',
          cat: action.category,
        },
      );
    case 'upsert_product':
      return blank('prod', {
        name: action.productName,
        qty: action.qty ?? 1,
        price: action.price ?? 0,
        cost: action.costUnknown ? 0 : action.cost ?? 0,
      });
    default:
      return null;
  }
}

export function isQuickSaveEligible(actions: AiAction[], db: AppData): boolean {
  if (actions.length !== 1) return false;
  const act = actions[0];
  if (act.type === 'ask_clarification' || act.type === 'answer_question') return false;
  // Never bypass Preview for newly created products, noisy STT buy recoveries, or inferred auto-classifications
  if ('createNewProduct' in act && act.createNewProduct) return false;
  if ('noisyBuyRecovered' in act && act.noisyBuyRecovered) return false;
  if ('isInferred' in act && act.isInferred) return false;
  const desc = describeAiAction(act, db);
  if (desc.warningText || desc.clarification) return false;
  if (act.type === 'add_sale') {
    const prod = findBestProductMatch(act.productName, db.prods);
    if (!prod) return false;
    const total = act.total ?? round2(prod.price * act.qty);
    if (total <= 0) return false;
  }
  return true;
}

// ─── AI Action Log & Preferences (per user localStorage) ─────────────────────

export interface AiActionLogEntry {
  id: string;
  timestampMs: number;
  rawText: string;
  summaries: string[];
  status: 'saved' | 'cancelled' | 'answered';
  quickSaved?: boolean;
}

const LOG_LIMIT = 40;

export function loadAiActionLog(uid: string): AiActionLogEntry[] {
  try {
    const raw = localStorage.getItem(`ah_ai_log_${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, LOG_LIMIT) : [];
  } catch {
    return [];
  }
}

export function saveAiActionLog(uid: string, entries: AiActionLogEntry[]): void {
  try {
    localStorage.setItem(`ah_ai_log_${uid}`, JSON.stringify(entries.slice(0, LOG_LIMIT)));
  } catch {
    // ignore storage errors
  }
}

export function loadQuickSavePref(uid: string): boolean {
  try {
    return localStorage.getItem(`ah_quick_save_${uid}`) === '1';
  } catch {
    return false;
  }
}

export function saveQuickSavePref(uid: string, enabled: boolean): void {
  try {
    localStorage.setItem(`ah_quick_save_${uid}`, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

// ─── 12 Bengali Examples for Help Sheet ──────────────────────────────────────

export interface AiHelpExample {
  category: string;
  command: string;
  hint: string;
}

export const AI_HELP_EXAMPLES: AiHelpExample[] = [
  {
    category: 'খরচ',
    command: 'আজ বিদ্যুৎ বিল ১,২০০ টাকা দিয়েছি',
    hint: 'চলতি খরচ হিসেবে সেভ হবে (বিদ্যুৎ খাত)',
  },
  {
    category: 'অন্যান্য আয়',
    command: 'সার্ভিসিং বাবদ ১,৫০০ টাকা পেয়েছি',
    hint: 'পণ্য বিক্রির বাইরে অন্যান্য আয়ে যোগ হবে',
  },
  {
    category: 'পণ্য কেনা',
    command: '৫ টা মটর ৫ হাজার করে কিনেছি',
    hint: 'স্টকে যোগ হবে — খরচে যোগ হবে না',
  },
  {
    category: 'পণ্য বিক্রি',
    command: '২ টা মটর ৬,৫০০ করে বিক্রি করেছি',
    hint: 'স্টক কমবে এবং লাভ আয়ে যোগ হবে',
  },
  {
    category: 'বাকি বিক্রি',
    command: 'রহিমের কাছে ১ টা মটর ৬,৫০০ টাকায় বাকি বিক্রি',
    hint: 'কাস্টমারের নামে “পাওনা-বিক্রি” তৈরি হবে',
  },
  {
    category: 'ধার দেওয়া (পাওনা)',
    command: 'আবিরকে ২,০০০ টাকা ধার দিয়েছি 01712345678',
    hint: '“ধার দিয়েছি” পাওনায় মোবাইল নম্বরসহ সেভ হবে',
  },
  {
    category: 'বাকি আদায়',
    command: 'আবির ৫০০ টাকা দিয়েছে',
    hint: 'পুরনো বাকি থেকে FIFO নিয়মে আদায় হবে',
  },
  {
    category: 'দেনা লেখা',
    command: 'আসিফ আমার কাছে দেড় হাজার টাকা পাবে',
    hint: 'আপনার দেনা তালিকায় সেভ হবে',
  },
  {
    category: 'একসাথে একাধিক হিসাব',
    command: 'চা নাস্তা ২০০ টাকা খরচ আর করিমের কাছে ৮০০ টাকা পাবো',
    hint: 'এক কথাতেই ২টি আলাদা হিসাব তৈরি ও প্রিভিউ',
  },
  {
    category: 'তারিখ ও গণনা (ফ্রি)',
    command: 'আড়াই হাজার এর ১০% কত',
    hint: 'AI খরচ ছাড়াই মুহূর্তে উত্তর দেবে',
  },
  {
    category: 'দিনের হিসাব (ফ্রি)',
    command: 'গতকালের হিসাব দেখাও',
    hint: 'নির্দিষ্ট দিনের আয়, খরচ ও নিট লাভ দেখাবে',
  },
  {
    category: 'মাসিক রিপোর্ট (ফ্রি)',
    command: 'এই মাসের হিসাব দেখাও',
    hint: 'সারাংশ দেখিয়ে রিপোর্ট ও চার্ট পেজে নিয়ে যাবে',
  },
];
