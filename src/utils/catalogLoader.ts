import type { CatalogBucket, CatalogItemDoc, CatalogMeta } from '../types';

export const DEFAULT_SHOP_EXPENSE_KEYWORDS: string[] = [
  'বিদ্যুৎ বিল',
  'দোকান ভাড়া',
  'বেতন',
  'শ্রমিক',
  'ইন্টারনেট',
  'মোবাইল রিচার্জ',
  'পানির বিল',
  'গ্যাস বিল',
  'চা নাস্তা',
  'দোকানের ঝাড়ু',
  'দোকান পরিষ্কার',
  'ট্রাক ভাড়া',
  'গাড়ি ভাড়া',
  'লেবার',
  'মেরামত',
  'কুরিয়ার',
];

export const DEFAULT_PERSONAL_EXPENSE_KEYWORDS: string[] = [
  'বাজার',
  'বাসা ভাড়া',
  'সংসার',
  'ওষুধ',
  'ডাক্তার',
  'স্কুল ফি',
  'ছেলের',
  'মেয়ের',
  'নিজের জন্য',
  'ব্যক্তিগত',
  'ঈদ',
  'কাপড়',
];

export const DEFAULT_CATALOG_META: CatalogMeta = {
  version: 1,
  shopExpenseKeywords: DEFAULT_SHOP_EXPENSE_KEYWORDS,
  personalExpenseKeywords: DEFAULT_PERSONAL_EXPENSE_KEYWORDS,
  itemCount: 0,
};

export interface RawCatalogJson {
  version?: number;
  shop_expense_keywords?: unknown[];
  personal_expense_keywords?: unknown[];
  items?: Array<{
    name?: unknown;
    aliases?: unknown;
    bucket?: unknown;
    uncertain?: unknown;
    source?: unknown;
  }>;
}

export function makeCatalogItemId(index: number, name: string): string {
  // Deterministic safe Firestore document ID (alphanumeric + _ + -)
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `cat_${String(index + 1).padStart(3, '0')}_${hex}`;
}

export function parseCatalogJson(raw: RawCatalogJson): {
  meta: CatalogMeta;
  items: CatalogItemDoc[];
} {
  const shopExpenseKeywords = Array.isArray(raw.shop_expense_keywords)
    ? raw.shop_expense_keywords.map((s) => String(s || '').trim()).filter(Boolean)
    : DEFAULT_SHOP_EXPENSE_KEYWORDS;

  const personalExpenseKeywords = Array.isArray(raw.personal_expense_keywords)
    ? raw.personal_expense_keywords.map((s) => String(s || '').trim()).filter(Boolean)
    : DEFAULT_PERSONAL_EXPENSE_KEYWORDS;

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: CatalogItemDoc[] = rawItems
    .map((entry, idx): CatalogItemDoc | null => {
      const name = String(entry?.name || '').trim();
      if (!name) return null;
      const bucketRaw = String(entry?.bucket || '').trim();
      const bucket: CatalogBucket =
        bucketRaw === 'product' || bucketRaw === 'personal' || bucketRaw === 'ask'
          ? bucketRaw
          : 'ask';
      const aliases = Array.isArray(entry?.aliases)
        ? entry.aliases.map((a) => String(a || '').trim()).filter(Boolean)
        : [];
      return {
        id: makeCatalogItemId(idx, name),
        name: name.slice(0, 150),
        aliases: aliases.slice(0, 15).map((a) => a.slice(0, 100)),
        bucket,
        uncertain: Boolean(entry?.uncertain),
        confirmed: !entry?.uncertain,
        ...(entry?.source ? { source: String(entry.source).slice(0, 50) } : {}),
      };
    })
    .filter((x): x is CatalogItemDoc => Boolean(x));

  return {
    meta: {
      version: Number(raw.version) || 1,
      shopExpenseKeywords,
      personalExpenseKeywords,
      itemCount: items.length,
    },
    items,
  };
}

let cachedCatalogBundle: { meta: CatalogMeta; items: CatalogItemDoc[] } | null = null;
let loadingPromise: Promise<{ meta: CatalogMeta; items: CatalogItemDoc[] }> | null = null;

export function getCachedCatalogBundle(): { meta: CatalogMeta; items: CatalogItemDoc[] } | null {
  return cachedCatalogBundle;
}

export async function fetchBundledCatalog(): Promise<{
  meta: CatalogMeta;
  items: CatalogItemDoc[];
}> {
  if (cachedCatalogBundle) return cachedCatalogBundle;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    try {
      const resp = await fetch('/assets/aistudio/amar-hisab-catalog_2cbb12a3.json');
      if (resp.ok) {
        const json = (await resp.json()) as RawCatalogJson;
        cachedCatalogBundle = parseCatalogJson(json);
        return cachedCatalogBundle;
      }
    } catch {
      // ignore offline fetch failure; return defaults
    } finally {
      loadingPromise = null;
    }
    return { meta: DEFAULT_CATALOG_META, items: [] };
  })();

  return loadingPromise;
}
