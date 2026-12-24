import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { deriveCreationSeriesId } from '@umeda/maker-shared/creation-studio';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { CreationSelect } from './CreationSelect';

const NEW_SERIES_SENTINEL = '__umeda_creation_new_series__';

export interface CreationSeriesOption {
  id: string;
  title: string;
}

interface CreationSeriesPickerProps {
  seriesOptions: readonly CreationSeriesOption[];
  seriesId: string;
  seriesTitle: string;
  onChange: (next: { seriesId: string; seriesTitle: string }) => void;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Single unified series control: pick an existing series from the catalog or type a new name,
 * automatically deriving a deterministic `series_id` without exposing raw slug ids to the user.
 */
export function CreationSeriesPicker({
  seriesOptions,
  seriesId,
  seriesTitle,
  onChange,
  size = 'md',
  className,
}: CreationSeriesPickerProps) {
  const { t } = useTranslation();
  const [creatingCustom, setCreatingCustom] = useState(false);

  const matchedOption = seriesOptions.find(
    (opt) => (seriesId && opt.id === seriesId) || (seriesTitle && opt.title === seriesTitle),
  );
  const isCustomMode =
    seriesOptions.length === 0
    || creatingCustom
    || (Boolean(seriesTitle.trim()) && !matchedOption);

  const handleCustomTitleChange = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed) {
      onChange({ seriesId: '', seriesTitle: '' });
      return;
    }
    const derived = deriveCreationSeriesId(val, seriesOptions) ?? '';
    onChange({ seriesId: derived, seriesTitle: val });
  };

  if (seriesOptions.length === 0) {
    return (
      <Input
        size={size}
        className={className}
        value={seriesTitle}
        onChange={handleCustomTitleChange}
        placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
      />
    );
  }

  const selectValue = isCustomMode ? NEW_SERIES_SENTINEL : (matchedOption?.id ?? '');

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <CreationSelect
        size={size}
        className="w-full"
        label={t('umedaCreation.templates.seriesLabel')}
        value={selectValue}
        onValueChange={(next) => {
          if (next === NEW_SERIES_SENTINEL) {
            setCreatingCustom(true);
            onChange({ seriesId: '', seriesTitle: '' });
            return;
          }
          setCreatingCustom(false);
          if (!next) {
            onChange({ seriesId: '', seriesTitle: '' });
            return;
          }
          const found = seriesOptions.find((opt) => opt.id === next);
          if (found) {
            onChange({ seriesId: found.id, seriesTitle: found.title });
          }
        }}
        options={[
          { value: '', label: t('umedaCreation.ungrouped') },
          ...seriesOptions.map((opt) => ({
            value: opt.id,
            label: opt.title,
          })),
          { value: NEW_SERIES_SENTINEL, label: t('umedaCreation.form.newSeriesOption') },
        ]}
      />
      {isCustomMode && (
        <Input
          size={size}
          value={seriesTitle}
          onChange={handleCustomTitleChange}
          placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
        />
      )}
    </div>
  );
}
