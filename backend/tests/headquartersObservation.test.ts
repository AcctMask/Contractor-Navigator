import assert from "node:assert/strict"
import { test } from "node:test"

// Synthetic identifiers only. No production credential, network or database.
const tenants = [
  { id: "10", slug: "actual-assistant-llc", uuid: "00000000-0000-4000-8000-000000000010" },
  { id: "20", slug: "g2g-roofing", uuid: "00000000-0000-4000-8000-000000000020" },
]
const token = "isolated-Navigator-boundary-test-token-000001"
const composerSecret = "isolated-composer-test-secret"
const priorToken = process.env.HEADQUARTERS_BOUNDARY_TOKEN
const priorBindings = process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS
const configuredBindings = tenants.map(t => ({ navigator_tenant_id: t.id, tenant_slug: t.slug, owner_controls_tenant_id: t.uuid }))
const priorComposer = process.env.HEADQUARTERS_COMPOSER_SECRET
process.env.HEADQUARTERS_COMPOSER_SECRET = composerSecret
const { submitNavigatorObservation, composeNavigatorCandidate } = await import("../src/services/headquartersService.ts")
const originalFetch = globalThis.fetch

function fixture(t = tenants[0]) {
  return {
    id: "navigator-sms-" + t.id + "-1-123",
    tenant_id: t.id, tenant_slug: t.slug, assistant_type: "ai_followup",
    type: "customer_behavior", summary: "Synthetic observation",
    observed_at: "2026-12-29T10:00:00Z", approved_at: "2026-12-29T10:00:00Z",
    evidence: { channel: "sms", direction: "inbound", job_id: 1 },
  }
}

function mockFetch(fn: (url: string, options: RequestInit) => Promise<Response>) {
  globalThis.fetch = (async (url: URL | RequestInfo, options?: RequestInit) => {
    assert.ok(options)
    return fn(String(url), options)
  }) as typeof fetch
}

