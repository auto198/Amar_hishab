import type { PaymentRequest, UserSubscription } from '../types';

export const OFFLINE_GRACE_MS = 48 * 60 * 60 * 1000; // 48 hours
export const BOOTSTRAP_ADMIN_EMAIL = 'autowelcome0@gmail.com';

export function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export function isAdminEmailMatch(
  email?: string | null,
  adminEmailFromConfig?: string | null,
): boolean {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail) return false;
  const cleanConfig = normalizeEmail(adminEmailFromConfig);
  return cleanEmail === BOOTSTRAP_ADMIN_EMAIL || (Boolean(cleanConfig) && cleanEmail === cleanConfig);
}

export function isVerifiedAdmin(params: {
  email?: string | null;
  emailVerified?: boolean;
  adminEmailFromConfig?: string | null;
}): boolean {
  return (
    params.emailVerified === true &&
    isAdminEmailMatch(params.email, params.adminEmailFromConfig)
  );
}

export interface SubscriptionAccess {
  allowed: boolean;
  reason: 'admin' | 'active' | 'trial' | 'offline_grace' | 'expired' | 'cancelled' | 'missing';
  daysLeft: number;
  graceHoursLeft?: number;
}

export function computeSubscriptionAccess(params: {
  sub: UserSubscription | null;
  isAdmin: boolean;
  isOnline: boolean;
  nowMs?: number;
  lastOnlineValidAtMs?: number | null;
}): SubscriptionAccess {
  const nowMs = params.nowMs ?? Date.now();
  const { sub, isAdmin, isOnline, lastOnlineValidAtMs } = params;

  if (isAdmin) {
    return { allowed: true, reason: 'admin', daysLeft: 999 };
  }

  if (!sub) {
    if (!isOnline && lastOnlineValidAtMs && nowMs - lastOnlineValidAtMs <= OFFLINE_GRACE_MS) {
      const graceHoursLeft = Math.max(
        1,
        Math.ceil((OFFLINE_GRACE_MS - (nowMs - lastOnlineValidAtMs)) / 3600000),
      );
      return { allowed: true, reason: 'offline_grace', daysLeft: 0, graceHoursLeft };
    }
    return { allowed: false, reason: 'missing', daysLeft: 0 };
  }

  if (sub.status === 'cancelled') {
    return { allowed: false, reason: 'cancelled', daysLeft: 0 };
  }

  const msLeft = sub.expiryMs - nowMs;
  if ((sub.status === 'active' || sub.status === 'trial') && msLeft > 0) {
    return {
      allowed: true,
      reason: sub.status,
      daysLeft: Math.max(1, Math.ceil(msLeft / 86400000)),
    };
  }

  // Short offline grace period when device is offline and recently verified valid
  if (!isOnline && lastOnlineValidAtMs && nowMs - lastOnlineValidAtMs <= OFFLINE_GRACE_MS) {
    const graceHoursLeft = Math.max(
      1,
      Math.ceil((OFFLINE_GRACE_MS - (nowMs - lastOnlineValidAtMs)) / 3600000),
    );
    return { allowed: true, reason: 'offline_grace', daysLeft: 0, graceHoursLeft };
  }

  return { allowed: false, reason: 'expired', daysLeft: 0 };
}

export function computeRenewedExpiryMs(currentExpiryMs: number, nowMs = Date.now()): number {
  return Math.max(nowMs, currentExpiryMs) + 30 * 24 * 60 * 60 * 1000;
}

export type SubscriptionPaymentView =
  | { state: 'form' }
  | { state: 'pending'; payment: PaymentRequest }
  | { state: 'rejected'; payment: PaymentRequest; reason: string };

export function getSubscriptionPaymentView(
  payments: PaymentRequest[],
): SubscriptionPaymentView {
  if (!payments.length) return { state: 'form' };
  const sorted = [...payments].sort((a, b) => b.createdAtMs - a.createdAtMs);
  const latest = sorted[0];
  if (latest.status === 'pending') {
    return { state: 'pending', payment: latest };
  }
  if (latest.status === 'rejected') {
    return {
      state: 'rejected',
      payment: latest,
      reason:
        latest.adminNote?.trim() || 'তথ্য যাচাই করা যায়নি — সঠিক TrxID দিয়ে আবার জমা দিন',
    };
  }
  return { state: 'form' };
}
