import type { HandoverResponse, SampleData } from './types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: string; error?: string };
    if (typeof body.message === 'string' && body.message.trim()) return body.message;
    if (typeof body.error === 'string' && body.error.trim()) return body.error;
  } catch {
    // Fall through to the status-based message.
  }
  return `Request failed with status ${response.status}`;
}

export async function fetchSample(signal?: AbortSignal): Promise<SampleData> {
  const response = await fetch('/api/sample', { signal });
  if (!response.ok) {
    throw new ApiError(await errorMessage(response), response.status);
  }
  return (await response.json()) as SampleData;
}

export async function requestHandover(
  payload: {
    hotel: SampleData['hotel'];
    events: SampleData['events'];
    proseText: string;
    morningDate: string;
  },
  signal?: AbortSignal,
): Promise<HandoverResponse> {
  const response = await fetch('/handover', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) {
    throw new ApiError(await errorMessage(response), response.status);
  }
  return (await response.json()) as HandoverResponse;
}