test("Headquarters observation boundary compatibility", async t => {
  try {
    process.env.HEADQUARTERS_BOUNDARY_TOKEN = token
    process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS = JSON.stringify(configuredBindings)
    for (const tenant of tenants) {
      await t.test("authenticates canonical tenant " + tenant.slug, async () => {
        const input = fixture(tenant)
        let calls = 0
        mockFetch(async (url, options) => {
          calls++
          assert.match(url, /^https:.*\/api\/headquarters\/operational-observation$/)
          assert.equal(options.method, "POST")
          assert.equal(options.redirect, "error")
          const headers = new Headers(options.headers)
          assert.equal(headers.get("authorization"), "Bearer " + token)
          assert.equal(headers.get("x-aa-headquarters-composer-secret"), null)
          assert.equal(headers.get("user-agent"), "aa-navigator-observation-producer")
          const body = JSON.parse(String(options.body))
          assert.deepEqual(body, { ...input, tenant_id: tenant.uuid, status: "approved", application: "navigator", source_system: "aa-contractor-navigator" })
          assert.equal(JSON.stringify(body).includes(token), false)
          return Response.json({ ok: true })
        })
        await submitNavigatorObservation(input)
        assert.equal(calls, 1)
      })
    }

    await t.test("outbound SMS and Voice preserve existing producer and evidence", async () => {
      for (const [suffix, channel, type] of [["sms-outbound", "sms", "service_result"], ["voice", "voice", "customer_behavior"]]) {
        const input = { ...fixture(), id: "navigator-" + suffix + "-10-1-test", type, evidence: { channel, job_id: 1 } }
        mockFetch(async (_url, options) => {
          const body = JSON.parse(String(options.body))
          assert.equal(body.id, input.id)
          assert.equal(body.type, type)
          assert.deepEqual(body.evidence, input.evidence)
          return Response.json({ ok: true })
        })
        await submitNavigatorObservation(input)
      }
    })

    await t.test("missing or malformed dedicated token fails closed before network", async () => {
      for (const invalid of [undefined, "", composerSecret, "x".repeat(513), "a".repeat(32) + "\n"]) {
        if (invalid === undefined) delete process.env.HEADQUARTERS_BOUNDARY_TOKEN
        else process.env.HEADQUARTERS_BOUNDARY_TOKEN = invalid
        mockFetch(async () => { throw Error("unexpected network") })
        await assert.rejects(submitNavigatorObservation(fixture()), /HEADQUARTERS_BOUNDARY_TOKEN is missing or invalid/)
      }
      process.env.HEADQUARTERS_BOUNDARY_TOKEN = token
    })

    await t.test("cross-tenant or unrecognized local identity cannot send", async () => {
      mockFetch(async () => { throw Error("unexpected network") })
      for (const input of [
        { ...fixture(), tenant_slug: tenants[1].slug },
        { ...fixture(), tenant_id: "999" },
        { ...fixture(), tenant_slug: "other-tenant" },
      ]) await assert.rejects(submitNavigatorObservation(input), /tenant mapping unavailable/)
    })

    await t.test("noncanonical identity rejected before network", async () => {
      mockFetch(async () => { throw Error("unexpected network") })
      for (const input of [{ ...fixture(), tenant_id: "10 OR 1=1" }, { ...fixture(), tenant_slug: "Good2Go" }]) {
        await assert.rejects(submitNavigatorObservation(input), /canonical Navigator tenant identity/)
      }
    })

    await t.test("missing, invalid or ambiguous configured identities fail closed", async () => {
      mockFetch(async () => { throw Error("unexpected network") })
      const first = configuredBindings[0]
      const second = configuredBindings[1]
      for (const raw of [
        undefined, "{", "null", "[]", "{}",
        JSON.stringify([{ ...first, owner_controls_tenant_id: "10" }]),
        JSON.stringify([{ ...first, tenant_slug: "*" }]),
        JSON.stringify([first, { ...second, navigator_tenant_id: first.navigator_tenant_id }]),
        JSON.stringify([first, { ...second, tenant_slug: first.tenant_slug }]),
        JSON.stringify([first, { ...second, owner_controls_tenant_id: first.owner_controls_tenant_id }]),
      ]) {
        if (raw === undefined) delete process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS
        else process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS = raw
        await assert.rejects(submitNavigatorObservation(fixture()), /tenant mappings unavailable/)
      }
      process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS = JSON.stringify(configuredBindings)
    })

    await t.test("HGL non-success responses and invalid success envelopes reject without leaking token", async () => {
      for (const status of [401, 403, 409, 503]) {
        mockFetch(async () => Response.json({ error: token }, { status }))
        await assert.rejects(submitNavigatorObservation(fixture()), { message: "Headquarters observation submission failed: " + status })
      }
      mockFetch(async () => Response.json({ ok: false }))
      await assert.rejects(submitNavigatorObservation(fixture()), /did not return ok=true/)
    })

    await t.test("composer remains on original endpoint, secret, payload and response contract", async () => {
      delete process.env.HEADQUARTERS_BOUNDARY_TOKEN
      mockFetch(async (url, options) => {
        assert.match(url, /^https:.*\/api\/headquarters\/compose$/)
        const headers = new Headers(options.headers)
        assert.equal(headers.get("x-aa-headquarters-composer-secret"), composerSecret)
        assert.equal(headers.get("authorization"), null)
        assert.deepEqual(JSON.parse(String(options.body)), {
          tenant_slug: "g2g-roofing", consumer: "navigator",
          task: "synthetic", channel: "sms", current_context: { example: true },
        })
        return Response.json({ candidate: { text: "Synthetic composition" } })
      })
      assert.deepEqual(await composeNavigatorCandidate({ tenantSlug: "g2g-roofing", task: "synthetic", channel: "sms", currentContext: { example: true } }), { text: "Synthetic composition" })
    })
  } finally {
    globalThis.fetch = originalFetch
    if (priorToken === undefined) delete process.env.HEADQUARTERS_BOUNDARY_TOKEN
    else process.env.HEADQUARTERS_BOUNDARY_TOKEN = priorToken
    if (priorBindings === undefined) delete process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS
    else process.env.HEADQUARTERS_OBSERVATION_TENANT_BINDINGS = priorBindings
    if (priorComposer === undefined) delete process.env.HEADQUARTERS_COMPOSER_SECRET
    else process.env.HEADQUARTERS_COMPOSER_SECRET = priorComposer
  }
})
