import type { NoteItem } from '../types';

export function sortNotes(notes: NoteItem[]): NoteItem[] {
  return notes
    .slice()
    .sort(
      (a, b) =>
        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        (b.updatedAtMs || 0) - (a.updatedAtMs || 0),
    );
}

export function filterAndSortNotes(notes: NoteItem[], searchQuery: string): NoteItem[] {
  const q = String(searchQuery || '').trim().toLowerCase();
  const sorted = sortNotes(notes);
  if (!q) return sorted;
  return sorted.filter(
    (n) =>
      n.title.toLowerCase().includes(q) ||
      n.text.toLowerCase().includes(q),
  );
}

export function sanitizeNoteDraft(draft: {
  title?: string;
  text?: string;
  pinned?: boolean;
}): { valid: boolean; title: string; text: string; pinned: boolean } {
  const title = String(draft.title || '').trim().slice(0, 150);
  const text = String(draft.text || '').trim().slice(0, 4000);
  return {
    valid: title.length > 0 || text.length > 0,
    title,
    text,
    pinned: Boolean(draft.pinned),
  };
}
