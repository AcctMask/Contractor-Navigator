import assert from "node:assert/strict"
import { test } from "node:test"
import { enforcePresentationSession } from "../src/services/presentationAuthorization"

function harness(role: string | Error, request = {
  headers: { authorization: "Bearer demo-token" },
  method: "GET",
  routeOptions: { url: "/jobs" },
}) {
  let status: number | undefined
  let body: unknown
  const reply = {
    code(value: number) { status = value; return this },
    send(value: unknown) { body = value; return value },
  }
  const lookup = async () => {
    if (role instanceof Error) throw role
    return { role }
  }
  return {
    run: () => enforcePresentationSession(request, reply, lookup),
    result: () => ({ status, body }),
  }
}

test("Presentation bearer cannot reach unaudited read routes", async () => {
  const h = harness("presentation")
  await h.run()
  assert.equal(h.result().status, 403)
})

test("Presentation bearer cannot reach write routes", async () => {
  const h = harness("presentation", {
    headers: { authorization: "Bearer demo-token" },
    method: "POST",
    routeOptions: { url: "/jobs" },
  })
  await h.run()
  assert.equal(h.result().status, 403)
})

test("revoked or invalid bearer fails closed", async () => {
  const h = harness(new Error("revoked"))
  await h.run()
  assert.equal(h.result().status, 401)
  assert.deepEqual(h.result().body, { ok: false, error: "Session no longer authorized" })
})

test("session validation remains available to Presentation users", async () => {
  const h = harness("presentation", {
    headers: { authorization: "Bearer demo-token" },
    method: "GET",
    routeOptions: { url: "/auth/me" },
  })
  await h.run()
  assert.equal(h.result().status, undefined)
})

test("only the audited presentation projection route is allowed", async () => {
  const h = harness("presentation", {
    headers: { authorization: "Bearer demo-token" },
    method: "GET",
    routeOptions: { url: "/presentation/:tenantSlug/overview" },
  })
  await h.run()
  assert.equal(h.result().status, undefined)
})

test("Presentation users may persist their own interface language preference", async () => {
  const h = harness("presentation", {
    headers: { authorization: "Bearer demo-token" },
    method: "PATCH",
    routeOptions: { url: "/auth/me/language" },
  })
  await h.run()
  assert.equal(h.result().status, undefined)
})

test("supported operational role continues through the guard", async () => {
  const h = harness("staff")
  await h.run()
  assert.equal(h.result().status, undefined)
})
