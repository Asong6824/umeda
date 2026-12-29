/**
 * Optional shared secret header for personal `UMEDA_AUTH_MODE=none` Cloudflare relays.
 * Read solely from process environment (never committed to git or logged).
 * Returns empty headers when unset so existing deployments remain 100% compatible.
 */
export const UMEDA_RELAY_SECRET_HEADER = 'x-umeda-relay-secret';

export function getPersonalRelaySecret(): string | null {
  const raw = process.env.UMEDA_RELAY_SECRET?.trim();
  return raw ? raw : null;
}

export function personalRelaySecretHeaders(): Record<string, string> {
  const secret = getPersonalRelaySecret();
  return secret ? { [UMEDA_RELAY_SECRET_HEADER]: secret } : {};
}
