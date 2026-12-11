import React, { useEffect, useRef, useState } from 'react';
import type { AppConfig, PaymentRequest, UserProfile, UserSubscription } from '../types';
import {
  adminApprovePayment,
  adminRejectPayment,
  fetchUserSubAndPayments,
  subscribePaymentById,
} from '../firebase/store';
import { notifyCustomerPaymentDecision, resendAdminPaymentEmail } from '../firebase/paymentApi';
import { formatBnDate, money, tb } from '../utils/bengali';
import { formatDhakaDateTime } from '../utils/paymentEmail';
import { ConfirmSheet } from './BottomSheets';
import { AppLogo } from './Icons';
import { VoiceInput } from './VoiceField';

interface Props {
  paymentId: string;
  focusReject: boolean;
  adminEmail: string;
  config: AppConfig;
  onExitToApp: () => void;
  onOpenAdminPanel: () => void;
  onToast: (msg: string) => void;
}

export const AdminPaymentDeepLinkView: React.FC<Props> = ({
  paymentId,
  focusReject,
  adminEmail,
  config,
  onExitToApp,
  onOpenAdminPanel,
  onToast,
}) => {
  const [loading, setLoading] = useState(true);
  const [payment, setPayment] = useState<PaymentRequest | null>(null);
  const [loadError, setLoadError] = useState('');
  const [targetProfile, setTargetProfile] = useState<UserProfile | null>(null);
  const [targetSub, setTargetSub] = useState<UserSubscription | null>(null);
  const [previousPayments, setPreviousPayments] = useState<PaymentRequest[]>([]);
  const [rejectOpen, setRejectOpen] = useState(focusReject);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectErr, setRejectErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'approve' | 'reject' | null>(null);
  const rejectInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRejectOpen(focusReject);
    if (focusReject) {
      window.setTimeout(() => rejectInputRef.current?.focus(), 120);
    }
  }, [focusReject, paymentId]);

  useEffect(() => {
    setLoading(true);
    setLoadError('');
    const unsub = subscribePaymentById(
      paymentId,
      (p) => {
        setPayment(p);
        setLoading(false);
      },
      () => {
        setLoadError('পেমেন্ট তথ্য লোড করা যায়নি।');
        setLoading(false);
      },
    );
    return unsub;
  }, [paymentId]);

  useEffect(() => {
    if (!payment?.uid) return;
    let active = true;
    void fetchUserSubAndPayments(payment.uid).then((info) => {
      if (!active) return;
      setTargetProfile(info.profile);
      setTargetSub(info.sub);
      setPreviousPayments(info.previousPayments.filter((x) => x.id !== payment.id));
    });
    return () => {
      active = false;
    };
  }, [payment?.uid, payment?.id, payment?.status]);

  const executeApprove = async () => {
    if (!payment) return;
    setBusy(true);
    try {
      await adminApprovePayment(payment, adminEmail);
      onToast('✅ পেমেন্ট অনুমোদিত হয়েছে (+৩০ দিন)');
      if (config.notifyCustomerEmail !== false) {
        void notifyCustomerPaymentDecision(payment.id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('ALREADY_PROCESSED:')) {
        onToast('আগেই এপ্রুভ/রিজেক্ট করা হয়েছে');
      } else {
        onToast('অনুমোদন করা যায়নি, আবার চেষ্টা করুন');
      }
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  };

  const executeReject = async () => {
    if (!payment) return;
    const cleanReason = rejectReason.trim();
    if (!cleanReason) {
      setRejectErr('বাতিলের কারণ লেখা বাধ্যতামূলক');
      setConfirmAction(null);
      return;
    }
    setBusy(true);
    try {
      await adminRejectPayment(payment.id, cleanReason, adminEmail);
      setRejectOpen(false);
      setRejectReason('');
      setRejectErr('');
      onToast('পেমেন্ট বাতিল করা হয়েছে');
      if (config.notifyCustomerEmail !== false) {
        void notifyCustomerPaymentDecision(payment.id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('ALREADY_PROCESSED:')) {
        onToast('আগেই এপ্রুভ/রিজেক্ট করা হয়েছে');
      } else {
        onToast('বাতিল করা যায়নি, আবার চেষ্টা করুন');
      }
    } finally {
      setBusy(false);
      setConfirmAction(null);
    }
  };

  const handleResendEmail = async () => {
    if (!payment || resending) return;
    setResending(true);
    try {
      const res = await resendAdminPaymentEmail(payment.id);
      onToast(
        res.emailStatus === 'sent'
          ? '✅ অ্যাডমিন ইমেইল আবার পাঠানো হয়েছে'
          : '⚠️ ইমেইল পাঠানো যায়নি (SMTP কনফিগারেশন দেখুন)',
      );
    } finally {
      setResending(false);
    }
  };

  const isAlreadyProcessed = Boolean(payment && payment.status !== 'pending');
  const displayPhone = payment?.userPhone || targetProfile?.ph || 'দেওয়া হয়নি';
  const currentExpiryDisplay =
    targetSub && targetSub.expiryMs > 0
      ? formatDhakaDateTime(targetSub.expiryMs)
      : payment?.currentExpiryMs
        ? formatDhakaDateTime(payment.currentExpiryMs)
        : 'নেই';

  return (
    <div style={{ padding: '20px 18px 40px', maxWidth: '520px', margin: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div className="rw">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div className="lg" style={{ width: '40px', height: '40px' }}>
            <AppLogo />
          </div>
          <div>
            <b>পেমেন্ট যাচাই</b>
            <small className="mu" style={{ display: 'block' }}>অ্যাডমিন অনুমোদন প্যানেল</small>
          </div>
        </div>
        <button type="button" className="chip" onClick={onExitToApp}>
          অ্যাপে যান
        </button>
      </div>

      {loading && (
        <div className="card">
          <p className="mu c">পেমেন্ট তথ্য লোড হচ্ছে…</p>
        </div>
      )}

      {!loading && loadError && (
        <div className="card">
          <b className="ro">{loadError}</b>
          <button type="button" className="btn l" onClick={onExitToApp}>
            মূল অ্যাপে ফিরে যান
          </button>
        </div>
      )}

      {!loading && !loadError && !payment && (
        <div className="card">
          <b className="ro">পেমেন্ট অনুরোধটি পাওয়া যায়নি</b>
          <small className="mu">Payment ID: {paymentId}</small>
          <button type="button" className="btn l" onClick={onOpenAdminPanel}>
            অ্যাডমিন প্যানেলে দেখুন
          </button>
        </div>
      )}

      {!loading && payment && (
        <>
          {isAlreadyProcessed && (
            <div
              className="card"
              style={{
                borderColor: payment.status === 'approved' ? 'var(--g)' : 'var(--o)',
                background: payment.status === 'approved' ? '#e8f5ec' : '#fff0ea',
              }}
              data-testid="already-processed-banner"
            >
              <div className="rw">
                <b className={payment.status === 'approved' ? 'gr' : 'ro'}>
                  আগেই এপ্রুভ/রিজেক্ট করা হয়েছে
                </b>
                <span className={`bg ${payment.status === 'rejected' ? 'lw' : ''}`}>
                  {payment.status === 'approved' ? 'অনুমোদিত' : 'বাতিল'}
                </span>
              </div>
              {payment.adminNote && (
                <small style={{ color: 'var(--t)' }}>
                  <b>নোট:</b> {payment.adminNote}
                </small>
              )}
              {payment.approvedBy && (
                <small className="mu">যাচাইকারী: {payment.approvedBy}</small>
              )}
            </div>
          )}

          <div className="card">
            <div className="rw">
              <div>
                <b style={{ fontSize: '18px' }}>{payment.userName}</b>
                <small className="mu" style={{ display: 'block' }}>{payment.shopName}</small>
              </div>
              <span className="bg">{money(payment.amount)}</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '14px', marginTop: '4px' }}>
              <div><span className="mu">অ্যাপ ইমেইল:</span> <b>{payment.userEmail || '—'}</b></div>
              <div><span className="mu">গ্রাহকের মোবাইল (প্রোফাইল):</span> <b>{tb(displayPhone)}</b></div>
              <div><span className="mu">প্রেরকের বিকাশ নম্বর:</span> <b>{tb(payment.senderBkash)}</b></div>
              <div><span className="mu">bKash TrxID:</span> <b>{payment.trxId}</b></div>
              <div><span className="mu">প্ল্যান:</span> <b>{payment.plan || 'মাসিক প্ল্যান (৩০ দিন)'}</b></div>
              <div><span className="mu">অনুরোধের সময়:</span> <b>{formatDhakaDateTime(payment.createdAtMs)}</b></div>
              <div>
                <span className="mu">বর্তমান সাবস্ক্রিপশন:</span>{' '}
                <b>
                  {targetSub
                    ? `${targetSub.status === 'active' ? 'সক্রিয়' : targetSub.status === 'trial' ? 'ট্রায়াল' : targetSub.status === 'cancelled' ? 'বাতিল' : 'মেয়াদ শেষ'} (${currentExpiryDisplay})`
                    : 'নেই'}
                </b>
              </div>
              <div><span className="mu">Payment ID:</span> <code>{payment.id}</code></div>
              <div className="rw" style={{ marginTop: '4px' }}>
                <span className={`bg ${payment.emailStatus !== 'sent' ? 'lw' : ''}`}>
                  {payment.emailStatus === 'sent' ? 'ইমেইল পাঠানো হয়েছে' : 'ইমেইল যায়নি'}
                </span>
                <button
                  type="button"
                  className="chip"
                  disabled={resending}
                  onClick={() => void handleResendEmail()}
                >
                  {resending ? 'পাঠানো হচ্ছে…' : 'আবার পাঠান'}
                </button>
              </div>
            </div>
          </div>

          {!isAlreadyProcessed && (
            <div className="card">
              <b>সিদ্ধান্ত নিন</b>
              <div className="grid">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => setConfirmAction('approve')}
                >
                  এপ্রুভ করুন (৩০ দিন)
                </button>
                <button
                  type="button"
                  className="btn r"
                  disabled={busy}
                  onClick={() => {
                    setRejectOpen(true);
                    setRejectErr('');
                    window.setTimeout(() => rejectInputRef.current?.focus(), 50);
                  }}
                >
                  রিজেক্ট করুন
                </button>
              </div>

              {rejectOpen && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                  <label>
                    রিজেক্ট করার কারণ (বাধ্যতামূলক)
                    <VoiceInput
                      inputRef={rejectInputRef}
                      voiceLabel="রিজেক্ট করার কারণ"
                      placeholder="যেমন: TrxID মেলেনি বা টাকা কম পাঠানো হয়েছে"
                      value={rejectReason}
                      onValueChange={(val) => {
                        setRejectReason(val);
                        if (rejectErr) setRejectErr('');
                      }}
                      disabled={busy}
                    />
                  </label>
                  {rejectErr && <div className="er">{rejectErr}</div>}
                  <button
                    type="button"
                    className="btn o"
                    disabled={busy || !rejectReason.trim()}
                    onClick={() => {
                      if (!rejectReason.trim()) {
                        setRejectErr('বাতিলের কারণ লেখা বাধ্যতামূলক');
                        return;
                      }
                      setConfirmAction('reject');
                    }}
                  >
                    রিজেক্ট নিশ্চিত করুন
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="card">
            <b>গ্রাহকের পূর্ববর্তী পেমেন্ট ({tb(previousPayments.length)})</b>
            {previousPayments.length === 0 ? (
              <small className="mu">পূর্ববর্তী কোনো পেমেন্ট নেই</small>
            ) : (
              previousPayments.slice(0, 8).map((prev) => (
                <div key={prev.id} className="row" style={{ boxShadow: 'none' }}>
                  <div className="fl">
                    <b>{prev.trxId} · {money(prev.amount)}</b>
                    <small>{formatBnDate(prev.createdAtMs)}</small>
                  </div>
                  <span className={`bg ${prev.status === 'rejected' ? 'lw' : ''}`}>
                    {prev.status === 'approved'
                      ? 'অনুমোদিত'
                      : prev.status === 'rejected'
                        ? 'বাতিল'
                        : 'অপেক্ষমাণ'}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="grid">
            <button type="button" className="btn l" onClick={onOpenAdminPanel}>
              সব পেমেন্ট দেখুন
            </button>
            <button type="button" className="btn l" onClick={onExitToApp}>
              মূল অ্যাপে যান
            </button>
          </div>
        </>
      )}

      {confirmAction === 'approve' && payment && (
        <ConfirmSheet
          title="পেমেন্ট অনুমোদন করবেন?"
          message={`${payment.userName} (${payment.shopName})-এর ${money(payment.amount)} পেমেন্ট (TrxID: ${payment.trxId}) অনুমোদন করে ৩০ দিন মেয়াদ চালু করা হবে।`}
          confirmLabel="হ্যাঁ, এপ্রুভ করুন"
          tone="primary"
          busy={busy}
          zIndex={30}
          onCancel={() => {
            if (!busy) setConfirmAction(null);
          }}
          onConfirm={() => void executeApprove()}
        />
      )}

      {confirmAction === 'reject' && payment && (
        <ConfirmSheet
          title="পেমেন্ট বাতিল করবেন?"
          message={`${payment.userName}-এর পেমেন্ট (TrxID: ${payment.trxId}) “${rejectReason.trim()}” কারণে বাতিল করা হবে।`}
          confirmLabel="হ্যাঁ, রিজেক্ট করুন"
          tone="danger"
          busy={busy}
          zIndex={30}
          onCancel={() => {
            if (!busy) setConfirmAction(null);
          }}
          onConfirm={() => void executeReject()}
        />
      )}
    </div>
  );
};
