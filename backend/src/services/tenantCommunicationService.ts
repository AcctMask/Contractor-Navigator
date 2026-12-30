import { pool } from "../db/db"
import { sendSMS } from "./twilioService"
import { sendAlertEmail } from "./emailService"
import { resolveCommunicationTenantSlug, tenantSmsFrom, validateTenantAlertRecipient } from "./tenantCommunicationIdentity"

export async function communicationTenantSlug(tenant: string | number): Promise<string> {
  return resolveCommunicationTenantSlug(tenant, async id => {
    const result = await pool.query("select slug from tenants where id = $1 limit 1", [id])
    return result.rows[0]?.slug
  })
}

export async function sendTenantSMS(tenant: string | number, to: string, body: string, explicitFrom?: string | null) {
  const slug = await communicationTenantSlug(tenant)
  return sendSMS(to, body, tenantSmsFrom(slug, explicitFrom))
}

export async function sendTenantAlertEmail(tenant: string | number, to: string, subject: string, body: string) {
  try {
    const slug = await communicationTenantSlug(tenant)
    const recipient = validateTenantAlertRecipient(slug, to)
    return await sendAlertEmail(recipient, subject, body, { tenantSlug: slug, ownerNotification: true })
  } catch (error: any) {
    console.error("Tenant alert email routing rejected", { tenant, error: error?.message || String(error) })
    return { ok: false, error: error?.message || String(error) }
  }
}
