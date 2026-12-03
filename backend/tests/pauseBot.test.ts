import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
const source = readFileSync(new URL("../src/services/followupEngine.ts", import.meta.url), "utf8")
const inbound = source.slice(source.indexOf("export async function handleInboundMessageByTenantSlug"))
test("paused inbound is recorded before suppression and before automated response", () => {
  const record = inbound.indexOf('"customer_reply"')
  const guard = inbound.indexOf("if (currentJob.bot_paused)")
  const response = inbound.indexOf("detectCustomerFrustration(")
  assert.ok(record >= 0 && record < guard && guard < response)
  assert.match(inbound.slice(guard, response), /return \{ ok: true, suppressed: true, reason: "bot_paused" \}/)
})
test("scheduled pause protection remains", () => {
  assert.match(source, /if \(job\.bot_paused\) \{[\s\S]*?return \{ ok: true, skipped: true, reason: "bot_paused" \}/)
})
