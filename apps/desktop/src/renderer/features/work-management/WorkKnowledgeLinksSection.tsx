import { useContext, useEffect, useMemo, useState } from 'react';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import { BookOpen, FileText, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WorkKnowledgeLink } from '@umeda/maker-shared/work-management';
import type { WorkbenchSnapshot } from '@umeda/kos-workbench/library/model';
import { isSystemPath } from '@umeda/kos-workbench/library/paths';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

function fileDisplayTitle(file: { path: string; frontmatter?: string }): string {
  const match = file.frontmatter?.match(/^title:\s*(.+)$/m);
  if (match) {
    const raw = match[1].trim().replace(/^["']|["']$/g, '').trim();
    if (raw) return raw;
  }
  const base = file.path.split('/').at(-1) ?? file.path;
  return base.replace(/\.[^.]+$/, '') || base;
}

interface CatalogCandidate {
  vault_id: string;
  document_id?: string;
  path: string;
  title: string;
  isBook: boolean;
}

const linkKey = (link: Pick<WorkKnowledgeLink, 'vault_id' | 'document_id' | 'path'>) =>
  `${link.vault_id}\0${link.document_id ?? `path:${link.path}`}`;

/**
 * Cross-boundary links between a Work item and KOS/Bookshelf documents.
 * Reads the host library snapshot lazily on demand and never injects document bodies into Agent context.
 */
export function WorkKnowledgeLinksSection({
  links,
  disabled,
  onChange,
}: {
  links: WorkKnowledgeLink[];
  disabled: boolean;
  onChange(next: WorkKnowledgeLink[]): Promise<void>;
}) {
  const { t } = useTranslation();
  const navigation = useContext(UNSAFE_NavigationContext);
  const navigate = (to: string) => {
    if (navigation?.navigator) navigation.navigator.push(to);
  };
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!pickerOpen && links.length === 0) return;
    let alive = true;
    const api = window.electronAPI?.kosLibrary;
    if (!api) {
      setUnavailable(true);
      return;
    }
    void api.available().then(ok => {
      if (!alive) return;
      if (!ok) {
        setUnavailable(true);
        return;
      }
      return api.call({ command: 'snapshot' }).then(reply => {
        if (alive && reply && reply.ok && reply.result && typeof reply.result === 'object' && 'catalog' in reply.result) {
          setSnapshot(reply.result as WorkbenchSnapshot);
          setUnavailable(false);
        }
      });
    }).catch(() => {
      if (alive) setUnavailable(true);
    });
    return () => { alive = false; };
  }, [pickerOpen, links.length]);

  const { activeLookup, trashedLookup, candidates } = useMemo(() => {
    const active = new Map<string, CatalogCandidate>();
    const trashed = new Map<string, CatalogCandidate>();
    const list: CatalogCandidate[] = [];
    if (!snapshot) return { activeLookup: active, trashedLookup: trashed, candidates: list };

    for (const vault of snapshot.catalog.vaults) {
      for (const file of snapshot.catalog.files[vault.id] ?? []) {
        if (file.deleted || isSystemPath(file.path)) continue;
        const entry: CatalogCandidate = {
          vault_id: vault.id,
          ...(file.documentId ? { document_id: file.documentId } : {}),
          path: file.path,
          title: fileDisplayTitle(file),
          isBook: /\.(pdf|epub)$/i.test(file.path),
        };
        list.push(entry);
        active.set(`${vault.id}\0path:${file.path}`, entry);
        if (file.documentId) active.set(`${vault.id}\0id:${file.documentId}`, entry);
      }
      for (const file of snapshot.catalog.trash?.[vault.id] ?? []) {
        if (isSystemPath(file.path)) continue;
        const entry: CatalogCandidate = {
          vault_id: vault.id,
          ...(file.documentId ? { document_id: file.documentId } : {}),
          path: file.path,
          title: fileDisplayTitle(file),
          isBook: /\.(pdf|epub)$/i.test(file.path),
        };
        trashed.set(`${vault.id}\0path:${file.path}`, entry);
        if (file.documentId) trashed.set(`${vault.id}\0id:${file.documentId}`, entry);
      }
    }
    list.sort((a, b) => a.title.localeCompare(b.title));
    return { activeLookup: active, trashedLookup: trashed, candidates: list };
  }, [snapshot]);

  const linkedKeys = useMemo(() => new Set(links.map(linkKey)), [links]);
  const filteredCandidates = useMemo(() => {
    const term = query.trim().toLowerCase();
    return candidates
      .filter(candidate => !linkedKeys.has(linkKey(candidate)))
      .filter(candidate => !term || candidate.title.toLowerCase().includes(term) || candidate.path.toLowerCase().includes(term))
      .slice(0, 12);
  }, [candidates, linkedKeys, query]);

  const resolveLink = (link: WorkKnowledgeLink) => {
    const activeMatch = (link.document_id ? activeLookup.get(`${link.vault_id}\0id:${link.document_id}`) : undefined)
      ?? activeLookup.get(`${link.vault_id}\0path:${link.path}`);
    if (activeMatch) return { status: 'active' as const, title: activeMatch.title, isBook: activeMatch.isBook, path: activeMatch.path };
    const trashMatch = (link.document_id ? trashedLookup.get(`${link.vault_id}\0id:${link.document_id}`) : undefined)
      ?? trashedLookup.get(`${link.vault_id}\0path:${link.path}`);
    if (trashMatch) return { status: 'trashed' as const, title: trashMatch.title, isBook: trashMatch.isBook, path: trashMatch.path };
    return { status: 'unknown' as const, title: link.title ?? link.path.split('/').at(-1) ?? link.path, isBook: /\.(pdf|epub)$/i.test(link.path), path: link.path };
  };

  const addLink = (candidate: CatalogCandidate) => {
    const next: WorkKnowledgeLink[] = [
      ...links,
      {
        vault_id: candidate.vault_id,
        ...(candidate.document_id ? { document_id: candidate.document_id } : {}),
        path: candidate.path,
        title: candidate.title,
      },
    ];
    void onChange(next);
  };

  const removeLink = (target: WorkKnowledgeLink) => {
    const targetKey = linkKey(target);
    void onChange(links.filter(item => linkKey(item) !== targetKey));
  };

  return (
    <section className="mt-6 border-t border-[var(--border-default)] pt-5" aria-label={t('umedaWork.knowledgeLinks.title')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-13 font-semibold text-[var(--text-primary)]">{t('umedaWork.knowledgeLinks.title')}</h3>
        <button
          type="button"
          disabled={disabled || unavailable}
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen(open => !open)}
          className="inline-flex items-center gap-1 text-12 font-medium text-[var(--accent-emphasis)] hover:underline disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
        >
          <Plus size={12} aria-hidden="true" />
          <span>{t('umedaWork.knowledgeLinks.add')}</span>
        </button>
      </div>

      {links.length === 0 ? (
        <p className="mt-2.5 text-13 text-[var(--text-tertiary)]">{t('umedaWork.knowledgeLinks.empty')}</p>
      ) : (
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {links.map(link => {
            const resolved = resolveLink(link);
            const isTrashed = resolved.status === 'trashed';
            return (
              <li
                key={linkKey(link)}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] px-3 py-1.5"
              >
                <button
                  type="button"
                  onClick={() => navigate(resolved.isBook ? '/bookshelf' : '/kos')}
                  aria-label={`${t('umedaWork.knowledgeLinks.open')} · ${resolved.title}`}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                >
                  {resolved.isBook ? (
                    <BookOpen size={14} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                  ) : (
                    <FileText size={14} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                  )}
                  <span
                    className={cn(
                      'truncate text-13',
                      isTrashed
                        ? 'text-[var(--text-tertiary)] line-through'
                        : 'text-[var(--msg-link)] hover:underline',
                    )}
                  >
                    {resolved.title}
                  </span>
                  {isTrashed && (
                    <span className="shrink-0 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 text-[var(--text-tertiary)]">
                      {t('umedaWork.knowledgeLinks.trashed')}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`${t('umedaWork.knowledgeLinks.remove')} · ${resolved.title}`}
                  onClick={() => removeLink(link)}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {pickerOpen && (
        <div className="mt-3 flex flex-col gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] p-3">
          {unavailable ? (
            <p className="text-12 text-[var(--text-tertiary)]">{t('umedaWork.knowledgeLinks.unavailable')}</p>
          ) : (
            <>
              <Input
                size="sm"
                value={query}
                onChange={setQuery}
                maxLength={200}
                ariaLabel={t('umedaWork.knowledgeLinks.searchPlaceholder')}
                placeholder={t('umedaWork.knowledgeLinks.searchPlaceholder')}
              />
              {filteredCandidates.length === 0 ? (
                <p className="text-12 text-[var(--text-tertiary)]">{t('umedaWork.knowledgeLinks.noMatch')}</p>
              ) : (
                <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
                  {filteredCandidates.map(candidate => (
                    <li key={linkKey(candidate)}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => addLink(candidate)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-12 text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                      >
                        {candidate.isBook ? (
                          <BookOpen size={13} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                        ) : (
                          <FileText size={13} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                        )}
                        <span className="truncate font-medium">{candidate.title}</span>
                        <span className="ml-auto truncate text-11 text-[var(--text-tertiary)]">{candidate.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
