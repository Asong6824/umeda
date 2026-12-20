type OrgUser = { membershipKind?: string | null; orgId?: string | null };

/** Client BYOK is scoped to signed-in organizations with a stable organization id. */
export function isExternalOrganizationByokUser(
  user: OrgUser | null | undefined,
): user is OrgUser & { orgId: string } {
  return Boolean(
    user?.membershipKind === 'org' &&
    typeof user.orgId === 'string' &&
    user.orgId.trim().length > 0,
  );
}
