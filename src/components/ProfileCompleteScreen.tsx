import React, { useState } from 'react';
import type { UserProfile } from '../types';
import { updateUserProfile } from '../firebase/store';
import { bn } from '../utils/bengali';
import { AppLogo } from './Icons';
import { VoiceInput } from './VoiceField';

interface Props {
  profile: UserProfile;
  onCompleted: () => void;
  onLogout: () => void;
}

export const ProfileCompleteScreen: React.FC<Props> = ({ profile, onCompleted, onLogout }) => {
  const [name, setName] = useState(profile.name === 'ব্যবহারকারী' ? '' : profile.name);
  const [ph, setPh] = useState(profile.ph || '');
  const [biz, setBiz] = useState(profile.biz === 'আমার ব্যবসা' ? '' : profile.biz);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const cleanPhone = bn(ph).replace(/\D/g, '');
    if (!name.trim()) {
      setErr('আপনার নাম দিন');
      return;
    }
    if (!/^\d{11}$/.test(cleanPhone)) {
      setErr('১১ ডিজিটের মোবাইল নম্বর দিন');
      return;
    }
    if (!biz.trim()) {
      setErr('দোকান বা ব্যবসার নাম দিন');
      return;
    }

    setBusy(true);
    try {
      await updateUserProfile(profile.uid, {
        name: name.trim(),
        ph: cleanPhone,
        biz: biz.trim(),
        profileComplete: true,
      });
      onCompleted();
    } catch {
      setErr('তথ্য সেভ করা যায়নি। আবার চেষ্টা করুন।');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <div className="lg">
        <AppLogo />
      </div>
      <h2 className="c">আপনার ব্যবসার তথ্য দিন</h2>
      <p className="c mu">হিসাব শুরু করতে নিচের তথ্যগুলো পূরণ করুন</p>
      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <label>
          মালিকের নাম
          <VoiceInput
            voiceLabel="মালিকের নাম"
            placeholder="আপনার নাম"
            value={name}
            onValueChange={setName}
            disabled={busy}
          />
        </label>
        <label>
          মোবাইল নম্বর (১১ ডিজিট)
          <VoiceInput
            voiceLabel="মোবাইল নম্বর"
            voiceMode="phone"
            inputMode="numeric"
            placeholder="01XXXXXXXXX"
            value={ph}
            onValueChange={setPh}
            disabled={busy}
          />
        </label>
        <label>
          ব্যবসার নাম
          <VoiceInput
            voiceLabel="ব্যবসার নাম"
            placeholder="যেমন: রহিম গ্যারেজ"
            value={biz}
            onValueChange={setBiz}
            disabled={busy}
          />
        </label>
        <div className="er" role="alert">
          {err}
        </div>
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'সেভ হচ্ছে…' : 'শুরু করুন'}
        </button>
      </form>
      <button type="button" className="btn r" onClick={onLogout}>
        লগআউট
      </button>
    </div>
  );
};
