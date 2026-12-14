import assert from "node:assert/strict"
import { after, test } from "node:test"
import Fastify from "fastify"
import { enforcePresentationSession } from "../src/services/presentationAuthorization"

const app = Fastify({ logger: false })
let operationalHandlerCalls = 0

app.addHook("preHandler", async (request, reply) => enforcePresentationSession(request, reply, async (token) => {
  if (token === "revoked") throw new Error("session revoked")
  return { role: token === "presenter" ? "presentation" : "staff" }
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
after(async () => app.close())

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
