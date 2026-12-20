/**
 * Minimal local-only auth/owner types and pure helpers extracted when
 * `packages/auth-client` (Cindy cloud auth SDK) was removed.
 * Zero network calls, zero Cindy cloud endpoints, zero runtime dependencies.
 */

export type AuthRegion = 'global' | 'cn';
export type AuthClientType = 'desktop' | 'mobile' | 'host' | 'web';
export type SocialProvider = 'google' | 'apple' | 'wechat' | 'github';
export type SsoVerificationChannel = 'email' | 'sms';
export type VerificationKind = string;
export type CaptchaRequiredAction = string;

export const CAPTCHA_CHALLENGE_PAGE_PATH = '/auth/captcha';
export const SSO_ORG_HISTORY_VERSION = 1;
export const MAX_SSO_ORG_HISTORY_ENTRIES = 5;
export const MAX_SSO_ORG_IDENTIFIER_LENGTH = 253;

export interface AuthTokenPair {
  accessToken: string;
  refreshToken: string;
  expiresAt?: number;
  [key: string]: any;
}
export type AccountTokenPair = AuthTokenPair;

export interface AuthMembership {
  id: string;
  displayName: string;
  email: string | null;
  avatarUrl?: string | null;
  kind: 'personal' | 'org';
  role: 'owner' | 'admin' | 'member';
  orgId: string | null;
  orgName: string | null;
  orgLogoUrl?: string | null;
  [key: string]: any;
}
export type AccountMembership = AuthMembership;

export interface AuthMe {
  passportId?: string;
  userId?: string;
  memberships?: AuthMembership[];
  activeMembership?: AuthMembership | null;
  [key: string]: any;
}

export interface AuthSuccess {
  tokens?: AuthTokenPair;
  me?: AuthMe;
  [key: string]: any;
}

export interface CaptchaConfig {
  enabled?: boolean;
  [key: string]: any;
}

export interface DesktopAuthorizationPoll {
  status: string;
  [key: string]: any;
}

export interface AccountDeletionAvailability {
  available?: boolean;
  allowed?: boolean;
  [key: string]: any;
}

export interface AccountDeletionChallenge {
  challengeId?: string;
  [key: string]: any;
}

export interface AccountDeletionStatus {
  status: string;
  [key: string]: any;
}

export interface SsoOrgConnection {
  id: string;
  name?: string;
  [key: string]: any;
}

export interface SsoOrgDiscovery {
  orgId?: string;
  connections?: SsoOrgConnection[];
  [key: string]: any;
}

export interface SsoLoginMethod {
  kind: string;
  [key: string]: any;
}

export interface LoginMethod {
  kind: string;
  [key: string]: any;
}

export interface LoginOutcome {
  ok?: boolean;
  [key: string]: any;
}

export interface ProviderConfig {
  [key: string]: any;
}

export interface AuthFlowState {
  [key: string]: any;
}

export interface AuthFlowAction {
  type: string;
  [key: string]: any;
}

export interface AuthSessionRecord {
  version: 1;
  realm: AuthRegion;
  refreshToken: string;
}

export interface AccountDeletionReceiptRecordV1 {
  version: 1;
  realm: AuthRegion;
  receiptToken: string;
}

export interface AccountDeletionReceiptRecordV2 {
  version: 2;
  realm: AuthRegion;
  receiptToken: string;
  authIdentity: string;
}

export type AccountDeletionReceiptRecord =
  | AccountDeletionReceiptRecordV1
  | AccountDeletionReceiptRecordV2;

export interface StoredAccountMetadata {
  membershipId: string;
  passportId: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  kind: 'personal' | 'org';
  role: 'owner' | 'admin' | 'member';
  orgId: string | null;
  orgName: string | null;
  orgLogoUrl: string | null;
}

export interface AccountMetadataVault {
  resources: Record<string, { realm: AuthRegion; metadata: StoredAccountMetadata }>;
  passports: Record<
    string,
    { realm: AuthRegion; passportId: string; memberships: StoredAccountMetadata[] }
  >;
}

export interface AuthFetchResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  text?(): Promise<string>;
}
export type AuthFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<AuthFetchResponse>;
export interface AuthClientOptions {
  baseUrl: string;
  region: AuthRegion;
  deviceId: string;
  clientType: AuthClientType;
  locale?: string;
  fetch: AuthFetch;
  timeoutMs?: number;
  onRequestError?: (path: string, status: number, error: unknown) => void;
}
export interface SsoOrgDiscoveryClient {
  [key: string]: any;
}
export interface SsoOrgRealmClients {
  [key: string]: any;
}
export interface SsoOrgRealmDiscovery {
  [key: string]: any;
}

