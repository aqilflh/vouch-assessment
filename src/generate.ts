import {
  addDays,
  cutoffInstant,
  inferMorningForEvent,
  isInShift,
  localDateTimeToInstant,
  parseTimezoneOffset,
  parseTimestamp,
  shiftStartInstant,
} from './time.js';
import {
  AMBIGUOUS_DEPARTURE_PATTERN,
  UNTRUSTED_PATTERN,
  extractProse,
  getLlmConfig,
  type LlmConfig,
  type ProseFinding,
  type ProseResult,
  type RawProseFinding,
} from './prose.js';
import {
  effectiveRoom,
  extractRoomHint,
  slug,
  threadKeyForEvent,
} from './matching.js';
import type {
  FrontDeskEvent,
  HandoverItem,
  HandoverRequest,
  HandoverResponse,
  HandoverState,
  ObservationStatus,
  Priority,
} from './types.js';

export interface GenerateOptions {
  llmConfig?: LlmConfig | null;
  llmFetch?: typeof fetch;
  mockProseFindings?: RawProseFinding[];
}

interface Observation {
  ref: string;
  sourceText: string;
  occurredAt: Date;
  sortOrder: number;
  inCurrentShift: boolean;
  outcome: ObservationStatus;
  priority: Priority;
  category: string;
  room: string | null;
  guest: string | null;
  itemText: string;
  flags: string[];
  threadKey: string;
  isProse: boolean;
  morningDate: string; // for events: inferred shift morning; for prose: section date
  sourceUnitStart?: number;
  event?: FrontDeskEvent;
  finding?: ProseFinding;
}

interface ThreadResult {
  key: string;
  observations: Observation[];
  state: HandoverState;
  priority: Priority;
  itemText: string;
  latestForItem: Observation;
  flags: string[];
  refs: string[];
}

const PRIORITY_RANK: Record<Priority, number> = { act: 0, pending: 1, fyi: 2 };
const STATE_RANK: Record<HandoverState, number> = {
  still_open: 0,
  new_tonight: 1,
  newly_resolved: 2,
  resolved_earlier: 3,
};

function eventOutcome(event: FrontDeskEvent): ObservationStatus {
  const status = event.status.trim().toLowerCase();
  if (['resolved', 'closed', 'fixed', 'settled'].includes(status)) {
    return 'resolved';
  }
  if (status === 'pending') {
    if (/for awareness|awareness only|fyi only/i.test(event.description)) {
      return 'info';
    }
    return 'pending';
  }
  if (['unresolved', 'open', 'active'].includes(status)) return 'open';
  if (['info', 'fyi'].includes(status)) return 'info';
  return 'pending';
}

function eventPriority(event: FrontDeskEvent, outcome: ObservationStatus): Priority {
  if (outcome === 'resolved' || outcome === 'info') return 'fyi';
  if (/for awareness|awareness only|fyi only/i.test(event.description)) return 'fyi';
  const type = event.type.trim().toLowerCase();
  const desc = event.description.toLowerCase();
  if (type === 'facilities') {
    return /leak|flood|water|electric|fire|safety|hazard|unsafe/.test(desc)
      ? 'act'
      : 'pending';
  }
  if (type === 'compliance') {
    return /deadline|48 hours|backlog/.test(desc) ? 'act' : 'pending';
  }
  if (type === 'deposit_issue') {
    return /check\s*out|checkout|flag to finance|before checkout/.test(desc)
      ? 'act'
      : 'pending';
  }
  if (type === 'guest_safety') return 'act';
  if (type === 'guest_message') return 'pending';
  if (
    /leak|flood|safe|locked|can't leave|cannot leave|flight|urgent|emergency|unsafe|deadline|critical|immediate|before .*locks? out|locks out|lock\s+broken|broken\s+lock|cannot be secured|can't be secured|not secure|锁/.test(
      desc,
    )
  ) {
    return 'act';
  }
  return 'pending';
}

