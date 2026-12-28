// Run: node --test backend/tests/aaDemoNotification.test.cjs (Node 22.13+)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const vm = require("node:vm");
const path = require("node:path");

const filename = path.join(__dirname, "../src/services/businessDevelopmentIntakeService.ts");
const source = readFileSync(filename, "utf8")
  .replace(/^import .*\n/gm, "")
  .replace(/^export /gm, "");
const js = stripTypeScriptTypes(source);
async function notify(overrides = {}, env = { G2G_GMAIL_TO: "g2g@example.com", ALERT_EMAIL_TO: "fallback@example.com" }) {
  const calls = [];
  const ctx = {
    process: { env }, console: { warn() {} },
    sendAlertEmail: async (...args) => { calls.push(["legacy", ...args]); return { ok: true }; },
    sendActualAssistantNavigatorEmail: async (args) => { calls.push(["aa", args]); return { ok: true }; }
  };
  vm.runInNewContext(js + "\nthis.notify = notifyStaff;", ctx);
  const input = {
    tenantSlug: "actual-assistant-llc", source: "manual_office_entry",
    sourceDetail: "Website Demo Request", customerName: "QA Example", ...overrides
  };
  const result = await ctx.notify({ action: "created_job", job_id: 42, source: input.source }, input);
  return { calls, result };
}
test("AA website demo exclusively uses AA sender and owner's AA inbox", async () => {
  const { calls } = await notify();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "aa");
  assert.equal(calls[0][1].to, "actualassistant.ai@gmail.com");
  assert.equal(calls[0][1].heading, "Website Demo Request");
  assert.ok(calls[0][1].lines.includes("Action: Created Navigator job #42"));
});
test("AA demo routing does not depend on legacy recipient settings", async () => {
  const { calls } = await notify({}, {});
  assert.equal(calls[0][1].to, "actualassistant.ai@gmail.com");
});
for (const overrides of [
  { tenantSlug: "good2go" },
  { sourceDetail: "Other office entry" },
  { source: "manual_office_email" },
  { source: "universal_outreach_reply" }
]) test("non-demo path retains established routing: " + JSON.stringify(overrides), async () => {
  const { calls } = await notify(overrides);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "legacy");
  assert.equal(calls[0][1], "g2g@example.com");
});
test("legacy fallback and missing-recipient behavior unchanged", async () => {
  const a = await notify({ tenantSlug: "good2go" }, { ALERT_EMAIL_TO: "fallback@example.com" });
  assert.equal(a.calls[0][1], "fallback@example.com");
  const b = await notify({ tenantSlug: "good2go" }, {});
  assert.equal(b.calls.length, 0);
  assert.equal(b.result.skipped, true);
});
