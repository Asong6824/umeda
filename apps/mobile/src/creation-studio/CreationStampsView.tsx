import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import { Check, Plus, RefreshCw, Trash2, X } from 'lucide-react-native';
import {
  DEFAULT_STAMP_RELATION_ROLES,
  STAMP_REGIONS,
  nextStampCollectionId,
  isPlaceholderStampImage,
  normalizeStationId,
  type StampMemoryEntry,
  type StampRegion,
  type StampStudioState,
} from '@umeda/maker-shared/stamp-studio';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';
import { Text, TextInput } from '@/components/AppText';
import { MainWindowActionButton, MainWindowEmptyState, MainWindowOptionButton } from '@/components/MobilePrimitives';
import {
  fontWeight,
  iconSize,
  iconStroke,
  lineHeight,
  radius,
  spacing,
  typeScale,
  useTheme,
  useThemedStyles,
  type ThemeColors,
} from '@/theme';

interface CreationStampsViewProps {
  selectedStampId: string | null;
  onSelectStamp: (id: string | null) => void;
  splitPane: boolean;
  listWidth: number;
  createSignal: number;
  query: string;
  version: number;
  execute: (req: CreationRequest) => Promise<CreationResponse>;
  onRefresh: () => void;
}

function todaySlashDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function parseCsvList(raw: string): string[] {
  return [...new Set(raw.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean))];
}