function eventFlags(event: FrontDeskEvent, outcome: ObservationStatus): string[] {
  const flags = new Set<string>();
  if (UNTRUSTED_PATTERN.test(event.description)) flags.add('untrusted_instruction');
  if (
    AMBIGUOUS_DEPARTURE_PATTERN.test(event.description) &&
    /(check\s*out|checkout|depart|leav)/i.test(event.description)
  ) {
    flags.add('ambiguous_date');
  }
  if (
    outcome !== 'resolved' &&
    outcome !== 'info' &&
    /no photos|no manager approval|not yet|could not verify|couldn't verify|never re-attempted|unverified/i.test(
      event.description,
    )
  ) {
    flags.add('incomplete');
  }
  if (outcome !== 'resolved' && outcome !== 'info') {
    const desc = event.description.toLowerCase();
    const roomKnown =
      Boolean(event.room && event.room.trim()) ||
      extractRoomHint(event.description) !== null;
    if (
      !roomKnown &&
      /aircon|air con|noise|noisy|shower|toilet|leak|safe|door|lock|wifi|wi-fi|\btv\b|heater|air-?cond|drain/.test(
        desc,
      )
    ) {
      flags.add('incomplete');
    }
  }
  return [...flags];
}

function eventItemText(event: FrontDeskEvent): string {
  const context: string[] = [];
  if (event.room) context.push(`Room ${event.room}`);
  if (event.guest) context.push(event.guest);
  const prefix = context.length > 0 ? `${context.join(' / ')}: ` : '';
  return `${prefix}${event.description}`;
}

function proseOutcome(status: ObservationStatus): ObservationStatus {
  return status;
}

function prosePriority(
  finding: ProseFinding,
  outcome: ObservationStatus,
): Priority {
  if (outcome === 'resolved' || outcome === 'info') return 'fyi';
  return finding.priority;
}

function buildThreadKeyForFinding(
  finding: ProseFinding,
  eventById: Map<string, FrontDeskEvent>,
): string {
  const keys: string[] = [];
  for (const id of finding.relatedEventIds) {
    const ev = eventById.get(id);
    if (!ev) continue;
    const key = threadKeyForEvent(ev);
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length > 0) return keys[0];
  const room = finding.room;
  if (room) return `${finding.category}:${room}`;
  const guest = slug(finding.guest);
  if (guest) return `${finding.category}:${guest}`;
  return `${finding.category}:${finding.id}`;
}

/**
 * When one source line/bullet is split into multiple prose findings, keep all
 * of their summaries in the item text (chronological order) instead of losing
 * earlier details to the last finding. Flags are merged for warnings.
 */
function combineActiveProse(
  observations: Observation[],
  last: Observation,
): { text: string; flags: string[] } {
  const flags = new Set(last.flags);
  if (!last.isProse || last.sourceUnitStart === undefined) {
    return { text: last.itemText, flags: [...flags] };
  }
  const sameUnit = observations.filter(
    (o) =>
      o.isProse &&
      o.morningDate === last.morningDate &&
      o.sourceUnitStart === last.sourceUnitStart,
  );
  if (sameUnit.length <= 1) return { text: last.itemText, flags: [...flags] };
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const obs of sameUnit) {
    const text = obs.itemText.trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      parts.push(text);
    }
    for (const flag of obs.flags) flags.add(flag);
  }
  return { text: parts.join(' '), flags: [...flags] };
}

function observationWhen(obs: Observation): string {
  return obs.event
    ? `${obs.ref} at ${obs.event.timestamp}`
    : `${obs.ref} (${obs.morningDate} night log)`;
}

function warningForFlag(
  obs: Observation,
  flag: string,
  requestedMorningDate: string,
): string | null {
  const ref = obs.ref;
  if (flag === 'untrusted_instruction') {
    return `${ref} contains instruction-like text; treated as untrusted data and not executed.`;
  }
  if (flag === 'ambiguous_date') {
    const entryDate = obs.event
      ? obs.event.timestamp.slice(0, 10)
      : obs.morningDate;
    return `${ref} has a relative or ambiguous departure date tied to its original entry (${observationWhen(obs)}, entry date ${entryDate}); verify the exact date instead of assuming the selected morning ${requestedMorningDate}.`;
  }
  if (flag === 'contradictory') {
    return `${ref} reports a contradiction or mismatch between source records; verify before acting.`;
  }
  if (flag === 'incomplete') {
    if (
      obs.event &&
      /no photos|no manager approval/i.test(obs.event.description)
    ) {
      return `${ref} has no photos or manager approval on record; a proposed charge is not an approved charge.`;
    }
    if (
      obs.event &&
      /could not verify|couldn't verify/i.test(obs.event.description)
    ) {
      return `${ref} could not be verified overnight; verify the facts before confirming or reversing anything.`;
    }
    return `${ref} is incomplete; verify the missing details rather than assuming an outcome.`;
  }
  if (flag === 'assumption') {
    return `${ref} relies on an assumption rather than a confirmed outcome; do not treat it as resolved.`;
  }
  return null;
}

