import { test, expect } from 'bun:test';
import { formatTimeLeft, presignExpiry } from '../../src/presignExpiry';

const created = '2026-12-01T00:00:00.000Z';
const day = 86400;

test('a 7-day link made 6 days ago has about a day left', () => {
  const now = new Date('2026-12-07T00:00:00.000Z').getTime();
  const expiry = presignExpiry(created, 7 * day, now);
  expect(expiry.expired).toBe(false);
  expect(expiry.secondsLeft).toBe(day);
  expect(expiry.expiresAt.toISOString()).toBe('2026-12-08T00:00:00.000Z');
  expect(formatTimeLeft(expiry.secondsLeft)).toBe('1d');
});

test('a link past its lifetime is expired with nothing left', () => {
  const now = new Date('2026-12-09T00:00:00.000Z').getTime();
  const expiry = presignExpiry(created, 7 * day, now);
  expect(expiry.expired).toBe(true);
  expect(expiry.secondsLeft).toBe(0);
});

test('formatTimeLeft shows the two largest units', () => {
  expect(formatTimeLeft(2 * day + 4 * 3600 + 59)).toBe('2d 4h');
  expect(formatTimeLeft(3 * 3600 + 15 * 60)).toBe('3h 15m');
  expect(formatTimeLeft(3600)).toBe('1h');
  expect(formatTimeLeft(12 * 60 + 30)).toBe('12m');
  expect(formatTimeLeft(30)).toBe('under 1m');
});
