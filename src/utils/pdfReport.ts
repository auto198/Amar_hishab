import type { AppData, ReportSelection } from '../types';
import {
  computeAccountingPeriodSummary,
  DEBT_TYPE_LABELS,
  getEffectiveDebtType,
} from './accounting';
import {
  computeCategoryBreakdown,
  computeComparisonMetrics,
  generateLocalInsights,
} from './analytics';
import { day, leftDebt, money, tb } from './bengali';
import { computeReportRange } from './dates';

const escHtml = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] || c));

export function printPdfReport(params: {
  biz: string;
  name: string;
  selection: ReportSelection;
  db: AppData;
  deductPersonalFromProfit?: boolean;
  aiTips?: string[] | null;
  onStart?: () => void;
}) {
  const { biz, name, selection, db, deductPersonalFromProfit = true, aiTips, onStart } = params;
  const computed = computeReportRange(selection);
  const summary = computeAccountingPeriodSummary(db, computed.from, computed.to, {
    deductPersonalFromProfit,
  });
  const breakdown = computeCategoryBreakdown(db, computed.from, computed.to, {
    deductPersonalFromProfit,
  });
  const comparison = computeComparisonMetrics(db, new Date(), { deductPersonalFromProfit });
  const insights = generateLocalInsights(db, selection, new Date(), { deductPersonalFromProfit });
  const m = (n: number) => money(n);

  const cmpRows =
    selection.rangeKey === 'this_month' || selection.rangeKey === 'last_month'
      ? { title: 'মাসিক তুলনা (এই মাস বনাম গত মাস)', rows: comparison.monthly }
      : { title: 'সাপ্তাহিক তুলনা (এই সপ্তাহ বনাম গত সপ্তাহ)', rows: comparison.weekly };

  const sortedProdMetrics = summary.productMetrics
    .slice()
    .sort((a, b) => b.recognisedProfit - a.recognisedProfit || b.salesAmount - a.salesAmount);

  const html = `<!DOCTYPE html><html lang="bn"><head><meta charset="utf-8"><title>হিসাব-রিপোর্ট-${day()}</title><link href="https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;600;700&display=swap" rel="stylesheet"><style>body{font-family:'Hind Siliguri',sans-serif;padding:20px;color:#16211b}h1{color:#087A3C;margin:0}h3{margin:18px 0 6px;color:#005B2B}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;font-size:13px}.r{text-align:right}.k{display:flex;gap:10px;margin:12px 0;flex-wrap:wrap}.k div{flex:1;min-width:120px;border:1px solid #cfe3d6;border-radius:10px;padding:10px}.k b{font-size:17px;display:block}.bar{height:7px;background:#e6ede8;border-radius:6px;overflow:hidden;width:100px;display:inline-block}.bar i{display:block;height:100%}.ins{background:#f4f7f5;border:1px solid #cfe3d6;border-radius:10px;padding:10px 14px;font-size:13px;line-height:1.55}.good{color:#087A3C;font-weight:600}.bad{color:#F15A24;font-weight:600}.pers{color:#6D28D9;font-weight:600}.tot td{font-weight:700;background:#f7faf8}</style></head><body><h1>${escHtml(biz)}</h1><div>হিসাব রিপোর্ট · ${escHtml(computed.label)} (${tb(computed.from)} – ${tb(computed.to)}) · ${escHtml(name)}</div>
<div class="k"><div>পণ্য বিক্রির আয়<b>${m(summary.productProfitRecognised)}</b></div><div>অন্যান্য আয়<b>${m(summary.otherIncome)}</b></div><div>মোট আয়<b>${m(summary.totalIncome)}</b></div><div>দোকান খরচ<b>${m(summary.shopExpense)}</b></div><div>ব্যক্তিগত খরচ<b>${m(summary.personalExpense)}</b></div><div>নিট লাভ<b>${m(summary.netProfit)}</b></div></div>
<div class="k"><div>মোট পাওনা<b>${m(leftDebt(db.debts, 'receive'))}</b></div><div>মোট দেনা<b>${m(leftDebt(db.debts, 'pay'))}</b></div><div>মোট ক্রয় (তথ্য)<b>${m(summary.totalPurchasedAmount)}</b></div><div>স্টক মূল্য<b>${m(summary.stockValue)}</b></div></div>
<h3>আয় ও লাভের পূর্ণ বিবরণ</h3><table><tr><th>বিভাগ</th><th class="r">টাকা</th></tr><tr><td>নগদ পণ্য বিক্রি থেকে আয়</td><td class="r">${m(summary.cashSaleProductProfit)}</td></tr><tr><td>বাকি বিক্রি আদায় থেকে আয়</td><td class="r">${m(summary.creditCollectionProductProfit)}</td></tr><tr><td>অন্যান্য আয় (সার্ভিস/কমিশন)</td><td class="r">${m(summary.otherIncome)}</td></tr><tr class="tot"><td>মোট আয় (পণ্য বিক্রি + অন্যান্য)</td><td class="r good">${m(summary.totalIncome)}</td></tr><tr><td>দোকান পরিচালনার খরচ (পণ্য ক্রয় ব্যতীত)</td><td class="r bad">− ${m(summary.shopExpense)}</td></tr><tr><td>ব্যক্তিগত খরচ ${summary.personalExpenseDeducted ? '(নিট লাভ থেকে বাদ)' : '(নিট লাভ থেকে বাদ নয়)'}</td><td class="r pers">${summary.personalExpenseDeducted ? '− ' : ''}${m(summary.personalExpense)}</td></tr><tr class="tot"><td>নিট লাভ (মোট আয় − হিসাবকৃত খরচ)</td><td class="r ${summary.netProfit >= 0 ? 'good' : 'bad'}">${m(summary.netProfit)}</td></tr><tr><td>মোট বিক্রি মূল্য / বিক্রিত পণ্যের খরচ (COGS)</td><td class="r">${m(summary.totalSalesAmount)} / ${m(summary.totalSalesCogs)}</td></tr>${
    summary.unrecognisedProfitTotal > 0
      ? `<tr><td>অনাদায়ী বাকি বিক্রির লাভ (আদায়ের অপেক্ষায়)</td><td class="r">${m(summary.unrecognisedProfitTotal)}</td></tr>`
      : ''
  }</table>
<h3>${escHtml(cmpRows.title)}</h3><table><tr><th>খাত</th><th class="r">বর্তমান</th><th class="r">পূর্ববর্তী</th><th class="r">পরিবর্তন</th></tr>${cmpRows.rows
    .map(
      (r) =>
        `<tr><td>${escHtml(r.label)}</td><td class="r">${m(r.current)}</td><td class="r">${m(r.previous)}</td><td class="r ${
          r.isGood ? 'good' : 'bad'
        }">${escHtml(r.sentence)}</td></tr>`,
    )
    .join('')}</table>
