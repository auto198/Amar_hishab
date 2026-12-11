import type {
  CatalogItemDoc,
  ExpenseCategory,
  MemoryBucket,
  MemoryRuleSource,
  PendingMemoryClarification,
  Product,
  ProductAlias,
  ProductStats,
  SpendBucket,
  UserItemRule,
} from '../types';
import { bn, money, tb } from './bengali';
import { round2 } from './accounting';
import {
  BUCKET_META,
  fuzzyItemScore,
  levenshteinRatio,
  matchCatalogCandidates,
  normalizeBengaliText,
  normalizeItemKey,
  normalizeToMemoryBucket,
  stripBengaliSuffixes,
} from './bucketClassifier';
import type { AiAction } from './aiTools';

export const QTY_CLARIFY_OPTIONS = ['১', '২', '৫', '১০', 'অন্য'] as const;
export const ALIAS_CLARIFY_OPTIONS = ['হ্যাঁ', 'না'] as const;

export interface ProductMemoryContext {
  products: Product[];
  aliases: ProductAlias[];
  productStats: Record<string, ProductStats> | ProductStats[];
  userRules: UserItemRule[];
  catalogItems: CatalogItemDoc[];
  shopExpenseKeywords?: string[];
  personalExpenseKeywords?: string[];
}

function getStatsMap(
  stats: Record<string, ProductStats> | ProductStats[],
): Record<string, ProductStats> {
  if (!Array.isArray(stats)) return stats || {};
  const map: Record<string, ProductStats> = {};
  for (const s of stats) {
    if (s?.productId) map[s.productId] = s;
  }
  return map;
}

// ─── Phonetic Bengali ↔ Latin Transliteration for STT & Alias Matching ───────

const BN_TO_LATIN_CHAR: Record<string, string> = {
  অ: 'o',
  আ: 'a',
  ই: 'i',
  ঈ: 'i',
  উ: 'u',
  ঊ: 'u',
  ঋ: 'ri',
  এ: 'e',
  ঐ: 'oi',
  ও: 'o',
  ঔ: 'ou',
  'া': 'a',
  'ি': 'i',
  'ী': 'i',
  'ু': 'u',
  'ূ': 'u',
  'ৃ': 'r',
  'ে': 'e',
  'ৈ': 'oi',
  'ো': 'o',
  'ৌ': 'ou',
  ক: 'k',
  খ: 'k',
  গ: 'g',
  ঘ: 'g',
  ঙ: 'ng',
  চ: 'c',
  ছ: 'c',
  জ: 'j',
  ঝ: 'j',
  ঞ: 'n',
  ট: 't',
  ঠ: 't',
  ড: 'd',
  ঢ: 'd',
  ণ: 'n',
  ত: 't',
  থ: 't',
  দ: 'd',
  ধ: 'd',
  ন: 'n',
  প: 'p',
  ফ: 'f',
  ব: 'b',
  ভ: 'b',
  ম: 'm',
  য: 'j',
  র: 'r',
  ল: 'l',
  শ: 's',
  ষ: 's',
  স: 's',
  হ: 'h',
  ড়: 'r',
  ঢ়: 'r',
  য়: 'y',
  'ং': 'ng',
  'ঃ': '',
  'ঁ': '',
  '্': '',
  'ৎ': 't',
  '্য': 'y',
  '্র': 'r',
};

export function toPhoneticLatin(raw: string): string {
  const s = normalizeBengaliText(raw).toLowerCase();
  let out = '';
  for (const ch of s) {
    if (ch in BN_TO_LATIN_CHAR) {
      out += BN_TO_LATIN_CHAR[ch];
    } else if (/[a-z0-9\s]/.test(ch)) {
      out += ch;
    }
  }
  return out
    .replace(/ph/g, 'f')
    .replace(/bh/g, 'b')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/ch/g, 'c')
    .replace(/sh/g, 's')
    .replace(/c([eiy])/g, 's$1')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/z/g, 'j')
    .replace(/v/g, 'b')
    .replace(/w/g, 'o')
    .replace(/y/g, 'i')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function toConsonantSkeleton(raw: string): string {
  const latin = toPhoneticLatin(raw);
  return latin
    .split(/\s+/)
    .map((word) => {
      if (word.length <= 2) return word;
      const first = word[0];
      const rest = word.slice(1).replace(/[aeiou]/g, '');
      return (first + rest).replace(/([a-z])\1+/g, '$1');
    })
    .join(' ')
    .trim();
}

export function normalizeAliasKey(raw: string): string {
  return normalizeItemKey(raw) || stripBengaliSuffixes(raw).toLowerCase();
}

