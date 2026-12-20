import { mobilePresentationLocalizer } from '@/i18n/presentationLocalizer';
import {
  buildSessionComposerLayout as buildSessionComposerLayoutShared,
} from '@umeda/maker-shared/session-operation';
import type { SessionComposerLayoutInput } from '@umeda/maker-shared/session-operation';

export {
  type SessionComposerLayout,
  type SessionComposerLayoutInput,
  type SessionComposerPrimaryAction,
} from '@umeda/maker-shared/session-operation';

export function buildSessionComposerLayout(input: SessionComposerLayoutInput) {
  return buildSessionComposerLayoutShared(input, mobilePresentationLocalizer);
}
