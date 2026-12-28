import { pool } from "../db/db"
import { sendSMS } from "./twilioService"
import { sendAlertEmail } from "./emailService"
import { tenantCommunicationIdentity, tenantSmsFrom } from "./tenantCommunicationIdentity"

export async function communicationTenantSlug(tenant: string | number): Promise<string> {
  if (typeof tenant === "string") {
    tenantCommunicationIdentity(tenant)
    return tenant
  }
  const result = await pool.query("select slug from tenants where id = $1 limit 1", [tenant])
  const slug = String(result.rows[0]?.slug || "")
  tenantCommunicationIdentity(slug)
  return slug
}

export async function sendTenantSMS(tenant: string | number, to: string, body: string, explicitFrom?: string | null) {
  const slug = await communicationTenantSlug(tenant)
  return sendSMS(to, body, tenantSmsFrom(slug, explicitFrom))
}

export async function sendTenantAlertEmail(tenant: string | number, to: string, subject: string, body: string) {
  const slug = await communicationTenantSlug(tenant)
  return sendAlertEmail(to, subject, body, { tenantSlug: slug })
}
