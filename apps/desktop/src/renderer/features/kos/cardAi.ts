import { validCardAiRequest, type CardAiReceipt } from '@cindy/kos-workbench/cards/actions';
import { NEW_MAKER_DRAFT_KEY } from '@/features/cc-agent/newMakerDraftKeys';
import { plainTextToTiptapDoc, saveDraft } from '@/lib/composerDraftStore';
import { resetDraftWorkspaceTargets } from '@/state/newMakerDraft';

/**
 * Same contract as the phone: fill the ordinary new-task draft and let the owner pick
 * agent, model and device, then send. Nothing is sent automatically.
 * Workspace targets are reset so the draft never inherits another machine or folder grant.
 */
export function submitKosCardAi(payload: unknown, openNewTask: () => void): CardAiReceipt {
  if (!validCardAiRequest(payload)) throw new Error('INVALID_CARD_AI_REQUEST');
  saveDraft(NEW_MAKER_DRAFT_KEY, { text: plainTextToTiptapDoc(payload.prompt), attachments: [] });
  resetDraftWorkspaceTargets();
  openNewTask();
  return { disposition: 'draft' };
}
