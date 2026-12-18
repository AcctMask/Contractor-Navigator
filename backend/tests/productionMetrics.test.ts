import assert from "node:assert/strict"
import { test } from "node:test"
import { parseProductionPeriod, projectProductionMetrics, createProductionMetricsHandler } from "../src/services/productionMetrics"
import type { EvidenceRow } from "../src/services/productionMetrics"
import { enforcePresentationSession } from "../src/services/presentationAuthorization"

const period = parseProductionPeriod("2026-12-07T00:00:00-05:00", "2026-12-14T00:00:00-05:00")!
const week = "2026-12-09T13:00:00Z"
const earlier = "2026-11-20T13:00:00Z"
const row = (id: string, fields: Partial<EvidenceRow> = {}): EvidenceRow => ({
  tenant_id: "1", tenant_slug: "test-roofing", snapshot_at: "2026-12-18T16:00:00Z",
  job_id: id, stage: "lead", job_type: "Roof", contract_status: null,
  tarp_conversion_active: false, events: [], packages: [], ...fields
})
const event = (stage: string, at: string, job_type = "Roof", previous_stage?: string) =>
  ({ kind: "production_lifecycle_stage_entered", stage, at, job_type, previous_stage })
const installed = (at: string) => ({
  kind: "manual_stage_updated", stage: "tarp_complete", at, action: "tarp_completed", outcome: "tarp_installed"
})
const original = (signed_at: string) => ({ package_type: "insurance_contract", status: "signed", signed_at })
const metrics = (rows: EvidenceRow[]) => projectProductionMetrics(rows, period)!.measurements

