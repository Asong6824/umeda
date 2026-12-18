import type { WorkbenchHost } from './library/ports';
export type { HttpReply, WorkbenchHost } from './library/ports';
export { uniqueId } from './library/ports';
import { uniqueId } from './library/ports';
declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(value: string): void };
    umedaWorkbenchClose?: () => Promise<void>;
    umedaWorkbenchReply?: (reply: { id: string; result?: unknown; error?: string }) => void;
    __UMEDA_BOOT__?: {
      platform: 'mobile' | 'desktop';
      theme: 'light' | 'dark';
      locale: string;
      hostLibrary?: boolean;
      screen?: 'dashboard' | 'bookshelf';
      initialInbox?: boolean;
      /** Mobile adaptive size class and geometry tier injected by WorkbenchScreen. */
      mobileLayout?: 'compact' | 'regular';
      mobileLayoutTier?: 'phone' | 'pad-portrait' | 'pad-wide';
      /** Mobile supplies its resolved semantic colors so the embedded view follows the RN theme. */
      colors?: Record<string, string>;
    };
    __UMEDA_PREVIEW_HOST__?: WorkbenchHost;
  }
}
export function createHost(): WorkbenchHost {
  if (window.__UMEDA_PREVIEW_HOST__) return window.__UMEDA_PREVIEW_HOST__;
  const bridge = window.ReactNativeWebView;
  if (!bridge) throw new Error('KOS_HOST_UNAVAILABLE');
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const receive = (reply: { id: string; result?: unknown; error?: string; status?: number }) => {
    const request = pending.get(reply.id); if (!request) return;
    clearTimeout(request.timer);
    pending.delete(reply.id); if (reply.error) request.reject(Object.assign(new Error(reply.error), { status: reply.status })); else request.resolve(reply.result);
  };
  window.umedaWorkbenchReply = receive;
  return {
    async call<T>(operation: string, payload?: unknown): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const id = uniqueId(), message = { id, operation, payload };
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('请求超时，未保存的内容仍保留在本机。')); }, 120_000);
        pending.set(id, { resolve: value => resolve(value as T), reject, timer });
        bridge.postMessage(JSON.stringify(message));
      });
    },
  };
}

const leaveHandlers = new Set<() => Promise<unknown>>();
export function beforeLeave(handler: () => Promise<unknown>): () => void { leaveHandlers.add(handler); return () => { leaveHandlers.delete(handler); }; }
export async function flushBeforeLeave(): Promise<void> { await Promise.all([...leaveHandlers].map(handler => handler())); }
