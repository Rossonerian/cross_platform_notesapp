export type NoteKind = 'daily' | 'card' | 'note';

export interface NoteMeta {
  id: string;
  kind: NoteKind;
  dailyDate?: string;
  title: string;
  excerpt: string;
  tags: string[];
  links: string[];
  pinned: boolean;
  archived: boolean;
  accentColor?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SyncDelta {
  seq?: number;
  clientUpdateId: string;
  noteId: string;
  clientId: string;
  payloadB64: string;
  encrypted: boolean;
  isSnapshot?: boolean;
  compactUpToSeq?: number;
  createdAt: string;
}

export interface NoteRegistryEntry {
  id: string;
  kind: NoteKind;
  dailyDate?: string;
  deletedAt: string | null;
  plainIndex?: {
    title: string;
    tags: string[];
    pinned: boolean;
    archived: boolean;
  };
}

export interface SyncAdapter {
  readonly name: string;
  readonly maxPushBytes?: number;
  pull(sinceSeq: number): Promise<{
    updates: SyncDelta[];
    registry: NoteRegistryEntry[];
    latestSeq: number;
  }>;
  push(
    updates: SyncDelta[],
    registry: NoteRegistryEntry[],
  ): Promise<{
    ackIds: string[];
    latestSeq: number;
    rejected?: Array<{ noteId: string; reason: string }>;
  }>;
  healthCheck(): Promise<{ ok: boolean; latencyMs: number; message?: string }>;
}

export interface CaptureItem {
  id: string;
  text: string;
  capturedAt: string;
  source: string;
}

export interface Task {
  line: number;
  from: number;
  to: number;
  indent: number;
  checked: boolean;
  text: string;
  raw: string;
}

export interface VaultFile {
  path: string;
  content: string;
}
