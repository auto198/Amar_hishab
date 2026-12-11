import type { AppData, FormDraft, ParsedResult } from '../types';
import {
  computeAccountingPeriodSummary,
  DEBT_TYPE_LABELS,
  getEffectiveDebtType,
} from './accounting';
import { normalizeBengaliStt } from './aiTools';
import { bn, day, inR, leftDebt, money, rng, tb } from './bengali';
import { guessExpenseCategory } from './categories';

const STOP = new Set(
  'আজ আজকে টাকা করেছি করেছ করে পেয়েছি পেলাম দিয়েছি দিলাম বিক্রি বিক্রির বিক্রয় খরচ খরচের হয়েছে আমি আমার ৳ কিনেছি কিনলাম কিনে কিনছি ক্রয় পাব পাবো পাই পায় পায পাবে পাবেন কাছে কাছ থেকে দেব দিব দিতে হবে এবং ও টা টি পিস যোগ এড করো করুন স্টকে পণ্য দাম নিয়েছি ধার কেনা প্রতি দরে মোট টাকায় দিয়ে আমাকে আমাদের'.split(
    ' ',
  ),
);

const nm = (w = ''): string => {
  const s = w.trim();
  if (!s) return '';
  const withoutErKe = s.replace(/(?:ের|কে)$/, '').trim();
  if (withoutErKe !== s) return withoutErKe;
  if (s.endsWith('র') && s.length > 2 && /[াুূেৈোৌ]$/.test(s.slice(0, -1))) {
    return s.slice(0, -1).trim();
  }
  return s;
};

function emptyDraft(type: FormDraft['type'], overrides: Partial<FormDraft> = {}): FormDraft {
  return {
    type,
    amt: 0,
    note: '',
    person: '',
    pid: '',
    qty: 1,
    name: '',
    cost: 0,
    price: 0,
    phone: '',
    photo: '',
    ...overrides,
  };
}

export function parseLocal(raw: string, db: AppData, baseDay?: string): ParsedResult {
  const r = parse0(raw, db, baseDay);
  const p = (bn(raw).match(/01[3-9]\d{8}/) || [])[0];
  if (r.S && p && (r.S.type === 'pay' || r.S.type === 'receive')) {
    r.S.phone = p;
  }
  return r;
}

