import { describe, expect, it } from 'vitest';
import {
  cutoffInstant,
  inferMorningForEvent,
  isInShift,
  isValidDateString,
  parseTimestamp,
  parseTimezoneOffset,
  shiftStartInstant,
} from '../src/time.js';
import { validateHandoverRequest } from '../src/validation.js';

const OFFSET = 8 * 60; // +08:00

describe('time boundaries', () => {
  it('parses offsets and rejects invalid ones', () => {
    expect(parseTimezoneOffset('+08:00')).toBe(480);
    expect(parseTimezoneOffset('-05:30')).toBe(-330);
    expect(parseTimezoneOffset('UTC+8')).toBeNull();
    expect(parseTimezoneOffset('+15:00')).toBeNull();
  });

  it('validates calendar dates including leap years', () => {
    expect(isValidDateString('2026-05-30')).toBe(true);
    expect(isValidDateString('2024-02-29')).toBe(true);
    expect(isValidDateString('2026-02-29')).toBe(false);
    expect(isValidDateString('2026-02-30')).toBe(false);
    expect(isValidDateString('2026-13-01')).toBe(false);
    expect(isValidDateString('30-05-2026')).toBe(false);
  });

  it('parses valid timestamps and rejects invalid ones', () => {
    expect(parseTimestamp('2026-05-29T23:59:00+08:00')?.toISOString()).toBe(
      '2026-05-29T15:59:00.000Z',
    );
    expect(parseTimestamp('2026-02-30T00:00:00+08:00')).toBeNull();
    expect(parseTimestamp('2026-05-29T24:00:00+08:00')).toBeNull();
    expect(parseTimestamp('2026-05-29T23:59:00')).toBeNull();
    expect(parseTimestamp('not-a-timestamp')).toBeNull();
  });

  it('computes shift cutoff as 07:00 hotel-local and handles 23:59/midnight/07:00', () => {
    const cutoff = cutoffInstant('2026-05-30', OFFSET);
    const start = shiftStartInstant('2026-05-30', OFFSET);
    expect(cutoff.toISOString()).toBe('2026-05-29T23:00:00.000Z');
    expect(start.toISOString()).toBe('2026-05-29T15:00:00.000Z'); // 23:00 +08 previous day

    expect(isInShift(new Date('2026-05-29T23:59:00+08:00'), '2026-05-30', OFFSET)).toBe(true);
    expect(isInShift(new Date('2026-05-30T00:00:00+08:00'), '2026-05-30', OFFSET)).toBe(true);
    expect(isInShift(new Date('2026-05-30T06:59:59+08:00'), '2026-05-30', OFFSET)).toBe(true);
    expect(isInShift(new Date('2026-05-30T07:00:00+08:00'), '2026-05-30', OFFSET)).toBe(true);
    expect(isInShift(new Date('2026-05-30T07:00:01+08:00'), '2026-05-30', OFFSET)).toBe(false);
    expect(isInShift(new Date('2026-05-29T22:59:59+08:00'), '2026-05-30', OFFSET)).toBe(false);
    expect(inferMorningForEvent(new Date('2026-05-29T23:59:00+08:00'), OFFSET)).toBe('2026-05-30');
    expect(inferMorningForEvent(new Date('2026-05-30T00:00:00+08:00'), OFFSET)).toBe('2026-05-30');
    expect(inferMorningForEvent(new Date('2026-05-30T06:59:00+08:00'), OFFSET)).toBe('2026-05-30');
  });
});

function validRequest() {
  return {
    hotel: { id: 'hotel-1', name: 'Test Hotel', timezone: '+08:00' },
    events: [
      {
        id: 'evt_1',
        timestamp: '2026-05-30T01:00:00+08:00',
        type: 'note',
        room: '101',
        guest: null,
        description: 'A note.',
        status: 'resolved',
      },
    ],
    proseText: '',
    morningDate: '2026-05-30',
  };
}

describe('request validation', () => {
  it('accepts a valid request and empty feed', () => {
    expect(validateHandoverRequest(validRequest()).ok).toBe(true);
    const empty = validateHandoverRequest({
      hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
      events: [],
      proseText: '',
      morningDate: '2026-05-30',
    });
    expect(empty.ok).toBe(true);
  });

  it('rejects invalid dates, timestamps, field types and malformed shapes', () => {
    expect(validateHandoverRequest(null).ok).toBe(false);
    expect(validateHandoverRequest({ ...validRequest(), morningDate: '2026-02-30' }).ok).toBe(false);
    expect(validateHandoverRequest({ ...validRequest(), morningDate: 'not-a-date' }).ok).toBe(false);
    expect(validateHandoverRequest({ ...validRequest(), events: 'nope' }).ok).toBe(false);
    expect(validateHandoverRequest({ ...validRequest(), proseText: 123 }).ok).toBe(false);
    expect(validateHandoverRequest({ ...validRequest(), hotel: { id: 'x', name: 'X', timezone: 'UTC+8' } }).ok).toBe(false);

    const badTimestamp = validRequest();
    badTimestamp.events[0].timestamp = '2026-02-30T01:00:00+08:00';
    expect(validateHandoverRequest(badTimestamp).ok).toBe(false);

    const badType = validRequest() as ReturnType<typeof validRequest> & { events: Array<Record<string, unknown>> };
    badType.events[0].room = 101 as unknown as string;
    expect(validateHandoverRequest(badType).ok).toBe(false);

    const duplicate = validRequest();
    duplicate.events.push({ ...duplicate.events[0] });
    expect(validateHandoverRequest(duplicate).ok).toBe(false);
  });
});
