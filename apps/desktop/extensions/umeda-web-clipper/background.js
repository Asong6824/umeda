import { captureTab } from './capture-tab.mjs';
import { CLIP_LIMIT, CLIP_PROTOCOL, NATIVE_HOST } from './protocol.mjs';
import { t } from './strings.mjs';

const previewPage = chrome.runtime.getURL('preview.html');
const handoffs = new Map();
const pending = new Set();
let openingClipboard;

async function clipboardDocument() {
  if (openingClipboard) return openingClipboard;
  openingClipboard = (async () => {
    const url = chrome.runtime.getURL('clipboard.html');
    const open = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
    if (!open.length) await chrome.offscreen.createDocument({ url, reasons: ['CLIPBOARD'], justification: 'Copy a reviewed clip for manual import.' });
  })().finally(() => { openingClipboard = undefined; });
  return openingClipboard;
}

async function updateBadge(tabId, icon, label) {
  await Promise.allSettled([chrome.action.setBadgeText({ tabId, text: icon }), chrome.action.setTitle({ tabId, title: t(label) })]);
}

async function submit(operation, tabId, clip) {
  if (!Number.isInteger(tabId) || !clip || !['link', 'excerpt', 'text'].includes(clip.kind)) return { key: 'unreadable' };
  const envelope = { protocol: CLIP_PROTOCOL, clip };
  if (new TextEncoder().encode(JSON.stringify(envelope)).length > CLIP_LIMIT) return { key: 'invalidClip' };
  if (pending.has(tabId) || pending.size >= 4) return { key: 'busy' };
  pending.add(tabId);
  try {
    if (operation === 'copy') {
      await clipboardDocument();
      const ok = await chrome.runtime.sendMessage({ target: 'clipboard', text: 'UMEDA_WEB_CLIP_V1\n' + JSON.stringify(clip) });
      return ok === true ? { ok: true, key: 'copied' } : { key: 'copyFailed' };
    }
    await updateBadge(tabId, '…', 'saving');
    const receipt = await chrome.runtime.sendNativeMessage(NATIVE_HOST, envelope);
    const result = receipt?.protocol === CLIP_PROTOCOL ? receiptState(receipt) : { key: 'hostUnavailable' };
    await updateBadge(tabId, result.ok ? '✓' : '!', result.key);
    return result;
  } catch {
    if (operation === 'copy') return { key: 'copyFailed' };
    await updateBadge(tabId, '!', 'hostUnavailable');
    return { key: 'hostUnavailable' };
  } finally { pending.delete(tabId); }
}

function receiptState(receipt) {
  const saved = { link: 'linkSaved', excerpt: 'excerptSaved', text: 'textSaved' };
  if (receipt.ok === true && ['saved', 'enriched', 'existing'].includes(receipt.outcome) && Object.hasOwn(saved, receipt.kind))
    return { ok: true, key: receipt.outcome === 'existing' ? 'existing' : saved[receipt.kind] };
  const errors = { HOST_UNAVAILABLE: 'hostUnavailable', LIBRARY_UNAVAILABLE: 'libraryUnavailable', RESTORE_REQUIRED: 'restoreRequired', BUSY: 'busy', INVALID_CLIP: 'invalidClip' };
  return { key: Object.hasOwn(errors, receipt.error) ? errors[receipt.error] : 'saveFailed' };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  // The page being clipped cannot confirm a save. Only our extension-owned
  // preview is allowed to submit; it renders literal text and image elements.
  if (sender.id !== chrome.runtime.id || sender.url?.split('?')[0] !== previewPage) return;
  if (message?.op === 'take') {
    const entry = handoffs.get(message.token);
    handoffs.delete(message.token);
    if (!entry || Date.now() >= entry.expires) { respond(null); return; }
    void entry.result.then(respond);
    return true;
  }
  if (message?.op !== 'save' && message?.op !== 'copy') return;
  void submit(message.op, message.tabId, message.clip).then(respond);
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'selection', title: t('menuSelection'), contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'post', title: t('menuPost'), contexts: ['link'],
      targetUrlPatterns: ['*://*.x.com/*/status/*', '*://*.twitter.com/*/status/*'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.frameId || !['selection', 'post'].includes(info.menuItemId) || !Number.isInteger(tab?.id)) return;
  const now = Date.now();
  for (const [token, entry] of handoffs) if (entry.expires <= now) handoffs.delete(token);
  if (handoffs.size >= 4) return;
  const token = crypto.randomUUID();
  const result = captureTab(tab, info.menuItemId, info).then(clip => ({ clip, tabId: tab.id })).catch(() => null);
  handoffs.set(token, { result, expires: now + 30_000 });
  setTimeout(() => handoffs.delete(token), 30_000);
  void chrome.windows.create({ type: 'popup', url: previewPage + '?capture=' + token, width: 420, height: 620 }).catch(() => handoffs.delete(token));
});
