import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSpokenFieldValue } from './fieldVoice';

test('number mode extracts numeric values from Bengali and English speech', () => {
  assert.equal(parseSpokenFieldValue('পাঁচশো টাকা', 'number'), '500');
  assert.equal(parseSpokenFieldValue('আড়াই হাজার', 'number'), '2500');
  assert.equal(parseSpokenFieldValue('৫ পিস', 'number'), '5');
  assert.equal(parseSpokenFieldValue('১২৫০.৫০ টাকা', 'number'), '1250.5');
  assert.equal(parseSpokenFieldValue('শূন্য', 'number'), '0');
  assert.equal(parseSpokenFieldValue('কেবল কথা', 'number'), null);
});

test('phone mode extracts digits from spoken Bengali/English digit words', () => {
  assert.equal(parseSpokenFieldValue('০১৭১২ ৩৪৫৬৭৮', 'phone'), '01712345678');
  assert.equal(
    parseSpokenFieldValue('জিরো ওয়ান সেভেন ওয়ান টু থ্রি ফোর ফাইভ সিক্স সেভেন এইট', 'phone'),
    '01712345678',
  );
  assert.equal(parseSpokenFieldValue('হ্যালো', 'phone'), null);
});

test('date mode resolves relative and explicit Bengali dates', () => {
  const now = new Date(2026, 11, 11); // 2026-12-11
  assert.equal(parseSpokenFieldValue('আজ', 'date', now), '2026-12-11');
  assert.equal(parseSpokenFieldValue('গতকাল', 'date', now), '2026-12-10');
  assert.equal(parseSpokenFieldValue('আগামীকাল', 'date', now), '2026-12-12');
  assert.equal(parseSpokenFieldValue('১৫ ডিসেম্বর', 'date', now), '2026-12-15');
  assert.equal(parseSpokenFieldValue('১০/১২/২০২৬', 'date', now), '2026-12-10');
  assert.equal(parseSpokenFieldValue('অর্থহীন', 'date', now), null);
});

test('email and text modes normalize spoken input cleanly', () => {
  assert.equal(
    parseSpokenFieldValue('rahim at gmail dot com', 'email'),
    'rahim@gmail.com',
  );
  assert.equal(
    parseSpokenFieldValue('রহিম অ্যাট জিমেইল ডট কম', 'email'),
    'রহিম@জিমেইল.কম',
  );
  assert.equal(
    parseSpokenFieldValue('  বিদ্যুৎ   বিল দিয়েছি। ', 'text'),
    'বিদ্যুৎ বিল দিয়েছি',
  );
});
