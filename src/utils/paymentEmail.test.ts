import test from 'node:test';
import assert from 'node:assert/strict';
import type { PaymentRequest } from '../types';
import { buildAdminPaymentUrl, parseAdminPaymentHash } from './deepLink';
import {
  buildAdminPaymentEmail,
  buildCustomerStatusEmail,
  escapeHtml,
  filterPaymentHistory,
  PaymentNotifyRateLimiter,
} from './paymentEmail';

test('parseAdminPaymentHash parses valid approve and reject hash routes safely', () => {
  assert.deepEqual(parseAdminPaymentHash('#/admin/payments/pay_123'), {
    paymentId: 'pay_123',
    focusReject: false,
  });
  assert.deepEqual(parseAdminPaymentHash('#/admin/payments/pay-abc_9?action=reject'), {
    paymentId: 'pay-abc_9',
    focusReject: true,
  });
  assert.equal(parseAdminPaymentHash('#/admin/payments/../secret'), null);
  assert.equal(parseAdminPaymentHash('#/other/route'), null);
  assert.equal(parseAdminPaymentHash(''), null);
});

test('buildAdminPaymentUrl normalizes missing protocol or trailing slashes', () => {
  assert.equal(
    buildAdminPaymentUrl('example.com/', 'pay123', false),
    'https://example.com/#/admin/payments/pay123',
  );
  assert.equal(
    buildAdminPaymentUrl('https://my.app.run.app///', 'pay123', true),
    'https://my.app.run.app/#/admin/payments/pay123?action=reject',
  );
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
});

test('buildAdminPaymentEmail escapes HTML injection and builds subject/links from data', () => {
  const mail = buildAdminPaymentEmail({
    paymentId: 'p001',
    userName: 'করিম <script>alert(1)</script>\nFake',
    shopName: 'বিসমিল্লাহ "অটো"',
    userEmail: 'karim@example.com',
    userPhone: '01711223344',
    senderBkash: '01811223344',
    trxId: 'TRX<99>',
    amount: 499,
    plan: 'মাসিক প্ল্যান (৩০ দিন)',
    createdAtMs: Date.UTC(2026, 11, 10, 6, 30, 0),
    currentExpiryMs: Date.UTC(2026, 11, 20, 6, 30, 0),
    appUrl: 'https://amar-hisab.example.com/',
  });

  assert.ok(mail.subject.startsWith('নতুন পেমেন্ট অনুরোধ — ৳৪৯৯ — '));
  assert.ok(!mail.subject.includes('\n'));
  assert.ok(!mail.html.includes('<script>'));
  assert.ok(mail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(mail.html.includes('বিসমিল্লাহ &quot;অটো&quot;'));
  assert.ok(mail.html.includes('০১৭১১২২৩৩৪৪'));
  assert.ok(mail.html.includes('০১৮১১২২৩৩৪৪'));
  assert.ok(mail.html.includes('TRX&lt;99&gt;'));
  assert.ok(mail.html.includes('p001'));
  assert.ok(mail.html.includes('https://amar-hisab.example.com/#/admin/payments/p001'));
  assert.ok(mail.html.includes('https://amar-hisab.example.com/#/admin/payments/p001?action=reject'));
});

test('buildCustomerStatusEmail generates escaped approve and reject emails', () => {
  const approved = buildCustomerStatusEmail({
    status: 'approved',
    userName: 'রহিম',
    shopName: 'রহিম মোটরস',
    expiryMs: Date.UTC(2027, 0, 10, 12, 0),
    appUrl: 'https://amar-hisab.example.com',
  });
  assert.ok(approved.html.includes('আপনার সাবস্ক্রিপশন চালু হয়েছে, মেয়াদ'));

  const rejected = buildCustomerStatusEmail({
    status: 'rejected',
    userName: 'রহিম',
    shopName: 'রহিম মোটরস',
    reason: '<b>TrxID</b> মেলেনি',
    appUrl: 'https://amar-hisab.example.com',
  });
  assert.ok(rejected.html.includes('&lt;b&gt;TrxID&lt;/b&gt; মেলেনি'));
});

test('PaymentNotifyRateLimiter enforces 5/hour limit and duplicates per paymentId', () => {
  const limiter = new PaymentNotifyRateLimiter(5, 3600_000);
  const t0 = 1_700_000_000_000;

  for (let i = 1; i <= 5; i++) {
    const res = limiter.checkAndConsume('u1', `p${i}`, t0 + i * 1000);
    assert.deepEqual(res, { allowed: true });
    limiter.markNotified(`p${i}`);
  }

  // Duplicate paymentId is rejected as duplicate
  assert.deepEqual(limiter.checkAndConsume('u1', 'p1', t0 + 10_000), {
    allowed: false,
    reason: 'duplicate',
  });

  // 6th distinct paymentId within the same hour hits rate_limited
  assert.deepEqual(limiter.checkAndConsume('u1', 'p6', t0 + 20_000), {
    allowed: false,
    reason: 'rate_limited',
  });

  // After 1 hour elapses, u1 can send again
  assert.deepEqual(limiter.checkAndConsume('u1', 'p6', t0 + 3600_000 + 5000), {
    allowed: true,
  });
});

test('filterPaymentHistory filters by status and searches TrxID, senderBkash, or userName', () => {
  const sample: PaymentRequest[] = [
    {
      id: '1',
      uid: 'u1',
      userEmail: 'a@b.com',
      userName: 'রহিম মিয়া',
      shopName: 'রহিম স্টোর',
      senderBkash: '01711111111',
      trxId: 'ABC1234',
      amount: 499,
      status: 'pending',
      createdAtMs: 1,
    },
    {
      id: '2',
      uid: 'u2',
      userEmail: 'c@d.com',
      userName: 'করিম উদ্দিন',
      shopName: 'করিম অটো',
      senderBkash: '01822222222',
      trxId: 'XYZ9999',
      amount: 499,
      status: 'approved',
      createdAtMs: 2,
    },
    {
      id: '3',
      uid: 'u3',
      userEmail: 'e@f.com',
      userName: 'সালমা বেগম',
      shopName: 'সালমা ট্রেডার্স',
      senderBkash: '01933333333',
      trxId: 'BAD0001',
      amount: 499,
      status: 'rejected',
      adminNote: 'TrxID ভুল',
      createdAtMs: 3,
    },
  ];

  assert.equal(filterPaymentHistory(sample, 'all', '').length, 2);
  assert.equal(filterPaymentHistory(sample, 'approved', '').length, 1);
  assert.equal(filterPaymentHistory(sample, 'rejected', '').length, 1);
  assert.deepEqual(
    filterPaymentHistory(sample, 'all', 'xyz9999').map((p) => p.id),
    ['2'],
  );
  assert.deepEqual(
    filterPaymentHistory(sample, 'all', '০১৯৩৩').map((p) => p.id),
    ['3'],
  );
  assert.deepEqual(
    filterPaymentHistory(sample, 'all', 'করিম').map((p) => p.id),
    ['2'],
  );
});
