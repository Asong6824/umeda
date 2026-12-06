import type { MobileSavedAccount } from '@/auth/mobileAccountVault';
import { APP_DISPLAY_NAME } from '@cindy/maker-shared/branding';

export interface AccountSwitcherPresentation {
  imageUrl: string | null;
  isOrg: boolean;
  subtitle: string | null;
  title: string;
}

export function presentSavedAccount(
  account: MobileSavedAccount,
): AccountSwitcherPresentation {
  const isOrg = account.kind === 'org';
  return {
    isOrg,
    imageUrl: isOrg ? account.orgLogoUrl : account.avatarUrl,
    title: isOrg
      ? account.orgName || account.displayName
      : account.displayName || account.email || APP_DISPLAY_NAME,
    subtitle: isOrg ? account.displayName : account.email,
  };
}
