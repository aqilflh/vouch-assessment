export type Priority = 'act' | 'pending' | 'fyi';

export type HandoverState =
  | 'still_open'
  | 'newly_resolved'
  | 'new_tonight'
  | 'resolved_earlier';

export type ObservationStatus = 'open' | 'resolved' | 'pending' | 'info';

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

export interface HandoverRequest {
  hotel: Hotel;
  events: FrontDeskEvent[];
  proseText: string;
  morningDate: string;
}

export interface HandoverItem {
  text: string;
  priority: Priority;
  state: HandoverState;
  refs: string[];
  // Additional fields are allowed by the brief and help the UI/logs.
  threadKey: string;
  firstSeen: string;
  lastUpdated: string;
  flags?: string[];
}

export interface HandoverResponse {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, { text: string }>;
  warnings: string[];
  meta: {
    hotelId: string;
    hotelName: string;
    timezone: string;
    shiftStart: string;
    cutoff: string;
    excludedLaterEvents: number;
    proseMode: 'none' | 'llm' | 'fallback' | 'mock';
    counts: Record<Priority, number>;
  };
}
