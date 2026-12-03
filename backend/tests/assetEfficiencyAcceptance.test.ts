import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import path from "node:path"
import os from "node:os"
import Fastify from "fastify"
import multipart from "@fastify/multipart"
import sharp from "sharp"
import { PDFDocument } from "pdf-lib"

// Entirely synthetic, in-process database fixture. No production connections or data.
process.env.DATABASE_URL = "postgres://fixture:fixture@127.0.0.1:5432/navigator_asset_fixture"
process.env.JWT_SECRET = "synthetic-navigator-asset-fixture-only"
process.env.NODE_ENV = "test"
let root: string
let originalPath: string
let originalBytes: Buffer
let originalHash: string
let app: ReturnType<typeof Fastify>
let pool: any
let originalQuery: any
let signToken: any
const assets = new Map<number, any>()
const users = new Map<number, any>()
let nextAsset = 100
let pdfReportId: number | null = null
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const result = (rows: any[] = []) => ({ rows, rowCount: rows.length, command: "SELECT" })
const sqlText = (v: unknown) => String(v).replace(/\s+/g, " ").trim().toLowerCase()

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "navigator-55-acceptance-"))
  process.env.UPLOAD_ROOT = root
  originalPath = path.join(root, "damage-original.jpg")
  await sharp({ create: { width: 2200, height: 1500, channels: 3, background: { r: 70, g: 90, b: 120 } } })
    .jpeg({ quality: 91 }).toFile(originalPath)
  originalBytes = await readFile(originalPath)
  originalHash = hash(originalBytes)
  assets.set(88, { id: 88, tenant_id: 17, job_id: 24, original_name: "damage-original.jpg",
    stored_path: originalPath, asset_type: "photo", mime_type: "image/jpeg",
    created_by_user_id: 2, note: "Roof detail" })
  assets.set(89, { id: 89, tenant_id: 17, job_id: 24, original_name: "document.txt",
    stored_path: path.join(root, "document.txt"), asset_type: "file",
    mime_type: "text/plain", created_by_user_id: 2 })
  await writeFile(assets.get(89).stored_path, "fixture")
  for (const [id, tenant_id, role] of [
    [1, 17, "staff"], [2, 17, "subcontractor"], [3, 17, "subcontractor"],
    [4, 18, "staff"], [5, 17, "crew"], [6, 17, "crew"]
  ] as Array<[number, number, string]>) {
    users.set(id, { id, tenant_id, role, full_name: "Fixture " + id,
      email: "fixture" + id + "@example.invalid", is_active: true })
  }
  const db = await import("../src/db/db")
  pool = db.pool
  originalQuery = pool.query
  pool.query = async (query: any, params: any[] = []) => {
    const s = sqlText(query)
    if (s.includes("select id from tenants where slug =")) {
      return result(params[0] === "alpha" ? [{ id: 17 }] : params[0] === "beta" ? [{ id: 18 }] : [])
    }
    if (s.includes("from app_users") && s.includes("where id = $1") && s.includes("tenant_id = $2")) {
      const u = users.get(Number(params[0]))
      return result(u && u.tenant_id === Number(params[1]) ? [u] : [])
    }
    if (s.includes("from workforce_crew_members m") && s.includes("workforce_crew_job_assignments")) {
      return result(Number(params[0]) === 5 && Number(params[1]) === 17 && Number(params[2]) === 24 ? [{ assigned: 1 }] : [])
    }
    if (s.includes("from crew_assignments") && s.includes("where tenant_id = $1") && s.includes("job_id = $2")) {
      return result(Number(params[2]) === 2 && Number(params[0]) === 17 && Number(params[1]) === 24 ? [{ id: 1 }] : [])
    }
    if (s.includes("select id from jobs where tenant_id =")) {
      return result(Number(params[0]) === 17 && Number(params[1]) === 24 ? [{ id: 24 }] : [])
    }
    if (s.includes("from jobs j") && s.includes("join tenants t")) {
      return result(Number(params[0]) === 17 && Number(params[1]) === 24
        ? [{ id: 24, customer_name: "Fixture Customer", company_name: "Fixture Roofing",
          address1: "Fixture Street", city: "Fixture City", state: "FL", zip: "00000" }] : [])
    }
    if (s.includes("insert into job_assets")) {
      const id = nextAsset++
      const report = params.length === 10
      const a = report
        ? { id, tenant_id: Number(params[0]), job_id: Number(params[1]),
          original_name: String(params[2]),
          stored_path: String(params[4]),
          asset_type: "file", mime_type: "application/pdf", created_by_user_id: 1 }
        : { id, tenant_id: Number(params[0]), job_id: Number(params[1]), asset_type: params[2],
          original_name: params[5], stored_path: params[7], mime_type: params[9],
          created_by_user_id: params[13], file_size_bytes: params[10] }
      assets.set(id, a)
      if (report) pdfReportId = id
      return result([a])
    }
    if (s.includes("from timeline_events") && s.includes("photo_report_sequence_saved")) {
      return result([{ meta: { photo_ids: [88] } }])
    }
    if (s.includes("from job_assets a") && s.includes("photo_report_generated")) {
      const a = assets.get(Number(params[2]))
      return result(a && a.mime_type === "application/pdf" && a.tenant_id === Number(params[0]) && a.job_id === Number(params[1]) && pdfReportId === a.id ? [a] : [])
    }
    if (s.includes("from job_assets") && s.includes("id = any(")) {
      return result((params[2] as number[]).map(id => assets.get(Number(id))).filter(a =>
        a && a.tenant_id === Number(params[0]) && a.job_id === Number(params[1]) &&
        (params[3] === null || Number(a.created_by_user_id) === Number(params[3]))))
    }
    if (s.includes("from job_assets") && s.includes("id = $2")) {
      const a = assets.get(Number(params[1]))
      return result(a && a.tenant_id === Number(params[0]) ? [a] : [])
    }
    if (s.includes("from job_assets") && s.includes("job_id = $2")) {
      return result([...assets.values()].filter(a =>
        a.tenant_id === Number(params[0]) && a.job_id === Number(params[1])))
    }
    return result()
  }
  const auth = await import("../src/services/authService")
  signToken = auth.signToken
  const { registerJobAssetsRoutes } = await import("../src/routes/jobAssets")
  app = Fastify({ logger: false })
  await app.register(multipart)
  await registerJobAssetsRoutes(app)
  await app.ready()
})
after(async () => {
  if (app) await app.close()
  if (pool && originalQuery) pool.query = originalQuery
  if (pool) await pool.end()
  if (root) await rm(root, { recursive: true, force: true })
  delete process.env.UPLOAD_ROOT
})

