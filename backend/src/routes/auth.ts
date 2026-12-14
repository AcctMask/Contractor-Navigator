import type { FastifyInstance } from "fastify"
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto"
import { pool } from "../db/db"
import { registerNavigatorSignedMfa } from "./navigatorSignedMfa"
import { signedMfaConfig } from "../services/navigatorSignedMfa"
import {
  acceptInvitation,
  getCurrentUserFromToken,
  getRestrictedEnrollmentIdentity,
  isRestrictedEnrollmentToken,
  isSignedOperationalToken,
  updateOwnPreferredLanguage,
  getInvitationByToken,
  inviteUserByTenantSlug,
  listInvitationsByTenantSlug,
  listUsersByTenantSlug,
  loginUserByTenantSlug,
  changePasswordForUser,
  getTenantIdBySlug,
  updateManagedUserRoleByTenantSlug,
  updateManagedUserSubcontractorCompanyByTenantSlug,
  updateManagedUserFinancialsAuthorizationByTenantSlug,
  updateManagedUserMobilePhoneByTenantSlug,
  updateManagedUserFullNameByTenantSlug,
  updateManagedUserPreferredLanguageByTenantSlug,
  resetManagedUserPasswordByTenantSlug,
  deactivateManagedUserByTenantSlug,
  recordUserInvitationEmailSent,
  markTenantSendNotified,
  getAppUserById,
  markInviteeAcceptanceNotified,
  markTenantAcceptanceNotified,
} from "../services/authService"

import {
  sendActualAssistantNavigatorEmail,
} from "../services/emailService"

import {
  getTenantConversationProfileBySlug,
} from "../services/companyDnaRuntimeService"

const APP_BASE_URL =
  process.env.APP_BASE_URL || "https://contractor-navigator.vercel.app"

function getBearerToken(request: any) {
  const auth = request.headers.authorization || ""
  return auth.startsWith("Bearer ") ? auth.slice(7) : ""
}

async function requireRole(request: any, reply: any, allowedRoles: string[]) {
  const token = getBearerToken(request)

  if (!token) {
    reply.code(401)
    return null
  }

  const user = await getCurrentUserFromToken(token)

  if (!user?.is_active) {
    reply.code(401)
    return null
  }

  if (!allowedRoles.includes(user.role)) {
    reply.code(403)
    return null
  }

  return user
}

const USER_MANAGEMENT_ROLES = [
  "platform_owner",
  "tenant_admin",
  "admin",
  "manager",
]

async function requireTenantUserManager(
  request: any,
  reply: any,
  tenantSlug: string
) {
  const actor =
    await requireRole(
      request,
      reply,
      USER_MANAGEMENT_ROLES
    )

  if (!actor) {
    return null
  }

  const tenantId =
    await getTenantIdBySlug(
      tenantSlug
    )

  if (
    String(actor.role) !==
      "platform_owner" &&
    Number(actor.tenant_id) !==
      tenantId
  ) {
    reply.code(403)

    return null
  }

  return {
    actor,
    tenantId,
  }
}

