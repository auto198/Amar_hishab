import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { parseSpokenFieldValue, type VoiceFieldMode } from '../utils/fieldVoice';
import { Ico } from './Icons';

interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

// Ensures only one field microphone listens at a time across the entire app
let activeFieldStop: (() => void) | null = null;

function useFieldSpeech(
  mode: VoiceFieldMode,
  onValueRef: React.MutableRefObject<(val: string) => void>,
) {
  const [listening, setListening] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const recRef = useRef<SpeechRecInstance | null>(null);
  const latestTranscriptRef = useRef('');
  const committedRef = useRef(false);
  const msgTimerRef = useRef<number | null>(null);

  const showTempMsg = useCallback((msg: string) => {
    setStatusMsg(msg);
    if (msgTimerRef.current) window.clearTimeout(msgTimerRef.current);
    msgTimerRef.current = window.setTimeout(() => {
      setStatusMsg('');
      msgTimerRef.current = null;
    }, 2800);
  }, []);

  const commitTranscript = useCallback(
    (transcript: string): boolean => {
      const clean = transcript.trim();
      if (!clean || committedRef.current) return false;
      const parsed = parseSpokenFieldValue(clean, mode);
      if (parsed !== null) {
        committedRef.current = true;
        onValueRef.current(parsed);
        setStatusMsg('');
        return true;
      }
      return false;
    },
    [mode, onValueRef],
  );

  const stop = useCallback(() => {
    try {
      recRef.current?.stop();
    } catch {
      // ignore
    }
    recRef.current = null;
    setListening(false);
    if (activeFieldStop === stop) {
      activeFieldStop = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (msgTimerRef.current) window.clearTimeout(msgTimerRef.current);
      if (activeFieldStop === stop) activeFieldStop = null;
      try {
        recRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, [stop]);

  const toggle = useCallback(() => {
    if (listening) {
      if (latestTranscriptRef.current) {
        commitTranscript(latestTranscriptRef.current);
      }
      stop();
      return;
    }

    if (activeFieldStop && activeFieldStop !== stop) {
      activeFieldStop();
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      showTempMsg('এই ব্রাউজারে ভয়েস টাইপিং সাপোর্ট নেই — কিবোর্ড ব্যবহার করুন');
      return;
    }

    latestTranscriptRef.current = '';
    committedRef.current = false;
    if (msgTimerRef.current) {
      window.clearTimeout(msgTimerRef.current);
      msgTimerRef.current = null;
    }

    try {
      const rec = new SR();
      recRef.current = rec;
      activeFieldStop = stop;
      rec.lang = 'bn-BD';
      rec.interimResults = true;

      rec.onstart = () => {
        setListening(true);
        setStatusMsg('শুনছি… এখন বলুন');
      };

      rec.onresult = (e) => {
        const list = Array.from(e.results);
        const transcript = list.map((r) => r[0].transcript).join(' ').trim();
        latestTranscriptRef.current = transcript;
        if (transcript) {
          setStatusMsg(`“${transcript}”`);
        }
        if (list[list.length - 1]?.isFinal && transcript) {
          const ok = commitTranscript(transcript);
          stop();
          if (!ok) {
            showTempMsg('মান বুঝতে পারিনি — আবার বলুন');
          }
        }
      };

      rec.onerror = (e) => {
        stop();
        if (e.error === 'not-allowed') {
          showTempMsg('মাইক্রোফোনের অনুমতি দিন');
        } else if (e.error === 'network') {
          showTempMsg('ভয়েসের জন্য ইন্টারনেট সংযোগ দরকার');
        } else if (e.error !== 'aborted') {
          showTempMsg('শুনতে পারিনি — আবার ট্যাপ করুন');
        } else {
          setStatusMsg('');
        }
      };

      rec.onend = () => {
        if (!committedRef.current && latestTranscriptRef.current) {
          const ok = commitTranscript(latestTranscriptRef.current);
          if (!ok) {
            showTempMsg('মান বুঝতে পারিনি — আবার বলুন');
          }
        } else if (!msgTimerRef.current) {
          setStatusMsg('');
        }
        recRef.current = null;
        setListening(false);
        if (activeFieldStop === stop) {
          activeFieldStop = null;
        }
      };

      rec.start();
    } catch {
      stop();
      showTempMsg('মাইক চালু করা যায়নি');
    }
  }, [commitTranscript, listening, showTempMsg, stop]);

  return { listening, statusMsg, toggle };
}

export interface VoiceInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  value: string | number;
  onValueChange: (nextVal: string) => void;
  voiceMode?: VoiceFieldMode;
  voiceLabel?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}

export const VoiceInput: React.FC<VoiceInputProps> = ({
  value,
  onValueChange,
  voiceMode,
  voiceLabel,
  inputRef,
  disabled,
  readOnly,
  type,
  inputMode,
  placeholder,
  style,
  className,
  ...rest
}) => {
  const autoId = useId();
  const resolvedMode: VoiceFieldMode =
    voiceMode ||
    (type === 'date'
      ? 'date'
      : type === 'email'
        ? 'email'
        : type === 'number' || inputMode === 'numeric' || inputMode === 'decimal'
          ? 'number'
          : 'text');

  const onValueRef = useRef(onValueChange);
  onValueRef.current = onValueChange;

  const { listening, statusMsg, toggle } = useFieldSpeech(resolvedMode, onValueRef);
  const labelText = voiceLabel || rest['aria-label'] || placeholder || 'এই ঘর';
  const showMic = !disabled && !readOnly && type !== 'file' && type !== 'checkbox' && !rest.hidden;

  return (
    <div style={{ width: '100%', minWidth: 0 }}>
      <div className="vf-wrap">
        <input
          {...rest}
          ref={inputRef}
          type={type}
          inputMode={inputMode}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          readOnly={readOnly}
          className={className}
          style={style}
          onChange={(e) => onValueChange(e.target.value)}
        />
        {showMic && (
          <button
            type="button"
            className={`vf-mic ${listening ? 'on' : ''}`}
            aria-label={listening ? `মাইক বন্ধ করুন (${labelText})` : `ভয়েসে লিখুন (${labelText})`}
            aria-pressed={listening}
            aria-describedby={statusMsg ? autoId : undefined}
            onClick={toggle}
          >
            <Ico name="mic" size={18} />
          </button>
        )}
      </div>
      {statusMsg && (
        <div
          id={autoId}
          role="status"
          aria-live="polite"
          className={`vf-msg ${listening ? 'live-text' : ''}`}
        >
          {listening ? '🎙️ ' : ''}
          {statusMsg}
        </div>
      )}
    </div>
  );
};

export interface VoiceTextareaProps
  extends Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange'> {
  value: string;
  onValueChange: (nextVal: string) => void;
  voiceLabel?: string;
}

export const VoiceTextarea: React.FC<VoiceTextareaProps> = ({
  value,
  onValueChange,
  voiceLabel,
  disabled,
  readOnly,
  placeholder,
  style,
  className,
  ...rest
}) => {
  const autoId = useId();
  const onValueRef = useRef(onValueChange);
  onValueRef.current = onValueChange;

  const { listening, statusMsg, toggle } = useFieldSpeech('text', onValueRef);
  const labelText = voiceLabel || rest['aria-label'] || placeholder || 'এই ঘর';
  const showMic = !disabled && !readOnly;

  return (
    <div style={{ width: '100%', minWidth: 0 }}>
      <div className="vf-wrap" style={{ alignItems: 'flex-start' }}>
        <textarea
          {...rest}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          readOnly={readOnly}
          className={className}
          style={style}
          onChange={(e) => onValueChange(e.target.value)}
        />
        {showMic && (
          <button
            type="button"
            className={`vf-mic ${listening ? 'on' : ''}`}
            aria-label={listening ? `মাইক বন্ধ করুন (${labelText})` : `ভয়েসে লিখুন (${labelText})`}
            aria-pressed={listening}
            aria-describedby={statusMsg ? autoId : undefined}
            onClick={toggle}
          >
            <Ico name="mic" size={18} />
          </button>
        )}
      </div>
      {statusMsg && (
        <div
          id={autoId}
          role="status"
          aria-live="polite"
          className={`vf-msg ${listening ? 'live-text' : ''}`}
        >
          {listening ? '🎙️ ' : ''}
          {statusMsg}
        </div>
      )}
    </div>
  );
};
