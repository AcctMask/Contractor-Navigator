import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import vm from "node:vm"

const source = readFileSync(new URL("../src/pages/JobDetail.tsx", import.meta.url), "utf8")
const match = source.match(/  async function archiveCustomerFile\(\) \{[\s\S]*?\n  \}/)
assert.ok(match, "Archive handler must be present")

function harness(confirm, response, token = "synthetic-signed-session") {
  const calls = [], errors = [], successes = []
  let reloads = 0
  const context = {
    id: 42, API_BASE: "https://navigator.example.invalid",
    getTenantSlug: () => "qa-tenant", getToken: () => token,
    window: { confirm: () => confirm }, setError: () => {}, setStatus: () => {},
    errorToast: value => errors.push(value), successToast: value => successes.push(value),
    loadJob: async () => { reloads++ },
    fetch: async (url, options) => { calls.push({ url, ...options }); return response },
  }
  const archive = vm.runInNewContext(match[0] + "\narchiveCustomerFile", context)
  return { archive, calls, errors, successes, reloads: () => reloads }
}

test("confirmed archive sends the current signed bearer", async () => {
  const h = harness(true, { ok: true, json: async () => ({ ok: true }) })
  await h.archive()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].url, "https://navigator.example.invalid/admin/job/qa-tenant/42/archive")
  assert.equal(h.calls[0].method, "POST")
  assert.equal(h.calls[0].headers.Authorization, "Bearer synthetic-signed-session")
  assert.equal(h.calls[0].headers["Content-Type"], "application/json")
  assert.deepEqual(JSON.parse(h.calls[0].body), { reason: "Archived from Job Detail screen" })
  assert.equal(h.successes.length, 1)
  assert.equal(h.reloads(), 1)
})

test("cancelled archive sends no request", async () => {
  const h = harness(false)
  await h.archive()
  assert.equal(h.calls.length, 0)
  assert.equal(h.reloads(), 0)
})

test("rejected authorization never reports archive success", async () => {
  const h = harness(true, { ok: false, json: async () => ({ ok: false, error: "Session no longer authorized" }) }, "revoked")
  await h.archive()
  assert.equal(h.calls[0].headers.Authorization, "Bearer revoked")
  assert.deepEqual(h.errors, ["Session no longer authorized"])
  assert.equal(h.successes.length, 0)
  assert.equal(h.reloads(), 0)
})
