import type {
  AppData,
  CatalogBucket,
  CatalogItemDoc,
  ClassifierBucket,
  ExpenseCategory,
  MemoryBucket,
  PendingBucketClarification,
  Product,
  SpendBucket,
  UserItemRule,
} from '../types';
import {
  DEFAULT_PERSONAL_EXPENSE_KEYWORDS,
  DEFAULT_SHOP_EXPENSE_KEYWORDS,
} from './catalogLoader';
import { resolveExpenseCategory } from './categories';
import type { AiAction } from './aiTools';

export const BUCKET_CLARIFY_OPTIONS = [
  'বিক্রির পণ্য',
  'দোকান খরচ',
  'ব্যক্তিগত খরচ',
] as const;

export function normalizeToMemoryBucket(b: SpendBucket | MemoryBucket): MemoryBucket {
  if (b === 'product') return 'product_purchase';
  return b;
}

export function toSpendBucket(b: SpendBucket | MemoryBucket): SpendBucket {
  if (b === 'product_purchase' || b === 'product_sale' || b === 'product') return 'product';
  if (b === 'personal_expense') return 'personal_expense';
  return 'shop_expense';
}

export const BUCKET_META: Record<
  ClassifierBucket,
  { label: string; shortLabel: string; color: string; bg: string; border: string }
> = {
  product: {
    label: 'বিক্রির পণ্য',
    shortLabel: 'বিক্রির পণ্য',
    color: '#0A5E2F',
    bg: '#E8F7EE',
    border: '#A7DFBE',
  },
  product_purchase: {
    label: 'পণ্য ক্রয়',
    shortLabel: 'পণ্য ক্রয়',
    color: '#0A5E2F',
    bg: '#E8F7EE',
    border: '#A7DFBE',
  },
  product_sale: {
    label: 'পণ্য বিক্রি',
    shortLabel: 'পণ্য বিক্রি',
    color: '#047857',
    bg: '#ECFDF5',
    border: '#6EE7B7',
  },
  shop_expense: {
    label: 'দোকান খরচ',
    shortLabel: 'দোকান খরচ',
    color: '#B45309',
    bg: '#FEF3C7',
    border: '#FCD34D',
  },
  personal_expense: {
    label: 'ব্যক্তিগত খরচ',
    shortLabel: 'ব্যক্তিগত খরচ',
    color: '#6D28D9',
    bg: '#F3E8FF',
    border: '#D8B4FE',
  },
  income_other: {
    label: 'আয় / অন্যান্য',
    shortLabel: 'আয় / অন্যান্য',
    color: '#0369A1',
    bg: '#E0F2FE',
    border: '#BAE6FD',
  },
  other_income: {
    label: 'অন্যান্য আয়',
    shortLabel: 'অন্যান্য আয়',
    color: '#0369A1',
    bg: '#E0F2FE',
    border: '#BAE6FD',
  },
};

export function bucketFromOptionLabel(label: string): SpendBucket | null {
  const norm = normalizeBengaliText(label);
  if (!norm) return null;
  if (
    norm.includes('বিক্রির পণ্য') ||
    norm.includes('পণ্য') ||
    norm.includes('স্টক') ||
    norm.includes('product')
  ) {
    return 'product';
  }
  if (norm.includes('দোকান') || norm.includes('shop')) {
    return 'shop_expense';
  }
  if (norm.includes('ব্যক্তিগত') || norm.includes('নিজের') || norm.includes('personal')) {
    return 'personal_expense';
  }
  return null;
}

const BN_DIGIT_MAP: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

const STT_SPELL_MAP: Array<[RegExp, string]> = [
  [/[\u200B-\u200D\uFEFF]/g, ''],
  [/ব্যটারি|ব্যাটারী|বেটারি/g, 'ব্যাটারি'],
  [/ওষুদ|অসুধ|ঔষধ|ওশুধ/g, 'ওষুধ'],
  [/নাশতা/g, 'নাস্তা'],
  [/ইলেকট্রিক/g, 'বিদ্যুৎ'],
  [/সার্ভিসিং/g, 'সার্ভিস'],
  [/রিক্সা/g, 'রিকশা'],
  [/ডাক্তর/g, 'ডাক্তার'],
  [/ইন্জিন|এনজিন/g, 'ইঞ্জিন'],
  [/অয়েল/g, 'অয়েল'],
  [/ব্রেক প্যাডেল|ব্রেক পাদানী/g, 'ব্রেক প্যাডেল'],
];

export function bnToEnDigits(s: string): string {
  return s.replace(/[০-৯]/g, (ch) => BN_DIGIT_MAP[ch] ?? ch);
}

