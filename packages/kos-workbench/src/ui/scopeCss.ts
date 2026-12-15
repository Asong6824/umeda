/**
 * Scope the workbench stylesheet for a host page that is not a dedicated document.
 * The plugin and phone keep the global stylesheet; Desktop's native page must not
 * restyle the rest of the app, so element and document rules move under `scope`.
 */
export function scopeWorkbenchCss(css: string, scope: string): string {
  const selector = (raw: string) => raw.split(',').map(part => {
    const value = part.trim();
    if (!value) return value;
    // Document-level hooks become the scope element itself (it carries data-theme).
    const document = /^(?::root|html|body|#root)((?:\[[^\]]*\]|:not\([^)]*\))*)(.*)$/.exec(value);
    if (document) return `${scope}${document[1]}${document[2]}`;
    return `${scope} ${value}`;
  }).join(',');
  let out = '', index = 0;
  const block = (end: number, depth: number) => {
    while (index < end) {
      const open = css.indexOf('{', index), close = css.indexOf('}', index), comment = css.indexOf('/*', index);
      if (comment !== -1 && (open === -1 || comment < open) && (close === -1 || comment < close)) {
        const commentEnd = css.indexOf('*/', comment + 2);
        index = commentEnd === -1 ? end : commentEnd + 2;
        continue;
      }
      if (close !== -1 && (open === -1 || close < open)) { out += css.slice(index, close + 1); index = close + 1; if (depth) return; continue; }
      if (open === -1) { out += css.slice(index); index = end; return; }
      const head = css.slice(index, open), lead = /^\s*/.exec(head)![0], prelude = head.trim();
      index = open + 1;
      if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@container')) { out += `${lead}${prelude} {`; block(end, depth + 1); continue; }
      if (prelude.startsWith('@')) {
        // Keyframes and font faces are copied whole; keyframes nest one block per step.
        let depth = 1, stop = index;
        while (depth && stop < css.length) { const ch = css[stop++]; if (ch === '{') depth++; else if (ch === '}') depth--; }
        out += `${lead}${prelude} {${css.slice(index, stop)}`; index = stop; continue;
      }
      const stop = css.indexOf('}', index);
      out += `${lead}${selector(prelude)} {${css.slice(index, stop + 1)}`;
      index = stop + 1;
    }
  };
  block(css.length, 0);
  return out;
}
