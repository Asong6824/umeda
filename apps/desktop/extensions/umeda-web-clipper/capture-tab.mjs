import { capturePage } from './extract.mjs';

export async function captureTab(tab, mode = 'page', info) {
  if (!Number.isInteger(tab?.id)) return null;
  const expected = info?.pageUrl ?? tab.url;
  if (!expected || !/^https?:\/\//i.test(expected)) return null;
  const target = { tabId: tab.id };
  if (mode === 'page' && !/^(?:(?:www|mobile)\.)?(?:twitter|x)\.com$/i.test(new URL(expected).hostname)) {
    await chrome.scripting.executeScript({ target, files: ['generated/reader.js'] }).catch(() => {});
  }
  const [capture] = await chrome.scripting.executeScript({ target, func: capturePage,
    args: [mode, info?.linkUrl ?? null, expected] });
  return capture?.result ?? null;
}
