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

/** Owner alerts are not customer acknowledgments. Reject an unqualified destination. */
export function validateTenantAlertRecipient(slug: string, recipient: string): string {
  const identity = tenantCommunicationIdentity(slug)
  const address = recipient.trim()
  if (!address) throw new Error("Tenant alert recipient not configured")
  const emails = address.toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []
  if (identity === "aa" && (emails.length !== 1 || emails[0] !== AA_OWNER_EMAIL)) {
    throw new Error("Actual Assistant owner alert recipient mismatch")
  }
  if (identity === "g2g" && emails.some(value => value === AA_OWNER_EMAIL || value === AA_REPLY_TO)) {
    throw new Error("Good2Go owner alert recipient mismatch")
  }
  return address
}

/** Provider acceptance is not inbox receipt or final SMS delivery. */
export function emailProviderAccepted(result: unknown): boolean {
  return !!result && typeof result === "object" && "ok" in result && result.ok === true
}

export function smsProviderAccepted(result: unknown): boolean {
  if (!result || typeof result !== "object" || !("sid" in result) || typeof result.sid !== "string" || !result.sid.trim()) return false
  const status = "status" in result ? String(result.status || "").toLowerCase() : ""
  return !["failed", "undelivered", "canceled", "cancelled"].includes(status)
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
