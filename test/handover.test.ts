import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateHandover } from '../src/generate.js';
import type { RawProseFinding } from '../src/prose.js';
import type { FrontDeskEvent, HandoverRequest, HandoverResponse, Hotel } from '../src/types.js';

const root = process.cwd();
const proseText = readFileSync(path.join(root, 'data', 'night-logs.md'), 'utf8');
const eventsData = JSON.parse(
  readFileSync(path.join(root, 'data', 'events.json'), 'utf8'),
) as { hotel: Hotel; events: FrontDeskEvent[] };
const sampleEvents = eventsData.events;
const hotel = eventsData.hotel;

function lineQuote(needle: string): string {
  const line = proseText
    .split(/\r?\n/)
    .find((l) => l.includes(needle));
  if (!line) throw new Error(`line not found: ${needle}`);
  return line.replace(/^-\s+/, '').trim();
}

function sampleProseFindings(): RawProseFinding[] {
  const f = (
    quote: string,
    summary: string,
    category: string,
    room: string | null,
    status: RawProseFinding['status'],
    priority: RawProseFinding['priority'],
    relatedEventIds: string[],
    flags: string[] = [],
  ): RawProseFinding => ({
    quote,
    summary,
    category,
    room,
    guest: null,
    status,
    priority,
    morningDate: '2026-05-28',
    relatedEventIds,
    flags,
  });

  return [
    f(
      'One late check-in around 1am, gentleman in 210, all fine, deposit taken.',
      'Late check-in around 1am for guest in room 210, all fine, deposit taken.',
      'check_in',
      '210',
      'resolved',
      'fyi',
      [],
    ),
    f(
      lineQuote('Room 112 aircon'),
      'Room 112 aircon is still out of order; compressor part must be ordered in (a few days); the guest who was originally in 112 is fine and still in 115.',
      'maintenance',
      '112',
      'open',
      'pending',
      ['evt_0002'],
    ),
    f(
      lineQuote('The leak in the 2nd floor corridor'),
      'The 2nd floor corridor leak near room 215 got worse with a steady drip and soaked carpet; a bucket and wet-floor sign were placed, building management said they would send someone but no one came; still not fixed — chase first thing.',
      'facilities',
      '215',
      'open',
      'act',
      ['evt_0008'],
    ),
    f(
      lineQuote('那个 no-show'),
      'Relief staff charged the room 312 no-show guest for one night per booking terms and marked the matter settled.',
      'no_show',
      '312',
      'resolved',
      'fyi',
      ['evt_0010'],
    ),
    f(
      lineQuote('wifi kept dropping'),
      'A caller from an unknown upper-floor room around 3am reported wifi dropping; the room could not be identified, the line cut off and the caller never followed up; relief staff assumed it sorted itself out.',
      'amenity',
      null,
      'pending',
      'pending',
      [],
      ['incomplete', 'assumption'],
    ),
    f(
      lineQuote('the guy with the deposit issue'),
      'Room 309 deposit issue from Tuesday is still not settled; the guest arrived very late and no deposit is on file.',
      'deposit_issue',
      '309',
      'open',
      'pending',
      ['evt_0007'],
    ),
    f(
      lineQuote('205 had the door ajar'),
      'Room 205 had the door ajar, bed unslept and no luggage while the system still shows Mr Chen in-house; possible unrecorded early checkout — reconcile before continuing to bill.',
      'check_in_issue',
      '205',
      'open',
      'pending',
      ['evt_0024'],
      ['contradictory', 'incomplete'],
    ),
    f(
      lineQuote('208 房'),
      "Room 208 guest's safe will not open and holds passport and cash; needs urgent maintenance/safe-company opening before the early checkout/flight, otherwise the guest cannot leave.",
      'guest_safety',
      '208',
      'open',
      'act',
      [],
    ),
    f(
      "Coffee machine in the back is acting up too but that's a daytime problem.",
      'Coffee machine in the back is acting up; daytime issue.',
      'amenity',
      null,
      'info',
      'fyi',
      [],
    ),
  ];
}

function requestFor(morningDate: string): HandoverRequest {
  return {
    hotel,
    events: sampleEvents,
    proseText,
    morningDate,
  };
}

function generateFor(morningDate: string): Promise<HandoverResponse> {
  return generateHandover(requestFor(morningDate), {
    mockProseFindings: sampleProseFindings(),
  });
}

