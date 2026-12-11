// The extension follows Chrome's UI language, independently of the app locale.
// Other browser languages fall back to English, as in the previous clipper.
const en = {
  preview: 'Review Clip', pageText: 'Page Text', excerpt: 'Excerpt', linkOnly: 'Link Only', image: 'Article image',
  linkHint: 'No text was captured. Open the article or select the text, then reopen the preview. You can still save the link.',
  save: 'Save to Umeda', saveLink: 'Save Link to Umeda', copy: 'Copy for Import', cancel: 'Cancel Clip', close: 'Close Preview',
  reading: 'Reading the page…', saving: 'Saving to Umeda…', copying: 'Copying the clip…',
  unreadable: 'Could not read the page. Open a regular webpage and reopen the preview.',
  hostUnavailable: 'Save unconfirmed. Open Umeda and check the local connection.',
  libraryUnavailable: 'Not saved. Check that your Umeda library is available.',
  restoreRequired: 'Not saved. Restore the deleted item in Umeda first.', busy: 'Umeda is busy. The preview is still here.',
  invalidClip: 'Umeda could not accept this clip.', saveFailed: 'Umeda could not save this clip.',
  linkSaved: 'Link saved to Umeda.', excerptSaved: 'Excerpt saved to Umeda.', textSaved: 'Page text saved to Umeda.',
  existing: 'Already in your Umeda library.', copied: 'Clip copied. Paste it in Umeda → KOS → Inbox → Import Webpage.',
  copyFailed: 'Could not copy the clip.', menuSelection: 'Preview Selection in Umeda Web Clipper', menuPost: 'Preview This X Post in Umeda Web Clipper',
};
const zh = {
  preview: '剪藏预览', pageText: '正文', excerpt: '摘录', linkOnly: '仅链接', image: '文章图片',
  linkHint: '没有抓到正文。可打开文章正文或选中文字后重新预览，也可以只保存链接。',
  save: '保存到 Umeda', saveLink: '保存链接到 Umeda', copy: '复制以手动导入', cancel: '取消剪藏', close: '关闭预览',
  reading: '正在读取网页…', saving: '正在保存到 Umeda…', copying: '正在复制剪藏…',
  unreadable: '无法读取当前网页。请打开普通网页后重新预览。',
  hostUnavailable: '未确认保存。请打开 Umeda 并检查本机连接。', libraryUnavailable: '未保存。请在 Umeda 确认资料库可用。',
  restoreRequired: '未保存。请先在 Umeda 恢复已删除的材料。', busy: 'Umeda 正忙，预览内容已保留。',
  invalidClip: 'Umeda 无法接收这段内容。', saveFailed: 'Umeda 未能保存这段内容。',
  linkSaved: '链接已保存到 Umeda', excerptSaved: '摘录已保存到 Umeda', textSaved: '正文已保存到 Umeda',
  existing: '这条网页已在 Umeda 资料库中', copied: '已复制剪藏，可在 Umeda 的「KOS → 收件箱 → 导入网页」中粘贴。',
  copyFailed: '未能复制剪藏。', menuSelection: '在 Umeda Web Clipper 预览选中文字', menuPost: '在 Umeda Web Clipper 预览这条 X 帖子',
};
const zhHant = {
  preview: '剪藏預覽', pageText: '正文', excerpt: '摘錄', linkOnly: '僅連結', image: '文章圖片',
  linkHint: '沒有擷取到正文。可開啟文章正文或選取文字後重新預覽，也可以只儲存連結。',
  save: '儲存到 Umeda', saveLink: '儲存連結到 Umeda', copy: '複製以手動匯入', cancel: '取消剪藏', close: '關閉預覽',
  reading: '正在讀取網頁…', saving: '正在儲存到 Umeda…', copying: '正在複製剪藏…',
  unreadable: '無法讀取目前的網頁。請開啟一般網頁後重新預覽。',
  hostUnavailable: '未確認儲存。請開啟 Umeda 並檢查本機連線。', libraryUnavailable: '未儲存。請在 Umeda 確認資料庫可用。',
  restoreRequired: '未儲存。請先在 Umeda 還原已刪除的資料。', busy: 'Umeda 正忙，預覽內容已保留。',
  invalidClip: 'Umeda 無法接收這段內容。', saveFailed: 'Umeda 未能儲存這段內容。',
  linkSaved: '連結已儲存到 Umeda', excerptSaved: '摘錄已儲存到 Umeda', textSaved: '正文已儲存到 Umeda',
  existing: '這個網頁已在 Umeda 資料庫中', copied: '已複製剪藏，可在 Umeda 的「KOS → 收件匣 → 匯入網頁」中貼上。',
  copyFailed: '未能複製剪藏。', menuSelection: '在 Umeda Web Clipper 預覽選取的文字', menuPost: '在 Umeda Web Clipper 預覽這則 X 貼文',
};

const language = chrome.i18n.getUILanguage();
export const locale = /^zh-(?:hant|tw|hk|mo)(?:-|$)/i.test(language) ? 'zh-Hant' : /^zh\b/i.test(language) ? 'zh-Hans' : 'en';
const catalog = locale === 'zh-Hant' ? zhHant : locale === 'zh-Hans' ? zh : en;
export const t = key => Object.hasOwn(catalog, key) ? catalog[key] : catalog.saveFailed;