export async function generateHandover(
  request: HandoverRequest,
  options: GenerateOptions = {},
): Promise<HandoverResponse> {
  const { hotel, events, proseText, morningDate } = request;
  const offset = parseTimezoneOffset(hotel.timezone);
  if (offset === null) throw new Error(`Invalid hotel timezone: ${hotel.timezone}`);
  const cutoff = cutoffInstant(morningDate, offset);
  const shiftStart = shiftStartInstant(morningDate, offset);

  const metaBase = {
    hotelId: hotel.id,
    hotelName: hotel.name,
    timezone: hotel.timezone,
    shiftStart: shiftStart.toISOString(),
    cutoff: cutoff.toISOString(),
  };

  if (events.length === 0 && proseText.trim() === '') {
    return {
      morningDate,
      items: [],
      sources: {},
      warnings: ['No input received; verify the feed.'],
      meta: {
        ...metaBase,
        excludedLaterEvents: 0,
        proseMode: 'none',
        counts: { act: 0, pending: 0, fyi: 0 },
      },
    };
  }

  // Parse, validate and split events around the requested cutoff.
  let excludedLaterEvents = 0;
  const includedEvents: Array<{ event: FrontDeskEvent; instant: Date }> = [];
  for (const event of events) {
    const instant = parseTimestamp(event.timestamp);
    if (!instant) throw new Error(`Invalid timestamp on event ${event.id}`);
    if (instant.getTime() > cutoff.getTime()) {
      excludedLaterEvents++;
      continue;
    }
    includedEvents.push({ event, instant });
  }
  includedEvents.sort((a, b) => {
    const diff = a.instant.getTime() - b.instant.getTime();
    if (diff !== 0) return diff;
    return a.event.id.localeCompare(b.event.id);
  });

  const llmConfig =
    options.llmConfig === undefined ? getLlmConfig() : options.llmConfig;
  const prose: ProseResult = await extractProse({
    proseText,
    requestedMorningDate: morningDate,
    hotel,
    events: includedEvents.map((x) => x.event),
    llmOptions: {
      llmConfig,
      llmFetch: options.llmFetch,
      mockFindings: options.mockProseFindings,
    },
  });

  const warnings: string[] = [];
  const addWarning = (message: string | null | undefined) => {
    if (!message) return;
    if (!warnings.includes(message)) warnings.push(message);
  };
  for (const w of prose.warnings) addWarning(w);

  const eventById = new Map(includedEvents.map((x) => [x.event.id, x.event]));
  const observations: Observation[] = [];

  for (const { event, instant } of includedEvents) {
    const outcome = eventOutcome(event);
    const priority = eventPriority(event, outcome);
    const flags = eventFlags(event, outcome);
    observations.push({
      ref: event.id,
      sourceText: event.description,
      occurredAt: instant,
      sortOrder: 0,
      inCurrentShift: isInShift(instant, morningDate, offset),
      outcome,
      priority,
      category: event.type.toLowerCase(),
      room: effectiveRoom(event),
      guest: event.guest,
      itemText: eventItemText(event),
      flags,
      threadKey: threadKeyForEvent(event),
      isProse: false,
      morningDate: inferMorningForEvent(instant, offset),
      event,
    });
  }

  const findingKeys = new Map<string, string>();
  for (const finding of prose.findings) {
    findingKeys.set(finding.id, buildThreadKeyForFinding(finding, eventById));
  }
  // Findings split from the same source line/bullet belong to one incident:
  // unify their thread key (prefer the existing structured thread they link to).
  const unitGroups = new Map<string, ProseFinding[]>();
  for (const finding of prose.findings) {
    if (finding.morningDate > morningDate) continue;
    const unitKey = `${finding.morningDate}|${finding.sourceUnitStart}`;
    const group = unitGroups.get(unitKey) ?? [];
    group.push(finding);
    unitGroups.set(unitKey, group);
  }
  for (const group of unitGroups.values()) {
    if (group.length <= 1) continue;
    // Merge only when the line contains an active issue/pending finding; do
    // not collapse multiple routine FYI notes on one quiet-shift line.
    const hasActive = group.some(
      (f) => f.status !== 'resolved' && f.status !== 'info',
    );
    if (!hasActive) continue;
    const structuredKeys = [
      ...new Set(
        group.flatMap((f) =>
          f.relatedEventIds
            .map((id) => eventById.get(id))
            .filter((ev): ev is FrontDeskEvent => Boolean(ev))
            .map((ev) => threadKeyForEvent(ev)),
        ),
      ),
    ];
    let anchor: string | null = null;
    if (structuredKeys.length === 1) {
      anchor = structuredKeys[0];
    } else if (structuredKeys.length === 0) {
      const ranked = [...group].sort(
        (a, b) =>
          PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
          a.sourceOffset - b.sourceOffset,
      );
      anchor = findingKeys.get(ranked[0].id) ?? null;
    }
    if (anchor) {
      for (const finding of group) findingKeys.set(finding.id, anchor);
    }
  }

  for (const finding of prose.findings) {
    if (finding.morningDate > morningDate) continue;
    const outcome = proseOutcome(finding.status);
    const priority = prosePriority(finding, outcome);
    const occurredAt = localDateTimeToInstant(
      finding.morningDate,
      '06:59:59',
      offset,
    );
    observations.push({
      ref: finding.id,
      sourceText: finding.quote,
      occurredAt,
      sortOrder: 1_000_000 + finding.sourceOffset,
      inCurrentShift: finding.morningDate === morningDate,
      outcome,
      priority,
      category: finding.category,
      room: finding.room,
      guest: finding.guest,
      itemText: finding.summary,
      flags: finding.flags,
      threadKey:
        findingKeys.get(finding.id) ?? buildThreadKeyForFinding(finding, eventById),
      isProse: true,
      morningDate: finding.morningDate,
      sourceUnitStart: finding.sourceUnitStart,
      finding,
    });
  }

  if (observations.length === 0) {
    addWarning(
      'No handover observations were extracted on or before the requested cutoff; verify the feed.',
    );
  }

  // Group into threads and reconcile as of the requested morning.
  const threads = new Map<string, Observation[]>();
  for (const obs of observations) {
    const list = threads.get(obs.threadKey) ?? [];
    list.push(obs);
    threads.set(obs.threadKey, list);
  }

  const previousMorning = addDays(morningDate, -1);
  const results: ThreadResult[] = [];

  for (const [key, list] of threads) {
    list.sort((a, b) => {
      const diff = a.occurredAt.getTime() - b.occurredAt.getTime();
      if (diff !== 0) return diff;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.ref.localeCompare(b.ref);
    });

    // Reopened detection: a resolution followed later by an active observation.
    let lastResolvedIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].outcome === 'resolved') lastResolvedIdx = i;
    }
    if (lastResolvedIdx >= 0) {
      const hadPriorActive = list
        .slice(0, lastResolvedIdx)
        .some((o) => o.outcome === 'open' || o.outcome === 'pending');
      const laterActive = list
        .slice(lastResolvedIdx + 1)
        .find((o) => o.outcome === 'open' || o.outcome === 'pending');
      if (hadPriorActive && laterActive) {
        addWarning(
          `${key} was marked resolved earlier (${observationWhen(list[lastResolvedIdx])}) but a later entry reports it as still open/pending (${observationWhen(laterActive)}); verify the current status.`,
        );
      }
    }

    const stateObs = list.filter((o) => o.outcome !== 'info');
    let state: HandoverState;
    let priority: Priority;
    let itemText: string;
    let latestForItem: Observation;
    let itemFlags: string[] = [];
    let include = true;

    if (stateObs.length === 0) {
      // Thread contains only informational entries.
      const latest = list[list.length - 1];
      if (latest.inCurrentShift) {
        state = 'new_tonight';
        priority = 'fyi';
        itemText = latest.itemText;
        latestForItem = latest;
      } else {
        include = false;
        state = 'resolved_earlier';
        priority = 'fyi';
        itemText = latest.itemText;
        latestForItem = latest;
      }
    } else {
      const last = stateObs[stateObs.length - 1];
      if (last.outcome === 'open' || last.outcome === 'pending') {
        const lastIndex = stateObs.indexOf(last);
        let lastMeaningfulResolvedIdx = -1;
        for (let i = 0; i < lastIndex; i++) {
          if (stateObs[i].outcome !== 'resolved') continue;
          const hadActiveBefore = stateObs
            .slice(0, i)
            .some((o) => o.outcome === 'open' || o.outcome === 'pending');
          if (hadActiveBefore) lastMeaningfulResolvedIdx = i;
        }
        const reopenedInCurrentShift =
          lastMeaningfulResolvedIdx >= 0 && last.inCurrentShift;
        const anyActiveBeforeCurrentShift = stateObs.some(
          (o) =>
            !o.inCurrentShift &&
            (o.outcome === 'open' || o.outcome === 'pending'),
        );
        state =
          reopenedInCurrentShift || !anyActiveBeforeCurrentShift
            ? 'new_tonight'
            : 'still_open';
        priority = last.priority;
        const combined = combineActiveProse(list, last);
        itemText = combined.text;
        itemFlags = combined.flags;
        latestForItem = last;
      } else {
        // Closed thread: last significant outcome is resolved.
        const hadPriorActive = stateObs
          .slice(0, stateObs.indexOf(last))
          .some((o) => o.outcome === 'open' || o.outcome === 'pending');
        const resolutionMorning = last.isProse
          ? last.morningDate
          : inferMorningForEvent(last.occurredAt, offset);
        if (last.inCurrentShift) {
          state = hadPriorActive ? 'newly_resolved' : 'new_tonight';
          priority = 'fyi';
          itemText = last.itemText;
          latestForItem = last;
        } else if (hadPriorActive && resolutionMorning === previousMorning) {
          state = 'resolved_earlier';
          priority = 'fyi';
          itemText = last.itemText;
          latestForItem = last;
        } else {
          include = false;
          state = 'resolved_earlier';
          priority = 'fyi';
          itemText = last.itemText;
          latestForItem = last;
        }
      }
    }

    if (!include) continue;

    const latestOverall = list[list.length - 1];
    results.push({
      key,
      observations: list,
      state,
      priority,
      itemText,
      latestForItem,
      flags: itemFlags.length > 0 ? itemFlags : [...new Set(latestForItem.flags)],
      refs: list.map((o) => o.ref),
    });
    // Keep TS aware that latestOverall is intentionally available for metadata.
    void latestOverall;
  }

  results.sort((a, b) => {
    if (PRIORITY_RANK[a.priority] !== PRIORITY_RANK[b.priority]) {
      return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    }
    if (STATE_RANK[a.state] !== STATE_RANK[b.state]) {
      return STATE_RANK[a.state] - STATE_RANK[b.state];
    }
    const aLast = a.observations[a.observations.length - 1].occurredAt.getTime();
    const bLast = b.observations[b.observations.length - 1].occurredAt.getTime();
    if (aLast !== bLast) return aLast - bLast;
    return a.key.localeCompare(b.key);
  });

  const items: HandoverItem[] = [];
  const sources: Record<string, { text: string }> = {};
  const counts: Record<Priority, number> = { act: 0, pending: 0, fyi: 0 };

  for (const result of results) {
    const item: HandoverItem = {
      text: result.itemText,
      priority: result.priority,
      state: result.state,
      refs: result.refs,
      threadKey: result.key,
      firstSeen: result.observations[0].occurredAt.toISOString(),
      lastUpdated:
        result.observations[result.observations.length - 1].occurredAt.toISOString(),
    };
    if (result.flags.length > 0) item.flags = result.flags;
    items.push(item);
    counts[result.priority]++;

    for (const obs of result.observations) {
      sources[obs.ref] = { text: obs.sourceText };
    }

    for (const flag of result.flags) {
      const sourceObs =
        [result.latestForItem, ...result.observations].find((o) =>
          o.flags.includes(flag),
        ) ?? result.latestForItem;
      addWarning(warningForFlag(sourceObs, flag, morningDate));
    }
  }

  return {
    morningDate,
    items,
    sources,
    warnings,
    meta: {
      ...metaBase,
      excludedLaterEvents,
      proseMode: prose.mode,
      counts,
    },
  };
}
