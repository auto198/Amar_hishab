import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithRedirect,
  updateProfile,
} from 'firebase/auth';
import { auth, googleProvider } from '../firebase/config';
import { setPendingSignupProfile } from '../firebase/store';
import { bn } from '../utils/bengali';
import { AppLogo, GoogleGIcon } from './Icons';
import { VoiceInput } from './VoiceField';

interface Props {
  onSuccessToast: (msg: string) => void;
  initialError?: string;
}

function mapAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'ইমেইল বা পাসওয়ার্ড সঠিক নয়';
  }
  if (code === 'auth/email-already-in-use') {
    return 'এই ইমেইলে আগেই একাউন্ট খোলা আছে, অনুগ্রহ করে লগইন করুন';
  }
  if (code === 'auth/invalid-email') {
    return 'সঠিক ইমেইল ঠিকানা দিন';
  }
  if (code === 'auth/weak-password') {
    return 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের দিন';
  }
  if (code === 'auth/too-many-requests') {
    return 'অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Firebase Console-এ Email/Password লগইন চালু করা নেই। Authentication → Sign-in method থেকে এটি চালু করুন অথবা Google দিয়ে লগইন করুন।';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'এই ডোমেইনটি Firebase Authorized Domains-এ যুক্ত করা নেই';
  }
  if (code === 'auth/network-request-failed') {
    return 'ইন্টারনেট সংযোগ পরীক্ষা করুন';
  }
  return 'লগইন করা যায়নি। আবার চেষ্টা করুন';
}

export const AuthScreen: React.FC<Props> = ({ onSuccessToast, initialError }) => {
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [name, setName] = useState('');
  const [ph, setPh] = useState('');
  const [email, setEmail] = useState('');
  const [biz, setBiz] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(initialError || '');
  const [busy, setBusy] = useState(false);

  const handleGoogleSignIn = async () => {
    setErr('');
    setBusy(true);
    try {
      if (typeof window !== 'undefined' && window.location.hash.startsWith('#/admin/payments/')) {
        sessionStorage.setItem('ah_pending_deep_link', window.location.hash);
      }
      await signInWithRedirect(auth, googleProvider);
    } catch (e) {
      setBusy(false);
      setErr(mapAuthError(e));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (mode === 'signup') {
      const cleanPhone = bn(ph).replace(/\D/g, '');
      if (!name.trim()) {
        setErr('মালিকের নাম দিন');
        return;
      }
      if (!/^01[3-9]\d{8}$/.test(cleanPhone) && !/^\d{11}$/.test(cleanPhone)) {
        setErr('১১ ডিজিটের মোবাইল নম্বর দিন');
        return;
      }
      if (!biz.trim()) {
        setErr('দোকান বা ব্যবসার নাম দিন');
        return;
      }
    }

    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErr('সঠিক ইমেইল ঠিকানা দিন');
      return;
    }

    if (mode === 'reset') {
      setBusy(true);
      try {
        await sendPasswordResetEmail(auth, cleanEmail);
        onSuccessToast('✅ পাসওয়ার্ড রিসেট লিংক ইমেইলে পাঠানো হয়েছে');
        setMode('login');
      } catch (e) {
        setErr(mapAuthError(e));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (pw.length < 6) {
      setErr('পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের দিন');
      return;
    }

    if (mode === 'signup') {
      const cleanPhone = bn(ph).replace(/\D/g, '');
      setBusy(true);
      setPendingSignupProfile({
        email: cleanEmail,
        name: name.trim(),
        biz: biz.trim(),
        ph: cleanPhone,
      });
      try {
        const cred = await createUserWithEmailAndPassword(auth, cleanEmail, pw);
        await updateProfile(cred.user, { displayName: name.trim() });
        onSuccessToast('✅ একাউন্ট তৈরি হয়েছে!');
      } catch (e) {
        setPendingSignupProfile(null);
        setErr(mapAuthError(e));
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    try {
      await signInWithEmailAndPassword(auth, cleanEmail, pw);
    } catch (e) {
      setErr(mapAuthError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="lg">
        <AppLogo />
      </div>
      <h2 className="c">আমার হিসাব</h2>
      <p className="c mu">মুখে বলুন, সহজে হিসাব রাখুন</p>

      {mode !== 'reset' && (
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={mode === 'login' ? 'on' : ''}
            onClick={() => {
              setMode('login');
              setErr('');
            }}
          >
            লগইন
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className={mode === 'signup' ? 'on' : ''}
            onClick={() => {
              setMode('signup');
              setErr('');
            }}
          >
            নতুন একাউন্ট
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {mode === 'signup' && (
          <>
            <VoiceInput
              aria-label="মালিকের নাম"
              voiceLabel="মালিকের নাম"
              placeholder="আপনার নাম"
              value={name}
              onValueChange={setName}
              disabled={busy}
            />
            <VoiceInput
              aria-label="মোবাইল নম্বর"
              voiceLabel="মোবাইল নম্বর"
              voiceMode="phone"
              inputMode="numeric"
              placeholder="মোবাইল নম্বর (১১ ডিজিট)"
              value={ph}
              onValueChange={setPh}
              disabled={busy}
            />
            <VoiceInput
              aria-label="ব্যবসার নাম"
              voiceLabel="ব্যবসার নাম"
              placeholder="ব্যবসার নাম (যেমন: রহিম গ্যারেজ)"
              value={biz}
              onValueChange={setBiz}
              disabled={busy}
            />
          </>
        )}

        <VoiceInput
          aria-label="ইমেইল"
          voiceLabel="ইমেইল"
          voiceMode="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="ইমেইল ঠিকানা"
          value={email}
          onValueChange={setEmail}
          disabled={busy}
        />

        {mode !== 'reset' && (
          <VoiceInput
            aria-label="পাসওয়ার্ড"
            voiceLabel="পাসওয়ার্ড"
            voiceMode="text"
            type="password"
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            placeholder="পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
            value={pw}
            onValueChange={setPw}
            disabled={busy}
          />
        )}

        <div className="er" role="alert">
          {err}
        </div>

        <button type="submit" className="btn" disabled={busy}>
          {busy
            ? 'অপেক্ষা করুন…'
            : mode === 'login'
              ? 'লগইন করুন'
              : mode === 'signup'
                ? 'একাউন্ট খুলুন'
                : 'পাসওয়ার্ড রিসেট লিংক পাঠান'}
        </button>
      </form>

      {mode === 'login' && (
        <button
          type="button"
          className="mu c"
          style={{ padding: '10px 14px', minHeight: '44px', textDecoration: 'underline' }}
          onClick={() => {
            setMode('reset');
            setErr('');
          }}
        >
          পাসওয়ার্ড ভুলে গেছেন?
        </button>
      )}

      {mode === 'reset' && (
        <button
          type="button"
          className="btn l"
          onClick={() => {
            setMode('login');
            setErr('');
          }}
        >
          লগইনে ফিরে যান
        </button>
      )}

      {mode !== 'reset' && (
        <>
          <div className="c mu" style={{ fontSize: '13px' }}>
            অথবা
          </div>
          <button
            type="button"
            className="btn l"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              background: '#fff',
              color: 'var(--t)',
              border: '1.5px solid #dce5de',
            }}
            onClick={handleGoogleSignIn}
            disabled={busy}
          >
            <GoogleGIcon />
            Google দিয়ে চালিয়ে যান
          </button>
        </>
      )}
    </div>
  );
};
