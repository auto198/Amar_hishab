import React, { useMemo, useState } from 'react';
import type { NoteItem } from '../types';
import { formatBnDate, tb } from '../utils/bengali';
import { filterAndSortNotes, sanitizeNoteDraft } from '../utils/notes';
import { Ico } from './Icons';
import { VoiceInput, VoiceTextarea } from './VoiceField';

export interface NoteSaveInput {
  id?: string;
  title: string;
  text: string;
  pinned: boolean;
}

export const NotesView: React.FC<{
  notes: NoteItem[];
  onBack: () => void;
  onSaveNote: (input: NoteSaveInput) => Promise<void>;
  onTogglePin: (note: NoteItem) => Promise<void>;
  onDeleteNote: (note: NoteItem) => void;
  onToast: (msg: string) => void;
}> = ({ notes, onBack, onSaveNote, onTogglePin, onDeleteNote, onToast }) => {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'pinned'>('all');
  const [editing, setEditing] = useState<{
    id?: string;
    title: string;
    text: string;
    pinned: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const visibleNotes = useMemo(() => {
    const base = filterMode === 'pinned' ? notes.filter((n) => n.pinned) : notes;
    return filterAndSortNotes(base, search);
  }, [notes, filterMode, search]);

  const pinnedCount = notes.filter((n) => n.pinned).length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || busy) return;
    const clean = sanitizeNoteDraft(editing);
    if (!clean.valid) {
      onToast('শিরোনাম বা বিস্তারিত নোট লিখুন');
      return;
    }
    setBusy(true);
    try {
      await onSaveNote({
        id: editing.id,
        title: clean.title,
        text: clean.text,
        pinned: clean.pinned,
      });
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="rw" style={{ gap: '10px' }}>
        <button
          type="button"
          className="chip"
          style={{ minHeight: '44px', padding: '0 14px', fontWeight: 600 }}
          onClick={onBack}
        >
          ← সেটিংস
        </button>
        <h2 style={{ flex: 1 }}>নোটপ্যাড</h2>
        <span className="bg">{tb(notes.length)}টি</span>
      </div>

      <button
        type="button"
        className="btn"
        style={{ minHeight: '48px' }}
        onClick={() => setEditing({ title: '', text: '', pinned: false })}
      >
        + নতুন নোট লিখুন
      </button>

      <VoiceInput
        aria-label="নোট খুঁজুন"
        voiceLabel="নোট খুঁজুন"
        placeholder="নোট খুঁজুন (শিরোনাম বা কথা)…"
        value={search}
        onValueChange={setSearch}
      />

      <div className="chips" role="group" aria-label="নোট ফিল্টার">
        <button
          type="button"
          className={`chip ${filterMode === 'all' ? 'on' : ''}`}
          style={{ minHeight: '44px' }}
          onClick={() => setFilterMode('all')}
        >
          সব নোট ({tb(notes.length)})
        </button>
        <button
          type="button"
          className={`chip ${filterMode === 'pinned' ? 'on' : ''}`}
          style={{ minHeight: '44px' }}
          onClick={() => setFilterMode('pinned')}
        >
          📌 পিন করা ({tb(pinnedCount)})
        </button>
      </div>

      {visibleNotes.length === 0 ? (
        <div className="card c" style={{ padding: '24px 16px' }}>
          <b style={{ fontSize: '16px' }}>
            {notes.length === 0 ? 'এখনো কোনো নোট নেই' : 'কোনো নোট মেলেনি'}
          </b>
          <small className="mu">
            দোকানের কাজের তালিকা, মহাজনের ফোন নম্বর, অর্ডার বা জরুরি তথ্য লিখে রাখুন — সব একাউন্টে সেভ থাকবে।
          </small>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {visibleNotes.map((n) => (
            <div
              key={n.id}
              className="card"
              style={{
                borderColor: n.pinned ? '#9fd3b4' : undefined,
                background: n.pinned ? '#f8fcf9' : '#fff',
              }}
            >
              <div className="rw" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    {n.pinned && <span className="bg">📌 পিন করা</span>}
                    <b style={{ fontSize: '17px', wordBreak: 'break-word' }}>
                      {n.title || 'শিরোনামহীন নোট'}
                    </b>
                  </div>
                  <small className="mu">আপডেট: {formatBnDate(n.updatedAtMs)}</small>
                </div>
              </div>

              {n.text && (
                <div
                  style={{
                    fontSize: '14.5px',
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    color: 'var(--t)',
                  }}
                >
                  {n.text}
                </div>
              )}

              <div className="rw" style={{ flexWrap: 'wrap', gap: '8px', marginTop: '2px' }}>
                <button
                  type="button"
                  className={`chip ${n.pinned ? 'on' : ''}`}
                  style={{ minHeight: '44px' }}
                  onClick={() => void onTogglePin(n)}
                >
                  {n.pinned ? '📌 পিন সরান' : '📌 পিন করুন'}
                </button>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="chip"
                    style={{ minHeight: '44px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    aria-label={`এডিট ${n.title || 'নোট'}`}
                    onClick={() =>
                      setEditing({
                        id: n.id,
                        title: n.title,
                        text: n.text,
                        pinned: Boolean(n.pinned),
                      })
                    }
                  >
                    <Ico name="edit" size={15} /> এডিট
                  </button>
                  <button
                    type="button"
                    className="chip"
                    style={{ minHeight: '44px', color: 'var(--o)' }}
                    aria-label={`মুছুন ${n.title || 'নোট'}`}
                    onClick={() => onDeleteNote(n)}
                  >
                    ✕ মুছুন
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div
          className="ov open"
          role="dialog"
          aria-modal="true"
          aria-label={editing.id ? 'নোট এডিট' : 'নতুন নোট'}
        >
          <div className="bk" onClick={() => !busy && setEditing(null)} />
          <form className="sh" onSubmit={handleSubmit}>
            <div className="sh-h">
              <b>{editing.id ? 'নোট এডিট করুন' : 'নতুন নোট'}</b>
              <button
                type="button"
                aria-label="বন্ধ করুন"
                disabled={busy}
                style={{ minWidth: '44px', minHeight: '44px' }}
                onClick={() => setEditing(null)}
              >
                ✕
              </button>
            </div>

            <label>
              শিরোনাম
              <VoiceInput
                voiceLabel="শিরোনাম"
                value={editing.title}
                maxLength={150}
                placeholder="যেমন: মালের তালিকা / মহাজন কন্টাক্ট"
                onValueChange={(val) => setEditing({ ...editing, title: val })}
              />
            </label>

            <label>
              বিস্তারিত নোট
              <VoiceTextarea
                voiceLabel="বিস্তারিত নোট"
                rows={5}
                maxLength={4000}
                placeholder="এখানে আপনার নোট লিখুন…"
                value={editing.text}
                onValueChange={(val) => setEditing({ ...editing, text: val })}
                style={{
                  width: '100%',
                  padding: '12px 14px',
                  border: '1.5px solid #dce5de',
                  borderRadius: '14px',
                  font: 'inherit',
                  fontSize: '15.5px',
                  resize: 'vertical',
                }}
              />
            </label>

            <label
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: '10px',
                cursor: 'pointer',
                color: 'var(--t)',
                fontSize: '15px',
                minHeight: '44px',
              }}
            >
              <input
                type="checkbox"
                checked={editing.pinned}
                onChange={(e) => setEditing({ ...editing, pinned: e.target.checked })}
                style={{ width: '20px', height: '20px' }}
              />
              📌 উপরে পিন করে রাখুন
            </label>

            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'সেভ হচ্ছে…' : editing.id ? 'আপডেট করুন' : 'সেভ করুন'}
            </button>
          </form>
        </div>
      )}
    </>
  );
};
