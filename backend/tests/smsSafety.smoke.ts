import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  getTwilioErrorCode,
  isPermanentTwilioDeliveryFailure,
  getSmsRetryCooldownMs,
  isSmsRetryExhausted,
  SMS_RETRY_POLICY_VERSION,
} from "../src/services/smsDeliveryPolicy"

for (const code of [21211, 21265, 21266, 21268, 21610]) {
  assert.equal(isPermanentTwilioDeliveryFailure({ code }), true, String(code))
}
for (const code of [undefined, null, "", "oops", 30001, 500, 0]) {
  assert.equal(isPermanentTwilioDeliveryFailure({ code }), false, String(code))
}
assert.equal(getTwilioErrorCode({ code: "21610" }), 21610)
assert.equal(getTwilioErrorCode({ code: null }), null)
assert.equal(isSmsRetryExhausted(0), false)
assert.equal(isSmsRetryExhausted(1), false)
assert.equal(isSmsRetryExhausted(2), false)
assert.equal(isSmsRetryExhausted(3), true)
assert.equal(getSmsRetryCooldownMs(1), 300000)
assert.equal(getSmsRetryCooldownMs(2), 900000)
assert.equal(getSmsRetryCooldownMs(3), 0)

const engine = readFileSync(resolve("src/services/followupEngine.ts"), "utf8")
const scheduler = readFileSync(resolve("src/services/followupScheduler.ts"), "utf8")
const stats = readFileSync(resolve("src/services/smsDeliveryStats.ts"), "utf8")
const queue = engine.slice(engine.indexOf("export async function queueAiFollowupByTenantSlug"))
assert.ok(queue.indexOf("if (customerIsDnc)") < queue.indexOf('"ai_message_generated"'), "DNC before generation")
assert.ok(queue.includes("markPhoneAsDnc(tenantId, callbackNumber"), "Twilio 21610 persists DNC")
assert.ok(queue.includes("sms_retry_policy: SMS_RETRY_POLICY_VERSION"), "versioned failure events")
assert.ok(queue.includes("isSmsRetryExhausted(failureCount)"), "pause after three send failures")
assert.ok(queue.includes("notifySmsDeliveryHalt"), "staff notification")
assert.ok(scheduler.includes("if (schedulerPassInProgress) return"), "overlap guard")
assert.ok(scheduler.includes("and j.bot_paused is not true"), "exclude paused before limit 500")
assert.ok(scheduler.includes("getSmsFailureStreak("), "retry guard in scheduler")
assert.ok(scheduler.includes('job.stage === "lead" && job.crm_flow_key === "weather_evidence_report"'), "retain October 23 weather lead routing")
assert.ok(scheduler.includes("INITIAL_LEAD_GRACE_MS"), "retain minimum grace")
assert.ok(scheduler.includes("QUIET_START_HOUR = 19"), "retain quiet hours")
assert.ok(scheduler.includes("QUIET_END_HOUR = 7"), "retain quiet hours")
assert.ok(stats.includes("f.tenant_id = $1"), "tenant isolation")
assert.ok(stats.includes("f.meta->>'sms_retry_policy' = $5"), "historic failures excluded")
assert.ok(stats.includes("s.kind = 'ai_message_sent'"), "successful send resets streak")
assert.ok(SMS_RETRY_POLICY_VERSION)
console.log("PASS SMS policy and source-level protections (no network or database)")

import { tenantCommunicationIdentity, tenantSmsFrom, tenantOwnerEmail, AA_EMAIL_FROM, AA_REPLY_TO } from "../src/services/tenantCommunicationIdentity"

assert.equal(tenantSmsFrom("actual-assistant-llc"), "+17274964442")
assert.equal(tenantSmsFrom("actual-assistant-llc", "+17274964442"), "+17274964442")
assert.equal(tenantSmsFrom("g2g-roofing"), null, "preserve configured Good2Go transport")
assert.equal(tenantSmsFrom("g2g-roofing", "+18557663246"), "+18557663246")
assert.throws(() => tenantSmsFrom("actual-assistant-llc", "+18557663246"))
assert.throws(() => tenantSmsFrom("g2g-roofing", "+17274964442"))
assert.throws(() => tenantCommunicationIdentity("unconfigured"))
assert.throws(() => tenantCommunicationIdentity(""))
assert.equal(tenantOwnerEmail("actual-assistant-llc", "legacy@example.invalid"), "actualassistant.ai@gmail.com")
assert.equal(tenantOwnerEmail("g2g-roofing", "legacy@example.invalid"), "legacy@example.invalid")
assert.equal(AA_EMAIL_FROM, "Actual Assistant <support@actualassistance.com>")
assert.equal(AA_REPLY_TO, "support@actualassistance.com")
assert.ok(queue.includes("await sendTenantSMS(tenantSlug,"), "scheduler SMS selects tenant sender")
console.log("PASS tenant communication identity and fail-closed routing")


