import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import pg from "pg"
import Fastify from "fastify"
import { createProductionMetricsHandler, productionMetricsSql } from "../src/services/productionMetrics"

// Explicit disposable CI database only. Never use DATABASE_URL / production.
const url = process.env.PRODUCTION_METRICS_TEST_DATABASE_URL
test("PostgreSQL evidence projection, forward-only recorder, actual HTTP boundary and tenant isolation", { skip: !url }, async () => {
  const client = new pg.Client({ connectionString: url })
  const schema = "prod_metrics_" + randomUUID().replaceAll("-", "")
  await client.connect()
  const app = Fastify()
  try {
    await client.query('create schema "' + schema + '"')
    await client.query('set search_path to "' + schema + '"')
    await client.query(`
      create table tenants (id bigint primary key, slug text not null unique);
      create table jobs (id bigint primary key, tenant_id bigint not null, stage text,
        job_type text, contract_status text, tarp_conversion_active boolean, created_at timestamptz default now());
      create table timeline_events (id bigserial primary key, tenant_id bigint not null, job_id bigint,
        kind text not null, message text, meta jsonb, created_at timestamptz not null default now());
      create table job_document_packages (id bigserial primary key, tenant_id bigint, job_id bigint,
        package_type text, signed_at timestamptz, status text);
      insert into tenants values (1,'a'), (2,'b'), (3,'empty');
      insert into jobs (id,tenant_id,stage,job_type,created_at) values
        (10,1,'in_production','Roof','2020-01-01'), (11,1,'lead','Roof',now()),
        (12,1,'tarp_complete','Tarp','2020-01-01'), (13,1,'tarp_complete','Tarp','2020-01-01'),
        (20,2,'tarp_complete','Tarp','2020-01-01'), (14,1,'completed','Roof','2020-01-01');
      insert into timeline_events (tenant_id,job_id,kind,message,meta,created_at) values
        (1,12,'manual_stage_updated','PRIVATE CUSTOMER', '{"stage":"tarp_complete","action":"tarp_completed","completion_outcome":"tarp_installed"}',now()),
        (1,13,'manual_stage_updated','PRIVATE CUSTOMER', '{"stage":"tarp_complete","action":"tarp_mobilization_only","completion_outcome":"mobilization_only"}',now()),
        (2,20,'manual_stage_updated','OTHER TENANT', '{"stage":"tarp_complete","action":"tarp_completed","completion_outcome":"tarp_installed"}',now()),
        (2,12,'manual_stage_updated','CROSS TENANT JOB ID', '{"stage":"tarp_complete","action":"tarp_completed","completion_outcome":"tarp_installed"}',now());
      insert into job_document_packages (tenant_id,job_id,package_type,signed_at,status)
        values (1,10,'insurance_contract',now(),'signed'), (1,10,'insurance_contract',now(),'signed'),
        (1,11,'supplement',now(),'signed'), (2,11,'insurance_contract',now(),'signed');
    `)
    const migration = await readFile(new URL("../sql/20261218-production-lifecycle-evidence.sql", import.meta.url), "utf8")
    await client.query(migration)
    assert.equal((await client.query("select count(*)::int as n from timeline_events where kind='production_lifecycle_stage_entered'")).rows[0].n, 0)
    await client.query("update jobs set stage='completed' where id=10")
    await client.query("update jobs set stage='completed' where id=10")
    await client.query("update jobs set stage='invoiced' where id=10")
    await client.query("update jobs set stage='paid' where id=10")
    assert.equal((await client.query("select count(*)::int as n from timeline_events where kind='production_lifecycle_stage_entered'")).rows[0].n, 3)
    const scoped = await client.query(productionMetricsSql, ["a"])
    assert.equal(scoped.rows.length, 5)
    assert.ok(scoped.rows.every(r => r.tenant_slug === "a"))
    assert.ok(!JSON.stringify(scoped.rows).includes("PRIVATE CUSTOMER"))
    const handler = createProductionMetricsHandler((sql, params) => client.query(sql, params),
      request => request.headers["x-aa-activity-secret"] === "isolated-token")
    app.get("/integrations/ops-intel/:tenantSlug/production-metrics.json", handler)
    const start = new Date(Date.now() - 60_000).toISOString()
    const end = new Date(Date.now() + 60_000).toISOString()
    const path = "/integrations/ops-intel/a/production-metrics.json?" + new URLSearchParams({start,end})
    assert.equal((await app.inject({url:path})).statusCode, 401)
    const response = await app.inject({url:path, headers: {"x-aa-activity-secret":"isolated-token"}})
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers["cache-control"], "no-store")
    const body = response.json()
    assert.equal(body.measurements.tarps_completed.verified_count, 1)
    assert.equal(body.measurements.roofs_completed.verified_count, 1)
    assert.equal(body.measurements.contracts_signed.verified_count, 1)
    assert.equal(body.measurements.jobs_invoiced.verified_count, 1)
    assert.doesNotMatch(response.body, /PRIVATE CUSTOMER|OTHER TENANT|CROSS TENANT JOB ID/)
    const other = await app.inject({url:path.replace("/a/", "/b/"), headers: {"x-aa-activity-secret":"isolated-token"}})
    assert.equal(other.json().measurements.tarps_completed.verified_count, 1)
    assert.equal(other.json().measurements.contracts_signed.verified_count, null)
    const missing = await app.inject({url:path.replace("/a/", "/missing/"), headers: {"x-aa-activity-secret":"isolated-token"}})
    assert.equal(missing.statusCode, 404)
  } finally {
    await app.close()
    await client.query('drop schema if exists "' + schema + '" cascade').catch(() => {})
    await client.end()
  }
})
