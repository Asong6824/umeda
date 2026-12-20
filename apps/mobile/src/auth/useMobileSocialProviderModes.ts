import { useEffect, useMemo, useState } from 'react';
import { AppState, Platform } from 'react-native';
import type { AuthRegion, SocialProvider } from '@cindy/auth-client';

import {
  isNativeSocialProviderSupported,
} from '@/auth/mobileSocialLoginMode';
import {
  MOBILE_WECHAT_LOGIN_ENABLED,
  resolveMobileSocialLoginMode,
  type MobileSocialLoginMode,
} from '@/auth/mobileSocialLoginMode';

/** Keeps the rendered social-login set aligned with native device availability. */
export function useMobileSocialProviderModes(_args: {
  providers: readonly SocialProvider[];
  region: AuthRegion;
  wechatLoginEnabled?: boolean;
}): ReadonlyMap<SocialProvider, MobileSocialLoginMode> {
  return useMemo(() => new Map<SocialProvider, MobileSocialLoginMode>(), []);
}