export class AuthApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
    public readonly retryAt?: number,
  ) {
    super(message);
    this.name = 'AuthApiError';
  }
}

/** Inert local stub replacing CindyAuthClient after cloud auth removal. */
export class CindyAuthClient {
  constructor(_options?: AuthClientOptions) {}
  async #disabled(): Promise<any> {
    throw new AuthApiError('AUTH_DISABLED', 503, 'Cloud authentication has been removed in Umeda local mode.');
  }
  login(..._a: unknown[]): Promise<any> { return this.#disabled(); }
  logout(..._a: unknown[]): Promise<any> { return Promise.resolve(); }
  refresh(..._a: unknown[]): Promise<any> { return this.#disabled(); }
  me(..._a: unknown[]): Promise<any> { return this.#disabled(); }
  [key: string]: any;
}

export function retryAfterDeadline(
  _response?: Pick<AuthFetchResponse, 'headers'>,
): number | undefined {
  return undefined;
}

export function accountVaultKey(realm: AuthRegion, membershipId: string): string {
  return JSON.stringify([realm, membershipId]);
}

export function passportVaultKey(realm: AuthRegion, passportId: string): string {
  return JSON.stringify([realm, passportId]);
}

export function isStoredAccountMetadata(value: unknown): value is StoredAccountMetadata {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<StoredAccountMetadata>;
  return (
    typeof item.membershipId === 'string' &&
    typeof item.passportId === 'string' &&
    typeof item.displayName === 'string' &&
    (item.email === null || typeof item.email === 'string') &&
    (item.avatarUrl === null || typeof item.avatarUrl === 'string') &&
    (item.kind === 'personal' || item.kind === 'org') &&
    (item.role === 'owner' || item.role === 'admin' || item.role === 'member') &&
    (item.orgId === null || typeof item.orgId === 'string') &&
    (item.orgName === null || typeof item.orgName === 'string') &&
    (item.orgLogoUrl === null || typeof item.orgLogoUrl === 'string')
  );
}

export function storedAccountMetadataFromMembership(
  membership: AuthMembership | AccountMembership,
  passportId: string,
): StoredAccountMetadata {
  return {
    membershipId: membership.id,
    passportId,
    displayName: membership.displayName,
    email: membership.email,
    avatarUrl: membership.avatarUrl ?? null,
    kind: membership.kind,
    role: membership.role,
    orgId: membership.orgId,
    orgName: membership.orgName,
    orgLogoUrl: membership.orgLogoUrl ?? null,
  };
}

export function reconcileSavedAccountMetadata(
  vault: AccountMetadataVault,
  input: {
    realm: AuthRegion;
    passportId: string;
    memberships: readonly StoredAccountMetadata[];
    passportMode: 'patch-known' | 'replace-passport';
  },
): boolean {
  const latestById = new Map(
    input.memberships
      .filter((metadata) => metadata.passportId === input.passportId)
      .map((metadata) => [metadata.membershipId, metadata] as const),
  );
  if (latestById.size === 0 && input.passportMode === 'patch-known') return false;
  let changed = false;
  for (const resource of Object.values(vault.resources)) {
    if (resource.realm !== input.realm || resource.metadata.passportId !== input.passportId) continue;
    const latest = latestById.get(resource.metadata.membershipId);
    if (!latest) continue;
    resource.metadata = latest;
    changed = true;
  }
  for (const passport of Object.values(vault.passports)) {
    if (passport.realm !== input.realm || passport.passportId !== input.passportId) continue;
    if (input.passportMode === 'replace-passport') {
      passport.memberships = [...latestById.values()];
      changed = true;
      continue;
    }
    passport.memberships = passport.memberships.map((metadata) => {
      const latest = latestById.get(metadata.membershipId);
      if (!latest) return metadata;
      changed = true;
      return latest;
    });
  }
  return changed;
}

export function isValidEmail(value: string): boolean {
  const email = value.trim();
  if (email.length === 0 || /\s/.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || email.indexOf('@', at + 1) !== -1) return false;
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

function normalizeSsoIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > MAX_SSO_ORG_IDENTIFIER_LENGTH) return null;
  return normalized;
}

function normalizeSsoEntries(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const value of values) {
    const normalized = normalizeSsoIdentifier(value);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(normalized);
    if (entries.length >= MAX_SSO_ORG_HISTORY_ENTRIES) break;
  }
  return entries;
}