import { resolveCommunicationTenantSlug } from "../src/services/tenantCommunicationIdentity"
import { detectExplicitHumanRequest, callbackIsDeclined, runExplicitHumanHandoff } from "../src/services/inboundHumanRequest"

const lookupCalls: string[] = []
const lookup = async (id: string) => {
  lookupCalls.push(id)
  return ({ "1": "g2g-roofing", "2": "actual-assistant-llc", "3": "unconfigured", "9007199254740993": "actual-assistant-llc" } as Record<string, string>)[id]
}
for (const [id, slug] of [[1, "g2g-roofing"], ["1", "g2g-roofing"], [2, "actual-assistant-llc"], ["2", "actual-assistant-llc"], ["9007199254740993", "actual-assistant-llc"]] as const) {
  assert.equal(await resolveCommunicationTenantSlug(id, lookup), slug)
}
assert.deepEqual(lookupCalls, ["1", "1", "2", "2", "9007199254740993"])
assert.equal(await resolveCommunicationTenantSlug("g2g-roofing", lookup), "g2g-roofing")
assert.equal(await resolveCommunicationTenantSlug("actual-assistant-llc", lookup), "actual-assistant-llc")
for (const invalid of ["unconfigured", "", "0", "01", "1 OR 1=1", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "3", 99]) {
  await assert.rejects(() => resolveCommunicationTenantSlug(invalid, lookup))
}
await assert.rejects(() => resolveCommunicationTenantSlug("2", async () => { throw new Error("database offline") }))
for (const tenant of ["actual-assistant-llc", "g2g-roofing"]) {
  for (const message of ["can someone call me?", "can some call me?", "Please call me", "Could you phone me?", "Can I speak to a human?", "I need a callback", "call back"]) {
    assert.equal(detectExplicitHumanRequest(tenant, message), "callback_request", message)
  }
  for (const message of ["Don't call me", "Please do not call me", "I'll call back", "No callback", "I just have a question"]) {
    assert.equal(detectExplicitHumanRequest(tenant, message), null, message)
  }
}
for (const message of ["I'd like a demo", "I’d like a demonstration", "Could I schedule a demo?", "demo please", "Can I see a demo?"]) {
  assert.equal(detectExplicitHumanRequest("actual-assistant-llc", message), "demo_request", message)
  assert.equal(detectExplicitHumanRequest("g2g-roofing", message), null, message)
}
for (const message of ["I don't want a demo", "I already saw a demo", "I don't need a demonstration"]) {
  assert.equal(detectExplicitHumanRequest("actual-assistant-llc", message), null, message)
}
assert.equal(callbackIsDeclined("Don't call me"), true)

for (const previouslyPaused of [true, false]) {
  for (const providerFailure of [true, false]) {
    const calls: string[] = []
    const outcome = await runExplicitHumanHandoff({
      pause: async () => { calls.push("pause"); return !previouslyPaused },
      recordSignal: async () => { calls.push("signal") },
      notify: async () => {
        calls.push("notify")
        if (providerFailure) throw new Error("provider offline")
        return { email: { ok: true } }
      },
      recordAlert: async result => {
        calls.push("alert outcome")
        assert.equal("error" in result, providerFailure)
      },
      acknowledge: async () => { calls.push("ack") },
    })
    assert.equal(outcome.newlyPaused, !previouslyPaused)
    assert.deepEqual(calls, ["pause", "signal", "notify", "alert outcome", ...(!previouslyPaused ? ["ack"] : [])])
  }
}
const inbound = engine.slice(engine.indexOf("export async function handleInboundMessageByTenantSlug"))
assert.ok(inbound.indexOf("detectExplicitHumanRequest(tenantSlug, trimmed)") >= 0)
assert.ok(inbound.indexOf("detectExplicitHumanRequest(tenantSlug, trimmed)") < inbound.indexOf("if (currentJob.bot_paused)"))
assert.ok(inbound.includes("notify: () => sendBuyingSignalAlerts(currentJob"))
assert.ok(inbound.includes("where tenant_id = $1 and id = $2 and bot_paused is not true"))
assert.ok(inbound.includes("where tenant_id = $1 and job_id = $2 and status = 'pending'"))
assert.ok(inbound.includes("if (!replyPhone || await isPhoneDnc(tenantId, replyPhone)) return"))
console.log("PASS bigint tenant lookup, explicit human requests, pause before alert, provider failure and existing pause preservation")