const token = (id: number) => signToken(users.get(id), { epoch: "0", signedMfa: true })
const get = (url: string, id?: number) => app.inject({
  method: "GET", url,
  headers: id ? { authorization: "Bearer " + token(id) } : {}
})

test("thumbnail authorization: missing session, tenant, subcontractor and crew assignment", async () => {
  const url = "/assets/alpha/file/88?variant=thumb"
  assert.equal((await get(url)).statusCode, 401)
  assert.equal((await get(url, 4)).statusCode, 403)
  assert.equal((await get("/assets/beta/file/88?variant=thumb", 4)).statusCode, 404)
  assert.equal((await get(url, 3)).statusCode, 403)
  assert.equal((await get(url, 6)).statusCode, 403)
  for (const id of [1, 2, 5]) {
    const response = await get(url, id)
    assert.equal(response.statusCode, 200, "assigned user " + id)
    assert.match(response.headers["content-type"] || "", /image\/webp/)
  }
  assert.equal((await get("/assets/alpha/file/89?variant=thumb", 1)).statusCode, 415)
  assert.equal((await get("/assets/alpha/file/89?variant=thumb", 5)).statusCode, 403)
})

test("original inspection and thumbnail transfer remain independent", async () => {
  const original = await get("/assets/alpha/file/88", 1)
  const thumb = await get("/assets/alpha/file/88?variant=thumb", 1)
  assert.equal(original.statusCode, 200)
  assert.equal(thumb.statusCode, 200)
  assert.equal(hash(original.rawPayload), originalHash)
  assert.equal(hash(await readFile(originalPath)), originalHash)
  assert.ok(thumb.rawPayload.length < original.rawPayload.length)
  const repeat = await get("/assets/alpha/file/88?variant=thumb", 1)
  assert.deepEqual(repeat.rawPayload, thumb.rawPayload)
  const files = await import("node:fs/promises")
  const thumbnailDir = path.join(root, "thumbnail-cache", "17")
  const entries = (await files.readdir(thumbnailDir)).filter(v => v.endsWith(".webp"))
  assert.equal(entries.length, 1, "one derived thumbnail retained for reuse")
  console.log(JSON.stringify({ acceptance_original_bytes: original.rawPayload.length,
    acceptance_thumbnail_bytes: thumb.rawPayload.length,
    acceptance_savings_percent: Number((100 * (1 - thumb.rawPayload.length / original.rawPayload.length)).toFixed(2)),
    original_sha256_unchanged: true }))
})

