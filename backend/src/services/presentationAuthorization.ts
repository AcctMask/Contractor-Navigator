import { timingSafeEqual } from "node:crypto"

type RequestLike = {
  headers: { authorization?: unknown }
  method: string
  routeOptions: { url?: string }
}

type ReplyLike = {
  code(status: number): ReplyLike
  send(payload: unknown): unknown
}

// These handlers independently authenticate AA_ACTIVITY_GATEWAY_SECRET. Keep
// this list exact: no integration path is exempt based on a prefix alone.
const SERVICE_CREDENTIAL_ROUTES = new Set([
  "GET /integrations/ops-intel/:tenantSlug/production-metrics.json",
  "GET /integrations/ops-intel/:tenantSlug/sms-metrics.json",
  "GET /integrations/ops-intel/:tenantSlug/business-performance-v2.json",
  "GET /integrations/ops-intel/:tenantSlug/crm-metrics.json",
  "GET /integrations/ops-intel/:tenantSlug/jobs",
  "POST /integrations/ops-intel/handoff/exchange",
  "POST /integrations/ops-intel/handoff/authorize",
  "GET /integrations/financial-operations/:tenantSlug/financial-census",
  "GET /integrations/financial-operations/:tenantSlug/jobs/:jobId",
  "GET /integrations/financial-operations/:tenantSlug/jobs",
  "GET /integrations/financial-operations/:tenantSlug/customers",
  "GET /integrations/financial-operations/:tenantSlug/customers/:customerId",
  "GET /integrations/financial-operations/:tenantSlug/jobs/:jobId/assets/:assetId/file",
  "POST /integrations/financial-operations/authorization",
  "GET /integrations/financial-operations/:tenantSlug/users",
  "POST /integrations/financial-operations/handoff/exchange",
])

function isConfiguredServiceCredential(request: RequestLike, token: string) {
  const route = `${request.method.toUpperCase()} ${request.routeOptions.url || ""}`
  if (!SERVICE_CREDENTIAL_ROUTES.has(route)) return false
  const configured = String(process.env.AA_ACTIVITY_GATEWAY_SECRET || "").trim()
  const supplied = token.trim()
  if (!configured || !supplied) return false
  const expectedBytes = Buffer.from(configured)
  const suppliedBytes = Buffer.from(supplied)
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes)
}

/** Fail closed before route handlers when a bearer is invalid or revoked. */
export async function enforcePresentationSession(
  request: RequestLike,
  reply: ReplyLike,
  getCurrentUser: (token: string) => Promise<{ role: string }>,
) {
  const authorization = String(request.headers.authorization || "")
  if (!authorization.startsWith("Bearer ")) return

  let actor: { role: string }
  try {
    actor = await getCurrentUser(authorization.slice(7))
  } catch {
    // Preserve the established shared-service credential only where the route
    // itself performs that exact credential check. A valid Presentation JWT
    // never reaches this branch and remains denied below.
    if (isConfiguredServiceCredential(request, authorization.slice(7))) return
    return reply.code(401).send({ ok: false, error: "Session no longer authorized" })
  }

  const route = request.routeOptions.url || ""
  const allowedGet = request.method === "GET" &&
    (route === "/auth/me" || route === "/presentation/:tenantSlug/overview")
  const allowedPreference = request.method === "PATCH" && route === "/auth/me/language"
  if (actor.role === "presentation" && !allowedGet && !allowedPreference) {
    return reply.code(403).send({ ok: false, error: "Presentation access is read-only" })
  }
}

