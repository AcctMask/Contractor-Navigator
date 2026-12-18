// Navigator-owned operational evidence projection. No customer fields leave SQL.
export const productionMetricsPath = "/integrations/ops-intel/:tenantSlug/production-metrics.json"

type Evidence = {
  kind: string
  at: string
  stage?: string
  previous_stage?: string
  job_type?: string
  action?: string
  outcome?: string
  override?: string
  package_type?: string
}
type Package = { package_type: string; signed_at: string | null; status: string }
export type EvidenceRow = {
  tenant_id: string
  tenant_slug: string
  snapshot_at: string | Date
  job_id: string | null
  stage: string | null
  job_type: string | null
  contract_status: string | null
  tarp_conversion_active: boolean | null
  events: Evidence[]
  packages: Package[]
}

export const productionMetricsSql = `
with target as (
  select id, slug from tenants where slug = $1
), scoped_jobs as (
  select j.id, j.tenant_id, j.stage, j.job_type, j.contract_status,
         j.tarp_conversion_active
  from jobs j join target t on t.id = j.tenant_id
), events as (
  select e.tenant_id, e.job_id,
    jsonb_agg(jsonb_build_object(
      'kind', e.kind, 'at', e.created_at,
      'stage', e.meta->>'stage', 'previous_stage', e.meta->>'previous_stage',
      'job_type', e.meta->>'job_type',
      'action', e.meta->>'action', 'outcome', e.meta->>'completion_outcome',
      'override', e.meta->>'administrative_override',
      'package_type', e.meta->>'package_type'
    ) order by e.created_at, e.id) as evidence
  from timeline_events e
  join scoped_jobs j on j.tenant_id = e.tenant_id and j.id = e.job_id
  where e.kind in ('manual_stage_updated', 'job_manually_updated',
                   'document_package_signed', 'production_lifecycle_stage_entered')
    and e.created_at <= statement_timestamp()
  group by e.tenant_id, e.job_id
), packages as (
  select p.tenant_id, p.job_id,
    jsonb_agg(jsonb_build_object(
      'package_type', p.package_type, 'signed_at', p.signed_at, 'status', p.status
    ) order by p.signed_at nulls last, p.id) as evidence
  from job_document_packages p
  join scoped_jobs j on j.tenant_id = p.tenant_id and j.id = p.job_id
  where p.package_type in ('retail_estimate', 'insurance_contract')
  group by p.tenant_id, p.job_id
)
select t.id::text as tenant_id, t.slug as tenant_slug,
       statement_timestamp() as snapshot_at,
       j.id::text as job_id, j.stage, j.job_type, j.contract_status,
       j.tarp_conversion_active,
       coalesce(e.evidence, '[]'::jsonb) as events,
       coalesce(p.evidence, '[]'::jsonb) as packages
from target t
left join scoped_jobs j on j.tenant_id = t.id
left join events e on e.tenant_id = j.tenant_id and e.job_id = j.id
left join packages p on p.tenant_id = j.tenant_id and p.job_id = j.id
`

type Period = { start: string; end: string }
const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/
export function parseProductionPeriod(start: unknown, end: unknown): Period | null {
  if (typeof start !== "string" || typeof end !== "string" ||
      !isoInstant.test(start) || !isoInstant.test(end)) return null
  // Date.parse normalizes invalid calendar days. Reject them first.
  for (const s of [start, end]) {
    const y = Number(s.slice(0,4)), m = Number(s.slice(5,7)), d = Number(s.slice(8,10))
    const calendar = new Date(0)
    calendar.setUTCFullYear(y, m - 1, d)
    if (calendar.getUTCFullYear() !== y || calendar.getUTCMonth() !== m - 1 ||
        calendar.getUTCDate() !== d || Number(s.slice(11,13)) > 23) return null
  }
  const a = Date.parse(start), b = Date.parse(end)
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) return null
  return { start: new Date(a).toISOString(), end: new Date(b).toISOString() }
}

