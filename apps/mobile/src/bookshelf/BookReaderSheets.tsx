import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  Bookmark,
  BookOpen,
  Check,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react-native';
import { Text, TextInput } from '@/components/AppText';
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
import type {
  BookReaderTheme,
  EpubFontFamily,
  EpubLayoutMode,
  NativeSearchResult,
  NativeTocItem,
  PdfDisplayMode,
} from '../../modules/umeda-book-reader/src';
import type {
  ReaderAnnotation,
  ReaderAnnotationColor,
} from '../../../../packages/kos-workbench/src/reader/model';
import type { BookReaderPrefs } from './readerPrefs';

export function highlightSwatchColor(colors: ThemeColors, color: ReaderAnnotationColor): string {
  switch (color) {
    case 'red': return colors.taskTagRed;
    case 'blue': return colors.taskTagBlue;
    case 'green': return colors.taskTagGreen;
    default: return colors.taskTagYellow;
  }
}

function SheetHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  return (
    <View style={styles.sheetHeader}>
      <Text numberOfLines={1} style={styles.sheetTitle}>{title}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('shared.close')}
        onPress={onClose}
        style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
      >
        <X color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
      </Pressable>
    </View>
  );
}

export function ReaderTocSheet({
  visible,
  items,
  onSelect,
  onClose,
}: {
  visible: boolean;
  items: NativeTocItem[];
  onSelect: (item: NativeTocItem) => void;
  onClose: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.sheetRoot}>
        <SheetHeader title={t('umedaBookshelf.toc')} onClose={onClose} />
        {!items.length ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>{t('umedaBookshelf.noToc')}</Text>
          </View>
        ) : (
          <FlatList
            data={items}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => { onSelect(item); onClose(); }}
                style={({ pressed }) => [
                  styles.tocRow,
                  { paddingLeft: spacing.lg + Math.min(item.depth, 4) * spacing.lg },
                  pressed && styles.pressed,
                ]}
              >
                <Text numberOfLines={2} style={item.depth === 0 ? styles.tocLabelPrimary : styles.tocLabelNested}>
                  {item.label}
                </Text>
                {typeof item.page === 'number' && (
                  <Text style={styles.metaText}>{item.page}</Text>
                )}
              </Pressable>
            )}
          />
        )}
      </View>
    </Modal>
  );
}

