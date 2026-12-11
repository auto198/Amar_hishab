import type { Debt, DebtKind, FormIntent, Product, Transaction, TxType } from '../types';

const BENGALI_DIGITS = '০১২৩৪৫৬৭৮৯';

export const tb = (n: string | number): string =>
  String(n).replace(/\d/g, (d) => BENGALI_DIGITS[Number(d)]);

export const bn = (s: string): string =>
  String(s ?? '').replace(/[০-৯]/g, (d) => String(BENGALI_DIGITS.indexOf(d)));

export const parseNumInput = (s: string): number => {
  const normalized = bn(s).replace(/,/g, '').replace(/[^0-9.]/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? n : 0;
};

export const money = (n: number | string | undefined | null): string =>
  '৳ ' + tb((Number(n) || 0).toLocaleString('en-US'));

export const day = (offset = 0): string => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${da}`;
};

export const uid = (): string =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export type RangeKey = 'today' | 'yest' | 'week' | 'month' | 'all';

export const rng = (k: RangeKey, baseDay?: string): [string, string, string] => {
  const d = baseDay || day();
  if (k === 'today') return [d, d, 'আজ'];
  if (k === 'week') {
    if (baseDay) {
      const dt = new Date(baseDay + 'T00:00:00');
      dt.setDate(dt.getDate() - 6);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const da = String(dt.getDate()).padStart(2, '0');
      return [`${y}-${m}-${da}`, d, 'গত ৭ দিন'];
    }
    return [day(-6), d, 'গত ৭ দিন'];
  }
  if (k === 'month') return [d.slice(0, 8) + '01', d, 'এই মাস'];
  if (k === 'yest') {
    if (baseDay) {
      const dt = new Date(baseDay + 'T00:00:00');
      dt.setDate(dt.getDate() - 1);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const da = String(dt.getDate()).padStart(2, '0');
      const prev = `${y}-${m}-${da}`;
      return [prev, prev, 'গতকাল'];
    }
    const prev = day(-1);
    return [prev, prev, 'গতকাল'];
  }
  return ['0000', '9999', 'সব সময়'];
};

export const inR = (x: Pick<Transaction, 'date'>, r: [string, string, string]): boolean =>
  x.date >= r[0] && x.date <= r[1];

export const sumTx = (txs: Transaction[], t: TxType, r: [string, string, string]): number =>
  txs.filter((x) => x.type === t && inR(x, r)).reduce((a, x) => a + x.amt, 0);

export const leftDebt = (debts: Debt[], k: DebtKind): number =>
  debts.filter((d) => d.kind === k).reduce((a, d) => a + Math.max(0, d.amt - d.paid), 0);

export const saleInfo = (p: Product, q: number, a: number): string => {
  const e = a - p.price * q;
  const r = [
    e >= 0
      ? `নির্ধারিত দামের চেয়ে ${money(e)} বেশি`
      : `নির্ধারিত দামের চেয়ে ${money(-e)} কম`,
  ];
  if (p.cost) r.push('লাভ ' + money(a - p.cost * q));
  return r.join(' · ');
};

export const TY: Record<FormIntent, string> = {
  income: 'আয়',
  expense: 'খরচ',
  receive: 'পাওনা',
  pay: 'দেনা',
  sale: 'পণ্য বিক্রি',
  buy: 'পণ্য কেনা',
  prod: 'পণ্য',
};

export function formatBnDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString('bn-BD', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return tb(new Date(ms).toISOString().slice(0, 10));
  }
}

export function evalCalcExpr(expr: string): number | null {
  if (!/^[0-9+\-*/.() ]+$/.test(expr) || !/\d/.test(expr)) return null;
  try {
    // Safe arithmetic evaluator without eval/Function on arbitrary identifiers
    const tokens = expr.replace(/\s+/g, '').match(/(\d+(?:\.\d+)?|\.\d+|[+\-*/()])/g);
    if (!tokens || tokens.join('') !== expr.replace(/\s+/g, '')) return null;
    let idx = 0;

    const parseExpr = (): number => {
      let val = parseTerm();
      while (tokens[idx] === '+' || tokens[idx] === '-') {
        const op = tokens[idx++];
        const rhs = parseTerm();
        val = op === '+' ? val + rhs : val - rhs;
      }
      return val;
    };

    const parseTerm = (): number => {
      let val = parseFactor();
      while (tokens[idx] === '*' || tokens[idx] === '/') {
        const op = tokens[idx++];
        const rhs = parseFactor();
        val = op === '*' ? val * rhs : val / rhs;
      }
      return val;
    };

    const parseFactor = (): number => {
      const tok = tokens[idx];
      if (tok === '+' || tok === '-') {
        idx++;
        const f = parseFactor();
        return tok === '-' ? -f : f;
      }
      if (tok === '(') {
        idx++;
        const v = parseExpr();
        if (tokens[idx] !== ')') throw new Error('unbalanced');
        idx++;
        return v;
      }
      const n = Number(tok);
      if (!Number.isFinite(n)) throw new Error('nan');
      idx++;
      return n;
    };

    const result = parseExpr();
    if (idx !== tokens.length || !Number.isFinite(result)) return null;
    return Math.round(result * 100) / 100;
  } catch {
    return null;
  }
}

export function getApiBaseUrl(): string {
  const configured = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE_URL || '';
  return configured.replace(/\/+$/, '');
}
