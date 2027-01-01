import type { FrontDeskEvent } from './types.js';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'was',
  'were', 'been', 'still', 'room', 'guest', 'about', 'into', 'they', 'them',
  'then', 'than', 'will', 'would', 'could', 'should', 'have', 'not', 'but',
  'his', 'her', 'its', 'are', 'you', 'your', 'our', 'all', 'any', 'can',
  'did', 'does', 'out', 'off', 'over', 'under', 'near', 'left', 'right',
  'one', 'two', 'three', 'four', 'five', 'nights', 'night', 'morning',
]);

export function extractRoomHint(text: string): string | null {
  const explicit = /(?:room|rm\.?|#)\s*([0-9]{2,4})\b/i.exec(text);
  if (explicit) return explicit[1];
  const re = /\b(\d{3})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 6), m.index).toLowerCase();
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 2);
    if (/(sgd|usd|myr|idr|rm|eur|gbp|\$|€|£|¥)\s*$/i.test(before)) continue;
    if (/%/.test(after)) continue;
    return m[1];
  }
  return null;
}

export function effectiveRoom(event: FrontDeskEvent): string | null {
  if (event.room && event.room.trim()) return event.room.trim();
  return extractRoomHint(event.description);
}

export function slug(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function threadKeyForEvent(event: FrontDeskEvent): string {
  const type = event.type.toLowerCase();
  const room = effectiveRoom(event) ?? 'unknown';
  const guest = slug(event.guest);
  const desc = event.description.toLowerCase();
  const id = event.id.toLowerCase();

  if (type === 'maintenance' || type === 'facilities') {
    return room === 'unknown' ? `${type}:${id}` : `facility:${room}`;
  }
  if (type === 'compliance') {
    return 'compliance:immigration';
  }
  if (type === 'deposit_issue') {
    return `deposit:${room}`;
  }
  if (type === 'no_show') {
    return `no_show:${room}`;
  }
  if (type === 'check_in_issue') {
    return `checkin_issue:${room}`;
  }
  if (type === 'finance_note') {
    if (/no[-\s]?show|no show/.test(desc)) return `no_show:${room}`;
    return guest ? `finance:${room}:${guest}` : `finance:${room}:${id}`;
  }
  if (type === 'check_in') {
    return guest ? `checkin:${room}:${guest}` : `checkin:${room}:${id}`;
  }
  if (type === 'complaint') {
    return `complaint:${id}`;
  }
  if (type === 'incident') {
    return guest ? `incident:${room}:${guest}` : `incident:${room}:${id}`;
  }
  if (type === 'early_checkout_request') {
    return guest ? `early_checkout:${room}:${guest}` : `early_checkout:${room}:${id}`;
  }
  if (type === 'damage_report') {
    return `damage:${room}`;
  }
  if (type === 'guest_message') {
    return `guest_message:${room}:${id}`;
  }
  if (type === 'note') {
    return `note:${id}`;
  }
  if (type === 'lost_keycard' || type === 'walk_in') {
    return `event:${id}`;
  }
  if (type === 'guest_safety' || type === 'safety') {
    return room === 'unknown' ? `${type}:${id}` : `guest_safety:${room}`;
  }
  return `${type}:${room}:${id}`;
}

export function inferCategoryFromQuote(quote: string): string | null {
  const q = quote.toLowerCase();
  if (/保险箱|\bsafe\b/.test(q) && /passport|cash|lock|open|open|打不开|密码|现金|护照/.test(q)) {
    return 'guest_safety';
  }
  if (/aircon|air con|compressor/.test(q)) return 'maintenance';
  if (/leak|wet floor|\bbucket\b|carpet/.test(q)) return 'facilities';
  if (/no-?show|guaranteed booking/.test(q)) return 'no_show';
  if (/passport|scanner|immigration/.test(q)) return 'compliance';
  if (/keycard|key card/.test(q)) return 'lost_keycard';
  if (/wifi|wi-fi/.test(q)) return 'amenity';
  if (/coffee machine/.test(q)) return 'amenity';
  if (/breakfast|kitchen/.test(q)) return 'complaint';
  if (/unwell|medication|ambulance/.test(q)) return 'incident';
  if (/door ajar|bed (?:clearly )?not slept|in-?house/.test(q) && /\b\d{3}\b/.test(q)) {
    return 'check_in_issue';
  }
  if (
    /deposit/.test(q) &&
    /deposit (?:issue|not|unpaid|refund|declined)|no deposit|deposit.*(?:still|missing|outstanding|unsettled|never)|押金/.test(q)
  ) {
    return 'deposit_issue';
  }
  if (/early checkout|leaving \d|refund|invoice/.test(q)) return 'early_checkout_request';
  if (/late check-?in|checked in/.test(q)) return 'check_in';
  return null;
}

export function isPlausibleRelatedEvent(
  quote: string,
  category: string,
  room: string | null,
  event: FrontDeskEvent,
): boolean {
  const evRoom = effectiveRoom(event);
  if (room && evRoom && room !== evRoom) return false;
  const roomMatch = Boolean(room && evRoom && room === evRoom);
  const familyMatch = categoryFamilyMatch(category, event.type);
  const quoteTokens = significantTokens(quote);
  const evTokens = significantTokens(`${event.type} ${event.description}`);
  const keywordOverlap = overlap(quoteTokens, evTokens);
  const descLower = event.description.toLowerCase();
  const quoteLower = quote.toLowerCase();
  const strongTopic =
    (/aircon|air con|compressor/.test(quoteLower) &&
      /aircon|air con|compressor/.test(descLower)) ||
    (/leak|wet floor|carpet/.test(quoteLower) && /leak|wet floor/.test(descLower)) ||
    (/no-?show|guaranteed booking/.test(quoteLower) &&
      /no-?show|guaranteed booking/.test(descLower)) ||
    (/deposit/.test(quoteLower) && /deposit/.test(descLower)) ||
    (/passport|scanner|immigration/.test(quoteLower) &&
      /passport|scanner|immigration/.test(descLower));
  const topicMatch = keywordOverlap > 0 || strongTopic;
  if (roomMatch) return familyMatch || topicMatch;
  return familyMatch && topicMatch;
}

export function categoryFamilyMatch(
  proseCategory: string,
  eventType: string,
): boolean {
  const p = proseCategory.toLowerCase();
  const e = eventType.toLowerCase();
  if (p === e) return true;
  const families: Record<string, string[]> = {
    maintenance: ['maintenance', 'facilities'],
    facilities: ['maintenance', 'facilities'],
    compliance: ['compliance'],
    deposit_issue: ['deposit_issue', 'finance_note'],
    finance: ['finance_note', 'deposit_issue'],
    no_show: ['no_show', 'finance_note'],
    check_in: ['check_in', 'check_in_issue'],
    check_in_issue: ['check_in', 'check_in_issue'],
    complaint: ['complaint'],
    incident: ['incident'],
    guest_safety: ['guest_safety', 'safety', 'incident'],
    early_checkout_request: ['early_checkout_request'],
    damage_report: ['damage_report'],
    guest_message: ['guest_message'],
    amenity: ['amenity', 'note'],
    note: ['note', 'guest_message'],
  };
  return (families[p] ?? []).includes(e);
}

function significantTokens(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !STOPWORDS.has(t));
  return new Set(tokens);
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

export function suggestRelatedEvents(
  quote: string,
  category: string,
  room: string | null,
  events: FrontDeskEvent[],
): string[] {
  const quoteTokens = significantTokens(quote);
  const candidates: Array<{ event: FrontDeskEvent; score: number; key: string }> = [];

  for (const event of events) {
    const evRoom = effectiveRoom(event);
    const roomMatch = Boolean(room && evRoom && room === evRoom);
    const familyMatch = categoryFamilyMatch(category, event.type);
    const evTokens = significantTokens(`${event.type} ${event.description}`);
    const keywordOverlap = overlap(quoteTokens, evTokens);
    const descLower = event.description.toLowerCase();
    const strongTopic =
      /aircon|air con|compressor/.test(quote.toLowerCase()) &&
      /aircon|air con|compressor/.test(descLower)
        ? 1
        : /leak|wet floor|carpet/.test(quote.toLowerCase()) &&
            /leak|wet floor/.test(descLower)
          ? 1
          : /no-?show|guaranteed booking/.test(quote.toLowerCase()) &&
              /no-?show|guaranteed booking/.test(descLower)
            ? 1
            : /deposit/.test(quote.toLowerCase()) && /deposit/.test(descLower)
              ? 1
              : /passport|scanner|immigration/.test(quote.toLowerCase()) &&
                  /passport|scanner|immigration/.test(descLower)
                ? 1
                : /in-?house|checked in|check-?in/.test(quote.toLowerCase()) &&
                    /in-?house|checked in|check-?in/.test(descLower) &&
                    roomMatch
                  ? 1
                  : 0;

    let score = 0;
    if (room && evRoom && room !== evRoom) continue;
    if (roomMatch) score += 5;
    if (familyMatch) score += 3;
    score += keywordOverlap * 2;
    score += strongTopic * 2;
    if (score >= 5 && (familyMatch || keywordOverlap > 0 || strongTopic > 0)) {
      candidates.push({
        event,
        score,
        key: threadKeyForEvent(event),
      });
    }
  }

  if (candidates.length === 0) return [];
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return candidates
    .filter((c) => c.key === best.key && c.score >= Math.max(5, best.score - 4))
    .map((c) => c.event.id);
}
