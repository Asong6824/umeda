/** One linked-device request for a new, ordinary, plain-text Umeda task. */
export const UMEDA_SHORTCUT_START_CHANNEL = 'maker:umeda-shortcut:start';
export const UMEDA_SHORTCUT_START_CAPABILITY = 'umeda-shortcut-start-v1';
export const UMEDA_SHORTCUT_MODEL = 'gpt-6.2-sol';
export const UMEDA_SHORTCUT_TEXT_MAX_BYTES = 60 * 1024;

export interface UmedaShortcutStartInput {
  text: string;
  uiLanguage?: string;
  classicalStyle?: string;
}

export interface UmedaShortcutStartReceipt {
  sessionId: string;
  clientId: string;
  state: 'accepted';
  createdInMs: number;
  enqueuedInMs: number;
}
