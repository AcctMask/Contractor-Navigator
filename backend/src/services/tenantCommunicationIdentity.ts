// Known production identities. Do not inherit another tenant's sender.
export const AA_TENANT_SLUG = "actual-assistant-llc"
export const G2G_TENANT_SLUG = "g2g-roofing"
export const AA_SMS_FROM = "+17274964442"
export const AA_OWNER_EMAIL = "actualassistant.ai@gmail.com"
export const AA_EMAIL_FROM = "Actual Assistant <support@actualassistance.com>"
export const AA_REPLY_TO = "support@actualassistance.com"

export function tenantCommunicationIdentity(slug: string) {
  if (slug === AA_TENANT_SLUG) return "aa" as const
  if (slug === G2G_TENANT_SLUG) return "g2g" as const
  throw new Error("Tenant communication identity not configured")
}

export function tenantSmsFrom(slug: string, explicitFrom?: string | null) {
  if (tenantCommunicationIdentity(slug) === "g2g") {
    if (explicitFrom === AA_SMS_FROM) throw new Error("Good2Go SMS sender mismatch")
    return explicitFrom || null
  }
  if (explicitFrom && explicitFrom !== AA_SMS_FROM) {
    throw new Error("Actual Assistant SMS sender mismatch")
  }
  return AA_SMS_FROM
}

export function tenantOwnerEmail(slug: string, legacy: string | null) {
  return tenantCommunicationIdentity(slug) === "aa" ? AA_OWNER_EMAIL : legacy
}


/** pg returns bigint IDs as strings. Never interpret an unknown ID as another tenant. */
export async function resolveCommunicationTenantSlug(
  tenant: string | number,
  lookupSlug: (id: string) => Promise<string | undefined>
): Promise<string> {
  if (tenant === AA_TENANT_SLUG || tenant === G2G_TENANT_SLUG) return tenant
  const id = typeof tenant === "number" && Number.isSafeInteger(tenant) && tenant > 0
    ? String(tenant)
    : typeof tenant === "string" && /^[1-9]\d*$/.test(tenant) ? tenant : null
  if (!id) throw new Error("Tenant communication identity not configured")
  const slug = await lookupSlug(id)
  if (!slug) throw new Error("Tenant communication identity not configured")
  tenantCommunicationIdentity(slug)
  return slug
}
