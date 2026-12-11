import Defuddle from 'defuddle';

const excluded = 'script, style, noscript, iframe, object, embed, nav, aside, footer, form, input, textarea, select, button, [hidden], [aria-hidden="true"], [contenteditable], [role="textbox"], [role="dialog"], [data-comments], #comments';
const renderedContent = 'p, h2, h3, h4, pre, li, blockquote, img';

// Like Obsidian Web Clipper, use Defuddle for the article and metadata. Umeda
// only uses its synchronous DOM parser. The fragment stays in the isolated
// world; capturePage exports only plain text and structured image references.
globalThis.__umedaReadArticle = () => {
  try {
    if (document.getElementsByTagName('*').length > 20_000) return null;
    const copy = document.cloneNode(true);
    const originalBlocks = document.querySelectorAll(renderedContent);
    copy.querySelectorAll(renderedContent).forEach((node, index) => {
      const original = originalBlocks[index];
      if (!original.getClientRects().length || original.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) node.remove();
    });
    copy.querySelectorAll(excluded).forEach(node => node.remove());
    const article = new Defuddle(copy, { url: document.URL, fetch: async () => { throw new Error('Web clip extraction is offline'); } }).parse();
    const result = copy.createElement('template');
    result.innerHTML = article.content;
    result.content.querySelectorAll(excluded).forEach(node => node.remove());
    return { root: result.content, title: article.title, author: article.author, published: article.published };
  } catch { return null; }
};
