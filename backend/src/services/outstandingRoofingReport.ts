/** Office-only extension of the existing Good2Go daily tarp email. */
type RoofingStage = "contract_signed" | "pre_production"
export type RoofingRow = {
  job_id: number
  customer_name: string
  location: string
  subcontractor: string
  crew: string | null
  stage: RoofingStage
  days: number | null
}
type RosterEntry = { name: string }
type Queryable = { query: (sql: string, params: any[]) => Promise<{ rows: any[] }> }

const JOB_URL = "https://contractor-navigator.vercel.app/job/"
const UNASSIGNED = "Unassigned"

/** One row per scoped job. The latest current assignment wins; no tarp-specific exclusions. */
export const outstandingRoofingSql = [
  "select j.id, j.stage, j.current_stage_entered_at, j.address1, j.city, j.state, j.zip,",
  "       c.full_name as customer_name,",
  "       case when ca.app_user_id is null then nullif(trim(ca.crew_name), '')",
  "            when sub.id is not null then coalesce(nullif(trim(company.company_name), ''),",
  "                nullif(trim(sub.full_name), ''), nullif(trim(ca.crew_name), ''), sub.email)",
  "       end as subcontractor, crew.names as crew_names",
  "from jobs j",
  "left join customers c on c.id = j.customer_id and c.tenant_id = j.tenant_id",
  "left join lateral (",
  "  select nullif(to_jsonb(a)->>'app_user_id', '')::bigint as app_user_id, a.crew_name",
  "  from crew_assignments a",
  "  where a.tenant_id = j.tenant_id and a.job_id = j.id and a.status in ('PENDING', 'active')",
  "  order by a.assigned_at desc nulls last, a.id desc limit 1",
  ") ca on true",
  "left join app_users sub on sub.id = ca.app_user_id and sub.tenant_id = j.tenant_id",
  "  and sub.role = 'subcontractor' and sub.is_active = true",
  "left join lateral (",
  "  select sc.id, sc.company_name",
  "  from subcontractor_company_users scu",
  "  join subcontractor_companies sc on sc.id = scu.subcontractor_company_id and sc.tenant_id = j.tenant_id",
  "  where scu.app_user_id = sub.id order by sc.id limit 1",
  ") company on true",
  "left join lateral (",
  "  select string_agg(distinct m.full_name, ', ' order by m.full_name) as names",
  "  from workforce_crew_job_assignments a",
  "  join workforce_crew_members m on m.id = a.crew_member_id and m.tenant_id = a.tenant_id",
  "    and m.subcontractor_company_id = a.subcontractor_company_id and m.is_active = true",
  "  where a.tenant_id = j.tenant_id and a.job_id = j.id and a.status = 'active'",
  "    and a.subcontractor_company_id = company.id",
  ") crew on true",
  "where j.tenant_id = $1 and j.stage in ('contract_signed', 'pre_production')",
  "order by j.id"
].join("\n")

export async function collectOutstandingRoofing(db: Queryable, tenantId: number): Promise<RoofingRow[]> {
  const result = await db.query(outstandingRoofingSql, [tenantId])
  const now = Date.now()
  return result.rows.map(job => {
    const entered = job.current_stage_entered_at ? new Date(job.current_stage_entered_at).getTime() : NaN
    return {
      job_id: Number(job.id),
      customer_name: String(job.customer_name || "Not recorded"),
      location: [job.address1, job.city, job.state, job.zip].filter(Boolean).join(", "),
      subcontractor: String(job.subcontractor || "").trim() || UNASSIGNED,
      crew: job.crew_names || null,
      stage: job.stage as RoofingStage,
      days: Number.isFinite(entered) ? Math.max(0, Math.floor((now - entered) / 86400000)) : null
    }
  })
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;")
}

function groupRoofing(rows: RoofingRow[], roster: RosterEntry[]) {
  const groups = new Map<string, { name: string; jobs: RoofingRow[] }>()
  const normalize = (name: string) => name.trim().toLowerCase() || "unassigned"
  for (const sub of roster) {
    const key = normalize(sub.name)
    if (key !== "unassigned" && !groups.has(key)) groups.set(key, { name: sub.name, jobs: [] })
  }
  for (const job of rows) {
    const key = normalize(job.subcontractor)
    if (!groups.has(key)) groups.set(key, { name: key === "unassigned" ? UNASSIGNED : job.subcontractor, jobs: [] })
    groups.get(key)!.jobs.push(job)
  }
  return [...groups.values()].sort((a, b) =>
    normalize(a.name) === "unassigned" ? 1 : normalize(b.name) === "unassigned" ? -1 : a.name.localeCompare(b.name)
  )
}

const STAGES = [
  { key: "contract_signed", label: "Contract Signed" },
  { key: "pre_production", label: "Pre-Production" }
] as const
const sorted = (jobs: RoofingRow[]) => [...jobs].sort((a,b) => (b.days ?? -1) - (a.days ?? -1) || a.job_id - b.job_id)
const count = (jobs: RoofingRow[], stage: RoofingStage) => jobs.filter(r => r.stage === stage).length
const dayNote = "Days = elapsed whole days in the current stage; unknown where the stage-entry date is not recorded."