const keys = ["tarps_completed", "roofs_completed", "contracts_signed",
  "signed_contracts_not_started", "jobs_invoiced", "completed_jobs_awaiting_invoicing"] as const
type Key = typeof keys[number]
type Finding = { confirmed: Set<string>; uncertain: Set<string> }
const definitions: Record<Key, { definition: string; source_evidence: string[] }> = {
  tarps_completed: {
    definition: "Distinct job installations by first documented tarp-installed completion; additional tarp job IDs count separately.",
    source_evidence: ["manual_stage_updated: action=tarp_completed and completion_outcome=tarp_installed; administrative overrides excluded"]
  },
  roofs_completed: {
    definition: "Distinct jobs reaching completed with contemporaneous qualifying roof-production type; estimate-only excluded.",
    source_evidence: ["production_lifecycle_stage_entered or manual_stage_updated with recorded roofing job_type and stage=completed"]
  },
  contracts_signed: {
    definition: "Distinct jobs with first original contract signature or explicitly recorded contract-signed milestone.",
    source_evidence: ["job_document_packages.signed_at: retail_estimate or insurance_contract", "document_package_signed with original package type", "explicit contract_signed stage milestone"]
  },
  signed_contracts_not_started: {
    definition: "Current contract_signed or pre_production jobs; the stage establishes signed-unstarted status even without a signature timestamp, unless contradictory start or cancellation evidence exists.",
    source_evidence: ["authoritative current contract_signed/pre_production stage", "original signatures where available", "subsequent in_production/completed milestones and cancellation/supersession evidence; tarp is EMS authorization, not original contract"]
  },
  jobs_invoiced: {
    definition: "Distinct jobs with first recorded invoiced milestone per identifiable work scope; a job counts at most once per window. Not collections.",
    source_evidence: ["explicit invoiced stage milestone; preceding work scope where recorded", "invoice uploads are not issuance evidence"]
  },
  completed_jobs_awaiting_invoicing: {
    definition: "Distinct jobs with positively identifiable completed work awaiting corresponding invoice; tarp and roofing billing kept separate.",
    source_evidence: ["installed-tarp or typed roof-completion evidence", "current completed stage and corresponding invoice milestones; mobilization billing uncertainty retained"]
  }
}

const norm = (v?: string | null) => String(v ?? "").trim().toLowerCase()
const at = (v?: string | null) => v ? Date.parse(v) : NaN
const original = (s?: string) => ["retail_estimate", "insurance_contract"].includes(norm(s))
const excluded = (s?: string | null) => ["cancelled", "canceled", "disqualified", "archived", "void", "voided", "superseded"].includes(norm(s))
const roof = (s?: string | null) => {
  const t = norm(s)
  return !/estimate[ _-]*only/.test(t) && (["roof", "roof_replacement", "residential roofing"].includes(t) ||
    /roof replacement|new build roof|roof installation/.test(t))
}
const estimateOnly = (s?: string | null) => /estimate[ _-]*only/.test(norm(s))
const tarp = (s?: string | null) => ["tarp", "emergency tarp", "ems_tarp"].includes(norm(s))
const transition = (e: Evidence) => e.kind === "production_lifecycle_stage_entered" ||
  (e.kind === "manual_stage_updated" && norm(e.stage) !== "")
const first = (xs: number[]) => xs.length ? Math.min(...xs) : NaN
const finite = Number.isFinite

