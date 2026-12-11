export interface AdminPaymentRoute {
  paymentId: string;
  focusReject: boolean;
}

const SAFE_PAYMENT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function parseAdminPaymentHash(hash: string): AdminPaymentRoute | null {
  const raw = String(hash || '').trim();
  if (!raw) return null;
  const normalized = raw.startsWith('#') ? raw.slice(1) : raw;
  const qIdx = normalized.indexOf('?');
  const pathPart = (qIdx >= 0 ? normalized.slice(0, qIdx) : normalized).replace(/\/+$/, '');
  const queryPart = qIdx >= 0 ? normalized.slice(qIdx + 1) : '';

  const match = /^\/admin\/payments\/([^/]+)$/.exec(pathPart);
  if (!match) return null;

  let paymentId = '';
  try {
    paymentId = decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
  if (!SAFE_PAYMENT_ID_RE.test(paymentId)) return null;

  const params = new URLSearchParams(queryPart);
  const focusReject = params.get('action') === 'reject';

  return { paymentId, focusReject };
}

export function normalizeAppOrigin(rawAppUrl: string | undefined | null): string {
  const trimmed = String(rawAppUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === 'MY_APP_URL') {
    return 'https://ais-pre-lqigmqyj6ghomxtw6aigpp-833663531311.asia-northeast1.run.app';
  }
  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.startsWith('localhost') || trimmed.startsWith('127.0.0.1')
      ? `http://${trimmed}`
      : `https://${trimmed}`;

  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'https://ais-pre-lqigmqyj6ghomxtw6aigpp-833663531311.asia-northeast1.run.app';
    }
    return parsed.origin;
  } catch {
    return 'https://ais-pre-lqigmqyj6ghomxtw6aigpp-833663531311.asia-northeast1.run.app';
  }
}

export function buildAdminPaymentUrl(
  appUrl: string | undefined | null,
  paymentId: string,
  focusReject = false,
): string {
  const origin = normalizeAppOrigin(appUrl);
  const safeId = encodeURIComponent(String(paymentId || '').trim());
  return `${origin}/#/admin/payments/${safeId}${focusReject ? '?action=reject' : ''}`;
}