export function termSimilarity(a: string, b: string): number {
  const na = normalizeAliasKey(a);
  const nb = normalizeAliasKey(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const lev = levenshteinRatio(na, nb);
  const fuz = fuzzyItemScore(a, b).score;

  const pa = toPhoneticLatin(na);
  const pb = toPhoneticLatin(nb);
  const pLev = pa.length >= 3 && pb.length >= 3 ? levenshteinRatio(pa, pb) : 0;

  const sa = toConsonantSkeleton(na);
  const sb = toConsonantSkeleton(nb);
  const sLev =
    sa.length >= 4 && sb.length >= 4 && sa === sb
      ? 0.94
      : sa.length >= 4 && sb.length >= 4
        ? levenshteinRatio(sa, sb) * 0.9
        : 0;

  return Math.max(lev, fuz, pLev, sLev);
}

// ─── Noisy STT Buy Verb Guard ────────────────────────────────────────────────

const STANDARD_BUY_VERB_RX =
  /(?:^|\s)(?:কিনেছি|কিনলাম|কিনছি|ক্রয়|কেনা\s*হয়েছে|কেনা\s*হল|এনেছি|আনলাম|তুলেছি|নিয়ে\s*এসেছি|অর্ডার\s*করেছি)(?=$|\s|[,।!?])/;

const NOISY_BUY_NEAR_MISS_RX =
  /(?:^|\s)(?:কিভাবে|কিনভাবে|কিলাম|কিনলাম\s+না|কিনল|কিনবো|কিনব|কিনলা|কিনসি|কিনেসি|কিনা)(?=$|\s|[,।!?])/;

const EXPLICIT_PRICE_PATTERN_RX =
  /(?:(\d+(?:\.\d+)?)\s*(?:টাকা\s*)?(?:করে|দরে|প্রতি)|(\d+(?:\.\d+)?)\s*(?:টাকা|৳|তে)(?=$|\s|[,।!?])|৳\s*(\d+(?:\.\d+)?))/;

const APP_HELP_QUESTION_RX =
  /(?:কিভাবে\s*(?:হিসাব|ব্যবহার|করব|করতে|দেখব|সেভ|লগইন|পেমেন্ট|অ্যাপ)|অ্যাপ\s*ব্যবহার|পাসওয়ার্ড|সাবস্ক্রিপশন|রিপোর্ট\s*দেখব)/;

export interface BuyVerbDetection {
  hasBuyVerb: boolean;
  isNoisyRecovery: boolean;
  hasPricePattern: boolean;
}

const NON_ITEM_WORDS_FOR_NOISY_GUARD = new Set([
  'এটা',
  'ওটা',
  'এইটা',
  'সেটা',
  'কি',
  'কী',
  'কিভাবে',
  'কিনভাবে',
  'কিলাম',
  'কিনলাম',
  'না',
  'হলো',
  'হল',
  'হয়েছে',
  'হবে',
  'করব',
  'করবো',
  'দেখব',
  'টাকা',
  'করে',
  'দরে',
  'প্রতি',
  'পণ্য',
  'নতুন',
  'এড',
  'যোগ',
  'দাও',
  'করো',
  'করুন',
]);

export function detectBuyVerbWithNoisyGuard(
  normalizedText: string,
  itemCandidate: string,
): BuyVerbDetection {
  const hasPricePattern = EXPLICIT_PRICE_PATTERN_RX.test(normalizedText);
  if (STANDARD_BUY_VERB_RX.test(normalizedText)) {
    // Wait: exclude "কিনলাম না" from standard buy if it has negation
    if (/(?:^|\s)কিনলাম\s+না(?=$|\s|[,।!?])/.test(normalizedText)) {
      // Handle via noisy STT guard below
    } else {
      return { hasBuyVerb: true, isNoisyRecovery: false, hasPricePattern };
    }
  }

  if (NOISY_BUY_NEAR_MISS_RX.test(normalizedText)) {
    if (APP_HELP_QUESTION_RX.test(normalizedText)) {
      return { hasBuyVerb: false, isNoisyRecovery: false, hasPricePattern };
    }
    const cleanTokens = normalizeBengaliText(itemCandidate)
      .replace(/\d+(?:\.\d+)?/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !NON_ITEM_WORDS_FOR_NOISY_GUARD.has(t));

    if (hasPricePattern && cleanTokens.length > 0 && cleanTokens.join('').length >= 2) {
      return { hasBuyVerb: true, isNoisyRecovery: true, hasPricePattern: true };
    }
  }

  return { hasBuyVerb: false, isNoisyRecovery: false, hasPricePattern };
}

// ─── Product & Alias Lookup Helpers ──────────────────────────────────────────

export interface ResolvedProductLookup {
  product: Product;
  matchedVia: 'exact_name' | 'alias' | 'partial';
  alias?: ProductAlias;
}

export function findProductWithAliases(
  queryNameOrClause: string,
  products: Product[],
  aliases: ProductAlias[],
): ResolvedProductLookup | undefined {
  if (!products.length) return undefined;
  const qNorm = normalizeAliasKey(queryNameOrClause);
  const qRawNorm = normalizeBengaliText(queryNameOrClause).toLowerCase();
  const qStrip = stripBengaliSuffixes(qRawNorm).toLowerCase();

  // 1. Exact product name match
  for (const p of products) {
    const pNorm = normalizeAliasKey(p.name);
    const pRaw = normalizeBengaliText(p.name).toLowerCase();
    if (!pNorm) continue;
    if (qNorm === pNorm || qRawNorm === pRaw) {
      return { product: p, matchedVia: 'exact_name' };
    }
  }

  // 2. Per-user alias match
  for (const al of aliases) {
    const prod = products.find((p) => p.id === al.productId);
    if (!prod) continue;
    const alKey = normalizeAliasKey(al.normalizedAlias || al.aliasText);
    const alRaw = normalizeBengaliText(al.aliasText).toLowerCase();
    if (!alKey) continue;
    if (
      qNorm === alKey ||
      qRawNorm === alRaw ||
      ` ${qStrip} `.includes(` ${alKey} `) ||
      ` ${qRawNorm} `.includes(` ${alRaw} `)
    ) {
      return { product: prod, matchedVia: 'alias', alias: al };
    }
  }

  // 3. Phrase containment inside clause (exact product token phrase)
  const paddedQ = ` ${qStrip} `;
  const paddedQRaw = ` ${qRawNorm} `;
  for (const p of products) {
    const pKey = normalizeAliasKey(p.name);
    const pRaw = normalizeBengaliText(p.name).toLowerCase();
    if (pKey && (paddedQ.includes(` ${pKey} `) || paddedQRaw.includes(` ${pRaw} `))) {
      return { product: p, matchedVia: 'exact_name' };
    }
  }

  return undefined;
}

export function findSimilarProductCandidate(
  spokenItem: string,
  products: Product[],
  aliases: ProductAlias[],
): { product: Product; score: number } | undefined {
  const qNorm = normalizeAliasKey(spokenItem);
  if (!qNorm || qNorm.length < 3) return undefined;

  // Skip if already an alias or exact match
  if (findProductWithAliases(spokenItem, products, aliases)) return undefined;

  let best: { product: Product; score: number } | undefined;
  for (const p of products) {
    const pNorm = normalizeAliasKey(p.name);
    if (!pNorm || pNorm === qNorm) continue;
    const score = termSimilarity(spokenItem, p.name);
    // High confidence near-match (e.g. কন্ট্রোলার vs কন্ট্রলার vs Controller)
    if (score >= 0.72 && (!best || score > best.score)) {
      best = { product: p, score };
    }
  }
  return best;
}

// ─── Clean Item Extraction for Voice New Product ─────────────────────────────

const PRODUCT_CMD_STRIP_PATTERNS: RegExp[] = [
  /নতুন\s*(?:পণ্য|প্রোডাক্ট|মাল)\s*[:\-–—]?/g,
  /এড\s*করে\s*দাও|এড\s*করো|এড\s*করুন|এড\s*কর(?=$|\s)/g,
  /যোগ\s*করে\s*দাও|যোগ\s*করো|যোগ\s*করুন|যোগ\s*কর(?=$|\s)/g,
  /বিক্রি\s*করবো?|বেচবো?|বিক্রয়\s*মূল্য|রেট\s*হবে/g,
  /বিক্রি|বেচেছি|বেচ|কিনেছি|কিনলাম\s*না|কিনলাম|কিনছি|কিভাবে|কিনভাবে|কিলাম|কিনবো?|কিনল|কিনলা|কিনসি|কিনেসি|ক্রয়|কেনা\s*হয়েছে|কেনা|এনেছি|আনলাম|তুলেছি|নিয়েছি|অর্ডার/g,
  /(?:আজ|আজকে|গতকাল|কাল|কালকে|পরশু)(?=$|\s|[,।])/g,
  /([^\s,।]+(?:ের|র)\s+)?(?:কাছ\s*থেকে|কাছে)(?=$|\s|[,।!?])/g,
  /(?:সাপ্লায়ার|মহাজন|ডিলার|কাস্টমার)\s*[^\s,।]+(?:\s+এর\s+কাছ\s+থেকে|\s+কাছে)?/g,
  /(\d+(?:\.\d+)?)\s*(?:টা|টি|পিস|খানা|জোড়া|কেজি|লিটার|বোতল|প্যাকেট|ডজন|সেট|মিটার|ফুট)(?=$|\s|[,।!?])/g,
  /(\d+(?:\.\d+)?)\s*(?:টাকা(?:য়|য়)?|৳|করে|দরে|প্রতি|তে)(?=$|\s|[,।!?])/g,
  /৳\s*\d+(?:\.\d+)?/g,
  /(?:^|\s)\d+(?:\.\d+)?(?=$|\s|[,।!?])/g,
  /(?:^|\s)(?:টাকা(?:য়|য়)?|করে|দরে|প্রতি|মোট|নগদ|নগদে|বাকিতে?|দাম|হিসেবে|তে|দিয়ে|দিয়ে|আর|এবং|নতুন|পণ্য|প্রোডাক্ট)(?=$|\s|[,।!?])/g,
];

function extractSupplierOrCustomer(clean: string): { supplier?: string; customer?: string } {
  const words = clean.split(/\s+/).filter(Boolean);
  const kachIdx = words.findIndex((x) => x.startsWith('কাছ'));
  let person: string | undefined;
  if (kachIdx > 0 && !/^আমা|^আমি/.test(words[kachIdx - 1])) {
    person = words[kachIdx - 1].replace(/(?:ের|কে|র)$/, '').trim();
  }
  if (!person) {
    const keWord = words.find((x) => /কে$/.test(x) && x.length > 2 && !/আমাকে|তাকে/.test(x));
    if (keWord) person = keWord.replace(/(?:ের|কে)$/, '').trim();
  }
  if (person && /^(?:সাপ্লায়ার|মহাজন|ডিলার|কাস্টমার|নতুন|পণ্য)$/.test(person)) {
    person = undefined;
  }
  return { supplier: person, customer: person };
}

export function extractProductNameFromClause(cleanClause: string): string {
  let s = bn(String(cleanClause || ''))
    .normalize('NFC')
    .replace(/01[3-9]\d{8}/g, ' ')
    .replace(/[,।:;!?"'`()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const rx of PRODUCT_CMD_STRIP_PATTERNS) {
    s = s.replace(rx, ' ');
  }
  s = s.replace(/\s+/g, ' ').trim();
  // Trim trailing Bengali case markers attached awkwardly if any
  return s.replace(/\s+-\s+/g, ' ').trim();
}

// ─── Parse New Product & Product Memory Voice Commands ───────────────────────

export interface VoiceMemoryParseResult {
  handled: boolean;
  actions: AiAction[];
  pendingMemoryClarification?: PendingMemoryClarification;
}

function getPriceHintForProduct(
  prod: Product,
  stats: ProductStats | undefined,
  mode: 'buy' | 'sell',
): { suggestedPrice: number; hintText?: string } {
  if (mode === 'buy') {
    const prev = stats?.lastPurchase?.unitCost || stats?.typicalCost || prod.cost || 0;
    return {
      suggestedPrice: prev,
      hintText: prev > 0 ? `গতবার কেনা ৳${tb(prev)} ছিল` : undefined,
    };
  }
  const prev = stats?.lastSale?.unitPrice || stats?.typicalPrice || prod.price || 0;
  return {
    suggestedPrice: prev,
    hintText: prev > 0 ? `গতবার বিক্রি ৳${tb(prev)} ছিল` : undefined,
  };
}

function hasExplicitUnitQty(cleanClause: string): { hasQty: boolean; qty: number } {
  const m = cleanClause.match(
    /(\d+(?:\.\d+)?)\s*(?:টা|টি|পিস|খানা|জোড়া|কেজি|লিটার|বোতল|প্যাকেট|ডজন|সেট|মিটার|ফুট)(?=$|\s|[,।!?])/,
  );
  if (m) return { hasQty: true, qty: Math.max(0.01, Number(m[1])) };
  return { hasQty: false, qty: 1 };
}

export function parseVoiceProductAndMemory(
  normalizedClause: string,
  ctx: ProductMemoryContext,
  baseDay?: string,
): VoiceMemoryParseResult | null {
  const clean = normalizedClause
    .replace(/01[3-9]\d{8}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;

  const statsMap = getStatsMap(ctx.productStats);
  const explicitNewProductCue =
    /নতুন\s*(?:পণ্য|প্রোডাক্ট|মাল)|এড\s*কর(?:ে\s*দাও|ো|ুন)?|যোগ\s*কর(?:ে\s*দাও|ো|ুন)?/.test(clean) &&
    !/কয়|কত/.test(clean);

  const futureSellPriceOnlyCue =
    /(?:বিক্রি\s*করবো?|বেচবো?|বিক্রি\s*হবে|বিক্রয়\s*মূল্য|রেট\s*হবে)/.test(clean) &&
    !/কিনে|কিনলাম|এনেছি|আনলাম|কাস্টমার|বাকি|দিয়ে|দিয়েছে/.test(clean);

  const qtyInfo = hasExplicitUnitQty(clean);
  const perUnit = /করে|দরে|প্রতি/.test(clean) && !/মোট/.test(clean);

  // Extract partial cash if credit
  let paidNowExplicit: number | undefined;
  let cleanMain = clean;
  const partialMatch =
    clean.match(/(?:নগদ|অ্যাডভান্স|জমা)\s*(\d+(?:\.\d+)?)\s*(?:টাকা|৳)?/) ||
    clean.match(/(\d+(?:\.\d+)?)\s*(?:টাকা|৳)?\s*(?:নগদ|অ্যাডভান্স|জমা)/);
  if (partialMatch && /(?:বাকি|আংশিক)/.test(clean)) {
    paidNowExplicit = Number(partialMatch[1]);
    cleanMain = clean.replace(partialMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  const amtMatch =
    cleanMain.match(/(\d+(?:\.\d+)?)\s*(?:টাকা(?:য়|য়)?|৳|তে)/) ||
    cleanMain.match(/৳(\d+(?:\.\d+)?)/) ||
    cleanMain.match(/(\d+(?:\.\d+)?)\s*(?:করে|দরে|প্রতি)/);
  const allNums = [...cleanMain.matchAll(/\b(\d+(?:\.\d+)?)\b/g)]
    .map((m) => Number(m[1]))
    .filter((n) => !qtyInfo.hasQty || n !== qtyInfo.qty);
  const amt = amtMatch ? Number(amtMatch[1]) : allNums[0] || 0;

  // Candidate product name extracted cleanly
  const candidateName = extractProductNameFromClause(clean);
  const buyCheck = detectBuyVerbWithNoisyGuard(clean, candidateName);
  const isSaleVerb = /(?:^|\s)(?:বিক্রি|বেচেছি|বেচে|বেচলাম)(?=$|\s|[,।!?])/.test(clean) && !futureSellPriceOnlyCue;

  // Skip if it clearly looks like a debt or utility expense sentence unless explicit new product
  const looksLikeDebt =
    !explicitNewProductCue &&
    /(?:পাবো|পাবে|পাবেন|ধার\s*দিয়েছি|ধার\s*নিয়েছি|দিতে\s*হবে|পরিশোধ|শোধ|ফেরত)/.test(clean);
  if (looksLikeDebt) return null;

  // 1. Check exact product or per-user product_aliases FIRST (before asking anything!)
  const resolvedProd = findProductWithAliases(candidateName || clean, ctx.products, ctx.aliases);
  if (resolvedProd && (buyCheck.hasBuyVerb || isSaleVerb || futureSellPriceOnlyCue || explicitNewProductCue)) {
    const prod = resolvedProd.product;
    const stats = statsMap[prod.id];
    const viaAliasText =
      resolvedProd.matchedVia === 'alias' && resolvedProd.alias
        ? `অ্যালিয়াস “${resolvedProd.alias.aliasText}” → `
        : '';

    // 1a. Future sell price set ("চার্জার ৭০০ তে বিক্রি করব")
    if (futureSellPriceOnlyCue && amt > 0) {
      const { hintText } = getPriceHintForProduct(prod, stats, 'sell');
      return {
        handled: true,
        actions: [
          {
            type: 'upsert_product',
            productName: prod.name,
            qty: prod.qty,
            price: amt,
            cost: prod.cost,
            costUnknown: Boolean(prod.costUnknown),
            reasonLine: `${viaAliasText}${prod.name}-এর বিক্রয়মূল্য ${money(amt)} আপডেট`,
            ...(hintText ? { priceHint: hintText } : {}),
          },
        ],
      };
    }

    // 1b. Known product/alias SALE -> prefill usual price if missing
    if (isSaleVerb) {
      const { suggestedPrice, hintText } = getPriceHintForProduct(prod, stats, 'sell');
      const { customer } = extractSupplierOrCustomer(clean);
      const qty = qtyInfo.hasQty ? qtyInfo.qty : 1;
      const computedTotal =
        perUnit && qtyInfo.hasQty && amt > 0
          ? round2(amt * qty)
          : amt > 0
            ? amt
            : suggestedPrice > 0
              ? round2(suggestedPrice * qty)
              : 0;
      const unitPrice = computedTotal > 0 ? round2(computedTotal / qty) : undefined;
      const isCredit = /বাকি/.test(clean);
      const paidNow = isCredit ? paidNowExplicit ?? 0 : computedTotal;
      return {
        handled: true,
        actions: [
          {
            type: 'add_sale',
            productName: prod.name,
            qty,
            unitPrice,
            total: computedTotal > 0 ? computedTotal : undefined,
            paidNow,
            ...(customer ? { customer } : {}),
            date: baseDay,
            reasonLine: `${viaAliasText}পরিচিত পণ্য → পণ্য বিক্রি`,
            ...(hintText ? { priceHint: hintText } : {}),
          },
        ],
      };
    }

    // 1c. Known product/alias PURCHASE -> prefill usual cost if missing, ask qty if perUnit without qty!
    if (buyCheck.hasBuyVerb || explicitNewProductCue) {
      const { suggestedPrice: prevCost, hintText } = getPriceHintForProduct(prod, stats, 'buy');
      const { supplier } = extractSupplierOrCustomer(clean);
      const effectiveCost = amt > 0 ? amt : prevCost;

      if (effectiveCost <= 0) {
        return {
          handled: true,
          actions: [
            {
              type: 'ask_clarification',
              question: `“${prod.name}” প্রতি পিস কত টাকা দামে কিনেছেন?`,
              options: [],
            },
          ],
        };
      }

      if (!qtyInfo.hasQty && (perUnit || explicitNewProductCue)) {
        const missingQtyMeta: PendingMemoryClarification = {
          kind: 'missing_qty',
          rawText: normalizedClause,
          productName: prod.name,
          unitCost: effectiveCost,
          sellingPrice: prod.price || undefined,
          supplier,
          paidNow: paidNowExplicit,
          isCreditBuy: /বাকি/.test(clean),
          createNewProduct: false,
          noisyBuyRecovered: buyCheck.isNoisyRecovery,
          matchedProductId: prod.id,
          date: baseDay,
        };
        return {
          handled: true,
          pendingMemoryClarification: missingQtyMeta,
          actions: [
            {
              type: 'ask_clarification',
              question: `“${prod.name}” কয়টা নিয়েছেন?`,
              options: [...QTY_CLARIFY_OPTIONS],
              pendingMemoryClarification: missingQtyMeta,
            },
          ],
        };
      }

      const qty = qtyInfo.qty;
      const unitCost = amt > 0 ? (perUnit ? amt : round2(amt / qty)) : prevCost;
      const totalCost = amt > 0 ? (perUnit ? round2(amt * qty) : amt) : round2(unitCost * qty);
      const isCredit = /বাকি/.test(clean);
      const paidNow = isCredit ? paidNowExplicit ?? 0 : totalCost;
      return {
        handled: true,
        actions: [
          {
            type: 'add_purchase',
            productName: prod.name,
            qty,
            unitCost,
            totalCost,
            paidNow,
            ...(supplier ? { supplier } : {}),
            sellingPrice: prod.price || undefined,
            matchedItemKey: normalizeItemKey(prod.name),
            matchedItemName: prod.name,
            date: baseDay,
            noisyBuyRecovered: buyCheck.isNoisyRecovery || undefined,
            reasonLine: `${viaAliasText}পরিচিত পণ্য (${prod.name}) → পণ্য ক্রয়${
              amt <= 0 && prevCost > 0 ? ' (গতবারের দাম বসানো হয়েছে)' : ''
            }`,
            ...(hintText ? { priceHint: hintText } : {}),
          },
        ],
      };
    }
  }

  // 2. Future Sell Price for a NEW product ("চার্জার ৭০০ তে বিক্রি করব")
  if (futureSellPriceOnlyCue && amt > 0 && candidateName.length >= 2) {
    // Check if there is a very similar existing product first
    const sim = findSimilarProductCandidate(candidateName, ctx.products, ctx.aliases);
    if (sim) {
      const aliasMeta: PendingMemoryClarification = {
        kind: 'alias_confirm',
        rawText: normalizedClause,
        spokenVariant: candidateName,
        normalizedAlias: normalizeAliasKey(candidateName),
        candidateProductId: sim.product.id,
        candidateProductName: sim.product.name,
        intent: 'sell_price',
        unitPrice: amt,
        total: amt,
        date: baseDay,
      };
      return {
        handled: true,
        pendingMemoryClarification: aliasMeta,
        actions: [
          {
            type: 'ask_clarification',
            question: `এটা কি আগের '${sim.product.name}' পণ্যই?`,
            options: [...ALIAS_CLARIFY_OPTIONS],
            pendingMemoryClarification: aliasMeta,
          },
        ],
      };
    }

    return {
      handled: true,
      actions: [
        {
          type: 'upsert_product',
          productName: candidateName,
          qty: 0,
          price: amt,
          cost: 0,
          costUnknown: true,
          createNewProduct: true,
          reasonLine: `নতুন পণ্য (শুধু বিক্রয়মূল্য ${money(amt)})`,
        },
      ],
    };
  }

  // 3. Similar Existing Product Alias Check on Buy / Sale for unaliased spelling variant
  // (e.g., কন্ট্রলার vs কন্ট্রোলার vs Controller)
  if ((buyCheck.hasBuyVerb || isSaleVerb || explicitNewProductCue) && candidateName.length >= 2) {
    const sim = findSimilarProductCandidate(candidateName, ctx.products, ctx.aliases);
    if (sim) {
      const aliasMeta: PendingMemoryClarification = {
        kind: 'alias_confirm',
        rawText: normalizedClause,
        spokenVariant: candidateName,
        normalizedAlias: normalizeAliasKey(candidateName),
        candidateProductId: sim.product.id,
        candidateProductName: sim.product.name,
        intent: isSaleVerb ? 'sale' : 'buy',
        qty: qtyInfo.qty,
        hasExplicitQty: qtyInfo.hasQty,
        ...(buyCheck.hasBuyVerb || explicitNewProductCue
          ? {
              unitCost: perUnit ? amt : qtyInfo.qty > 0 ? round2(amt / qtyInfo.qty) : amt,
              totalCost: perUnit ? round2(amt * qtyInfo.qty) : amt,
            }
          : {
              unitPrice: perUnit ? amt : qtyInfo.qty > 0 ? round2(amt / qtyInfo.qty) : amt,
              total: perUnit ? round2(amt * qtyInfo.qty) : amt,
            }),
        paidNow: paidNowExplicit,
        isCredit: /বাকি/.test(clean),
        noisyBuyRecovered: buyCheck.isNoisyRecovery || undefined,
        date: baseDay,
      };
      return {
        handled: true,
        pendingMemoryClarification: aliasMeta,
        actions: [
          {
            type: 'ask_clarification',
            question: `এটা কি আগের '${sim.product.name}' পণ্যই?`,
            options: [...ALIAS_CLARIFY_OPTIONS],
            pendingMemoryClarification: aliasMeta,
          },
        ],
      };
    }
  }

  // 4. Add NEW Product by Voice (+ optional Purchase, or Ask Quantity if missing!)
  // Trigger when NOT matched to an existing product AND:
  //  (a) explicitNewProductCue ("নতুন পণ্য...", "...নতুন পণ্য এড করে দাও"), OR
  //  (b) buyCheck.hasBuyVerb (standard or noisy STT recovery) AND explicit price AND item is NOT catalog 'personal'/'ask' AND NOT a shop/personal keyword!
  if ((explicitNewProductCue || (buyCheck.hasBuyVerb && amt > 0)) && candidateName.length >= 2) {
    const catMatches = matchCatalogCandidates(candidateName, clean, ctx.catalogItems, 4);
    const strongAsk = catMatches.find((m) => m.exactOrFull && m.item.bucket === 'ask');
    const strongPersonal = catMatches.find((m) => m.exactOrFull && m.item.bucket === 'personal');
    const itemNorm = normalizeItemKey(candidateName);
    const hasLearnedNonProductRule = ctx.userRules.some(
      (r) =>
        normalizeItemKey(r.normalizedItem || r.displayName) === itemNorm &&
        normalizeToMemoryBucket(r.bucket) !== 'product_purchase' &&
        normalizeToMemoryBucket(r.bucket) !== 'product_sale',
    );
    const shopHit = (ctx.shopExpenseKeywords || []).some((kw) =>
      stripBengaliSuffixes(clean).toLowerCase().includes(stripBengaliSuffixes(kw).toLowerCase()),
    );
    const personalHit = (ctx.personalExpenseKeywords || []).some((kw) =>
      stripBengaliSuffixes(clean).toLowerCase().includes(stripBengaliSuffixes(kw).toLowerCase()),
    );

    const allowedForNewProduct =
      explicitNewProductCue ||
      (!strongAsk && !strongPersonal && !hasLearnedNonProductRule && !shopHit && !personalHit);

    if (allowedForNewProduct) {
      // Missing qty on buy/add phrase + price -> Ask ONE short question ['১', '২', '৫', '১০', 'অন্য']
      if (!qtyInfo.hasQty && amt > 0 && (perUnit || explicitNewProductCue || buyCheck.hasBuyVerb)) {
        const missingQtyMeta: PendingMemoryClarification = {
          kind: 'missing_qty',
          rawText: normalizedClause,
          productName: candidateName,
          unitCost: amt,
          paidNow: paidNowExplicit,
          isCreditBuy: /বাকি/.test(clean),
          createNewProduct: true,
          noisyBuyRecovered: buyCheck.isNoisyRecovery || undefined,
          date: baseDay,
        };
        return {
          handled: true,
          pendingMemoryClarification: missingQtyMeta,
          actions: [
            {
              type: 'ask_clarification',
              question: `“${candidateName}” কয়টা নিয়েছেন?`,
              options: [...QTY_CLARIFY_OPTIONS],
              pendingMemoryClarification: missingQtyMeta,
            },
          ],
        };
      }

      // Price missing with explicit new product name only -> upsert_product with costUnknown
      if (amt <= 0 && explicitNewProductCue) {
        return {
          handled: true,
          actions: [
            {
              type: 'upsert_product',
              productName: candidateName,
              qty: qtyInfo.hasQty ? qtyInfo.qty : 0,
              price: 0,
              cost: 0,
              costUnknown: true,
              createNewProduct: true,
              reasonLine: 'নতুন পণ্য যোগ (দাম অজানা)',
            },
          ],
        };
      }

      if (amt > 0) {
        const qty = qtyInfo.qty;
        const unitCost = perUnit ? amt : round2(amt / qty);
        const totalCost = perUnit ? round2(amt * qty) : amt;
        const isCredit = /বাকি/.test(clean);
        const paidNow = isCredit ? paidNowExplicit ?? 0 : totalCost;
        return {
          handled: true,
          actions: [
            {
              type: 'add_purchase',
              productName: candidateName,
              qty,
              unitCost,
              totalCost,
              paidNow,
              matchedItemKey: normalizeItemKey(candidateName),
              matchedItemName: candidateName,
              createNewProduct: true,
              noisyBuyRecovered: buyCheck.isNoisyRecovery || undefined,
              reasonLine: buyCheck.isNoisyRecovery
                ? `নতুন পণ্য ও ক্রয় (কথা যাচাই করুন)`
                : `নতুন পণ্য যোগ ও স্টক ক্রয় (খরচ নয়)`,
              date: baseDay,
            },
          ],
        };
      }
    }
  }

  return null;
}

// ─── Clarification Resolution Helpers ────────────────────────────────────────

export function parseQtyOptionAnswer(answer: string): number | 'other' | null {
  const norm = bn(String(answer || '')).trim().toLowerCase();
  if (!norm) return null;
  if (norm === 'অন্য' || norm === 'other' || norm.includes('অন্য')) return 'other';
  const m = norm.match(/(\d+(?:\.\d+)?)/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

export function resolvePendingMemoryReply(params: {
  replyText: string;
  pending: PendingMemoryClarification;
  ctx: ProductMemoryContext;
}):
  | { kind: 'resolved'; action: AiAction; aliasToSave?: { aliasText: string; normalizedAlias: string; productId: string; productName: string } }
  | { kind: 'open_form'; productName: string; cost: number; price?: number; date?: string }
  | { kind: 'ask_followup'; action: AiAction; pending: PendingMemoryClarification }
  | { kind: 'cancel' } {
  const { replyText, pending, ctx } = params;
  const trimmed = replyText.trim();
  const statsMap = getStatsMap(ctx.productStats);

  if (pending.kind === 'missing_qty') {
    const parsedQty = parseQtyOptionAnswer(trimmed);
    if (parsedQty === 'other') {
      return {
        kind: 'open_form',
        productName: pending.productName,
        cost: pending.unitCost,
        price: pending.sellingPrice,
        date: pending.date,
      };
    }
    if (parsedQty !== null) {
      const totalCost = round2(pending.unitCost * parsedQty);
      const paidNow = pending.isCreditBuy ? pending.paidNow ?? 0 : totalCost;
      return {
        kind: 'resolved',
        action: {
          type: 'add_purchase',
          productName: pending.productName,
          qty: parsedQty,
          unitCost: pending.unitCost,
          totalCost,
          paidNow,
          sellingPrice: pending.sellingPrice,
          supplier: pending.supplier,
          matchedItemKey: normalizeItemKey(pending.productName),
          matchedItemName: pending.productName,
          createNewProduct: pending.createNewProduct,
          noisyBuyRecovered: pending.noisyBuyRecovered,
          reasonLine: pending.createNewProduct
            ? `নতুন পণ্য যোগ ও স্টক ক্রয় (${tb(parsedQty)} পিস)`
            : `পণ্য ক্রয় (${tb(parsedQty)} পিস)`,
          date: pending.date,
        },
      };
    }
    return { kind: 'cancel' };
  }

  // kind === 'alias_confirm'
  const normReply = bn(trimmed).toLowerCase();
  const isYes = /^(?:হ্যাঁ|হ্যা|হুম|জি|yes|y|হাঁ)/.test(normReply);
  const isNo = /^(?:না|নয়|নতুন|no|n)/.test(normReply);

  if (!isYes && !isNo) return { kind: 'cancel' };

  if (isYes) {
    const prod = ctx.products.find((p) => p.id === pending.candidateProductId);
    const targetName = prod?.name || pending.candidateProductName;
    const stats = prod ? statsMap[prod.id] : undefined;
    const aliasToSave = {
      aliasText: pending.spokenVariant,
      normalizedAlias: pending.normalizedAlias,
      productId: pending.candidateProductId,
      productName: targetName,
    };

    if (pending.intent === 'sell_price') {
      return {
        kind: 'resolved',
        aliasToSave,
        action: {
          type: 'upsert_product',
          productName: targetName,
          qty: prod?.qty ?? 0,
          price: pending.unitPrice || pending.total || 0,
          cost: prod?.cost ?? 0,
          costUnknown: prod ? Boolean(prod.costUnknown) : true,
          reasonLine: `অ্যালিয়াস “${pending.spokenVariant}” → ${targetName} (বিক্রয়মূল্য সেট)`,
        },
      };
    }

    if (pending.intent === 'sale') {
      const qty = pending.qty || 1;
      const hint = prod ? getPriceHintForProduct(prod, stats, 'sell') : { suggestedPrice: 0 };
      const total = pending.total && pending.total > 0 ? pending.total : round2(hint.suggestedPrice * qty);
      return {
        kind: 'resolved',
        aliasToSave,
        action: {
          type: 'add_sale',
          productName: targetName,
          qty,
          unitPrice: total > 0 ? round2(total / qty) : undefined,
          total: total > 0 ? total : undefined,
          paidNow: pending.isCredit ? pending.paidNow ?? 0 : total,
          customer: pending.customer,
          date: pending.date,
          reasonLine: `অ্যালিয়াস “${pending.spokenVariant}” → ${targetName}`,
          ...(hint.hintText ? { priceHint: hint.hintText } : {}),
        },
      };
    }

    // intent === 'buy'
    const hint = prod ? getPriceHintForProduct(prod, stats, 'buy') : { suggestedPrice: 0 };
    const unitCost =
      pending.unitCost && pending.unitCost > 0 ? pending.unitCost : hint.suggestedPrice;

    if (!pending.hasExplicitQty && unitCost > 0) {
      const nextPending: PendingMemoryClarification = {
        kind: 'missing_qty',
        rawText: pending.rawText,
        productName: targetName,
        unitCost,
        sellingPrice: prod?.price || undefined,
        paidNow: pending.paidNow,
        isCreditBuy: pending.isCredit,
        createNewProduct: false,
        noisyBuyRecovered: pending.noisyBuyRecovered,
        matchedProductId: pending.candidateProductId,
        date: pending.date,
      };
      return {
        kind: 'ask_followup',
        pending: nextPending,
        action: {
          type: 'ask_clarification',
          question: `“${targetName}” কয়টা নিয়েছেন?`,
          options: [...QTY_CLARIFY_OPTIONS],
          pendingMemoryClarification: nextPending,
        },
      };
    }

    const qty = pending.qty || 1;
    const totalCost =
      pending.totalCost && pending.totalCost > 0
        ? pending.totalCost
        : round2(unitCost * qty);
    return {
      kind: 'resolved',
      aliasToSave,
      action: {
        type: 'add_purchase',
        productName: targetName,
        qty,
        unitCost,
        totalCost,
        paidNow: pending.isCredit ? pending.paidNow ?? 0 : totalCost,
        sellingPrice: prod?.price || undefined,
        matchedItemKey: normalizeItemKey(targetName),
        matchedItemName: targetName,
        noisyBuyRecovered: pending.noisyBuyRecovered,
        date: pending.date,
        reasonLine: `অ্যালিয়াস “${pending.spokenVariant}” → ${targetName}`,
        ...(hint.hintText ? { priceHint: hint.hintText } : {}),
      },
    };
  }

  // User chose "না" -> treat spokenVariant as a brand-new product!
  if (pending.intent === 'sell_price') {
    return {
      kind: 'resolved',
      action: {
        type: 'upsert_product',
        productName: pending.spokenVariant,
        qty: 0,
        price: pending.unitPrice || pending.total || 0,
        cost: 0,
        costUnknown: true,
        createNewProduct: true,
        reasonLine: `নতুন পণ্য “${pending.spokenVariant}” (শুধু বিক্রয়মূল্য)`,
      },
    };
  }

  const unitCost = pending.unitCost || 0;
  if (!pending.hasExplicitQty && unitCost > 0) {
    const nextPending: PendingMemoryClarification = {
      kind: 'missing_qty',
      rawText: pending.rawText,
      productName: pending.spokenVariant,
      unitCost,
      paidNow: pending.paidNow,
      isCreditBuy: pending.isCredit,
      createNewProduct: true,
      noisyBuyRecovered: pending.noisyBuyRecovered,
      date: pending.date,
    };
    return {
      kind: 'ask_followup',
      pending: nextPending,
      action: {
        type: 'ask_clarification',
        question: `নতুন পণ্য “${pending.spokenVariant}” কয়টা নিয়েছেন?`,
        options: [...QTY_CLARIFY_OPTIONS],
        pendingMemoryClarification: nextPending,
      },
    };
  }

  const qty = pending.qty || 1;
  const totalCost =
    pending.totalCost && pending.totalCost > 0 ? pending.totalCost : round2(unitCost * qty);
  return {
    kind: 'resolved',
    action: {
      type: 'add_purchase',
      productName: pending.spokenVariant,
      qty,
      unitCost,
      totalCost,
      paidNow: pending.isCredit ? pending.paidNow ?? 0 : totalCost,
      matchedItemKey: normalizeItemKey(pending.spokenVariant),
      matchedItemName: pending.spokenVariant,
      createNewProduct: true,
      noisyBuyRecovered: pending.noisyBuyRecovered,
      reasonLine: `নতুন পণ্য “${pending.spokenVariant}” যোগ ও ক্রয়`,
      date: pending.date,
    },
  };
}

// ─── Pure Per-User Memory Mutation Rules ─────────────────────────────────────

/**
 * Merges a rule update with strict precedence:
 *  - `user_corrected` or `user_confirmed` ALWAYS wins immediately and clears conflicts.
 *  - `inferred` NEVER overrides `user_corrected` or `user_confirmed`!
 *  - `inferred` conflicting with another `inferred` bucket flags `conflict: true`.
 */
export function mergeUserItemRuleUpdate(
  existing: UserItemRule | undefined,
  incoming: {
    uid: string;
    normalizedItem: string;
    displayName: string;
    bucket: SpendBucket | MemoryBucket;
    category?: ExpenseCategory;
    source: MemoryRuleSource;
    nowMs?: number;
  },
): UserItemRule {
  const now = incoming.nowMs ?? Date.now();
  const normKey = normalizeItemKey(incoming.normalizedItem) || incoming.normalizedItem.trim();

  if (!existing) {
    return {
      id: normKey,
      uid: incoming.uid,
      normalizedItem: normKey,
      displayName: incoming.displayName.trim() || normKey,
      bucket: incoming.bucket,
      ...(incoming.category ? { category: incoming.category } : {}),
      source: incoming.source,
      count: 1,
      lastUsedMs: now,
      conflict: false,
      createdAtMs: now,
      updatedAtMs: now,
    };
  }

  const existingBucket = normalizeToMemoryBucket(existing.bucket);
  const incomingBucket = normalizeToMemoryBucket(incoming.bucket);
  const existingSource: MemoryRuleSource = existing.source || 'user_confirmed';

  // User correction or explicit confirmation always overrides everything immediately
  if (incoming.source === 'user_corrected' || incoming.source === 'user_confirmed') {
    const nextSource: MemoryRuleSource =
      incoming.source === 'user_corrected' || existingSource === 'user_corrected'
        ? 'user_corrected'
        : 'user_confirmed';
    return {
      ...existing,
      displayName: incoming.displayName.trim() || existing.displayName,
      bucket: incoming.bucket,
      ...(incoming.category ? { category: incoming.category } : {}),
      source: nextSource,
      count: (existing.count || 0) + 1,
      lastUsedMs: now,
      conflict: false,
      updatedAtMs: now,
    };
  }

  // Incoming is 'inferred': NEVER override user_corrected or user_confirmed!
  if (existingSource === 'user_corrected' || existingSource === 'user_confirmed') {
    return {
      ...existing,
      count: existingBucket === incomingBucket ? (existing.count || 0) + 1 : existing.count || 1,
      lastUsedMs: existingBucket === incomingBucket ? now : existing.lastUsedMs || now,
      updatedAtMs: existing.updatedAtMs || now,
    };
  }

  // Both existing and incoming are 'inferred'
  if (existingBucket !== incomingBucket) {
    return {
      ...existing,
      conflict: true,
      count: (existing.count || 0) + 1,
      lastUsedMs: now,
      updatedAtMs: now,
    };
  }

  return {
    ...existing,
    bucket: existing.bucket,
    ...(incoming.category && !existing.category ? { category: incoming.category } : {}),
    source: 'inferred',
    count: (existing.count || 0) + 1,
    lastUsedMs: now,
    conflict: false,
    updatedAtMs: now,
  };
}

export function computeNextProductStats(
  existing: ProductStats | undefined,
  event:
    | {
        kind: 'purchase';
        uid: string;
        productId: string;
        productName: string;
        date: string;
        qty: number;
        unitCost: number;
      }
    | {
        kind: 'sale';
        uid: string;
        productId: string;
        productName: string;
        date: string;
        qty: number;
        unitPrice: number;
      },
): ProductStats {
  const base: ProductStats = existing || {
    id: event.productId,
    uid: event.uid,
    productId: event.productId,
    productName: event.productName,
    purchaseCount: 0,
    saleCount: 0,
  };

  if (event.kind === 'purchase') {
    const nextCount = (base.purchaseCount || 0) + 1;
    const prevTypical = base.typicalCost || event.unitCost;
    const nextTypical =
      event.unitCost > 0
        ? base.purchaseCount > 0 && prevTypical > 0
          ? round2((prevTypical * base.purchaseCount + event.unitCost) / nextCount)
          : round2(event.unitCost)
        : base.typicalCost;
    return {
      ...base,
      productName: event.productName,
      purchaseCount: nextCount,
      lastPurchase: {
        date: event.date,
        qty: round2(event.qty),
        unitCost: round2(event.unitCost),
      },
      ...(nextTypical && nextTypical > 0 ? { typicalCost: nextTypical } : {}),
      updatedAtMs: Date.now(),
    };
  }

  const nextCount = (base.saleCount || 0) + 1;
  const prevTypical = base.typicalPrice || event.unitPrice;
  const nextTypical =
    event.unitPrice > 0
      ? base.saleCount > 0 && prevTypical > 0
        ? round2((prevTypical * base.saleCount + event.unitPrice) / nextCount)
        : round2(event.unitPrice)
      : base.typicalPrice;

  return {
    ...base,
    productName: event.productName,
    saleCount: nextCount,
    lastSale: {
      date: event.date,
      qty: round2(event.qty),
      unitPrice: round2(event.unitPrice),
    },
    ...(nextTypical && nextTypical > 0 ? { typicalPrice: nextTypical } : {}),
    updatedAtMs: Date.now(),
  };
}

// ─── Compact Gemini Memory Context (<= 30 entries, never full DB/catalog) ────

export interface CompactGeminiMemoryContext {
  matchedProducts: Array<{
    name: string;
    qty: number;
    cost: number;
    price: number;
    lastCost?: number;
    lastSellPrice?: number;
  }>;
  matchedAliases: Array<{ alias: string; productName: string }>;
  matchedRules: Array<{
    item: string;
    bucket: SpendBucket | MemoryBucket;
    source?: MemoryRuleSource;
    count?: number;
    conflict?: boolean;
  }>;
  similarProducts: string[];
}

export function buildCompactGeminiMemoryContext(
  rawText: string,
  ctx: ProductMemoryContext,
): CompactGeminiMemoryContext {
  const clean = normalizeBengaliText(rawText);
  const candidate = extractProductNameFromClause(clean) || clean;
  const statsMap = getStatsMap(ctx.productStats);

  const matchedProducts = ctx.products
    .map((p) => ({ prod: p, score: Math.max(termSimilarity(candidate, p.name), fuzzyItemScore(clean, p.name).score) }))
    .filter((x) => x.score >= 0.55)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ prod }) => {
      const st = statsMap[prod.id];
      return {
        name: prod.name,
        qty: prod.qty,
        cost: prod.cost,
        price: prod.price,
        ...(st?.lastPurchase?.unitCost ? { lastCost: st.lastPurchase.unitCost } : {}),
        ...(st?.lastSale?.unitPrice ? { lastSellPrice: st.lastSale.unitPrice } : {}),
      };
    });

  const matchedAliases = ctx.aliases
    .filter((al) => termSimilarity(candidate, al.aliasText) >= 0.6 || clean.includes(normalizeBengaliText(al.aliasText)))
    .slice(0, 8)
    .map((al) => ({ alias: al.aliasText, productName: al.productName }));

  const matchedRules = ctx.userRules
    .filter(
      (r) =>
        termSimilarity(candidate, r.displayName) >= 0.65 ||
        clean.toLowerCase().includes(normalizeItemKey(r.displayName)),
    )
    .slice(0, 8)
    .map((r) => ({
      item: r.displayName,
      bucket: r.bucket,
      ...(r.source ? { source: r.source } : {}),
      ...(r.count ? { count: r.count } : {}),
      ...(r.conflict ? { conflict: true } : {}),
    }));

  const sim = findSimilarProductCandidate(candidate, ctx.products, ctx.aliases);

  return {
    matchedProducts,
    matchedAliases,
    matchedRules,
    similarProducts: sim ? [sim.product.name] : [],
  };
}

export function getRuleSourceLabelBn(source?: MemoryRuleSource): string {
  if (source === 'user_corrected') return 'আপনার ঠিক করা';
  if (source === 'inferred') return 'অনুমিত (১+ বার)';
  return 'নিশ্চিত করা';
}

export function describeBucketShortBn(b: SpendBucket | MemoryBucket): string {
  return BUCKET_META[b]?.label || 'দোকান খরচ';
}
