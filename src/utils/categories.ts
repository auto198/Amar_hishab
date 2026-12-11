import type { ExpenseCategory } from '../types';

export const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'বিদ্যুৎ',
  'ভাড়া',
  'বেতন',
  'পণ্য কেনা',
  'খাবার',
  'যাতায়াত',
  'মেরামত',
  'অন্যান্য',
];

export const RUNNING_EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'বিদ্যুৎ',
  'ভাড়া',
  'বেতন',
  'খাবার',
  'যাতায়াত',
  'মেরামত',
  'অন্যান্য',
];

export const CATEGORY_COLORS: Record<ExpenseCategory, string> = {
  'বিদ্যুৎ': '#E67E22',
  'ভাড়া': '#D35400',
  'বেতন': '#087A3C',
  'পণ্য কেনা': '#F15A24',
  'খাবার': '#16A085',
  'যাতায়াত': '#2E86AB',
  'মেরামত': '#8E44AD',
  'অন্যান্য': '#6B7A70',
};

export function guessExpenseCategory(note?: string, k?: string): ExpenseCategory {
  if (k === 'buy') return 'পণ্য কেনা';
  const t = String(note || '').toLowerCase();
  if (!t.trim()) return 'অন্যান্য';

  if (/পণ্য কেনা|পণ্য ক্রয়|মাল কেনা|স্টক কেনা|হোলসেল|পাইকারি/.test(t)) return 'পণ্য কেনা';
  if (/বিদ্যুৎ|কারেন্ট|মিটার|ইলেকট্রিক|ডেসকো|নেসকো|পল্লী/.test(t)) return 'বিদ্যুৎ';
  if (/রিকশা|ভ্যান|অটো|সিএনজি|বাস|গাড়ি ভাড়া|যাতায়াত|তেল|পেট্রোল|অকটেন|ডিজেল|মবিল|যাতায়াত/.test(t)) {
    return 'যাতায়াত';
  }
  if (/ভাড়া|রেন্ট|দোকান ভাড়া|গ্যারেজ ভাড়া|বাড়ি ভাড়া/.test(t)) return 'ভাড়া';
  if (/বেতন|মজুরি|হাজিরা|কর্মচারী|মিস্ত্রি|বোনাস|স্যালারি/.test(t)) return 'বেতন';
  if (/খাবার|নাস্তা|নাশতা|চা|কফি|ভাত|বিরিয়ানি|হোটেল|মিষ্টি|বিস্কুট|দুপুরের/.test(t)) return 'খাবার';
  if (/মেরামত|রিপেয়ার|ঠিক|সার্ভিসিং|পার্টস|ওয়েল্ডিং|যন্ত্র/.test(t)) return 'মেরামত';
  return 'অন্যান্য';
}

export function resolveExpenseCategory(cat?: string, note?: string, k?: string): ExpenseCategory {
  if (k === 'buy') return 'পণ্য কেনা';
  if (cat && (EXPENSE_CATEGORIES as string[]).includes(cat)) {
    return cat as ExpenseCategory;
  }
  return guessExpenseCategory(note, k);
}
