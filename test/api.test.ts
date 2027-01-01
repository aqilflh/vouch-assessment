import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { FrontDeskEvent, Hotel } from '../src/types.js';

const dataDir = path.join(process.cwd(), 'data');
const eventsData = JSON.parse(
  readFileSync(path.join(dataDir, 'events.json'), 'utf8'),
) as { hotel: Hotel; events: FrontDeskEvent[] };
const proseText = readFileSync(path.join(dataDir, 'night-logs.md'), 'utf8');
const hotel = eventsData.hotel;
const sampleEvents = eventsData.events;

let app: FastifyInstance | null = null;
afterEach(async () => {
  if (app) {
    await app.close();
    app = null;
  }
});

function validBody(morningDate = '2026-05-30') {
  return {
    hotel,
    events: sampleEvents,
    proseText: '',
    morningDate,
  };
}

describe('API — positive cases', () => {
  it('GET /healthz responds ok', async () => {
    app = await buildApp({ serveStatic: false, dataDir });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /api/sample serves the hotel, events, prose and available mornings', async () => {
    app = await buildApp({ serveStatic: false, dataDir });
    const res = await app.inject({ method: 'GET', url: '/api/sample' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.hotel.id).toBe('lumen-sg');
    expect(body.events).toHaveLength(sampleEvents.length);
    expect(body.proseText).toContain('Room 112 aircon');
    expect(body.mornings).toEqual(
      expect.arrayContaining(['2026-05-28', '2026-05-29', '2026-05-30']),
    );
  });

  it('POST /handover generates grounded items for a valid request (events + prose fallback)', async () => {
    app = await buildApp({
      serveStatic: false,
      dataDir,
      generateOptions: { llmConfig: null },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: {
        hotel,
        events: sampleEvents,
        proseText,
        morningDate: '2026-05-30',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.morningDate).toBe('2026-05-30');
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.warnings.length).toBeGreaterThan(0);
    expect(body.warnings.join(' ')).toMatch(/conservative keyword fallback/i);
    expect(body.warnings.join(' ')).toMatch(/instruction-like text/i);
    expect(body.sources).toBeTypeOf('object');
    for (const item of body.items) {
      expect(['act', 'pending', 'fyi']).toContain(item.priority);
      expect(['still_open', 'newly_resolved', 'new_tonight', 'resolved_earlier']).toContain(item.state);
      expect(item.refs.length).toBeGreaterThan(0);
      for (const ref of item.refs) {
        expect(body.sources[ref], `missing source ${ref}`).toBeDefined();
      }
    }
    const compliance = body.items.find((i: { threadKey: string }) => i.threadKey === 'compliance:immigration');
    expect(compliance.priority).toBe('act');
    expect(compliance.state).toBe('still_open');
  });

  it('valid empty feed returns 200 with the required warning, not an all-clear claim', async () => {
    app = await buildApp({ serveStatic: false, dataDir });
    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: { hotel, events: [], proseText: '', morningDate: '2026-05-30' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items).toEqual([]);
    expect(body.sources).toEqual({});
    expect(body.warnings).toEqual(['No input received; verify the feed.']);
  });

  it('writes structured logs with hotel, night, cutoff and why (counts/warnings)', async () => {
    const records: Array<Record<string, unknown>> = [];
    app = await buildApp({
      serveStatic: false,
      dataDir,
      logger: {
        level: 'info',
        stream: {
          write(msg: string) {
            try {
              records.push(JSON.parse(msg));
            } catch {
              // ignore non-JSON lines
            }
          },
        },
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: validBody('2026-05-30'),
    });
    expect(res.statusCode).toBe(200);
    const generated = records.find((r) => r.event === 'handover.generated');
    expect(generated).toBeDefined();
    expect(generated?.hotelId).toBe('lumen-sg');
    expect(generated?.hotelName).toBe('Lumen Boutique Hotel');
    expect(generated?.morningDate).toBe('2026-05-30');
    expect(generated?.cutoff).toBe('2026-05-29T23:00:00.000Z');
    expect(generated?.counts).toEqual({ act: 2, pending: 7, fyi: 5 });
    expect(generated?.proseMode).toBe('none');
    expect(Array.isArray(generated?.warnings)).toBe(true);
    expect(typeof generated?.durationMs).toBe('number');
    // Secrets must never be logged.
    const text = JSON.stringify(records);
    expect(text).not.toMatch(/api[_-]?key|authorization|bearer/i);
  });
});

describe('API — negative cases', () => {
  it('rejects malformed JSON with a 4xx and no handover payload', async () => {
    app = await buildApp({ serveStatic: false, dataDir });
    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      headers: { 'content-type': 'application/json' },
      payload: '{"hotel":',
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    const body = res.json();
    expect(body.error).toBe('invalid_json');
    expect(body.items).toBeUndefined();
  });

  it('rejects invalid morningDate, timestamp, timezone and field types with 400', async () => {
    app = await buildApp({ serveStatic: false, dataDir });
    const cases = [
      { ...validBody(), morningDate: '2026-02-30' },
      { ...validBody(), morningDate: '30-05-2026' },
      { ...validBody(), events: 'nope' },
      { ...validBody(), proseText: 123 },
      { ...validBody(), proseText: 'x'.repeat(50001) },
      { ...validBody(), hotel: { id: 'x', name: 'X', timezone: 'UTC+8' } },
      {
        ...validBody(),
        events: [
          {
            id: 'evt_bad',
            timestamp: '2026-02-30T01:00:00+08:00',
            type: 'note',
            room: '101',
            guest: null,
            description: 'bad timestamp',
            status: 'resolved',
          },
        ],
      },
      {
        ...validBody(),
        events: [
          {
            id: 'evt_bad_type',
            timestamp: '2026-05-30T01:00:00+08:00',
            type: 'note',
            room: 101,
            guest: null,
            description: 'bad room type',
            status: 'resolved',
          },
        ],
      },
    ];
    for (const payload of cases) {
      const res = await app.inject({ method: 'POST', url: '/handover', payload });
      expect(res.statusCode, JSON.stringify(payload).slice(0, 120)).toBe(400);
      const body = res.json();
      expect(body.error).toBe('invalid_request');
      expect(Array.isArray(body.issues)).toBe(true);
      expect(body.items).toBeUndefined();
    }
  });

  it('rejects a missing body/content type with 4xx', async () => {
    app = await buildApp({ serveStatic: false, dataDir });
    const res = await app.inject({ method: 'POST', url: '/handover' });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(res.json().items).toBeUndefined();
  });

  it('reports generation failures as 500, never as a valid empty handover', async () => {
    const records: Array<Record<string, unknown>> = [];
    app = await buildApp({
      serveStatic: false,
      dataDir,
      generate: async () => {
        throw new Error('simulated generator explosion');
      },
      logger: {
        level: 'info',
        stream: {
          write(msg: string) {
            try {
              records.push(JSON.parse(msg));
            } catch {
              // ignore
            }
          },
        },
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/handover',
      payload: validBody('2026-05-29'),
    });
    expect(res.statusCode).toBe(500);
    const body = res.json();
    expect(body.error).toBe('generation_failed');
    expect(body.items).toBeUndefined();
    const failed = records.find((r) => r.event === 'handover.failed');
    expect(failed).toBeDefined();
    expect(failed?.hotelId).toBe('lumen-sg');
    expect(failed?.morningDate).toBe('2026-05-29');
    expect(failed?.reason).toContain('simulated generator explosion');
  });

  it('returns 503 when sample data is unavailable and 404 JSON for unknown routes', async () => {
    app = await buildApp({
      serveStatic: false,
      dataDir: path.join(process.cwd(), 'does-not-exist'),
    });
    const sample = await app.inject({ method: 'GET', url: '/api/sample' });
    expect(sample.statusCode).toBe(503);
    expect(sample.json().error).toBe('sample_unavailable');

    const missing = await app.inject({ method: 'GET', url: '/nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toBe('not_found');
  });
});
