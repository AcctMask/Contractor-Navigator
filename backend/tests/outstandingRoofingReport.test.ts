import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { appendOfficeRoofingReport, collectOutstandingRoofing, type RoofingRow } from "../src/services/outstandingRoofingReport"

const original = { html: "<html><body><div>TARP ORIGINAL</div></body></html>", text: "TARP ORIGINAL" }
const roster = [{ name: "Alpha Sub" }, { name: "Zulu Sub" }]
const rows: RoofingRow[] = [
  { job_id: 10, customer_name: "Name <safe>", location: "Address & city", subcontractor: "Alpha Sub", crew: "Crew A", stage: "contract_signed", days: 5 },
  { job_id: 11, customer_name: "No crew", location: "Another address", subcontractor: "UNASSIGNED", crew: null, stage: "pre_production", days: null }
]
test("append separate grouped stage counts and linked details without changing original tarp content", () => {
  const report = appendOfficeRoofingReport(original, rows, roster)
  assert.equal(report.html.replace(/<h3 style="margin:26px 0 8px;">Outstanding Roofing Projects<\/h3>[\s\S]*?(?=<\/div><\/body><\/html>$)/, ""), original.html)
  assert.ok(report.text.startsWith(original.text + "\n\n"))
  assert.match(report.html, /Outstanding Roofing Projects/)
  assert.match(report.html, /Contract Signed/)
  assert.match(report.html, /Pre-Production/)
  assert.match(report.html, /href="https:\/\/contractor-navigator.vercel.app\/job\/10"/)
  assert.match(report.html, /Name &lt;safe&gt;/)
  assert.match(report.html, /Address &amp; city/)
  assert.match(report.html, /Crew A/)
  assert.match(report.html, /Unknown/)
  assert.ok(report.html.indexOf("Zulu Sub") < report.html.indexOf("Unassigned"))
  assert.match(report.text, /ROOFING GRAND TOTAL\nContract Signed: 1\nPre-Production: 1\nTOTAL OUTSTANDING: 2/)
  assert.match(report.text, /Unassigned \| Contract Signed: 0 \| Pre-Production: 1 \| Total: 1/)
  const zero = appendOfficeRoofingReport(original, [], roster)
  assert.match(zero.text, /TOTAL OUTSTANDING: 0/)
  assert.doesNotMatch(zero.html, /Unassigned/)
  const unavailable = appendOfficeRoofingReport(original, null, roster)
  assert.match(unavailable.html, /Roofing report unavailable/)
  assert.doesNotMatch(unavailable.text, /TOTAL OUTSTANDING: 0/)
})

test("office-only integration retains existing recipient authorization and tarp-only subcontractor copy", () => {
  const service = readFileSync(new URL("../src/services/outstandingTarpEmail.ts", import.meta.url), "utf8")
  assert.ok(service.includes("const office = await formatOfficeProductionCopy(rows, roster)"))
  assert.ok(service.includes("html: formatOfficeTarpHtml(assigned, recipientRoster)"))
  assert.ok(service.includes("text: formatOfficeTarpReport(assigned, recipientRoster)"))
  assert.ok(service.includes('recipient.key === "office"'))
  assert.ok(service.includes('row.subcontractor_id === userId'))
  assert.ok(service.includes('Good2Go Outstanding Tarp Work — Daily Report'))
})