export function CreationStampsView({
  selectedStampId,
  onSelectStamp,
  splitPane,
  listWidth,
  createSignal,
  query,
  version,
  execute,
  onRefresh,
}: CreationStampsViewProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const [state, setState] = useState<StampStudioState>({
    stations: [],
    stamps: [],
    routes: [],
    journeys: [],
  });
  const [loading, setLoading] = useState(true);
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<string | null>(null);

  // Active editor state with dirty guard
  const hydratedKeyRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const markDirty = useCallback(() => {
    dirtyRef.current = true;
  }, []);

  const [editDate, setEditDate] = useState('');
  const [editCollectedAt, setEditCollectedAt] = useState('');
  const [editImgStamp, setEditImgStamp] = useState('');
  const [editImgStation, setEditImgStation] = useState('');
  const [editImgContext, setEditImgContext] = useState('');
  const [editStory, setEditStory] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editRoles, setEditRoles] = useState<string[]>([]);
  const [editCompanions, setEditCompanions] = useState('');
  const [editHighlights, setEditHighlights] = useState('');
  const [editMemories, setEditMemories] = useState<StampMemoryEntry[]>([]);
  const [editPublishEnabled, setEditPublishEnabled] = useState(true);

  const [newMemContent, setNewMemContent] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newStName, setNewStName] = useState('');
  const [newStId, setNewStId] = useState('');
  const [newStRegion, setNewStRegion] = useState<StampRegion>('近畿');
  const [newStPref, setNewStPref] = useState('');
  const [newStLine, setNewStLine] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await execute({ operation: 'list_stamps_state' });
      if (res.stamps_state) setState(res.stamps_state);
    } finally {
      setLoading(false);
    }
  }, [execute]);

  useEffect(() => {
    void loadData();
  }, [loadData, version]);

  useEffect(() => {
    if (createSignal > 0) {
      setNewStName('');
      setNewStId('');
      setNewStRegion('近畿');
      setNewStPref('');
      setNewStLine('');
      setCreateOpen(true);
    }
  }, [createSignal]);

  const stationsById = useMemo(
    () => new Map(state.stations.map((s) => [s.id, s])),
    [state.stations],
  );

  const activeStamp = useMemo(
    () => (selectedStampId ? state.stamps.find((s) => s.id === selectedStampId) ?? null : null),
    [state.stamps, selectedStampId],
  );
  const activeStation = useMemo(
    () => (activeStamp ? stationsById.get(activeStamp.station_id) ?? null : null),
    [activeStamp, stationsById],
  );

  useEffect(() => {
    if (!activeStamp || !activeStation) {
      hydratedKeyRef.current = null;
      dirtyRef.current = false;
      return;
    }
    const key = `${activeStamp.id}:${activeStamp.updated_at}`;
    if (hydratedKeyRef.current && hydratedKeyRef.current.startsWith(`${activeStamp.id}:`)) {
      if (dirtyRef.current || hydratedKeyRef.current === key) return;
    }
    hydratedKeyRef.current = key;
    dirtyRef.current = false;

    setEditDate(activeStamp.date);
    setEditCollectedAt(activeStamp.collected_at ?? '');
    setEditImgStamp(activeStamp.images.stamp);
    setEditImgStation(activeStamp.images.station ?? '');
    setEditImgContext(activeStamp.images.context ?? '');
    setEditStory(activeStamp.story);
    setEditNote(activeStamp.note ?? '');
    setEditRoles(activeStamp.relation_roles);
    setEditCompanions((activeStamp.companions ?? []).join(', '));
    setEditHighlights((activeStamp.highlights ?? []).join(', '));
    setEditMemories(activeStamp.memories);
    setEditPublishEnabled(activeStamp.publish_enabled);
    setNewMemContent('');
  }, [activeStamp, activeStation]);

  const withStoryCount = useMemo(
    () => state.stamps.filter((s) => s.story.trim().length > 0).length,
    [state.stamps],
  );

  const filteredStamps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.stamps.filter((rec) => {
      const st = stationsById.get(rec.station_id);
      if (regionFilter !== 'all' && st?.region !== regionFilter) return false;
      if (!q) return true;
      return (
        rec.id.toLowerCase().includes(q)
        || rec.station_id.toLowerCase().includes(q)
        || (st?.name.toLowerCase().includes(q) ?? false)
        || (st?.prefecture.toLowerCase().includes(q) ?? false)
        || rec.story.toLowerCase().includes(q)
      );
    });
  }, [state.stamps, stationsById, regionFilter, query]);

  // Station names repeat across lines/prefectures; only then does a row need a disambiguator.
  const duplicatedStationNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rec of state.stamps) {
      const name = stationsById.get(rec.station_id)?.name ?? rec.station_id;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n > 1).map(([name]) => name));
  }, [state.stamps, stationsById]);

  const activeRoutes = useMemo(() => {
    if (!activeStation) return [];
    return state.routes.filter(
      (r) => r.from_station_id === activeStation.id || r.to_station_id === activeStation.id,
    );
  }, [state.routes, activeStation]);

  const saveCurrent = async (): Promise<boolean> => {
    if (!activeStamp || !activeStation) return false;
    setBusy(true);
    try {
      const res = await execute({
        operation: 'upsert_stamp',
        stamp: {
          id: activeStamp.id,
          station_id: activeStation.id,
          date: editDate.trim() || todaySlashDate(),
          date_placeholder: editDate.trim() === '2026/05/25' ? activeStamp.date_placeholder : false,
          collected_at: editCollectedAt.trim(),
          images: {
            stamp: editImgStamp.trim(),
            station: editImgStation.trim(),
            context: editImgContext.trim(),
            album: activeStamp.images.album ?? [],
          },
          story: editStory,
          note: editNote.trim(),
          relation_roles: editRoles,
          companions: parseCsvList(editCompanions),
          highlights: parseCsvList(editHighlights),
          memories: editMemories,
          publish_enabled: editPublishEnabled,
        },
      });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.errors.saveFailed'), res.hint);
        return false;
      }
      dirtyRef.current = false;
      hydratedKeyRef.current = null;
      onRefresh();
      await loadData();
      return true;
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (activeStamp && dirtyRef.current) {
      const ok = await saveCurrent();
      if (!ok) return;
    }
    setPublishing(true);
    try {
      const res = await execute({ operation: 'publish_stamps' });
      if (res.ok === false) {
        Alert.alert(t('umedaCreation.blog.publishFailed'), res.hint || t('umedaCreation.errors.saveFailed'));
        return;
      }
      onRefresh();
      await loadData();
      Alert.alert(
        t('umedaCreation.blog.publishSuccess'),
        t('umedaCreation.stamps.publishedSummary', { count: res.published_count ?? 0 }),
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleUploadPhoto = async (slot: 'stamp' | 'station' | 'context') => {
    if (!activeStation) return;
    setUploadingSlot(slot);
    try {
      const picker = await import('expo-image-picker');
      const picked = await picker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        base64: true,
        quality: 0.9,
      });
      if (picked.canceled || !picked.assets?.[0]?.base64) return;
      const asset = picked.assets[0];
      const res = await execute({
        operation: 'upload_stamp_image',
        station_id: activeStation.id,
        slot,
        data_base64: asset.base64 ?? undefined,
        file_name: asset.fileName || `${activeStation.id}-${slot}.jpg`,
        mime_type: asset.mimeType || 'image/jpeg',
      });
      if (res.ok === false || !res.uploaded_media?.url) {
        Alert.alert(t('umedaCreation.blog.uploadFailed'), res.hint || t('umedaCreation.errors.saveFailed'));
        return;
      }
      markDirty();
      if (slot === 'stamp') setEditImgStamp(res.uploaded_media.url);
      else if (slot === 'station') setEditImgStation(res.uploaded_media.url);
      else setEditImgContext(res.uploaded_media.url);
    } finally {
      setUploadingSlot(null);
    }
  };

  const handleAppendMemory = () => {
    const text = newMemContent.trim();
    if (!text) return;
    markDirty();
    setEditMemories((prev) => [
      { id: `mem-${Date.now().toString(36)}`, date: todaySlashDate(), content: text },
      ...prev,
    ]);
    setNewMemContent('');
  };

  const handleDeleteStation = () => {
    if (!activeStation || !activeStamp) return;
    Alert.alert(
      t('umedaCreation.stamps.deleteConfirmTitle'),
      t('umedaCreation.stamps.deleteConfirmDesc', { name: activeStation.name }),
      [
        { text: t('umedaCreation.cancel'), style: 'cancel' },
        {
          text: t('umedaCreation.delete'),
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy(true);
              try {
                await execute({ operation: 'delete_station', id: activeStation.id });
                onSelectStamp(null);
                onRefresh();
                await loadData();
              } finally {
                setBusy(false);
              }
            })();
          },
        },
      ],
    );
  };

  const handleCreateStation = async () => {
    const id = normalizeStationId(newStId || newStName);
    if (!id || !newStName.trim()) {
      Alert.alert(t('umedaCreation.mobile.titleRequired'));
      return;
    }
    setBusy(true);
    try {
      await execute({
        operation: 'upsert_station',
        station: {
          id,
          name: newStName.trim(),
          line: newStLine.trim(),
          city: '',
          prefecture: newStPref.trim(),
          region: newStRegion,
          stamp_status: 'active',
        },
      });
      const recRes = await execute({
        operation: 'upsert_stamp',
        stamp: {
          id: nextStampCollectionId(state.stamps),
          station_id: id,
          date: todaySlashDate(),
          images: { stamp: '' },
          story: '',
          size: 'square',
          publish_enabled: true,
        },
      });
      setCreateOpen(false);
      onRefresh();
      await loadData();
      if (recRes.stamp?.id) onSelectStamp(recRes.stamp.id);
    } finally {
      setBusy(false);
    }
  };

  const renderListPane = () => (
    <View style={[styles.listPane, splitPane && { width: listWidth, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border }]}>
      <View style={styles.listToolbar} testID="creation.stamps.summary">
        <Text numberOfLines={1} style={styles.summaryText}>
          {t('umedaCreation.stamps.summaryLine', { total: state.stamps.length, storied: withStoryCount })}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={publishing || state.stamps.length === 0}
          onPress={() => { void handlePublish(); }}
          style={styles.publishChip}
          testID="creation.stamps.publish"
        >
          {publishing ? (
            <ActivityIndicator size="small" color={colors.ctaText} />
          ) : (
            <RefreshCw size={iconSize.xs} strokeWidth={iconStroke.medium} color={colors.ctaText} />
          )}
          <Text style={styles.publishChipLabel}>{t('umedaCreation.stamps.publishSnapshot')}</Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        <MainWindowOptionButton
          label={t('umedaCreation.kind.all')}
          selected={regionFilter === 'all'}
          onPress={() => setRegionFilter('all')}
        />
        {STAMP_REGIONS.map((reg) => (
          <MainWindowOptionButton
            key={reg}
            label={reg}
            selected={regionFilter === reg}
            onPress={() => setRegionFilter(reg)}
          />
        ))}
      </ScrollView>

      {loading && state.stamps.length === 0 ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : filteredStamps.length === 0 ? (
        <View style={styles.emptyWrap}>
          <MainWindowEmptyState
            title={t('umedaCreation.stamps.emptyTitle')}
            copy={t('umedaCreation.stamps.emptyHint')}
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.listContent}>
          {filteredStamps.map((rec) => {
            const st = stationsById.get(rec.station_id);
            const stationName = st?.name ?? rec.station_id;
            const active = rec.id === selectedStampId;
            const disambiguator = duplicatedStationNames.has(stationName)
              ? [st?.prefecture, st?.line].filter(Boolean).join(' · ')
              : '';
            // P1: at most one data-quality flag; #id, roles and story live in the detail.
            const flag = isPlaceholderStampImage(rec.images.stamp)
              ? t('umedaCreation.stamps.flagLocalImage')
              : rec.date_placeholder
                ? t('umedaCreation.stamps.flagPlaceholderDate')
                : null;
            return (
              <Pressable
                key={rec.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => onSelectStamp(rec.id)}
                style={[styles.stampRow, active && styles.stampRowActive]}
                testID={`creation.stamps.row.${rec.id}`}
              >
                <View style={styles.stampRowText}>
                  <Text numberOfLines={1} style={styles.rowTitle}>{stationName}</Text>
                  {disambiguator ? <Text numberOfLines={1} style={styles.rowMeta}>{disambiguator}</Text> : null}
                </View>
                {flag ? <Text style={styles.rowFlag}>{flag}</Text> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );

  const renderDetailPane = () => {
    if (!activeStamp || !activeStation) {
      return (
        <View style={styles.emptyWrap}>
          <MainWindowEmptyState
            title={t('umedaCreation.site.stamps')}
            copy={t('umedaCreation.stamps.selectPrompt')}
          />
        </View>
      );
    }

    return (
      <KeyboardAvoidingView
        style={styles.detailPane}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.detailTopBar}>
          <View style={styles.detailTitleWrap}>
            <Text numberOfLines={1} style={styles.detailStationName}>
              {activeStation.name}
            </Text>
            <Text numberOfLines={1} style={styles.rowMeta}>
              #{activeStamp.id} · {activeStation.prefecture} · {activeStation.line}
            </Text>
          </View>
          <View style={styles.detailActions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => { void saveCurrent(); }}
              style={styles.secondaryBtn}
              testID="creation.stamps.save"
            >
              <Check size={iconSize.xs} strokeWidth={iconStroke.medium} color={colors.textPrimary} />
              <Text style={styles.secondaryBtnText}>{t('umedaCreation.save')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={publishing || busy}
              onPress={() => { void handlePublish(); }}
              style={styles.publishChip}
              testID="creation.stamps.publishDetail"
            >
              <Text style={styles.publishChipLabel}>{t('umedaCreation.blog.publishShort')}</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.editorScroll} keyboardShouldPersistTaps="handled">
          <View style={styles.sectionCard}>
            <Text style={styles.sectionLabel}>{t('umedaCreation.stamps.photosSection')}</Text>
            <View style={styles.chipWrap}>
              <MainWindowOptionButton
                label={uploadingSlot === 'stamp' ? t('umedaCreation.blog.uploading') : t('umedaCreation.stamps.uploadStamp')}
                selected={Boolean(editImgStamp)}
                onPress={() => { void handleUploadPhoto('stamp'); }}
              />
              <MainWindowOptionButton
                label={uploadingSlot === 'station' ? t('umedaCreation.blog.uploading') : t('umedaCreation.stamps.uploadStation')}
                selected={Boolean(editImgStation)}
                onPress={() => { void handleUploadPhoto('station'); }}
              />
              <MainWindowOptionButton
                label={uploadingSlot === 'context' ? t('umedaCreation.blog.uploading') : t('umedaCreation.stamps.uploadContext')}
                selected={Boolean(editImgContext)}
                onPress={() => { void handleUploadPhoto('context'); }}
              />
            </View>
            <Text style={styles.fieldLabel}>{t('umedaCreation.stamps.dateLabel')}</Text>
            <TextInput
              style={styles.input}
              value={editDate}
              onChangeText={(v) => { markDirty(); setEditDate(v); }}
              placeholder="YYYY/MM/DD"
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.stamps.collectedAtLabel')}</Text>
            <TextInput
              style={styles.input}
              value={editCollectedAt}
              onChangeText={(v) => { markDirty(); setEditCollectedAt(v); }}
              placeholder={t('umedaCreation.stamps.collectedAtPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
          </View>

          <View style={styles.sectionCard}>
            <Text style={styles.sectionLabel}>{t('umedaCreation.stamps.relationSection')}</Text>
            <View style={styles.chipWrap}>
              {DEFAULT_STAMP_RELATION_ROLES.map((role) => {
                const active = editRoles.includes(role);
                return (
                  <MainWindowOptionButton
                    key={role}
                    label={role}
                    selected={active}
                    onPress={() => {
                      markDirty();
                      setEditRoles((prev) =>
                        active ? prev.filter((r) => r !== role) : [...prev, role],
                      );
                    }}
                  />
                );
              })}
            </View>
            <Text style={styles.fieldLabel}>{t('umedaCreation.stamps.companionsLabel')}</Text>
            <TextInput
              style={styles.input}
              value={editCompanions}
              onChangeText={(v) => { markDirty(); setEditCompanions(v); }}
              placeholder={t('umedaCreation.stamps.companionsPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.stamps.highlightsLabel')}</Text>
            <TextInput
              style={styles.input}
              value={editHighlights}
              onChangeText={(v) => { markDirty(); setEditHighlights(v); }}
              placeholder={t('umedaCreation.stamps.highlightsPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
          </View>

          <View style={styles.sectionCard}>
            <Text style={styles.sectionLabel}>{t('umedaCreation.stamps.storyLabel')}</Text>
            <TextInput
              style={styles.storyEditor}
              value={editStory}
              onChangeText={(v) => { markDirty(); setEditStory(v); }}
              placeholder={t('umedaCreation.stamps.storyPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              multiline
              textAlignVertical="top"
              testID="creation.stamps.edit.story"
            />
            <Text style={styles.fieldLabel}>{t('umedaCreation.stamps.noteLabel')}</Text>
            <TextInput
              style={styles.input}
              value={editNote}
              onChangeText={(v) => { markDirty(); setEditNote(v); }}
              placeholder={t('umedaCreation.stamps.notePlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
            />
          </View>

          <View style={styles.sectionCard}>
            <Text style={styles.sectionLabel}>
              {t('umedaCreation.stamps.memoriesSection', { count: editMemories.length })}
            </Text>
            <View style={styles.memoryAddRow}>
              <TextInput
                style={[styles.input, styles.memoryInput]}
                value={newMemContent}
                onChangeText={setNewMemContent}
                placeholder={t('umedaCreation.stamps.addMemoryPlaceholder')}
                placeholderTextColor={colors.textPlaceholder}
              />
              <Pressable accessibilityRole="button" onPress={handleAppendMemory} style={styles.secondaryBtn}>
                <Plus size={iconSize.xs} strokeWidth={iconStroke.medium} color={colors.textPrimary} />
                <Text style={styles.secondaryBtnText}>{t('umedaCreation.stamps.addMemoryBtn')}</Text>
              </Pressable>
            </View>
            {editMemories.map((mem) => (
              <View key={mem.id} style={styles.memoryRow}>
                <Text style={styles.rowMeta}>{mem.date}{mem.title ? ` · ${mem.title}` : ''}</Text>
                <Text style={styles.rowExcerpt}>{mem.content}</Text>
              </View>
            ))}
          </View>

          {activeRoutes.length > 0 ? (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionLabel}>
                {t('umedaCreation.stamps.routesSection', { count: activeRoutes.length })}
              </Text>
              {activeRoutes.map((r) => {
                const otherId = r.from_station_id === activeStation.id ? r.to_station_id : r.from_station_id;
                const other = stationsById.get(otherId);
                return (
                  <View key={r.id} style={styles.memoryRow}>
                    <Text style={styles.rowTitle}>{other?.name ?? otherId}</Text>
                    <Text style={styles.rowMeta}>
                      {r.line || ''} {r.duration ? `· ${r.duration}` : ''}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}

          <View style={styles.chipWrap}>
            <MainWindowOptionButton
              label={t('umedaCreation.blog.togglePublish')}
              selected={editPublishEnabled}
              onPress={() => { markDirty(); setEditPublishEnabled((v) => !v); }}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={handleDeleteStation}
            style={styles.deleteBtn}
            testID="creation.stamps.delete"
          >
            <Trash2 size={iconSize.sm} strokeWidth={iconStroke.regular} color={colors.destructive} />
            <Text style={styles.deleteBtnText}>{t('umedaCreation.stamps.deleteStation')}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    );
  };

  return (
    <View style={styles.root}>
      {splitPane ? (
        <View style={styles.splitRow}>
          {renderListPane()}
          <View style={styles.detailWrap}>{renderDetailPane()}</View>
        </View>
      ) : selectedStampId ? (
        renderDetailPane()
      ) : (
        renderListPane()
      )}

      <Modal visible={createOpen} animationType="slide" transparent onRequestClose={() => setCreateOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaCreation.stamps.newStation')}</Text>
              <Pressable accessibilityRole="button" onPress={() => setCreateOpen(false)}>
                <X size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
              </Pressable>
            </View>
            <TextInput
              style={styles.input}
              value={newStName}
              onChangeText={setNewStName}
              placeholder="奈良駅"
              placeholderTextColor={colors.textPlaceholder}
            />
            <TextInput
              style={styles.input}
              value={newStId}
              onChangeText={setNewStId}
              placeholder="station-id (e.g. nara)"
              placeholderTextColor={colors.textPlaceholder}
              autoCapitalize="none"
            />
            <TextInput
              style={styles.input}
              value={newStPref}
              onChangeText={setNewStPref}
              placeholder="都道府県（例：奈良県）"
              placeholderTextColor={colors.textPlaceholder}
            />
            <TextInput
              style={styles.input}
              value={newStLine}
              onChangeText={setNewStLine}
              placeholder="所属路線（例：大和路線）"
              placeholderTextColor={colors.textPlaceholder}
            />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipWrap}>
              {STAMP_REGIONS.map((reg) => (
                <MainWindowOptionButton
                  key={reg}
                  label={reg}
                  selected={newStRegion === reg}
                  onPress={() => setNewStRegion(reg)}
                />
              ))}
            </ScrollView>
            <View style={styles.modalFooter}>
              <MainWindowActionButton
                action={{ label: t('umedaCreation.cancel'), tone: 'secondary', onPress: () => setCreateOpen(false) }}
              />
              <MainWindowActionButton
                action={{ label: t('umedaCreation.blog.createConfirm'), tone: 'primary', onPress: () => { void handleCreateStation(); } }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  splitRow: { flex: 1, flexDirection: 'row' },
  listPane: { flex: 1, backgroundColor: colors.surface },
  detailWrap: { flex: 1, backgroundColor: colors.surface },
  detailPane: { flex: 1, backgroundColor: colors.surface },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyWrap: { flex: 1, padding: spacing.lg, justifyContent: 'center' },
  listToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  summaryText: {
    flex: 1,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  publishChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.cta,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  publishChipLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.ctaText,
  },
  filterRow: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    gap: spacing.xs,
  },
  listContent: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  stampRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: radius.control,
  },
  stampRowActive: {
    backgroundColor: colors.surfaceChip,
  },
  stampRowText: { flex: 1, minWidth: 0, gap: 2 },
  rowFlag: {
    flexShrink: 0,
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  rowTitle: {
    flex: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  rowMeta: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  rowExcerpt: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textSecondary,
  },
  detailTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  detailTitleWrap: { flex: 1, minWidth: 0, gap: 2 },
  detailStationName: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  detailActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  secondaryBtnText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: colors.textPrimary,
  },
  editorScroll: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  sectionCard: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.container,
    padding: spacing.md,
    gap: spacing.sm,
  },
  sectionLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.semibold,
    color: colors.textTertiary,
  },
  fieldLabel: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: colors.textTertiary,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.control,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  storyEditor: {
    minHeight: 160,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius.control,
    padding: spacing.md,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: colors.textPrimary,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  memoryAddRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  memoryInput: { flex: 1 },
  memoryRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.xs,
    gap: 2,
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  deleteBtnText: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: colors.destructive,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.container,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: typeScale.title,
    lineHeight: lineHeight.title,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    paddingTop: spacing.sm,
  },
});
