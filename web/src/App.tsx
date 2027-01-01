import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSample, requestHandover } from './api';
import type {
  HandoverItem,
  HandoverResponse,
  Priority,
  SampleData,
} from './types';

type LoadState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; message: string };

type HandoverState =
  | { status: 'idle' }
  | { status: 'loading'; morningDate: string }
  | { status: 'error'; morningDate: string; message: string }
  | { status: 'ready'; data: HandoverResponse };

const PRIORITIES: Array<{
  key: Priority;
  label: string;
  hint: string;
}> = [
  { key: 'act', label: 'Act now', hint: 'On fire or needs immediate action' },
  { key: 'pending', label: 'Pending', hint: 'Needs a decision or follow-up' },
  { key: 'fyi', label: 'FYI', hint: 'Awareness / already resolved' },
];

const STATE_LABELS: Record<HandoverItem['state'], string> = {
  still_open: 'Still open',
  newly_resolved: 'Newly resolved',
  new_tonight: 'New tonight',
  resolved_earlier: 'Resolved earlier',
};

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Please try again.';
}

function ItemCard({
  item,
  sources,
}: {
  item: HandoverItem;
  sources: HandoverResponse['sources'];
}) {
  const [open, setOpen] = useState(false);
  const panelId = `evidence-${item.threadKey ?? item.refs.join('-')}`;
  return (
    <article className={`item-card priority-${item.priority}`}>
      <div className="item-meta">
        <span className={`state-badge state-${item.state}`}>
          {STATE_LABELS[item.state]}
        </span>
        {(item.flags ?? []).map((flag) => (
          <span className="flag-badge" key={flag}>
            {flag.replace(/_/g, ' ')}
          </span>
        ))}
      </div>
      <p className="item-text">{item.text}</p>
      <button
        type="button"
        className="evidence-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? 'Hide evidence' : `Evidence (${item.refs.length})`}
      </button>
      {open && (
        <div className="evidence-panel" id={panelId}>
          <h4>Original source</h4>
          {item.refs.map((ref) => (
            <div className="source-block" key={ref}>
              <code className="source-ref">{ref}</code>
              <blockquote className="source-text">
                {sources[ref]?.text ?? 'Source not available.'}
              </blockquote>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

export function App() {
  const [sampleState, setSampleState] = useState<LoadState<SampleData>>({
    status: 'loading',
  });
  const [selectedMorning, setSelectedMorning] = useState('');
  const [handoverState, setHandoverState] = useState<HandoverState>({
    status: 'idle',
  });

  const sampleAbort = useRef<AbortController | null>(null);
  const handoverAbort = useRef<AbortController | null>(null);

  const loadSample = useCallback(async () => {
    sampleAbort.current?.abort();
    handoverAbort.current?.abort();
    const controller = new AbortController();
    sampleAbort.current = controller;
    setSampleState({ status: 'loading' });
    setHandoverState({ status: 'idle' });
    try {
      const data = await fetchSample(controller.signal);
      if (controller.signal.aborted) return;
      setSampleState({ status: 'ready', data });
      setSelectedMorning((previous) => {
        if (previous && data.mornings.includes(previous)) return previous;
        return data.mornings.length > 0 ? data.mornings[data.mornings.length - 1] : '';
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      setSampleState({ status: 'error', message: errorText(err) });
    }
  }, []);

  useEffect(() => {
    void loadSample();
    return () => {
      sampleAbort.current?.abort();
      handoverAbort.current?.abort();
    };
  }, [loadSample]);

  const generate = useCallback(
    async (morningDate: string, sample: SampleData) => {
      handoverAbort.current?.abort();
      const controller = new AbortController();
      handoverAbort.current = controller;
      setHandoverState({ status: 'loading', morningDate });
      try {
        const data = await requestHandover(
          {
            hotel: sample.hotel,
            events: sample.events,
            proseText: sample.proseText,
            morningDate,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setHandoverState({ status: 'ready', data });
      } catch (err) {
        if (controller.signal.aborted) return;
        setHandoverState({
          status: 'error',
          morningDate,
          message: errorText(err),
        });
      }
    },
    [],
  );

  useEffect(() => {
    if (sampleState.status === 'ready' && selectedMorning) {
      void generate(selectedMorning, sampleState.data);
    }
  }, [sampleState, selectedMorning, generate]);

  if (sampleState.status === 'loading') {
    return (
      <main className="app-shell">
        <header className="app-header">
          <p className="eyebrow">Vouch Night-Shift Handover</p>
          <h1>Morning handover</h1>
        </header>
        <section className="panel loading-panel" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          Loading the sample feed…
        </section>
      </main>
    );
  }

  if (sampleState.status === 'error') {
    return (
      <main className="app-shell">
        <header className="app-header">
          <p className="eyebrow">Vouch Night-Shift Handover</p>
          <h1>Morning handover</h1>
        </header>
        <section className="panel error-panel" role="alert">
          <h2>Couldn’t load the hotel feed</h2>
          <p>{sampleState.message}</p>
          <button type="button" onClick={() => void loadSample()}>
            Retry
          </button>
        </section>
      </main>
    );
  }

  const sample = sampleState.data;
  const data =
    handoverState.status === 'ready' ? handoverState.data : null;

  return (
    <main className="app-shell">
      <header className="app-header">
        <p className="eyebrow">Vouch Night-Shift Handover</p>
        <h1>{sample.hotel.name}</h1>
        <p className="hotel-meta">
          {sample.hotel.id} · timezone {sample.hotel.timezone}
        </p>
      </header>

      <section className="toolbar" aria-label="Handover selector">
        <label htmlFor="morning-select">Handover morning</label>
        <select
          id="morning-select"
          value={selectedMorning}
          onChange={(event) => setSelectedMorning(event.target.value)}
          disabled={sample.mornings.length === 0}
        >
          {sample.mornings.length === 0 && <option value="">No mornings available</option>}
          {sample.mornings.map((morning) => (
            <option value={morning} key={morning}>
              {morning}
            </option>
          ))}
        </select>
        <span className="toolbar-note">Shift ends 07:00 hotel time</span>
      </section>

      {(handoverState.status === 'idle' || handoverState.status === 'loading') && (
        <section className="panel loading-panel" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          Generating handover for {handoverState.status === 'loading' ? handoverState.morningDate : selectedMorning}…
        </section>
      )}

      {handoverState.status === 'error' && (
        <section className="panel error-panel" role="alert">
          <h2>Couldn’t generate the handover</h2>
          <p>{handoverState.message}</p>
          <button
            type="button"
            onClick={() => void generate(handoverState.morningDate, sample)}
          >
            Retry
          </button>
        </section>
      )}

      {data && (
        <>
          {data.warnings.length > 0 && (
            <section className="panel warnings-panel" aria-label="Warnings">
              <h2>Warnings &amp; flags ({data.warnings.length})</h2>
              <ul>
                {data.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </section>
          )}

          {data.items.length === 0 ? (
            <section className="panel empty-panel">
              <h2>No handover items</h2>
              <p>
                Nothing was returned for {data.morningDate}. Check the warnings above
                before treating the hotel as clear.
              </p>
            </section>
          ) : (
            <div className="handover-groups">
              {PRIORITIES.map(({ key, label, hint }) => {
                const items = data.items.filter((item) => item.priority === key);
                if (items.length === 0) return null;
                return (
                  <section className={`priority-group group-${key}`} key={key}>
                    <header className="group-header">
                      <div>
                        <h2>
                          {label} <span className="count">{items.length}</span>
                        </h2>
                        <p>{hint}</p>
                      </div>
                    </header>
                    <div className="item-list">
                      {items.map((item, index) => (
                        <ItemCard
                          key={`${item.threadKey ?? 'item'}-${index}`}
                          item={item}
                          sources={data.sources}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}
    </main>
  );
}
