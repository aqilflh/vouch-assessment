// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../web/src/App';
import type { HandoverResponse, SampleData } from '../web/src/types';

const sampleData: SampleData = {
  hotel: { id: 'test-hotel', name: 'Test Hotel', timezone: '+08:00' },
  events: [
    {
      id: 'evt_1',
      timestamp: '2026-05-30T01:00:00+08:00',
      type: 'note',
      room: '101',
      guest: null,
      description: 'A note from the feed.',
      status: 'resolved',
    },
  ],
  proseText: 'Room 112 aircon still out of order.',
  mornings: ['2026-05-29', '2026-05-30'],
};

const xssSource =
  '<img src=x onerror="window.__xss=1"><script>alert(1)</script> Plain & <b>bold</b> source';

function fakeResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  } as unknown as Response;
}

function makeHandover(morningDate: string, recovered = false): HandoverResponse {
  return {
    morningDate,
    items: [
      {
        text: recovered
          ? 'Recovered item'
          : `Act item for ${morningDate}`,
        priority: 'act',
        state: 'new_tonight',
        refs: ['evt_1'],
        threadKey: 'act-thread',
        flags: ['untrusted_instruction'],
      },
      {
        text: `Pending item for ${morningDate}`,
        priority: 'pending',
        state: 'still_open',
        refs: ['evt_1'],
        threadKey: 'pending-thread',
      },
      {
        text: `FYI item for ${morningDate}`,
        priority: 'fyi',
        state: 'newly_resolved',
        refs: ['evt_1'],
        threadKey: 'fyi-thread',
      },
    ],
    sources: {
      evt_1: { text: xssSource },
    },
    warnings: ['evt_1 contains instruction-like text; treated as untrusted data and not executed.'],
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as unknown as { __xss?: unknown }).__xss;
});

describe('browser view — positive cases', () => {
  it('loads the feed, generates the default morning, supports morning selection and safe evidence inspection', async () => {
    const handoverCalls: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/sample') return fakeResponse(sampleData);
      if (url === '/handover') {
        const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        handoverCalls.push(payload);
        return fakeResponse(makeHandover(String(payload.morningDate)));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(<App />);

    await screen.findByRole('heading', { name: 'Test Hotel' });
    await screen.findByText('Act item for 2026-05-30');

    const select = screen.getByLabelText(/Handover morning/i) as HTMLSelectElement;
    expect(select.value).toBe('2026-05-30');
    expect(handoverCalls[0]).toMatchObject({
      hotel: sampleData.hotel,
      events: sampleData.events,
      proseText: sampleData.proseText,
      morningDate: '2026-05-30',
    });

    // Action-first group order and visible warnings/flags/state labels.
    expect(screen.getByText(/Warnings & flags/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Act now/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Pending/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /FYI/ })).toBeTruthy();
    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent ?? '');
    expect(headings.findIndex((h) => h.includes('Act now'))).toBeLessThan(
      headings.findIndex((h) => h.includes('Pending')),
    );
    expect(headings.findIndex((h) => h.includes('Pending'))).toBeLessThan(
      headings.findIndex((h) => h.startsWith('FYI')),
    );
    expect(screen.getByText('New tonight')).toBeTruthy();
    expect(screen.getByText('Still open')).toBeTruthy();
    expect(screen.getByText('untrusted instruction')).toBeTruthy();

    // Changing the morning re-requests the API with the new payload.
    fireEvent.change(select, { target: { value: '2026-05-29' } });
    await screen.findByText('Act item for 2026-05-29');
    expect(handoverCalls).toHaveLength(2);
    expect(handoverCalls[1].morningDate).toBe('2026-05-29');

    // Evidence panel shows the verbatim source as text, not HTML.
    fireEvent.click(screen.getAllByRole('button', { name: /Evidence/ })[0]);
    await screen.findByText((_content, node) => {
      return (
        node?.tagName === 'BLOCKQUOTE' &&
        Boolean(node.textContent?.includes('<script>alert(1)</script>'))
      );
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect((window as unknown as { __xss?: unknown }).__xss).toBeUndefined();
    expect(container.textContent).toContain(xssSource);

    // Toggle hides evidence again.
    fireEvent.click(screen.getByRole('button', { name: /Hide evidence/ }));
    expect(container.querySelector('blockquote')).toBeNull();
  });

  it('shows a loading state while a handover request is in flight', async () => {
    let resolveHandover: ((response: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/sample') return Promise.resolve(fakeResponse(sampleData));
        if (url === '/handover') {
          return new Promise<Response>((resolve) => {
            resolveHandover = resolve;
          });
        }
        return Promise.reject(new Error(`unexpected fetch ${url}`));
      }),
    );

    render(<App />);
    await screen.findByRole('heading', { name: 'Test Hotel' });
    const loading = await screen.findByRole('status');
    expect(loading.textContent).toMatch(/Generating handover for 2026-05-30/i);

    resolveHandover!(fakeResponse(makeHandover('2026-05-30')));
    await screen.findByText('Act item for 2026-05-30');
  });
});

describe('browser view — negative cases', () => {
  it('shows a handover failure with a working Retry button', async () => {
    let handoverAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/sample') return fakeResponse(sampleData);
      if (url === '/handover') {
        handoverAttempts++;
        if (handoverAttempts === 1) {
          return fakeResponse(
            {
              error: 'generation_failed',
              message: 'Failed to generate a handover; no handover was produced.',
            },
            500,
          );
        }
        return fakeResponse(makeHandover('2026-05-30', true));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Couldn’t generate the handover/);
    expect(alert.textContent).toMatch(/Failed to generate a handover/);
    expect(screen.queryByText('Recovered item')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Recovered item');
    expect(handoverAttempts).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a feed-load failure with retry and then recovers', async () => {
    let sampleAttempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/sample') {
          sampleAttempts++;
          if (sampleAttempts === 1) {
            return fakeResponse(
              { error: 'sample_unavailable', message: 'Sample data is not available on this server.' },
              503,
            );
          }
          return fakeResponse(sampleData);
        }
        if (url === '/handover') {
          const payload = JSON.parse(String(init?.body)) as { morningDate: string };
          return fakeResponse(makeHandover(payload.morningDate));
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    render(<App />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Couldn’t load the hotel feed/);
    expect(alert.textContent).toMatch(/Sample data is not available/);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('heading', { name: 'Test Hotel' });
    await screen.findByText('Act item for 2026-05-30');
    expect(sampleAttempts).toBe(2);
  });

  it('shows warnings and empty state instead of claiming the hotel is clear', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/sample') return fakeResponse(sampleData);
        if (url === '/handover') {
          return fakeResponse({
            morningDate: '2026-05-30',
            items: [],
            sources: {},
            warnings: ['No input received; verify the feed.'],
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );

    render(<App />);
    await screen.findByText('No handover items');
    expect(screen.getByText('Warnings & flags (1)')).toBeTruthy();
    expect(screen.getByText('No input received; verify the feed.')).toBeTruthy();
    expect(screen.getByText(/before treating the hotel as clear/i)).toBeTruthy();
    expect(screen.queryByText(/everything is clear/i)).toBeNull();
  });
});
