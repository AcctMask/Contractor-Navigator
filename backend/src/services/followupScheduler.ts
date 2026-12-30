import { pool } from "../db/db"
import { queueAiFollowupByTenantSlug } from "./followupEngine"
import {
  getDeveloperSettingsByTenantSlug,
  getStageFollowupConfig,
} from "./devSettingsService"
import { AI_FOLLOWUP_PROGRESS_KIND } from "./followupProgress"
import { getSmsFailureStreak } from "./smsDeliveryStats"
import { getSmsRetryCooldownMs, isSmsRetryExhausted } from "./smsDeliveryPolicy"
import { sendTenantAlertEmail } from "./tenantCommunicationService"
import { tenantOwnerEmail, emailProviderAccepted } from "./tenantCommunicationIdentity"
import {
  reportNavigatorFailure,
  reportNavigatorRecovery,
} from "./navigatorHealthService"

type SchedJob = {
  id: number
  tenant_id: number
  tenant_slug: string
  stage: string | null
  bot_paused: boolean
  created_at: string
  updated_at: string | null
  estimate_sent_at: string | null
  contract_sent_at: string | null
  crm_flow_key: string | null
  active_followup_workflow: string | null
  followup_workflow_started_at: string | null
}

type StageStats = {
  count: number
  last_message_at: string | null
}

let schedulerStarted = false
let schedulerPassInProgress = false

const POLL_MS = 60 * 1000

/*
 * Initial customer-contact grace period.
 *
 * The job is created / updated immediately so staff can see and act on it,
 * but the FIRST automated lead follow-up must wait at least five minutes.
 * This gives the office time to pause the bot before any initial AI SMS
 * leaves Navigator.
 *
 * Later workflow messages retain their existing configured timing.
 */
const INITIAL_LEAD_GRACE_MS = 5 * 60 * 1000

const QUIET_TIME_ZONE = "America/New_York"
const QUIET_START_HOUR = 19
const QUIET_END_HOUR = 7

function isQuietHoursNow() {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: QUIET_TIME_ZONE,
      hour: "2-digit",
      hour12: false,
    }).format(new Date())
  )

  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR
}

function timingsToMs(values: number[]) {
  return values.map((n) => Number(n) * 60 * 1000)
}

async function workflowDelaysForTenant(
  tenantSlug: string,
  activeWorkflow: string | null,
  crmFlowKey?: string | null,
) {
  const settings =
    await getDeveloperSettingsByTenantSlug(
      tenantSlug,
    )

  if (
    crmFlowKey === "weather_evidence_report" &&
    activeWorkflow !== "lead"
  ) {
    return timingsToMs(
      settings.weather_report_timings_minutes || [],
    )
  }

  const configuration =
    getStageFollowupConfig(
      settings,
      activeWorkflow,
    )

  return timingsToMs(
    configuration?.timings_minutes || [],
  )
}

function nextGapMs(delays: number[], alreadySentCount: number) {
  if (!delays.length) return null
  if (alreadySentCount >= delays.length) return null

  if (alreadySentCount === 0) {
    return delays[0]
  }

  return delays[alreadySentCount] - delays[alreadySentCount - 1]
}

async function getAutomatedJobs(): Promise<SchedJob[]> {
  const result = await pool.query(
    `
    select
      j.id,
      j.tenant_id,
      t.slug as tenant_slug,
      j.stage,
      j.bot_paused,
      j.created_at,
      j.updated_at,
      j.estimate_sent_at,
      j.contract_sent_at,
      j.crm_flow_key,
      j.active_followup_workflow,
      j.followup_workflow_started_at
    from jobs j
    join tenants t
      on t.id = j.tenant_id
    where (
      j.active_followup_workflow is not null
      or (
        j.crm_flow_key = 'weather_evidence_report'
        and j.active_followup_workflow is null
      )
    )
      and (
        j.active_followup_workflow is not null
        or j.crm_flow_key <> 'ems_tarp_email_intake'
      )
      and j.bot_paused is not true
    order by coalesce(j.followup_workflow_started_at, j.created_at) desc
    limit 500
    `
  )

  return result.rows as SchedJob[]
}

async function getStageStats(
  jobId: number,
  stage: string,
  workflowStartedAt: string | null
): Promise<StageStats> {
  const result = await pool.query(
    `
    select
      count(*)::int as count,
      max(created_at) as last_message_at
    from timeline_events
    where job_id = $1
      and lower(kind) = $3
      and coalesce(meta->>'stage', '') = $2
      and (
        $4::timestamptz is null
        or created_at >= $4::timestamptz
      )
    `,
    [
      jobId,
      stage,
      AI_FOLLOWUP_PROGRESS_KIND,
      workflowStartedAt,
    ]
  )

  return {
    count: Number(result.rows[0]?.count || 0),
    last_message_at: result.rows[0]?.last_message_at || null,
  }
}

