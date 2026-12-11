import { captureTab } from './capture-tab.mjs';
import { locale, t } from './strings.mjs';

const byId = id => document.getElementById(id);
const { save, copy, cancel, status, review, kind, title, source, body, hint } = Object.fromEntries(
  ['save', 'copy', 'cancel', 'status', 'review', 'kind', 'title', 'source', 'body', 'hint'].map(id => [id, byId(id)]));
const kinds = { text: 'pageText', excerpt: 'excerpt', link: 'linkOnly' };
const token = new URLSearchParams(location.search).get('capture');
document.documentElement.classList.toggle('standalone', Boolean(token));
document.documentElement.lang = locale;
document.querySelectorAll('[data-label]').forEach(node => { node.textContent = t(node.dataset.label); });
status.textContent = t('reading');

let capture;
let busy = false;
let saved = false;
cancel.addEventListener('click', () => window.close());
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing && !busy) window.close();
});

async function submit(op) {
  if (!capture || busy || saved) return;
  busy = true;
  save.disabled = copy.disabled = cancel.disabled = true;
  status.textContent = t(op === 'save' ? 'saving' : 'copying');
  let result;
  try { result = await chrome.runtime.sendMessage({ op, ...capture }); } catch { /* No confirmed receipt. */ }
  saved = op === 'save' && result?.ok === true;
  status.textContent = t(result?.key ?? (op === 'save' ? 'hostUnavailable' : 'copyFailed'));
  busy = false;
  save.disabled = copy.disabled = saved;
  cancel.disabled = false;
  if (saved) {
    cancel.textContent = t('close');
    cancel.focus();
  }
}
save.addEventListener('click', () => submit('save'));
copy.addEventListener('click', () => submit('copy'));

try {
  if (token) {
    capture = await chrome.runtime.sendMessage({ op: 'take', token });
  } else {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const clip = await captureTab(tab);
    capture = clip ? { clip, tabId: tab.id } : null;
  }
} catch { /* Restricted or navigated tab. */ }

const clip = capture?.clip;
if (clip && Object.hasOwn(kinds, clip.kind)) {
  // Website text remains literal; images are the only structured embeds.
  kind.textContent = t(kinds[clip.kind]);
  title.textContent = clip.title || new URL(clip.url).hostname;
  source.textContent = clip.url;
  const text = clip.text || '';
  let offset = 0;
  for (const image of clip.images ?? []) {
    const part = text.slice(offset, image.at).trim();
    if (part) body.append(part);
    const img = document.createElement('img');
    img.alt = image.alt || t('image');
    img.referrerPolicy = 'no-referrer';
    img.crossOrigin = 'anonymous';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = image.url;
    body.append(img);
    offset = image.at;
  }
  body.append(offset ? text.slice(offset).trimStart() : text);
  body.hidden = !clip.text && !clip.images?.length;
  hint.hidden = clip.kind !== 'link';
  review.hidden = false;
  save.textContent = t(clip.kind === 'link' ? 'saveLink' : 'save');
  save.disabled = false;
  copy.hidden = false;
  status.textContent = '';
} else {
  capture = null;
  save.hidden = true;
  status.textContent = t('unreadable');
}
