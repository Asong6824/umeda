// Shared mock chrome: icon sprite, sidebar, theme from ?theme=dark.
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';

const ICONS = {
  board: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1"/><circle cx="16" cy="8" r="1"/><circle cx="8" cy="16" r="1"/><circle cx="16" cy="16" r="1"/>',
  note: '<path d="M6 3h9l3 3v15H6z"/><path d="M9 10h6M9 14h6M9 18h3"/>',
  cards: '<rect x="4" y="6" width="13" height="14" rx="2"/><path d="M8 3h10a2 2 0 0 1 2 2v12"/>',
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="8" cy="8" r="1.2"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  shelf: '<path d="M4 4h16M4 12h16M4 20h16"/><path d="M7 4v16M17 4v16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  frame: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/>',
  quote: '<path d="M7 7h4v4c0 3-1.5 5-4 6M14 7h4v4c0 3-1.5 5-4 6"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  minus: '<path d="M5 12h14"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L11.5 6.8"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  book: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14-4.5L4 9M4 13a8 8 0 0 0 14 4.5l2-2.5"/><path d="M4 4v5h5M20 20v-5h-5"/>',
};
window.icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

window.sidebar = (active, opts = {}) => `
<aside class="side" aria-label="KOS">
  <div class="brand"><span class="dots">kos</span><span class="meta">umeda · 资料库</span></div>
  <nav class="nav">
    ${[['note','随手记','journal'],['board','白板','boards'],['cards','卡片库','cards'],['tag','标签','tags'],['check','待认可','review'],['shelf','资料','files']]
      .map(([i, label, id]) => `<button ${active === id ? 'aria-current="page"' : ''}>${icon(i)}${label}${id === 'review' ? '<span class="count">3</span>' : ''}</button>`).join('')}
  </nav>
  <div>
    <div class="group-h"><span class="meta">白板</span><button aria-label="新建白板">${icon('plus')}</button></div>
    <div class="boards">
      <button ${opts.board === 1 ? 'aria-current="page"' : ''}>读书与思考<span class="n">14</span></button>
      <button>同步迁移方案<span class="n">9</span></button>
      <button>上下文连续性<span class="n">6</span></button>
      <button>读书与思考<span class="conflict">冲突副本</span></button>
    </div>
  </div>
  <div class="status" role="status">
    <div class="status-row"><span class="glyph"><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i><i class="on"></i></span><b>已同步</b><span class="meta" style="margin-left:auto">2 分钟前</span></div>
    <div class="status-row"><span class="glyph live"><i></i><i></i><i></i><i></i><i></i></span><b>Codex 正在写入</b><span class="meta" style="margin-left:auto">1 张</span></div>
  </div>
</aside>`;
