export type Priority = 'act' | 'pending' | 'fyi';

export type HandoverState =
  | 'still_open'
  | 'newly_resolved'
  | 'new_tonight'
  | 'resolved_earlier';

export interface Hotel {
  id: string;
  name: string;
  timezone: string;
  rooms?: number;
}

export interface FrontDeskEvent {
  id: string;
  timestamp: string;
  type: string;
  room: string | null;
  guest: string | null;
  description: string;
  status: string;
}

export interface SampleData {
  hotel: Hotel;
  events: FrontDeskEvent[];
  proseText: string;
  mornings: string[];
}

export interface HandoverItem {
  text: string;
  priority: Priority;
  state: HandoverState;
  refs: string[];
  threadKey?: string;
  firstSeen?: string;
  lastUpdated?: string;
  flags?: string[];
}

export interface HandoverResponse {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, { text: string }>;
  warnings: string[];
}
