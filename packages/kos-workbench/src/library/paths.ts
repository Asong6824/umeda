/**
 * Physical storage layout owned by Umeda. These are implementation paths: the owner and
 * Agents never see them. The translation layer presents titles and logical places instead,
 * so renaming a root here must not change any user-visible or Agent-visible behaviour.
 */
export const SYSTEM_ROOT = '90_系统/';
export const UMEDA_SYSTEM_ROOT = '90_系统/umeda/';
export const READING_ROOT = `${UMEDA_SYSTEM_ROOT}reading/`;
export const REVIEWS_ROOT = `${UMEDA_SYSTEM_ROOT}reviews/`;
export const COVERS_ROOT = `${UMEDA_SYSTEM_ROOT}covers/`;
export const BOOKSHELF_PATH = `${UMEDA_SYSTEM_ROOT}bookshelf.json`;
export const bookCoverVaultPath = (hash: string, ext: 'jpg' | 'png' | 'webp' = 'jpg') => `${COVERS_ROOT}${hash}.${ext}`;
export const CARDS_ROOT = 'cards/';
export const WHITEBOARDS_ROOT = 'whiteboards/';
export const MATERIALS_ROOT = 'materials/';
export const cardPathForId = (cardId: string) => `${CARDS_ROOT}${cardId}.md`;
/** Board names become one safe path segment; the 80-character cap matches UI board creation. */
export const normalizedBoardName = (title: string) =>
  title.replace(/[\\/:*?"<>|#^[\]\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80);
export const boardFileName = (title: string) => normalizedBoardName(title) || 'whiteboard';
/**
 * Cards live flat directly under `cards/` (no topic subdirectories); topic organization uses
 * tags, wikilinks and whiteboards. Existing legacy nested files remain readable/editable,
 * while creating new cards or moving files into nested `cards/` folders is rejected.
 */
export const isNestedCardPath = (path: string) =>
  path.startsWith(CARDS_ROOT) && path.slice(CARDS_ROOT.length).includes('/');
/**
 * Materials are imported originals/web clips stored flat under `materials/`; Agent-authored
 * notes/case files belong in cards with tags rather than nested `materials/` topic trees.
 */
export const isNestedMaterialPath = (path: string) =>
  path.startsWith(MATERIALS_ROOT) && path.slice(MATERIALS_ROOT.length).includes('/');
/** Legacy quick-capture root. New captures are cards; this only stays readable. */
export const LEGACY_INBOX_ROOT = '10_收件箱/';
/**
 * Legacy goal / project / task roots. Umeda's work service owns those objects now, so a
 * document here is only a leftover copy: it may be retired once the service holds it.
 */
export const LEGACY_WORK_ROOTS = ['30_目标/', '31_项目/', '32_任务/', '26_目标/', '30_项目/', '31_任务/'] as const;

/**
 * Legacy numbered roots from the pre-convergence kos-framework layout.
 * Existing files stay readable and movable until converged, but new writes must use
 * `cards/`, `materials/`, `whiteboards/` or `书籍/`.
 */
export const LEGACY_NUMBERED_ROOTS = [
  '00_工作台/',
  '10_收件箱/',
  '11_原材料/',
  '20_处理区/',
  '22_知识库/',
  ...LEGACY_WORK_ROOTS,
  '80_Skills/',
] as const;

/**
 * System data is never user content. Reading records, review snapshots and bookshelf
 * classification stay out of lists, search, trash, links and Agent tools.
 */
export const isSystemPath = (path: string) => path.startsWith(SYSTEM_ROOT);
export const isUmedaSystemPath = (path: string) => path.startsWith(UMEDA_SYSTEM_ROOT);
export const isLegacyWorkPath = (path: string) => LEGACY_WORK_ROOTS.some(root => path.startsWith(root));
export const isLegacyNumberedPath = (path: string) => LEGACY_NUMBERED_ROOTS.some(root => path.startsWith(root));