function parse0(raw: string, db: AppData, baseDay?: string): ParsedResult {
  const t = normalizeBengaliStt(raw)
    .replace(/01[3-9]\d{8}/g, ' ')
    .replace(/[,।!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const w = t.split(' ');
  const qm = t.match(/(\d+)\s*(?:টা|টি|পিস|খানা|জোড়া|কেজি|লিটার)/);
  const am = t.match(/(\d+)\s*(?:টাকা|৳)/) || t.match(/৳\s*(\d+)/);
  const qty = qm ? Number(qm[1]) : 1;
  const amt = am
    ? Number(am[1])
    : [...t.matchAll(/\d+/g)]
        .map((m) => Number(m[0]))
        .filter((n) => !qm || n !== Number(qm[1]))[0] || 0;
  const note = w.filter((x) => !STOP.has(x) && !/^\d+$/.test(x)).join(' ');
  const ci = w.findIndex((x) => x.startsWith('কাছ'));
  const H = raw;
  const per = /করে|প্রতি|দরে|পিস দাম/.test(t) && !/মোট/.test(t);
  const first = w.find((x) => !STOP.has(x) && !/^\d+$/.test(x) && !x.startsWith('আমা'));

  if (
    /পণ্য|স্টক/.test(t) &&
    /যোগ|এড|আছে|রাখ/.test(t) &&
    !/কয়|কত/.test(t) &&
    !/কিনে|কিনল/.test(t)
  ) {
    const c = t.match(/কেনা(?: দাম)?\s*(\d+)/);
    const t2 = t.replace(/কেনা(?: দাম)?\s*\d+\s*(?:টাকা)?/, '');
    const p = t2.match(/(\d+)\s*(?:টাকা|৳)/);
    return {
      S: emptyDraft('prod', {
        name: note,
        qty,
        price: p ? Number(p[1]) : 0,
        cost: c ? Number(c[1]) : 0,
        heard: H,
      }),
    };
  }

  const pr = db.prods.find((p) => t.includes(p.name));
  const third = /পাবে|পাবেন|পায|পাইবে|পাচ্ছে/.test(t);
  const firstP = /পাব|পাই|পাচ্ছি|পাওনা/.test(t.replace(/পাবে/g, ''));

  if (amt && third && !/পেয়েছে/.test(t)) {
    return { S: emptyDraft('pay', { person: nm(first || ''), amt, heard: H }) };
  }
  if (amt && firstP && /কাছ/.test(t)) {
    return {
      S: emptyDraft('receive', {
        person: ci > 0 && !/^আমা|^আমি/.test(w[ci - 1]) ? nm(w[ci - 1]) : nm(first),
        amt,
        heard: H,
      }),
    };
  }
  if (amt && /দিতে হবে|দেব|দিব|ধার নিয়েছি|বাকিতে (?:কিনেছি|নিয়েছি)/.test(t)) {
    return {
      S: emptyDraft('pay', {
        person: ci > 0 ? nm(w[ci - 1]) : nm(w.find((x) => /কে$/.test(x))),
        amt,
        heard: H,
      }),
    };
  }
  if (/কিনেছি|কিনলাম|কিনে|কিনছি|ক্রয়|কেনা হয়েছে/.test(t) && (qm || pr) && amt) {
    const u = per ? amt : Math.round(amt / qty);
    return {
      S: emptyDraft('buy', {
        name: pr ? pr.name : note,
        qty,
        cost: u,
        price: pr ? pr.price : 0,
        cat: 'পণ্য কেনা',
        heard: H,
      }),
    };
  }
  if (pr && /বিক্রি|বেচ/.test(t)) {
    return {
      S: emptyDraft('sale', {
        pid: pr.id,
        qty,
        amt: per && qm ? amt * qty : amt,
        heard: H,
      }),
    };
  }
  if (!amt) {
    return { ans: answerLocal(t, db, baseDay) };
  }
  if (/পেয়েছি|পেলাম|বিক্রি|আয়|ইনকাম/.test(t)) {
    return {
      S: emptyDraft('income', {
        amt,
        note: (note || H) + (/বিক্রি/.test(t) && !/বিক্রি/.test(note) ? ' বিক্রি' : ''),
        heard: H,
      }),
    };
  }
  const expNote = note || H;
  return {
    S: emptyDraft('expense', {
      amt,
      note: expNote,
      cat: guessExpenseCategory(expNote),
      heard: H,
    }),
  };
}

export function answerLocal(t: string, db: AppData, baseDay?: string): string {
  const p = db.prods.find((x) => t.includes(x.name));
  if (p) {
    const b =
      (db.purchases || []).filter((x) => x.productId === p.id).reduce((a, x) => a + x.qty, 0) +
      db.tx.filter((x) => x.pid === p.id && x.k === 'buy').reduce((a, x) => a + (x.q || 0), 0);
    const s =
      (db.sales || []).filter((x) => x.productId === p.id).reduce((a, x) => a + x.qty, 0) +
      db.tx
        .filter((x) => x.pid === p.id && x.type === 'income' && !x.migrated)
        .reduce((a, x) => a + (x.q || 0), 0);
    const hasCost = !p.costUnknown && p.cost > 0;
    return `${p.name}:\n• এখন স্টকে আছে ${tb(p.qty)} পিস\n• কেনা দাম ${
      hasCost ? money(p.cost) + ' (প্রতি পিস)' : '⚠ অজানা'
    }\n• বিক্রি দাম ${
      p.price ? money(p.price) + ' (প্রতি পিস)' : 'দেওয়া নেই'
    }\n• স্টকের মূল্য ${hasCost ? money(p.qty * p.cost) : '⚠ অজানা'}\n• মোট কেনা ${tb(b)} পিস, বিক্রি ${tb(s)} পিস`;
  }

  const k = /গতকাল/.test(t)
    ? 'yest'
    : /সপ্তাহ|৭ দিন/.test(t)
      ? 'week'
      : /মাস/.test(t)
        ? 'month'
        : /মোট|সব|এ পর্যন্ত/.test(t) && !/পাওনা|দেনা|স্টক/.test(t)
          ? 'all'
          : 'today';
  const r = rng(k, baseDay);
  const L = k === 'today' ? 'আজকের' : r[2] + '-এর';
  const summary = computeAccountingPeriodSummary(db, r[0], r[1]);
  const i = summary.totalIncome;
  const e = summary.totalExpense;

  const by = (q: 'receive' | 'pay') => {
    const m: Record<string, number> = {};
    db.debts
      .filter((x) => x.kind === q && x.amt > x.paid)
      .forEach((x) => {
        m[x.person] = (m[x.person] || 0) + x.amt - x.paid;
      });
    return Object.entries(m)
      .map(([n, a]) => `• ${n}: ${money(a)}`)
      .join('\n');
  };

  if (/স্টক|পণ্য|মাল/.test(t)) {
    return db.prods.length
      ? 'স্টক:\n' +
          db.prods
            .map(
              (prod) =>
                `• ${prod.name}: ${tb(prod.qty)} পিস · কেনা ${
                  prod.costUnknown || !(prod.cost > 0) ? '⚠ অজানা' : money(prod.cost)
                } · বিক্রি ${money(prod.price)}`,
            )
            .join('\n') +
          `\nস্টকের মোট কেনা মূল্য ${money(summary.stockValue)}`
      : 'কোনো পণ্য যোগ করা নেই।';
  }
  if (/পাওনা|পাব|কার কাছে/.test(t)) {
    return `মোট পাওনা ${money(leftDebt(db.debts, 'receive'))}।\n` + (by('receive') || 'কেউ বাকি নেই।');
  }
  if (/দেনা|দিতে হবে|কাকে/.test(t)) {
    return `মোট দেনা ${money(leftDebt(db.debts, 'pay'))}।\n` + (by('pay') || 'কাউকে দিতে হবে না।');
  }
  if (/লাভ/.test(t)) {
    return `${L} লাভ ${money(i - e)} (আয় ${money(i)} − খরচ ${money(e)})।`;
  }
  if (/বিক্রি/.test(t)) {
    const m: Record<string, [number, number]> = {};
    (db.sales || [])
      .filter((x) => inR(x, r))
      .forEach((x) => {
        m[x.productName] = m[x.productName] || [0, 0];
        m[x.productName][0] += x.qty;
        m[x.productName][1] += x.total;
      });
    const s = Object.entries(m)
      .map(([n, a]) => `• ${n}: ${tb(a[0])} পিস, ${money(a[1])}`)
      .join('\n');
    return `${L} পণ্য বিক্রি:\n` + (s || 'কোনো পণ্য বিক্রি হয়নি।');
  }
  if (/খরচ/.test(t) && !/হিসাব/.test(t)) {
    return `${L} মোট খরচ ${money(e)}।`;
  }
  if (/আয়|ইনকাম/.test(t) && !/হিসাব/.test(t)) {
    return `${L} মোট আয় ${money(i)} (পণ্য বিক্রির আয় ${money(summary.productProfitRecognised)} + অন্যান্য আয় ${money(summary.otherIncome)})।`;
  }
  if (!/হিসাব|সারাংশ|রিপোর্ট|কত/.test(t)) {
    return 'আমি বুঝতে পারিনি। জিজ্ঞেস করুন: “আজকের হিসাব”, “এই মাসের লাভ”, “মটর কয়টা আছে”, “কার কাছে পাবো”। অথবা বলুন: “আবিরের কাছে ৫০০ টাকা পাবো”।';
  }
  const X = summary.ledgerItems
    .slice(-15)
    .map((x) => `• ${x.kind === 'income' ? 'আয়' : 'খরচ'}: ${x.title} — ${money(x.amt)}`)
    .join('\n');
  return (
    `${L} হিসাব:\nআয় ${money(i)}\nখরচ ${money(e)}\nলাভ ${money(i - e)}\n` +
    (X ? '\n' + X + '\n' : '') +
    `\nমোট পাওনা ${money(leftDebt(db.debts, 'receive'))} · মোট দেনা ${money(
      leftDebt(db.debts, 'pay'),
    )}`
  );
}

export function buildAiContext(db: AppData) {
  const R = (k: 'today' | 'yest' | 'week' | 'month' | 'all') => {
    const r = rng(k);
    const s = computeAccountingPeriodSummary(db, r[0], r[1]);
    return {
      income: s.totalIncome,
      product_profit: s.productProfitRecognised,
      other_income: s.otherIncome,
      expense: s.totalExpense,
    };
  };
  const by = (k: 'receive' | 'pay') => {
    const m: Record<string, number> = {};
    db.debts
      .filter((x) => x.kind === k && x.amt > x.paid)
      .forEach((x) => {
        m[x.person] = (m[x.person] || 0) + x.amt - x.paid;
      });
    return m;
  };
  return {
    today_date: day(),
    today: R('today'),
    yesterday: R('yest'),
    last7days: R('week'),
    this_month: R('month'),
    all_time: R('all'),
    owed_to_me: by('receive'),
    i_owe: by('pay'),
    open_debts: db.debts
      .filter((d) => d.amt > d.paid)
      .slice(0, 35)
      .map((d) => {
        const dt = getEffectiveDebtType(d);
        return {
          person: d.person,
          kind: d.kind,
          debtType: dt,
          debtLabel: DEBT_TYPE_LABELS[dt],
          remaining: d.amt - d.paid,
          date: d.date,
        };
      }),
    products: db.prods.map((p) => ({
      id: p.id,
      name: p.name,
      stock: p.qty,
      buy_price: p.costUnknown ? null : p.cost,
      cost_unknown: Boolean(p.costUnknown || !(p.cost > 0)),
      sell_price: p.price,
      total_bought: (db.purchases || [])
        .filter((x) => x.productId === p.id)
        .reduce((a, x) => a + x.qty, 0),
      total_sold: (db.sales || [])
        .filter((x) => x.productId === p.id)
        .reduce((a, x) => a + x.qty, 0),
    })),
    recent_transactions: db.tx.slice(-30).map((x) => [x.date, x.type, x.amt, x.note]),
  };
}

export interface AiJsonResponse {
  intent?: string;
  amt?: number;
  note?: string;
  person?: string;
  product?: string;
  phone?: string;
  qty?: number;
  unit_cost?: number;
  price?: number;
  answer?: string;
}

export function mapAiJsonToResult(
  j: AiJsonResponse,
  rawText: string,
  db: AppData,
): ParsedResult | null {
  const k = j.intent;
  const H = rawText;
  const n = (x: unknown) => Number(x) || 0;
  const f = (s?: string) =>
    s ? db.prods.find((p) => p.name.includes(s) || s.includes(p.name)) : undefined;

  if ((k === 'answer' || k === 'unknown') && j.answer) {
    return { ans: j.answer };
  }
  if (k === 'income' || k === 'expense') {
    const label = j.note || H;
    return n(j.amt) > 0
      ? {
          S: emptyDraft(k, {
            amt: n(j.amt),
            note: label,
            ...(k === 'expense' ? { cat: guessExpenseCategory(label) } : {}),
            heard: H,
          }),
        }
      : null;
  }
  if (k === 'receive' || k === 'pay') {
    return n(j.amt) > 0 && j.person
      ? {
          S: emptyDraft(k, {
            person: j.person,
            amt: n(j.amt),
            note: j.note || '',
            phone: bn(String(j.phone || '')).replace(/\D/g, ''),
            heard: H,
          }),
        }
      : null;
  }
  if (k === 'sale') {
    const p = f(j.product);
    return p
      ? { S: emptyDraft('sale', { pid: p.id, qty: n(j.qty) || 1, amt: n(j.amt), heard: H }) }
      : null;
  }
  if (k === 'buy' && n(j.unit_cost) > 0 && j.product) {
    const p = f(j.product);
    return {
      S: emptyDraft('buy', {
        name: p ? p.name : j.product,
        qty: n(j.qty) || 1,
        cost: n(j.unit_cost),
        price: p ? p.price : n(j.price),
        cat: 'পণ্য কেনা',
        heard: H,
      }),
    };
  }
  if (k === 'prod' && j.product) {
    return {
      S: emptyDraft('prod', {
        name: j.product,
        qty: n(j.qty) || 1,
        price: n(j.price),
        cost: n(j.unit_cost),
        heard: H,
      }),
    };
  }
  return null;
}