// Weekly counts are lower bounds until historical coverage is independently
// reconciled. Neither a current stage nor an asset upload supplies a date.
export function projectProductionMetrics(rows: EvidenceRow[], period: Period) {
  if (!rows.length) return null
  const tenant = { id: rows[0].tenant_id, slug: rows[0].tenant_slug }
  const snapshot = new Date(rows[0].snapshot_at).toISOString()
  const snap = Date.parse(snapshot)
  const start = Date.parse(period.start), end = Date.parse(period.end)
  const inWeek = (n: number) => n >= start && n < end && n <= snap
  const findings = Object.fromEntries(keys.map(k => [k, { confirmed: new Set<string>(), uncertain: new Set<string>() }])) as Record<Key, Finding>
  const mark = (k: Key, id: string, verified: boolean) => findings[k][verified ? "confirmed" : "uncertain"].add(id)
  const markWeek = (k: Key, id: string, dates: number[]) => {
    if (inWeek(first(dates))) mark(k, id, true)
  }

  for (const row of rows) {
    // Defensive: never combine cross-tenant evidence or null join rows.
    if (row.tenant_id !== tenant.id || row.tenant_slug !== tenant.slug || !row.job_id) continue
    const id = row.job_id, stage = norm(row.stage), type = norm(row.job_type)
    const events = (row.events || []).filter(e => finite(at(e.at)) && at(e.at) <= snap)
      .sort((a, b) => at(a.at) - at(b.at))
    const packages = row.packages || []
    const milestone = (s: string) => events.filter(e => transition(e) && norm(e.stage) === s)
    const candidates = (s: string) => events.filter(e => norm(e.stage) === s)
    const installed = events.filter(e => e.kind === "manual_stage_updated" &&
      e.action === "tarp_completed" && e.outcome === "tarp_installed" && e.override !== "true")
    const tarpAt = first(installed.map(e => at(e.at)))
    markWeek("tarps_completed", id, installed.map(e => at(e.at)))
    const tarpClosures = candidates("tarp_complete")
    const explicitNonInstall = events.some(e => e.action === "tarp_mobilization_only" || e.action === "tarp_administratively_closed")
    if (!finite(tarpAt) && !explicitNonInstall &&
        (tarpClosures.some(e => inWeek(at(e.at))) || stage === "tarp_complete" || row.tarp_conversion_active)) {
      mark("tarps_completed", id, false)
    }

    const roofEvents = milestone("completed").filter(e => roof(e.job_type))
    const roofAt = first(roofEvents.map(e => at(e.at)))
    const unknownCompletion = candidates("completed").some(e => !e.job_type || !transition(e))
    // An earlier untyped completion could be the same roof; a later typed
    // repeat cannot establish a new first-completion date.
    const earlierAmbiguousCompletion = finite(roofAt) && candidates("completed").some(e =>
      (!e.job_type || !transition(e)) && at(e.at) < roofAt)
    if (earlierAmbiguousCompletion) mark("roofs_completed", id, false)
    else markWeek("roofs_completed", id, roofEvents.map(e => at(e.at)))
    if (!finite(roofAt) && !estimateOnly(type) &&
        (unknownCompletion || (roof(type) && ["completed", "invoiced", "paid"].includes(stage)))) {
      mark("roofs_completed", id, false)
    } else if (!finite(roofAt) && unknownCompletion) {
      // A current estimate-only classification cannot disprove an older roof.
      mark("roofs_completed", id, false)
    }

    const packageSigns = packages.filter(p => original(p.package_type) &&
      finite(at(p.signed_at)) && at(p.signed_at) <= snap)
    const signatureEvents = events.filter(e => e.kind === "document_package_signed" && original(e.package_type))
    // A staff-recorded contract_signed milestone is a recorded date (not a
    // claimed actual signature date). EMS signing does not enter this stage.
    const manualSigns = milestone("contract_signed")
    const signs = [...packageSigns.map(p => at(p.signed_at)),
      ...signatureEvents.map(e => at(e.at)), ...manualSigns.map(e => at(e.at))]
    const signedAt = first(signs)
    markWeek("contracts_signed", id, signs)
    if (!finite(signedAt) && (candidates("contract_signed").length ||
        ["contract_signed", "pre_production", "in_production"].includes(stage) ||
        norm(row.contract_status) === "signed" || (roof(type) && ["completed","invoiced","paid"].includes(stage)))) {
      mark("contracts_signed", id, false)
    }

    // Identify scope using the stage at the time of the transition, not an
    // uploaded invoice or today's potentially converted job type.
    const invoiceEvents = milestone("invoiced")
    const invoiceDates: Record<"tarp" | "roof" | "unknown", number[]> = { tarp: [], roof: [], unknown: [] }
    for (const e of invoiceEvents) {
      const n = at(e.at)
      const precedingTarp = finite(tarpAt) && tarpAt <= n
      const precedingRoof = finite(roofAt) && roofAt <= n
      const afterSignature = finite(signedAt) && signedAt <= n
      let scope: "tarp" | "roof" | "unknown" = "unknown"
      if (e.previous_stage === "tarp_complete" || tarp(e.job_type)) scope = "tarp"
      else if (roof(e.job_type) && e.previous_stage === "completed") scope = "roof"
      else if (precedingRoof && (!precedingTarp || roofAt > tarpAt)) scope = "roof"
      else if (precedingTarp && !afterSignature && !precedingRoof) scope = "tarp"
      invoiceDates[scope].push(n)
    }
    // Only the first unknown invoice is counted, and only if it is the first
    // invoice evidence overall. Later unscoped entries may be reissues.
    const invoiceTarp = first(invoiceDates.tarp), invoiceRoof = first(invoiceDates.roof)
    const invoiceUnknown = first(invoiceDates.unknown)
    const firstInvoice = first(invoiceEvents.map(e => at(e.at)))
    if (inWeek(firstInvoice)) mark("jobs_invoiced", id, true)
    for (const n of [invoiceTarp, invoiceRoof]) {
      if (!inWeek(n) || n === firstInvoice) continue
      if (finite(invoiceUnknown) && invoiceUnknown <= n) mark("jobs_invoiced", id, false)
      else mark("jobs_invoiced", id, true)
    }
    if (invoiceDates.unknown.some(n => n !== firstInvoice && inWeek(n)) ||
        (!finite(firstInvoice) && (["invoiced","paid"].includes(stage) || candidates("invoiced").length))) {
      mark("jobs_invoiced", id, false)
    }

    const inactive = excluded(stage) || excluded(row.contract_status)
    const onlyInactivePackages = packageSigns.length > 0 && packageSigns.every(p => excluded(p.status))
    if (!inactive && !onlyInactivePackages) {
      if (["contract_signed", "pre_production"].includes(stage)) {
        // Chairman-confirmed: current contract_signed/pre_production
        // establishes signed, unstarted work. A dated signature is required
        // only for weekly activity, not this current backlog. Tarp and
        // tarp_complete are separate EMS milestones and never evidence of
        // roofing commencement.
        const contradictoryStart = milestone("in_production").concat(milestone("completed"))
          .some(e => !finite(signedAt) || at(e.at) >= signedAt)
        mark("signed_contracts_not_started", id, !contradictoryStart)
      } else if (finite(signedAt) && !["in_production", "completed"].includes(stage)) {
        // A tarp invoice or an ambiguous/reopened state does not prove that
        // a subsequent original contract started.
        const started = milestone("in_production").concat(roofEvents).some(e => at(e.at) >= signedAt)
        const roofingInvoice = finite(invoiceRoof) && invoiceRoof >= signedAt
        if (!started && !roofingInvoice) mark("signed_contracts_not_started", id, false)
      } else if (norm(row.contract_status) === "signed" && !finite(signedAt) &&
                 !["in_production", "completed"].includes(stage)) {
        mark("signed_contracts_not_started", id, false)
      }
    }

    // Do not silently discard archived or disqualified completed work:
    // the status does not establish whether the bill was issued.
    if (finite(tarpAt) && !(finite(invoiceTarp) && invoiceTarp >= tarpAt)) {
      if (stage === "tarp_complete" && !finite(invoiceUnknown)) mark("completed_jobs_awaiting_invoicing", id, true)
      else mark("completed_jobs_awaiting_invoicing", id, false)
    }
    if (finite(roofAt) && !(finite(invoiceRoof) && invoiceRoof >= roofAt)) {
      if (stage === "completed" && roof(type) && !(finite(invoiceUnknown) && invoiceUnknown >= roofAt)) {
        mark("completed_jobs_awaiting_invoicing", id, true)
      } else if (!["invoiced","paid"].includes(stage) || !roof(type) ||
                 (finite(invoiceUnknown) && invoiceUnknown >= roofAt)) {
        mark("completed_jobs_awaiting_invoicing", id, false)
      }
    }
    if ((!finite(roofAt) && (stage === "completed" || unknownCompletion) && !estimateOnly(type)) ||
        (!finite(tarpAt) && !explicitNonInstall && stage === "tarp_complete") ||
        (events.some(e => e.action === "tarp_mobilization_only" || e.action === "tarp_administratively_closed") &&
         !finite(invoiceTarp))) {
      mark("completed_jobs_awaiting_invoicing", id, false)
    }
  }

  const measurements = Object.fromEntries(keys.map(key => {
    const f = findings[key]
    // A confirmed job can still have an uncertain sibling work scope.
    // Report both distinct uncertain candidates and those not already counted.
    const unknown = f.uncertain.size
    const additionalUnknown = [...f.uncertain].filter(id => !f.confirmed.has(id)).length
    const isBacklog = key === "signed_contracts_not_started" || key === "completed_jobs_awaiting_invoicing"
    const uncertainty = []
    if (unknown) uncertainty.push("One or more candidate jobs lack attributable lifecycle, scope or date evidence; uncertain candidates may overlap confirmed jobs.")
    if (!isBacklog) uncertainty.push("Historical event completeness has not been reconciled; verified count is a lower bound, not an exhaustive total.")
    if (key === "completed_jobs_awaiting_invoicing" && rows.some(r => r.job_id)) uncertainty.push("Current billing backlog is evidence-qualified; absence of an invoice event alone is not proof of absence.")
    if (end > snap && !isBacklog) uncertainty.push("Reporting period extends beyond the snapshot.")
    const incomplete = uncertainty.length > 0
    return [key, {
      status: incomplete ? (f.confirmed.size ? "partial" : "unavailable") : "complete",
      verified_count: incomplete && !f.confirmed.size ? null : f.confirmed.size,
      unverified_population: unknown,
      unverified_additional_population: additionalUnknown,
      uncertainty_reasons: uncertainty,
      ...definitions[key],
    }]
  }))
  return {
    ok: true, source: "contractor-navigator", schema_version: 1,
    tenant, generated_at: snapshot, reporting_period: { ...period, start_inclusive: true, end_exclusive: true },
    backlog_snapshot_at: snapshot, measurements
  }
}

