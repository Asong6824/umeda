import type { ReactNode } from 'react';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';

const EMPTY_SENTINEL = '__umeda_creation_empty__';

export interface CreationSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
  endAdornment?: ReactNode;
}

export interface CreationSelectProps {
  label: string;
  value: string;
  options: readonly CreationSelectOption[];
  onValueChange: (value: string) => void;
  size?: 'xs' | 'sm' | 'md';
  disabled?: boolean;
  className?: string;
  contentClassName?: string;
  triggerAdornment?: ReactNode;
  truncateOptions?: boolean;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-7 px-2.5 text-11',
  sm: 'h-8 px-3 text-12',
  md: 'h-9 px-3 text-13',
};

/**
 * Thin Creation Studio wrapper around Umeda's standard Radix Select (`components/ui/select.tsx`).
 * Maps empty-string sentinel options safely so Radix never throws on `value=""`, and sizes
 * compact toolbar/form triggers consistently with the rest of Desktop.
 */
export function CreationSelect({
  label,
  value,
  options,
  onValueChange,
  size = 'sm',
  disabled,
  className,
  contentClassName,
  triggerAdornment,
  truncateOptions = true,
}: CreationSelectProps) {
  const mappedOptions = options.map((opt) => ({
    ...opt,
    value: opt.value === '' ? EMPTY_SENTINEL : opt.value,
  }));
  const mappedValue = value === '' ? EMPTY_SENTINEL : value;

  return (
    <Select
      label={label}
      value={mappedValue}
      options={mappedOptions}
      disabled={disabled}
      truncateOptions={truncateOptions}
      triggerAdornment={triggerAdornment}
      onValueChange={(next) => onValueChange(next === EMPTY_SENTINEL ? '' : next)}
      className={cn(SIZE_CLASSES[size], className)}
      contentClassName={cn('w-auto min-w-[var(--radix-select-trigger-width)] max-w-[340px]', contentClassName)}
    />
  );
}