<h3>পণ্যভিত্তিক বিক্রি ও লাভ</h3><table><tr><th>পণ্য</th><th class="r">বিক্রি (পিস)</th><th class="r">বিক্রি মূল্য</th><th class="r">খরচ (COGS)</th><th class="r">অর্জিত আয়</th></tr>${
    sortedProdMetrics
      .map(
        (pm) =>
          `<tr><td>${escHtml(pm.productName)}</td><td class="r">${tb(pm.soldQty)}</td><td class="r">${m(
            pm.salesAmount,
          )}</td><td class="r">${pm.hasUnknownCost ? '⚠ অজানা' : m(pm.cogsAmount)}</td><td class="r ${
            pm.recognisedProfit >= 0 ? 'good' : 'bad'
          }">${m(pm.recognisedProfit)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="5">এই সময়ে কোনো পণ্য বিক্রি হয়নি</td></tr>'
  }</table>
<h3>খাতভিত্তিক খরচ</h3><table><tr><th>খাত</th><th>গ্রাফ</th><th class="r">শতাংশ</th><th class="r">টাকা</th></tr>${
    breakdown.items
      .map(
        (c) =>
          `<tr><td>${escHtml(c.category)} (${tb(c.count)})</td><td><span class="bar"><i style="width:${Math.max(
            4,
            c.pct,
          )}%;background:${escHtml(c.color)}"></i></span></td><td class="r">${tb(
            c.pct,
          )}%</td><td class="r">${m(c.amount)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="4">কোনো খরচ নেই</td></tr>'
  }</table>
