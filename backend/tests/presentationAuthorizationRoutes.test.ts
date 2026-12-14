import assert from "node:assert/strict"
import { after, test } from "node:test"
import Fastify from "fastify"
import { enforcePresentationSession } from "../src/services/presentationAuthorization"

const app = Fastify({ logger: false })
let operationalHandlerCalls = 0
const originalGatewaySecret = process.env.AA_ACTIVITY_GATEWAY_SECRET
process.env.AA_ACTIVITY_GATEWAY_SECRET = "synthetic-aa-gateway-credential"

app.addHook("preHandler", async (request, reply) => enforcePresentationSession(request, reply, async (token) => {
  if (token === "presenter") return { role: "presentation" }
  if (token === "staff") return { role: "staff" }
  throw new Error("session revoked or not a Navigator session")
}))

app.get("/auth/me", async () => ({ ok: true }))
app.patch("/auth/me/language", async () => ({ ok: true }))
app.get("/presentation/:tenantSlug/overview", async () => ({ ok: true }))
app.get("/admin/jobs/:tenantSlug", async () => { operationalHandlerCalls++; return { raw: "customer data" } })
app.post("/assets/:tenantSlug/job/:jobId/send-sms", async () => { operationalHandlerCalls++; return { sent: true } })
app.get("/assets/:tenantSlug/job/:jobId/download", async () => { operationalHandlerCalls++; return { file_url: "private" } })
app.patch("/auth/:tenantSlug/users/:userId/role", async () => { operationalHandlerCalls++; return { role: "admin" } })
app.post("/calendar/:tenantSlug/events", async () => { operationalHandlerCalls++; return { changed: true } })
app.get("/commercial/targets", async () => { operationalHandlerCalls++; return { rows: ["private"] } })
app.post("/commercial/email-queue/:id/send", async () => { operationalHandlerCalls++; return { sent: true } })
app.get("/integrations/ops-intel/:tenantSlug/sms-metrics.json", async (request, reply) => {
  operationalHandlerCalls++
  return request.headers.authorization === `Bearer ${process.env.AA_ACTIVITY_GATEWAY_SECRET}`
    ? { ok: true }
    : reply.code(401).send({ ok: false })
})
app.post("/integrations/financial-operations/authorization", async (request, reply) => {
  operationalHandlerCalls++
  return request.headers.authorization === `Bearer ${process.env.AA_ACTIVITY_GATEWAY_SECRET}`
    ? { ok: true }
    : reply.code(401).send({ ok: false })
})
after(async () => {
  await app.close()
  if (originalGatewaySecret === undefined) delete process.env.AA_ACTIVITY_GATEWAY_SECRET
  else process.env.AA_ACTIVITY_GATEWAY_SECRET = originalGatewaySecret
})

const presenter = { authorization: "Bearer presenter" }

test("direct API calls deny raw data, SMS, document, privilege, schedule and operational actions", async () => {
  const blocked = [
    ["GET", "/admin/jobs/tenant-a"],
    ["POST", "/assets/tenant-a/job/55/send-sms"],
    ["GET", "/assets/tenant-a/job/55/download"],
    ["PATCH", "/auth/tenant-a/users/55/role"],
    ["POST", "/calendar/tenant-a/events"],
    ["GET", "/commercial/targets"],
    ["POST", "/commercial/email-queue/10/send"],
  ] as const
  for (const [method, url] of blocked) {
    const response = await app.inject({ method, url, headers: presenter })
    assert.equal(response.statusCode, 403, `${method} ${url}`)
  }
  assert.equal(operationalHandlerCalls, 0)
})

test("direct API requests retain only session, preference and audited projection exceptions", async () => {
  for (const [method, url] of [
    ["GET", "/auth/me"],
    ["PATCH", "/auth/me/language"],
    ["GET", "/presentation/tenant-a/overview"],
  ] as const) {
    const response = await app.inject({ method, url, headers: presenter })
    assert.equal(response.statusCode, 200, `${method} ${url}`)
  }
})

test("revoked credentials are rejected before otherwise public handlers run", async () => {
  const response = await app.inject({ method: "GET", url: "/auth/me", headers: { authorization: "Bearer revoked" } })
  assert.equal(response.statusCode, 401)
})

test("staff credentials are not restricted by the Presentation guard", async () => {
  const response = await app.inject({ method: "GET", url: "/admin/jobs/tenant-a", headers: { authorization: "Bearer staff" } })
  assert.equal(response.statusCode, 200)
  assert.equal(operationalHandlerCalls, 1)
})

test("exact OIM and FOM service Bearer credentials reach their own route authentication", async () => {
  const before = operationalHandlerCalls
  const valid = { authorization: `Bearer ${process.env.AA_ACTIVITY_GATEWAY_SECRET}` }
  assert.equal((await app.inject({ method: "GET", url: "/integrations/ops-intel/tenant-a/sms-metrics.json", headers: valid })).statusCode, 200)
  assert.equal((await app.inject({ method: "POST", url: "/integrations/financial-operations/authorization", headers: valid })).statusCode, 200)
  assert.equal(operationalHandlerCalls, before + 2)
})

test("Presentation sessions remain denied on service-authenticated integration routes", async () => {
  const before = operationalHandlerCalls
  const response = await app.inject({
    method: "GET",
    url: "/integrations/ops-intel/tenant-a/sms-metrics.json",
    headers: { ...presenter, "x-aa-activity-secret": process.env.AA_ACTIVITY_GATEWAY_SECRET! },
  })
  assert.equal(response.statusCode, 403)
  assert.equal(operationalHandlerCalls, before)
})

test("the service credential does not exempt unrelated or unlisted integration paths", async () => {
  const before = operationalHandlerCalls
  const invalidIntegration = await app.inject({
    method: "GET",
    url: "/integrations/ops-intel/tenant-a/sms-metrics.json",
    headers: { authorization: "Bearer wrong-synthetic-credential" },
  })
  assert.equal(invalidIntegration.statusCode, 401)
  const response = await app.inject({
    method: "GET",
    url: "/admin/jobs/tenant-a",
    headers: { authorization: `Bearer ${process.env.AA_ACTIVITY_GATEWAY_SECRET}` },
  })
  assert.equal(response.statusCode, 401)
  assert.equal(operationalHandlerCalls, before)
})