// Only the explicitly disposable CI database; never use live DATABASE_URL.
const testUrl = process.env.PRODUCTION_METRICS_TEST_DATABASE_URL
test("PostgreSQL: both stages, active latest assignment, legacy assignment, tenant isolation and no duplicates", { skip: !testUrl }, async () => {
  const { default: pg } = await import("pg")
  const client = new pg.Client({ connectionString: testUrl })
  const schema = "roofing_report_" + randomUUID().replaceAll("-", "")
  await client.connect()
  try {
    await client.query('create schema "' + schema + '"')
    await client.query('set search_path to "' + schema + '"')
    await client.query([
      "create table jobs (id bigint primary key, tenant_id bigint, customer_id bigint, stage text, current_stage_entered_at timestamptz, address1 text, city text, state text, zip text);",
      "create table customers (tenant_id bigint, id bigint, full_name text);",
      "create table crew_assignments (id bigint, tenant_id bigint, job_id bigint, app_user_id bigint, crew_name text, status text, assigned_at timestamptz);",
      "create table app_users (id bigint, tenant_id bigint, role text, full_name text, email text, is_active boolean);",
      "create table subcontractor_companies (id bigint, tenant_id bigint, company_name text);",
      "create table subcontractor_company_users (app_user_id bigint, subcontractor_company_id bigint);",
      "create table workforce_crew_job_assignments (tenant_id bigint, job_id bigint, crew_member_id bigint, subcontractor_company_id bigint, status text);",
      "create table workforce_crew_members (id bigint, tenant_id bigint, subcontractor_company_id bigint, full_name text, is_active boolean);",
      "insert into jobs values (10,1,1,'contract_signed',now()-interval '5 days','A',null,null,null), (11,1,2,'pre_production',null,'B',null,null,null), (12,1,1,'pre_production',now(),'C',null,null,null), (13,1,1,'tarp',now(),null,null,null,null), (14,1,1,'in_production',now(),null,null,null,null), (15,2,1,'contract_signed',now(),null,null,null,null), (16,1,1,'contract_signed',now(),null,null,null,null), (17,1,1,'contract_signed',now(),null,null,null,null);",
      "insert into customers values (1,1,'Test A'),(1,2,'Test B'),(2,1,'Other tenant');",
      "insert into app_users values (100,1,'subcontractor','Alpha User','alpha@example.invalid',true),(101,1,'subcontractor','Old User','old@example.invalid',true),(102,2,'subcontractor','Foreign User','foreign@example.invalid',true),(103,1,'subcontractor','Inactive','inactive@example.invalid',false);",
      "insert into subcontractor_companies values (1,1,'Alpha Sub'),(2,1,'Alternate'),(3,2,'Foreign Company');",
      "insert into subcontractor_company_users values (100,1),(100,2),(100,3);",
      "insert into crew_assignments values (1,1,10,101,'old','active',now()-interval '1 day'),(2,1,10,100,'new','PENDING',now()),(3,1,11,100,'revoked','REASSIGNED',now()),(4,1,12,null,'Legacy Crew','active',now()),(5,2,11,102,'Foreign assignment','active',now()),(6,1,16,102,'Foreign user','active',now()),(7,1,17,103,'Inactive','active',now());",
      "insert into workforce_crew_members values (1,1,1,'Crew A',true),(2,2,1,'Other tenant crew',true);",
      "insert into workforce_crew_job_assignments values (1,10,1,1,'active'),(2,10,2,1,'active');"
    ].join("\n"))
    const found = await collectOutstandingRoofing(client, 1)
    assert.deepEqual(found.map(r => r.job_id), [10,11,12,16,17])
    assert.equal(found[0].subcontractor, "Alpha Sub")
    assert.equal(found[0].crew, "Crew A")
    assert.equal(found[0].days, 5)
    assert.equal(found[1].subcontractor, "Unassigned")
    assert.equal(found[1].days, null)
    assert.equal(found[2].subcontractor, "Legacy Crew")
    assert.equal(found[3].subcontractor, "Unassigned")
    assert.equal(found[4].subcontractor, "Unassigned")
    assert.doesNotMatch(JSON.stringify(found), /Other tenant|Foreign/)
    assert.deepEqual((await collectOutstandingRoofing(client, 2)).map(r=>r.job_id), [15])
    await client.query("alter table crew_assignments drop column app_user_id")
    const legacy = await collectOutstandingRoofing(client, 1)
    assert.equal(legacy.find(r=>r.job_id===12)?.subcontractor, "Legacy Crew")
  } finally {
    await client.query('drop schema if exists "' + schema + '" cascade').catch(() => {})
    await client.end()
  }
})