export function normalizeBengaliText(input: string): string {
  let t = String(input || '').normalize('NFC');
  t = bnToEnDigits(t);
  for (const [rx, rep] of STT_SPELL_MAP) {
    t = t.replace(rx, rep);
  }
  t = t
    .replace(/[-/–—()[\],।:;!?'"`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t;
}

const SUFFIX_ORDER = [
  'গুলোকে',
  'গুলিকে',
  'গুলোর',
  'গুলির',
  'গুলো',
  'গুলি',
  'দেরকে',
  'দের',
  'টার',
  'টির',
  'টায়',
  'টাতে',
  'টিতে',
  'টা',
  'টি',
  'খানা',
  'খানি',
  'ের',
  'কে',
  'তে',
  'য়ে',
  'য়ে',
  'র',
];

const VOWEL_E_STEMS: Record<string, string> = {
  ছেলের: 'ছেলে',
  ছেলেকে: 'ছেলে',
  মেয়ের: 'মেয়ে',
  মেয়ের: 'মেয়ে',
  মেয়েকে: 'মেয়ে',
  মেয়েকে: 'মেয়ে',
};

export function stripBengaliSuffix(word: string): string {
  const w = word.trim();
  if (!w) return '';
  if (VOWEL_E_STEMS[w]) return VOWEL_E_STEMS[w];
  for (const sfx of SUFFIX_ORDER) {
    if (w.endsWith(sfx) && w.length - sfx.length >= 2) {
      // Avoid breaking intrinsic -র on short roots like 'চার্জার', 'মটর', 'টার্প', 'পাউডার', 'কন্ট্রোলার', 'ফ্রিজার'
      if (
        sfx === 'র' &&
        /(?:জার|টার|টর|ডার|লার|পার|মার|কার|য়ার|য়ার|বার|সার|নার|ভার)$/.test(w)
      ) {
        continue;
      }
      return w.slice(0, w.length - sfx.length);
    }
  }
  return w;
}

export function stripBengaliSuffixes(phrase: string): string {
  const norm = normalizeBengaliText(phrase);
  if (!norm) return '';
  return norm
    .split(' ')
    .map((tok) => stripBengaliSuffix(tok))
    .filter(Boolean)
    .join(' ');
}

const NOISE_WORDS = new Set([
  'টাকা',
  'টাকায়',
  'টাকায়',
  'করে',
  'দরে',
  'প্রতি',
  'মোট',
  'নগদ',
  'নগদে',
  'বাকি',
  'বাকিতে',
  'কিনলাম',
  'কিনেছি',
  'কেনা',
  'ক্রয়',
  'এনেছি',
  'আনলাম',
  'তুলেছি',
  'করলাম',
  'করেছি',
  'দিয়েছি',
  'দিয়েছি',
  'দিলাম',
  'খরচ',
  'হয়েছে',
  'হয়েছে',
  'গেছে',
  'আজ',
  'আজকে',
  'গতকাল',
  'কাল',
  'কালকে',
  'একটা',
  'দুইটা',
  'তিনটা',
  'চারটা',
  'পাঁচটা',
  'টা',
  'টি',
  'পিস',
  'কেজি',
  'লিটার',
  'গ্রাম',
  'বোতল',
  'প্যাকেট',
  'ডজন',
  'সেট',
  'জোড়া',
  'মিটার',
  'ফুট',
  'হাজার',
  'শ',
  'শো',
  'দেড়',
  'আড়াই',
  'জন্য',
  'দিয়ে',
  'দিয়ে',
  'থেকে',
  'হতে',
]);

export function normalizeItemKey(raw: string): string {
  const norm = normalizeBengaliText(raw).toLowerCase();
  if (!norm) return '';
  const tokens = norm
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && !NOISE_WORDS.has(t));
  const cleaned = tokens.join(' ').trim();
  return stripBengaliSuffixes(cleaned || norm).toLowerCase();
}

export function levenshteinDistance(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  const dp: number[] = Array.from({ length: lb + 1 }, (_, i) => i);
  for (let i = 1; i <= la; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= lb; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = Math.min(prev, dp[j], dp[j - 1]) + 1;
      }
      prev = temp;
    }
  }
  return dp[lb];
}

