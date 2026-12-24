import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Cloud, ExternalLink, HardDrive, MoreHorizontal, X } from 'lucide-react-native';
import type {
  CreationAsset,
  CreationAssetKind,
  CreationRequest,
  CreationResponse,
} from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowActionButton, MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { CREATION_ASSET_KINDS, CREATION_EDITABLE_ASSET_KINDS, isSafeExternalUrl, parseCsvTags } from './creationHelpers';

interface CreationAssetsViewProps {
  query: string;
  version: number;
  createSignal: number;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onRefresh: () => void;
}

export function CreationAssetsView({
  query,
  version,
  createSignal,
  execute,
  onRefresh,
}: CreationAssetsViewProps) {
  const { t } = useTranslation();
  const { colors, mode: themeMode } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [kindFilter, setKindFilter] = useState<CreationAssetKind | 'all'>('all');
  const [kindPickerOpen, setKindPickerOpen] = useState(false);
  const [actionTarget, setActionTarget] = useState<CreationAsset | null>(null);
  const [allAssets, setAllAssets] = useState<CreationAsset[]>([]);
  const [assets, setAssets] = useState<CreationAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Create / edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formKind, setFormKind] = useState<CreationAssetKind>('reference');
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formCloudUrl, setFormCloudUrl] = useState('');
  const [formTags, setFormTags] = useState('');

  const hasFilter = kindFilter !== 'all' || query.trim().length > 0;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void execute({
      operation: 'list_assets',
      ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
      ...(query.trim() ? { query: query.trim() } : {}),
    })
      .then((res) => {
        if (!alive) return;
        const nextAssets = res.assets ?? [];
        setAssets(nextAssets);
        if (!hasFilter) setAllAssets(nextAssets);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [execute, kindFilter, query, hasFilter, version]);

  const hasLegacyTemplateAsset = useMemo(
    () => (allAssets.length > 0 ? allAssets : assets).some((a) => a.kind === 'template'),
    [allAssets, assets],
  );

  const filterKinds = useMemo(() => {
    const list: CreationAssetKind[] = [...CREATION_EDITABLE_ASSET_KINDS];
    if (hasLegacyTemplateAsset) list.push('template');
    return list;
  }, [hasLegacyTemplateAsset]);

  const formKinds = useMemo(() => {
    const list: CreationAssetKind[] = [...CREATION_EDITABLE_ASSET_KINDS];
    if (editingId && formKind === 'template' && !list.includes('template')) list.push('template');
    return list;
  }, [editingId, formKind]);

  useEffect(() => {
    if (createSignal > 0) {
      openCreateModal();
    }
  }, [createSignal]);

  const openCreateModal = () => {
    setEditingId(null);
    setFormKind(kindFilter !== 'all' && kindFilter !== 'template' ? kindFilter : 'reference');
    setFormTitle('');
    setFormDesc('');
    setFormUrl('');
    setFormCloudUrl('');
    setFormTags('');
    setModalOpen(true);
  };

  const openEditModal = (asset: CreationAsset) => {
    setEditingId(asset.id);
    setFormKind(asset.kind);
    setFormTitle(asset.title);
    setFormDesc(asset.description);
    setFormUrl(asset.url ?? '');
    setFormCloudUrl(asset.cloud_ref?.web_url ?? '');
    setFormTags(asset.tags.join(', '));
    setModalOpen(true);
  };

  const handleSave = async () => {
    const title = formTitle.trim();
    if (!title) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setBusy(true);
    try {
      const existing = editingId ? assets.find((a) => a.id === editingId) : undefined;
      const cloudUrl = formCloudUrl.trim();
      const cloudRef = cloudUrl
        ? {
            provider: existing?.cloud_ref?.provider ?? 'custom',
            remote_path: existing?.cloud_ref?.remote_path ?? cloudUrl,
            ...(existing?.cloud_ref?.object_id ? { object_id: existing.cloud_ref.object_id } : {}),
            web_url: cloudUrl,
          }
        : (existing?.cloud_ref && !cloudUrl ? null : undefined);

      const res = await execute({
        operation: 'upsert_asset',
        asset: {
          ...(editingId ? { id: editingId } : {}),
          kind: formKind,
          title,
          description: formDesc,
          url: formUrl.trim() || null,
          ...(cloudRef !== undefined ? { cloud_ref: cloudRef } : {}),
          tags: parseCsvTags(formTags),
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return;
      }
      setModalOpen(false);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (asset: CreationAsset) => {
    Alert.alert(
      t('umedaCreation.mobile.confirmDelete'),
      t('umedaCreation.mobile.deleteAssetConfirm'),
      [
        { text: t('umedaCreation.cancel'), style: 'cancel' },
        {
          text: t('umedaCreation.delete'),
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            void execute({ operation: 'delete_asset', id: asset.id })
              .then(() => onRefresh())
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  };

  const openAssetOverflow = (asset: CreationAsset) => {
    if (Platform.OS === 'ios') {
      const items: Array<{ key: 'edit' | 'url' | 'cloud' | 'delete'; label: string; destructive?: boolean }> = [
        { key: 'edit', label: t('umedaCreation.edit') },
      ];
      if (isSafeExternalUrl(asset.url)) {
        items.push({ key: 'url', label: t('umedaCreation.mobile.openLink') });
      }
      if (isSafeExternalUrl(asset.cloud_ref?.web_url)) {
        items.push({ key: 'cloud', label: t('umedaCreation.mobile.openCloud') });
      }
      items.push({ key: 'delete', label: t('umedaCreation.delete'), destructive: true });

      void showActionMenu<'edit' | 'url' | 'cloud' | 'delete'>({
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items,
      }).then((result) => {
        if (result.kind === 'action') {
          if (result.key === 'edit') openEditModal(asset);
          else if (result.key === 'url' && asset.url) openUrl(asset.url);
          else if (result.key === 'cloud' && asset.cloud_ref?.web_url) openUrl(asset.cloud_ref.web_url);
          else handleDelete(asset);
        }
      });
      return;
    }
    setActionTarget(asset);
  };

  const kindLabel = (kind: string) => {
    if (CREATION_ASSET_KINDS.includes(kind)) {
      return t(`umedaCreation.assetKind.${kind}`);
    }
    return kind;
  };

  const openKindPicker = () => {
    if (Platform.OS === 'ios') {
      void showActionMenu<string>({
        title: t('umedaCreation.templates.kindLabel'),
        cancelLabel: t('umedaCreation.cancel'),
        userInterfaceStyle: themeMode,
        items: [
          { key: 'all', label: `${t('umedaCreation.kind.allTypes')}${kindFilter === 'all' ? ' ✓' : ''}` },
          ...filterKinds.map((k) => ({
            key: k,
            label: `${t(`umedaCreation.assetKind.${k}`)}${kindFilter === k ? ' ✓' : ''}`,
          })),
        ],
      }).then((result) => {
        if (result.kind === 'action') setKindFilter(result.key as CreationAssetKind | 'all');
      });
      return;
    }
    setKindPickerOpen(true);
  };

  const openUrl = (url: string) => {
    void Linking.openURL(url).catch(() => undefined);
  };

  const empty = useMemo(() => !loading && assets.length === 0, [loading, assets.length]);

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} testID="creation.assets.list">
        {/* Single-row non-scrolling filter bar */}
        <View style={styles.filterBar}>
          <Text style={styles.countText}>{t('umedaCreation.mobile.assetCount', { count: assets.length })}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={openKindPicker}
            style={[styles.dropdownPill, kindFilter !== 'all' && styles.dropdownPillActive]}
          >
            <Text style={kindFilter !== 'all' ? styles.dropdownTextActive : styles.dropdownText}>
              {kindFilter === 'all' ? t('umedaCreation.kind.allTypes') : kindLabel(kindFilter)}
            </Text>
            <ChevronDown size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
          </Pressable>
        </View>

        {loading && assets.length === 0 ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.textTertiary} size="small" />
          </View>
        ) : empty ? (
          <MainWindowEmptyState
            title={t('umedaCreation.assets.empty')}
            copy={t('umedaCreation.assets.emptyHint')}
          >
            <MainWindowActionButton
              action={{ label: t('umedaCreation.assets.add'), tone: 'primary', onPress: openCreateModal }}
              density="compact"
            />
          </MainWindowEmptyState>
        ) : (
          <View style={styles.groupCard}>
            {assets.map((asset, idx) => {
              const primaryUrl = isSafeExternalUrl(asset.url)
                ? asset.url
                : isSafeExternalUrl(asset.cloud_ref?.web_url)
                  ? asset.cloud_ref!.web_url!
                  : null;

              return (
                <View key={asset.id}>
                  {idx > 0 ? <View style={styles.rowDivider} /> : null}
                  <View style={styles.assetRowWrap} testID={`creation.asset.row.${asset.id}`}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        if (primaryUrl) openUrl(primaryUrl);
                        else openEditModal(asset);
                      }}
                      style={({ pressed }) => [styles.assetRowMain, pressed && styles.pressed]}
                    >
                      <View style={styles.cardTopRow}>
                        <View style={styles.kindChip}>
                          <Text style={styles.kindChipText}>{kindLabel(asset.kind)}</Text>
                        </View>
                        <Text numberOfLines={1} style={styles.cardTitle}>{asset.title}</Text>
                      </View>

                      {asset.description ? (
                        <Text numberOfLines={2} style={styles.descText}>{asset.description}</Text>
                      ) : null}

                      {(asset.local_path || primaryUrl) ? (
                        <View style={styles.metaFooterRow}>
                          {asset.local_path ? (
                            <View style={styles.inlineMeta}>
                              <HardDrive size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                              <Text numberOfLines={1} style={styles.metaText}>
                                {asset.device_hint ? `${asset.device_hint} · ` : ''}
                                {asset.local_path}
                              </Text>
                            </View>
                          ) : primaryUrl ? (
                            <View style={styles.inlineMeta}>
                              {isSafeExternalUrl(asset.url) ? (
                                <ExternalLink size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                              ) : (
                                <Cloud size={iconSize.xs} strokeWidth={iconStroke.regular} color={colors.textTertiary} />
                              )}
                              <Text numberOfLines={1} style={styles.metaText}>{primaryUrl}</Text>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('umedaCreation.templates.moreActions')}
                      onPress={() => openAssetOverflow(asset)}
                      style={styles.iconBtn}
                    >
                      <MoreHorizontal size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Android / Fallback Asset Action Sheet */}
      {actionTarget ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setActionTarget(null)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text numberOfLines={1} style={styles.modalTitle}>{actionTarget.title}</Text>
              <Pressable accessibilityRole="button" onPress={() => setActionTarget(null)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              <Pressable
                accessibilityRole="button"
                onPress={() => { const a = actionTarget; setActionTarget(null); openEditModal(a); }}
                style={styles.sheetOptionRow}
              >
                <Text style={styles.sheetOptionText}>{t('umedaCreation.edit')}</Text>
              </Pressable>
              {isSafeExternalUrl(actionTarget.url) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { const u = actionTarget.url!; setActionTarget(null); openUrl(u); }}
                  style={styles.sheetOptionRow}
                >
                  <Text style={styles.sheetOptionText}>{t('umedaCreation.mobile.openLink')}</Text>
                </Pressable>
              ) : null}
              {isSafeExternalUrl(actionTarget.cloud_ref?.web_url) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { const u = actionTarget.cloud_ref!.web_url!; setActionTarget(null); openUrl(u); }}
                  style={styles.sheetOptionRow}
                >
                  <Text style={styles.sheetOptionText}>{t('umedaCreation.mobile.openCloud')}</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => { const a = actionTarget; setActionTarget(null); handleDelete(a); }}
                style={styles.sheetOptionRow}
              >
                <Text style={styles.sheetOptionTextDanger}>{t('umedaCreation.delete')}</Text>
              </Pressable>
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* Android / Fallback Kind Picker Modal */}
      {kindPickerOpen ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setKindPickerOpen(false)}>
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.templates.kindLabel')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setKindPickerOpen(false)} style={styles.iconBtn}>
                <X size={iconSize.md} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetList}>
              <Pressable
                accessibilityRole="button"
                onPress={() => { setKindFilter('all'); setKindPickerOpen(false); }}
                style={[styles.sheetOptionRow, kindFilter === 'all' && styles.sheetOptionRowActive]}
              >
                <Text style={styles.sheetOptionText}>{t('umedaCreation.kind.allTypes')}</Text>
                {kindFilter === 'all' ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
              </Pressable>
              {filterKinds.map((k) => (
                <Pressable
                  key={k}
                  accessibilityRole="button"
                  onPress={() => { setKindFilter(k); setKindPickerOpen(false); }}
                  style={[styles.sheetOptionRow, kindFilter === k && styles.sheetOptionRowActive]}
                >
                  <Text style={styles.sheetOptionText}>{t(`umedaCreation.assetKind.${k}`)}</Text>
                  {kindFilter === k ? <Check size={iconSize.md} strokeWidth={iconStroke.medium} color={colors.activeGlyph} /> : null}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {/* Create / Edit Asset Modal */}
      <Modal visible={modalOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setModalOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>
              {editingId ? t('umedaCreation.mobile.editAsset') : t('umedaCreation.assets.add')}
            </Text>
            <Pressable accessibilityRole="button" onPress={() => setModalOpen(false)} style={styles.iconBtn}>
              <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.modalBody}>
            <Text style={styles.fieldLabel}>{t('umedaCreation.templates.kindLabel')}</Text>
            <View style={styles.wrapChipsRow}>
              {formKinds.map((k) => (
                <MainWindowOptionButton
                  key={k}
                  label={t(`umedaCreation.assetKind.${k}`)}
                  selected={formKind === k}
                  onPress={() => setFormKind(k)}
                />
              ))}
            </View>

            <Text style={styles.fieldLabel}>{t('umedaCreation.assets.titlePlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={formTitle}
              onChangeText={setFormTitle}
              placeholder={t('umedaCreation.assets.titlePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />

            <Text style={styles.fieldLabel}>{t('umedaCreation.assets.urlPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={formUrl}
              onChangeText={setFormUrl}
              placeholder={t('umedaCreation.assets.urlPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
              keyboardType="url"
            />

            <Text style={styles.fieldLabel}>{t('umedaCreation.mobile.cloudUrlPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={formCloudUrl}
              onChangeText={setFormCloudUrl}
              placeholder={t('umedaCreation.mobile.cloudUrlPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
              keyboardType="url"
            />

            <Text style={styles.fieldLabel}>{t('umedaCreation.form.tagsPlaceholder')}</Text>
            <TextInput
              style={styles.input}
              value={formTags}
              onChangeText={setFormTags}
              placeholder={t('umedaCreation.form.tagsPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />

            <Text style={styles.fieldLabel}>{t('umedaCreation.assets.descPlaceholder')}</Text>
            <TextInput
              style={styles.multilineInput}
              value={formDesc}
              onChangeText={setFormDesc}
              placeholder={t('umedaCreation.assets.descPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              multiline
              textAlignVertical="top"
            />
          </ScrollView>
          <View style={styles.modalFooter}>
            <MainWindowActionButton action={{ label: t('umedaCreation.cancel'), onPress: () => setModalOpen(false) }} grow />
            <MainWindowActionButton action={{ label: t('umedaCreation.save'), tone: 'primary', busy, onPress: () => void handleSave() }} grow />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  scrollContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  countText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  dropdownPill: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  dropdownPillActive: {
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceChip,
  },
  dropdownText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  dropdownTextActive: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  wrapChipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  centerBox: { paddingVertical: spacing.xxl, alignItems: 'center', justifyContent: 'center' },
  groupCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: spacing.md,
    backgroundColor: colors.border,
  },
  assetRowWrap: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    paddingVertical: spacing.md,
    gap: spacing.xs,
  },
  assetRowMain: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  pressed: { opacity: 0.78 },
  cardTopRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  kindChip: {
    backgroundColor: colors.surfaceChip,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  kindChipText: {
    fontSize: typeScale.micro,
    lineHeight: lineHeight.micro,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
  },
  cardTitle: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  descText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  metaFooterRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  inlineMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1, minWidth: 0 },
  metaText: {
    flex: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  modalRoot: { flex: 1, backgroundColor: colors.surface },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  modalTitle: {
    flex: 1,
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  sheetList: { padding: spacing.lg, gap: spacing.xs },
  sheetOptionRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    borderRadius: radius.container,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sheetOptionRowActive: {
    backgroundColor: colors.surfaceChip,
    borderColor: colors.borderStrong,
  },
  sheetOptionText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  sheetOptionTextDanger: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: colors.destructive,
  },
  modalBody: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xxl },
  modalFooter: {
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  fieldLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  input: {
    minHeight: 44,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  multilineInput: {
    minHeight: 108,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
});
