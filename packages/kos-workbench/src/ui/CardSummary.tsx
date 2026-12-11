import { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { wikilinkLabel } from '../cards/links';

/** A display-only projection of the index excerpt: no body reads, links or media requests. */
export function CardSummary({ excerpt, title, inline = false }: { excerpt: string; title: string; inline?: boolean }) {
  const summary = useMemo(() => {
    const source = excerpt.replace(/!?\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g,
      (_, reference: string, label?: string) => wikilinkLabel(reference.trim(), label?.trim()));
    const renderer = new marked.Renderer();
    renderer.image = ({ text }) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const content = DOMPurify.sanitize(marked.parse(source, { async: false, renderer }), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: ['p', 'br', 'a', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tr', 'th', 'td'],
      ALLOWED_ATTR: ['href'],
    });
    const first = content.firstElementChild;
    if (first?.matches('h1,h2,h3,h4,h5,h6') && first.textContent?.trim() === title.trim()) first.remove();
    for (const link of content.querySelectorAll('a')) {
      const href = link.getAttribute('href') ?? '', label = link.textContent?.trim() ?? '';
      // Named links keep their meaning. Only a URL used as its own label is shortened.
      if (label !== href && `https://${label}` !== href && `http://${label}` !== href) continue;
      try {
        const url = new URL(href);
        if (url.protocol === 'https:' || url.protocol === 'http:') link.textContent = url.hostname + (url.pathname !== '/' || url.search || url.hash ? '…' : '');
      } catch { /* Relative links retain their original label. */ }
    }
    for (const block of content.querySelectorAll('p,br,pre,blockquote,li,h1,h2,h3,h4,h5,h6,tr,th,td')) block.append(document.createTextNode(' '));
    const text = content.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const characters = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(part => part.segment);
    return characters.length > 160 ? characters.slice(0, 160).join('') + '…' : text;
  }, [excerpt, title]);
  return summary ? inline ? <span className="search-snippet">{summary}</span> : <p>{summary}</p> : null;
}
