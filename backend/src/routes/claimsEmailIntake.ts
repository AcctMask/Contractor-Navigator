import type { FastifyInstance } from "fastify"
import { createHash } from "node:crypto"
import type { PoolClient } from "pg"
import { Webhook } from "svix"
import { pool } from "../db/db"
import { createLeadFromInboundCallByTenantSlug } from "../services/followupEngine"
import {
  upsertEstimateDetailsByTenantSlug,
} from "../services/documentPipelineService"
import {
  queueInitialExternalResponse,
} from "../services/initialResponseGraceService"
import {
  parseUniversalIntake,
} from "../services/universalIntakeParser"
import {
  getDeveloperSettingsByTenantSlug,
} from "../services/devSettingsService"
import { sendSMS } from "../services/twilioService"
import { sendTenantAlertEmail } from "../services/tenantCommunicationService"

const TENANT_SLUG = "g2g-roofing"
const INBOUND_ADDRESS = "claims@istaeriiul.resend.app"

function stripHtml(value: string) {
  return String(value || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
}

function readTextPayload(body: any) {
  const email = body?.data || body?.email || body?.payload || body || {}

  const subject = String(email.subject || body?.subject || "").trim()
  const from =
    typeof email.from === "string"
      ? email.from
      : email.from?.email || email.from?.address || body?.from || ""

  const to =
    typeof email.to === "string"
      ? email.to
      : Array.isArray(email.to)
        ? email.to.map((x: any) => x?.email || x?.address || x).join(", ")
        : body?.to || ""

  const text =
    email.text ||
    email.textBody ||
    email.text_body ||
    body?.text ||
    body?.textBody ||
    ""

  const html =
    email.html ||
    email.htmlBody ||
    email.html_body ||
    body?.html ||
    body?.htmlBody ||
    ""

  const combined = [subject, text, stripHtml(html)].filter(Boolean).join("\n")

  return {
    subject,
    from: String(from || ""),
    to: String(to || ""),
    text: combined,
    raw: email,
  }
}

async function retrieveReceivedEmailFromResend(email: any) {
  const emailId =
    email?.email_id ||
    email?.id ||
    email?.emailId ||
    email?.data?.email_id ||
    email?.data?.id

  if (!emailId) return null

  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return null

  const response = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  })

  if (!response.ok) {
    console.error("Resend received email fetch failed", {
      emailId,
      status: response.status,
      statusText: response.statusText,
    })
    return null
  }

  return await response.json()
}

function firstMatch(text: string, patterns: RegExp[]) {
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[1]) return match[1].trim().replace(/\s+/g, " ")
  }
  return null
}

function extractPhone(text: string) {
  const match = text.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/)
  return match ? match[0].trim() : null
}

function extractEmail(text: string) {
  const match = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)
  return match ? match[0].trim() : null
}

