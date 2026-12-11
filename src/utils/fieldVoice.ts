import { normalizeBengaliStt } from './aiTools';
import { bn } from './bengali';
import { addDaysIso, daysInMonth, parseBengaliDateQuery, toIsoDate } from './dates';

export type VoiceFieldMode = 'text' | 'number' | 'phone' | 'date' | 'email';

const SPOKEN_DIGITS: Array<[RegExp, string]> = [
  [/জিরো|শূন্য|zero/gi, '0'],
  [/ওয়ান|ওয়ান|এক|one/gi, '1'],
  [/টু|দুই|two/gi, '2'],
  [/থ্রি|তিন|three/gi, '3'],
  [/ফোর|চার|four/gi, '4'],
  [/ফাইভ|পাঁচ|পাচ|five/gi, '5'],
  [/সিক্স|ছয়|ছয়|six/gi, '6'],
  [/সেভেন|সাত|seven/gi, '7'],
  [/এইট|আট|eight/gi, '8'],
  [/নাইন|নয়|নয়|nine/gi, '9'],
];

/**
 * Parses spoken voice-to-text transcripts specifically according to the target form field type.
 * Returns null only when a structured field (number, phone, date, email) has no valid value.
 */
export function parseSpokenFieldValue(
  rawTranscript: string,
  mode: VoiceFieldMode,
  now: Date = new Date(),
): string | null {
  const raw = String(rawTranscript || '').trim();
  if (!raw) return null;

  if (mode === 'number') {
    const normalized = bn(normalizeBengaliStt(raw))
      .replace(/,/g, '')
      .replace(/৳/g, ' ')
      .trim();

    if (/^(?:শূন্য|জিরো|zero)$/i.test(normalized)) {
      return '0';
    }

    const match = normalized.match(/(\d+(?:\.\d+)?)/);
    if (!match) return null;
    const num = Number(match[1]);
    if (!Number.isFinite(num) || num < 0) return null;
    return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
  }

  if (mode === 'phone') {
    let t = bn(raw);
    for (const [re, digit] of SPOKEN_DIGITS) {
      t = t.replace(re, digit);
    }
    const digits = t.replace(/\D/g, '');
    return digits.length > 0 ? digits : null;
  }

  if (mode === 'date') {
    const t = bn(raw)
      .normalize('NFC')
      .replace(/[,।!?]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const todayIso = toIsoDate(now);
    if (/আগামী\s*কাল|আগামীকাল|tomorrow/i.test(t)) {
      return addDaysIso(todayIso, 1);
    }
    if (/today/i.test(t)) {
      return todayIso;
    }
    if (/yesterday/i.test(t)) {
      return addDaysIso(todayIso, -1);
    }

    // Check dd/mm/yyyy or dd-mm-yyyy
    const slashMatch = t.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
    if (slashMatch) {
      const dNum = Number(slashMatch[1]);
      const mNum = Number(slashMatch[2]);
      const yNum = Number(slashMatch[3]);
      if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= daysInMonth(yNum, mNum - 1)) {
        return `${yNum}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
      }
    }

    const parsed = parseBengaliDateQuery(t, now);
    if (parsed?.kind === 'single_day' && parsed.isoDate) {
      return parsed.isoDate;
    }
    return null;
  }

  if (mode === 'email') {
    const cleaned = bn(raw)
      .replace(/\s+(?:অ্যাট|এট|at\s+the\s+rate|at)\s+/gi, '@')
      .replace(/\s+(?:ডট|dot)\s+/gi, '.')
      .replace(/অ্যাট|এট/g, '@')
      .replace(/ডট/g, '.')
      .replace(/[\s।,]+/g, '')
      .toLowerCase();
    return cleaned || null;
  }

  // 'text': clean extra whitespace and trailing Bengali/period punctuation added by STT
  const cleanText = raw
    .replace(/\s+/g, ' ')
    .replace(/[।]+$/g, '')
    .trim();
  return cleanText || null;
}