test("older jobs and jobs advanced to paid stay in the historical completion counts; no job-creation filter", () => {
  const m = metrics([
    row("old", { stage: "paid", events: [event("in_production", earlier), event("completed", week),
      event("invoiced", "2026-12-10T14:00:00Z", "Roof", "completed"), event("paid", "2026-12-11T12:00:00Z")] }),
    row("new", { stage: "lead" }),
    row("estimate", { stage: "completed", job_type: "Estimate Only", events: [event("completed", week, "Estimate Only")] }),
  ])
  assert.equal(m.roofs_completed.verified_count, 1)
  assert.equal(m.jobs_invoiced.verified_count, 1)
})
test("tarp installations deduplicate milestones but count repeat independent jobs; closures excluded", () => {
  const m = metrics([
    row("1", { stage: "tarp_complete", events: [installed(week), installed(week)] }),
    row("2", { stage: "tarp_complete", events: [installed(week)] }),
    row("3", { stage: "tarp_complete", events: [{ ...installed(week), action: "tarp_mobilization_only", outcome: "mobilization_only" }] }),
    row("4", { stage: "tarp_complete", events: [{ ...installed(week), action: "tarp_administratively_closed", override: "true" }] }),
    row("5", { stage: "tarp_complete", events: [installed(earlier), installed(week)] })
  ])
  assert.equal(m.tarps_completed.verified_count, 2)
})
test("original contracts only; prior signature does not become a new weekly signature on duplicate record", () => {
  const m = metrics([
    row("1", { stage: "contract_signed", packages: [original(week), original(week),
      { package_type: "supplement", status: "signed", signed_at: week }] }),
    row("2", { packages: [original(earlier), original(week)] }),
    row("3", { packages: [{ package_type: "ems_tarp", status: "signed", signed_at: week },
      { package_type: "supplement", status: "signed", signed_at: week },
      { package_type: "change_order", status: "signed", signed_at: week }] }),
  ])
  assert.equal(m.contracts_signed.verified_count, 1)
})
test("a tarp installation prior to signing is not roofing commencement", () => {
  const m = metrics([
    row("1", { stage: "pre_production", packages: [original(week)], events: [
      installed(earlier), event("invoiced", "2026-11-21T12:00:00Z", "Tarp", "tarp_complete")] }),
    row("2", { stage: "in_production", packages: [original(week)] }),
    row("3", { stage: "disqualified", packages: [original(week)] }),
    row("4", { stage: "contract_signed", packages: [{ ...original(week), status: "superseded" }] }),
  ])
  assert.equal(m.signed_contracts_not_started.verified_count, 1)
})
test("Chairman-confirmed stage semantics: current signed backlog does not require dated documents; tarp is EMS authorization only", () => {
  const m = metrics([
    row("signed", { stage: "contract_signed", job_type: "Roof" }),
    row("pre-production", { stage: "pre_production", job_type: "Roof" }),
    row("wa-signed", { stage: "tarp", job_type: "Tarp", events: [event("tarp", week, "Tarp")],
      packages: [{package_type: "ems_tarp", status: "signed", signed_at: week}] })
  ])
  assert.equal(m.signed_contracts_not_started.verified_count, 2)
  assert.equal(m.signed_contracts_not_started.status, "complete")
  const tarpOnly = metrics([row("wa-only", { stage: "tarp", job_type: "Tarp" })])
  assert.equal(tarpOnly.signed_contracts_not_started.verified_count, 0)
  assert.equal(tarpOnly.signed_contracts_not_started.status, "complete")
  assert.equal(m.contracts_signed.verified_count, null)
  assert.equal(m.tarps_completed.verified_count, null)
})
test("dated contract_signed milestone counts as original contract even if a converted job still has tarp job type", () => {
  const m = metrics([row("converted", { stage: "contract_signed", job_type: "Tarp",
    events: [installed(earlier), event("contract_signed", week, "Tarp")] })])
  assert.equal(m.contracts_signed.verified_count, 1)
  assert.equal(m.signed_contracts_not_started.verified_count, 1)
  assert.equal(m.tarps_completed.verified_count, null)
})
test("prior tarp invoicing does not eliminate roofing completion backlog", () => {
  const m = metrics([row("1", { stage: "completed", events: [
    installed(earlier), event("invoiced", "2026-11-21T12:00:00Z", "Tarp", "tarp_complete"),
    event("completed", week, "Roof", "in_production")
  ], packages: [original("2026-12-01T12:00:00Z")] })])
  assert.equal(m.completed_jobs_awaiting_invoicing.verified_count, 1)
})
test("invoice milestones deduplicate within scope and preserve independent roof invoice", () => {
  const m = metrics([row("1", { stage: "paid", events: [
    installed(earlier), event("invoiced", "2026-11-21T12:00:00Z", "Tarp", "tarp_complete"),
    event("completed", week), event("invoiced", "2026-12-10T12:00:00Z", "Roof", "completed"),
    event("invoiced", "2026-12-11T12:00:00Z", "Roof", "completed")
  ] })])
  assert.equal(m.jobs_invoiced.verified_count, 1)
})
test("Monday Eastern boundary includes start, excludes end, accepts explicit DST offsets", () => {
  assert.deepEqual(period, {start: "2026-12-07T05:00:00.000Z", end: "2026-12-14T05:00:00.000Z"})
  const m = metrics([
    row("1", { events: [installed(period.start)] }),
    row("2", { events: [installed(period.end)] }),
    row("3", { events: [installed("2026-12-07T04:59:59Z")] })
  ])
  assert.equal(m.tarps_completed.verified_count, 1)
  assert.equal(parseProductionPeriod("2026-02-30T00:00:00Z", period.end), null)
  assert.equal(parseProductionPeriod("2026-12-07", period.end), null)
  assert.equal(parseProductionPeriod(period.end, period.start), null)
})
test("unqualified historic completion and invoiced state are not invented zeroes or dates", () => {
  const m = metrics([row("1", { stage: "paid", events: [{kind: "manual_stage_updated", stage: "completed", at: week}] })])
  assert.equal(m.roofs_completed.status, "unavailable")
  assert.equal(m.roofs_completed.verified_count, null)
  assert.equal(m.roofs_completed.unverified_population, 1)
  assert.equal(m.jobs_invoiced.verified_count, null)
  assert.equal(m.jobs_invoiced.unverified_population, 1)
  const empty = metrics([row("", {job_id: null})])
  assert.equal(empty.signed_contracts_not_started.status, "complete")
  assert.equal(empty.signed_contracts_not_started.verified_count, 0)
})
test("aggregate response includes no job IDs, sensitive row properties or raw evidence", () => {
  const result = projectProductionMetrics([
    { ...row("PRIVATE_JOB_ID", { events: [installed(week)] }), customer_name: "PRIVATE_CUSTOMER", phone: "PRIVATE_PHONE" } as EvidenceRow,
    row("other", {tenant_id: "2", tenant_slug: "other", events: [installed(week)] })
  ], period)!
  assert.equal(result.measurements.tarps_completed.verified_count, 1)
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|job_id|PRIVATE_CUSTOMER/)
})
function harness() {
  const state: { status: number; body: any; queries: unknown[][] } = {status: 200, body: null, queries: []}
  const reply = { header() { return this }, code(n: number) { state.status = n; return this },
    send(payload: unknown) { state.body = payload; return payload } }
  const handler = createProductionMetricsHandler(async (_sql, params) => {
    state.queries.push(params)
    return { rows: params[0] === "missing" ? [] : [row("1", {events: [installed(week)]})] }
  }, request => request.headers["x-aa-activity-secret"] === "synthetic-service")
  return { state, reply, handler }
}
test("route denies absent credential, rejects invalid interval before query, scopes query by explicit tenant", async () => {
  const h = harness()
  const req = { headers: {}, params: {tenantSlug: "test-roofing"}, query: period }
  await h.handler(req, h.reply)
  assert.equal(h.state.status, 401)
  assert.equal(h.state.queries.length, 0)
  const authorized = {...req, headers: {"x-aa-activity-secret": "synthetic-service"}}
  await h.handler({...authorized, query: {}}, h.reply)
  assert.equal(h.state.status, 400)
  assert.equal(h.state.queries.length, 0)
  await h.handler(authorized, h.reply)
  assert.deepEqual(h.state.queries, [["test-roofing"]])
  assert.equal(h.state.body.measurements.tarps_completed.verified_count, 1)
  await h.handler({...authorized, params: {tenantSlug: "other"}}, h.reply)
  assert.equal(h.state.status, 500)
  await h.handler({...authorized, params: {tenantSlug: "missing"}}, h.reply)
  assert.equal(h.state.status, 404)
})
test("Presentation bearer is denied on the new service route, exact fallback service secret remains supported", async () => {
  const originalSecret = process.env.AA_ACTIVITY_GATEWAY_SECRET
  process.env.AA_ACTIVITY_GATEWAY_SECRET = "synthetic-secret"
  try {
    let status = 0
    const reply = { code(n: number) { status = n; return this }, send(x: unknown) { return x } }
    const req = {method: "GET", headers: {authorization: "Bearer presenter"},
      routeOptions: {url: "/integrations/ops-intel/:tenantSlug/production-metrics.json"}}
    await enforcePresentationSession(req, reply, async () => ({ role: "presentation" }))
    assert.equal(status, 403)
    status = 0
    await enforcePresentationSession({...req, headers: {authorization: "Bearer synthetic-secret"}},
      reply, async () => { throw new Error("not a user JWT") })
    assert.equal(status, 0)
    await enforcePresentationSession({...req, routeOptions: {url: "/integration/lookalike"},
      headers: {authorization: "Bearer synthetic-secret"}}, reply, async () => { throw new Error("not a user JWT") })
    assert.equal(status, 401)
  } finally {
    if (originalSecret === undefined) delete process.env.AA_ACTIVITY_GATEWAY_SECRET
    else process.env.AA_ACTIVITY_GATEWAY_SECRET = originalSecret
  }
})