function getWorkflowClockAt(job: SchedJob) {
  return job.followup_workflow_started_at || job.created_at
}

function getAutomationKey(job: SchedJob) {
  if (job.stage === "lead" && job.crm_flow_key === "weather_evidence_report") {
    return "lead"
  }

  if (job.crm_flow_key === "weather_evidence_report") {
    return "weather_evidence_report"
  }

  return job.active_followup_workflow || "unknown"
}

const AA_DEMO_PROPOSAL_REMINDER_KIND =
  "aa_demo_proposal_reminder_sent"
const AA_DEMO_PROPOSAL_REMINDER_FAILED_KIND =
  "aa_demo_proposal_reminder_failed"

const AA_DEMO_PROPOSAL_REMINDER_MS =
  7 * 24 * 60 * 60 * 1000

async function maybeSendAaDemoProposalReminder(
  job: SchedJob,
  workflowClockAt: string
) {
  if (
    job.tenant_slug !== "actual-assistant-llc" ||
    job.active_followup_workflow !==
      "demo_completed_follow_up"
  ) {
    return
  }

  const workflowStartedMs =
    new Date(workflowClockAt).getTime()

  if (
    !Number.isFinite(workflowStartedMs) ||
    Date.now() - workflowStartedMs <
      AA_DEMO_PROPOSAL_REMINDER_MS
  ) {
    return
  }

  const existing = await pool.query(
    `
    select id
    from timeline_events
    where tenant_id = $1
      and job_id = $2
      and kind in ($3, $4)
    limit 1
    `,
    [
      job.tenant_id,
      job.id,
      AA_DEMO_PROPOSAL_REMINDER_KIND,
      AA_DEMO_PROPOSAL_REMINDER_FAILED_KIND,
    ]
  )

  if (existing.rowCount) {
    return
  }

  const settings =
    await getDeveloperSettingsByTenantSlug(
      job.tenant_slug
    )

  const alertEmail = tenantOwnerEmail(job.tenant_slug,
    String(settings.alert_email_to || "").trim())

  if (!alertEmail) {
    console.warn(
      "AA Demo Completed proposal reminder skipped: alert_email_to is not configured",
      {
        tenant_slug: job.tenant_slug,
        job_id: job.id,
      }
    )
    return
  }

  const subject =
    `AA Proposal Follow-Up Needed — Job #${job.id}`

  const message =
    `This Actual Assistant prospect has remained in Demo Completed Follow-Up for 7 days.\n\n` +
    `Job ID: ${job.id}\n` +
    `Tenant: ${job.tenant_slug}\n\n` +
    `Review the conversation and what Actual Assistant has learned about the prospect. ` +
    `If appropriate, prepare and send a personalized proposal, examples, or recommended starting point. ` +
    `When you have sent it, move the prospect to Proposal Sent so the Proposal Sent follow-up sequence begins.\n\n` +
    `Navigator has not changed the prospect's stage automatically.`

  // Preserve the original one-attempt reminder schedule and record the
  // real provider outcome. A terminal failure remains visible, not "sent",
  // and does not create a new automatic retry or change the prospect stage.
  let providerResult: any
  try {
    providerResult = await sendTenantAlertEmail(job.tenant_slug,
      alertEmail,
      subject,
      message
    )
  } catch (error: any) {
    providerResult = { ok: false, error: error?.message || String(error) }
  }
  const accepted = emailProviderAccepted(providerResult)

  await pool.query(
    `
    insert into timeline_events
      (
        tenant_id,
        job_id,
        kind,
        message,
        meta,
        created_at
      )
    values
      (
        $1,
        $2,
        $3,
        $4,
        $5::jsonb,
        now()
      )
    `,
    [
      job.tenant_id,
      job.id,
      accepted ? AA_DEMO_PROPOSAL_REMINDER_KIND : AA_DEMO_PROPOSAL_REMINDER_FAILED_KIND,
      accepted
        ? "AA proposal reminder accepted by email provider; inbox receipt not verified"
        : "AA proposal reminder failed; review prospect and notification delivery manually",
      JSON.stringify({
        tenant_slug: job.tenant_slug,
        workflow:
          "demo_completed_follow_up",
        reminder_after_days: 7,
        alert_email_to: alertEmail,
        provider_accepted: accepted,
        provider_message_id: accepted ? providerResult?.result?.id || null : null,
        failure_reason: accepted ? null : String(providerResult?.error || "Provider did not accept email").slice(0, 300),
        stage_changed: false,
      }),
    ]
  )

  const logDetails = { tenant_slug: job.tenant_slug, job_id: job.id }
  if (accepted) {
    console.log("AA Demo Completed Day-7 proposal reminder accepted by provider", logDetails)
  } else {
    console.error("AA Demo Completed Day-7 proposal reminder failed", logDetails)
  }
}