// Dependency injection lets the route contract be tested without live secrets
// or customer data. The caller uses the existing Ops Intel service validator.
export function createProductionMetricsHandler(
  query: (sql: string, parameters: unknown[]) => Promise<{ rows: EvidenceRow[] }>,
  authorized: (request: any) => boolean
) {
  return async (request: any, reply: any) => {
    reply.header("Cache-Control", "no-store")
    if (!authorized(request)) return reply.code(401).send({ ok: false, error: "Authentication required" })
    const tenantSlug = String(request.params?.tenantSlug || "").trim()
    const period = parseProductionPeriod(request.query?.start, request.query?.end)
    if (!tenantSlug || !period) return reply.code(400).send({
      ok: false, error: "Explicit tenant and ISO 8601 start/end instants with timezone required; start must precede end"
    })
    try {
      const result = await query(productionMetricsSql, [tenantSlug])
      if (!result.rows.length) return reply.code(404).send({ ok: false, error: "Tenant not found" })
      if (result.rows.some(row => row.tenant_slug !== tenantSlug || row.tenant_id !== result.rows[0].tenant_id)) {
        return reply.code(500).send({ ok: false, error: "Production evidence scope unavailable" })
      }
      return reply.send(projectProductionMetrics(result.rows, period))
    } catch (err) {
      // Do not return SQL or record contents to a caller.
      request.log?.error?.({ err }, "Production metrics unavailable")
      return reply.code(503).send({ ok: false, error: "Production evidence unavailable" })
    }
  }
}
