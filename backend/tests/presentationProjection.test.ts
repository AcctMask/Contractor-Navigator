import assert from "node:assert/strict"
import { test } from "node:test"
import { buildPresentationWorkspace, isPresentationTenantScope, tenantPseudonym } from "../src/services/presentationProjection"

const secret = "synthetic-presentation-projection-test-secret"

test("customer and job pseudonyms are stable within a tenant and scoped across tenants", () => {
  const first = tenantPseudonym(21, "customer", 987654321, secret)
  assert.equal(first, tenantPseudonym(21, "customer", 987654321, secret))
  assert.notEqual(first, tenantPseudonym(22, "customer", 987654321, secret))
  assert.notEqual(first, tenantPseudonym(21, "job", 987654321, secret))
})

test("presentation projection requires an exact positive tenant match", () => {
  assert.equal(isPresentationTenantScope(21, 21), true)
  assert.equal(isPresentationTenantScope(21, 22), false)
  assert.equal(isPresentationTenantScope(0, 0), false)
  assert.equal(isPresentationTenantScope("21x", 21), false)
})

test("projection allowlist omits names, contact data, free text, coordinates, identifiers and document URLs", () => {
  const marker = "LEAK-ME-ORIGINAL-CUSTOMER-CONTENT"
  const workspace = buildPresentationWorkspace({
    tenantId: 21,
    secret,
    customers: [{ id: 987654321, full_name: marker, phone: marker, email: marker, address: marker }],
    jobs: [{
      id: 876543210, customer_id: 987654321, stage: "estimate_sent", job_type: "residential",
      estimate_status: "sent", contract_status: "signed", created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z", external_job_id: marker, address1: marker,
      latitude: 44.123, longitude: -73.345, phone: marker, signature: marker,
    }],
    calendar: [{ id: 765432109, job_id: 876543210, title: marker, location: marker, notes: marker,
      start_time: "2026-01-03T00:00:00Z", end_time: null, event_type: "inspection" }],
    events: [{ id: 654321098, job_id: 876543210, kind: "customer_sms_received", message: marker,
      meta: { customer_id: 987654321, body: marker, phone: marker }, created_at: "2026-01-04T00:00:00Z" },
      { id: 654321097, job_id: 876543210, kind: "staff_note", message: marker,
        meta: { note: marker }, created_at: "2026-01-05T00:00:00Z" }],
    documents: [{ id: 543210987, job_id: 876543210, document_type: "contract", signed: true,
      file_url: marker, storage_url: marker, metadata: { signature: marker }, created_at: "2026-01-06T00:00:00Z",
      updated_at: "2026-01-07T00:00:00Z" }],
  })
  const json = JSON.stringify(workspace)
  assert.equal(json.includes(marker), false)
  for (const rawId of ["987654321", "876543210", "765432109", "654321098", "543210987"]) {
    assert.equal(json.includes(rawId), false)
  }
  assert.deepEqual(Object.keys(workspace), ["customers", "jobs", "calendar", "timeline", "notes", "sms", "documents"])
  assert.equal(workspace.sms[0].contentWithheld, true)
  assert.equal(workspace.documents[0].status, "signed")
})

test("unknown workflow values collapse to safe categories", () => {
  const workspace = buildPresentationWorkspace({
    tenantId: 1, secret, customers: [],
    jobs: [{ id: 1, customer_id: null, stage: "customer name plus address", job_type: "CUSTOMER FREE TEXT", estimate_status: "phone 5551234" }],
    calendar: [], events: [], documents: [],
  })
  assert.equal(workspace.jobs[0].stage, "in_progress")
  assert.equal(workspace.jobs[0].type, "other")
  assert.equal(workspace.jobs[0].estimateStatus, "other")
})