async function processJob(job: SchedJob) {
  if (isQuietHoursNow()) return
  if (job.bot_paused) return

  const automationKey = getAutomationKey(job)
  if (automationKey === "unknown") return

  const delays = await workflowDelaysForTenant(
    job.tenant_slug,
    job.stage === "lead" && job.crm_flow_key === "weather_evidence_report"
      ? "lead"
      : job.active_followup_workflow,
    job.crm_flow_key
  )
  if (!delays.length) return

  const workflowClockAt = getWorkflowClockAt(job)

  await maybeSendAaDemoProposalReminder(
    job,
    workflowClockAt
  )

  const stats = await getStageStats(
    job.id,
    automationKey,
    job.followup_workflow_started_at
  )

  // Persisted, step-scoped Twilio failure streak; never consume a healthy
  // Developer Settings sequence step until the SMS is accepted by Twilio.
  const smsFailureStreak = await getSmsFailureStreak(
    job.tenant_id,
    job.id,
    automationKey,
    job.followup_workflow_started_at
  )
  if (isSmsRetryExhausted(smsFailureStreak.count)) return
  if (smsFailureStreak.count > 0 && smsFailureStreak.last_failure_at) {
    const lastFailureMs = new Date(smsFailureStreak.last_failure_at).getTime()
    const cooldownMs = getSmsRetryCooldownMs(smsFailureStreak.count)
    if (!Number.isFinite(lastFailureMs) || Date.now() - lastFailureMs < cooldownMs) return
  }

  const continuousOperationalWorkflow =
    automationKey === "wa_sent" ||
    automationKey === "tarp_active"

  if (
    !continuousOperationalWorkflow &&
    stats.count >= delays.length
  ) {
    return
  }

  let gapMs = nextGapMs(delays, stats.count)

  if (
    continuousOperationalWorkflow &&
    gapMs == null &&
    delays.length
  ) {
    gapMs =
      delays.length >= 2
        ? Math.max(
            delays[delays.length - 1] -
              delays[delays.length - 2],
            60 * 1000
          )
        : Math.max(
            delays[0],
            60 * 1000
          )
  }

  if (gapMs == null) return

  /*
   * HARD RULE:
   * Every newly-qualified lead gets at least five minutes before its
   * first automated AI follow-up.
   *
   * The office can inspect the newly-created/updated Navigator job and
   * pause the bot during this window. processJob() already exits above
   * whenever job.bot_paused is true.
   *
   * This minimum applies ONLY to the first lead follow-up. Existing
   * later-message timing remains unchanged.
   */
  if (
    stats.count === 0 &&
    automationKey === "lead"
  ) {
    gapMs = Math.max(
      gapMs,
      INITIAL_LEAD_GRACE_MS
    )
  }

  const nowMs = Date.now()

  if (stats.count === 0) {
    const workflowClockMs = new Date(workflowClockAt).getTime()
    if (nowMs - workflowClockMs < gapMs) return

    await queueAiFollowupByTenantSlug(job.tenant_slug, job.id)
    return
  }

  if (!stats.last_message_at) return

  const lastMessageMs = new Date(stats.last_message_at).getTime()
  if (nowMs - lastMessageMs < gapMs) return

  await queueAiFollowupByTenantSlug(job.tenant_slug, job.id)
}

async function runSchedulerPass() {
  // Prevent overlapping setInterval passes within this application process.
  if (schedulerPassInProgress) return
  schedulerPassInProgress = true
  try {
    const jobs = await getAutomatedJobs()

    for (const job of jobs) {
    try {
      await processJob(job)

      await reportNavigatorRecovery({
        component: "ai_followup_scheduler",
        where: "job follow-up processing",
        tenantId: job.tenant_id,
        jobId: job.id,
      })
    } catch (err) {
      console.error("followup scheduler job error", job.id, err)

      await reportNavigatorFailure({
        component: "ai_followup_scheduler",
        where: "job follow-up processing",
        error: err,
        tenantId: job.tenant_id,
        jobId: job.id,
      })
    }
    }
  } finally {
    schedulerPassInProgress = false
  }
}

export function startFollowupScheduler() {
  if (schedulerStarted) return
  schedulerStarted = true

  runSchedulerPass().catch((err) => {
    console.error("initial followup scheduler pass failed", err)
  })

  setInterval(() => {
    runSchedulerPass().catch((err) => {
      console.error("followup scheduler pass failed", err)
    })
  }, POLL_MS)
}