export function parseSsoOrgHistory(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const record = parsed as { version?: unknown; entries?: unknown };
    if (record.version !== SSO_ORG_HISTORY_VERSION) return [];
    return normalizeSsoEntries(record.entries);
  } catch {
    return [];
  }
}

export function serializeSsoOrgHistory(entries: readonly string[]): string {
  return JSON.stringify({
    version: SSO_ORG_HISTORY_VERSION,
    entries: normalizeSsoEntries(entries),
  });
}

export function rememberSsoOrgIdentifier(
  entries: readonly string[],
  identifier: string,
): string[] {
  const normalized = normalizeSsoIdentifier(identifier);
  const current = normalizeSsoEntries(entries);
  if (!normalized) return current;
  const key = normalized.toLowerCase();
  return [normalized, ...current.filter((entry) => entry.toLowerCase() !== key)].slice(
    0,
    MAX_SSO_ORG_HISTORY_ENTRIES,
  );
}

function isAuthRegion(value: unknown): value is AuthRegion {
  return value === 'global' || value === 'cn';
}

export function parseAuthSessionRecord(raw: string | null): AuthSessionRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AuthSessionRecord> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.version !== 1 || !isAuthRegion(parsed.realm)) return null;
    if (typeof parsed.refreshToken !== 'string' || parsed.refreshToken.length === 0) return null;
    return { version: 1, realm: parsed.realm, refreshToken: parsed.refreshToken };
  } catch {
    return null;
  }
}

export function serializeAuthSessionRecord(realm: AuthRegion, refreshToken: string): string {
  if (!isAuthRegion(realm) || typeof refreshToken !== 'string' || refreshToken.length === 0) {
    throw new Error('Invalid auth session record');
  }
  return JSON.stringify({ version: 1, realm, refreshToken });
}

export function parseAccountDeletionReceiptRecord(
  raw: string | null,
): AccountDeletionReceiptRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!isAuthRegion(parsed.realm)) return null;
    if (typeof parsed.receiptToken !== 'string' || parsed.receiptToken.length === 0) return null;
    if (parsed.version === 1) {
      return { version: 1, realm: parsed.realm, receiptToken: parsed.receiptToken };
    }
    if (
      parsed.version === 2 &&
      typeof parsed.authIdentity === 'string' &&
      parsed.authIdentity.length > 0
    ) {
      return {
        version: 2,
        realm: parsed.realm,
        receiptToken: parsed.receiptToken,
        authIdentity: parsed.authIdentity,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function serializeAccountDeletionReceiptRecord(
  realm: AuthRegion,
  receiptToken: string,
  authIdentity?: string,
): string {
  if (!isAuthRegion(realm) || !receiptToken) {
    throw new Error('Invalid account deletion receipt record');
  }
  if (authIdentity) {
    return JSON.stringify({ version: 2, realm, receiptToken, authIdentity });
  }
  return JSON.stringify({ version: 1, realm, receiptToken });
}

// No-op stubs for removed cloud discovery / flow helpers
export const discoverSsoOrgRealm = async (..._a: unknown[]): Promise<any> => null;
export const discoverEmailLogin = async (..._a: unknown[]): Promise<any> => null;
export const discoverPersonalLoginOrganization = async (..._a: unknown[]): Promise<any> => null;
export const recognizeLoginMethods = (..._a: unknown[]): LoginMethod[] => [];
export const soleLoginMethod = (..._a: unknown[]): LoginMethod | null => null;
export const soleAutoStartSsoMethod = (..._a: unknown[]): SsoLoginMethod | null => null;
export const ssoOrgDiscoveryToMethods = (..._a: unknown[]): SsoLoginMethod[] => [];
export const reduceAuthFlow = (state: AuthFlowState | null, _action: AuthFlowAction): AuthFlowState => state ?? {};
export const captchaRequiredActionForVerificationKind = (..._a: unknown[]): CaptchaRequiredAction | null => null;
export const resolveLoginScenarioFetch = (..._a: unknown[]): AuthFetch | undefined => undefined;