function cleanParsedValue(value: string | null) {
  if (!value) return null

  return String(value)
    .replace(/<mailto:[^>]+>/gi, "")
    .replace(/mailto:/gi, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function textLines(text: string) {
  return String(text || "")
    .replace(/<mailto:[^>]+>/gi, "")
    .replace(/mailto:/gi, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function extractCarrierClaimFromSubject(text: string) {
  const match = text.match(/(?:subject:\s*)?(?:fwd:\s*)?([A-Z][A-Z0-9 &.'-]+?)\s+claim\s+([A-Z0-9\-_.]+)/i)

  if (!match) {
    return { carrier: null, claimNumber: null }
  }

  return {
    carrier: cleanParsedValue(match[1]),
    claimNumber: cleanParsedValue(match[2]),
  }
}

function extractCarrierFromSubjectOnly(text: string) {
  return firstMatch(text, [
    /subject:\s*(?:re:\s*|fwd:\s*)?([A-Z][A-Z0-9 &.'-]+?)(?:\s+claim\s+[A-Z0-9\-_.]+)?$/im,
  ])
}

function extractCarrierFromForwardedFrom(text: string) {
  const raw = firstMatch(text, [
    /^from:\s*([^\n\r@]+)$/im,
  ])

  if (!raw) return null

  return cleanParsedValue(
    raw.replace(
      /\s+-\s+(?:preferred repair|preferred contractor|managed repair).*$/i,
      ""
    )
  )
}

function normalizeLossDateForDatabase(value: string | null) {
  const cleaned = cleanParsedValue(value)

  if (!cleaned) return null

  const mdy = cleaned.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/
  )

  if (mdy) {
    const month = mdy[1].padStart(2, "0")
    const day = mdy[2].padStart(2, "0")
    const year = mdy[3]

    return `${year}-${month}-${day}`
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    return cleaned
  }

  return null
}

function extractExplicitPropertyAddress(text: string) {
  const lines = textLines(text)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    const match = line.match(
      /^(?:location of property|property address|loss location|risk address|service address|property location|location|address)\s*[:#-]\s*(.*)$/i
    )

    if (!match) continue

    const sameLine =
      cleanParsedValue(match[1] || "")

    if (
      sameLine &&
      !extractEmail(sameLine)
    ) {
      return sameLine
    }

    const nextLine =
      cleanParsedValue(
        lines[i + 1] || ""
      )

    if (
      nextLine &&
      !extractEmail(nextLine) &&
      !/^(?:email|email address|customer email|homeowner email|insured email)\s*[:#-]/i.test(nextLine)
    ) {
      return nextLine
    }
  }

  return null
}

function extractAddressBlock(text: string) {
  const lines = textLines(text)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const next = lines[i + 1] || ""

    const looksLikeStreet = /^\d+\s+.+/.test(line)
    const looksLikeCityStateZip = /,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?/i.test(next)

    if (looksLikeStreet && looksLikeCityStateZip) {
      const customerName = i > 0 ? cleanParsedValue(lines[i - 1]) : null
      return {
        customerName,
        propertyAddress: cleanParsedValue(`${line} ${next}`),
      }
    }
  }

  return { customerName: null, propertyAddress: null }
}

function extractAdjusterDetails(text: string) {
  const lines = textLines(text)
  const fromEmail = firstMatch(text, [/from:\s*.*?([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i])

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    if (/(adjuster|claims examiner|claim examiner|claims rep|claim rep)/i.test(line)) {
      const before = lines.slice(Math.max(0, i - 6), i)
      const after = lines.slice(i + 1, i + 6)
      const block = lines.slice(Math.max(0, i - 6), i + 8).join("\n")

      const personName =
        [...before].reverse().find((candidate) =>
          /^[A-Z][a-z]+\s+[A-Z][a-z]+/.test(candidate) &&
          !/license|appt|claim|examiner|adjusting|insurance|phone|email/i.test(candidate)
        ) || null

      const companyName =
        after.find((candidate) =>
          /adjusting|claims|services/i.test(candidate) &&
          !/license|phone|email|examiner/i.test(candidate)
        ) || null

      return {
        adjusterName: cleanParsedValue(
          companyName && personName ? `${companyName} / ${personName}` : personName || companyName
        ),
        adjusterPhone: extractPhone(block),
        adjusterEmail: cleanParsedValue(fromEmail) || extractEmail(block),
      }
    }
  }

  return {
    adjusterName: null,
    adjusterPhone: null,
    adjusterEmail: cleanParsedValue(fromEmail),
  }
}

function extractLossType(text: string) {
  return firstMatch(text, [
    /(?:loss type|type of loss|cause of loss|COL)\s*[:#-]\s*([^\n\r]+)/i,
  ])
}

function extractLossDate(text: string) {
  return firstMatch(text, [
    /(?:date of loss|loss date|DOL)\s*[:#-]\s*([^\n\r]+)/i,
  ])
}

function extractDirectTarpNarrative(text: string) {
  const lines = textLines(text)
  const addressBlock = extractAddressBlock(text)
  const customerLineIndex = addressBlock.customerName
    ? lines.findIndex((line) => line === addressBlock.customerName)
    : -1

  const windowLines = customerLineIndex > 0 ? lines.slice(0, customerLineIndex) : lines

  const useful = windowLines.filter((line) => {
    if (/^(begin forwarded message|from:|subject:|date:|to:|good morning|best regards)/i.test(line)) return false
    return /(tarp|tarped|board up|board-up|water intrusion|leak|leaking|damage|emergency|immediate|immediately)/i.test(line)
  })

  return cleanParsedValue(useful.join(" "))
}

function extractAssignmentDirectives(text: string) {
  const lines = textLines(text)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    const match = line.match(
      /^(?:directives|directive|special instructions|instructions|instruction)\s*[:#-]?\s*(.*)$/i
    )

    if (!match) continue

    const sameLine =
      cleanParsedValue(match[1] || "")

    if (sameLine) {
      return sameLine
    }

    const continuation: string[] = []

    for (
      let offset = 1;
      offset <= 4 && i + offset < lines.length;
      offset++
    ) {
      const candidate =
        cleanParsedValue(
          lines[i + offset]
        )

      if (!candidate) continue

      /*
       * Stop when the next recognizable intake field begins.
       */
      if (
        /^(?:carrier|insurance carrier|insurer|source|tpa|claim|claim number|homeowner|insured|customer|phone|email|email address|location|address|property address|date of loss|loss date|dol|cause of loss|loss type|col|adjuster|examiner)\s*[:#-]/i.test(
          candidate
        )
      ) {
        break
      }

      continuation.push(candidate)
    }

    return cleanParsedValue(
      continuation.join(" ")
    )
  }

  return null
}

function extractNarrativeNotes(text: string) {
  const lines = textLines(text)

  /*
   * Operational narrative is Navigator intelligence.
   *
   * Preserve labeled loss / damage / field narrative and its natural
   * continuation instead of reducing it to whichever single line
   * happens to contain a damage keyword.
   */
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    const match = line.match(
      /^(?:notes?|comments?|loss description|damage description|description of loss|description|special instructions?|reports?|reported(?:\s+(?:damage|conditions?|findings?|observations?))?|observations?|findings?|remarks?|statements?)\s*[:#-]?\s*(.*)$/i
    )

    if (!match) continue

    const collected: string[] = []

    const sameLine =
      cleanParsedValue(
        match[1] || ""
      )

    if (sameLine) {
      collected.push(sameLine)
    }

    for (
      let offset = 1;
      offset <= 6 && i + offset < lines.length;
      offset++
    ) {
      const candidate =
        cleanParsedValue(
          lines[i + offset]
        )

      if (!candidate) continue

      if (
        /^(?:carrier|insurance carrier|insurer|source|tpa|claim|claim number|homeowner|insured|customer|phone|email|e-mail|email address|customer email|homeowner email|insured email|policyholder email|location|address|property address|date of loss|loss date|dol|cause of loss|loss type|col|adjuster name|adjuster phone|adjuster email|examiner name|examiner phone|examiner email|from|to|cc|bcc|reply-to|subject|date)\s*[:#-]/i.test(
          candidate
        )
      ) {
        break
      }

      collected.push(candidate)
    }

    const explicit =
      cleanParsedValue(
        collected.join(" ")
      )

    if (explicit) {
      return explicit
    }
  }

  const addressBlock = extractAddressBlock(text)
  const customerLineIndex = addressBlock.customerName
    ? lines.findIndex((line) => line === addressBlock.customerName)
    : -1

  const narrativeWindow =
    customerLineIndex > 0
      ? lines.slice(0, customerLineIndex)
      : lines

  const usefulLines = narrativeWindow.filter((line) => {
    if (/^(begin forwarded message|from:|subject:|date:|to:|good morning|best regards|phone:|email:|dol:|col:)/i.test(line)) return false
    if (/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(line)) return false
    if (/^\d+\s+/.test(line)) return false
    if (/,\s*[A-Z]{2}\s+\d{5}/i.test(line)) return false
    if (/\b(license|claims examiner|adjusting)\b/i.test(line)) return false

    return /(tarp|tarped|board up|board-up|water intrusion|leak|leaking|damage|emergency|immediate|immediately|wind|water|fire|storm)/i.test(line)
  })

  return cleanParsedValue(usefulLines.join(" "))
}

function extractServiceType(text: string) {
  /*
   * Assignment/service recognition only.
   *
   * Keep this deliberately tolerant because carrier and TPA assignment
   * formats vary. This classifies the requested service for intake notes;
   * it does NOT independently change job stage, routing, document flow,
   * carrier, lead source, or any other proven workflow.
   */

  if (
    /\b(peer review|peer-review|peer inspection|peer assessment)\b/i.test(text)
  ) {
    return "Peer Review"
  }

  if (
    /\b(board up|board-up|boardup|boarding|board and secure|secure opening|secure openings)\b/i.test(text)
  ) {
    return "Board Up"
  }

  if (
    /\b(roof replacement|replace roof|roof replace|full roof replacement|complete roof replacement|reroof|re-roof)\b/i.test(text)
  ) {
    return "Roof Replacement"
  }

  if (
    /\b(roof repair|repair roof|roof leak repair|leak repair|temporary roof repair|permanent roof repair)\b/i.test(text)
  ) {
    return "Roof Repair"
  }

  if (
    /\b(roof inspection|property inspection|damage inspection|storm inspection|inspection only|inspect roof|roof assessment|damage assessment)\b/i.test(text)
  ) {
    return "Inspection"
  }

  if (
    /\b(emergency tarp|emergency tarping|roof tarp|roof tarping|tarp roof|tarping|tarped|tarp|temporary tarp|temporary roof covering|temporary roof cover|roof covering|roof cover|cover roof|plastic sheeting|plastic covering|plastic cover|plastic on roof|roof plastic|blue tarp|leaking roof|roof leaking|active leak|active leaking|water intrusion)\b/i.test(text)
  ) {
    return "Emergency Tarp"
  }

  return null
}

function isInternalG2GEmail(value: string | null) {
  if (!value) return false
  return /@(g2groofing\.com)$/i.test(value)
}

function extractCustomerEmailCandidate(
  text: string,
  adjusterEmail: string | null
) {
  const normalizedAdjuster =
    cleanParsedValue(adjusterEmail)
      ?.toLowerCase() || null

  for (const line of textLines(text)) {
    const candidate =
      cleanParsedValue(
        extractEmail(line)
      )

    if (!candidate) continue

    const normalized =
      candidate.toLowerCase()

    if (isInternalG2GEmail(candidate)) {
      continue
    }

    if (
      normalizedAdjuster &&
      normalized === normalizedAdjuster
    ) {
      continue
    }

    /*
     * Never treat routing headers or explicitly claims-side
     * contacts as the homeowner/customer email.
     */
    if (
      /^(from|to|cc|bcc|reply-to)\s*:/i.test(line) ||
      /\b(adjuster|examiner|claims examiner|claim examiner|claims rep|claim rep)\b/i.test(line)
    ) {
      continue
    }

    return candidate
  }

  return null
}

function parseClaimsEmail(text: string) {
  const subjectCarrierClaim = extractCarrierClaimFromSubject(text)
  const addressBlock = extractAddressBlock(text)
  const adjusterDetails = extractAdjusterDetails(text)

  const explicitAssignmentSource =
    firstMatch(text, [
      /(?:source|tpa|third party administrator|third-party administrator|assignment source|referred by)\s*[:#-]\s*([^\n\r]+)/i,
    ])

  const assignmentSource =
    cleanParsedValue(explicitAssignmentSource) ||
    extractCarrierFromForwardedFrom(text)

  const explicitCarrier =
    firstMatch(text, [
      /(?:insurance company|insurer|carrier|insurance carrier)\s*[:#-]\s*([^\n\r]+)/i,
    ])

  const carrier =
    cleanParsedValue(explicitCarrier) ||
    subjectCarrierClaim.carrier ||
    cleanParsedValue(extractCarrierFromSubjectOnly(text)) ||
    assignmentSource

  const claimNumber =
    firstMatch(text, [
      /claim\s*(?:number|#|no\.?)?\s*[:#-]\s*([A-Z0-9\-_.]+)/i,
    ]) || subjectCarrierClaim.claimNumber

  const customerName =
    firstMatch(text, [
      /(?:homeowner name|homeowner|insured name|insured|customer name|customer|policyholder|policy holder)\s*[:#-]\s*([^\n\r]+)/i,
    ]) || addressBlock.customerName

  const address =
    extractExplicitPropertyAddress(text) ||
    addressBlock.propertyAddress

  const customerPhone =
    firstMatch(text, [
      /(?:evening phone|primary phone|customer phone|homeowner phone|insured phone|phone|cell)\s*[:#-]\s*([^\n\r]+)/i,
    ]) || extractPhone(text)

  /*
   * Customer email is identity-sensitive.
   *
   * Claims assignments can contain carrier, examiner, adjuster,
   * forwarding, signature and routing email addresses. Never promote
   * an arbitrary body email to the homeowner/customer.
   *
   * Customer email therefore requires an explicit customer-style
   * field label. Examiner/adjuster email remains separately parsed.
   */
  const explicitCustomerEmailField =
    firstMatch(text, [
      /^(?:email|e-mail|email address|customer email|homeowner email|insured email|policyholder email|policy holder email)\s*[:#-]\s*([^\n\r]+)/im,
    ])

  const explicitCustomerEmail =
    extractEmail(
      explicitCustomerEmailField || ""
    )

  const customerEmail =
    explicitCustomerEmail
      ? cleanParsedValue(explicitCustomerEmail)
      : null

  const adjusterName =
    firstMatch(text, [
      /(?:examiner name|adjuster name|desk adjuster|field adjuster|adjuster|claims examiner|claim examiner)\s*[:#-]\s*([^\n\r,]+)/i,
    ]) || adjusterDetails.adjusterName

  const adjusterPhoneField =
    firstMatch(text, [
      /(?:examiner phone|adjuster phone|adjuster cell|desk adjuster phone|field adjuster phone)\s*[:#-]\s*([^\n\r,]*)/i,
    ])

  const adjusterPhone =
    extractPhone(adjusterPhoneField || "") ||
    adjusterDetails.adjusterPhone

  const adjusterEmailField =
    firstMatch(text, [
      /(?:examiner email|adjuster email|desk adjuster email|field adjuster email)\s*[:#-]\s*([^\n\r,]+)/i,
    ])

  const explicitAdjusterEmail =
    extractEmail(adjusterEmailField || "")

  const adjusterEmail =
    explicitAdjusterEmail ||
    (
      isInternalG2GEmail(
        cleanParsedValue(
          adjusterDetails.adjusterEmail
        )
      )
        ? null
        : cleanParsedValue(
            adjusterDetails.adjusterEmail
          )
    )

  const emergencySqft = firstMatch(text, [
    /(?:tarp sqft|tarp square feet|emergency tarp sqft)\s*[:#-]\s*(\d+)/i,
  ])

  const serviceType = extractServiceType(text)
  const lossType = extractLossType(text)
  const lossDate = extractLossDate(text)
  const narrativeNotes = extractDirectTarpNarrative(text) || extractNarrativeNotes(text)

  const directives =
    extractAssignmentDirectives(text)

  const notes = cleanParsedValue(
    [
      serviceType ? `Service Requested: ${serviceType}` : null,
      lossDate ? `Date of Loss: ${lossDate}` : null,
      lossType ? `Cause of Loss: ${lossType}` : null,
      directives ? `Directives: ${directives}` : null,
      narrativeNotes ? `Notes: ${narrativeNotes}` : null,
    ]
      .filter(Boolean)
      .join(" | ")
  )

  /*
   * Universal intake is a forgiveness/enrichment layer only.
   *
   * Claims-specific extraction remains authoritative.
   * Universal parsing fills only values the claims parser
   * could not reliably identify.
   *
   * This does not create a second intake path.
   */
  const universal =
    parseUniversalIntake(text)

  const universalAddress =
    [
      universal.address1,
      universal.city,
      universal.state,
      universal.zip,
    ]
      .filter(Boolean)
      .join(", ") || null

  const claimsNotes =
    cleanParsedValue(notes)

  const universalNotes =
    cleanParsedValue(universal.notes)

  const enrichedNotes =
    claimsNotes ||
    universalNotes

  const enrichedCustomerEmail =
    explicitCustomerEmailField
      ? cleanParsedValue(customerEmail)
      : (
          cleanParsedValue(customerEmail) ||
          (
            isInternalG2GEmail(
              cleanParsedValue(
                universal.customerEmail
              )
            )
              ? null
              : cleanParsedValue(
                  universal.customerEmail
                )
          )
        )

  return {
    carrier:
      cleanParsedValue(carrier) ||
      cleanParsedValue(universal.carrier),

    assignmentSource:
      cleanParsedValue(assignmentSource),

    claimNumber:
      cleanParsedValue(claimNumber) ||
      cleanParsedValue(
        universal.claimNumber
      ),

    customerName:
      cleanParsedValue(customerName) ||
      cleanParsedValue(
        universal.customerName
      ),

    propertyAddress:
      cleanParsedValue(address) ||
      cleanParsedValue(
        universalAddress
      ),

    customerPhone:
      cleanParsedValue(customerPhone) ||
      cleanParsedValue(
        universal.customerPhone
      ),

    customerEmail:
      enrichedCustomerEmail,

    /*
     * Claims-only intelligence remains exclusively
     * controlled by the specialized claims parser.
     */
    adjusterName:
      cleanParsedValue(adjusterName),

    adjusterPhone:
      cleanParsedValue(adjusterPhone),

    adjusterEmail:
      cleanParsedValue(adjusterEmail),

    notes:
      enrichedNotes,

    serviceType,
    lossType,
    lossDate,

    emergencySqft:
      emergencySqft
        ? Number(emergencySqft)
        : null,
  }
}

async function addTimelineEvent(
  tenantId: number,
  jobId: number,
  kind: string,
  message: string,
  meta: Record<string, unknown> = {}
) {
  await pool.query(
    `
    insert into timeline_events
      (tenant_id, job_id, kind, message, meta, created_at)
    values
      ($1, $2, $3, $4, $5::jsonb, now())
    `,
    [tenantId, jobId, kind, message, JSON.stringify(meta)]
  )
}

async function getTenantIdBySlug(slug: string) {
  const result = await pool.query(`select id from tenants where slug = $1 limit 1`, [slug])
  if (!result.rowCount) throw new Error(`Tenant not found: ${slug}`)
  return Number(result.rows[0].id)
}

export async function registerClaimsEmailIntakeRoutes(app: FastifyInstance) {
  app.post(
    "/webhooks/resend/claims-intake",
    {
      config: {
        rawBody: true,
      },
    },
    async (request: any, reply) => {
      let intakeLock: PoolClient | null = null
      try {
        const signingSecret =
          process.env.RESEND_CLAIMS_WEBHOOK_SECRET ||
          ""

        if (!signingSecret) {
          reply.code(503)

          return {
            ok: false,
            error:
              "RESEND_CLAIMS_WEBHOOK_SECRET is not configured",
          }
        }

        const rawPayload =
          typeof request.rawBody === "string"
            ? request.rawBody
            : Buffer.isBuffer(request.rawBody)
              ? request.rawBody.toString("utf8")
              : ""

        if (!rawPayload) {
          reply.code(400)

          return {
            ok: false,
            error: "Raw webhook payload unavailable",
          }
        }

        const svixId =
          String(request.headers["svix-id"] || "")

        const svixTimestamp =
          String(
            request.headers["svix-timestamp"] || ""
          )

        const svixSignature =
          String(
            request.headers["svix-signature"] || ""
          )

        if (
          !svixId ||
          !svixTimestamp ||
          !svixSignature
        ) {
          reply.code(401)

          return {
            ok: false,
            error:
              "Missing Resend webhook signature headers",
          }
        }

        let webhookPayload: any

        try {
          const webhook =
            new Webhook(signingSecret)

          webhookPayload =
            webhook.verify(
              rawPayload,
              {
                "svix-id": svixId,
                "svix-timestamp":
                  svixTimestamp,
                "svix-signature":
                  svixSignature,
              }
            )
        } catch {
          reply.code(401)

          return {
            ok: false,
            error:
              "Invalid Resend webhook signature",
          }
        }

        if (
          webhookPayload?.type !==
          "email.received"
        ) {
          return {
            ok: true,
            ignored: true,
            reason:
              "Unsupported Resend webhook event",
          }
        }

        const initialPayload =
          readTextPayload(webhookPayload)
      const receivedEmail = await retrieveReceivedEmailFromResend(initialPayload.raw)
      const parsedPayload = receivedEmail
        ? readTextPayload({ data: receivedEmail })
        : initialPayload

      if (
        parsedPayload.to &&
        !parsedPayload.to
          .toLowerCase()
          .includes(
            INBOUND_ADDRESS.toLowerCase()
          )
      ) {
        return {
          ok: true,
          ignored: true,
          reason:
            "Email was not addressed to the claims intake mailbox",
        }
      }


      // Resend can retry the same email; serialize by content even when
      // delivery identifiers differ. A retry must not create another lead.
      const emailFingerprint = createHash("sha256")
        .update(parsedPayload.subject.trim().toLowerCase() + "\n")
        .update(parsedPayload.from.trim().toLowerCase() + "\n")
        .update(parsedPayload.text.trim().replace(/\r\n/g, "\n"))
        .digest("hex")
      const tenantIdForMatching = await getTenantIdBySlug(TENANT_SLUG)
      intakeLock = await pool.connect()
      const lockKeyA = parseInt(emailFingerprint.slice(0, 8), 16) | 0
      const lockKeyB = parseInt(emailFingerprint.slice(8, 16), 16) | 0
      await intakeLock.query("select pg_advisory_lock($1::integer,$2::integer)", [lockKeyA,lockKeyB])

      const already = await intakeLock.query(
        "select job_id from timeline_events where tenant_id=$1 and " +
        "meta->>'email_fingerprint'=$2 and created_at > now()-interval '24 hours' " +
        "order by id desc limit 1", [tenantIdForMatching,emailFingerprint]
      )
      if (already.rowCount) {
        return {ok:true, duplicate:true, job_id:Number(already.rows[0].job_id),
          reason:"email_already_processed"}
      }

      const forwardedSubject = /^(?:(?:fw|fwd|re):\s*)+/i.test(parsedPayload.subject)
      const contractCorrespondence = /(?:insurance\s+contract|proposal\s*\/?\s*contract|roofing\s+agreement)/i.test(parsedPayload.subject)
      const officeSender = /@g2groofing\.com\b/i.test(parsedPayload.from)
      const suppliedName = parsedPayload.subject
        .replace(/^(?:(?:fw|fwd|re):\s*)+/gi,"")
        .replace(/^.*?(?:insurance\s+contract|proposal\s*\/?\s*contract|roofing\s+agreement)\s*[-:]\s*/i,"")
        .trim()
      const fromForward = parsedPayload.text.match(
        /(?:^|\n)\s*From:\s*[^\n<]*<\s*([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i
      )
      const forwardedCustomerEmail = fromForward?.[1]?.toLowerCase() || null

      if (officeSender && forwardedSubject && contractCorrespondence) {
        // Never treat forwarded contract correspondence as a fresh EMS dispatch.
        const matches = await intakeLock.query(
          "select distinct j.id from jobs j left join customers c " +
          "on c.id=j.customer_id and c.tenant_id=j.tenant_id " +
          "where j.tenant_id=$1 and j.stage not in ('archived','disqualified') " +
          "and ((nullif($2::text,'') is not null and lower(trim(c.full_name))=lower(trim($2::text))) " +
          "or (nullif($3::text,'') is not null and lower(trim(c.email))=$3::text)) " +
          "order by j.id desc limit 3",
          [tenantIdForMatching,suppliedName,forwardedCustomerEmail]
        )
        if (matches.rows.length !== 1) {
          console.warn("CLAIMS_OFFICE_CORRESPONDENCE_REVIEW_REQUIRED",{
            subject:parsedPayload.subject,matches:matches.rows.length
          })
          return {ok:true,ignored:true,manual_review_required:true,
            reason: matches.rows.length ? "ambiguous_existing_job" : "existing_job_not_found",
            no_new_lead:true}
        }
        const targetJobId=Number(matches.rows[0].id)
        await intakeLock.query(
          "insert into timeline_events(tenant_id,job_id,kind,message,meta,created_at) " +
          "values($1,$2,'staff_note',$3,$4::jsonb,now())",
          [tenantIdForMatching,targetJobId,parsedPayload.text,
           JSON.stringify({source:"office_forwarded_correspondence",
             author:parsedPayload.from,subject:parsedPayload.subject,
             received_email_id:receivedEmail?.id || initialPayload.raw?.email_id || null,
             email_fingerprint:emailFingerprint,no_customer_automation:true})]
        )
        return {ok:true,existing_job_id:targetJobId,note_added:true,no_new_lead:true}
      }

      const parsed = parseClaimsEmail(parsedPayload.text)

      console.log("EMS_INTAKE_PARSE_DEBUG_JSON", JSON.stringify({
        subject: parsedPayload.subject,
        from: parsedPayload.from,
        text_preview: parsedPayload.text.slice(0, 2000),
        parsed,
      }))

      const customerName = parsed.customerName || "Claims Assignment Customer"
      const carrier = parsed.carrier || "Unknown Carrier"
      const assignmentSource =
        parsed.assignmentSource ||
        carrier
      const claimNumber = parsed.claimNumber || null
      /*
       * This endpoint is the dedicated claims@istaeriiul.resend.app EMS tarp ingress lane.
       *
       * Arrival through this route is authoritative for service classification:
       * carrier wording such as WIND, HURRICANE, STORM, or other cause-of-loss
       * language describes the claim but does not need to explicitly say "tarp".
       *
       * Existing claims parsing remains responsible for extracting customer,
       * property, carrier, claim, loss, adjuster, and narrative details.
       */
      const serviceType = "Emergency Tarp"

      /*
       * Preserve the proven EMS tarp workflow exactly for recognized
       * tarp/emergency-cover assignments.
       *
       * Other confidently recognized services use existing Navigator
       * stages where those stages already exist.
       *
       * Board Up, Peer Review, and unknown assignments remain
       * intake_pending for staff review because no dedicated proven
       * workflow currently exists for them.
       */
      const serviceRouting =
        serviceType === "Emergency Tarp"
          ? {
              jobType: "TARP",
              stage: "lead",
              crmSubstatus: "ems_authorization_pending_grace",
              crmFlowKey: "ems_tarp_email_intake",
            }
          : serviceType === "Roof Repair"
            ? {
                jobType: "ROOF REPAIR",
                stage: "roof_repair",
                crmSubstatus: "possible_roof_repair",
                crmFlowKey: "claims_email_intake",
              }
            : serviceType === "Roof Replacement"
              ? {
                  jobType: "ROOF REPLACEMENT",
                  stage: "roof_replacement",
                  crmSubstatus: null,
                  crmFlowKey: "claims_email_intake",
                }
              : serviceType === "Inspection"
                ? {
                    jobType: "INSPECTION",
                    stage: "inspection",
                    crmSubstatus: "inspection_requested",
                    crmFlowKey: "claims_email_intake",
                  }
                : serviceType === "Board Up"
                  ? {
                      jobType: "BOARD UP",
                      stage: "intake_pending",
                      crmSubstatus: null,
                      crmFlowKey: "claims_email_intake",
                    }
                  : serviceType === "Peer Review"
                    ? {
                        jobType: "PEER REVIEW",
                        stage: "intake_pending",
                        crmSubstatus: null,
                        crmFlowKey: "claims_email_intake",
                      }
                    : {
                        jobType: null,
                        stage: "intake_pending",
                        crmSubstatus: null,
                        crmFlowKey: "claims_email_intake",
                      }

      const isEmsTarp = serviceType === "Emergency Tarp"

      // Existing job wins: genuine claims assignments are notes if identity
      // matches unambiguously. Do not overwrite stage or re-trigger AI.
      const candidates = await intakeLock.query(
        "select distinct j.id from jobs j left join customers c on c.id=j.customer_id " +
        "and c.tenant_id=j.tenant_id where j.tenant_id=$1 " +
        "and ((nullif($2::text,'') is not null and lower(trim(j.claim_number))=lower(trim($2::text))) " +
        "or (nullif($3::text,'') is not null and regexp_replace(lower(coalesce(j.address1,'')),'[^a-z0-9]','','g') " +
        "= regexp_replace(lower($3::text),'[^a-z0-9]','','g') " +
        "and nullif($4::text,'') is not null and lower(trim(c.full_name))=lower(trim($4::text)))) " +
        "order by j.id desc limit 3",
        [tenantIdForMatching,claimNumber,parsed.propertyAddress?.split(',')[0]?.trim() || null,parsed.customerName]
      )
      if (candidates.rows.length > 1) {
        return {ok:true,manual_review_required:true,
          reason:"ambiguous_existing_claim_assignment",no_new_lead:true,
          match_count:candidates.rows.length}
      }
      if (candidates.rows.length === 1) {
        const targetId = Number(candidates.rows[0].id)
        await intakeLock.query(
          "insert into timeline_events(tenant_id,job_id,kind,message,meta,created_at) " +
          "values($1,$2,'staff_note',$3,$4::jsonb,now())",
          [tenantIdForMatching,targetId,parsedPayload.text,
           JSON.stringify({source:"claims_email_existing_job",author:parsedPayload.from,
             subject:parsedPayload.subject,
             received_email_id:receivedEmail?.id || initialPayload.raw?.email_id || null,
             email_fingerprint:emailFingerprint,no_customer_automation:true})]
        )
        return {ok:true,existing_job_id:targetId,note_added:true,no_new_lead:true}
      }

      const created = await createLeadFromInboundCallByTenantSlug(TENANT_SLUG, {
        callerPhone: parsed.customerPhone,
        callerName: customerName,
        notes: `Claims assignment email received from ${parsedPayload.from || "unknown sender"}.`,
        source: assignmentSource,
      })

      const tenantId = await getTenantIdBySlug(TENANT_SLUG)
      const jobId = Number(created.job_id)

      // Write the receipt before nonessential dispatch, notification and
      // document work. If those downstream actions fail and Resend retries,
      // the email must never create a second lead.
      await intakeLock.query(
        "insert into timeline_events(tenant_id,job_id,kind,message,meta,created_at) " +
        "values($1,$2,'claims_email_intake_received',$3,$4::jsonb,now())",
        [tenantId,jobId,"Claims email received; assigned to Job #"+jobId,
         JSON.stringify({email_fingerprint:emailFingerprint,
           received_email_id:receivedEmail?.id || initialPayload.raw?.email_id || null,
           subject:parsedPayload.subject,source:"claims_email",
           intake_status:"created_new_job",no_customer_automation:false})]
      )

      await pool.query(
        `
        update jobs
        set
          job_type = coalesce($12, job_type),
          stage = $13,
          crm_substatus = coalesce($14, crm_substatus),
          crm_flow_key = $15,
          address1 = coalesce($3, address1),
          claim_number = coalesce($4, claim_number),
          carrier = coalesce($5, carrier),
          lead_source = coalesce($17, lead_source),
          lead_source_detail = $6,
          adjuster_name = coalesce($7, adjuster_name),
          adjuster_phone = coalesce($8, adjuster_phone),
          adjuster_email = coalesce($9, adjuster_email),
          assignment_notes = coalesce($10, assignment_notes),
          damage_summary = coalesce($11, damage_summary),
          date_of_loss = coalesce($16::date, date_of_loss),
          updated_at = now()
        where tenant_id = $1
          and id = $2
        `,
        [
          tenantId,
          jobId,
          parsed.propertyAddress,
          claimNumber,
          carrier,
          `${INBOUND_ADDRESS} inbound assessment email`,
          parsed.adjusterName,
          parsed.adjusterPhone,
          parsed.adjusterEmail,
          parsed.notes,
          parsed.lossType,
          serviceRouting.jobType,
          serviceRouting.stage,
          serviceRouting.crmSubstatus,
          serviceRouting.crmFlowKey,
          normalizeLossDateForDatabase(
            parsed.lossDate
          ),
          assignmentSource,
        ]
      )

      if (parsed.customerEmail) {
        await pool.query(
          `
          update customers
          set email = coalesce($3, email),
              updated_at = now()
          where tenant_id = $1
            and id = (
              select customer_id from jobs where tenant_id = $1 and id = $2 limit 1
            )
          `,
          [tenantId, jobId, parsed.customerEmail]
        )
      }

      let documentPackage: any = null
      let sendResult: any = null

      if (isEmsTarp) {
        const settings =
          await getDeveloperSettingsByTenantSlug(
            TENANT_SLUG
          )

        const alertSmsTo =
          settings.alert_sms_to ||
          process.env.ALERT_SMS_TO ||
          process.env.ESCALATION_SMS_TO ||
          process.env.TWILIO_ALERT_TO ||
          ""

        const alertEmailTo =
          process.env.G2G_GMAIL_TO ||
          settings.alert_email_to ||
          process.env.ALERT_EMAIL_TO ||
          process.env.ESCALATION_EMAIL_TO ||
          "good2goroofingandconstruction@gmail.com"

        const dispatchAddress =
          parsed.propertyAddress ||
          "Address not available"

        const dispatchPhone =
          parsed.customerPhone ||
          "Phone not available"

        const dispatchEmail =
          parsed.customerEmail ||
          "Email not available"

        const dispatchLossDate =
          parsed.lossDate ||
          "Date of loss not available"

        const dispatchAdjuster =
          parsed.adjusterName ||
          "Adjuster not available"

        const dispatchMessage =
          `URGENT DISPATCH SUMMARY\n\n` +
          `Customer: ${customerName}\n` +
          `Job ID: ${jobId}\n` +
          `Service Need: Emergency Tarp\n` +
          `Carrier: ${carrier}\n` +
          `Claim: ${claimNumber || "Not available"}\n` +
          `Date of Loss: ${dispatchLossDate}\n` +
          `Phone: ${dispatchPhone}\n` +
          `Email: ${dispatchEmail}\n` +
          `Property: ${dispatchAddress}\n` +
          `Adjuster / Examiner: ${dispatchAdjuster}\n\n` +
          `Status: Navigator created this EMS assignment as Lead.\n` +
          `Customer WA is being held for the five-minute review period.\n` +
          `Action: Review immediately and correct or pause the job if needed.`

        let dispatchSmsResult: any = null
        let dispatchEmailResult: any = null

        if (alertSmsTo) {
          try {
            dispatchSmsResult =
              await sendSMS(
                alertSmsTo,
                dispatchMessage
              )
          } catch (err: any) {
            dispatchSmsResult = {
              error:
                err?.message ||
                String(err),
            }
          }
        } else {
          dispatchSmsResult = {
            skipped: true,
            reason:
              "missing_alert_sms_to",
          }
        }

        if (alertEmailTo) {
          try {
            dispatchEmailResult =
              await sendTenantAlertEmail(
                TENANT_SLUG,
                alertEmailTo,
                `URGENT dispatch: ${customerName}`,
                dispatchMessage
              )
          } catch (err: any) {
            dispatchEmailResult = {
              error:
                err?.message ||
                String(err),
            }
          }
        } else {
          dispatchEmailResult = {
            skipped: true,
            reason:
              "missing_alert_email_to",
          }
        }

        await addTimelineEvent(
          tenantId,
          jobId,
          "ems_urgent_dispatch_alert_routed",
          `EMS urgent dispatch alert routed to ${alertSmsTo || "no SMS target"} and ${alertEmailTo || "no email target"}.`,
          {
            channel:
              "claims_email",
            alert_sms_to:
              alertSmsTo || null,
            alert_email_to:
              alertEmailTo || null,
            sms_result:
              dispatchSmsResult,
            email_result:
              dispatchEmailResult,
            customer_name:
              customerName,
            customer_phone:
              parsed.customerPhone,
            customer_email:
              parsed.customerEmail,
            property_address:
              parsed.propertyAddress,
            carrier,
            claim_number:
              claimNumber,
            date_of_loss:
              parsed.lossDate,
            adjuster_name:
              parsed.adjusterName,
            five_minute_customer_grace:
              true,
          }
        )

        await upsertEstimateDetailsByTenantSlug(TENANT_SLUG, jobId, {
          claim_number: claimNumber,
          tpa: assignmentSource,
          emergency_tarp_needed: true,
          emergency_tarp_sqft: parsed.emergencySqft,
          estimator_remarks: `EMS tarp intake created from forwarded assessment email. Source: ${assignmentSource}. Carrier: ${carrier}.`,
        })

        sendResult =
          await queueInitialExternalResponse({
            tenantId,
            jobId,
            kind:
              "ems_document_package",
            payload: {
              tenant_slug:
                TENANT_SLUG,
              source:
                "claims_email_intake",
              from:
                parsedPayload.from,
              subject:
                parsedPayload.subject,
            },
          })
      }

      const originalAssignmentEmail =
        String(
          receivedEmail?.text_body ||
          receivedEmail?.text ||
          initialPayload.raw?.text_body ||
          initialPayload.raw?.text ||
          receivedEmail?.html_body ||
          receivedEmail?.html ||
          initialPayload.raw?.html_body ||
          initialPayload.raw?.html ||
          ""
        ).trim()

      const intakeNoteMessage =
        [
          parsed.notes,
          originalAssignmentEmail
            ? `Original Assignment Email:\n${originalAssignmentEmail}`
            : `Claims assignment email received from ${parsedPayload.from || "unknown sender"}.`,
        ]
          .filter(Boolean)
          .join("\n\n")

      await addTimelineEvent(
        tenantId,
        jobId,
        "staff_note",
        intakeNoteMessage,
        {
          source: "inbound_email",
          from: parsedPayload.from,
          subject: parsedPayload.subject,
          parsed,
        }
      )

      await addTimelineEvent(
        tenantId,
        jobId,
        isEmsTarp
          ? "ems_tarp_email_intake_processed"
          : "claims_assignment_email_intake_processed",
        isEmsTarp
          ? "EMS tarp intake created as Lead; WA creation and external response queued behind the five-minute grace period."
          : `Claims assignment processed as ${serviceType || "Unclassified"} and routed for Navigator review.`,
        {
          from: parsedPayload.from,
          to: parsedPayload.to,
          subject: parsedPayload.subject,
          parsed,
          service_type: serviceType,
          package_id: documentPackage?.id || null,
          send_result: sendResult,
          received_email_id: receivedEmail?.id || initialPayload.raw?.email_id || null,
          email_fingerprint: emailFingerprint,
        }
      )

      return {
        ok: true,
        job_id: jobId,
        parsed,
        document_package: documentPackage,
        send_result: sendResult,
        package_send_warning: sendResult?.ok === false ? sendResult.error : null,
      }
    } catch (err: any) {
      console.error("EMS tarp inbound email failed", err)
      reply.code(400)
      return { ok: false, error: err?.message || String(err) }
    } finally {
      if (intakeLock) {
        try { await intakeLock.query("select pg_advisory_unlock_all()") } catch {}
        intakeLock.release()
      }
    }
  })
}

export default registerClaimsEmailIntakeRoutes
