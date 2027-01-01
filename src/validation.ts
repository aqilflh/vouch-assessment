import { z } from 'zod';
import { isValidDateString, parseTimezoneOffset, parseTimestamp } from './time.js';
import type { FrontDeskEvent, HandoverRequest } from './types.js';

const eventSchema = z.object({
  id: z.string().min(1).max(200),
  timestamp: z
    .string()
    .min(1)
    .refine((value) => parseTimestamp(value) !== null, {
      message: 'timestamp must be a valid ISO-8601 timestamp with timezone',
    }),
  type: z.string().min(1).max(100),
  room: z.string().max(50).nullable().optional().default(null),
  guest: z.string().max(300).nullable().optional().default(null),
  description: z.string().min(1).max(5000),
  status: z.string().min(1).max(100),
});

const requestSchema = z.object({
  hotel: z.object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(300),
    timezone: z.string().refine((value) => parseTimezoneOffset(value) !== null, {
      message: 'timezone must be a UTC offset such as +08:00',
    }),
    rooms: z.number().optional(),
  }),
  events: z.array(eventSchema).max(500),
  proseText: z.string().max(50000),
  morningDate: z
    .string()
    .refine((value) => isValidDateString(value), {
      message: 'morningDate must be a valid YYYY-MM-DD date',
    }),
});

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; data: HandoverRequest }
  | { ok: false; issues: ValidationIssue[] };

export function validateHandoverRequest(input: unknown): ValidationResult {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    };
  }

  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  parsed.data.events.forEach((event, index) => {
    if (seen.has(event.id)) {
      issues.push({
        path: `events.${index}.id`,
        message: `duplicate event id "${event.id}"`,
      });
    }
    seen.add(event.id);
  });

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    data: {
      hotel: parsed.data.hotel,
      events: parsed.data.events as FrontDeskEvent[],
      proseText: parsed.data.proseText,
      morningDate: parsed.data.morningDate,
    },
  };
}
