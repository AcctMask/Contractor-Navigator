import { createHmac } from "node:crypto"

const SAFE_STAGES = new Set([
  "new", "lead", "inspection_scheduled", "inspection_complete", "estimate_pending",
  "estimate_sent", "contract_pending", "contract_signed", "in_production", "completed",
  "cancelled", "closed",
])
const SAFE_EVENT_TYPES = new Set(["general", "inspection", "production", "follow_up", "followup"])
const SAFE_DOCUMENT_TYPES = new Set(["contract", "estimate", "authorization", "work_order"])
export const SAFE_EVENT_KINDS = new Set([
  "job_created", "stage_changed", "estimate_sent", "estimate_received", "contract_sent",
  "contract_signed", "document_package_sent", "document_package_signed", "calendar_event_created",
  "calendar_event_rescheduled", "calendar_event_deleted", "staff_note", "manual_note",
  "customer_sms_sent", "customer_sms_received", "sms_sent", "sms_received",
  "outbound_customer_sms", "inbound_customer_sms_response", "outbound_followup_sms",
  "customer_reply", "inbound_message_classified", "sms_reply_classified", "workforce_sms",
  "voice_followup_sms_sent",
])

export function isPresentationTenantScope(actorTenantId: unknown, targetTenantId: unknown) {
  return Number.isSafeInteger(Number(actorTenantId)) &&
    Number.isSafeInteger(Number(targetTenantId)) &&
    Number(actorTenantId) > 0 && Number(actorTenantId) === Number(targetTenantId)
}
const SMS_KINDS = new Set([
  "customer_sms_sent", "customer_sms_received", "sms_sent", "sms_received",
  "outbound_customer_sms", "inbound_customer_sms_response", "outbound_followup_sms",
  "customer_reply", "inbound_message_classified", "sms_reply_classified", "workforce_sms",
  "voice_followup_sms_sent",
])
const NOTE_KINDS = new Set(["staff_note", "manual_note"])

type RawRow = Record<string, any>
type Input = {
  tenantId: number
  secret: string
  customers: RawRow[]
  jobs: RawRow[]
  calendar: RawRow[]
  events: RawRow[]
  documents: RawRow[]
}

export function tenantPseudonym(tenantId: number, type: "customer" | "job", id: number, secret: string) {
  const digest = createHmac("sha256", secret).update(`${tenantId}:${type}:${id}`).digest("hex").slice(0, 20).toUpperCase()
  return `${type === "customer" ? "Customer" : "Job"}-${digest}`
}

function safeStage(value: unknown) {
  const stage = String(value ?? "").trim().toLowerCase()
  return SAFE_STAGES.has(stage) ? stage : "in_progress"
}

function safeCategory(value: unknown, allowed: Set<string>) {
  const key = String(value ?? "").trim().toLowerCase()
  return allowed.has(key) ? key : "other"
}

export function buildPresentationWorkspace(input: Input) {
  const { tenantId, secret } = input
  if (!secret) throw new Error("Presentation pseudonym key is unavailable")
  const label = (type: "customer" | "job", id: unknown) => tenantPseudonym(tenantId, type, Number(id), secret)
  const jobLabels = new Map(input.jobs.map((row) => [String(row.id), label("job", row.id)]))
  const uniqueCustomers = new Map<string, { customer: string }>()
  for (const row of input.customers) uniqueCustomers.set(String(row.id), { customer: label("customer", row.id) })
  for (const row of input.jobs) {
    if (row.customer_id != null) uniqueCustomers.set(String(row.customer_id), { customer: label("customer", row.customer_id) })
  }
  const job = (id: unknown) => id == null ? null : jobLabels.get(String(id)) || null

  return {
    customers: [...uniqueCustomers.values()],
    jobs: input.jobs.map((row) => ({
      job: label("job", row.id),
      customer: row.customer_id == null ? null : label("customer", row.customer_id),
      stage: safeStage(row.stage),
      type: safeCategory(row.job_type, new Set(["residential", "commercial", "insurance", "retail"])),
      estimateStatus: safeCategory(row.estimate_status, new Set(["pending", "sent", "received", "approved", "declined", "complete"])),
      contractStatus: safeCategory(row.contract_status, new Set(["pending", "sent", "signed", "declined", "complete"])),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    calendar: input.calendar.map((row) => ({
      event: label("job", row.id).replace(/^Job-/, "Event-"),
      job: job(row.job_id),
      startsAt: row.start_time,
      endsAt: row.end_time,
      type: safeCategory(row.event_type, SAFE_EVENT_TYPES),
    })),
    timeline: input.events.filter((row) => SAFE_EVENT_KINDS.has(String(row.kind))).map((row) => ({
      event: safeCategory(row.kind, SAFE_EVENT_KINDS),
      job: job(row.job_id),
      occurredAt: row.created_at,
    })),
    notes: input.events.filter((row) => NOTE_KINDS.has(String(row.kind))).map((row) => ({
      category: String(row.kind) === "staff_note" ? "staff_note" : "team_note",
      job: job(row.job_id),
      createdAt: row.created_at,
    })),
    sms: input.events.filter((row) => SMS_KINDS.has(String(row.kind))).map((row) => ({
      direction: String(row.kind).includes("received") || String(row.kind).startsWith("inbound") || String(row.kind) === "customer_reply" ? "inbound" : "outbound",
      job: job(row.job_id),
      occurredAt: row.created_at,
      contentWithheld: true,
    })),
    documents: input.documents.map((row) => ({
      job: job(row.job_id),
      category: safeCategory(row.document_type, SAFE_DOCUMENT_TYPES),
      status: row.signed === true ? "signed" : "pending",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  }
}