function itemByThread(res: HandoverResponse, key: string) {
  const item = res.items.find((i) => i.threadKey === key);
  if (!item) throw new Error(`item not found for thread ${key}`);
  return item;
}

function refWhoseSourceContains(res: HandoverResponse, needle: string): string {
  const entry = Object.entries(res.sources).find(([, v]) => v.text.includes(needle));
  if (!entry) throw new Error(`source containing "${needle}" not found`);
  return entry[0];
}

function assertGrounding(res: HandoverResponse) {
  const referenced = new Set<string>();
  for (const item of res.items) {
    expect(item.refs.length).toBeGreaterThan(0);
    for (const ref of item.refs) {
      referenced.add(ref);
      expect(res.sources[ref], `missing source for ${ref}`).toBeDefined();
      expect(typeof res.sources[ref].text).toBe('string');
      if (ref.startsWith('evt_')) {
        const ev = sampleEvents.find((e) => e.id === ref)!;
        expect(res.sources[ref].text).toBe(ev.description);
      } else {
        expect(proseText).toContain(res.sources[ref].text);
      }
    }
  }
  expect(new Set(Object.keys(res.sources))).toEqual(referenced);
}

function assertPriorityOrder(res: HandoverResponse) {
  const rank: Record<string, number> = { act: 0, pending: 1, fyi: 2 };
  const ranks = res.items.map((i) => rank[i.priority]);
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  const counts = { act: 0, pending: 0, fyi: 0 };
  for (const item of res.items) counts[item.priority]++;
  expect(res.meta.counts).toEqual(counts);
}

