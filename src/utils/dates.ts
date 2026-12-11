import type { ReportRangeKey, ReportSelection } from '../types';
import { bn, tb } from './bengali';

export const BN_WEEKDAYS = [
  'রবিবার',
  'সোমবার',
  'মঙ্গলবার',
  'বুধবার',
  'বৃহস্পতিবার',
  'শুক্রবার',
  'শনিবার',
];

export const BN_MONTHS = [
  'জানুয়ারি',
  'ফেব্রুয়ারি',
  'মার্চ',
  'এপ্রিল',
  'মে',
  'জুন',
  'জুলাই',
  'আগস্ট',
  'সেপ্টেম্বর',
  'অক্টোবর',
  'নভেম্বর',
  'ডিসেম্বর',
];

const MONTH_ALIASES: Array<[RegExp, number]> = [
  [/জানুয়ারি|জানুয়ারি|জানুয়ারী|জানুয়ারী|january|jan/i, 0],
  [/ফেব্রুয়ারি|ফেব্রুয়ারি|ফেব্রুয়ারী|ফেব্রুয়ারী|february|feb/i, 1],
  [/মার্চ|march|mar/i, 2],
  [/এপ্রিল|april|apr/i, 3],
  [/মে|may/i, 4],
  [/জুন|june|jun/i, 5],
  [/জুলাই|july|jul/i, 6],
  [/আগস্ট|অগাস্ট|আগষ্ট|august|aug/i, 7],
  [/সেপ্টেম্বর|september|sep|sept/i, 8],
  [/অক্টোবর|october|oct/i, 9],
  [/নভেম্বর|november|nov/i, 10],
  [/ডিসেম্বর|december|dec/i, 11],
];

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dayNum = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dayNum}`;
}

export function fromIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDaysIso(iso: string, deltaDays: number): string {
  const d = fromIsoDate(iso);
  d.setDate(d.getDate() + deltaDays);
  return toIsoDate(d);
}

export function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

export function formatIsoToBnDate(iso: string): string {
  const d = fromIsoDate(iso);
  return `${tb(d.getDate())} ${BN_MONTHS[d.getMonth()]} ${tb(d.getFullYear())}`;
}

export function formatBnDateShort(iso: string): string {
  const d = fromIsoDate(iso);
  return `${tb(d.getDate())} ${BN_MONTHS[d.getMonth()]}`;
}

export function formatBnNowClock(now: Date): { dateLine: string; timeLine: string } {
  const wd = BN_WEEKDAYS[now.getDay()];
  const dateLine = `আজ ${wd}, ${tb(now.getDate())} ${BN_MONTHS[now.getMonth()]} ${tb(now.getFullYear())}`;

  const h24 = now.getHours();
  const min = now.getMinutes();
  const period =
    h24 < 5
      ? 'রাত'
      : h24 < 12
        ? 'সকাল'
        : h24 < 15
          ? 'দুপুর'
          : h24 < 18
            ? 'বিকাল'
            : h24 < 20
              ? 'সন্ধ্যা'
              : 'রাত';
  const h12 = h24 % 12 || 12;
  const minStr = String(min).padStart(2, '0');
  const timeLine = `এখন ${period} ${tb(h12)}:${tb(minStr)}`;
  return { dateLine, timeLine };
}

export function getThisWeekBounds(now: Date): { from: string; to: string } {
  // Week runs Saturday -> Friday (Bangladesh standard business week)
  const offsetFromSat = (now.getDay() + 1) % 7;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetFromSat);
  return { from: toIsoDate(start), to: toIsoDate(now) };
}

export function getLastWeekBounds(now: Date): { from: string; to: string } {
  const thisWeek = getThisWeekBounds(now);
  const to = addDaysIso(thisWeek.from, -1);
  const from = addDaysIso(thisWeek.from, -7);
  return { from, to };
}

export function getThisMonthBounds(now: Date): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  return { from: toIsoDate(start), to: toIsoDate(now) };
}

export function getLastMonthBounds(now: Date): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  return { from: toIsoDate(start), to: toIsoDate(end) };
}

export interface ComputedReportRange {
  rangeKey: ReportRangeKey;
  from: string;
  to: string;
  label: string;
  tuple: [string, string, string];
  prevRange?: { from: string; to: string; label: string };
}

export function computeReportRange(
  sel: ReportSelection,
  now: Date = new Date(),
): ComputedReportRange {
  const todayIso = toIsoDate(now);
  const rk = sel.rangeKey;

  if (rk === 'today') {
    const yest = addDaysIso(todayIso, -1);
    return {
      rangeKey: rk,
      from: todayIso,
      to: todayIso,
      label: 'আজ',
      tuple: [todayIso, todayIso, 'আজ'],
      prevRange: { from: yest, to: yest, label: 'গতকাল' },
    };
  }

  if (rk === 'yest') {
    const yest = addDaysIso(todayIso, -1);
    const dayBefore = addDaysIso(todayIso, -2);
    return {
      rangeKey: rk,
      from: yest,
      to: yest,
      label: 'গতকাল',
      tuple: [yest, yest, 'গতকাল'],
      prevRange: { from: dayBefore, to: dayBefore, label: 'পরশু' },
    };
  }

  if (rk === 'this_week') {
    const { from, to } = getThisWeekBounds(now);
    const prev = getLastWeekBounds(now);
    return {
      rangeKey: rk,
      from,
      to,
      label: 'এই সপ্তাহ',
      tuple: [from, to, 'এই সপ্তাহ'],
      prevRange: { ...prev, label: 'গত সপ্তাহ' },
    };
  }

  if (rk === 'last_week') {
    const { from, to } = getLastWeekBounds(now);
    const prevTo = addDaysIso(from, -1);
    const prevFrom = addDaysIso(from, -7);
    return {
      rangeKey: rk,
      from,
      to,
      label: 'গত সপ্তাহ',
      tuple: [from, to, 'গত সপ্তাহ'],
      prevRange: { from: prevFrom, to: prevTo, label: 'আগের সপ্তাহ' },
    };
  }

  if (rk === 'this_month') {
    const { from, to } = getThisMonthBounds(now);
    const prev = getLastMonthBounds(now);
    return {
      rangeKey: rk,
      from,
      to,
      label: 'এই মাস',
      tuple: [from, to, 'এই মাস'],
      prevRange: { ...prev, label: 'গত মাস' },
    };
  }

  if (rk === 'last_month') {
    const { from, to } = getLastMonthBounds(now);
    const startPrev2 = new Date(now.getFullYear(), now.getMonth() - 2, 1);
    const endPrev2 = new Date(now.getFullYear(), now.getMonth() - 1, 0);
    return {
      rangeKey: rk,
      from,
      to,
      label: 'গত মাস',
      tuple: [from, to, 'গত মাস'],
      prevRange: { from: toIsoDate(startPrev2), to: toIsoDate(endPrev2), label: 'আগের মাস' },
    };
  }

  // Custom range
  const rawFrom = sel.customFrom || addDaysIso(todayIso, -6);
  const rawTo = sel.customTo || todayIso;
  const from = rawFrom <= rawTo ? rawFrom : rawTo;
  const to = rawFrom <= rawTo ? rawTo : rawFrom;
  const spanDays =
    Math.max(
      1,
      Math.round((fromIsoDate(to).getTime() - fromIsoDate(from).getTime()) / 86_400_000) + 1,
    );
  const prevTo = addDaysIso(from, -1);
  const prevFrom = addDaysIso(from, -spanDays);
  const label = sel.labelOverride || `${formatBnDateShort(from)} – ${formatBnDateShort(to)}`;

  return {
    rangeKey: 'custom',
    from,
    to,
    label,
    tuple: [from, to, label],
    prevRange: { from: prevFrom, to: prevTo, label: 'পূর্ববর্তী সময়' },
  };
}

export function enumerateDates(fromIso: string, toIso: string, maxDays = 93): string[] {
  const out: string[] = [];
  let cur = fromIso;
  while (cur <= toIso && out.length < maxDays) {
    out.push(cur);
    cur = addDaysIso(cur, 1);
  }
  return out;
}

export interface ParsedBengaliDateQuery {
  kind: 'single_day' | 'period';
  isoDate?: string;
  label: string;
  reportSelection?: ReportSelection;
}

export function parseBengaliDateQuery(
  rawText: string,
  now: Date = new Date(),
): ParsedBengaliDateQuery | null {
  const t = bn(rawText)
    .normalize('NFC')
    .replace(/[\u200c\u200d]/g, ' ')
    .replace(/[,।!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!t) return null;

  const todayIso = toIsoDate(now);

  // 1. Explicit ISO YYYY-MM-DD
  const isoMatch = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m - 1)) {
      const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      return { kind: 'single_day', isoDate: iso, label: formatIsoToBnDate(iso) };
    }
  }

  // 2. Named month + day (e.g. "১২ ডিসেম্বরের হিসাব", "১লা জানুয়ারি")
  for (const [regex, monthIdx] of MONTH_ALIASES) {
    if (regex.test(t)) {
      const cleaned = t
        .replace(/(\d+)\s*(?:লা|রা|ঠা|ই|শে|এর|র)?/g, '$1')
        .trim();
      const dayBefore = cleaned.match(new RegExp(`(\\d{1,2})\\s*(?:তারিখ(?:ের|ে)?\\s*)?(?:${regex.source})`, 'i'));
      const dayAfter = cleaned.match(new RegExp(`(?:${regex.source})\\s*(\\d{1,2})`, 'i'));
      const yearMatch = cleaned.match(/\b(20\d{2})\b/);
      const matchedDay = Number(dayBefore?.[1] || dayAfter?.[1] || 0);
      if (matchedDay >= 1 && matchedDay <= 31) {
        let year = yearMatch ? Number(yearMatch[1]) : now.getFullYear();
        if (!yearMatch && /গত বছর/.test(t)) year -= 1;
        if (matchedDay <= daysInMonth(year, monthIdx)) {
          const iso = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(matchedDay).padStart(2, '0')}`;
          return { kind: 'single_day', isoDate: iso, label: formatIsoToBnDate(iso) };
        }
      }
    }
  }

  // 3. "গত মাসের X তারিখ"
  const lastMonthDayMatch = t.match(/গত\s*মাস(?:ের)?\s*(\d{1,2})\s*(?:লা|রা|ঠা|ই|শে)?\s*তারিখ/);
  if (lastMonthDayMatch) {
    const dNum = Number(lastMonthDayMatch[1]);
    const prevMonthFirst = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const maxD = daysInMonth(prevMonthFirst.getFullYear(), prevMonthFirst.getMonth());
    if (dNum >= 1 && dNum <= maxD) {
      const iso = toIsoDate(
        new Date(prevMonthFirst.getFullYear(), prevMonthFirst.getMonth(), dNum),
      );
      return { kind: 'single_day', isoDate: iso, label: formatIsoToBnDate(iso) };
    }
  }

  // 4. "এই মাসের X তারিখ" or standalone "১৫ তারিখের হিসাব"
  const thisMonthDayMatch =
    t.match(/(?:এই|চলতি)\s*মাস(?:ের)?\s*(\d{1,2})\s*(?:লা|রা|ঠা|ই|শে)?\s*তারিখ/) ||
    t.match(/(\d{1,2})\s*(?:লা|রা|ঠা|ই|শে)?\s*তারিখ(?:ের|ে)?/);
  if (thisMonthDayMatch) {
    const dNum = Number(thisMonthDayMatch[1]);
    const maxD = daysInMonth(now.getFullYear(), now.getMonth());
    if (dNum >= 1 && dNum <= maxD) {
      const iso = toIsoDate(new Date(now.getFullYear(), now.getMonth(), dNum));
      return { kind: 'single_day', isoDate: iso, label: formatIsoToBnDate(iso) };
    }
  }

  // 5. Relative single days: পরশু / গতকাল / আজ
  if (/পরশু/.test(t)) {
    const iso = addDaysIso(todayIso, -2);
    return { kind: 'single_day', isoDate: iso, label: `পরশু (${formatIsoToBnDate(iso)})` };
  }
  if (/গতকাল|কালকের|গত\s*কাল|আগের\s*দিন/.test(t)) {
    const iso = addDaysIso(todayIso, -1);
    return { kind: 'single_day', isoDate: iso, label: `গতকাল (${formatIsoToBnDate(iso)})` };
  }
  if (/আজ|আজকে|আজকের/.test(t) && !/সপ্তাহ|মাস/.test(t)) {
    return { kind: 'single_day', isoDate: todayIso, label: `আজ (${formatIsoToBnDate(todayIso)})` };
  }

  // 6. Period ranges: গত সপ্তাহ / এই সপ্তাহ / ১ সপ্তাহ / গত মাস / এই মাস / ১ মাস / X দিনের
  if (/গত\s*সপ্তাহ|আগের\s*সপ্তাহ/.test(t)) {
    const bounds = getLastWeekBounds(now);
    return {
      kind: 'period',
      label: `গত সপ্তাহ (${formatBnDateShort(bounds.from)} – ${formatBnDateShort(bounds.to)})`,
      reportSelection: { rangeKey: 'last_week' },
    };
  }
  if (/এই\s*সপ্তাহ|চলতি\s*সপ্তাহ/.test(t)) {
    const bounds = getThisWeekBounds(now);
    return {
      kind: 'period',
      label: `এই সপ্তাহ (${formatBnDateShort(bounds.from)} – ${formatBnDateShort(bounds.to)})`,
      reportSelection: { rangeKey: 'this_week' },
    };
  }
  if (/১\s*সপ্তাহ|এক\s*সপ্তাহ|সপ্তাহের/.test(t)) {
    const from = addDaysIso(todayIso, -6);
    return {
      kind: 'period',
      label: `গত ৭ দিন (${formatBnDateShort(from)} – ${formatBnDateShort(todayIso)})`,
      reportSelection: {
        rangeKey: 'custom',
        customFrom: from,
        customTo: todayIso,
        labelOverride: 'গত ৭ দিন',
      },
    };
  }

  if (/গত\s*মাস|আগের\s*মাস/.test(t)) {
    const bounds = getLastMonthBounds(now);
    return {
      kind: 'period',
      label: `গত মাস (${formatBnDateShort(bounds.from)} – ${formatBnDateShort(bounds.to)})`,
      reportSelection: { rangeKey: 'last_month' },
    };
  }
  if (/এই\s*মাস|চলতি\s*মাস/.test(t)) {
    const bounds = getThisMonthBounds(now);
    return {
      kind: 'period',
      label: `এই মাস (${formatBnDateShort(bounds.from)} – ${formatBnDateShort(bounds.to)})`,
      reportSelection: { rangeKey: 'this_month' },
    };
  }
  if (/১\s*মাস|এক\s*মাস/.test(t)) {
    const from = addDaysIso(todayIso, -29);
    return {
      kind: 'period',
      label: `গত ৩০ দিন (${formatBnDateShort(from)} – ${formatBnDateShort(todayIso)})`,
      reportSelection: {
        rangeKey: 'custom',
        customFrom: from,
        customTo: todayIso,
        labelOverride: 'গত ৩০ দিন',
      },
    };
  }

  // "X দিনের হিসাব"
  const xDaysMatch = t.match(/(\d{1,3})\s*দিন(?:ের)?/);
  if (xDaysMatch) {
    const count = Math.max(1, Math.min(365, Number(xDaysMatch[1]) || 1));
    if (count === 1) {
      return { kind: 'single_day', isoDate: todayIso, label: `আজ (${formatIsoToBnDate(todayIso)})` };
    }
    const from = addDaysIso(todayIso, -(count - 1));
    return {
      kind: 'period',
      label: `গত ${tb(count)} দিন (${formatBnDateShort(from)} – ${formatBnDateShort(todayIso)})`,
      reportSelection: {
        rangeKey: 'custom',
        customFrom: from,
        customTo: todayIso,
        labelOverride: `গত ${tb(count)} দিন`,
      },
    };
  }

  return null;
}
