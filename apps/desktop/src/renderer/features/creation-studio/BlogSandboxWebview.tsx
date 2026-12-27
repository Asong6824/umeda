import { useEffect, useRef } from 'react';
import { BROWSER_PARTITION } from '../../../shared/webviewPartition';

interface BlogSandboxWebviewProps {
  /** External HTTP(S) preview URL (e.g. true-site /api/preview?embed=1). */
  src?: string;
  /** Raw standalone HTML document for local interactive widget preview. */
  html?: string;
  title: string;
  className?: string;
}

function isAllowedPreviewSrc(raw: string): boolean {
  if (raw.startsWith('data:text/html;charset=utf-8,')) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Isolated Electron `<webview>` container for personal blog true-site preview
 * and local widget sandbox preview.
 *
 * Uses `<webview>` instead of `<iframe>` because Desktop's main-window CSP
 * strictly locks `frame-src` to `cindy-mcp-app:` and drops `'unsafe-inline'`
 * from `script-src` in packaged builds. Main's `webview-security.ts` hardener
 * automatically enforces `sandbox: true`, `nodeIntegration: false`,
 * `contextIsolation: true`, and isolated `BROWSER_PARTITION` on every attached
 * guest WebContents.
 */
export function BlogSandboxWebview({ src, html, title, className }: BlogSandboxWebviewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const resolvedSrc = src ?? (html !== undefined ? `data:text/html;charset=utf-8,${encodeURIComponent(html)}` : '');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = '';
    if (!resolvedSrc || !isAllowedPreviewSrc(resolvedSrc)) return;

    const webview = document.createElement('webview');
    webview.setAttribute('src', resolvedSrc);
    webview.setAttribute('partition', BROWSER_PARTITION);
    webview.setAttribute('aria-label', title);
    webview.style.width = '100%';
    webview.style.height = '100%';
    webview.style.border = '0';
    webview.style.display = 'flex';
    webview.style.flex = '1';
    host.appendChild(webview);

    return () => {
      host.innerHTML = '';
    };
  }, [resolvedSrc, title]);

  return (
    <div
      ref={hostRef}
      aria-label={title}
      className={className ?? 'flex h-full min-h-0 w-full flex-1 bg-[var(--surface)]'}
    />
  );
}