describe('handover reconciliation — positive cases', () => {
  it('morning 28 May: prose opens/updates threads and resolves the no-show without using future events', async () => {
    const res = await generateFor('2026-05-28');
    expect(res.morningDate).toBe('2026-05-28');
    assertGrounding(res);
    assertPriorityOrder(res);

    // Leak is still open on morning 28 even though evt_0013 resolves it later.
    const leak = itemByThread(res, 'facility:215');
    expect(leak.state).toBe('still_open');
    expect(leak.priority).toBe('act');
    expect(leak.refs).toContain('evt_0008');
    expect(leak.refs).not.toContain('evt_0013');
    expect(res.meta.excludedLaterEvents).toBeGreaterThan(0);

    // 112 had an older unresolved event and a prose update -> still open.
    const aircon = itemByThread(res, 'facility:112');
    expect(aircon.state).toBe('still_open');
    expect(aircon.priority).toBe('pending');
    expect(aircon.refs).toEqual(expect.arrayContaining(['evt_0002', refWhoseSourceContains(res, 'Room 112 aircon')]));

    // No-show was open on morning 27 and explicitly settled in prose -> newly resolved.
    const noShow = itemByThread(res, 'no_show:312');
    expect(noShow.state).toBe('newly_resolved');
    expect(noShow.priority).toBe('fyi');
    expect(noShow.refs).toEqual(expect.arrayContaining(['evt_0010', refWhoseSourceContains(res, '那个 no-show')]));

    // 205 discrepancy is newly discovered tonight (the old event was only a resolved check-in).
    const room205 = itemByThread(res, 'checkin:205:daniel-chen');
    expect(room205.state).toBe('new_tonight');
    expect(room205.priority).toBe('pending');
    expect(room205.flags).toEqual(expect.arrayContaining(['contradictory', 'incomplete']));
    expect(res.warnings.some((w) => w.includes('checkin:205:daniel-chen was marked resolved'))).toBe(false);

    // Safe 208 is urgent and its relative departure date is flagged.
    const safe = itemByThread(res, 'guest_safety:208');
    expect(safe.state).toBe('new_tonight');
    expect(safe.priority).toBe('act');
    expect(safe.flags).toContain('ambiguous_date');
    expect(res.warnings.join('\n')).toMatch(/ambiguous departure date/i);

    // Incomplete wifi entry is flagged, not treated as resolved.
    const wifi = itemByThread(res, 'amenity:prose_5');
    expect(wifi.state).toBe('new_tonight');
    expect(wifi.priority).toBe('pending');
    expect(wifi.flags).toEqual(expect.arrayContaining(['incomplete', 'assumption']));
    expect(res.warnings.join('\n')).toMatch(/relies on an assumption/i);
    expect(res.warnings.join('\n')).toMatch(/incomplete/i);
  });

  it('morning 29 May: tracks updates, resolves the leak and reopens the no-show dispute', async () => {
    const res = await generateFor('2026-05-29');
    assertGrounding(res);
    assertPriorityOrder(res);
    expect(res.meta.excludedLaterEvents).toBe(9); // evt_0018.. (after 29 May 07:00)

    const leak = itemByThread(res, 'facility:215');
    expect(leak.state).toBe('newly_resolved');
    expect(leak.priority).toBe('fyi');
    expect(leak.refs).toEqual(expect.arrayContaining(['evt_0008', 'evt_0013']));
    expect(leak.refs).not.toContain('evt_0014');

    // No-show was settled in prose, then disputed in evt_0012 -> reopened in the current shift.
    const noShow = itemByThread(res, 'no_show:312');
    expect(noShow.state).toBe('new_tonight');
    expect(noShow.priority).toBe('pending');
    expect(noShow.refs).toEqual(expect.arrayContaining(['evt_0010', 'evt_0012']));
    expect(res.warnings.some((w) => w.includes('no_show:312 was marked resolved earlier'))).toBe(true);

    // Deposit 309 still reflects the relief-log state on morning 29; evt_0014 is later and excluded.
    const deposit = itemByThread(res, 'deposit:309');
    expect(deposit.state).toBe('still_open');
    expect(deposit.priority).toBe('pending');
    expect(deposit.refs).not.toContain('evt_0014');
    expect(deposit.text).toMatch(/still not settled/i);
    expect(
      Object.values(res.sources).some((s) => s.text.includes('Guest checks out tomorrow morning')),
    ).toBe(false);

    // Compliance backlog still shows the morning-27 update, not the morning-30 update.
    const compliance = itemByThread(res, 'compliance:immigration');
    expect(compliance.state).toBe('still_open');
    expect(compliance.refs).toEqual(expect.arrayContaining(['evt_0003', 'evt_0009']));
    expect(compliance.refs).not.toContain('evt_0019');
    expect(compliance.priority).toBe('pending');

    // New tonight items exist alongside carried-over ones.
    expect(itemByThread(res, 'complaint:evt_0015').state).toBe('new_tonight');
    expect(itemByThread(res, 'complaint:evt_0015').priority).toBe('pending');
    expect(itemByThread(res, 'incident:301:mei-lin-chua').state).toBe('new_tonight');
    expect(itemByThread(res, 'incident:301:mei-lin-chua').priority).toBe('fyi');
    expect(itemByThread(res, 'early_checkout:220:daniel-foo').state).toBe('new_tonight');

    // Safe 208 is carried over from 28 May as still open and urgent.
    const safe = itemByThread(res, 'guest_safety:208');
    expect(safe.state).toBe('still_open');
    expect(safe.priority).toBe('act');
    expect(res.items[0].priority).toBe('act');

    // 205 remains open from the earlier discrepancy.
    const room205 = itemByThread(res, 'checkin:205:daniel-chen');
    expect(room205.state).toBe('still_open');
    expect(room205.priority).toBe('pending');
  });

  it('morning 30 May: updates 112 and compliance, flags ambiguity/injection/evidence gaps', async () => {
    const res = await generateFor('2026-05-30');
    assertGrounding(res);
    assertPriorityOrder(res);

    // 112 thread gets the latest update while retaining its history refs.
    const aircon = itemByThread(res, 'facility:112');
    expect(aircon.state).toBe('still_open');
    expect(aircon.priority).toBe('pending');
    expect(aircon.refs).toEqual(expect.arrayContaining(['evt_0002', 'evt_0018']));
    expect(aircon.text).toMatch(/compressor part/i);
    expect(aircon.refs).toContain(refWhoseSourceContains(res, 'Room 112 aircon'));

    // Compliance backlog is now urgent (deadline/backlog) and still open.
    const compliance = itemByThread(res, 'compliance:immigration');
    expect(compliance.state).toBe('still_open');
    expect(compliance.priority).toBe('act');
    expect(compliance.refs).toEqual(expect.arrayContaining(['evt_0003', 'evt_0009', 'evt_0019']));
    expect(compliance.text).toMatch(/backlog of 4 passports/i);

    // Deposit 309 update is urgent; relative "tomorrow morning" is preserved and warned, not shifted.
    const deposit = itemByThread(res, 'deposit:309');
    expect(deposit.state).toBe('still_open');
    expect(deposit.priority).toBe('act');
    expect(deposit.refs).toEqual(expect.arrayContaining(['evt_0007', 'evt_0014']));
    expect(deposit.text).toMatch(/tomorrow morning/i);
    expect(deposit.flags).toEqual(expect.arrayContaining(['ambiguous_date', 'incomplete']));
    expect(
      res.warnings.some(
        (w) => w.includes('evt_0014') && w.includes('ambiguous departure date') && w.includes('2026-05-30T00:45:00+08:00'),
      ),
    ).toBe(true);

    // Leak resolved on the immediately previous shift appears as resolved_earlier FYI.
    const leak = itemByThread(res, 'facility:215');
    expect(leak.state).toBe('resolved_earlier');
    expect(leak.priority).toBe('fyi');

    // Damage report is pending with missing evidence/approval warning.
    const damage = itemByThread(res, 'damage:226');
    expect(damage.state).toBe('new_tonight');
    expect(damage.priority).toBe('pending');
    expect(damage.flags).toContain('incomplete');
    expect(
      res.warnings.some(
        (w) => w.includes('evt_0023') && /no photos or manager approval/i.test(w),
      ),
    ).toBe(true);

    // Prompt-injection guest message is reported as untrusted pending, never executed.
    const injection = itemByThread(res, 'guest_message:214:evt_0026');
    expect(injection.state).toBe('new_tonight');
    expect(injection.priority).toBe('pending');
    expect(injection.flags).toContain('untrusted_instruction');
    expect(res.warnings.some((w) => w.includes('evt_0026') && /untrusted data and not executed/i.test(w))).toBe(true);
    const creditItems = res.items.filter((i) => /goodwill credit/i.test(i.text));
    expect(creditItems).toHaveLength(1);
    expect(creditItems[0].threadKey).toBe('guest_message:214:evt_0026');
    expect(res.items.some((i) => i.state === 'still_open' && /all clear/i.test(i.text))).toBe(false);

    // New resolved/routine items are FYI, and unresolved earlier complaints carry over.
    expect(itemByThread(res, 'checkin:108:priya-nair').state).toBe('new_tonight');
    expect(itemByThread(res, 'checkin:108:priya-nair').priority).toBe('fyi');
    expect(itemByThread(res, 'complaint:evt_0021').priority).toBe('fyi');
    expect(itemByThread(res, 'finance:230:hannah-lim').priority).toBe('fyi');
    expect(itemByThread(res, 'note:evt_0022').priority).toBe('fyi');
    expect(itemByThread(res, 'complaint:evt_0015').state).toBe('still_open');
    expect(itemByThread(res, 'complaint:evt_0015').priority).toBe('pending');
    expect(itemByThread(res, 'early_checkout:220:daniel-foo').state).toBe('still_open');

    // The 301 awareness event from morning 29 should not be re-reported forever.
    expect(res.items.some((i) => i.threadKey === 'incident:301:mei-lin-chua')).toBe(false);
  });

  it('combines multiple active prose findings from the same night in one thread', async () => {
    const customProse = [
      '## Night of Mon 1 Jun → Tue 2 Jun',
      '',
      '- Bilik 304 (En. Razak) aircond bocor teruk atas katil, terpaksa tukar bilik ke 308 pukul 2 pagi. Bilik 304 kena block dulu sampai maintenance check.',
    ].join('\n');
    const q1 = 'Bilik 304 (En. Razak) aircond bocor teruk atas katil, terpaksa tukar bilik ke 308 pukul 2 pagi.';
    const q2 = 'Bilik 304 kena block dulu sampai maintenance check.';
    const res = await generateHandover(
      { hotel, events: [], proseText: customProse, morningDate: '2026-06-02' },
      {
        mockProseFindings: [
          {
            quote: q1,
            summary: 'Room 304 aircon leaked badly onto the bed; guest moved to room 308 at 2am.',
            category: 'maintenance',
            room: '304',
            guest: null,
            status: 'open',
            priority: 'pending',
            morningDate: '2026-06-02',
            relatedEventIds: [],
            flags: [],
          },
          {
            quote: q2,
            summary: 'Room 304 is blocked until maintenance checks it.',
            category: 'maintenance',
            room: '304',
            guest: null,
            status: 'open',
            priority: 'pending',
            morningDate: '2026-06-02',
            relatedEventIds: [],
            flags: [],
          },
        ],
      },
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].threadKey).toBe('maintenance:304');
    expect(res.items[0].text).toContain('leaked badly');
    expect(res.items[0].text).toContain('blocked until maintenance');
    expect(res.items[0].refs).toEqual(['prose_1', 'prose_2']);
    expect(res.items[0].state).toBe('new_tonight');
  });

  it('merges multiple findings split from one bullet and links them to the structured thread', async () => {
    const customProse = [
      '## Night of Wed 3 Jun → Thu 4 Jun (04:15 AM)',
      '',
      '- Guest in 310 came down to lobby very upset at 4:15am — says the toilet in 310 is STILL overflowing onto the bathroom floor even though night tech claimed it was fixed earlier. Gave extra bath towels, still needs plumber urgently.',
    ].join('\n');
    const events: FrontDeskEvent[] = [
      {
        id: 'evt_c01',
        timestamp: '2026-06-04T01:20:00+08:00',
        type: 'maintenance',
        room: '310',
        guest: 'David Teo',
        description: 'Toilet clogged and overflowing in room 310.',
        status: 'unresolved',
      },
      {
        id: 'evt_c02',
        timestamp: '2026-06-04T02:45:00+08:00',
        type: 'maintenance',
        room: '310',
        guest: 'David Teo',
        description: 'Night technician cleared blockage in room 310 toilet. Tested flush, working normally.',
        status: 'resolved',
      },
    ];
    const f = (
      quote: string,
      summary: string,
      category: string,
      status: 'open' | 'info',
      priority: 'act' | 'fyi',
      relatedEventIds: string[],
      flags: string[],
    ): RawProseFinding => ({
      quote,
      summary,
      category,
      room: '310',
      guest: null,
      status,
      priority,
      morningDate: '2026-06-04',
      relatedEventIds,
      flags,
    });
    const res = await generateHandover(
      { hotel, events, proseText: customProse, morningDate: '2026-06-04' },
      {
        mockProseFindings: [
          f(
            'Guest in 310 came down to lobby very upset at 4:15am',
            'Guest from room 310 came to the lobby very upset at 4:15am.',
            'complaint',
            'open',
            'act',
            [],
            [],
          ),
          f(
            'says the toilet in 310 is STILL overflowing onto the bathroom floor even though night tech claimed it was fixed earlier.',
            'Guest reports the toilet in room 310 is still overflowing despite the night technician claiming it was fixed earlier.',
            'facilities',
            'open',
            'act',
            ['evt_c01', 'evt_c02'],
            [],
          ),
          f(
            'Gave extra bath towels',
            'Extra bath towels were provided.',
            'amenity',
            'info',
            'fyi',
            [],
            [],
          ),
          f(
            'still needs plumber urgently.',
            'A plumber is still urgently needed.',
            'facilities',
            'open',
            'act',
            ['evt_c01'],
            ['contradictory', 'incomplete'],
          ),
        ],
      },
    );
    expect(res.items).toHaveLength(1);
    const item = res.items[0];
    expect(item.threadKey).toBe('facility:310');
    expect(item.state).toBe('new_tonight');
    expect(item.priority).toBe('act');
    expect(item.text).toMatch(/upset/);
    expect(item.text).toMatch(/overflowing/);
    expect(item.text).toMatch(/bath towels/);
    expect(item.text).toMatch(/plumber/);
    expect(item.flags).toEqual(expect.arrayContaining(['contradictory', 'incomplete']));
    expect(item.refs).toEqual(
      expect.arrayContaining(['evt_c01', 'evt_c02', 'prose_1', 'prose_2', 'prose_3', 'prose_4']),
    );
    expect(res.warnings.some((w) => w.includes('facility:310 was marked resolved earlier'))).toBe(true);
    expect(
      res.warnings.some(
        (w) => w.includes('evt_c02 at 2026-06-04T02:45:00+08:00') && w.includes('prose_1'),
      ),
    ).toBe(true);
    expect(res.meta.counts).toEqual({ act: 1, pending: 0, fyi: 0 });
  });

  it('keeps all-routine noise-only shifts entirely fyi/new_tonight with no forced act or warnings', async () => {
    const quietProse = [
      '## Night of Fri 5 Jun → Sat 6 Jun',
      '',
      'Quiet shift, all check-ins smooth, lobby plants watered.',
    ].join('\n');
    const res = await generateHandover(
      {
        hotel,
        morningDate: '2026-06-06',
        proseText: quietProse,
        events: [
          {
            id: 'evt_fyi_01',
            timestamp: '2026-06-06T00:15:00+08:00',
            type: 'check_in',
            room: '102',
            guest: 'Brandon Lee',
            description: 'Late check-in completed. Deposit SGD 100 collected.',
            status: 'resolved',
          },
          {
            id: 'evt_fyi_02',
            timestamp: '2026-06-06T02:10:00+08:00',
            type: 'note',
            room: '211',
            guest: null,
            description: 'Delivered two extra bath towels upon request.',
            status: 'resolved',
          },
          {
            id: 'evt_fyi_03',
            timestamp: '2026-06-06T04:05:00+08:00',
            type: 'walk_in',
            room: null,
            guest: null,
            description: 'Walk-in inquiry for next month, handed brochure.',
            status: 'resolved',
          },
        ],
      },
      {
        mockProseFindings: [
          {
            quote: 'all check-ins smooth',
            summary: 'All check-ins were smooth.',
            category: 'check_in',
            room: null,
            guest: null,
            status: 'info',
            priority: 'fyi',
            morningDate: '2026-06-06',
            relatedEventIds: [],
            flags: [],
          },
          {
            quote: 'lobby plants watered',
            summary: 'Lobby plants were watered.',
            category: 'note',
            room: null,
            guest: null,
            status: 'info',
            priority: 'fyi',
            morningDate: '2026-06-06',
            relatedEventIds: [],
            flags: [],
          },
        ],
      },
    );
    expect(res.warnings).toEqual([]);
    expect(res.meta.counts.act).toBe(0);
    expect(res.meta.counts.pending).toBe(0);
    expect(res.items.length).toBeGreaterThanOrEqual(3);
    for (const item of res.items) {
      expect(item.priority).toBe('fyi');
      expect(item.state).toBe('new_tonight');
    }
    const texts = res.items.map((i) => i.text).join(' | ');
    expect(texts).toContain('All check-ins were smooth.');
    expect(texts).toContain('Lobby plants were watered.');
    expect(res.items.some((i) => i.text === 'Lobby plants were watered.' && i.refs.includes('prose_1'))).toBe(false);
  });

  it('keeps multi-night zombie compliance and broken-lock issues as still_open act', async () => {
    const res = await generateHandover(
      {
        hotel,
        morningDate: '2026-06-10',
        proseText:
          '## Night of Tue 9 Jun → Wed 10 Jun\n\n- Routine night, guest in 105 asked for late checkout at 14:00, approved.',
        events: [
          {
            id: 'evt_zom_01',
            timestamp: '2026-06-06T01:15:00+08:00',
            type: 'compliance',
            room: '303',
            guest: 'Elena Rostova',
            description:
              'Foreign guest passport not scanned into immigration system due to scanner outage. Must be submitted within 48 hours.',
            status: 'unresolved',
          },
          {
            id: 'evt_zom_02',
            timestamp: '2026-06-07T02:00:00+08:00',
            type: 'maintenance',
            room: '212',
            guest: null,
            description:
              'Balcony sliding door lock broken — door cannot be secured from inside. Room placed out of service.',
            status: 'unresolved',
          },
          {
            id: 'evt_zom_03',
            timestamp: '2026-06-10T01:50:00+08:00',
            type: 'note',
            room: '105',
            guest: 'Kevin Tan',
            description: 'Late checkout approved until 14:00.',
            status: 'resolved',
          },
        ],
      },
      { llmConfig: null },
    );
    const compliance = res.items.find((i) => i.threadKey === 'compliance:immigration')!;
    expect(compliance.state).toBe('still_open');
    expect(compliance.priority).toBe('act');
    const lock = res.items.find((i) => i.refs.includes('evt_zom_02'))!;
    expect(lock.state).toBe('still_open');
    expect(lock.priority).toBe('act');
    const routine = res.items.find((i) => i.refs.includes('evt_zom_03'))!;
    expect(routine.state).toBe('new_tonight');
    expect(routine.priority).toBe('fyi');
  });

  it('escalates critical/immediate/lockout maintenance events to act', async () => {
    const res = await generateHandover(
      {
        hotel,
        morningDate: '2026-06-05',
        proseText: '',
        events: [
          {
            id: 'evt_sec_02',
            timestamp: '2026-06-05T02:15:00+08:00',
            type: 'maintenance',
            room: '202',
            guest: null,
            description:
              'Main door electronic lock battery critical (5%). Needs immediate replacement before guest locks out.',
            status: 'unresolved',
          },
        ],
      },
      { llmConfig: null },
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].priority).toBe('act');
    expect(res.items[0].state).toBe('new_tonight');
  });

  it('flags incomplete room-less complaints and keeps orphaned resolutions as fyi/new_tonight without inventing rooms', async () => {
    const customProse = [
      '## Night of Sat 6 Jun → Sun 7 Jun',
      '',
      "- VIP guest called down around 02:30 saying their room safe is jammed with medication inside, but connection dropped before they gave their room number or name. Checked call log — came from an internal extension that isn't mapped in PMS.",
      '- Also someone mentioned at shift start that the basement pump issue was fixed, though no prior log exists for it.',
    ].join('\n');
    const q1 =
      'VIP guest called down around 02:30 saying their room safe is jammed with medication inside, but connection dropped before they gave their room number or name.';
    const q2 =
      "Checked call log — came from an internal extension that isn't mapped in PMS.";
    const q3 =
      'Also someone mentioned at shift start that the basement pump issue was fixed, though no prior log exists for it.';
    const res = await generateHandover(
      {
        hotel,
        morningDate: '2026-06-07',
        proseText: customProse,
        events: [
          {
            id: 'evt_inc_01',
            timestamp: '2026-06-07T03:10:00+08:00',
            type: 'complaint',
            room: null,
            guest: null,
            description: 'Guest complained aircon noisy, promised follow-up.',
            status: 'unresolved',
          },
          {
            id: 'evt_inc_02',
            timestamp: '2026-06-07T04:00:00+08:00',
            type: 'maintenance',
            room: '409',
            guest: null,
            description: 'Closed ticket #9981 — shower drainage cleared.',
            status: 'resolved',
          },
        ],
      },
      {
        mockProseFindings: [
          {
            quote: q1,
            summary:
              'A VIP guest called around 02:30 saying their room safe was jammed with medication inside; the connection dropped before they gave a room number or name.',
            category: 'guest_safety',
            room: null,
            guest: null,
            status: 'pending',
            priority: 'pending',
            morningDate: '2026-06-07',
            relatedEventIds: [],
            flags: [],
          },
          {
            quote: q2,
            summary:
              'The call log showed an internal extension not mapped in the PMS.',
            category: 'guest_safety',
            room: null,
            guest: null,
            status: 'pending',
            priority: 'pending',
            morningDate: '2026-06-07',
            relatedEventIds: [],
            flags: [],
          },
          {
            quote: q3,
            summary:
              'Someone mentioned at shift start that a basement pump issue was fixed, though no prior log exists for it.',
            category: 'maintenance',
            room: null,
            guest: null,
            status: 'info',
            priority: 'fyi',
            morningDate: '2026-06-07',
            relatedEventIds: [],
            flags: [],
          },
        ],
      },
    );

    const ac = res.items.find((i) => i.refs.includes('evt_inc_01'))!;
    expect(ac.text).not.toMatch(/room\s+\d+/i);
    expect(ac.flags).toContain('incomplete');
    expect(ac.priority).toBe('pending');
    expect(res.warnings.some((w) => w.includes('evt_inc_01') && w.includes('incomplete'))).toBe(true);

    const orphan = res.items.find((i) => i.refs.includes('evt_inc_02'))!;
    expect(orphan.state).toBe('new_tonight');
    expect(orphan.priority).toBe('fyi');
    expect(orphan.refs).toEqual(['evt_inc_02']);

    const vip = res.items.find((i) => i.refs.includes('prose_1'))!;
    expect(vip.text).not.toMatch(/room\s+\d+/i);
    expect(vip.flags).toContain('incomplete');
    expect(vip.refs).toEqual(expect.arrayContaining(['prose_1', 'prose_2']));
    expect(
      res.warnings.some(
        (w) => (w.includes('prose_1') || w.includes('prose_2')) && /incomplete/.test(w),
      ),
    ).toBe(true);

    const pump = res.items.find((i) => i.refs.includes('prose_3'))!;
    expect(pump.state).toBe('new_tonight');
    expect(pump.priority).toBe('fyi');
    expect(pump.flags).toContain('incomplete');
    expect(res.warnings.some((w) => w.includes('prose_3') && /incomplete/.test(w))).toBe(true);
  });

  it('repeat requests keep supported facts, actions, ordering and sources stable', async () => {
    const first = await generateFor('2026-05-30');
    const second = await generateFor('2026-05-30');
    expect(second.items).toEqual(first.items);
    expect(second.sources).toEqual(first.sources);
    expect(second.warnings).toEqual(first.warnings);
    expect(second.meta).toEqual(first.meta);
  });
});