export function ReaderSearchSheet({
  visible,
  searching,
  results,
  onSearch,
  onSelect,
  onClose,
}: {
  visible: boolean;
  searching: boolean;
  results: NativeSearchResult[];
  onSearch: (query: string) => void;
  onSelect: (result: NativeSearchResult) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const [query, setQuery] = useState('');

  const submit = () => {
    const trimmed = query.trim();
    if (trimmed) onSearch(trimmed);
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.sheetRoot} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SheetHeader title={t('umedaBookshelf.searchInBook')} onClose={onClose} />
        <View style={styles.searchBarRow}>
          <View style={styles.searchInputWrap}>
            <Search color={colors.textSecondary} size={iconSize.md} strokeWidth={iconStroke.regular} />
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={submit}
              placeholder={t('umedaBookshelf.searchInBookPlaceholder')}
              placeholderTextColor={colors.textPlaceholder}
              returnKeyType="search"
              autoFocus
            />
            {query.length > 0 && (
              <Pressable onPress={() => setQuery('')} style={styles.clearBtn}>
                <X color={colors.textSecondary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
              </Pressable>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={submit}
            style={({ pressed }) => [styles.primaryPillBtn, pressed && styles.pressed]}
          >
            <Text style={styles.primaryPillText}>{t('umedaWork.search')}</Text>
          </Pressable>
        </View>
        {searching ? (
          <View style={styles.emptyBox}>
            <ActivityIndicator color={colors.textSecondary} />
          </View>
        ) : !results.length ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>
              {query.trim() ? t('umedaBookshelf.noSearchMatches') : t('umedaBookshelf.searchInBookHint')}
            </Text>
          </View>
        ) : (
          <FlatList
            data={results}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => { onSelect(item); onClose(); }}
                style={({ pressed }) => [styles.cardRow, pressed && styles.pressed]}
              >
                <Text style={styles.metaText}>{item.positionLabel}</Text>
                <Text numberOfLines={3} style={styles.bodySmallText}>{item.excerpt}</Text>
              </Pressable>
            )}
          />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function ReaderAnnotationsSheet({
  visible,
  annotations,
  onJump,
  onDelete,
  onExportExcerpt,
  onAskAi,
  onClose,
}: {
  visible: boolean;
  annotations: ReaderAnnotation[];
  onJump: (annotation: ReaderAnnotation) => void;
  onDelete: (annotationId: string) => void;
  onExportExcerpt: (annotation: ReaderAnnotation) => void;
  onAskAi: (annotation: ReaderAnnotation) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.sheetRoot}>
        <SheetHeader title={`${t('umedaBookshelf.annotations')} · ${annotations.length}`} onClose={onClose} />
        {!annotations.length ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>{t('umedaBookshelf.noAnnotations')}</Text>
          </View>
        ) : (
          <FlatList
            data={annotations}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            renderItem={({ item }) => (
              <View style={styles.annotationCard}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => { onJump(item); onClose(); }}
                  style={({ pressed }) => [styles.annotationMain, pressed && styles.pressed]}
                >
                  <View style={styles.annotationTopRow}>
                    <View style={[styles.colorDot, { backgroundColor: highlightSwatchColor(colors, item.color) }]} />
                    <Text style={styles.metaText}>{item.positionLabel || item.location}</Text>
                  </View>
                  <Text numberOfLines={4} style={styles.quoteText}>{item.text}</Text>
                  {!!item.note && <Text style={styles.noteText}>{item.note}</Text>}
                </Pressable>
                <View style={styles.annotationActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onExportExcerpt(item)}
                    style={({ pressed }) => [styles.subtleActionBtn, pressed && styles.pressed]}
                  >
                    <Bookmark color={colors.textSecondary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
                    <Text style={styles.subtleActionText}>{t('umedaBookshelf.saveExcerpt')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => { onClose(); onAskAi(item); }}
                    style={({ pressed }) => [styles.subtleActionBtn, pressed && styles.pressed]}
                  >
                    <Sparkles color={colors.textSecondary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
                    <Text style={styles.subtleActionText}>{t('umedaBookshelf.askAi')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('umedaBookshelf.deleteAnnotation')}
                    onPress={() => onDelete(item.id)}
                    style={({ pressed }) => [styles.iconActionBtn, pressed && styles.pressed]}
                  >
                    <Trash2 color={colors.textSecondary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
                  </Pressable>
                </View>
              </View>
            )}
          />
        )}
      </View>
    </Modal>
  );
}

export function ReaderAppearanceSheet({
  visible,
  format,
  isWide,
  prefs,
  onChange,
  onClose,
}: {
  visible: boolean;
  format: 'pdf' | 'epub';
  isWide: boolean;
  prefs: BookReaderPrefs;
  onChange: (patch: Partial<BookReaderPrefs>) => void;
  onClose: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();

  const themes: Array<{ key: 'auto' | BookReaderTheme; label: string }> = [
    { key: 'auto', label: t('umedaBookshelf.themeAuto') },
    { key: 'paper', label: t('umedaBookshelf.themePaper') },
    { key: 'white', label: t('umedaBookshelf.themeWhite') },
    { key: 'sepia', label: t('umedaBookshelf.themeSepia') },
    { key: 'dark', label: t('umedaBookshelf.themeDark') },
  ];

  const pdfModes: Array<{ key: PdfDisplayMode; label: string }> = [
    { key: 'continuous', label: t('umedaBookshelf.pdfContinuous') },
    { key: 'singlePage', label: t('umedaBookshelf.pdfSinglePage') },
    ...(isWide ? [{ key: 'twoUp' as const, label: t('umedaBookshelf.pdfTwoUp') }] : []),
  ];

  const epubLayouts: Array<{ key: EpubLayoutMode; label: string }> = [
    { key: 'paginated', label: t('umedaBookshelf.epubPaginated') },
    { key: 'scrolled', label: t('umedaBookshelf.epubScrolled') },
  ];

  const epubFonts: Array<{ key: EpubFontFamily; label: string }> = [
    { key: 'serif', label: t('umedaBookshelf.fontSerif') },
    { key: 'hei', label: t('umedaBookshelf.fontHei') },
    { key: 'sans', label: t('umedaBookshelf.fontSans') },
  ];

  const lineHeights: Array<{ value: number; label: string }> = [
    { value: 1.5, label: t('umedaBookshelf.lineHeightTight') },
    { value: 1.75, label: t('umedaBookshelf.lineHeightComfort') },
    { value: 2.0, label: t('umedaBookshelf.lineHeightRelaxed') },
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.sheetRoot}>
        <SheetHeader title={t('umedaBookshelf.appearanceTitle')} onClose={onClose} />
        <ScrollView contentContainerStyle={styles.settingsContent}>
          <Text style={styles.groupHeading}>{t('umedaBookshelf.themeLabel')}</Text>
          <View style={styles.chipWrap}>
            {themes.map((item) => {
              const active = prefs.theme === item.key;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  onPress={() => onChange({ theme: item.key })}
                  style={[styles.optionChip, active && styles.optionChipActive]}
                >
                  <Text style={active ? styles.optionChipTextActive : styles.optionChipText}>{item.label}</Text>
                </Pressable>
              );
            })}
          </View>

          {format === 'pdf' ? (
            <>
              <Text style={styles.groupHeading}>{t('umedaBookshelf.layoutLabel')}</Text>
              <View style={styles.segmentedRow}>
                {pdfModes.map((item) => {
                  const active = prefs.pdfDisplayMode === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      onPress={() => onChange({ pdfDisplayMode: item.key })}
                      style={[styles.segmentItem, active && styles.segmentItemActive]}
                    >
                      <Text style={active ? styles.optionChipTextActive : styles.optionChipText}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : (
            <>
              <Text style={styles.groupHeading}>{t('umedaBookshelf.layoutLabel')}</Text>
              <View style={styles.segmentedRow}>
                {epubLayouts.map((item) => {
                  const active = prefs.epubLayoutMode === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      onPress={() => onChange({ epubLayoutMode: item.key })}
                      style={[styles.segmentItem, active && styles.segmentItemActive]}
                    >
                      <Text style={active ? styles.optionChipTextActive : styles.optionChipText}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.groupHeading}>{t('umedaBookshelf.fontFamilyLabel')}</Text>
              <View style={styles.segmentedRow}>
                {epubFonts.map((item) => {
                  const active = prefs.epubFontFamily === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      accessibilityRole="button"
                      onPress={() => onChange({ epubFontFamily: item.key })}
                      style={[styles.segmentItem, active && styles.segmentItemActive]}
                    >
                      <Text style={active ? styles.optionChipTextActive : styles.optionChipText}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.groupHeading}>{t('umedaBookshelf.fontSizeLabel')}</Text>
              <View style={styles.stepperRow}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onChange({ epubFontSize: Math.max(13, prefs.epubFontSize - 1) })}
                  style={styles.stepperBtn}
                >
                  <Text style={styles.stepperText}>A−</Text>
                </Pressable>
                <Text style={styles.stepperValue}>{prefs.epubFontSize} pt</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onChange({ epubFontSize: Math.min(28, prefs.epubFontSize + 1) })}
                  style={styles.stepperBtn}
                >
                  <Text style={styles.stepperText}>A+</Text>
                </Pressable>
              </View>

              <Text style={styles.groupHeading}>{t('umedaBookshelf.lineHeightLabel')}</Text>
              <View style={styles.segmentedRow}>
                {lineHeights.map((item) => {
                  const active = Math.abs(prefs.epubLineHeight - item.value) < 0.08;
                  return (
                    <Pressable
                      key={item.label}
                      accessibilityRole="button"
                      onPress={() => onChange({ epubLineHeight: item.value })}
                      style={[styles.segmentItem, active && styles.segmentItemActive]}
                    >
                      <Text style={active ? styles.optionChipTextActive : styles.optionChipText}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function ReaderNoteEditorSheet({
  visible,
  quote,
  initialNote,
  initialColor,
  onSave,
  onClose,
}: {
  visible: boolean;
  quote: string;
  initialNote?: string;
  initialColor?: ReaderAnnotationColor;
  onSave: (note: string, color: ReaderAnnotationColor) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const [note, setNote] = useState(initialNote ?? '');
  const [color, setColor] = useState<ReaderAnnotationColor>(initialColor ?? 'yellow');

  useEffect(() => {
    if (visible) {
      setNote(initialNote ?? '');
      setColor(initialColor ?? 'yellow');
    }
  }, [visible, initialNote, initialColor]);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.sheetRoot} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SheetHeader title={t('umedaBookshelf.addNoteTitle')} onClose={onClose} />
        <ScrollView contentContainerStyle={styles.settingsContent} keyboardShouldPersistTaps="handled">
          <View style={styles.quoteBox}>
            <Text numberOfLines={5} style={styles.quoteText}>{quote}</Text>
          </View>
          <View style={styles.colorRow}>
            {(['yellow', 'red', 'blue', 'green'] as const).map((c) => (
              <Pressable
                key={c}
                accessibilityRole="button"
                onPress={() => setColor(c)}
                style={[styles.colorSwatch, { backgroundColor: highlightSwatchColor(colors, c) }]}
              >
                {color === c && <Check color={colors.textPrimary} size={iconSize.sm} strokeWidth={iconStroke.medium} />}
              </Pressable>
            ))}
          </View>
          <TextInput
            style={styles.multilineInput}
            value={note}
            onChangeText={setNote}
            placeholder={t('umedaBookshelf.notePlaceholder')}
            placeholderTextColor={colors.textPlaceholder}
            multiline
            textAlignVertical="top"
            autoFocus
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => { onSave(note.trim(), color); onClose(); }}
            style={({ pressed }) => [styles.fullPrimaryBtn, pressed && styles.pressed]}
          >
            <Text style={styles.primaryPillText}>{t('shared.save')}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function ReaderCompanionAiSheet({
  visible,
  bookTitle,
  positionLabel,
  quote,
  savingExcerpt,
  onAskAgent,
  onSaveToKos,
  onClose,
}: {
  visible: boolean;
  bookTitle: string;
  positionLabel: string;
  quote: string;
  savingExcerpt: boolean;
  onAskAgent: (question: string) => void;
  onSaveToKos: (note: string) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { t } = useTranslation();
  const [question, setQuestion] = useState('');

  useEffect(() => {
    if (visible) setQuestion('');
  }, [visible, quote]);

  const quickPrompts = [
    t('umedaBookshelf.aiPromptExplain'),
    t('umedaBookshelf.aiPromptSummarize'),
    t('umedaBookshelf.aiPromptConnectKos'),
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.sheetRoot} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SheetHeader title={t('umedaBookshelf.companionAiTitle')} onClose={onClose} />
        <ScrollView contentContainerStyle={styles.settingsContent} keyboardShouldPersistTaps="handled">
          <View style={styles.aiContextCard}>
            <View style={styles.aiContextMeta}>
              <BookOpen color={colors.textSecondary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
              <Text numberOfLines={1} style={styles.metaText}>
                {bookTitle}{positionLabel ? ` · ${positionLabel}` : ''}
              </Text>
            </View>
            <Text numberOfLines={6} style={styles.quoteText}>{quote}</Text>
          </View>

          <Text style={styles.groupHeading}>{t('umedaBookshelf.quickPrompts')}</Text>
          <View style={styles.chipWrap}>
            {quickPrompts.map((prompt) => (
              <Pressable
                key={prompt}
                accessibilityRole="button"
                onPress={() => onAskAgent(prompt)}
                style={({ pressed }) => [styles.optionChip, pressed && styles.pressed]}
              >
                <Text style={styles.optionChipText}>{prompt}</Text>
              </Pressable>
            ))}
          </View>

          <TextInput
            style={styles.multilineInput}
            value={question}
            onChangeText={setQuestion}
            placeholder={t('umedaBookshelf.companionAiPlaceholder')}
            placeholderTextColor={colors.textPlaceholder}
            multiline
            textAlignVertical="top"
          />

          <View style={styles.aiButtonGroup}>
            <Pressable
              accessibilityRole="button"
              onPress={() => onAskAgent(question.trim() || t('umedaBookshelf.aiPromptExplain'))}
              style={({ pressed }) => [styles.fullPrimaryBtn, pressed && styles.pressed]}
            >
              <Sparkles color={colors.ctaText} size={iconSize.md} strokeWidth={iconStroke.regular} />
              <Text style={styles.primaryPillText}>{t('umedaBookshelf.sendToNewChat')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={savingExcerpt}
              onPress={() => onSaveToKos(question.trim())}
              style={({ pressed }) => [styles.fullSecondaryBtn, pressed && styles.pressed]}
            >
              <Bookmark color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              <Text style={styles.secondaryBtnText}>
                {savingExcerpt ? t('umedaBookshelf.savingExcerpt') : t('umedaBookshelf.saveAsKosCard')}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  sheetRoot: {
    flex: 1,
    backgroundColor: c.surface,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  sheetTitle: {
    flex: 1,
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: c.textPrimary,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.72,
  },
  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  emptyText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
    textAlign: 'center',
  },
  listContent: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  tocRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingRight: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
    gap: spacing.md,
  },
  tocLabelPrimary: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  tocLabelNested: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
  },
  metaText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
  },
  searchBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  searchInputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    minHeight: 44,
    gap: spacing.sm,
  },
  searchInput: {
    flex: 1,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textPrimary,
    paddingVertical: spacing.sm,
  },
  clearBtn: {
    padding: spacing.xs,
  },
  primaryPillBtn: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPillText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  cardRow: {
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    padding: spacing.md,
    gap: spacing.xs,
  },
  bodySmallText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textPrimary,
  },
  annotationCard: {
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    overflow: 'hidden',
  },
  annotationMain: {
    padding: spacing.md,
    gap: spacing.xs,
  },
  annotationTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  colorDot: {
    width: 10,
    height: 10,
    borderRadius: radius.pill,
  },
  quoteText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textPrimary,
  },
  noteText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
    marginTop: spacing.xs,
  },
  annotationActions: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    gap: spacing.sm,
  },
  subtleActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
  },
  subtleActionText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
  },
  iconActionBtn: {
    marginLeft: 'auto',
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsContent: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  groupHeading: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
    marginTop: spacing.xs,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  optionChip: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionChipActive: {
    backgroundColor: c.cta,
    borderColor: c.cta,
  },
  optionChipText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  optionChipTextActive: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  segmentedRow: {
    flexDirection: 'row',
    backgroundColor: c.surfaceChip,
    borderRadius: radius.pill,
    padding: spacing.xs,
    gap: spacing.xs,
  },
  segmentItem: {
    flex: 1,
    minHeight: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  segmentItemActive: {
    backgroundColor: c.cta,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    padding: spacing.sm,
  },
  stepperBtn: {
    minWidth: 64,
    minHeight: 40,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperText: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  stepperValue: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  quoteBox: {
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    padding: spacing.md,
  },
  colorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  colorSwatch: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  multilineInput: {
    minHeight: 112,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    padding: spacing.md,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textPrimary,
  },
  aiContextCard: {
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    padding: spacing.md,
    gap: spacing.sm,
  },
  aiContextMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  aiButtonGroup: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  fullPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
    paddingHorizontal: spacing.lg,
  },
  fullSecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: spacing.lg,
  },
  secondaryBtnText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
});
