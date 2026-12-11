import React, { useState } from 'react';
import { sendEmailVerification, signInWithRedirect, signOut, type User } from 'firebase/auth';
import { auth, googleProvider } from '../firebase/config';
import { AppLogo, GoogleGIcon } from './Icons';

interface Props {
  user: User;
  onVerifiedRefresh: () => void;
  onToast: (msg: string) => void;
}

export const AdminVerifyScreen: React.FC<Props> = ({
  user,
  onVerifiedRefresh,
  onToast,
}) => {
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const handleResend = async () => {
    setBusy(true);
    setStatusMsg('');
    try {
      await sendEmailVerification(user);
      setStatusMsg('✅ ভেরিফিকেশন ইমেইল পাঠানো হয়েছে। ইনবক্স বা স্প্যাম ফোল্ডার দেখুন।');
      onToast('✅ ভেরিফিকেশন ইমেইল পাঠানো হয়েছে');
    } catch {
      setStatusMsg('ইমেইল পাঠানো যায়নি। কিছুক্ষণ পর আবার চেষ্টা করুন অথবা Google দিয়ে লগইন করুন।');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckVerified = async () => {
    setBusy(true);
    setStatusMsg('');
    try {
      await user.reload();
      const refreshedUser = auth.currentUser || user;
      if (refreshedUser.emailVerified) {
        await refreshedUser.getIdToken(true);
        onToast('✅ ইমেইল ভেরিফাই হয়েছে! স্বাগতম');
        onVerifiedRefresh();
      } else {
        setStatusMsg('ইমেইল এখনো ভেরিফাই হয়নি। ইমেইলের লিংকে ক্লিক করে আবার চেক করুন।');
      }
    } catch {
      setStatusMsg('যাচাই করা যায়নি। ইন্টারনেট পরীক্ষা করে আবার চেষ্টা করুন।');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleLoginInstead = async () => {
    setBusy(true);
    setStatusMsg('');
    try {
      await signOut(auth);
      await signInWithRedirect(auth, googleProvider);
    } catch {
      setBusy(false);
      setStatusMsg('Google লগইন শুরু করা যায়নি।');
    }
  };

  return (
    <div className="auth">
      <div className="lg">
        <AppLogo />
      </div>
      <h2 className="c">অ্যাডমিন ইমেইল ভেরিফাই করুন</h2>
      <p className="c mu">
        <b>{user.email}</b> অ্যাডমিন একাউন্ট হিসেবে ব্যবহার করতে ইমেইল ভেরিফাইড হতে হবে।
      </p>

      <div className="info">
        ১. নিচের বাটনে চাপ দিয়ে ভেরিফিকেশন ইমেইল পাঠান এবং ইনবক্সের লিংকে ক্লিক করুন।
        <br />
        ২. অথবা দ্রুত সরাসরি প্রবেশ করতে নিচ থেকে <b>Google দিয়ে লগইন</b> করুন।
      </div>

      {statusMsg && (
        <div className="card" style={{ borderColor: 'var(--g)' }}>
          <small>{statusMsg}</small>
        </div>
      )}

      <button type="button" className="btn" disabled={busy} onClick={() => void handleResend()}>
        {busy ? 'অপেক্ষা করুন…' : 'ভেরিফিকেশন ইমেইল আবার পাঠান'}
      </button>

      <button
        type="button"
        className="btn l"
        disabled={busy}
        onClick={() => void handleCheckVerified()}
      >
        আমি ইমেইল ভেরিফাই করেছি — চেক করুন
      </button>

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
        disabled={busy}
        onClick={() => void handleGoogleLoginInstead()}
      >
        <GoogleGIcon />
        Google দিয়ে লগইন করুন
      </button>

      <button type="button" className="btn r" disabled={busy} onClick={() => void signOut(auth)}>
        লগআউট
      </button>
    </div>
  );
};