export function levenshteinRatio(a: string, b: string): number {
  const sa = a.trim();
  const sb = b.trim();
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  const maxLen = Math.max(sa.length, sb.length);
  if (maxLen === 0) return 1;
  const dist = levenshteinDistance(sa, sb);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Computes similarity score [0..1] between user item phrase and a candidate item phrase/alias.
 * Distinguishes exact/full matches (>= 0.94) from single-token partial overlaps (~0.68..0.82).
 */
export function fuzzyItemScore(queryRaw: string, candidateRaw: string): {
  score: number;
  exactOrFull: boolean;
} {
  const qNorm = normalizeBengaliText(queryRaw).toLowerCase();
  const cNorm = normalizeBengaliText(candidateRaw).toLowerCase();
  if (!qNorm || !cNorm) return { score: 0, exactOrFull: false };
  if (qNorm === cNorm) return { score: 1, exactOrFull: true };

  const qStrip = stripBengaliSuffixes(qNorm).toLowerCase();
  const cStrip = stripBengaliSuffixes(cNorm).toLowerCase();
  if (qStrip === cStrip) return { score: 0.98, exactOrFull: true };

  // Token sets (both unstripped and stripped)
  const qToks = qStrip.split(' ').filter((t) => t.length >= 2);
  const cToks = cStrip.split(' ').filter((t) => t.length >= 2);
  if (!qToks.length || !cToks.length) return { score: 0, exactOrFull: false };

  // Full candidate tokens contained inside query tokens (e.g. "অরিজিনাল ইঞ্জিন অয়েল" matches "ইঞ্জিন অয়েল")
  const cInQ = cToks.every((ct) =>
    qToks.some((qt) => qt === ct || (qt.length >= 4 && ct.length >= 4 && levenshteinRatio(qt, ct) >= 0.85)),
  );
  if (cInQ) {
    const bonus = Math.min(0.05, cToks.length * 0.02);
    return { score: Math.min(0.97, 0.9 + bonus), exactOrFull: true };
  }

  // Exact query tokens contained inside candidate tokens (e.g. query "ব্যাটারি" vs "ব্যাটারি প্যাক ৪৮ ভোল্ট")
  const qInC = qToks.every((qt) =>
    cToks.some((ct) => ct === qt || (qt.length >= 4 && ct.length >= 4 && levenshteinRatio(qt, ct) >= 0.86)),
  );
  if (qInC) {
    const coverage = qToks.length / cToks.length;
    if (coverage >= 0.8) {
      return { score: 0.94, exactOrFull: true };
    }
    return { score: 0.65 + coverage * 0.2, exactOrFull: false };
  }

  // Overall token overlap + full-string Levenshtein for STT spelling variants
  let matchedCount = 0;
  for (const qt of qToks) {
    let bestTok = 0;
    for (const ct of cToks) {
      if (qt === ct) {
        bestTok = 1;
        break;
      }
      if (qt.length >= 3 && ct.length >= 3) {
        const sim = levenshteinRatio(qt, ct);
        if (sim > bestTok) bestTok = sim;
      }
    }
    if (bestTok >= 0.8) matchedCount += bestTok;
  }

  const tokenF1 =
    matchedCount > 0 ? (2 * matchedCount) / (qToks.length + cToks.length) : 0;
  const fullLev =
    qStrip.length >= 4 && cStrip.length >= 4 ? levenshteinRatio(qStrip, cStrip) : 0;
  const best = Math.max(tokenF1, fullLev >= 0.8 ? fullLev : 0);

  return {
    score: best,
    exactOrFull: best >= 0.9,
  };
}

export interface ExtractedSpendEntities {
  rawText: string;
  normalizedText: string;
  amt: number;
  qty: number;
  unitLabel: string;
  hasExplicitQty: boolean;
  isPerUnit: boolean;
  unitCost: number;
  totalCost: number;
  paidNow?: number;
  isCreditBuy: boolean;
  hasBuyCue: boolean;
  hasSpendCue: boolean;
  hasProductBias: boolean;
  hasShopBias: boolean;
  hasPersonalBias: boolean;
  itemPhrase: string;
  normalizedItemKey: string;
  supplier: string;
  date?: string;
}

const QTY_UNITS_RX =
  /(\d+(?:\.\d+)?)\s*(টা|টি|পিস|কেজি|লিটার|গ্রাম|বোতল|প্যাকেট|ডজন|সেট|জোড়া|মিটার|ফুট|হালি)(?=$|\s|[,।!?])/;

export function extractSpendEntities(
  rawText: string,
  parseNumberFn?: (s: string) => number,
  extractDateFn?: (s: string) => string | undefined,
): ExtractedSpendEntities {
  const norm = normalizeBengaliText(rawText);
  const date = extractDateFn ? extractDateFn(rawText) : undefined;

  // Replace Bengali word numbers if needed
  let working = norm
    .replace(/দেড়\s*হাজার/g, '1500')
    .replace(/আড়াই\s*হাজার/g, '2500')
    .replace(/(\d+(?:\.\d+)?)\s*হাজার/g, (_, n) => String(Math.round(Number(n) * 1000)))
    .replace(/(\d+(?:\.\d+)?)\s*(?:হাজার|শো|শ)(?=$|\s|[,।!?])/g, (m, n) =>
      m.includes('হাজার') ? String(Math.round(Number(n) * 1000)) : String(Math.round(Number(n) * 100)),
    )
    .replace(/(^|\s)একটা(?=$|\s|[,।!?])/g, '$11টা')
    .replace(/(^|\s)দুইটা(?=$|\s|[,।!?])/g, '$12টা')
    .replace(/(^|\s)তিনটা(?=$|\s|[,।!?])/g, '$13টা')
    .replace(/(^|\s)চারটা(?=$|\s|[,।!?])/g, '$14টা')
    .replace(/(^|\s)পাঁচটা(?=$|\s|[,।!?])/g, '$15টা');

  // Remove phone numbers before numeric extraction
  working = working.replace(/\b01[3-9]\d{8}\b/g, ' ');

  const qtyMatch = working.match(QTY_UNITS_RX);
  const hasExplicitQty = Boolean(qtyMatch);
  const qty = qtyMatch ? Math.max(1, Number(qtyMatch[1])) : 1;
  const unitLabel = qtyMatch ? qtyMatch[2] : '';

  const perUnitMatch = working.match(/(\d+(?:\.\d+)?)\s*(?:টাকা\s*)?(?:করে|দরে|প্রতি)/);
  const isPerUnit = Boolean(perUnitMatch);

  // Extract paidNow if partial payment mentioned
  const paidMatch = working.match(/(?:নগদ|নগদে|দিয়েছি|দিয়েছি|অ্যাডভান্স)\s*(\d+(?:\.\d+)?)/);
  const paidNow = paidMatch ? Number(paidMatch[1]) : undefined;
  const isCreditBuy = /বাকি(?:তে)?|পরে\s*দেবো|পরে\s*দিবো/.test(working);

  // Clean working string for extracting non-qty currency amount
  const withoutQty = qtyMatch
    ? working.replace(qtyMatch[0], ' ')
    : working;

  let unitCost = 0;
  let totalCost = 0;
  let amt = 0;

  if (perUnitMatch) {
    unitCost = Math.round(Number(perUnitMatch[1]));
    totalCost = Math.round(unitCost * qty);
    amt = totalCost;
  } else {
    const nums = [...withoutQty.matchAll(/(\d+(?:\.\d+)?)/g)]
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (nums.length > 0) {
      totalCost = Math.round(nums[0]);
      amt = totalCost;
      unitCost = qty > 0 ? Math.round((totalCost / qty) * 100) / 100 : totalCost;
    } else if (parseNumberFn) {
      const parsed = parseNumberFn(withoutQty);
      if (parsed > 0) {
        totalCost = parsed;
        amt = parsed;
        unitCost = qty > 0 ? Math.round((totalCost / qty) * 100) / 100 : totalCost;
      }
    }
  }

  // Extract supplier if phrased cleanly
  let supplier = '';
  const supMatch = rawText.match(
    /(?:সাপ্লায়ার|মহাজন|ডিলার|দোকান)\s*([^\s,।]+?)(?:ের\s*কাছ|র\s*কাছ|\s+থেকে)/,
  );
  if (supMatch) supplier = supMatch[1].trim();

  // Extract item phrase by removing dates, verbs, currency & qty tokens (Unicode-safe, no \b on Bengali)
  const phrasePre = normalizeBengaliText(rawText)
    .replace(/\b01[3-9]\d{8}\b/g, ' ')
    .replace(/দেড়\s*হাজার|আড়াই\s*হাজার/g, ' ')
    .replace(/(\d+(?:\.\d+)?)\s*(?:হাজার|শো|শ)(?=$|\s|[,।!?])/g, ' ')
    .replace(new RegExp(QTY_UNITS_RX.source, 'g'), ' ')
    .replace(/\d+(?:\.\d+)?/g, ' ')
    .replace(/(?:দোকানের|বাসার|নিজের|বিক্রির|স্টকের)\s*জন্য/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const phraseSrc = phrasePre
    .split(/\s+/)
    .filter((tok) => tok && !NOISE_WORDS.has(tok))
    .join(' ')
    .trim();

  const itemPhrase = phraseSrc || normalizeItemKey(rawText);
  const normalizedItemKey = normalizeItemKey(itemPhrase);

  const hasBuyCue = /কিনলাম|কিনেছি|এনেছি|আনলাম|ক্রয়|কেনা|তুলেছি|স্টক|অর্ডার/.test(working);
  const hasSpendCue = /খরচ|বিল|ভাড়া|বেতন|করলাম|দিয়েছি|দিয়েছি|দিলাম|গেছে|হয়েছে|হয়েছে/.test(
    working,
  );
  const hasProductBias = /বিক্রির\s*জন্য|স্টক|মাল\s*তুলে|হোলসেল|পাইকারি|পণ্য/.test(working);
  const hasShopBias = /দোকান(?:ের)?(?:\s*জন্য)?|গ্যারেজ(?:ের)?|অফিস(?:ের)?/.test(working);
  const hasPersonalBias = /বাসার\s*জন্য|পরিবার(?:ের)?|নিজের\s*জন্য|ব্যক্তিগত|ছেলের|মেয়ের|মেয়ের|বাচ্চার|সংসার/.test(
    working,
  );

  return {
    rawText,
    normalizedText: working,
    amt,
    qty,
    unitLabel,
    hasExplicitQty,
    isPerUnit,
    unitCost,
    totalCost,
    paidNow,
    isCreditBuy,
    hasBuyCue,
    hasSpendCue,
    hasProductBias,
    hasShopBias,
    hasPersonalBias,
    itemPhrase,
    normalizedItemKey,
    supplier,
    date,
  };
}

export interface CatalogCandidateMatch {
  item: CatalogItemDoc;
  score: number;
  matchedTerm: string;
  exactOrFull: boolean;
}

export interface BucketClassifierContext {
  products: Product[];
  catalogItems: CatalogItemDoc[];
  userRules: UserItemRule[];
  shopExpenseKeywords?: string[];
  personalExpenseKeywords?: string[];
}

export interface BucketClassificationResult {
  kind: 'resolved' | 'ask';
  bucket?: SpendBucket;
  category?: ExpenseCategory;
  matchedProduct?: Product;
  matchedCatalogItem?: CatalogItemDoc;
  matchedRule?: UserItemRule;
  candidates: CatalogCandidateMatch[];
  shopKwMatches: string[];
  personalKwMatches: string[];
  entities: ExtractedSpendEntities;
  reason: string;
  question?: string;
  options?: string[];
  pendingClarification?: PendingBucketClarification;
  action?: AiAction;
}

const QUALIFIER_PAREN_RX =
  /^(?:ফ্রন্ট|রিয়ার|ফ্রন্ট\/রিয়ার|সামনে|সামনের|পিছনে|পিছনের|ডান|বাম|উপর|নিচ|ছোট|বড়|মাঝারি|জোড়া|সেট|ইউনিভার্সাল|অরিজিনাল)$/;

function getAllCatalogTerms(item: CatalogItemDoc): string[] {
  const terms: string[] = [];
  const rawList = [item.name, ...(item.aliases || [])];
  for (const r of rawList) {
    const clean = String(r || '').trim();
    if (!clean) continue;
    terms.push(clean);
    // Split parenthetical aliases e.g. "ব্রেক ফ্লুইড (ব্রেক অয়েল)" -> "ব্রেক ফ্লুইড" & "ব্রেক অয়েল",
    // skipping pure positional qualifiers like "(রিয়ার)" or "(ফ্রন্ট/রিয়ার)"
    const paren = clean.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (paren) {
      const basePart = paren[1].trim();
      const innerPart = paren[2].trim();
      terms.push(basePart);
      if (!QUALIFIER_PAREN_RX.test(innerPart)) {
        terms.push(innerPart);
      }
      // Split slash aliases on basePart e.g. "টেল লাইট / ব্রেক লাইট"
      if (basePart.includes('/')) {
        for (const part of basePart.split('/')) {
          if (part.trim().length >= 2 && !QUALIFIER_PAREN_RX.test(part.trim())) {
            terms.push(part.trim());
          }
        }
      }
    } else if (clean.includes('/')) {
      for (const part of clean.split('/')) {
        if (part.trim().length >= 2 && !QUALIFIER_PAREN_RX.test(part.trim())) {
          terms.push(part.trim());
        }
      }
    }
  }
  return Array.from(new Set(terms));
}

export function matchCatalogCandidates(
  itemPhrase: string,
  rawText: string,
  catalogItems: CatalogItemDoc[],
  limit = 6,
): CatalogCandidateMatch[] {
  const q1 = itemPhrase.trim();
  const q2 = normalizeBengaliText(rawText);
  if (!q1 && !q2) return [];
  const q2StripPadded = q2 ? ` ${stripBengaliSuffixes(q2).toLowerCase()} ` : '';

  const matches: CatalogCandidateMatch[] = [];
  for (const item of catalogItems) {
    const terms = getAllCatalogTerms(item);
    let bestScore = 0;
    let bestTerm = item.name;
    let bestExact = false;

    for (const term of terms) {
      const r1 = q1 ? fuzzyItemScore(q1, term) : { score: 0, exactOrFull: false };
      if (r1.score > bestScore) {
        bestScore = r1.score;
        bestTerm = term;
        bestExact = r1.exactOrFull;
      }
      // Test whole-token phrase presence in full normalized sentence (strict word boundaries, never middle-of-word substring)
      if (q2 && q2 !== q1) {
        const termNorm = stripBengaliSuffixes(term).toLowerCase();
        if (termNorm.length >= 3 && q2StripPadded.includes(` ${termNorm} `)) {
          const boost = Math.min(0.95, 0.85 + Math.min(0.1, termNorm.length * 0.008));
          if (boost > bestScore) {
            bestScore = boost;
            bestTerm = term;
            bestExact = true;
          }
        }
      }
    }

    if (bestScore >= 0.65) {
      matches.push({
        item,
        score: bestScore,
        matchedTerm: bestTerm,
        exactOrFull: bestExact,
      });
    }
  }

  // Generic compound-noun consensus fallback (e.g. "মুরগির মাংস" where both 'মুরগি' & 'মাংস' appear in 'personal' items)
  if (matches.length === 0 && q1) {
    const qToks = stripBengaliSuffixes(q1)
      .toLowerCase()
      .split(' ')
      .filter((t) => t.length >= 3);
    if (qToks.length >= 2) {
      const tokenHitsByTok = qToks.map((qt) =>
        catalogItems.filter((item) => {
          const itemWords = stripBengaliSuffixes(
            `${item.name} ${(item.aliases || []).join(' ')}`,
          )
            .toLowerCase()
            .split(' ');
          return itemWords.some((iw) => iw === qt);
        }),
      );
      if (tokenHitsByTok.every((hits) => hits.length > 0)) {
        const allItems = tokenHitsByTok.flat();
        const buckets = new Set<CatalogBucket>(allItems.map((it) => it.bucket));
        if (buckets.size === 1) {
          const soleBucket = [...buckets][0];
          if (soleBucket === 'personal' || soleBucket === 'product') {
            matches.push({
              item: allItems[0],
              score: 0.72,
              matchedTerm: allItems[0].name,
              exactOrFull: false,
            });
          }
        }
      }
    }
  }

  matches.sort((a, b) => {
    if (b.exactOrFull !== a.exactOrFull) return b.exactOrFull ? 1 : -1;
    return b.score - a.score;
  });

  return matches.slice(0, limit);
}

function matchKeywordList(
  normalizedSentence: string,
  normalizedPhrase: string,
  keywords: string[],
): string[] {
  const sorted = [...keywords].sort((a, b) => b.length - a.length);
  const hits: string[] = [];
  let remainingSentence = ` ${stripBengaliSuffixes(normalizedSentence).toLowerCase()} `;
  const phraseStrip = ` ${stripBengaliSuffixes(normalizedPhrase).toLowerCase()} `;

  for (const kw of sorted) {
    const kwStrip = stripBengaliSuffixes(kw).toLowerCase();
    if (!kwStrip) continue;
    const exactInSent =
      remainingSentence.includes(` ${kwStrip} `) ||
      normalizeBengaliText(normalizedSentence).toLowerCase().includes(normalizeBengaliText(kw).toLowerCase());
    const exactInPhrase = phraseStrip.includes(` ${kwStrip} `);
    if (exactInSent || exactInPhrase) {
      hits.push(kw);
      // Consume longest keyword match so "বাসা ভাড়া" doesn't also trigger "ভাড়া"
      remainingSentence = remainingSentence.replaceAll(kwStrip, ' ');
    }
  }
  return hits;
}

export function matchUserLearnedRule(
  itemPhrase: string,
  rawText: string,
  userRules: UserItemRule[],
): UserItemRule | undefined {
  if (!userRules.length) return undefined;
  const key = normalizeItemKey(itemPhrase);
  const fullKey = normalizeItemKey(rawText);

  // Exact match first
  for (const rule of userRules) {
    const rKey = normalizeItemKey(rule.normalizedItem || rule.displayName);
    if (!rKey) continue;
    if (rKey === key || rKey === fullKey) return rule;
  }

  // Fuzzy match >= 0.88
  let bestRule: UserItemRule | undefined;
  let bestScore = 0;
  for (const rule of userRules) {
    const rKey = normalizeItemKey(rule.normalizedItem || rule.displayName);
    if (!rKey) continue;
    const s1 = key ? fuzzyItemScore(key, rKey).score : 0;
    const s2 = fullKey ? fuzzyItemScore(fullKey, rKey).score : 0;
    const s = Math.max(s1, s2);
    if (s >= 0.88 && s > bestScore) {
      bestScore = s;
      bestRule = rule;
    }
  }
  return bestRule;
}

function matchUserProduct(
  itemPhrase: string,
  rawText: string,
  products: Product[],
): Product | undefined {
  if (!products.length) return undefined;
  const qKey = normalizeItemKey(itemPhrase);
  const rawStrip = stripBengaliSuffixes(rawText).toLowerCase();

  let best: Product | undefined;
  let bestScore = 0;
  for (const p of products) {
    const pKey = normalizeItemKey(p.name);
    if (!pKey) continue;
    if (qKey === pKey || rawStrip.includes(` ${pKey} `) || normalizeBengaliText(p.name) === normalizeBengaliText(itemPhrase)) {
      return p;
    }
    const { score, exactOrFull } = fuzzyItemScore(itemPhrase || rawText, p.name);
    if ((exactOrFull || score >= 0.84) && score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

function buildExpenseNote(entities: ExtractedSpendEntities, fallback = 'খরচ'): string {
  // Keep meaningful phrase from raw text minus digits/verbs if concise
  const cleaned = entities.rawText
    .normalize('NFC')
    .replace(/\b01[3-9]\d{8}\b/g, ' ')
    .replace(/(\d+(?:\.\d+)?|[০-৯]+(?:\.[০-৯]+)?)\s*(?:হাজার|শো|শ)?\s*(?:টাকা(?:য়|য়)?)?/g, ' ')
    .split(/\s+/)
    .filter(
      (tok) =>
        tok &&
        !/^(?:আজ|আজকে|গতকাল|কাল|কালকে|করলাম|করেছি|দিয়েছি|দিয়েছি|দিলাম|খরচ|হয়েছে|হয়েছে|গেছে|কিনলাম|কিনেছি|এনেছি|আনলাম)$/.test(
          tok,
        ),
    )
    .join(' ')
    .trim();
  const res = cleaned || entities.itemPhrase || fallback;
  return res.slice(0, 120);
}

export function buildResolvedSpendAction(
  bucket: SpendBucket,
  entities: ExtractedSpendEntities,
  matchedProduct?: Product,
  matchedCatalogItem?: CatalogItemDoc,
  categoryOverride?: ExpenseCategory,
): AiAction {
  const itemKey = entities.normalizedItemKey || normalizeItemKey(entities.itemPhrase || entities.rawText);
  const displayName =
    matchedProduct?.name ||
    matchedCatalogItem?.name ||
    entities.itemPhrase ||
    buildExpenseNote(entities, 'পণ্য');

  if (bucket === 'product') {
    const qty = Math.max(1, entities.qty || 1);
    const totalCost = Math.max(0, Math.round(entities.totalCost || entities.amt || 0));
    const unitCost =
      entities.unitCost > 0
        ? entities.unitCost
        : qty > 0 && totalCost > 0
          ? Math.round((totalCost / qty) * 100) / 100
          : 0;
    const paidNow =
      entities.paidNow !== undefined
        ? Math.min(totalCost, Math.max(0, entities.paidNow))
        : entities.isCreditBuy
          ? 0
          : totalCost;

    return {
      type: 'add_purchase',
      productName: matchedProduct?.name || entities.itemPhrase || displayName,
      qty,
      unitCost,
      totalCost,
      paidNow,
      ...(entities.supplier ? { supplier: entities.supplier } : {}),
      ...(entities.date ? { date: entities.date } : {}),
      matchedItemKey: itemKey,
      matchedItemName: displayName,
    };
  }

  const personal = bucket === 'personal_expense';
  const note = buildExpenseNote(entities, personal ? 'ব্যক্তিগত খরচ' : 'দোকান খরচ');
  const category =
    categoryOverride || resolveExpenseCategory(undefined, note);

  return {
    type: 'add_expense',
    amount: Math.max(0, Math.round(entities.amt || entities.totalCost || 0)),
    note,
    category,
    personal,
    bucket,
    matchedItemKey: itemKey,
    matchedItemName: entities.itemPhrase || displayName,
    ...(entities.date ? { date: entities.date } : {}),
  };
}

export function classifySpendingClause(
  rawText: string,
  ctx: BucketClassifierContext,
  parseNumberFn?: (s: string) => number,
  extractDateFn?: (s: string) => string | undefined,
): BucketClassificationResult {
  const entities = extractSpendEntities(rawText, parseNumberFn, extractDateFn);
  const shopKws = ctx.shopExpenseKeywords?.length
    ? ctx.shopExpenseKeywords
    : DEFAULT_SHOP_EXPENSE_KEYWORDS;
  const personalKws = ctx.personalExpenseKeywords?.length
    ? ctx.personalExpenseKeywords
    : DEFAULT_PERSONAL_EXPENSE_KEYWORDS;

  // 1. User's learned rules OVERRIDE everything (unless flagged conflict while still inferred)
  const learned = matchUserLearnedRule(entities.itemPhrase, rawText, ctx.userRules);
  if (learned && !learned.conflict) {
    const spendBucket = toSpendBucket(learned.bucket);
    const matchedProd =
      spendBucket === 'product'
        ? matchUserProduct(entities.itemPhrase, rawText, ctx.products)
        : undefined;
    const action = buildResolvedSpendAction(
      spendBucket,
      entities,
      matchedProd,
      undefined,
      learned.category,
    );
    const bucketLabel = BUCKET_META[learned.bucket]?.label || BUCKET_META[spendBucket].label;
    const isInferred = learned.source === 'inferred';
    const isCorrected = learned.source === 'user_corrected';
    const reasonLine = isCorrected
      ? `আপনার ঠিক করা নিয়ম → ${bucketLabel}`
      : isInferred
        ? `আগে এটা ${bucketLabel} হিসেবে লেখা হয়েছে → ${bucketLabel}`
        : `আগে নিশ্চিত করা নিয়ম → ${bucketLabel}`;
    const annotatedAction: AiAction =
      action.type === 'add_expense' || action.type === 'add_purchase'
        ? {
            ...action,
            reasonLine,
            ...(isInferred ? { isInferred: true } : {}),
          }
        : action;
    return {
      kind: 'resolved',
      bucket: spendBucket,
      category: learned.category,
      matchedProduct: matchedProd,
      matchedRule: learned,
      candidates: [],
      shopKwMatches: [],
      personalKwMatches: [],
      entities,
      reason: reasonLine,
      action: annotatedAction,
    };
  }
  if (learned?.conflict) {
    return buildAskResult(
      entities,
      [],
      [],
      [],
      undefined,
      `“${learned.displayName}” আগে একাধিক খাতে ব্যবহৃত হয়েছে`,
    );
  }

  // 2. Match shop & personal keywords (consumes longest matches cleanly)
  // Avoid triggering personal "বাজার" if user says "বাজার থেকে কিনেছি" for a clearly tagged product? Handle below!
  const personalMatchesRaw = matchKeywordList(entities.normalizedText, entities.itemPhrase, personalKws);
  const shopMatchesRaw = matchKeywordList(
    // Remove personal keyword substrings first so "বাসা ভাড়া" never triggers shop "ভাড়া"
    personalMatchesRaw.reduce(
      (acc, kw) => acc.replaceAll(stripBengaliSuffixes(kw).toLowerCase(), ' '),
      entities.normalizedText,
    ),
    entities.itemPhrase,
    shopKws,
  );

  // Also check running shop utility/rent/salary/transport phrases cleanly
  // (e.g. "রিকশা ভাড়া", "কারেন্ট বিল", "ভ্যান ভাড়া", "অটো ভাড়া", "সিএনজি ভাড়া")
  const hasRunningShopPattern =
    /(?:বিদ্যুৎ|কারেন্ট|মিটার|গ্যাস|পানি(?:র)?\s*বিল|দোকান\s*ভাড়া|গ্যারেজ\s*ভাড়া|বেতন|মজুরি|রিকশা\s*ভাড়া|ভ্যান\s*ভাড়া|অটো\s*ভাড়া|সিএনজি\s*ভাড়া|যাতায়াত|চা[\s-]*নাস্তা|ইন্টারনেট|ওয়াইফাই|রিচার্জ|ঝাড়ু|পরিষ্কার|ট্রাক\s*ভাড়া|গাড়ি\s*ভাড়া|কুরিয়ার)/.test(
      entities.normalizedText,
    ) && !entities.hasPersonalBias;

  if (hasRunningShopPattern && shopMatchesRaw.length === 0) {
    shopMatchesRaw.push('দোকান খরচ');
  }

  // 3. Match user's existing inventory products
  const matchedProduct = matchUserProduct(entities.itemPhrase, rawText, ctx.products);

  // 4. Match shared catalog candidates
  const candidates = matchCatalogCandidates(entities.itemPhrase, rawText, ctx.catalogItems, 8);

  const exactOrFullCands = candidates.filter((c) => c.exactOrFull);
  const effectiveCands = exactOrFullCands.length > 0 ? exactOrFullCands : candidates;

  const catalogBuckets = new Set<CatalogBucket>(effectiveCands.map((c) => c.item.bucket));
  const hasCatalogProduct = catalogBuckets.has('product');
  const hasCatalogPersonal = catalogBuckets.has('personal');
  const hasCatalogAsk = catalogBuckets.has('ask');

  const topProdCand = effectiveCands.find((c) => c.item.bucket === 'product')?.item;
  const topPersCand = effectiveCands.find((c) => c.item.bucket === 'personal')?.item;
  const topAskCand = effectiveCands.find((c) => c.item.bucket === 'ask')?.item;

  // Explicit context biases from user wording
  if (entities.hasPersonalBias && !entities.hasProductBias && !entities.hasShopBias) {
    const action = buildResolvedSpendAction('personal_expense', entities, undefined, topPersCand);
    return {
      kind: 'resolved',
      bucket: 'personal_expense',
      matchedCatalogItem: topPersCand,
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'ব্যক্তিগত/পারিবারিক উল্লেখ',
      action,
    };
  }

  if (entities.hasProductBias && !entities.hasPersonalBias && !entities.hasShopBias) {
    const action = buildResolvedSpendAction('product', entities, matchedProduct, topProdCand);
    return {
      kind: 'resolved',
      bucket: 'product',
      matchedProduct,
      matchedCatalogItem: topProdCand,
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'বিক্রির পণ্য/স্টক উল্লেখ',
      action,
    };
  }

  if (entities.hasShopBias && !entities.hasPersonalBias && !entities.hasProductBias) {
    const action = buildResolvedSpendAction('shop_expense', entities, undefined);
    return {
      kind: 'resolved',
      bucket: 'shop_expense',
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'দোকানের খরচ উল্লেখ',
      action,
    };
  }

  const productSignal = Boolean(matchedProduct) || hasCatalogProduct;
  const personalSignal = personalMatchesRaw.length > 0 || hasCatalogPersonal;
  const shopSignal = shopMatchesRaw.length > 0;

  // If catalog explicitly marked exact/strong candidate as 'ask' (e.g., "ইঞ্জিন অয়েল", "চিনি", "কলম", "মাস্ক", "ব্যাটারি সেল"),
  // ask ONE short question with 3 buttons — UNLESS user's own product matched strongly (above handles learned rules).
  if (
    hasCatalogAsk &&
    !matchedProduct &&
    !shopSignal &&
    !personalSignal &&
    (exactOrFullCands.some((c) => c.item.bucket === 'ask') || !hasCatalogProduct)
  ) {
    return buildAskResult(entities, candidates, shopMatchesRaw, personalMatchesRaw, topAskCand, 'ক্যাটালগে দ্বৈত ব্যবহারের আইটেম (ask)');
  }

  // Special case: partial match like "ব্যাটারি" hits catalog products ("ব্যাটারি প্যাক ৪৮ ভোল্ট", etc.)
  // AND loosely hits "ব্যাটারি সেল" (ask), with quantity or price per piece ("৫টা ব্যাটারি ৪০০০ করে", "৩টা ব্যাটারি ৪০০০ করে এনেছি")
  if (
    productSignal &&
    (entities.hasExplicitQty || entities.isPerUnit) &&
    !personalSignal &&
    !shopSignal &&
    !exactOrFullCands.some((c) => c.item.bucket === 'ask')
  ) {
    const action = buildResolvedSpendAction('product', entities, matchedProduct, topProdCand);
    return {
      kind: 'resolved',
      bucket: 'product',
      matchedProduct,
      matchedCatalogItem: topProdCand,
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'পণ্য + পরিমাণ/একক দাম মিলেছে',
      action,
    };
  }

  // Check multi-bucket conflict (matched in >= 2 distinct buckets)
  const activeBucketsCount =
    (productSignal ? 1 : 0) + (personalSignal ? 1 : 0) + (shopSignal ? 1 : 0);

  if (activeBucketsCount >= 2) {
    return buildAskResult(
      entities,
      candidates,
      shopMatchesRaw,
      personalMatchesRaw,
      topAskCand || topProdCand || topPersCand,
      'একাধিক খাতে মিলে যাওয়ায় নিশ্চিত করা হচ্ছে',
    );
  }

  // Pure Personal Expense
  if (personalSignal && !productSignal && !shopSignal) {
    const action = buildResolvedSpendAction('personal_expense', entities, undefined, topPersCand);
    return {
      kind: 'resolved',
      bucket: 'personal_expense',
      matchedCatalogItem: topPersCand,
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'ব্যক্তিগত/সংসার খাতের আইটেম',
      action,
    };
  }

  // Pure Shop Expense
  if (shopSignal && !productSignal && !personalSignal) {
    const action = buildResolvedSpendAction('shop_expense', entities, undefined);
    return {
      kind: 'resolved',
      bucket: 'shop_expense',
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'দোকান পরিচালনার খরচ',
      action,
    };
  }

  // Pure Product (even without explicit qty if exact shop product or catalog product + buy cue & amount)
  if (productSignal && (matchedProduct || (entities.hasBuyCue && entities.amt > 0))) {
    const action = buildResolvedSpendAction('product', entities, matchedProduct, topProdCand);
    return {
      kind: 'resolved',
      bucket: 'product',
      matchedProduct,
      matchedCatalogItem: topProdCand,
      candidates,
      shopKwMatches: shopMatchesRaw,
      personalKwMatches: personalMatchesRaw,
      entities,
      reason: 'দোকানের বিক্রির পণ্য',
      action,
    };
  }

  // Unknown or ambiguous item -> Ask ONE short question with 3 tappable buttons
  return buildAskResult(
    entities,
    candidates,
    shopMatchesRaw,
    personalMatchesRaw,
    topProdCand || topPersCand || topAskCand,
    productSignal ? 'পরিমাণ বা ব্যবহার পরিষ্কার নয়' : 'নতুন/অজানা আইটেম',
  );
}

function buildAskResult(
  entities: ExtractedSpendEntities,
  candidates: CatalogCandidateMatch[],
  shopKwMatches: string[],
  personalKwMatches: string[],
  matchedCatalogItem: CatalogItemDoc | undefined,
  reason: string,
): BucketClassificationResult {
  const displayName =
    entities.itemPhrase ||
    matchedCatalogItem?.name ||
    buildExpenseNote(entities, 'এই খরচটি');
  const itemKey = normalizeItemKey(displayName);
  const amtText =
    entities.amt > 0
      ? ` (৳${bnEnFormat(entities.amt)})`
      : entities.hasExplicitQty
        ? ` (${bnEnFormat(entities.qty)} ${entities.unitLabel || 'টি'})`
        : '';

  const question = `"${displayName}"${amtText} — এটি কোন খাতে হিসাব করবো?`;

  const pendingClarification: PendingBucketClarification = {
    rawText: entities.rawText,
    normalizedItemKey: itemKey,
    displayItemName: displayName,
    amount: Math.max(0, Math.round(entities.amt || entities.totalCost || 0)),
    qty: Math.max(1, entities.qty || 1),
    unitCost: entities.unitCost || undefined,
    totalCost: entities.totalCost || undefined,
    isPerUnit: entities.isPerUnit,
    date: entities.date,
  };

  const askAction: AiAction = {
    type: 'ask_clarification',
    question,
    options: [...BUCKET_CLARIFY_OPTIONS],
  };

  return {
    kind: 'ask',
    matchedCatalogItem,
    candidates,
    shopKwMatches,
    personalKwMatches,
    entities,
    reason,
    question,
    options: [...BUCKET_CLARIFY_OPTIONS],
    pendingClarification,
    action: askAction,
  };
}

function bnEnFormat(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/**
 * Converts a spend/purchase AiAction between the 3 spend buckets when user taps the colored badge in Preview.
 */
export function convertActionBucket(
  action: AiAction,
  targetBucket: SpendBucket,
  db: AppData,
): AiAction {
  const date =
    'date' in action && typeof action.date === 'string' ? action.date : undefined;

  if (action.type === 'add_purchase') {
    if (targetBucket === 'product') return action;
    const itemName = action.productName || action.matchedItemName || 'পণ্য';
    const itemKey = action.matchedItemKey || normalizeItemKey(itemName);
    const total =
      action.totalCost ?? Math.round((action.qty || 1) * (action.unitCost || 0));
    const note =
      action.qty > 1
        ? `${itemName} (${action.qty})`
        : itemName;
    const personal = targetBucket === 'personal_expense';
    return {
      type: 'add_expense',
      amount: Math.max(1, Math.round(total)),
      note,
      category: resolveExpenseCategory(undefined, note),
      personal,
      bucket: targetBucket,
      matchedItemKey: itemKey,
      matchedItemName: itemName,
      ...(date ? { date } : {}),
    };
  }

  if (action.type === 'add_expense') {
    const note = action.note || action.matchedItemName || 'খরচ';
    const itemName = action.matchedItemName || note;
    const itemKey = action.matchedItemKey || normalizeItemKey(itemName);
    if (targetBucket === 'product') {
      const existing = matchUserProduct(itemName, note, db.prods);
      return {
        type: 'add_purchase',
        productName: existing?.name || itemName,
        qty: 1,
        unitCost: Math.max(0, Math.round(action.amount)),
        totalCost: Math.max(0, Math.round(action.amount)),
        paidNow: Math.max(0, Math.round(action.amount)),
        matchedItemKey: itemKey,
        matchedItemName: itemName,
        ...(date ? { date } : {}),
      };
    }
    const personal = targetBucket === 'personal_expense';
    return {
      ...action,
      personal,
      bucket: targetBucket,
      matchedItemKey: itemKey,
      matchedItemName: itemName,
      category: resolveExpenseCategory(action.category, note),
    };
  }

  return action;
}

/**
 * Builds a tiny, compact candidate context for Gemini (NEVER includes the full 375-item catalog).
 */
export interface CompactGeminiBucketHints {
  itemPhrase: string;
  normalizedItemKey: string;
  hasQtyOrUnitPrice: boolean;
  learnedRule?: {
    item: string;
    bucket: SpendBucket | MemoryBucket;
    source?: string;
    count?: number;
    category?: string;
  };
  catalogCandidates: Array<{
    name: string;
    bucket: CatalogBucket;
    score: number;
  }>;
  matchedUserProducts: string[];
  shopKeywordMatches: string[];
  personalKeywordMatches: string[];
  recommendedAction: string;
}

export function buildGeminiCandidateContext(
  rawText: string,
  ctx: BucketClassifierContext,
): CompactGeminiBucketHints {
  const entities = extractSpendEntities(rawText);
  const shopKws = ctx.shopExpenseKeywords?.length
    ? ctx.shopExpenseKeywords
    : DEFAULT_SHOP_EXPENSE_KEYWORDS;
  const personalKws = ctx.personalExpenseKeywords?.length
    ? ctx.personalExpenseKeywords
    : DEFAULT_PERSONAL_EXPENSE_KEYWORDS;

  const learned = matchUserLearnedRule(entities.itemPhrase, rawText, ctx.userRules);
  const candidates = matchCatalogCandidates(entities.itemPhrase, rawText, ctx.catalogItems, 6);
  const personalKwMatches = matchKeywordList(entities.normalizedText, entities.itemPhrase, personalKws);
  const shopKwMatches = matchKeywordList(entities.normalizedText, entities.itemPhrase, shopKws);

  const matchedUserProducts = ctx.products
    .filter((p) => {
      const { score } = fuzzyItemScore(entities.itemPhrase || rawText, p.name);
      return score >= 0.72;
    })
    .slice(0, 5)
    .map((p) => p.name);

  const cls = classifySpendingClause(rawText, ctx);
  const recommendedAction =
    cls.kind === 'resolved'
      ? `${cls.bucket} (${cls.action?.type})`
      : 'ask_clarification (বিক্রির পণ্য / দোকান খরচ / ব্যক্তিগত খরচ)';

  return {
    itemPhrase: entities.itemPhrase,
    normalizedItemKey: entities.normalizedItemKey,
    hasQtyOrUnitPrice: entities.hasExplicitQty || entities.isPerUnit,
    ...(learned
      ? {
          learnedRule: {
            item: learned.displayName,
            bucket: learned.bucket,
            ...(learned.source ? { source: learned.source } : {}),
            ...(learned.count ? { count: learned.count } : {}),
            ...(learned.category ? { category: learned.category } : {}),
          },
        }
      : {}),
    catalogCandidates: candidates.slice(0, 6).map((c) => ({
      name: c.item.name,
      bucket: c.item.bucket,
      score: Math.round(c.score * 100) / 100,
    })),
    matchedUserProducts,
    shopKeywordMatches: shopKwMatches.slice(0, 5),
    personalKeywordMatches: personalKwMatches.slice(0, 5),
    recommendedAction,
  };
}