export function appendOfficeRoofingReport(tarp: { html: string; text: string }, rows: RoofingRow[] | null, roster: RosterEntry[]) {
  const e = escapeHtml
  const header = '<h3 style="margin:26px 0 8px;">Outstanding Roofing Projects</h3>'
  let html = header
  let text = "\n\n========================================\nOUTSTANDING ROOFING PROJECTS\n"
  if (rows === null) {
    html += "<p>Roofing report unavailable for this delivery; please review Navigator.</p>"
    text += "Roofing report unavailable for this delivery; please review Navigator."
  } else {
    const cell = 'padding:9px 7px;border-bottom:1px solid #e5e7eb;vertical-align:top;'
    const num = cell + 'text-align:right;white-space:nowrap;'
    const numeric = (n: number | string) => '<td style="' + num + '">' + e(n) + '</td>'
    const totals = (jobs: RoofingRow[]) => numeric(count(jobs, "contract_signed")) +
      numeric(count(jobs, "pre_production")) + numeric(jobs.length) + numeric("")
    const tr: string[] = []
    for (const group of groupRoofing(rows, roster)) {
      text += "\n" + group.name + " | Contract Signed: " + count(group.jobs, "contract_signed") +
        " | Pre-Production: " + count(group.jobs, "pre_production") + " | Total: " + group.jobs.length + "\n"
      tr.push('<tr style="background:#14294b;color:#ffffff;font-weight:800;"><td style="padding:15px 10px;border-top:5px solid #ffffff;font-size:15px;color:#ffffff;"><strong>' +
        e(group.name) + '</strong></td>' + totals(group.jobs) + '</tr>')
      if (!group.jobs.length) {
        tr.push('<tr><td style="' + cell + 'color:#6b7280;">No outstanding roofing projects</td>' + numeric(0) + numeric(0) + numeric(0) + numeric("") + '</tr>')
        text += "  No outstanding roofing projects\n"
      }
      for (const stage of STAGES) {
        const jobs = sorted(group.jobs.filter(j => j.stage === stage.key))
        if (!jobs.length) continue
        tr.push('<tr><td colspan="5" style="padding:9px 7px;background:#f3f4f6;font-size:11px;font-weight:700;">' +
          e(stage.label.toUpperCase()) + '</td></tr>')
        text += "  " + stage.label + "\n"
        for (const job of jobs) {
          const age = job.days === null ? "Unknown" : job.days
          tr.push('<tr><td style="' + cell + '"><strong>' + e(job.customer_name) + '</strong> — <a href="' +
            JOB_URL + job.job_id + '">#' + job.job_id + '</a><div style="font-size:11px;color:#6b7280;">' +
            e(job.location || "Address not recorded") + '</div>' +
            (job.crew ? '<div style="font-size:11px;">Crew: ' + e(job.crew) + '</div>' : '') +
            '</td>' + numeric(stage.key === "contract_signed" ? 1 : 0) +
            numeric(stage.key === "pre_production" ? 1 : 0) + numeric(1) + numeric(age) + '</tr>')
          text += "    " + job.customer_name + " — #" + job.job_id + " | Days: " + age + "\n" +
            "    " + (job.location || "Address not recorded") + "\n" +
            (job.crew ? "    Crew: " + job.crew + "\n" : "") + "    Open job: " + JOB_URL + job.job_id + "\n"
        }
      }
    }
    tr.push('<tr style="background:#dbeafe;font-weight:800;"><td style="' + cell + '">ROOFING GRAND TOTAL</td>' + totals(rows) + '</tr>')
    html += '<table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;font-size:12px;table-layout:auto;">' +
      '<thead><tr style="background:#14294b;color:#ffffff;"><th style="padding:10px 7px;text-align:left;">Subcontractor / Customer</th>' +
      '<th style="padding:10px 7px;text-align:right;">Contract Signed</th><th style="padding:10px 7px;text-align:right;">Pre-Production</th>' +
      '<th style="padding:10px 7px;text-align:right;">Total</th><th style="padding:10px 7px;text-align:right;">Days</th></tr></thead>' +
      '<tbody>' + tr.join("\n") + '</tbody></table><p style="font-size:11px;color:#6b7280;margin-top:16px;">' + e(dayNote) + '</p>'
    text += "\nROOFING GRAND TOTAL\nContract Signed: " + count(rows, "contract_signed") +
      "\nPre-Production: " + count(rows, "pre_production") + "\nTOTAL OUTSTANDING: " + rows.length + "\n" + dayNote
  }
  // Keep the entire existing tarp markup and plain text intact.
  const end = "</div></body></html>"
  const pos = tarp.html.lastIndexOf(end)
  if (pos < 0) throw new Error("Unexpected office tarp report layout")
  return { html: tarp.html.slice(0, pos) + html + tarp.html.slice(pos), text: tarp.text + text }
}
