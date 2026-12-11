import test from 'node:test';
import assert from 'node:assert/strict';
import type { PaymentRequest, UserSubscription } from '../types';
import {
  computeRenewedExpiryMs,
  computeSubscriptionAccess,
  getSubscriptionPaymentView,
  isAdminEmailMatch,
  isVerifiedAdmin,
} from './subscription';

test('admin email matching is case-insensitive and requires emailVerified', () => {
  assert.equal(isAdminEmailMatch('AutoWelcome0@GMAIL.com', 'autowelcome0@gmail.com'), true);
  assert.equal(isAdminEmailMatch('user@gmail.com', 'autowelcome0@gmail.com'), false);

  assert.equal(
    isVerifiedAdmin({
      email: 'AUTOWELCOME0@gmail.com',
      emailVerified: true,
      adminEmailFromConfig: 'autowelcome0@gmail.com',
    }),
    true,
  );
  assert.equal(
    isVerifiedAdmin({
      email: 'autowelcome0@gmail.com',
      emailVerified: false,
      adminEmailFromConfig: 'autowelcome0@gmail.com',
    }),
    false,
  );
});

test('verified admin always bypasses subscription lock regardless of sub state', () => {
  const cancelledSub: UserSubscription = {
    uid: 'u1',
    status: 'cancelled',
    expiryMs: 0,
    trialUsed: true,
    updatedBy: 'admin',
  };
  assert.deepEqual(
    computeSubscriptionAccess({ sub: null, isAdmin: true, isOnline: true, nowMs: 1000 }),
    { allowed: true, reason: 'admin', daysLeft: 999 },
  );
  assert.deepEqual(
    computeSubscriptionAccess({ sub: cancelledSub, isAdmin: true, isOnline: true, nowMs: 1000 }),
    { allowed: true, reason: 'admin', daysLeft: 999 },
  );
});

test('normal users without active sub are blocked, active users allowed, expired blocked', () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(
    computeSubscriptionAccess({ sub: null, isAdmin: false, isOnline: true, nowMs: now }),
    { allowed: false, reason: 'missing', daysLeft: 0 },
  );

  const activeSub: UserSubscription = {
    uid: 'u2',
    status: 'active',
    expiryMs: now + 10 * 86_400_000,
    trialUsed: false,
    updatedBy: 'autowelcome0@gmail.com',
  };
  assert.equal(
    computeSubscriptionAccess({ sub: activeSub, isAdmin: false, isOnline: true, nowMs: now }).allowed,
    true,
  );

  const expiredSub: UserSubscription = {
    ...activeSub,
    expiryMs: now - 1000,
  };
  assert.deepEqual(
    computeSubscriptionAccess({ sub: expiredSub, isAdmin: false, isOnline: true, nowMs: now }),
    { allowed: false, reason: 'expired', daysLeft: 0 },
  );
});

test('computeRenewedExpiryMs extends 30 days from max(now, currentExpiry)', () => {
  const now = 1_700_000_000_000;
  const thirtyDays = 30 * 86_400_000;
  assert.equal(computeRenewedExpiryMs(now - 5000, now), now + thirtyDays);
  assert.equal(computeRenewedExpiryMs(now + 10000, now), now + 10000 + thirtyDays);
});

test('getSubscriptionPaymentView picks pending, rejected with reason, or form', () => {
  const base: PaymentRequest = {
    id: 'p1',
    uid: 'u1',
    userEmail: 'u@example.com',
    userName: 'Test',
    shopName: 'Shop',
    senderBkash: '01711111111',
    trxId: 'TRX123',
    amount: 499,
    status: 'pending',
    createdAtMs: 100,
  };

  assert.equal(getSubscriptionPaymentView([]).state, 'form');
  assert.equal(getSubscriptionPaymentView([base]).state, 'pending');

  const rejectedView = getSubscriptionPaymentView([
    base,
    { ...base, id: 'p2', status: 'rejected', adminNote: 'TrxID পাওয়া যায়নি', createdAtMs: 200 },
  ]);
  assert.equal(rejectedView.state, 'rejected');
  if (rejectedView.state === 'rejected') {
    assert.equal(rejectedView.reason, 'TrxID পাওয়া যায়নি');
  }

  const approvedView = getSubscriptionPaymentView([
    { ...base, id: 'p2', status: 'approved', createdAtMs: 300 },
  ]);
  assert.equal(approvedView.state, 'form');
});
