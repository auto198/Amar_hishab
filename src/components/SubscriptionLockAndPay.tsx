import React, { useState } from 'react';
import type { AppConfig, PaymentRequest, UserProfile, UserSubscription } from '../types';
import { submitPaymentRequest } from '../firebase/store';
import { notifyAdminNewPayment } from '../firebase/paymentApi';
import { bn, formatBnDate, money, tb } from '../utils/bengali';
import { getSubscriptionPaymentView } from '../utils/subscription';
import { AppLogo } from './Icons';
import { VoiceInput } from './VoiceField';

interface Props {
  profile: UserProfile;
  sub: UserSubscription | null;
  config: AppConfig;
  payments: PaymentRequest[];
  isLockScreen?: boolean;
  onClose?: () => void;
  onLogout?: () => void;
  onSaveProfile?: (name: string, biz: string, ph: string) => Promise<void>;
  onToast: (msg: string) => void;
}

export const SubscriptionLockAndPay: React.FC<Props> = ({
  profile,
  sub,
  config,
  payments,
  isLockScreen = false,
  onClose,
  onLogout,
  onSaveProfile,
  onToast,
}) => {
  const [senderBkash, setSenderBkash] = useState(profile.ph || '');
  const [trxId, setTrxId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const [editingProfile, setEditingProfile] = useState(false);
  const [pName, setPName] = useState(profile.name);
  const [pBiz, setPBiz] = useState(profile.biz);
  const [pPh, setPPh] = useState(profile.ph);
  const [pErr, setPErr] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const paymentView = getSubscriptionPaymentView(payments);
  const whatsappDigits = config.whatsappNumber.replace(/\D/g, '');

  const copyBkash = async () => {
    try {
      await navigator.clipboard.writeText(config.bkashNumber);
      onToast('✅ বিকাশ নম্বর কপি হয়েছে');
    } catch {
      onToast('বিকাশ নম্বর: ' + tb(config.bkashNumber));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const cleanPhone = bn(senderBkash).replace(/\D/g, '');
    const cleanTrx = trxId.trim().toUpperCase();

    if (!/^\d{11}$/.test(cleanPhone)) {
      setErr('১১ ডিজিটের বিকাশ নম্বর দিন');
      return;
    }
    if (cleanTrx.length < 4) {
      setErr('সঠিক TrxID দিন');
      return;
    }

    setBusy(true);
    try {
      const paymentId = await submitPaymentRequest({
        uid: profile.uid,
        userEmail: profile.email,
        userName: profile.name,
        shopName: profile.biz,
        userPhone: profile.ph,
        senderBkash: cleanPhone,
        trxId: cleanTrx,
        amount: config.price,
        plan: 'মাসিক প্ল্যান (৩০ দিন)',
        currentExpiryMs: sub?.expiryMs || 0,
      });
      void notifyAdminNewPayment(paymentId);
      setTrxId('');
      onToast('✅ পেমেন্ট তথ্য জমা হয়েছে! যাচাই শেষে স্বয়ংক্রিয়ভাবে চালু হবে');
      if (!isLockScreen && onClose) onClose();
    } catch {
      setErr('জমা দেওয়া যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।');
    } finally {
      setBusy(false);
    }
  };

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveProfile) return;
    setPErr('');
    const cleanPhone = bn(pPh).replace(/\D/g, '');
    if (!pName.trim()) {
      setPErr('আপনার নাম দিন');
      return;
    }
    if (!pBiz.trim()) {
      setPErr('ব্যবসার নাম দিন');
      return;
    }
    if (cleanPhone && !/^\d{11}$/.test(cleanPhone)) {
      setPErr('১১ ডিজিটের মোবাইল নম্বর দিন');
      return;
    }
    setSavingProfile(true);
    try {
      await onSaveProfile(pName.trim(), pBiz.trim(), cleanPhone);
      setEditingProfile(false);
    } finally {
      setSavingProfile(false);
    }
  };

  const lockHeadline =
    sub?.status === 'cancelled'
      ? 'সাবস্ক্রিপশন বন্ধ আছে'
      : sub
        ? 'সাবস্ক্রিপশনের মেয়াদ শেষ'
        : 'মাসিক সাবস্ক্রিপশন চালু করুন';

  const lockDescription =
    sub?.status === 'cancelled'
      ? 'আপনার সাবস্ক্রিপশন বন্ধ করা হয়েছে। আপনার সব হিসাব সুরক্ষিত আছে।'
      : sub
        ? 'আপনার ৩০ দিনের সাবস্ক্রিপশনের মেয়াদ শেষ হয়েছে। আপনার সব হিসাব সুরক্ষিত আছে — নবায়ন করলেই আবার দেখতে পাবেন।'
        : 'আমার হিসাব ব্যবহার শুরু করতে নিচের নির্দেশনা অনুযায়ী মাসিক সাবস্ক্রিপশন পেমেন্ট জমা দিন।';

  const content = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {isLockScreen && (
        <>
          <div className="lg" style={{ margin: '0 auto' }}>
            <AppLogo />
          </div>
          <h2 className="c">{lockHeadline}</h2>
          <p className="c mu">{lockDescription}</p>
        </>
      )}

      <div className="hero" style={{ padding: '18px', borderRadius: '22px' }}>
        <small>মাসিক প্ল্যান (৩০ দিন)</small>
        <h1 style={{ fontSize: '32px' }}>{money(config.price)} / মাস</h1>
        <div
          style={{
            background: '#ffffff24',
            borderRadius: '14px',
            padding: '10px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <div>
            <small style={{ display: 'block' }}>বিকাশ নম্বর (Send Money)</small>
            <b style={{ fontSize: '18px' }}>{tb(config.bkashNumber)}</b>
          </div>
          <button
            type="button"
            className="chip"
            style={{ background: '#fff', color: 'var(--d)', border: 0, fontWeight: 600 }}
            onClick={copyBkash}
          >
            নম্বর কপি করুন
          </button>
        </div>
      </div>

      {paymentView.state === 'pending' ? (
        <div className="card" style={{ borderColor: 'var(--g)' }} data-testid="payment-pending-card">
          <div className="rw">
            <b>⏳ পেমেন্ট যাচাই চলছে</b>
            <span className="bg">অনুমোদনের অপেক্ষায়</span>
          </div>
          <p className="mu" style={{ margin: '6px 0' }}>
            আপনার পেমেন্ট অনুরোধ জমা হয়েছে এবং অনুমোদনের অপেক্ষায় আছে। অ্যাডমিন অনুমোদন করলেই পেজ রিফ্রেশ ছাড়াই স্বয়ংক্রিয়ভাবে অ্যাপ খুলে যাবে।
          </p>
          <small className="mu">
            বিকাশ নম্বর: <b>{tb(paymentView.payment.senderBkash)}</b>
            <br />
            TrxID: <b>{paymentView.payment.trxId}</b>
            <br />
            পরিমাণ: {money(paymentView.payment.amount)} · {formatBnDate(paymentView.payment.createdAtMs)}
          </small>
        </div>
      ) : (
        <>
          {paymentView.state === 'rejected' && (
            <div
              className="card"
              style={{ borderColor: 'var(--o)', background: '#fff0ea' }}
              data-testid="payment-rejected-card"
            >
              <div className="rw">
                <b className="ro">❌ পেমেন্ট বাতিল হয়েছে</b>
                <span className="bg lw">বাতিল</span>
              </div>
              <small style={{ color: 'var(--t)', display: 'block', marginTop: '4px' }}>
                <b>কারণ:</b> {paymentView.reason}
              </small>
              <small className="mu">
                পূর্ববর্তী TrxID: {paymentView.payment.trxId} · নিচ থেকে সঠিক তথ্য দিয়ে আবার জমা দিন।
              </small>
            </div>
          )}

          <div className="info">
            বিকাশ Send Money করুন এই নম্বরে, তারপর আপনার বিকাশ নম্বর ও TrxID লিখে জমা দিন।
          </div>

          <form onSubmit={handleSubmit} className="card">
            <label>
              প্রেরকের বিকাশ নম্বর (১১ ডিজিট)
              <VoiceInput
                voiceLabel="প্রেরকের বিকাশ নম্বর"
                voiceMode="phone"
                inputMode="numeric"
                placeholder="01XXXXXXXXX"
                value={senderBkash}
                onValueChange={setSenderBkash}
                disabled={busy}
              />
            </label>
            <label>
              বিকাশ TrxID
              <VoiceInput
                voiceLabel="বিকাশ TrxID"
                placeholder="যেমন: BGH7X2K9PQ"
                value={trxId}
                onValueChange={setTrxId}
                disabled={busy}
              />
            </label>
            {err && (
              <div className="er" role="alert">
                {err}
              </div>
            )}
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'জমা হচ্ছে…' : 'পেমেন্ট তথ্য জমা দিন'}
            </button>
          </form>
        </>
      )}

      {whatsappDigits && (
        <a
          href={`https://wa.me/${whatsappDigits}`}
          target="_blank"
          rel="noopener noreferrer"
          className="btn l c"
          style={{ textDecoration: 'none', display: 'block' }}
        >
          সাপোর্টে হোয়াটসঅ্যাপ করুন
        </a>
      )}

      {isLockScreen && onSaveProfile && (
        <div className="card">
          <div className="rw">
            <div>
              <b>{profile.name}</b>
              <small className="mu" style={{ display: 'block' }}>
                {profile.biz} · {tb(profile.ph || 'ফোন নেই')}
              </small>
            </div>
            <button
              type="button"
              className="chip"
              onClick={() => {
                setPName(profile.name);
                setPBiz(profile.biz);
                setPPh(profile.ph);
                setEditingProfile((v) => !v);
              }}
            >
              {editingProfile ? 'বন্ধ করুন' : 'প্রোফাইল এডিট'}
            </button>
          </div>
          {editingProfile && (
            <form
              onSubmit={handleProfileSave}
              style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '8px' }}
            >
              <label>
                মালিকের নাম
                <VoiceInput
                  voiceLabel="মালিকের নাম"
                  value={pName}
                  onValueChange={setPName}
                  disabled={savingProfile}
                />
              </label>
              <label>
                ব্যবসার নাম
                <VoiceInput
                  voiceLabel="ব্যবসার নাম"
                  value={pBiz}
                  onValueChange={setPBiz}
                  disabled={savingProfile}
                />
              </label>
              <label>
                মোবাইল নম্বর
                <VoiceInput
                  voiceLabel="মোবাইল নম্বর"
                  voiceMode="phone"
                  inputMode="numeric"
                  value={pPh}
                  onValueChange={setPPh}
                  disabled={savingProfile}
                />
              </label>
              <label>
                ইমেইল
                <input value={profile.email} disabled />
              </label>
              {pErr && (
                <div className="er" role="alert">
                  {pErr}
                </div>
              )}
              <button type="submit" className="btn" disabled={savingProfile}>
                {savingProfile ? 'সেভ হচ্ছে…' : 'প্রোফাইল সেভ করুন'}
              </button>
            </form>
          )}
        </div>
      )}

      {isLockScreen && onLogout && (
        <button type="button" className="btn r" onClick={onLogout}>
          লগআউট
        </button>
      )}
    </div>
  );

  if (isLockScreen) {
    return (
      <div style={{ padding: '24px 18px 40px', maxWidth: '520px', margin: 'auto' }}>
        {content}
      </div>
    );
  }

  return (
    <div className="ov open" role="dialog" aria-modal="true" aria-label="সাবস্ক্রিপশন নবায়ন">
      <div className="bk" onClick={onClose} />
      <div className="sh">
        <div className="sh-h">
          <b>সাবস্ক্রিপশন পেমেন্ট</b>
          <button type="button" aria-label="বন্ধ করুন" onClick={onClose}>
            ✕
          </button>
        </div>
        {content}
      </div>
    </div>
  );
};
