/** Small structural ports: the core remains independent of Cloudflare globals. */
import type { HubConnectionState } from '../src/hub';

export interface ObjectStorage {
  transaction?<T>(operation: (storage: ObjectStorage) => Promise<T>): Promise<T>;
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string | string[]): Promise<unknown>;
  list<T>(options: { prefix: string; start?: string; startAfter?: string; end?: string; limit?: number; reverse?: boolean }): Promise<Map<string, T>>;
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface EdgeSocket {
  readyState: number;
  send(value: string | ArrayBuffer): void;
  close(code: number, reason: string): void;
  serializeAttachment(value: SocketAttachment): void;
  deserializeAttachment(): SocketAttachment | null;
}

export interface SocketAttachment {
  credentialHash?: string;
  connection: HubConnectionState;
}

export interface ObjectContext {
  storage: ObjectStorage;
  blockConcurrencyWhile<T>(operation: () => Promise<T>): Promise<T>;
  getWebSockets(): EdgeSocket[];
  acceptWebSocket(socket: EdgeSocket): void;
  waitUntil(promise: Promise<unknown>): void;
}

export interface RelayEnvironment {
  UMEDA_WORK?: RelayEnvironment['UMEDA_RELAY'];
  UMEDA_VAULT?: import('./vault').VaultBucket;
  /** Optional dedicated R2 bucket for public blog snapshots; falls back to UMEDA_VAULT under `public-blog/`. */
  UMEDA_BLOG_PUBLIC?: import('./vault').VaultBucket;
  /** Optional shared read token protecting `/api/blog/public/*` for server-side fetches from personalsite. */
  UMEDA_BLOG_PUBLIC_TOKEN?: string;
  /** Public personal blog site origin (e.g. https://asong.one) for server-side revalidate & preview links. */
  UMEDA_BLOG_SITE_URL?: string;
  /** Cloudflare Worker Secret matching personalsite's BLOG_REVALIDATE_SECRET (never exposed to clients). */
  UMEDA_BLOG_REVALIDATE_SECRET?: string;
  /** Cloudflare Worker Secret matching personalsite's BLOG_PREVIEW_SECRET (never exposed to clients). */
  UMEDA_BLOG_PREVIEW_SECRET?: string;
  /** Volcengine TOS public bucket configuration (non-secret vars). */
  UMEDA_TOS_ENDPOINT?: string;
  UMEDA_TOS_REGION?: string;
  UMEDA_TOS_BUCKET?: string;
  UMEDA_TOS_PUBLIC_BASE_URL?: string;
  /** Volcengine TOS credentials stored exclusively as Cloudflare Worker Secrets. */
  UMEDA_TOS_ACCESS_KEY?: string;
  UMEDA_TOS_SECRET_KEY?: string;
  UMEDA_RELAY: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
  /** Owner public key only. No private key or LLM credential is deployed. */
  UMEDA_OWNER_PUBLIC_KEY?: string;
  /** Explicit personal deployment choice: no client authentication or pairing. */
  UMEDA_AUTH_MODE?: 'none';
  /**
   * Optional Cloudflare Worker Secret guarding private routes (`/api/device-link/*`
   * except HMAC-signed `/relay/blob/*`, `/api/vaults/*`, `/api/work/*`) when
   * `UMEDA_AUTH_MODE === 'none'`. Unset preserves full backward compatibility.
   */
  UMEDA_RELAY_SECRET?: string;
}

declare global {
  var WebSocketPair: { new(): { 0: EdgeSocket; 1: EdgeSocket } };
}
