import type { AppData, ReportSelection } from '../types';
import {
  computeAccountingPeriodSummary,
  DEBT_TYPE_LABELS,
  getEffectiveDebtType,
} from './accounting';
import { normalizeBengaliStt } from './aiTools';
import { bn, evalCalcExpr, leftDebt, money, tb } from './bengali';
import {
  addDaysIso,
  BN_WEEKDAYS,
  computeReportRange,
  formatBnNowClock,
  formatIsoToBnDate,
  fromIsoDate,
  parseBengaliDateQuery,
  toIsoDate,
} from './dates';

export interface LocalRouterResult {
  handled: boolean;
  ans?: string;
  navigateTo?: {
    page: 'report';
    selection: ReportSelection;
  };
}

function normalizeInput(raw: string): string {
  return normalizeBengaliStt(raw)
    .replace(/[,।!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function evaluateBengaliArithmetic(raw: string): { exprLabel: string; value: number } | null {
  const t = normalizeInput(raw);
  if (!t || !/\d/.test(t)) return null;

  // Exclude bookkeeping / date / report sentences
  if (
    /হিসাব|তারিখ|রিপোর্ট|সারাংশ|সপ্তাহ|মাস|বার|বাজে|সময়|স্টক|পণ্য|পাওনা|দেনা|পাবো|পাবে|দিব|দিতে হবে|ধার|বাকি|দিয়েছি|পেয়েছি|কিনেছি|বিক্রি/.test(
      t,
    )
  ) {
    return null;
  }

  const pctMatch = t.match(
    /^(\d+(?:\.\d+)?)\s*(?:এর|র)\s*(\d+(?:\.\d+)?)\s*(?:%|শতাংশ|পার্সেন্ট|পারসেন্ট)(?:\s*(?:কত|হয়|সমান\s*কত))?$/,
  );
  if (pctMatch) {
    const base = Number(pctMatch[1]);
    const pct = Number(pctMatch[2]);
    if (Number.isFinite(base) && Number.isFinite(pct)) {
      const val = Math.round(((base * pct) / 100) * 100) / 100;
      return {
        exprLabel: `${tb(base)} এর ${tb(pct)}%`,
        value: val,
      };
    }
  }

  const subFromMatch = t.match(
    /^(\d+(?:\.\d+)?)\s*থেকে\s*(\d+(?:\.\d+)?)\s*(?:বাদ|বিয়োগ)(?:\s*(?:দিলে|করলে)?\s*(?:কত|হয়))?$/,
  );
  if (subFromMatch) {
    const a = Number(subFromMatch[1]);
    const b = Number(subFromMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const val = Math.round((a - b) * 100) / 100;
      return {
        exprLabel: `${tb(a)} − ${tb(b)}`,
        value: val,
      };
    }
  }

  const hasMathOp = /[+\-*/×÷]|যোগ|বিয়োগ|গুণ|ভাগ/.test(t);
  if (!hasMathOp) return null;

  const cleaned = t
    .replace(/(?:সমান\s*কত|কত\s*হয়|কত|হয়|সমান|\=|\?)+$/g, '')
    .replace(/যোগ/g, '+')
    .replace(/বিয়োগ/g, '-')
    .replace(/গুণ/g, '*')
    .replace(/ভাগ/g, '/')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/(\d)\s*[xX]\s*(\d)/g, '$1*$2')
    .replace(/\s+/g, '');

  const val = evalCalcExpr(cleaned);
  if (val === null) return null;

  const prettyExpr = tb(
    cleaned.replace(/\*/g, ' × ').replace(/\//g, ' ÷ ').replace(/\+/g, ' + ').replace(/-/g, ' − '),
  ).replace(/\s+/g, ' ').trim();
  return { exprLabel: prettyExpr, value: val };
}

function formatSingleDaySummary(
  label: string,
  isoDate: string,
  db: AppData,
  focus?: 'income' | 'expense' | 'profit',
): string {
  const s = computeAccountingPeriodSummary(db, isoDate, isoDate);
  if (focus === 'profit') {
    return `${label}-এর নিট লাভ ${money(s.netProfit)} (আয় ${money(s.totalIncome)} − খরচ ${money(s.totalExpense)})।`;
  }
  if (focus === 'income') {
    return `${label}-এর মোট আয় ${money(s.totalIncome)} (পণ্য বিক্রির আয় ${money(s.productProfitRecognised)} + অন্যান্য আয় ${money(s.otherIncome)})।`;
  }
  if (focus === 'expense') {
    return `${label}-এর মোট খরচ ${money(s.totalExpense)}।`;
  }

  const lines = s.ledgerItems.map((item) => {
    const cat = item.cat ? ` [${item.cat}]` : '';
    const prefix = item.kind === 'income' ? (item.amt < 0 ? 'ক্ষতি' : 'আয়') : 'খরচ';
    return `• ${prefix}${cat}: ${item.title} — ${money(Math.abs(item.amt))}`;
  });

  return (
    `${label}-এর হিসাব:\n` +
    `পণ্য বিক্রির আয় ${money(s.productProfitRecognised)}\n` +
    `অন্যান্য আয় ${money(s.otherIncome)}\n` +
    `মোট আয় ${money(s.totalIncome)}\n` +
    `খরচ ${money(s.totalExpense)}\n` +
    `নিট লাভ ${money(s.netProfit)}` +
    (lines.length ? '\n\n' + lines.join('\n') : '\n\nএই দিনে কোনো লেনদেন নেই।')
  );
}

function formatPeriodSummary(
  label: string,
  fromIso: string,
  toIso: string,
  db: AppData,
  focus?: 'income' | 'expense' | 'profit',
): string {
  const s = computeAccountingPeriodSummary(db, fromIso, toIso);
  if (focus === 'profit') {
    return `${label}-এর নিট লাভ ${money(s.netProfit)} (মোট আয় ${money(s.totalIncome)} − খরচ ${money(s.totalExpense)})।\nরিপোর্ট পেজে চার্ট দেখানো হয়েছে।`;
  }
  if (focus === 'income') {
    return `${label}-এর মোট আয় ${money(s.totalIncome)} (পণ্য বিক্রির আয় ${money(s.productProfitRecognised)} + অন্যান্য আয় ${money(s.otherIncome)})।\nরিপোর্ট পেজে চার্ট দেখানো হয়েছে।`;
  }
  if (focus === 'expense') {
    return `${label}-এর মোট খরচ ${money(s.totalExpense)}।\nরিপোর্ট পেজে চার্ট দেখানো হয়েছে।`;
  }
  return (
    `${label}-এর হিসাব:\n` +
    `পণ্য বিক্রির আয় ${money(s.productProfitRecognised)}\n` +
    `অন্যান্য আয় ${money(s.otherIncome)}\n` +
    `মোট আয় ${money(s.totalIncome)}\n` +
    `খরচ ${money(s.totalExpense)}\n` +
    `নিট লাভ ${money(s.netProfit)}\n` +
    `বিস্তারিত চার্ট ও তুলনা রিপোর্ট পেজে দেখানো হয়েছে।`
  );
}

export function routeLocalCommand(
  rawText: string,
  db: AppData,
  now: Date = new Date(),
): LocalRouterResult {
  const t = normalizeInput(rawText);
  if (!t) return { handled: false };

  // 1. Date / weekday / clock time questions from device clock
  const asksClock = /কয়টা\s*বাজে|সময়\s*কত|এখন\s*কয়টা|কটা\s*বাজে/.test(t);
  const asksDateOrDay = /কি\s*বার|কী\s*বার|কোন\s*বার|আজকের\s*বার|কত\s*তারিখ|তারিখ\s*কত|আজকের\s*তারিখ/.test(t);
  const hasBookkeepingWord = /হিসাব|আয়|ইনকাম|খরচ|লাভ|বিক্রি|স্টক|পাওনা|দেনা|রিপোর্ট/.test(t);

  if ((asksClock || asksDateOrDay) && !hasBookkeepingWord) {
    const { dateLine, timeLine } = formatBnNowClock(now);
    if (asksClock && !asksDateOrDay) {
      return { handled: true, ans: `${timeLine} (${dateLine})।` };
    }
    if (/গতকাল/.test(t)) {
      const yestIso = addDaysIso(toIsoDate(now), -1);
      const yestDate = fromIsoDate(yestIso);
      return {
        handled: true,
        ans: `গতকাল ছিল ${BN_WEEKDAYS[yestDate.getDay()]}, ${formatIsoToBnDate(yestIso)}।`,
      };
    }
    if (asksClock && asksDateOrDay) {
      return { handled: true, ans: `${dateLine}। ${timeLine}।` };
    }
    return { handled: true, ans: `${dateLine}।` };
  }

  // 2. Arithmetic questions (safe parser, zero eval)
  const mathRes = evaluateBengaliArithmetic(rawText);
  if (mathRes) {
    const formattedVal = tb(mathRes.value.toLocaleString('en-US'));
    return {
      handled: true,
      ans: `${mathRes.exprLabel} = ${formattedVal}`,
    };
  }

  // 3. Read-only product / stock / debt queries
  const looksLikeEntryWithMoney =
    /\b\d+\b/.test(t.replace(/01[3-9]\d{8}/g, '')) &&
    /টাকা|৳|কিনেছি|কিনলাম|বিক্রি\s*করেছি|বিক্রি\s*করবো?|বেচবো?|বেচেছি|দিয়েছি|দিলাম|পেয়েছি|পেলাম|পাবো|পাবে|দিব|দিতে হবে|ধার নিয়েছি|বাকিতে|নতুন\s*পণ্য|এড\s*কর|যোগ\s*কর|কিনভাবে|কিলাম|(?:কিভাবে|কিনলাম\s*না).*(?:করে|দরে|টাকা)/.test(
      t,
    ) &&
    !/কয়টা|কত|হিসাব|রিপোর্ট|সারাংশ|তারিখ|গতকাল|সপ্তাহ|মাস/.test(t);

  if (!looksLikeEntryWithMoney) {
    const matchedProd = (db.prods || []).find((x) => t.includes(x.name));
    if (matchedProd && !/হিসাব|রিপোর্ট|তারিখ/.test(t)) {
      const boughtNew = (db.purchases || [])
        .filter((p) => p.productId === matchedProd.id)
        .reduce((a, p) => a + p.qty, 0);
      const boughtLegacy = (db.tx || [])
        .filter((x) => x.pid === matchedProd.id && x.k === 'buy')
        .reduce((a, x) => a + (x.q || 0), 0);
      const soldNew = (db.sales || [])
        .filter((s) => s.productId === matchedProd.id)
        .reduce((a, s) => a + s.qty, 0);
      const soldLegacy = (db.tx || [])
        .filter((x) => x.pid === matchedProd.id && x.type === 'income' && !x.migrated)
        .reduce((a, x) => a + (x.q || 0), 0);
      const hasKnownCost = !matchedProd.costUnknown && matchedProd.cost > 0;
      return {
        handled: true,
        ans:
          `${matchedProd.name}:\n` +
          `• এখন স্টকে আছে ${tb(matchedProd.qty)} পিস\n` +
          `• গড় কেনা দাম ${hasKnownCost ? money(matchedProd.cost) + ' (প্রতি পিস)' : '⚠ অজানা'}\n` +
          `• বিক্রি দাম ${matchedProd.price ? money(matchedProd.price) + ' (প্রতি পিস)' : 'দেওয়া নেই'}\n` +
          `• স্টকের মূল্য ${hasKnownCost ? money(matchedProd.qty * matchedProd.cost) : '⚠ কেনা দাম অজানা'}\n` +
          `• মোট কেনা ${tb(boughtNew + boughtLegacy)} পিস, বিক্রি ${tb(soldNew + soldLegacy)} পিস`,
      };
    }

    if (/স্টক/.test(t) || (/পণ্য|মাল/.test(t) && /কয়টা|কত|আছে|তালিকা/.test(t))) {
      return {
        handled: true,
        ans: db.prods.length
          ? 'স্টক:\n' +
            db.prods
              .map(
                (prod) =>
                  `• ${prod.name}: ${tb(prod.qty)} পিস · কেনা ${
                    prod.costUnknown || !(prod.cost > 0) ? '⚠ অজানা' : money(prod.cost)
                  } · বিক্রি ${money(prod.price)}`,
              )
              .join('\n') +
            `\nস্টকে আটকে থাকা টাকা ${money(
              db.prods.reduce(
                (a, prod) => (prod.costUnknown || !(prod.cost > 0) ? a : a + prod.qty * prod.cost),
                0,
              ),
            )}`
          : 'কোনো পণ্য যোগ করা নেই।',
      };
    }

    if (
      (/পাওনা|কার কাছে পাব|কার কাছে বাকি/.test(t) || (/পাব/.test(t) && /কার কাছে|কত/.test(t))) &&
      !/\d+/.test(t)
    ) {
      const lines = db.debts
        .filter((x) => x.kind === 'receive' && x.amt > x.paid)
        .map((x) => `• ${x.person} (${DEBT_TYPE_LABELS[getEffectiveDebtType(x)]}): ${money(x.amt - x.paid)}`);
      return {
        handled: true,
        ans: `মোট পাওনা ${money(leftDebt(db.debts, 'receive'))}।\n${lines.join('\n') || 'কেউ বাকি নেই।'}`,
      };
    }

    if (/দেনা|কাকে দিতে হবে|কারা পাবে/.test(t) && !/\d+/.test(t)) {
      const lines = db.debts
        .filter((x) => x.kind === 'pay' && x.amt > x.paid)
        .map((x) => `• ${x.person} (${DEBT_TYPE_LABELS[getEffectiveDebtType(x)]}): ${money(x.amt - x.paid)}`);
      return {
        handled: true,
        ans: `মোট দেনা ${money(leftDebt(db.debts, 'pay'))}।\n${lines.join('\n') || 'কাউকে দিতে হবে না।'}`,
      };
    }
  }

  // 4. Period & date report questions
  const isActionSaveEntry =
    /(?:দিয়েছি|দিলাম|পেয়েছি|পেলাম|কিনেছি|কিনলাম|খরচ করেছি|আয় হয়েছে|পাবো|পাবে|দিতে হবে)/.test(
      t,
    ) && !/কত|হিসাব|রিপোর্ট|সারাংশ/.test(t);

  if (!isActionSaveEntry) {
    const focus: 'income' | 'expense' | 'profit' | undefined = /লাভ/.test(t)
      ? 'profit'
      : /খরচ/.test(t) && !/হিসাব|রিপোর্ট/.test(t)
        ? 'expense'
        : /আয়|ইনকাম/.test(t) && !/হিসাব|রিপোর্ট/.test(t)
          ? 'income'
          : undefined;

    const asksReport = /হিসাব|রিপোর্ট|সারাংশ|লাভ|আয়|ইনকাম|খরচ|বিক্রি/.test(t);
    const parsedDate = parseBengaliDateQuery(rawText, now);

    if (parsedDate && (asksReport || parsedDate.kind === 'single_day' || /তারিখ|সপ্তাহ|মাস|দিন/.test(t))) {
      if (parsedDate.kind === 'single_day' && parsedDate.isoDate) {
        return {
          handled: true,
          ans: formatSingleDaySummary(parsedDate.label, parsedDate.isoDate, db, focus),
        };
      }

      if (parsedDate.kind === 'period' && parsedDate.reportSelection) {
        const computed = computeReportRange(parsedDate.reportSelection, now);
        return {
          handled: true,
          ans: formatPeriodSummary(parsedDate.label, computed.from, computed.to, db, focus),
          navigateTo: {
            page: 'report',
            selection: parsedDate.reportSelection,
          },
        };
      }
    }

    if (/সব\s*হিসাব|মোট\s*হিসাব|সর্বমোট/.test(t) && asksReport) {
      const s = computeAccountingPeriodSummary(db, '0000-01-01', '9999-12-31');
      return {
        handled: true,
        ans:
          `সর্বমোট হিসাব:\n` +
          `পণ্য বিক্রির আয় ${money(s.productProfitRecognised)}\n` +
          `অন্যান্য আয় ${money(s.otherIncome)}\n` +
          `মোট আয় ${money(s.totalIncome)}\n` +
          `খরচ ${money(s.totalExpense)}\n` +
          `নিট লাভ ${money(s.netProfit)}\n` +
          `মোট পাওনা ${money(leftDebt(db.debts, 'receive'))} · মোট দেনা ${money(leftDebt(db.debts, 'pay'))}`,
      };
    }
  }

  return { handled: false };
}
