import type { PaymentRequest } from '../types';
import { bn, tb } from './bengali';
import { buildAdminPaymentUrl, normalizeAppOrigin } from './deepLink';

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

export function sanitizeHeaderText(value: unknown, maxLen = 160): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function formatEmailTaka(amount: number): string {
  const rounded = Math.max(0, Math.round(Number(amount) || 0));
  return `৳${tb(rounded.toLocaleString('en-US'))}`;
}

export function formatDhakaDateTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'নেই';
  try {
    const formatted = new Intl.DateTimeFormat('bn-BD', {
      timeZone: 'Asia/Dhaka',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
    return `${formatted} (ঢাকা সময়)`;
  } catch {
    const dhakaMs = ms + 6 * 60 * 60 * 1000;
    const d = new Date(dhakaMs);
    return `${tb(d.toISOString().slice(0, 16).replace('T', ' '))} (ঢাকা সময়)`;
  }
}

export interface AdminPaymentEmailInput {
  paymentId: string;
  userName: string;
  shopName: string;
  userEmail: string;
  userPhone?: string;
  senderBkash: string;
  trxId: string;
  amount: number;
  plan?: string;
  createdAtMs: number;
  currentExpiryMs?: number;
  appUrl?: string | null;
}

export function buildAdminPaymentEmail(input: AdminPaymentEmailInput): {
  subject: string;
  html: string;
  text: string;
  approveUrl: string;
  rejectUrl: string;
} {
  const safeNameHeader = sanitizeHeaderText(input.userName || 'গ্রাহক', 60) || 'গ্রাহক';
  const amountLabel = formatEmailTaka(input.amount);
  const subject = `নতুন পেমেন্ট অনুরোধ — ${amountLabel} — ${safeNameHeader}`;

  const approveUrl = buildAdminPaymentUrl(input.appUrl, input.paymentId, false);
  const rejectUrl = buildAdminPaymentUrl(input.appUrl, input.paymentId, true);

  const planLabel = input.plan?.trim() || 'মাসিক প্ল্যান (৩০ দিন)';
  const phoneDisplay = input.userPhone?.trim() ? tb(input.userPhone.trim()) : 'দেওয়া হয়নি';
  const requestTimeDisplay = formatDhakaDateTime(input.createdAtMs);
  const expiryDisplay =
    input.currentExpiryMs && input.currentExpiryMs > 0
      ? formatDhakaDateTime(input.currentExpiryMs)
      : 'নেই (নতুন / মেয়াদোত্তীর্ণ)';

  const rows: Array<[string, string]> = [
    ['গ্রাহকের নাম', input.userName || '—'],
    ['দোকানের নাম', input.shopName || '—'],
    ['অ্যাপ ইমেইল', input.userEmail || '—'],
    ['গ্রাহকের মোবাইল (প্রোফাইল)', phoneDisplay],
    ['প্রেরকের বিকাশ নম্বর', tb(input.senderBkash || '—')],
    ['bKash TrxID', input.trxId || '—'],
    ['পরিমাণ', amountLabel],
    ['প্ল্যান', planLabel],
    ['অনুরোধের সময়', requestTimeDisplay],
    ['বর্তমান মেয়াদ', expiryDisplay],
    ['Payment ID', input.paymentId],
  ];

  const htmlRows = rows
    .map(
      ([label, val]) =>
        `<tr>` +
        `<td style="padding:10px 12px;border-bottom:1px solid #e6ede8;color:#5b6960;font-size:14px;width:42%;vertical-align:top;">${escapeHtml(label)}</td>` +
        `<td style="padding:10px 12px;border-bottom:1px solid #e6ede8;color:#16211b;font-size:14px;font-weight:600;word-break:break-word;">${escapeHtml(val)}</td>` +
        `</tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="bn">
<body style="margin:0;padding:24px 12px;background:#F4F7F5;font-family:'Hind Siliguri',Arial,sans-serif;color:#16211b;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6ede8;border-radius:20px;overflow:hidden;box-shadow:0 6px 20px rgba(8,122,60,0.08);">
    <div style="background:linear-gradient(135deg,#087A3C,#005B2B);padding:20px 24px;color:#ffffff;">
      <div style="font-size:13px;opacity:0.9;">আমার হিসাব — অ্যাডমিন বিজ্ঞপ্তি</div>
      <h1 style="margin:4px 0 0;font-size:21px;line-height:1.35;">নতুন পেমেন্ট অনুরোধ (${escapeHtml(amountLabel)})</h1>
    </div>
    <div style="padding:20px 24px;">
      <p style="margin:0 0 14px;font-size:15px;line-height:1.5;color:#16211b;">
        একজন গ্রাহক বিকাশে পেমেন্ট করে সাবস্ক্রিপশন চালুর অনুরোধ পাঠিয়েছেন। নিচের তথ্য যাচাই করে অ্যাডমিন অ্যাকাউন্ট দিয়ে লগইন অবস্থায় অনুমোদন বা বাতিল করুন:
      </p>
      <table role="presentation" style="width:100%;border-collapse:collapse;border:1px solid #e6ede8;border-radius:12px;overflow:hidden;">
        ${htmlRows}
      </table>
      <div style="margin-top:20px;display:flex;gap:12px;flex-wrap:wrap;">
        <a href="${escapeHtml(approveUrl)}" style="display:inline-block;background:#087A3C;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 20px;border-radius:12px;">
          অ্যাপে দেখুন ও এপ্রুভ করুন
        </a>
        <a href="${escapeHtml(rejectUrl)}" style="display:inline-block;background:#fff0ea;color:#F15A24;border:1px solid #f7c7b6;text-decoration:none;font-weight:700;font-size:15px;padding:12px 20px;border-radius:12px;">
          রিজেক্ট করুন
        </a>
      </div>
      <div style="margin-top:16px;padding:12px;background:#f4f7f5;border-radius:10px;font-size:12px;color:#5b6960;line-height:1.6;">
        নিরাপত্তার স্বার্থে পেমেন্ট অনুমোদন বা বাতিল করতে অবশ্যই অ্যাডমিন Google অ্যাকাউন্ট দিয়ে লগইন থাকতে হবে।<br />
        সরাসরি লিংক: <a href="${escapeHtml(approveUrl)}" style="color:#087A3C;word-break:break-all;">${escapeHtml(approveUrl)}</a>
      </div>
    </div>
  </div>
</body>
</html>`;

  const text = [
    `নতুন পেমেন্ট অনুরোধ — ${amountLabel} — ${safeNameHeader}`,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    `অ্যাপে দেখুন ও এপ্রুভ করুন: ${approveUrl}`,
    `রিজেক্ট করুন: ${rejectUrl}`,
  ].join('\n');

  return { subject, html, text, approveUrl, rejectUrl };
}

export function buildCustomerStatusEmail(input: {
  status: 'approved' | 'rejected';
  userName: string;
  shopName: string;
  expiryMs?: number;
  reason?: string;
  appUrl?: string | null;
}): { subject: string; html: string; text: string } {
  const safeName = sanitizeHeaderText(input.userName || 'গ্রাহক', 60) || 'গ্রাহক';
  const appOrigin = normalizeAppOrigin(input.appUrl);

  if (input.status === 'approved') {
    const expiryLabel = formatDhakaDateTime(input.expiryMs || 0);
    const subject = 'আপনার সাবস্ক্রিপশন চালু হয়েছে — আমার হিসাব';
    const message = `আপনার সাবস্ক্রিপশন চালু হয়েছে, মেয়াদ ${expiryLabel} পর্যন্ত।`;
    const html = `<!doctype html>
<html lang="bn">
<body style="margin:0;padding:24px 12px;background:#F4F7F5;font-family:'Hind Siliguri',Arial,sans-serif;color:#16211b;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e6ede8;border-radius:20px;overflow:hidden;">
    <div style="background:linear-gradient(135deg,#087A3C,#005B2B);padding:20px 24px;color:#ffffff;">
      <h1 style="margin:0;font-size:20px;">আমার হিসাব — সাবস্ক্রিপশন চালু</h1>
    </div>
    <div style="padding:20px 24px;">
      <p style="margin:0 0 12px;font-size:15px;">প্রিয় ${escapeHtml(safeName)} (${escapeHtml(input.shopName || 'আমার ব্যবসা')}),</p>
      <p style="margin:0 0 18px;font-size:16px;font-weight:600;color:#087A3C;">${escapeHtml(message)}</p>
      <a href="${escapeHtml(appOrigin)}" style="display:inline-block;background:#087A3C;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 20px;border-radius:12px;">
        আমার হিসাব খুলুন
      </a>
    </div>
  </div>
</body>
</html>`;
    const text = `প্রিয় ${safeName},\n${message}\nঅ্যাপ লিংক: ${appOrigin}`;
    return { subject, html, text };
  }

  const reasonText = (input.reason || '').trim() || 'তথ্য যাচাই করা যায়নি — সঠিক TrxID দিয়ে আবার জমা দিন';
  const subject = 'পেমেন্ট অনুরোধ বাতিল হয়েছে — আমার হিসাব';
  const html = `<!doctype html>
<html lang="bn">
<body style="margin:0;padding:24px 12px;background:#F4F7F5;font-family:'Hind Siliguri',Arial,sans-serif;color:#16211b;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e6ede8;border-radius:20px;overflow:hidden;">
    <div style="background:#F15A24;padding:20px 24px;color:#ffffff;">
      <h1 style="margin:0;font-size:20px;">পেমেন্ট অনুরোধ বাতিল হয়েছে</h1>
    </div>
    <div style="padding:20px 24px;">
      <p style="margin:0 0 12px;font-size:15px;">প্রিয় ${escapeHtml(safeName)} (${escapeHtml(input.shopName || 'আমার ব্যবসা')}),</p>
      <p style="margin:0 0 12px;font-size:15px;">আপনার সাম্প্রতিক পেমেন্ট অনুরোধটি অনুমোদন করা যায়নি।</p>
      <div style="background:#fff0ea;border:1px solid #f7c7b6;border-radius:12px;padding:12px;margin-bottom:16px;">
        <strong>কারণ:</strong> ${escapeHtml(reasonText)}
      </div>
      <p style="margin:0 0 16px;font-size:14px;color:#5b6960;">সঠিক বিকাশ নম্বর ও TrxID নিয়ে অ্যাপে আবার জমা দিন।</p>
      <a href="${escapeHtml(appOrigin)}" style="display:inline-block;background:#087A3C;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 20px;border-radius:12px;">
        অ্যাপে যান
      </a>
    </div>
  </div>
</body>
</html>`;
  const text = `প্রিয় ${safeName},\nআপনার পেমেন্ট অনুরোধ বাতিল হয়েছে।\nকারণ: ${reasonText}\nঅ্যাপ লিংক: ${appOrigin}`;
  return { subject, html, text };
}

export class PaymentNotifyRateLimiter {
  private readonly userWindows = new Map<string, number[]>();
  private readonly sentPayments = new Set<string>();

  constructor(
    private readonly maxPerHour = 5,
    private readonly windowMs = 60 * 60 * 1000,
  ) {}

  checkAndConsume(
    uid: string,
    paymentId: string,
    nowMs = Date.now(),
  ): { allowed: true } | { allowed: false; reason: 'duplicate' | 'rate_limited' } {
    if (this.sentPayments.has(paymentId)) {
      return { allowed: false, reason: 'duplicate' };
    }
    const cutoff = nowMs - this.windowMs;
    const recent = (this.userWindows.get(uid) || []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxPerHour) {
      this.userWindows.set(uid, recent);
      return { allowed: false, reason: 'rate_limited' };
    }
    recent.push(nowMs);
    this.userWindows.set(uid, recent);
    return { allowed: true };
  }

  markNotified(paymentId: string): void {
    this.sentPayments.add(paymentId);
  }
}

export type HistoryStatusFilter = 'all' | 'approved' | 'rejected';

export function filterPaymentHistory(
  payments: PaymentRequest[],
  statusFilter: HistoryStatusFilter,
  queryText: string,
): PaymentRequest[] {
  const rawQ = queryText.trim().toLowerCase();
  const normQ = bn(rawQ);

  return payments.filter((p) => {
    if (p.status === 'pending') return false;
    if (statusFilter !== 'all' && p.status !== statusFilter) return false;
    if (!rawQ) return true;

    const haystacks = [
      p.trxId,
      p.senderBkash,
      p.userName,
      p.shopName,
      p.userEmail,
      p.userPhone || '',
      p.id,
    ].map((s) => String(s || '').toLowerCase());

    return haystacks.some((h) => h.includes(rawQ) || (normQ && bn(h).includes(normQ)));
  });
}
