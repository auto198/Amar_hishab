import test from 'node:test';
import assert from 'node:assert/strict';
import type { NoteItem } from '../types';
import { filterAndSortNotes, sanitizeNoteDraft, sortNotes } from './notes';

const sampleNotes: NoteItem[] = [
  {
    id: 'n1',
    title: 'পুরনো নোট',
    text: 'মাল আনার তালিকা',
    pinned: false,
    createdAtMs: 1000,
    updatedAtMs: 2000,
  },
  {
    id: 'n2',
    title: 'নতুন সাধারণ নোট',
    text: 'রহিমের ফোন ০১৭১২৩৪৫৬৭৮',
    pinned: false,
    createdAtMs: 3000,
    updatedAtMs: 5000,
  },
  {
    id: 'n3',
    title: 'জরুরি পিন করা নোট',
    text: 'দোকান ভাড়া প্রতি মাসের ৫ তারিখ',
    pinned: true,
    createdAtMs: 1500,
    updatedAtMs: 1500,
  },
  {
    id: 'n4',
    title: 'নতুন পিন করা নোট',
    text: 'চার্জার সাপ্লায়ার',
    pinned: true,
    createdAtMs: 2500,
    updatedAtMs: 4000,
  },
];

test('sortNotes places pinned notes first sorted by updatedAtMs descending', () => {
  const sorted = sortNotes(sampleNotes);
  assert.deepEqual(
    sorted.map((n) => n.id),
    ['n4', 'n3', 'n2', 'n1'],
  );
  // Ensure input array is not mutated
  assert.equal(sampleNotes[0].id, 'n1');
});

test('filterAndSortNotes matches title or text case-insensitively and preserves pin order', () => {
  const filtered = filterAndSortNotes(sampleNotes, 'ভাড়া');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'n3');

  const phoneMatch = filterAndSortNotes(sampleNotes, '০১৭১২');
  assert.equal(phoneMatch.length, 1);
  assert.equal(phoneMatch[0].id, 'n2');

  const all = filterAndSortNotes(sampleNotes, '   ');
  assert.deepEqual(
    all.map((n) => n.id),
    ['n4', 'n3', 'n2', 'n1'],
  );
});

test('sanitizeNoteDraft enforces non-empty requirement and blueprint length bounds', () => {
  assert.equal(sanitizeNoteDraft({ title: '   ', text: '  ' }).valid, false);
  assert.equal(sanitizeNoteDraft({ title: 'কাজ', text: '' }).valid, true);
  assert.equal(sanitizeNoteDraft({ title: '', text: 'কিছু লেখা' }).valid, true);

  const longTitle = 'ক'.repeat(200);
  const longText = 'খ'.repeat(4500);
  const sanitized = sanitizeNoteDraft({ title: longTitle, text: longText, pinned: true });
  assert.equal(sanitized.valid, true);
  assert.equal(sanitized.title.length, 150);
  assert.equal(sanitized.text.length, 4000);
  assert.equal(sanitized.pinned, true);
});
