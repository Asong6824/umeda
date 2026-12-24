import type { SVGProps } from 'react';
export function Icon({ name, ...props }: SVGProps<SVGSVGElement> & { name: string }) {
  const paths: Record<string, string> = {
    plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M6 18L18 6', back: 'M15 5l-7 7 7 7', collapseRight: 'M9 5l7 7-7 7',
    search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0', edit: 'M16 3l5 5-12 12H4v-5z',
    refresh: 'M20 8a8 8 0 1 0 0 8M20 3v5h-5', check: 'M4 12l5 5L20 6',
    book: 'M3 3h7c2 0 2 2 2 2s0-2 2-2h7v17h-7c-2 0-2 2-2 2s0-2-2-2H3zM12 5v17',
    folder: 'M3 5h7l2 3h9v12H3z', grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    clock: 'M12 7v5l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
    grip: 'M8 4v1m0 6v1m0 6v1m8-15v1m0 6v1m0 6v1',
    undo: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3', redo: 'm15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3',
    resize: 'M10 20l10-10M16 20l4-4',
    note: 'M6 3h9l3 3v15H6zM9 10h6M9 14h6M9 18h3',
    settings: 'M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6',
    board: 'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM8 8h.01M16 8h.01M8 16h.01M16 16h.01',
    cards: 'M6 6h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM8 3h10a2 2 0 0 1 2 2v12',
    tag: 'M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM8 8h.01',
    review: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6',
    shelf: 'M4 4h16M4 12h16M4 20h16M7 4v16M17 4v16',
    quote: 'M7 7h4v4c0 3-1.5 5-4 6M14 7h4v4c0 3-1.5 5-4 6',
    spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6',
    frame: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4', minus: 'M5 12h14', chevron: 'm6 9 6 6 6-6',
    more: 'M5 12h.01M12 12h.01M19 12h.01', link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L11.5 6.8M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5',
    open: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
    pointer: 'M5 3l14 9-6.5 1.5L9 20z',
    hand: 'M18 11V6a2 2 0 0 0-4 0v4m0-5a2 2 0 0 0-4 0v5m0-4a2 2 0 0 0-4 0v7a6 6 0 0 0 12 0v-2a2 2 0 0 0-2-2z',
    trash: 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v6M14 11v6',
    toc: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    annotations: 'M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z',
  };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d={paths[name] ?? paths.note} /></svg>;
}