<h3>সহজ বিশ্লেষণ ও পরামর্শ</h3><div class="ins">${insights
    .map((line) => `<div>• ${escHtml(line)}</div>`)
    .join('')}${
    aiTips && aiTips.length > 0
      ? '<hr style="border:0;border-top:1px solid #dce5de;margin:8px 0"><b>AI পরামর্শ:</b>' +
        aiTips.map((tip) => `<div>• ${escHtml(tip)}</div>`).join('')
      : ''
  }</div>
<h3>আয়-ব্যয় বিবরণী (${tb(summary.ledgerItems.length)}টি)</h3><table><tr><th>তারিখ</th><th>বিবরণ</th><th>ধরন</th><th class="r">টাকা</th></tr>${
    summary.ledgerItems
      .map(
        (item) =>
          `<tr><td>${tb(item.date)}</td><td>${escHtml(item.title)}${
            item.personal ? ' <small class="pers">[ব্যক্তিগত]</small>' : ''
          }${item.cat ? ` <small>[${escHtml(item.cat)}]</small>` : ''}${
            item.info ? '<br><small>' + escHtml(item.info) + '</small>' : ''
          }</td><td>${
            item.kind === 'income'
              ? item.amt < 0
                ? 'বিক্রি ক্ষতি'
                : 'আয়'
              : item.personal
                ? 'ব্যক্তিগত খরচ'
                : 'দোকান খরচ'
          }</td><td class="r">${m(item.amt)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="4">কোনো লেনদেন নেই</td></tr>'
  }</table>
<h3>বাকি হিসাব</h3><table><tr><th>নাম</th><th>ধরন</th><th class="r">মোট</th><th class="r">বাকি</th></tr>${
    db.debts
      .filter((d) => d.amt > d.paid)
      .map(
        (d) =>
          `<tr><td>${escHtml(d.person)}</td><td>${escHtml(DEBT_TYPE_LABELS[getEffectiveDebtType(d)])}</td><td class="r">${m(d.amt)}</td><td class="r">${m(d.amt - d.paid)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="4">কোনো বাকি নেই</td></tr>'
  }</table>
<h3>পণ্যের স্টক</h3><table><tr><th>পণ্য</th><th>পিস</th><th class="r">গড় কেনা দাম</th><th class="r">বিক্রি দাম</th></tr>${
    db.prods
      .map(
        (p) =>
          `<tr><td>${escHtml(p.name)}</td><td>${tb(p.qty)}</td><td class="r">${
            p.costUnknown || !(p.cost > 0) ? '⚠ অজানা' : m(p.cost)
          }</td><td class="r">${m(p.price)}</td></tr>`,
      )
      .join('') || '<tr><td colspan="4">কোনো পণ্য নেই</td></tr>'
  }</table></body></html>`;

  const fr = document.createElement('iframe');
  fr.style.cssText = 'position:fixed;width:0;height:0;border:0';
  document.body.append(fr);
  fr.contentDocument?.write(html);
  fr.contentDocument?.close();
  onStart?.();
  setTimeout(() => {
    fr.contentWindow?.focus();
    fr.contentWindow?.print();
    setTimeout(() => fr.remove(), 60_000);
  }, 900);
}