test("photograph upload remains functional and returns the original stored bytes", async () => {
  const boundary = "fixture-boundary"
  const body = Buffer.concat([
    Buffer.from("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"new-photo.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"),
    originalBytes,
    Buffer.from("\r\n--" + boundary + "--\r\n")
  ])
  const response = await app.inject({ method: "POST", url: "/assets/alpha/job/24/upload",
    headers: { authorization: "Bearer " + token(1), "content-type": "multipart/form-data; boundary=" + boundary },
    payload: body })
  assert.equal(response.statusCode, 200, response.body)
  const data = response.json()
  assert.equal(data.ok, true)
  assert.equal(data.uploaded.length, 1)
  const uploaded = assets.get(Number(data.uploaded[0].id))
  assert.equal(hash(await readFile(uploaded.stored_path)), originalHash)
  const download = await get("/assets/alpha/file/" + uploaded.id, 1)
  assert.equal(download.statusCode, 200)
  assert.equal(hash(download.rawPayload), originalHash)
})

test("original photo download selection remains original-file based", async () => {
  const response = await get("/assets/alpha/job/24/photo-download", 1)
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.json().mode, "individual")
  assert.equal(response.json().files[0].asset_id, 88)
  const original = await get("/assets/alpha/file/88", 1)
  assert.equal(hash(original.rawPayload), originalHash)
})

test("photo-report generation and PDF download remain functional", async () => {
  const response = await app.inject({ method: "POST", url: "/assets/alpha/job/24/photo-report",
    headers: { authorization: "Bearer " + token(1), "content-type": "application/json" },
    payload: JSON.stringify({ photo_ids: [88], photo_edits: [] }) })
  assert.equal(response.statusCode, 200, response.body.slice(0, 1200))
  const data = response.json()
  assert.equal(data.ok, true)
  assert.ok(Number(data.report?.id) > 0)
  const reportId = Number(data.report.id)
  const saved = assets.get(reportId)
  assert.ok((await stat(saved.stored_path)).size > 1000)
  const downloaded = await get("/assets/alpha/job/24/photo-report/" + reportId + "/download", 1)
  assert.equal(downloaded.statusCode, 200, downloaded.body.slice(0, 200))
  assert.ok(downloaded.rawPayload.subarray(0, 5).toString() === "%PDF-")
  const parsed = await PDFDocument.load(downloaded.rawPayload)
  assert.ok(parsed.getPageCount() >= 1)
  assert.equal(hash(await readFile(originalPath)), originalHash)
})

test("frontend preview and inspection endpoints remain distinct", async () => {
  const files = await import("node:fs/promises")
  const workspace = await files.readFile(path.resolve("../dashboard/src/components/JobPhotoWorkspace.tsx"), "utf8")
  const job = await files.readFile(path.resolve("../dashboard/src/pages/JobDetail.tsx"), "utf8")
  assert.match(workspace, /file\/\$\{photo\.id\}\?variant=thumb/)
  assert.match(workspace, /file\/\$\{selectedId\}/)
  assert.match(job, /variant=thumb/)
  assert.match(job, /originalPhotoUrls\[String\(photo\.id\)\]/)
})