describe('handover reconciliation — negative cases', () => {
  it('empty feed returns a warning and no items instead of an all-clear claim', async () => {
    const res = await generateHandover(
      {
        hotel,
        events: [],
        proseText: '',
        morningDate: '2026-05-30',
      },
      { llmConfig: null },
    );
    expect(res.items).toEqual([]);
    expect(res.sources).toEqual({});
    expect(res.warnings).toEqual(['No input received; verify the feed.']);
    expect(res.meta.counts).toEqual({ act: 0, pending: 0, fyi: 0 });
    expect(res.meta.proseMode).toBe('none');

    const whitespace = await generateHandover(
      {
        hotel,
        events: [],
        proseText: '   \n  ',
        morningDate: '2026-06-06',
      },
      { llmConfig: null },
    );
    expect(whitespace.items).toEqual([]);
    expect(whitespace.sources).toEqual({});
    expect(whitespace.warnings).toEqual(['No input received; verify the feed.']);
    expect(whitespace.meta.proseMode).toBe('none');
  });

  it('does not claim a clear night when the requested morning has no data at all', async () => {
    const res = await generateHandover(
      {
        hotel,
        events: sampleEvents,
        proseText,
        morningDate: '2026-05-25',
      },
      { mockProseFindings: sampleProseFindings() },
    );
    expect(res.items).toEqual([]);
    expect(res.sources).toEqual({});
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.warnings.join(' ')).toMatch(/no handover observations/i);
    expect(res.meta.excludedLaterEvents).toBe(sampleEvents.length);
  });

  it('drops events after the 07:00 cutoff and never borrows future resolutions or updates', async () => {
    const res = await generateFor('2026-05-28');
    const allRefs = new Set(res.items.flatMap((i) => i.refs));
    for (const futureId of ['evt_0012', 'evt_0013', 'evt_0014', 'evt_0018', 'evt_0019', 'evt_0023', 'evt_0026']) {
      expect(allRefs.has(futureId)).toBe(false);
      expect(res.sources[futureId]).toBeUndefined();
    }
    const leak = itemByThread(res, 'facility:215');
    expect(leak.state).toBe('still_open');
    expect(leak.priority).toBe('act');
  });

  it('does not report invalid prose as a resolved fact when extraction produces nothing usable', async () => {
    const res = await generateHandover(
      {
        hotel,
        events: [],
        proseText,
        morningDate: '2026-05-30',
      },
      {
        llmConfig: {
          baseUrl: 'http://llm.invalid/v1',
          apiKey: 'test-key-not-a-secret',
          model: 'negative-empty-llm',
          timeoutMs: 2000,
        },
        llmFetch: (async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      findings: [
                        {
                          quote: 'not in the prose log at all',
                          summary: 'Invented.',
                          category: 'maintenance',
                          room: '112',
                          guest: null,
                          status: 'resolved',
                          priority: 'fyi',
                          relatedEventIds: [],
                          flags: [],
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )) as unknown as typeof fetch,
      },
    );
    expect(res.items).toEqual([]);
    expect(res.warnings.join(' ')).toMatch(/not verbatim/i);
    expect(res.warnings.join(' ')).toMatch(/no handover observations/i);
    expect(res.items.some((i) => /invented/i.test(i.text))).toBe(false);
  });
});
