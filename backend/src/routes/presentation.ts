import type { FastifyInstance } from "fastify"
import { pool } from "../db/db"
import { getCurrentUserFromToken } from "../services/authService"
import { SAFE_EVENT_KINDS, buildPresentationWorkspace, isPresentationTenantScope } from "../services/presentationProjection"

function bearer(request: any) {
  const authorization = String(request.headers.authorization || "")
  return authorization.startsWith("Bearer ") ? authorization.slice(7) : ""
}

export async function registerPresentationRoutes(app: FastifyInstance) {
  app.get("/presentation/:tenantSlug/overview", async (request: any, reply) => {
    reply.header("Cache-Control", "no-store, private")
    const token = bearer(request)
    if (!token) return reply.code(401).send({ ok: false, error: "Unauthorized" })

    let actor
    try {
      actor = await getCurrentUserFromToken(token)
    } catch {
      return reply.code(401).send({ ok: false, error: "Session no longer authorized" })
    }
    if (actor.role !== "presentation") return reply.code(403).send({ ok: false, error: "Presentation role required" })

    const tenantSlug = String(request.params.tenantSlug || "").trim()
    const { rows: [tenant] } = await pool.query("select id from tenants where slug=$1", [tenantSlug])
    if (!tenant || !isPresentationTenantScope(actor.tenant_id, tenant.id)) {
      return reply.code(404).send({ ok: false, error: "Presentation workspace unavailable" })
    }
    const secret = process.env.PRESENTATION_PSEUDONYM_SECRET || process.env.JWT_SECRET || ""
    if (!secret) return reply.code(503).send({ ok: false, error: "Presentation workspace unavailable" })
    const tenantId = Number(tenant.id)

    const [jobsResult, customersResult, calendarResult, eventsResult, docsResult] = await Promise.all([
      pool.query(`
        select j.id, j.customer_id, j.stage, j.job_type, j.estimate_status, j.contract_status,
               j.created_at, j.updated_at
        from jobs j where j.tenant_id=$1 order by j.updated_at desc nulls last, j.id desc limit 500
      `, [tenantId]),
      pool.query(`select id from customers where tenant_id=$1 order by id desc limit 1000`, [tenantId]),
      pool.query(`
        select ce.id, ce.job_id, ce.start_time, ce.end_time, ce.event_type
        from calendar_events ce where ce.tenant_id=$1
        order by ce.start_time desc limit 300
      `, [tenantId]),
      pool.query(`
        select te.id, te.job_id, te.kind, te.created_at
        from timeline_events te where te.tenant_id=$1 and te.kind = any($2::text[])
        order by te.created_at desc limit 500
      `, [tenantId, [...SAFE_EVENT_KINDS]]),
      (async () => {
        const { rows: [table] } = await pool.query("select to_regclass('public.job_documents') as name")
        if (!table?.name) return { rows: [] }
        return pool.query(`
          select d.id, d.job_id, d.document_type, d.signed, d.created_at, d.updated_at
          from job_documents d where d.tenant_id=$1 order by d.updated_at desc limit 300
        `, [tenantId])
      })(),
    ])
    const workspace = buildPresentationWorkspace({
      tenantId,
      secret,
      customers: customersResult.rows,
      jobs: jobsResult.rows,
      calendar: calendarResult.rows,
      events: eventsResult.rows,
      documents: docsResult.rows,
    })

    return {
      ok: true,
      workspace,
    }
  })
}