export async function registerAuthRoutes(app: FastifyInstance) {
  // Enrollment-only credentials are never operational bearer tokens, including on
  // legacy read routes that do not otherwise require a session.
  app.addHook("onRequest", async (request: any, reply) => {
    const token = getBearerToken(request)
    if (!token) return
    if (isRestrictedEnrollmentToken(token))
      return reply.code(401).send({ ok: false, error: "Operational session required" })
  })
  app.addHook("preHandler", async (request, reply) => {
    const route = request.routeOptions.url || ""
    // Presentation sessions must never inherit operational route access.
    // Until audited presentation projections exist, deny all business routes.
    const presentationToken = getBearerToken(request)
    if (presentationToken) {
      const presentationActor = await getCurrentUserFromToken(presentationToken).catch(() => null)
      if (presentationActor?.role === "presentation" &&
          !(request.method === "GET" && route === "/auth/me")) {
        return reply.code(403).send({ ok: false, error: "Presentation access is read-only" })
      }
    }

    if (route === "/auth/:tenantSlug/login" || route.startsWith("/integrations/") ||
        ["/platform/tenant-runtime/:tenantSlug", "/platform/conversation-profile/:tenantSlug",
         "/platform/company-dna-runtime/:tenantSlug", "/platform/provisioning-status/:tenantSlug"]
          .includes(route)) return

    // Fastify's resolved path parameters identify the target, never a
    // tenant header or a JWT claim supplied in place of route scope.
    const params = (request.params ?? {}) as Record<string, unknown>
    const query = (request.query ?? {}) as Record<string, unknown>
    const body = (request.body ?? {}) as Record<string, unknown>
    const report = route.startsWith("/reporting/")
    const rawSlug = params.tenantSlug ?? params.tenant_slug ?? params.tenant ??
      (report ? query.tenant : route === "/events" && request.method === "POST" ? body.tenant_slug : undefined)
    const slug = typeof rawSlug === "string" ? rawSlug.trim() : ""
    if (!slug) {
      if (!report) return
      // Aggregate reads have no single tenant to authorize. Once any
      // tenant requires MFA, keep its data out of unscoped report reads.
      const { rows: [required] } = await pool.query(
        "select 1 from tenants where navigator_mfa_mandatory limit 1")
      if (required) return reply.code(400).send({ ok: false, error: "Tenant-scoped report required" })
      return
    }
    const { rows: [target] } = await pool.query(
      "select id, navigator_mfa_mandatory from tenants where slug=$1", [slug])
    if (!target?.navigator_mfa_mandatory) return
    const token = getBearerToken(request)
    if (!isSignedOperationalToken(token))
      return reply.code(401).send({ ok: false, error: "Signed Navigator session required" })
    const actor = await getCurrentUserFromToken(token).catch(() => null)
    if (!actor) return reply.code(401).send({ ok: false, error: "Signed Navigator session required" })
    if (String(actor.tenant_id) !== String(target.id))
      return reply.code(403).send({ ok: false, error: "Tenant access denied" })
  })
  registerNavigatorSignedMfa(app)
  // Tenant administrator explicitly enables mandatory MFA. No client-selected tenant ID.
  app.post("/auth/tenant/mfa/require", async (request: any, reply) => {
    reply.header("Cache-Control", "no-store, private")
    const token = getBearerToken(request)
    if (!token) return reply.code(401).send({ ok: false, error: "Unauthorized" })
    let actor: Awaited<ReturnType<typeof getCurrentUserFromToken>>
    try { actor = await getCurrentUserFromToken(token) }
    catch { return reply.code(401).send({ ok: false, error: "Unauthorized" }) }
    if (!["tenant_admin", "admin", "platform_owner"].includes(String(actor.role)))
      return reply.code(403).send({ ok: false, error: "Forbidden" })
    const config = signedMfaConfig()
    if (!config || request.headers.origin !== config.browser)
      return reply.code(403).send({ ok: false, error: "PashLoc activation unavailable" })
    const { rows: [device] } = await pool.query(
      `select 1 from navigator_signed_devices where tenant_id=$1 and app_user_id=$2
        and revoked_at is null and proof_verified_at is not null`, [actor.tenant_id, actor.id])
    if (!device || !isSignedOperationalToken(token))
      return reply.code(403).send({ ok: false, error: "Signed administrator session required" })
    const { rows: [tenant] } = await pool.query(
      `with changed as (
        update tenants set navigator_mfa_mandatory=true where id=$1 and not navigator_mfa_mandatory returning id
      ), recorded as (
        insert into navigator_mfa_policy_audit(tenant_id,actor_user_id) select id,$2 from changed returning tenant_id
      )
      select tenant_id as id from recorded
      union all select id from tenants where id=$1 and navigator_mfa_mandatory`, [actor.tenant_id, actor.id])
    if (!tenant) return reply.code(409).send({ ok: false, error: "Tenant policy changed, retry" })
    return { ok: true, mandatory: true, tenantId: Number(tenant.id) }
  })
  // Enrollment-only authorization never passes getCurrentUserFromToken or operational guards.
  app.post("/auth/restricted-enrollment/signed", async (request: any, reply) => {
    reply.header("Cache-Control", "no-store, private")
    const config = signedMfaConfig()
    if (!config || request.headers.origin !== config.browser)
      return reply.code(403).send({ ok: false, error: "Enrollment unavailable" })
    const enrollmentToken = (request.body as any)?.enrollmentToken
    if (typeof enrollmentToken !== "string")
      return reply.code(401).send({ ok: false, error: "Unauthorized" })
    const user = await getRestrictedEnrollmentIdentity(enrollmentToken)
    if (!user) return reply.code(401).send({ ok: false, error: "Unauthorized" })
    const client = await pool.connect()
    try {
      await client.query("begin")
      const { rows: [eligible] } = await client.query(
        `select id, tenant_id, navigator_mfa_epoch, password_hash from app_users
         where id=$1 and tenant_id=$2 and is_active and navigator_mfa_epoch=$3 and
         (navigator_mfa_required or exists(select 1 from tenants t where t.id=app_users.tenant_id and t.navigator_mfa_mandatory)) for update`,
        [user.id, user.tenant_id, user.epoch])
      if (!eligible || createHash("sha256").update(eligible.password_hash).digest("hex") !== user.fingerprint) {
        await client.query("rollback")
        return reply.code(409).send({ ok: false, error: "Enrollment unavailable" })
      }
      const { rows: [existing] } = await client.query(
        `select device_id from navigator_signed_devices
         where tenant_id=$1 and app_user_id=$2 and revoked_at is null limit 1`,
        [user.tenant_id, user.id])
      if (existing) {
        await client.query("rollback")
        return reply.code(409).send({ ok: false, error: "Device already registered" })
      }
      await client.query(
        `update navigator_signed_enrollment_grants set used_at=clock_timestamp()
         where tenant_id=$1 and app_user_id=$2 and used_at is null`,
        [user.tenant_id, user.id])
      const reference = randomBytes(32).toString("base64url")
      const grant = randomBytes(32).toString("base64url")
      const { rows: [issued] } = await client.query(
        `insert into navigator_signed_enrollment_grants
         (reference,grant_hash,tenant_id,app_user_id,policy_epoch,expires_at,authorization_id)
         values ($1,$2,$3,$4,$5,clock_timestamp()+interval '5 minutes',$6)
         on conflict (authorization_id) where authorization_id is not null do nothing
         returning expires_at`,
        [reference, createHash("sha256").update(grant).digest("hex"),
         user.tenant_id, user.id, eligible.navigator_mfa_epoch, user.authorizationId])
      if (!issued) {
        await client.query("rollback")
        return reply.code(409).send({ ok: false, error: "Enrollment authorization already used" })
      }
      await client.query("commit")
      return { ok: true, enrollmentLink: config.phone + "/#navigator-register=" + reference,
        oneTimeGrant: grant, expiresAt: issued.expires_at }
    } catch (err) {
      await client.query("rollback").catch(() => undefined)
      request.log.error(err)
      return reply.code(503).send({ ok: false, error: "Enrollment unavailable" })
    } finally { client.release() }
  })
  // Device replacement requires an existing signed operational session. The old
  // signing device remains usable until the new device proves possession.
  app.post("/auth/me/mfa/signed/replace-device", async (request: any, reply) => {
    reply.header("Cache-Control", "no-store, private")
    const token = getBearerToken(request)
    if (!token || !isSignedOperationalToken(token))
      return reply.code(401).send({ ok: false, error: "Signed Navigator session required" })
    const user = await getCurrentUserFromToken(token).catch(() => null)
    if (!user?.is_active) return reply.code(401).send({ ok: false, error: "Unauthorized" })
    const config = signedMfaConfig()
    if (!config || request.headers.origin !== config.browser)
      return reply.code(403).send({ ok: false, error: "Unavailable" })
    const client = await pool.connect()
    try {
      await client.query("begin")
      const { rows: [account] } = await client.query(
        `select id, tenant_id, navigator_mfa_epoch from app_users
         where id=$1 and tenant_id=$2 and is_active=true for update`, [user.id, user.tenant_id])
      if (!account) { await client.query("rollback"); return reply.code(401).send({ ok: false, error: "Unauthorized" }) }
      const { rows: [device] } = await client.query(
        `select device_id from navigator_signed_devices where tenant_id=$1 and app_user_id=$2
         and revoked_at is null and proof_verified_at is not null limit 1`, [user.tenant_id, user.id])
      if (!device) { await client.query("rollback"); return reply.code(409).send({ ok: false, error: "No registered signing device" }) }
      const reference = randomBytes(32).toString("base64url"), grant = randomBytes(32).toString("base64url")
      await client.query(`update navigator_signed_enrollment_grants set used_at=clock_timestamp()
        where tenant_id=$1 and app_user_id=$2 and used_at is null`, [user.tenant_id, user.id])
      const { rows: [issued] } = await client.query(`insert into navigator_signed_enrollment_grants
        (reference,grant_hash,tenant_id,app_user_id,policy_epoch,authorization_id,expires_at)
        values ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '10 minutes') returning expires_at`,
        [reference,createHash("sha256").update(grant).digest("hex"),user.tenant_id,user.id,
         account.navigator_mfa_epoch,randomUUID()])
      await client.query("commit")
      return { ok: true, enrollmentLink: config.phone + "/#navigator-register=" + reference,
        oneTimeGrant: grant, expiresAt: issued.expires_at }
    } catch (err) {
      await client.query("rollback").catch(() => undefined)
      request.log.error(err)
      return reply.code(503).send({ ok: false, error: "Replacement unavailable" })
    } finally { client.release() }
  })
  // Registration status is scoped to the bearer-session identity, never a client-supplied user ID.
  app.get("/auth/me/mfa/signed/device-status", async (request: any, reply) => {
    reply.header("Cache-Control", "no-store, private")
    const token = getBearerToken(request)
    if (!token) return reply.code(401).send({ ok: false, error: "Unauthorized" })
    let user: Awaited<ReturnType<typeof getCurrentUserFromToken>>
    try { user = await getCurrentUserFromToken(token) }
    catch { return reply.code(401).send({ ok: false, error: "Unauthorized" }) }
    const { rows: [status] } = await pool.query(
      `select exists(select 1 from navigator_signed_devices
          where tenant_id=$1 and app_user_id=$2 and revoked_at is null
            and proof_verified_at is not null) as registered`,
      [user.tenant_id, user.id])
    return { ok: true, registered: status?.registered === true }
  })
  // Self-service MFA enrollment: the bearer session identifies the ONLY eligible account.
  // A short-lived one-use grant is issued only while MFA is disabled and no device is bound.
  app.post("/auth/me/mfa/signed/enrollment", async (request: any, reply) => {
    reply.header("Cache-Control", "no-store, private")
    const token = getBearerToken(request)
    if (!token) return reply.code(401).send({ ok: false, error: "Unauthorized" })
    let user: Awaited<ReturnType<typeof getCurrentUserFromToken>>
    try { user = await getCurrentUserFromToken(token) }
    catch { return reply.code(401).send({ ok: false, error: "Unauthorized" }) }
    if (!user?.is_active) return reply.code(401).send({ ok: false, error: "Unauthorized" })
    const config = signedMfaConfig()
    if (!config) return reply.code(503).send({ ok: false, error: "PashLoc enrollment is not available on this deployment" })
    if (request.headers.origin !== config.browser)
      return reply.code(403).send({ ok: false, error: "Enrollment unavailable" })
    const reference = randomBytes(32).toString("base64url")
    const grant = randomBytes(32).toString("base64url")
    const client = await pool.connect()
    try {
      await client.query("begin")
      // Lock the authenticated user so concurrent requests cannot create competing grants.
      const { rows: [eligible] } = await client.query(
        `select id, tenant_id, navigator_mfa_epoch from app_users
         where id=$1 and tenant_id=$2 and is_active=true and navigator_mfa_required=false
         for update`, [user.id, user.tenant_id])
      if (!eligible) {
        await client.query("rollback")
        return reply.code(409).send({ ok: false, error: "Enrollment unavailable" })
      }
      const { rows: [existing] } = await client.query(
        `select device_id from navigator_signed_devices
         where tenant_id=$1 and app_user_id=$2 and revoked_at is null limit 1`,
        [user.tenant_id, user.id])
      if (existing) {
        await client.query("rollback")
        return reply.code(409).send({ ok: false, error: "Device already registered" })
      }
      // Invalidate older unconsumed grants for this same account.
      await client.query(
        `update navigator_signed_enrollment_grants set used_at=clock_timestamp()
         where tenant_id=$1 and app_user_id=$2 and used_at is null`,
        [user.tenant_id, user.id])
      const { rows: [issued] } = await client.query(
        `insert into navigator_signed_enrollment_grants
         (reference,grant_hash,tenant_id,app_user_id,policy_epoch,expires_at)
         values ($1,$2,$3,$4,$5,clock_timestamp()+interval '10 minutes')
         returning expires_at`,
        [reference,createHash("sha256").update(grant).digest("hex"),
         user.tenant_id,user.id,eligible.navigator_mfa_epoch])
      await client.query("commit")
      return { ok: true, enrollmentLink: config.phone + "/#navigator-register=" + reference,
        oneTimeGrant: grant, expiresAt: issued.expires_at, tenantId: user.tenant_id, userId: user.id }
    } catch (err) {
      await client.query("rollback").catch(() => undefined)
      request.log.error(err)
      return reply.code(503).send({ ok: false, error: "Enrollment unavailable" })
    } finally { client.release() }
  })
  app.post("/auth/storm-launch", async (request: any, reply) => {
    try {
      const token = getBearerToken(request)
      if (!token) {
        return reply.code(401).send({ ok: false, error: "Login required" })
      }

      const user = await getCurrentUserFromToken(token)
      if (!user?.is_active) {
        return reply.code(401).send({ ok: false, error: "Inactive session" })
      }

      const secret = process.env.STORM_NAVIGATOR_SECRET
      if (!secret) {
        return reply.code(503).send({
          ok: false,
          error: "Storm integration is not configured"
        })
      }

      const requestedJobId = (request.body as any)?.job_id
      let stormJob: any = null

      if (requestedJobId !== undefined && requestedJobId !== null) {
        const jobId = Number(requestedJobId)
        if (!Number.isSafeInteger(jobId) || jobId <= 0) {
          return reply.code(400).send({
            ok: false, error: "Invalid job ID"
          })
        }

        if (!["platform_owner", "tenant_admin", "admin", "manager"]
            .includes(String(user.role))) {
          return reply.code(403).send({
            ok: false, error: "Staff access required"
          })
        }

        const found = await pool.query(
          `select j.id, j.address1, j.city, j.state, j.zip,
                  c.full_name as customer_name,
                  c.phone as customer_phone,
                  c.email as customer_email
           from jobs j
           left join customers c
             on c.id = j.customer_id and c.tenant_id = j.tenant_id
           where j.tenant_id = $1 and j.id = $2
           limit 1`,
          [Number(user.tenant_id), jobId]
        )

        if (!found.rowCount) {
          return reply.code(404).send({
            ok: false, error: "Job not found"
          })
        }

        const job = found.rows[0]
        if (!job.address1 || !job.customer_name ||
            !job.customer_phone || !job.customer_email) {
          return reply.code(409).send({
            ok: false,
            error: "Job requires customer name, phone, email and address"
          })
        }

        stormJob = {
          id: Number(job.id),
          name: String(job.customer_name),
          phone: String(job.customer_phone),
          email: String(job.customer_email),
          address: [job.address1, job.city, job.state, job.zip]
            .filter(Boolean).join(", ")
        }
      }

      const payload = Buffer.from(JSON.stringify({
        aud: "storm-professional",
        sub: String(user.id),
        tenant_id: String(user.tenant_id),
        jti: randomUUID(),
        iat: Math.floor(Date.now() / 1000),
        ...(stormJob ? { storm_job: stormJob } : {})
      })).toString("base64url")

      const signature = createHmac("sha256", secret)
        .update(payload)
        .digest("base64url")

      return {
        ok: true,
        launch_token: `${payload}.${signature}`
      }
    } catch {
      return reply.code(401).send({
        ok: false,
        error: "Navigator authorization failed"
      })
    }
  })

  app.post("/auth/:tenantSlug/invite", async (request: any, reply) => {
    try {
      const { tenantSlug } =
        request.params

      const access =
        await requireTenantUserManager(
          request,
          reply,
          tenantSlug
        )

      if (!access) {
        return {
          ok: false,
          error: "Not authorized",
        }
      }

      const {
        actor,
        tenantId,
      } = access

      const {
        email,
        full_name,
        mobile_phone,
        role,
        subcontractor_company_name,
      } = request.body || {}

      const invite =
        await inviteUserByTenantSlug(
          tenantSlug,
          {
            email,
            full_name,
            mobile_phone,
            role,
            subcontractor_company_name,
            invited_by_user_id:
              Number(actor.id),
          }
        )

      const inviteUrl =
        `${APP_BASE_URL}/accept-invite/${invite.invite_token}`

      const profile =
        await getTenantConversationProfileBySlug(
          tenantSlug
        )

      const tenantName =
        profile.identity.display_name ||
        profile.identity.business_name ||
        tenantSlug

      const inviteEmailResult =
        await sendActualAssistantNavigatorEmail({
          to: invite.email,
          subject:
            `You're invited to ${tenantName} Navigator`,
          heading:
            `You're invited to ${tenantName} Navigator`,
          lines: [
            `On behalf of ${tenantName}, you have been invited to become a user of their Navigator platform from Actual Assistant.`,
            `Name: ${invite.full_name}`,
            `Role: ${invite.role}`,
            `User ID: ${invite.email}`,
            "Your invitation is valid for 30 days.",
            "Complete your invitation by creating your Navigator password.",
          ],
          buttonLabel:
            "Accept Invitation",
          buttonUrl:
            inviteUrl,
        })

      let tenantNotificationResult:
        any = null

      if (inviteEmailResult.ok) {
        await recordUserInvitationEmailSent(
          Number(invite.id),
          tenantId
        )

        tenantNotificationResult =
          await sendActualAssistantNavigatorEmail({
            to: actor.email,
            subject:
              `${invite.full_name} invited to ${tenantName} Navigator`,
            heading:
              "Navigator invitation sent",
            lines: [
              `${invite.full_name} (${invite.email}) has been invited to join the ${tenantName} Navigator as ${invite.role}.`,
              "The invitation is valid for 30 days.",
              "You will be notified when the invitation is accepted or if it expires.",
            ],
          })

        if (
          tenantNotificationResult.ok
        ) {
          await markTenantSendNotified(
            Number(invite.id),
            tenantId
          )
        }
      }

      return {
        ok: true,
        invite,
        invite_url:
          inviteUrl,
        email_sent:
          Boolean(
            inviteEmailResult.ok
          ),
        email_error:
          inviteEmailResult.ok
            ? null
            : inviteEmailResult.error ||
              "Invitation email was not sent.",
        tenant_notification_sent:
          Boolean(
            tenantNotificationResult?.ok
          ),
        tenant_notification_error:
          tenantNotificationResult &&
          !tenantNotificationResult.ok
            ? tenantNotificationResult.error ||
              "Tenant confirmation was not sent."
            : null,
      }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || String(err) }
    }
  })

  app.get("/auth/invite/:inviteToken", async (request: any, reply) => {
    try {
      const { inviteToken } = request.params
      const invite = await getInvitationByToken(inviteToken)

      if (!invite) {
        reply.code(404)
        return { ok: false, error: "Invitation not found" }
      }

      return { ok: true, invite }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || String(err) }
    }
  })

  app.post("/auth/accept-invite/:inviteToken", async (request: any, reply) => {
    try {
      const { inviteToken } = request.params
      const { password } = request.body || {}

      const accepted =
        await acceptInvitation(
          inviteToken,
          { password }
        )

      const profile =
        await getTenantConversationProfileBySlug(
          accepted.tenant_slug
        )

      const tenantName =
        profile.identity.display_name ||
        profile.identity.business_name ||
        accepted.tenant_slug

      const invitation =
        accepted.invitation

      const inviteeNotice =
        await sendActualAssistantNavigatorEmail({
          to: accepted.user.email,
          subject:
            `Your ${tenantName} Navigator account is ready`,
          heading:
            "Congratulations — your Navigator account is ready",
          lines: [
            `Your Navigator account for ${tenantName} has been created successfully.`,
            `Your User ID is ${accepted.user.email}.`,
            "You can now use Navigator.",
          ],
        })

      if (inviteeNotice.ok) {
        await markInviteeAcceptanceNotified(
          Number(invitation.id),
          Number(invitation.tenant_id)
        )
      }

      let tenantNotice:
        any = null

      const inviter =
        await getAppUserById(
          invitation.invited_by_user_id
        )

      if (inviter?.email) {
        tenantNotice =
          await sendActualAssistantNavigatorEmail({
            to: inviter.email,
            subject:
              `${invitation.full_name} accepted the ${tenantName} Navigator invitation`,
            heading:
              "Navigator invitation accepted",
            lines: [
              `${invitation.full_name} (${invitation.email}) has accepted the invitation to join ${tenantName} Navigator as ${invitation.role}.`,
            ],
          })

        if (tenantNotice.ok) {
          await markTenantAcceptanceNotified(
            Number(invitation.id),
            Number(invitation.tenant_id)
          )
        }
      }

      return {
        ok: true,
        ...accepted,
        notifications: {
          invitee:
            Boolean(
              inviteeNotice.ok
            ),
          tenant:
            Boolean(
              tenantNotice?.ok
            ),
        },
      }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || String(err) }
    }
  })

  app.post("/auth/:tenantSlug/login", async (request: any, reply) => {
    try {
      const { tenantSlug } = request.params
      const { email, password } = request.body || {}

      reply.header("Cache-Control", "no-store, private")
      const result = await loginUserByTenantSlug(tenantSlug, { email, password }, request.headers.origin)
      return { ok: true, ...result }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || String(err) }
    }
  })


  app.post("/auth/change-password", async (request: any, reply) => {
    try {
      const token = getBearerToken(request)

      if (!token) {
        reply.code(401)
        return { ok: false, error: "Unauthorized" }
      }

      const { currentPassword, newPassword } = request.body || {}

      const result = await changePasswordForUser(token, {
        currentPassword,
        newPassword,
      })

      return { ok: true, ...result }
    } catch (err: any) {
      reply.code(err?.statusCode === 401 ? 401 : 400)
      return {
        ok: false,
        error: err?.message || String(err),
      }
    }
  })

  app.get("/auth/me", async (request: any, reply) => {
    try {
      const auth = request.headers.authorization || ""
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : ""

      if (!token) {
        reply.code(401)
        return { ok: false, error: "Missing token" }
      }

      const user = await getCurrentUserFromToken(token)
      return { ok: true, user }
    } catch (err: any) {
      reply.code(401)
      return { ok: false, error: err?.message || String(err) }
    }
  })

  app.patch("/auth/me/language", async (request: any, reply) => {
    try {
      const token = getBearerToken(request)

      if (!token) {
        reply.code(401)
        return { ok: false, error: "Missing token" }
      }

      const user = await updateOwnPreferredLanguage(
        token,
        request.body?.preferred_language
      )

      return { ok: true, user }
    } catch (err: any) {
      reply.code(400)
      return {
        ok: false,
        error: err?.message || String(err),
      }
    }
  })

  app.get("/auth/:tenantSlug/users", async (request: any, reply) => {
    try {
      const { tenantSlug } =
        request.params

      const access =
        await requireTenantUserManager(
          request,
          reply,
          tenantSlug
        )

      if (!access) {
        return {
          ok: false,
          error: "Not authorized",
        }
      }

      const users =
        await listUsersByTenantSlug(
          tenantSlug
        )

      return {
        ok: true,
        users,
      }
    } catch (err: any) {
      reply.code(400)
      return {
        ok: false,
        error:
          err?.message ||
          String(err),
      }
    }
  })

  app.patch(
    "/auth/:tenantSlug/users/:userId/language",
    async (request: any, reply) => {
      try {
        const { tenantSlug, userId } = request.params

        const access = await requireTenantUserManager(
          request,
          reply,
          tenantSlug
        )

        if (!access) {
          return { ok: false, error: "Not authorized" }
        }

        const id = Number(userId)

        if (!Number.isSafeInteger(id) || id <= 0) {
          reply.code(400)
          return { ok: false, error: "Invalid user ID" }
        }

        const user =
          await updateManagedUserPreferredLanguageByTenantSlug(
            tenantSlug,
            id,
            request.body?.preferred_language,
            access.actor
          )

        return { ok: true, user }
      } catch (err: any) {
        reply.code(400)
        return {
          ok: false,
          error: err?.message || String(err),
        }
      }
    }
  )

  app.patch(
    "/auth/:tenantSlug/users/:userId/full-name",
    async (request: any, reply) => {
      try {
        const tenantSlug =
          String(
            request.params?.tenantSlug ||
              ""
          ).trim()

        const manager =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!manager) {
          return
        }

        const userId =
          Number(
            request.params?.userId
          )

        if (
          !tenantSlug ||
          !Number.isInteger(userId) ||
          userId <= 0
        ) {
          return reply.code(400).send({
            ok: false,
            error:
              "Valid tenant and user are required",
          })
        }

        const { full_name } =
          request.body || {}

        const user =
          await updateManagedUserFullNameByTenantSlug(
            tenantSlug,
            userId,
            full_name,
            manager.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (error: any) {
        request.log.error(error)

        return reply.code(400).send({
          ok: false,
          error:
            error?.message ||
            "Unable to update user name",
        })
      }
    }
  )


  app.patch(
    "/auth/:tenantSlug/users/:userId/mobile-phone",
    async (request: any, reply) => {
      try {
        const {
          tenantSlug,
          userId,
        } = request.params

        const access =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!access) {
          return {
            ok: false,
            error: "Not authorized",
          }
        }

        const id =
          Number(userId)

        if (
          !Number.isFinite(id)
        ) {
          reply.code(400)

          return {
            ok: false,
            error: "Invalid user ID",
          }
        }

        const user =
          await updateManagedUserMobilePhoneByTenantSlug(
            tenantSlug,
            id,
            request.body?.mobile_phone,
            access.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (err: any) {
        reply.code(400)

        return {
          ok: false,
          error:
            err?.message ||
            String(err),
        }
      }
    }
  )

  app.patch(
    "/auth/:tenantSlug/users/:userId/financials-authorized",
    async (request: any, reply) => {
      try {
        const {
          tenantSlug,
          userId,
        } = request.params

        const access =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!access) {
          return {
            ok: false,
            error: "Not authorized",
          }
        }

        const user =
          await updateManagedUserFinancialsAuthorizationByTenantSlug(
            tenantSlug,
            Number(userId),
            request.body?.financials_authorized,
            access.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (err: any) {
        reply.code(400)

        return {
          ok: false,
          error:
            err?.message ||
            String(err),
        }
      }
    }
  )

  app.patch(
    "/auth/:tenantSlug/users/:userId/role",
    async (request: any, reply) => {
      try {
        const {
          tenantSlug,
          userId,
        } = request.params

        const access =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!access) {
          return {
            ok: false,
            error: "Not authorized",
          }
        }

        const id =
          Number(userId)

        if (
          !Number.isFinite(id)
        ) {
          reply.code(400)

          return {
            ok: false,
            error: "Invalid user ID",
          }
        }

        const { role } =
          request.body || {}

        const user =
          await updateManagedUserRoleByTenantSlug(
            tenantSlug,
            id,
            role,
            access.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (err: any) {
        reply.code(400)

        return {
          ok: false,
          error:
            err?.message ||
            String(err),
        }
      }
    }
  )

  app.patch(
    "/auth/:tenantSlug/users/:userId/subcontractor-company",
    async (request: any, reply) => {
      try {
        const {
          tenantSlug,
          userId,
        } = request.params

        const access =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!access) {
          return {
            ok: false,
            error: "Not authorized",
          }
        }

        const id =
          Number(userId)

        if (!Number.isFinite(id)) {
          reply.code(400)

          return {
            ok: false,
            error: "Invalid user ID",
          }
        }

        const {
          company_name,
        } = request.body || {}

        const user =
          await updateManagedUserSubcontractorCompanyByTenantSlug(
            tenantSlug,
            id,
            company_name,
            access.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (err: any) {
        reply.code(400)

        return {
          ok: false,
          error:
            err?.message ||
            String(err),
        }
      }
    }
  )

  app.post(
    "/auth/:tenantSlug/users/:userId/reset-password",
    async (request: any, reply) => {
      try {
        const {
          tenantSlug,
          userId,
        } = request.params

        const access =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!access) {
          return {
            ok: false,
            error: "Not authorized",
          }
        }

        const id =
          Number(userId)

        if (
          !Number.isFinite(id)
        ) {
          reply.code(400)

          return {
            ok: false,
            error: "Invalid user ID",
          }
        }

        const {
          newPassword,
        } =
          request.body || {}

        const user =
          await resetManagedUserPasswordByTenantSlug(
            tenantSlug,
            id,
            newPassword,
            access.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (err: any) {
        reply.code(400)

        return {
          ok: false,
          error:
            err?.message ||
            String(err),
        }
      }
    }
  )

  app.post(
    "/auth/:tenantSlug/users/:userId/deactivate",
    async (request: any, reply) => {
      try {
        const {
          tenantSlug,
          userId,
        } = request.params

        const access =
          await requireTenantUserManager(
            request,
            reply,
            tenantSlug
          )

        if (!access) {
          return {
            ok: false,
            error: "Not authorized",
          }
        }

        const id =
          Number(userId)

        if (
          !Number.isFinite(id)
        ) {
          reply.code(400)

          return {
            ok: false,
            error: "Invalid user ID",
          }
        }

        const user =
          await deactivateManagedUserByTenantSlug(
            tenantSlug,
            id,
            access.actor
          )

        return {
          ok: true,
          user,
        }
      } catch (err: any) {
        reply.code(400)

        return {
          ok: false,
          error:
            err?.message ||
            String(err),
        }
      }
    }
  )

  app.get("/auth/:tenantSlug/invitations", async (request: any, reply) => {
    try {
      const { tenantSlug } =
        request.params

      const access =
        await requireTenantUserManager(
          request,
          reply,
          tenantSlug
        )

      if (!access) {
        return {
          ok: false,
          error: "Not authorized",
        }
      }

      const invitations =
        await listInvitationsByTenantSlug(
          tenantSlug
        )

      return {
        ok: true,
        invitations,
      }
    } catch (err: any) {
      reply.code(400)

      return {
        ok: false,
        error:
          err?.message ||
          String(err),
      }
    }
  })
}
