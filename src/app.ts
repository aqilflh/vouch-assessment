import fs from 'node:fs/promises';
import path from 'node:path';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import fastifyStatic from '@fastify/static';
import { generateHandover, type GenerateOptions } from './generate.js';
import { validateHandoverRequest } from './validation.js';
import { inferMorningForEvent, parseTimezoneOffset } from './time.js';
import { parseProseSections } from './prose.js';
import type { FrontDeskEvent, Hotel, HandoverRequest, HandoverResponse } from './types.js';

export interface BuildAppOptions {
  logger?: FastifyServerOptions['logger'];
  serveStatic?: boolean;
  dataDir?: string;
  generateOptions?: GenerateOptions;
  generate?: (request: HandoverRequest) => Promise<HandoverResponse>;
}

interface SampleData {
  hotel: Hotel;
  events: FrontDeskEvent[];
  proseText: string;
  mornings: string[];
}

async function loadSampleData(dataDir: string): Promise<SampleData> {
  const [eventsRaw, proseText] = await Promise.all([
    fs.readFile(path.join(dataDir, 'events.json'), 'utf8'),
    fs.readFile(path.join(dataDir, 'night-logs.md'), 'utf8'),
  ]);
  const parsed = JSON.parse(eventsRaw) as {
    hotel: Hotel;
    events: FrontDeskEvent[];
  };
  const offset = parseTimezoneOffset(parsed.hotel.timezone) ?? 0;
  const morningSet = new Set<string>();
  for (const event of parsed.events) {
    const instant = new Date(event.timestamp);
    if (Number.isFinite(instant.getTime())) {
      morningSet.add(inferMorningForEvent(instant, offset));
    }
  }
  const morningsFromEvents = [...morningSet].sort();
  const referenceMorning =
    morningsFromEvents[morningsFromEvents.length - 1] ?? '2026-05-30';
  const proseSections = parseProseSections(proseText, referenceMorning);
  for (const section of proseSections.sections) {
    if (!section.undated) morningSet.add(section.morningDate);
  }
  return {
    hotel: parsed.hotel,
    events: parsed.events,
    proseText,
    mornings: [...morningSet].sort(),
  };
}

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 1_000_000,
  });

  const dataDir =
    options.dataDir ?? process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data');
  const generate = options.generate ?? ((req: HandoverRequest) => generateHandover(req, options.generateOptions));

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    return payload;
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/api/sample', async (request, reply) => {
    try {
      const sample = await loadSampleData(dataDir);
      return reply.send(sample);
    } catch (err) {
      request.log.error(
        {
          event: 'sample.load_failed',
          requestId: request.id,
          reason: err instanceof Error ? err.message : String(err),
        },
        'sample data could not be loaded',
      );
      return reply.code(503).send({
        error: 'sample_unavailable',
        message: 'Sample data is not available on this server.',
      });
    }
  });

  app.post('/handover', async (request, reply) => {
    const startedAt = Date.now();
    const validation = validateHandoverRequest(request.body);
    if (!validation.ok) {
      request.log.warn(
        {
          event: 'handover.rejected',
          requestId: request.id,
          stage: 'validation',
          issueCount: validation.issues.length,
          issues: validation.issues.slice(0, 10),
        },
        'invalid handover request',
      );
      return reply.code(400).send({
        error: 'invalid_request',
        issues: validation.issues,
      });
    }

    const body = validation.data;
    request.log.info(
      {
        event: 'handover.received',
        requestId: request.id,
        hotelId: body.hotel.id,
        morningDate: body.morningDate,
        eventCount: body.events.length,
        proseLength: body.proseText.length,
      },
      'generating handover',
    );

    try {
      const result = await generate(body);
      request.log.info(
        {
          event: 'handover.generated',
          requestId: request.id,
          hotelId: body.hotel.id,
          hotelName: body.hotel.name,
          morningDate: body.morningDate,
          cutoff: result.meta.cutoff,
          excludedLaterEvents: result.meta.excludedLaterEvents,
          proseMode: result.meta.proseMode,
          counts: result.meta.counts,
          itemCount: result.items.length,
          warnings: result.warnings,
          durationMs: Date.now() - startedAt,
        },
        'handover generated',
      );
      return reply.send(result);
    } catch (err) {
      request.log.error(
        {
          event: 'handover.failed',
          requestId: request.id,
          hotelId: body.hotel.id,
          morningDate: body.morningDate,
          stage: 'generate',
          reason: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        },
        'handover generation failed',
      );
      return reply.code(500).send({
        error: 'generation_failed',
        message: 'Failed to generate a handover; no handover was produced.',
      });
    }
  });

  app.setErrorHandler((err: FastifyError, request, reply) => {
    const statusCode =
      typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    request.log.error(
      {
        event: 'request.error',
        requestId: request.id,
        method: request.method,
        url: request.url,
        statusCode,
        code: err.code,
        reason: err.message,
      },
      'request failed',
    );
    if (statusCode >= 500) {
      return reply.code(500).send({
        error: 'generation_failed',
        message: 'Failed to process the request; no handover was produced.',
      });
    }
    const errorCode =
      err.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ? 'invalid_json' : 'invalid_request';
    return reply.code(statusCode).send({
      error: errorCode,
      message: err.message,
    });
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({
      error: 'not_found',
      message: `Route ${request.method} ${request.url} not found`,
    });
  });

  if (options.serveStatic !== false) {
    const publicDir = path.resolve(process.cwd(), 'public');
    try {
      await fs.access(path.join(publicDir, 'index.html'));
      await app.register(fastifyStatic, { root: publicDir, prefix: '/' });
    } catch {
      // No built browser view yet; API still works.
    }
  }

  return app;
}
