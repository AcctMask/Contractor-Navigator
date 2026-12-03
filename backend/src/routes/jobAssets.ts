import type { FastifyInstance } from "fastify"
import { pool } from "../db/db"
import { getTenantIdBySlug } from "../services/followupEngine"
import fs from "fs"
import path from "path"
import { pipeline } from "stream/promises"
import { randomUUID } from "crypto"
import { sendSMS } from "../services/twilioService"
import { translateIncomingWorkforceMessage } from "../services/workforceTranslation"
import { getCurrentUserFromToken } from "../services/authService"
import { ensureWorkforceCrewTables } from "../services/workforceCrewSchema"
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib"
import sharp from "sharp"
import { ZipArchive } from "archiver"

function getBearerToken(request: any) {
  const auth = String(request.headers.authorization || "")
  return auth.startsWith("Bearer ") ? auth.slice(7) : ""
}

async function ensureCrewAssignmentUserColumn() {
  await pool.query(`
    alter table crew_assignments
    add column if not exists app_user_id bigint null
  `)

  await pool.query(`
    create index if not exists idx_crew_assignments_tenant_user
    on crew_assignments (tenant_id, app_user_id)
  `)
}

async function requireAssignedJobAccess(
  request: any,
  reply: any,
  tenantId: number,
  jobId: number
) {
  const token = getBearerToken(request)

  if (!token) {
    reply.code(401)
    return null
  }

  try {
    const user = await getCurrentUserFromToken(token)

    if (!user?.is_active) {
      reply.code(401)
      return null
    }

    if (
      String(user.role) !== "platform_owner" &&
      Number(user.tenant_id) !== tenantId
    ) {
      reply.code(403)
      return null
    }

    // Crew accounts must use separately authorized crew endpoints.
    // Never inherit tenant-level asset, note, or file permissions.
    if (String(user.role) === "crew") {
      reply.code(403)
      return null
    }

    // Tenant roles retain their existing job-assets authority.
    // Subcontractors are restricted to assigned jobs below.
    // Crew accounts remain denied until participant-scoped
    // visibility is enforced across notes, SMS and downloads.
    const tenantRoles = new Set([
      "platform_owner",
      "tenant_admin",
      "admin",
      "manager",
      "staff",
    ])

    if (tenantRoles.has(String(user.role))) {
      return user
    }

    if (String(user.role) !== "subcontractor") {
      reply.code(403)
      return null
    }

    await ensureCrewAssignmentUserColumn()

    const assignment = await pool.query(
      `
      select id
      from crew_assignments
      where tenant_id = $1
        and job_id = $2
        and app_user_id = $3
        and status IN ('PENDING', 'active')
      limit 1
      `,
      [tenantId, jobId, Number(user.id)]
    )

    if (!assignment.rowCount) {
      reply.code(403)
      return null
    }

    return user
  } catch {
    reply.code(401)
    return null
  }
}

// Photo-only authority. Never use this function for notes,
// documents, SMS, financial information, or administration.
async function requireAssignedPhotoAccess(
  request: any,
  reply: any,
  tenantId: number,
  jobId: number
) {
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

  if (
    String(user.role) !== "platform_owner" &&
    Number(user.tenant_id) !== tenantId
  ) {
    reply.code(403)
    return null
  }

  if (String(user.role) !== "crew") {
    return requireAssignedJobAccess(
      request,
      reply,
      tenantId,
      jobId
    )
  }

  const assignment = await pool.query(
    `
    select 1
    from workforce_crew_members m
    join workforce_crew_job_assignments a
      on a.crew_member_id = m.id
      and a.tenant_id = m.tenant_id
      and a.subcontractor_company_id =
          m.subcontractor_company_id
      and a.status = 'active'
    join jobs j
      on j.id = a.job_id
      and j.tenant_id = a.tenant_id
    where m.app_user_id = $1
      and m.tenant_id = $2
      and a.job_id = $3
      and m.is_active = true
      and m.invitation_status = 'active'
      and exists (
        select 1
        from crew_assignments ca
        join subcontractor_company_users scu
          on scu.app_user_id = ca.app_user_id
          and scu.subcontractor_company_id =
              m.subcontractor_company_id
        join app_users sub
          on sub.id = ca.app_user_id
          and sub.tenant_id = ca.tenant_id
          and sub.role = 'subcontractor'
          and sub.is_active = true
        where ca.tenant_id = a.tenant_id
          and ca.job_id = a.job_id
          and ca.status in ('PENDING', 'active')
      )
    limit 1
    `,
    [Number(user.id), tenantId, jobId]
  )

  if (!assignment.rowCount) {
    reply.code(403)
    return null
  }

  return user
}

async function ensureJobExists(tenantId: number, jobId: number) {
  const result = await pool.query(
    `select id from jobs where tenant_id = $1 and id = $2 limit 1`,
    [tenantId, jobId]
  )

  if (!result.rowCount) {
    throw new Error("Job not found")
  }
}

function getUploadRoot() {
  return process.env.UPLOAD_ROOT || path.join(process.cwd(), "uploads")
}

async function ensureAssetCategoryColumn() {
  await pool.query(`
    alter table job_assets
    add column if not exists asset_category text
  `)

  await pool.query(`
    alter table job_assets
    add column if not exists created_by_user_id bigint null
  `)
}

// Thumbnail cache is derived data only. Originals are never modified.
const thumbnailInFlight = new Map<string, Promise<string>>()

async function ensurePhotoThumbnail(
  originalPath: string,
  tenantId: number,
  assetId: number
): Promise<string> {
  const stat = await fs.promises.stat(originalPath)
  const cacheDirectory = path.join(getUploadRoot(), "thumbnail-cache", String(tenantId))
  const fileKey = `${assetId}-${stat.size}-${Math.trunc(stat.mtimeMs)}.webp`
  const thumbnailPath = path.join(cacheDirectory, fileKey)

  if (fs.existsSync(thumbnailPath)) return thumbnailPath
  const running = thumbnailInFlight.get(thumbnailPath)
  if (running) return running

  const generation = (async () => {
    await fs.promises.mkdir(cacheDirectory, { recursive: true })
    if (fs.existsSync(thumbnailPath)) return thumbnailPath
    const temporaryPath = `${thumbnailPath}.${randomUUID()}.tmp`
    try {
      await sharp(originalPath)
        .rotate()
        .resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 72 })
        .toFile(temporaryPath)
      await fs.promises.rename(temporaryPath, thumbnailPath)
      return thumbnailPath
    } finally {
      await fs.promises.rm(temporaryPath, { force: true })
    }
  })()
  thumbnailInFlight.set(thumbnailPath, generation)
  try {
    return await generation
  } finally {
    thumbnailInFlight.delete(thumbnailPath)
  }
}

export async function registerJobAssetsRoutes(app: FastifyInstance) {
  app.get("/assets/:tenantSlug/job/:jobId", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()

      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)
      const user = await requireAssignedJobAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const assetsResult = await pool.query(
        `
        select
          id,
          job_id,
          asset_type,
          asset_category,
          bucket,
          original_name,
          stored_name,
          stored_path,
          relative_path,
          mime_type,
          file_size_bytes,
          note,
          uploaded_by,
          created_by_user_id,
          created_at
        from job_assets
        where tenant_id = $1
          and job_id = $2
          and ($3::bigint is null or created_by_user_id = $3)
        order by created_at desc, id desc
        `,
        [
          tenantId,
          numericJobId,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      const notesResult = await pool.query(
        `
        select
          id,
          message,
          meta,
          created_at
        from timeline_events
        where tenant_id = $1
          and job_id = $2
          and kind in (
            'staff_note',
            'manual_sms_sent',
            'job_asset_uploaded',
            'estimate_details',
            'lead_created',
            'ai_message_generated',
            'ai_message_sent',
            'ai_message_send_failed',
            'customer_reply',
            'voice_intake_started',
            'voice_intake_alert_routed',
            'voice_intake_alert_sent',
            'document_package_sent',
            'document_package_signed'
          )
          and (
            $3::bigint is null
            or (
              kind = 'staff_note'
              and meta->>'author_app_user_id' = $3::text
              and coalesce(meta->>'note_type', '') <> 'manual_sms_sent'
            )
          )
        order by created_at desc, id desc
        `,
        [
          tenantId,
          numericJobId,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      const sequenceResult = await pool.query(
        `
        select meta
        from timeline_events
        where tenant_id = $1
          and job_id = $2
          and kind = 'photo_report_sequence_saved'
          and (
            $3::bigint is null
            or meta->>'saved_by_user_id' = $3::text
          )
        order by created_at desc, id desc
        limit 1
        `,
        [
          tenantId,
          numericJobId,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      const savedSequence =
        sequenceResult.rows[0]?.meta?.photo_ids

      return {
        ok: true,
        assets: assetsResult.rows.map((asset) => ({
          ...asset,
          original_name: asset.original_name || asset.stored_name || "file",
          mime_type: asset.mime_type || "",
          size_bytes: asset.file_size_bytes || null,
          download_url: `/assets/${tenantSlug}/file/${asset.id}`,
        })),
        notes: notesResult.rows,
        photo_sequence: Array.isArray(savedSequence)
          ? savedSequence
          : [],
      }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || "Load files failed" }
    }
  })

  app.get("/assets/:tenantSlug/job/:jobId/photo-report/:assetId/download", async (req: any, reply) => {
    try {
      const { tenantSlug, jobId, assetId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)
      const numericAssetId = Number(assetId)

      if (!Number.isInteger(numericJobId) || numericJobId <= 0 ||
          !Number.isInteger(numericAssetId) || numericAssetId <= 0) {
        reply.code(400)
        return { ok: false, error: "Invalid job or report ID" }
      }

      const user = await requireAssignedPhotoAccess(req, reply, tenantId, numericJobId)
      if (!user) return { ok: false, error: "Not authorized" }

      const result = await pool.query(
        `
        select a.original_name, a.stored_path
        from job_assets a
        where a.tenant_id = $1
          and a.job_id = $2
          and a.id = $3
          and a.mime_type = 'application/pdf'
          and exists (
            select 1
            from timeline_events e
            where e.tenant_id = a.tenant_id
              and e.job_id = a.job_id
              and e.kind = 'photo_report_generated'
              and e.meta->>'asset_id' = a.id::text
          )
        limit 1
        `,
        [tenantId, numericJobId, numericAssetId]
      )

      if (!result.rowCount) {
        reply.code(404)
        return { ok: false, error: "Photo report not found" }
      }

      const report = result.rows[0]
      const fs = await import("node:fs")
      const resolved = String(report.stored_path || "")

      if (!fs.existsSync(resolved)) {
        reply.code(404)
        return { ok: false, error: "Photo report file unavailable" }
      }

      reply.header("Content-Type", "application/pdf")
      reply.header(
        "Content-Disposition",
        `attachment; filename="${String(report.original_name || "photo-report.pdf").replace(/["\\r\\n]/g, "_")}"`
      )
      return reply.send(fs.createReadStream(resolved))
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || "Photo report download failed" }
    }
  })

  app.get("/assets/:tenantSlug/file/:assetId", async (req: any, reply) => {
    try {
      const { tenantSlug, assetId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)

      const result = await pool.query(
        `
        select
          job_id,
          original_name,
          stored_path,
          asset_type,
          mime_type,
          created_by_user_id
        from job_assets
        where tenant_id = $1
          and id = $2
        limit 1
        `,
        [tenantId, Number(assetId)]
      )

      if (!result.rowCount) {
        reply.code(404)
        return { ok: false, error: "File not found" }
      }

      const asset = result.rows[0]
      const isJobPhoto =
        String(asset.asset_type || "") === "photo" ||
        String(asset.mime_type || "").startsWith("image/")

      const user = isJobPhoto
        ? await requireAssignedPhotoAccess(
            req,
            reply,
            tenantId,
            Number(asset.job_id)
          )
        : await requireAssignedJobAccess(
            req,
            reply,
            tenantId,
            Number(asset.job_id)
          )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }



      if (
        String(user.role) === "subcontractor" &&
        !isJobPhoto &&
        Number(asset.created_by_user_id) !== Number(user.id)
      ) {
        reply.code(403)
        return { ok: false, error: "File not authorized" }
      }

      const resolvedPath = asset.stored_path

      if (!resolvedPath || !fs.existsSync(resolvedPath)) {
        reply.code(404)
        return { ok: false, error: "File missing from disk" }
      }

      // Thumbnail mode reuses the original asset's tenant and workforce authorization.
      // A non-image cannot be converted or served as a thumbnail.
      if ((req.query as any)?.variant === "thumb") {
        if (!isJobPhoto) {
          reply.code(415)
          return { ok: false, error: "Thumbnail unavailable for non-image asset" }
        }
        try {
          const thumbnailPath = await ensurePhotoThumbnail(resolvedPath, tenantId, Number(assetId))
          reply.header("Content-Type", "image/webp")
          reply.header("Content-Disposition", "inline")
          reply.header("Cache-Control", "private, max-age=3600")
          return reply.send(fs.createReadStream(thumbnailPath))
        } catch {
          reply.code(415)
          return { ok: false, error: "Unable to generate photo thumbnail" }
        }
      }

      reply.header("Content-Type", asset.mime_type || "application/octet-stream")
      reply.header("Content-Disposition", `inline; filename="${asset.original_name || "file"}"`)

      return reply.send(fs.createReadStream(resolvedPath))
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || "Open file failed" }
    }
  })

  app.get("/assets/:tenantSlug/job/:jobId/photos", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()

      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      const user = await requireAssignedPhotoAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const result = await pool.query(
        `
        select
          id,
          job_id,
          asset_type,
          asset_category,
          original_name,
          mime_type,
          file_size_bytes,
          note,
          uploaded_by,
          created_by_user_id,
          created_at
        from job_assets
        where tenant_id = $1
          and job_id = $2
          and (
            asset_type = 'photo'
            or mime_type like 'image/%'
          )
        order by created_at desc, id desc
        `,
        [tenantId, numericJobId]
      )

      const sequenceResult = await pool.query(
          `
          select meta
          from timeline_events
          where tenant_id = $1
            and job_id = $2
            and kind = 'photo_report_sequence_saved'
          order by created_at desc, id desc
          limit 1
          `,
          [tenantId, numericJobId]
        )

        const savedSequence = sequenceResult.rows[0]?.meta?.photo_ids

        return {
        ok: true,
        assets: result.rows.map((asset: any) => ({
          ...asset,
          original_name: asset.original_name || "photo",
          mime_type: asset.mime_type || "",
          size_bytes: asset.file_size_bytes || null,
          download_url: `/assets/${tenantSlug}/file/${asset.id}`,
        })),
          photo_sequence: Array.isArray(savedSequence) ? savedSequence : [],
      }
    } catch (err: any) {
      reply.code(400)
      return {
        ok: false,
        error: err?.message || "Load photos failed",
      }
    }
  })


  app.post("/assets/:tenantSlug/job/:jobId/upload", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()

      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)
      const user = await requireAssignedPhotoAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      await ensureJobExists(tenantId, numericJobId)

      const relativeDir = path.join("job-assets", tenantSlug, String(numericJobId))
      const jobDir = path.join(getUploadRoot(), relativeDir)

      fs.mkdirSync(jobDir, { recursive: true })

      const uploaded: any[] = []
      const parts = req.parts()
      let uploadCategory = "Documents"
      let uploadNote: string | null = null

      for await (const part of parts) {
        if (part.type === "field") {
          const value = String(part.value ?? "").trim()

          if (part.fieldname === "asset_category" && value) {
            uploadCategory = value
          }

          if (part.fieldname === "note") {
            uploadNote = value || null
          }

          continue
        }

        const originalName = part.filename || "file"
        const ext = path.extname(originalName)
        const storedName = `${Date.now()}-${randomUUID()}${ext}`
        const storedPath = path.join(jobDir, storedName)
        const relativePath = path.join(relativeDir, storedName)
        const mimetype = part.mimetype || null
          const isCrewUpload = String(user.role) === "crew"

          if (isCrewUpload && !mimetype?.startsWith("image/")) {
            part.file.resume()
            reply.code(415)
            return {
              ok: false,
              error: "Crew accounts may upload photos only",
            }
          }

          await pipeline(part.file, fs.createWriteStream(storedPath))

          if (isCrewUpload) {
            try {
              const imageInfo = await sharp(storedPath).metadata()
              if (!imageInfo.width || !imageInfo.height) {
                throw new Error("Invalid image")
              }
            } catch {
              fs.rmSync(storedPath, { force: true })
              reply.code(415)
              return {
                ok: false,
                error: "Uploaded file is not a valid supported image",
              }
            }
          }

          const stat = fs.statSync(storedPath)
        const assetType = mimetype?.startsWith("image/") ? "photo" : "file"

        const result = await pool.query(
          `
          insert into job_assets
          (
            tenant_id,
            job_id,
            asset_type,
            asset_category,
            bucket,
            original_name,
            stored_name,
            stored_path,
            relative_path,
            mime_type,
            file_size_bytes,
            note,
            uploaded_by,
            created_by_user_id,
            created_at
          )
          values
          ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
          returning
            id,
            job_id,
            asset_type,
            asset_category,
            bucket,
            original_name,
            stored_name,
            stored_path,
            relative_path,
            mime_type,
            file_size_bytes,
            note,
            uploaded_by,
            created_at
          `,
          [
            tenantId,
            numericJobId,
            assetType,
            uploadCategory,
            "local",
            originalName,
            storedName,
            storedPath,
            relativePath,
            mimetype,
            stat.size,
            uploadNote,
            String(user.full_name || user.email || "Team"),
            Number(user.id),
          ]
        )

        await pool.query(
          `
          insert into timeline_events
            (tenant_id, job_id, kind, message, meta, created_at)
          values
            ($1, $2, 'job_asset_uploaded', $3, $4::jsonb, now())
          `,
          [
            tenantId,
            numericJobId,
            `File uploaded: ${originalName}`,
            JSON.stringify({
              asset_id: result.rows[0].id,
              original_name: originalName,
              stored_name: storedName,
              relative_path: relativePath,
              mime_type: mimetype,
              file_size_bytes: stat.size,
              uploaded_by: String(user.full_name || user.email || "Team"),
              asset_category: uploadCategory,
              note: uploadNote,
            }),
          ]
        )

        uploaded.push({
          ...result.rows[0],
          original_name: result.rows[0].original_name || result.rows[0].stored_name || "file",
          size_bytes: result.rows[0].file_size_bytes || null,
          download_url: `/assets/${tenantSlug}/file/${result.rows[0].id}`,
        })
      }

      return { ok: true, uploaded }
    } catch (err: any) {
      console.error("UPLOAD ERROR:", err)
      reply.code(400)
      return { ok: false, error: err?.message || "Upload failed" }
    }
  })

  app.post("/assets/:tenantSlug/job/:jobId/photo-sequence", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()
      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      const user = await requireAssignedPhotoAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const rawPhotoIds = Array.isArray(req.body?.photo_ids)
        ? req.body.photo_ids
        : []

      const photoIds = rawPhotoIds.map((value: any) =>
        Number(value)
      )

      if (
        photoIds.length === 0 ||
        photoIds.some(
          (value: number) =>
            !Number.isInteger(value) || value <= 0
        )
      ) {
        reply.code(400)
        return {
          ok: false,
          error: "At least one valid photo is required",
        }
      }

      if (new Set(photoIds).size !== photoIds.length) {
        reply.code(400)
        return {
          ok: false,
          error: "Duplicate photos are not allowed",
        }
      }

      const photoResult = await pool.query(
        `
        select id
        from job_assets
        where tenant_id = $1
          and job_id = $2
          and id = any($3::bigint[])
          and ($4::bigint is null or created_by_user_id = $4)
          and (
            asset_type = 'photo'
            or mime_type like 'image/%'
          )
        `,
        [
          tenantId,
          numericJobId,
          photoIds,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      if (photoResult.rows.length !== photoIds.length) {
        reply.code(400)
        return {
          ok: false,
          error:
            "One or more selected photos could not be found on this job",
        }
      }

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
            'photo_report_sequence_saved',
            $3,
            $4::jsonb,
            now()
          )
        `,
        [
          tenantId,
          numericJobId,
          `Photo report sequence saved with ${photoIds.length} photo${photoIds.length === 1 ? "" : "s"}`,
          JSON.stringify({
            photo_ids: photoIds,
            saved_by_user_id: Number(user.id),
            saved_by: String(
              user.full_name ||
                user.email ||
                "Team"
            ),
          }),
        ]
      )

      return {
        ok: true,
        photo_ids: photoIds,
      }
    } catch (err: any) {
      console.error("PHOTO SEQUENCE SAVE ERROR:", err)

      reply.code(400)

      return {
        ok: false,
        error:
          err?.message ||
          "Photo sequence save failed",
      }
    }
  })

  app.get("/assets/:tenantSlug/job/:jobId/photo-download", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()
      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      const user = await requireAssignedPhotoAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const sequenceResult = await pool.query(
        `
        select meta
        from timeline_events
        where tenant_id = $1
          and job_id = $2
          and kind = 'photo_report_sequence_saved'
          and (
            $3::bigint is null
            or meta->>'saved_by_user_id' = $3::text
          )
        order by created_at desc, id desc
        limit 1
        `,
        [
          tenantId,
          numericJobId,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      const savedPhotoIds =
        sequenceResult.rows[0]?.meta?.photo_ids

      if (
        !Array.isArray(savedPhotoIds) ||
        savedPhotoIds.length === 0
      ) {
        reply.code(400)
        return {
          ok: false,
          error:
            "Save Photo Sequencing before downloading photos",
        }
      }

      const photoIds = savedPhotoIds.map(
        (value: any) => Number(value)
      )

      if (
        photoIds.some(
          (value: number) =>
            !Number.isInteger(value) ||
            value <= 0
        )
      ) {
        reply.code(400)
        return {
          ok: false,
          error: "Saved photo sequence is invalid",
        }
      }

      const photoResult = await pool.query(
        `
        select
          id,
          original_name,
          stored_name,
          stored_path,
          mime_type,
          note
        from job_assets
        where tenant_id = $1
          and job_id = $2
          and id = any($3::bigint[])
          and ($4::bigint is null or created_by_user_id = $4)
          and (
            asset_type = 'photo'
            or mime_type like 'image/%'
          )
        `,
        [
          tenantId,
          numericJobId,
          photoIds,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      if (
        photoResult.rows.length !==
        photoIds.length
      ) {
        reply.code(400)
        return {
          ok: false,
          error:
            "One or more sequenced photos could not be found on this job",
        }
      }

      const photosById = new Map(
        photoResult.rows.map(
          (photo: any) => [
            Number(photo.id),
            photo,
          ]
        )
      )

      const orderedPhotos = photoIds.map(
        (photoId: number) =>
          photosById.get(photoId)
      )

      function safeDownloadName(
        value: any
      ) {
        return String(value || "")
          .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
          .replace(/\s+/g, " ")
          .replace(/^\.+|\.+$/g, "")
          .trim()
          .slice(0, 100)
      }

      const width = Math.max(
        2,
        String(orderedPhotos.length).length
      )

      const usedNames = new Set<string>()

      function uniqueZipName(
        requestedName: string
      ) {
        if (!usedNames.has(requestedName)) {
          usedNames.add(requestedName)
          return requestedName
        }

        const ext =
          path.extname(requestedName)

        const stem =
          requestedName.slice(
            0,
            requestedName.length -
              ext.length
          )

        let suffix = 2

        while (
          usedNames.has(
            `${stem} (${suffix})${ext}`
          )
        ) {
          suffix += 1
        }

        const unique =
          `${stem} (${suffix})${ext}`

        usedNames.add(unique)
        return unique
      }

      for (const photo of orderedPhotos) {
        if (
          !photo?.stored_path ||
          !fs.existsSync(photo.stored_path)
        ) {
          reply.code(404)
          return {
            ok: false,
            error:
              "One of the sequenced source photos is missing from storage",
          }
        }
      }

      const downloadFiles =
        orderedPhotos.map(
          (photo: any, index: number) => {
            const sequence =
              String(index + 1).padStart(
                width,
                "0"
              )

            const sourceName =
              photo.original_name ||
              photo.stored_name ||
              `Photo_${sequence}.jpg`

            const sourceExt =
              path.extname(sourceName) ||
              (
                String(
                  photo.mime_type || ""
                ).toLowerCase() ===
                "image/png"
                  ? ".png"
                  : ".jpg"
              )

            const description =
              safeDownloadName(photo.note)

            const fallbackStem =
              safeDownloadName(
                path.basename(
                  sourceName,
                  path.extname(sourceName)
                )
              ) || `Photo_${sequence}`

            const stem =
              description ||
              fallbackStem

            const filename =
              uniqueZipName(
                `${sequence} - ${stem}${sourceExt.toLowerCase()}`
              )

            return {
              asset_id: Number(photo.id),
              stored_path:
                photo.stored_path,
              filename,
            }
          }
        )

      if (downloadFiles.length <= 5) {
        return {
          ok: true,
          mode: "individual",
          files: downloadFiles.map(
            (file: any) => ({
              asset_id:
                file.asset_id,
              filename:
                file.filename,
            })
          ),
        }
      }

      const zipName =
        `Job_${numericJobId}_Photos.zip`

      reply.header(
        "Content-Type",
        "application/zip"
      )

      reply.header(
        "Content-Disposition",
        `attachment; filename="${zipName}"`
      )

      const archive = new ZipArchive({
        zlib: {
          level: 6,
        },
      })

      archive.on(
        "warning",
        (error: any) => {
          console.warn(
            "PHOTO ZIP WARNING:",
            error
          )
        }
      )

      archive.on(
        "error",
        (error: any) => {
          console.error(
            "PHOTO ZIP ERROR:",
            error
          )

          if (!reply.sent) {
            reply.code(500)
          }
        }
      )

      reply.send(archive)

      downloadFiles.forEach(
        (file: any) => {
          archive.file(
            file.stored_path,
            {
              name: file.filename,
            }
          )
        }
      )

      await archive.finalize()
    } catch (err: any) {
      console.error(
        "PHOTO DOWNLOAD ERROR:",
        err
      )

      if (!reply.sent) {
        reply.code(400)
        return {
          ok: false,
          error:
            err?.message ||
            "Photo download failed",
        }
      }
    }
  })

  app.post("/assets/:tenantSlug/job/:jobId/photo-report", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()

      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      const user = await requireAssignedPhotoAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const rawPhotoIds = Array.isArray(req.body?.photo_ids)
        ? req.body.photo_ids
        : []

      const photoIds = rawPhotoIds.map((value: any) =>
        Number(value)
      )

      const allowedLocations = new Set([
        "",
        "Upper left",
        "Upper right",
        "Center",
        "Lower left",
        "Lower right",
      ])

      const rawPhotoEdits = Array.isArray(req.body?.photo_edits)
        ? req.body.photo_edits
        : []

      const photoEdits = new Map<
        number,
        { rotation: number; location: string }
      >()

      for (const edit of rawPhotoEdits) {
        const photoId = Number(edit?.photo_id)
        const rotation = Number(edit?.rotation || 0)
        const location = String(edit?.location || "").trim()

        if (!Number.isInteger(photoId) || photoId <= 0) {
          reply.code(400)
          return {
            ok: false,
            error: "Invalid photo edit identifier",
          }
        }

        if (![0, 90, 180, 270].includes(rotation)) {
          reply.code(400)
          return {
            ok: false,
            error: "Photo rotation must be 0, 90, 180, or 270 degrees",
          }
        }

        if (!allowedLocations.has(location)) {
          reply.code(400)
          return {
            ok: false,
            error: "Invalid Location in Photo value",
          }
        }

        photoEdits.set(photoId, {
          rotation,
          location,
        })
      }

      if (
        photoIds.length === 0 ||
        photoIds.some(
          (value: number) =>
            !Number.isInteger(value) || value <= 0
        )
      ) {
        reply.code(400)
        return {
          ok: false,
          error: "At least one valid photo is required",
        }
      }

      if (new Set(photoIds).size !== photoIds.length) {
        reply.code(400)
        return {
          ok: false,
          error: "Duplicate photos are not allowed",
        }
      }

      const jobResult = await pool.query(
        `
        select
          j.id,
          j.address1,
          j.city,
          j.state,
          j.zip,
          j.carrier,
          j.claim_number,
          j.policy_holder,
          j.adjuster_name,
          j.adjuster_phone,
          j.adjuster_email,
          c.full_name as customer_name,
          coalesce(
            nullif(to_jsonb(t)->>'name', ''),
            nullif(to_jsonb(t)->>'display_name', ''),
            $3
          ) as company_name
        from jobs j
        left join customers c
          on c.id = j.customer_id
         and c.tenant_id = j.tenant_id
        join tenants t
          on t.id = j.tenant_id
        where j.tenant_id = $1
          and j.id = $2
        limit 1
        `,
        [tenantId, numericJobId, tenantSlug]
      )

      if (!jobResult.rowCount) {
        reply.code(404)
        return { ok: false, error: "Job not found" }
      }

      const photoResult = await pool.query(
        `
        select
          id,
          original_name,
          stored_path,
          mime_type,
          note
        from job_assets
        where tenant_id = $1
          and job_id = $2
          and id = any($3::bigint[])
          and ($4::bigint is null or created_by_user_id = $4)
        `,
        [
          tenantId,
          numericJobId,
          photoIds,
          String(user.role) === "subcontractor" ? Number(user.id) : null,
        ]
      )

      if (photoResult.rows.length !== photoIds.length) {
        reply.code(400)
        return {
          ok: false,
          error:
            "One or more selected photos could not be found on this job",
        }
      }

      const photosById = new Map(
        photoResult.rows.map((row: any) => [
          Number(row.id),
          row,
        ])
      )

      const orderedPhotos = photoIds.map((photoId: number) =>
        photosById.get(photoId)
      )

      for (const photo of orderedPhotos) {
        if (!photo) {
          reply.code(400)
          return {
            ok: false,
            error: "Selected photo could not be found",
          }
        }

        const mimeType = String(photo.mime_type || "")
          .toLowerCase()

        if (
          mimeType !== "image/jpeg" &&
          mimeType !== "image/jpg" &&
          mimeType !== "image/png"
        ) {
          reply.code(400)
          return {
            ok: false,
            error:
              `Photo ${photo.original_name || photo.id} is not a JPEG`,
          }
        }

        if (
          !photo.stored_path ||
          !fs.existsSync(photo.stored_path)
        ) {
          reply.code(400)
          return {
            ok: false,
            error:
              `Photo file is missing: ${photo.original_name || photo.id}`,
          }
        }
      }

      const job = jobResult.rows[0]

      const pdfDoc = await PDFDocument.create()
      const regularFont = await pdfDoc.embedFont(
        StandardFonts.Helvetica
      )
      const boldFont = await pdfDoc.embedFont(
        StandardFonts.HelveticaBold
      )

      const PAGE_WIDTH = 612
      const PAGE_HEIGHT = 792
      const MARGIN_X = 36
      const MARGIN_TOP = 30
      const MARGIN_BOTTOM = 30
      const COLUMN_GAP = 18
      const ROW_GAP = 10
      const HEADER_HEIGHT = 104
      const CONTENT_TOP =
        PAGE_HEIGHT - MARGIN_TOP - HEADER_HEIGHT
      const CELL_WIDTH =
        (PAGE_WIDTH - MARGIN_X * 2 - COLUMN_GAP) / 2

      function safeText(value: any) {
        return String(value ?? "").trim()
      }

      function cleanFilePart(value: any) {
        const cleaned = safeText(value)
          .replace(/[^a-zA-Z0-9_-]+/g, "_")
          .replace(/^_+|_+$/g, "")

        return cleaned || "Job"
      }

      function wrapText(
        text: string,
        maxWidth: number,
        fontSize: number
      ) {
        const normalized = safeText(text) || "No description"
        const words = normalized.split(/\s+/)
        const lines: string[] = []
        let line = ""

        for (const word of words) {
          const candidate = line ? `${line} ${word}` : word

          if (
            regularFont.widthOfTextAtSize(
              candidate,
              fontSize
            ) <= maxWidth
          ) {
            line = candidate
            continue
          }

          if (line) {
            lines.push(line)
          }

          line = word
        }

        if (line) {
          lines.push(line)
        }

        return lines
      }

      function drawHeader(page: any) {
        const companyName =
          safeText(job.company_name) || tenantSlug

        page.drawText(companyName, {
          x: MARGIN_X,
          y: PAGE_HEIGHT - 42,
          size: 15,
          font: boldFont,
          color: rgb(0.08, 0.11, 0.16),
        })

        page.drawText("PHOTO REPORT", {
          x: MARGIN_X,
          y: PAGE_HEIGHT - 61,
          size: 12,
          font: boldFont,
          color: rgb(0.08, 0.11, 0.16),
        })

        const address = [
          job.address1,
          job.city,
          job.state,
          job.zip,
        ]
          .filter(Boolean)
          .join(", ")

        const leftLines = [
          `Customer: ${safeText(job.customer_name) || "—"}`,
          `Property: ${address || "—"}`,
        ]

        const rightLines = [
          `Carrier: ${safeText(job.carrier) || "—"}`,
          `Claim #: ${safeText(job.claim_number) || "—"}`,
        ]

        leftLines.forEach((line, index) => {
          page.drawText(line, {
            x: MARGIN_X,
            y: PAGE_HEIGHT - 79 - index * 12,
            size: 8,
            font: regularFont,
            color: rgb(0.15, 0.18, 0.22),
          })
        })

        rightLines.forEach((line, index) => {
          page.drawText(line, {
            x: 322,
            y: PAGE_HEIGHT - 79 - index * 12,
            size: 8,
            font: regularFont,
            color: rgb(0.15, 0.18, 0.22),
          })
        })

        page.drawLine({
          start: {
            x: MARGIN_X,
            y: PAGE_HEIGHT - MARGIN_TOP - HEADER_HEIGHT + 12,
          },
          end: {
            x: PAGE_WIDTH - MARGIN_X,
            y: PAGE_HEIGHT - MARGIN_TOP - HEADER_HEIGHT + 12,
          },
          thickness: 0.8,
          color: rgb(0.72, 0.74, 0.77),
        })
      }

      const MAX_IMAGE_HEIGHT = 150
      const MIN_IMAGE_HEIGHT = 70
      const CAPTION_TITLE_HEIGHT = 18
      const CAPTION_LINE_HEIGHT = 9
      const ROW_PADDING = 12
      const AVAILABLE_PAGE_HEIGHT = CONTENT_TOP - MARGIN_BOTTOM

      let page: any = null
      let currentY = CONTENT_TOP

      function startPhotoPage() {
        page = pdfDoc.addPage([
          PAGE_WIDTH,
          PAGE_HEIGHT,
        ])

        drawHeader(page)
        currentY = CONTENT_TOP
      }

      startPhotoPage()

      for (
        let pairStart = 0;
        pairStart < orderedPhotos.length;
        pairStart += 2
      ) {
        const pair = orderedPhotos.slice(
          pairStart,
          pairStart + 2
        )

        const pairCaptions = pair.map((photo: any) =>
          wrapText(
            safeText(photo.note),
            CELL_WIDTH,
            7.4
          )
        )

        const pairLocations = pair.map((photo: any) =>
          photoEdits.get(Number(photo.id))?.location || ""
        )

        const maxCaptionLines = Math.max(
          1,
          ...pairCaptions.map(
            (lines: string[], index: number) =>
              lines.length + (pairLocations[index] ? 1 : 0)
          )
        )

        const captionHeight =
          CAPTION_TITLE_HEIGHT +
          maxCaptionLines * CAPTION_LINE_HEIGHT

        let imageHeight = MAX_IMAGE_HEIGHT

        let rowHeight =
          imageHeight +
          captionHeight +
          ROW_PADDING

        if (rowHeight > AVAILABLE_PAGE_HEIGHT) {
          imageHeight =
            AVAILABLE_PAGE_HEIGHT -
            captionHeight -
            ROW_PADDING

          if (imageHeight < MIN_IMAGE_HEIGHT) {
            reply.code(400)

            return {
              ok: false,
              error:
                "One of the selected photo descriptions is too long to fit safely in the photo report. Shorten that description and generate the report again.",
            }
          }

          rowHeight =
            imageHeight +
            captionHeight +
            ROW_PADDING
        }

        const remainingHeight =
          currentY - MARGIN_BOTTOM

        if (rowHeight > remainingHeight) {
          startPhotoPage()
        }

        for (
          let pairIndex = 0;
          pairIndex < pair.length;
          pairIndex += 1
        ) {
          const photo = pair[pairIndex]
          const reportIndex =
            pairStart + pairIndex
          const column = pairIndex

          const cellX =
            MARGIN_X +
            column *
              (CELL_WIDTH + COLUMN_GAP)

          /*
           * Preserve the original job photo exactly as uploaded.
           *
           * The PDF displays each image in a relatively small report cell,
           * so embedding the full-resolution phone image wastes substantial
           * memory without improving the visible report.
           *
           * Create only a report-sized in-memory JPEG for PDF embedding.
           * Nothing is written back over the source asset.
           */
          const sourceBytes = fs.readFileSync(
            photo.stored_path
          )

          const reportImageBytes = await sharp(sourceBytes)
            .autoOrient()
            .resize({
              width: 900,
              height: 900,
              fit: "inside",
              withoutEnlargement: true,
            })
            .jpeg({ quality: 78 })
            .toBuffer()

          const image =
            await pdfDoc.embedJpg(reportImageBytes)

          const edit =
            photoEdits.get(Number(photo.id)) || {
              rotation: 0,
              location: "",
            }

          const clockwiseRotation = edit.rotation
          const rotated =
            clockwiseRotation === 90 ||
            clockwiseRotation === 270

          const naturalBoxWidth = rotated
            ? image.height
            : image.width

          const naturalBoxHeight = rotated
            ? image.width
            : image.height

          const scale = Math.min(
            CELL_WIDTH / naturalBoxWidth,
            imageHeight / naturalBoxHeight
          )

          const rawWidth = image.width * scale
          const rawHeight = image.height * scale

          const boxWidth = rotated
            ? rawHeight
            : rawWidth

          const boxHeight = rotated
            ? rawWidth
            : rawHeight

          const boxX =
            cellX +
            (CELL_WIDTH - boxWidth) / 2

          const boxY =
            currentY - boxHeight

          const pdfRotation =
            (360 - clockwiseRotation) % 360

          let imageX = boxX
          let imageY = boxY

          if (pdfRotation === 90) {
            imageX = boxX + rawHeight
          } else if (pdfRotation === 180) {
            imageX = boxX + rawWidth
            imageY = boxY + rawHeight
          } else if (pdfRotation === 270) {
            imageY = boxY + rawWidth
          }

          page.drawImage(image, {
            x: imageX,
            y: imageY,
            width: rawWidth,
            height: rawHeight,
            rotate: degrees(pdfRotation),
          })

          const photoNumber =
            reportIndex + 1

          const captionY =
            currentY -
            imageHeight -
            13

          page.drawText(
            `Photo ${photoNumber}`,
            {
              x: cellX,
              y: captionY,
              size: 8.5,
              font: boldFont,
              color: rgb(
                0.08,
                0.11,
                0.16
              ),
            }
          )

          const captionLines =
            pairCaptions[pairIndex]

          captionLines.forEach(
            (
              line: string,
              lineIndex: number
            ) => {
              page.drawText(line, {
                x: cellX,
                y:
                  captionY -
                  11 -
                  lineIndex *
                    CAPTION_LINE_HEIGHT,
                size: 7.4,
                font: regularFont,
                color: rgb(
                  0.15,
                  0.18,
                  0.22
                ),
              })
            }
          )

          const location =
            photoEdits.get(Number(photo.id))?.location || ""

          if (location) {
            page.drawText(
              `Location in Photo: ${location}`,
              {
                x: cellX,
                y:
                  captionY -
                  11 -
                  captionLines.length *
                    CAPTION_LINE_HEIGHT,
                size: 7.4,
                font: boldFont,
                color: rgb(
                  0.15,
                  0.18,
                  0.22
                ),
              }
            )
          }
        }

        currentY -= rowHeight + ROW_GAP
      }

      pdfDoc.setTitle(
        `${safeText(job.customer_name) || "Job"} Photo Report`
      )
      pdfDoc.setSubject(
        `Navigator photo report for job ${numericJobId}`
      )
      pdfDoc.setCreator("Contractor Navigator")
      pdfDoc.setProducer("Contractor Navigator")

      const pdfBytes = await pdfDoc.save()
      const pdfBuffer = Buffer.from(pdfBytes)

      const reportDate = new Date()
        .toISOString()
        .slice(0, 10)

      const reportName =
        `${cleanFilePart(job.customer_name)}_` +
        `${cleanFilePart(job.claim_number || `Job_${numericJobId}`)}_` +
        `Photo_Report_${reportDate}.pdf`

      const relativeDir = path.join(
        "job-assets",
        tenantSlug,
        String(numericJobId)
      )

      const jobDir = path.join(
        getUploadRoot(),
        relativeDir
      )

      fs.mkdirSync(jobDir, { recursive: true })

      const storedName =
        `${Date.now()}-${randomUUID()}.pdf`

      const storedPath = path.join(
        jobDir,
        storedName
      )

      const relativePath = path.join(
        relativeDir,
        storedName
      )

      fs.writeFileSync(storedPath, pdfBuffer)

      const assetResult = await pool.query(
        `
        insert into job_assets
        (
          tenant_id,
          job_id,
          asset_type,
          asset_category,
          bucket,
          original_name,
          stored_name,
          stored_path,
          relative_path,
          mime_type,
          file_size_bytes,
          note,
          uploaded_by,
          created_by_user_id,
          created_at
        )
        values
        (
          $1,$2,'file','Documents','local',
          $3,$4,$5,$6,'application/pdf',
          $7,$8,$9,$10,now()
        )
        returning
          id,
          job_id,
          asset_type,
          asset_category,
          original_name,
          mime_type,
          file_size_bytes,
          note,
          uploaded_by,
          created_at
        `,
        [
          tenantId,
          numericJobId,
          reportName,
          storedName,
          storedPath,
          relativePath,
          pdfBuffer.length,
          `Photo Report - ${orderedPhotos.length} photo${orderedPhotos.length === 1 ? "" : "s"}`,
          String(
            user.full_name ||
              user.email ||
              "Team"
          ),
          Number(user.id),
        ]
      )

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
            'photo_report_generated',
            $3,
            $4::jsonb,
            now()
          )
        `,
        [
          tenantId,
          numericJobId,
          `Photo report generated: ${reportName}`,
          JSON.stringify({
            asset_id: assetResult.rows[0].id,
            photo_count: orderedPhotos.length,
            photo_ids: photoIds,
            generated_by: String(
              user.full_name ||
                user.email ||
                "Team"
            ),
          }),
        ]
      )

      return {
        ok: true,
        report: {
          ...assetResult.rows[0],
          download_url:
            `/assets/${tenantSlug}/file/${assetResult.rows[0].id}`,
        },
      }
    } catch (err: any) {
      console.error("PHOTO REPORT ERROR:", err)

      reply.code(400)

      return {
        ok: false,
        error:
          err?.message ||
          "Photo report generation failed",
      }
    }
  })

  app.patch("/assets/:tenantSlug/job/:jobId/file/:assetId/metadata", async (req: any, reply) => {
    try {
      await ensureAssetCategoryColumn()

      const { tenantSlug, jobId, assetId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      const user = await requireAssignedPhotoAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const isFieldUser =
          String(user.role) === "subcontractor" ||
          String(user.role) === "crew"

      const body = req.body || {}
      const note = String(body.note || "").trim() || null
      const assetCategory =
        String(body.asset_category || "").trim() || "Documents"

      const result = await pool.query(
        `
        update job_assets
           set note = $1,
               asset_category = $2
         where tenant_id = $3
           and job_id = $4
            and id = $5
            and (
              $6::boolean = false
              or asset_type = 'photo'
              or mime_type like 'image/%'
            )
         returning
           id,
           note,
           asset_category
        `,
        [
          note,
          assetCategory,
          tenantId,
          numericJobId,
            Number(assetId),
            isFieldUser,
          ]
      )

      if (!result.rowCount) {
        reply.code(404)
        return { ok: false, error: "File not found" }
      }

      await pool.query(
        `
        insert into timeline_events
          (tenant_id, job_id, kind, message, meta, created_at)
        values
          ($1, $2, 'job_asset_metadata_updated', $3, $4::jsonb, now())
        `,
        [
          tenantId,
          numericJobId,
          "File description or category updated",
          JSON.stringify({
            asset_id: Number(assetId),
            note,
            asset_category: assetCategory,
            updated_by: String(user.full_name || user.email || "Team"),
          }),
        ]
      )

      return {
        ok: true,
        asset: result.rows[0],
      }
    } catch (err: any) {
      reply.code(400)
      return {
        ok: false,
        error: err?.message || "Update file details failed",
      }
    }
  })

  // Photo-only permanent deletion. Does not grant access to documents.
  app.delete("/assets/:tenantSlug/job/:jobId/photo/:assetId", async (req: any, reply) => {
    try {
      const { tenantSlug, jobId, assetId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)
      const numericAssetId = Number(assetId)

      if (!Number.isSafeInteger(numericJobId) || numericJobId <= 0 ||
          !Number.isSafeInteger(numericAssetId) || numericAssetId <= 0) {
        return reply.code(400).send({ ok: false, error: "Invalid job or photo" })
      }

      const actor = await getCurrentUserFromToken(getBearerToken(req))
      if (!actor?.is_active) {
        return reply.code(401).send({ ok: false, error: "Authentication required" })
      }

      if (actor.role !== "platform_owner" && Number(actor.tenant_id) !== tenantId) {
        return reply.code(403).send({ ok: false, error: "Tenant access denied" })
      }

      const tenantRoles = new Set([
        "platform_owner", "tenant_admin", "admin", "manager", "staff"
      ])
      const role = String(actor.role)

      if (role === "subcontractor") {
        await ensureCrewAssignmentUserColumn()
        const assigned = await pool.query(
          `select 1 from crew_assignments
           where tenant_id = $1 and job_id = $2 and app_user_id = $3
             and status in ('PENDING', 'active') limit 1`,
          [tenantId, numericJobId, Number(actor.id)]
        )
        if (!assigned.rowCount) {
          return reply.code(403).send({ ok: false, error: "Job access denied" })
        }
      } else if (role === "crew") {
        const assigned = await pool.query(
          `select 1
           from workforce_crew_job_assignments a
           join workforce_crew_members m
             on m.id = a.crew_member_id
            and m.tenant_id = a.tenant_id
            and m.subcontractor_company_id = a.subcontractor_company_id
           where a.tenant_id = $1 and a.job_id = $2
             and m.app_user_id = $3 and m.is_active = true
             and a.status = 'active'
             and exists (
               select 1 from crew_assignments ca
               join subcontractor_company_users scu
                 on scu.app_user_id = ca.app_user_id
                and scu.subcontractor_company_id = a.subcontractor_company_id
               join app_users sub on sub.id = ca.app_user_id
                 and sub.tenant_id = ca.tenant_id
                 and sub.is_active = true and sub.role = 'subcontractor'
               where ca.tenant_id = a.tenant_id and ca.job_id = a.job_id
                 and ca.status in ('PENDING', 'active')
             )
           limit 1`,
          [tenantId, numericJobId, Number(actor.id)]
        )
        if (!assigned.rowCount) {
          return reply.code(403).send({ ok: false, error: "Job access denied" })
        }
      } else if (!tenantRoles.has(role)) {
        return reply.code(403).send({ ok: false, error: "Role not authorized" })
      }

      // Reuse accepted October 13 photo-only assignment authority.
      // This does not authorize ordinary documents or other jobs.
      const permitted = await requireAssignedPhotoAccess(
        req, reply, tenantId, numericJobId
      )
      if (!permitted) {
        return { ok: false, error: "Photo access denied" }
      }

      // Initialize the existing additive crew schema before SQL
      // references workforce_crew_members.app_user_id.
      // This grants no additional photo or document permissions.
      await ensureWorkforceCrewTables()

      const client = await pool.connect()
      let committed = false
      try {
        await client.query("BEGIN")
        const deleted = await client.query(
          `delete from job_assets
           where tenant_id = $1 and job_id = $2 and id = $3
             and (asset_type = 'photo' or mime_type like 'image/%')
            and (
              $4::text not in ('crew', 'subcontractor')
              or created_by_user_id = $5
              or (
                $4::text = 'subcontractor'
                and exists (
                  select 1
                  from workforce_crew_members m
                  join subcontractor_company_users scu
                    on scu.subcontractor_company_id = m.subcontractor_company_id
                   and scu.app_user_id = $5
                  where m.tenant_id = job_assets.tenant_id
                    and m.app_user_id = job_assets.created_by_user_id
                    and m.subcontractor_company_id is not null
                )
              )
            )
            returning id, original_name, stored_path`,
          [
            tenantId, numericJobId, numericAssetId,
            role, Number(actor.id)
          ]
        )

        if (!deleted.rowCount) {
          await client.query("ROLLBACK")
          return reply.code(404).send({ ok: false, error: "Photo not found or not authorized" })
        }

        const photo = deleted.rows[0]
        await client.query(
          `insert into timeline_events
            (tenant_id, job_id, kind, message, meta, created_at)
           values ($1, $2, 'job_photo_deleted', $3, $4::jsonb, now())`,
          [
            tenantId,
            numericJobId,
            "Photo permanently deleted",
            JSON.stringify({
              asset_id: numericAssetId,
              deleted_by_user_id: Number(actor.id),
              deleted_by: String(actor.full_name || actor.email || "Team"),
              original_name: photo.original_name
            })
          ]
        )

        // Commit the photo record deletion and text-only audit together.
        // Never remove the image before a successful database commit.
        await client.query("COMMIT")
        committed = true

        try {
          if (photo.stored_path && fs.existsSync(photo.stored_path)) {
            fs.unlinkSync(photo.stored_path)
          }
        } catch (cleanupError) {
          req.log.error(
            { cleanupError, assetId: numericAssetId, storedPath: photo.stored_path },
            "Photo database deletion committed, but physical file cleanup failed"
          )
          return reply.code(500).send({
            ok: false,
            error: "Photo record deleted; physical file cleanup requires attention"
          })
        }

        return reply.send({ ok: true, deleted_photo_id: numericAssetId })
      } catch (error) {
        if (!committed) {
          try {
            await client.query("ROLLBACK")
          } catch (rollbackError) {
            req.log.error({ rollbackError }, "Photo deletion rollback failed")
          }
        }
        throw error
      } finally {
        client.release()
      }
    } catch (error: any) {
      req.log.error(error)
      return reply.code(500).send({
        ok: false, error: "Photo deletion failed"
      })
    }
  })

  app.delete("/assets/:tenantSlug/job/:jobId/file/:assetId", async (req: any, reply) => {
    try {
      const { tenantSlug, jobId, assetId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)

      const numericJobId = Number(jobId)
      const user = await requireAssignedJobAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      if (String(user.role) === "subcontractor") {
        reply.code(403)
        return { ok: false, error: "Subcontractors cannot delete files" }
      }

      const result = await pool.query(
        `
        delete from job_assets
        where tenant_id = $1
          and job_id = $2
          and id = $3
        returning stored_path
        `,
        [tenantId, Number(jobId), Number(assetId)]
      )

      if (!result.rowCount) {
        throw new Error("File not found")
      }

      const file = result.rows[0]
      const resolvedPath = file.stored_path

      if (resolvedPath && fs.existsSync(resolvedPath)) {
        fs.unlinkSync(resolvedPath)
      }

      return { ok: true }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || "Delete file failed" }
    }
  })

  // Navi 2.9: manual SMS is tenant-staff only.
  // Subcontractors and crew must use separately authorized workforce SMS routes.

  // SMS-only recipient lookup. Phone numbers remain server-side.
  app.get("/assets/:tenantSlug/job/:jobId/sms-recipients", async (req: any, reply) => {
    try {
      const tenantId = await getTenantIdBySlug(req.params.tenantSlug)
      const jobId = Number(req.params.jobId)
      const actor = await getCurrentUserFromToken(getBearerToken(req))
      if (!actor?.is_active) return reply.code(401).send({ok:false})
      if (actor.role !== "platform_owner" && Number(actor.tenant_id) !== tenantId)
        return reply.code(403).send({ok:false})

      const tenantRoles = ["platform_owner","tenant_admin","admin","manager","staff"]
      const isTenant = tenantRoles.includes(String(actor.role))
      const isSub = actor.role === "subcontractor"
      if ((!isTenant && !isSub) || !Number.isSafeInteger(jobId) || jobId <= 0)
        return reply.code(403).send({ok:false})

      const job = await pool.query(
        `select j.id, c.phone as customer_phone, j.adjuster_phone, j.adjuster_name
         from jobs j left join customers c
           on c.id=j.customer_id and c.tenant_id=j.tenant_id
         where j.id=$1 and j.tenant_id=$2 limit 1`,
        [jobId,tenantId]
      )
      if (!job.rowCount) return reply.code(404).send({ok:false})

      if (isSub) {
        const access = await pool.query(
          `select 1 from crew_assignments
           where tenant_id=$1 and job_id=$2 and app_user_id=$3
             and status in ('PENDING','active') limit 1`,
          [tenantId,jobId,Number(actor.id)]
        )
        if (!access.rowCount) return reply.code(403).send({ok:false})
      }

      const recipients: {type:string;id:number;label:string}[] = []

      if (isTenant) {
        if (job.rows[0].customer_phone)
          recipients.push({type:"customer",id:0,label:"Customer"})
        if (job.rows[0].adjuster_phone)
          recipients.push({type:"adjuster",id:0,label:"Adjuster: "+String(job.rows[0].adjuster_name||"Unnamed")})
      }

      const staff = await pool.query(
        `select id,full_name,email from app_users
         where tenant_id=$1 and is_active=true
           and role in ('platform_owner','tenant_admin','admin','manager','staff')
           and mobile_phone is not null and trim(mobile_phone)<>''
         order by full_name,id`,[tenantId]
      )
      for (const u of staff.rows)
        if (Number(u.id)!==Number(actor.id))
          recipients.push({type:"staff",id:Number(u.id),
            label:"Staff: "+String(u.full_name||u.email)})

      if (isTenant) {
        const subs = await pool.query(
          `select distinct u.id,u.full_name,u.email
           from crew_assignments ca
           join app_users u on u.id=ca.app_user_id
             and u.tenant_id=ca.tenant_id
           where ca.tenant_id=$1 and ca.job_id=$2
             and ca.status in ('PENDING','active')
             and u.role='subcontractor' and u.is_active=true
             and nullif(trim(u.mobile_phone),'') is not null`,
          [tenantId,jobId]
        )
        for (const u of subs.rows)
          recipients.push({type:"sub",id:Number(u.id),
            label:"Subcontractor: "+String(u.full_name||u.email)})

        const crew = await pool.query(
          `select distinct m.id,m.full_name
           from workforce_crew_members m
           join workforce_crew_job_assignments a
             on a.crew_member_id=m.id and a.tenant_id=m.tenant_id
             and a.subcontractor_company_id=m.subcontractor_company_id
           where a.tenant_id=$1 and a.job_id=$2
             and a.status='active' and m.is_active=true
             and nullif(trim(m.mobile_phone),'') is not null`,
          [tenantId,jobId]
        )
        for (const m of crew.rows)
          recipients.push({type:"crew",id:Number(m.id),
            label:"Crew: "+String(m.full_name)})
      }

      return {ok:true,recipients}
    } catch (err) {
      req.log.error(err)
      return reply.code(500).send({ok:false,error:"Recipient lookup failed"})
    }
  })

  app.post("/assets/:tenantSlug/job/:jobId/send-sms", async (req: any, reply) => {
    try {
      const tenantId = await getTenantIdBySlug(req.params.tenantSlug)
      const jobId = Number(req.params.jobId)
      const actor = await getCurrentUserFromToken(getBearerToken(req))
      if (!actor?.is_active) return reply.code(401).send({ok:false})

      if (actor.role !== "platform_owner" && Number(actor.tenant_id)!==tenantId)
        return reply.code(403).send({ok:false,error:"Forbidden"})

      const tenantRoles=["platform_owner","tenant_admin","admin","manager","staff"]
      const isTenant=tenantRoles.includes(String(actor.role))
      const isSub=actor.role==="subcontractor"
      if (!isTenant && !isSub)
        return reply.code(403).send({ok:false,error:"Forbidden"})

      const message=String(req.body?.message||"").trim()
      const type=String(req.body?.recipient_type||"customer")
      const id=Number(req.body?.recipient_id||0)

      if (!Number.isSafeInteger(jobId)||jobId<=0||
          !message||message.length>1500)
        return reply.code(400).send({ok:false,error:"Invalid SMS"})

      if (!["customer","adjuster","staff","sub","crew"].includes(type) ||
          ((type==="customer"||type==="adjuster") && id!==0) ||
          (!["customer","adjuster"].includes(type) &&
           (!Number.isSafeInteger(id)||id<=0)))
        return reply.code(400).send({ok:false,error:"Invalid recipient"})

      if (isSub && type!=="staff")
        return reply.code(403).send({ok:false,error:"Recipient prohibited"})

      const job=await pool.query(
        `select j.id,j.stage,c.phone as customer_phone,j.adjuster_phone,j.adjuster_name
         from jobs j left join customers c
           on c.id=j.customer_id and c.tenant_id=j.tenant_id
         where j.id=$1 and j.tenant_id=$2 limit 1`,
        [jobId,tenantId]
      )
      if (!job.rowCount) return reply.code(404).send({ok:false})

      if (isSub) {
        const access=await pool.query(
          `select 1 from crew_assignments
           where tenant_id=$1 and job_id=$2 and app_user_id=$3
             and status in ('PENDING','active') limit 1`,
          [tenantId,jobId,Number(actor.id)]
        )
        if (!access.rowCount)
          return reply.code(403).send({ok:false,error:"Job not assigned"})
      }

      let phone:string|null=null
      let recipientLabel=""

      if (isTenant && type==="customer") {
        phone=job.rows[0].customer_phone
        recipientLabel="Customer"
      } else if (isTenant && type==="adjuster") {
        phone=job.rows[0].adjuster_phone
        recipientLabel="Adjuster: "+String(job.rows[0].adjuster_name||"Unnamed")
      } else if (type==="staff" && id!==Number(actor.id)) {
        const r=await pool.query(
          `select mobile_phone,full_name,email from app_users
           where id=$1 and tenant_id=$2 and is_active=true
             and role in ('platform_owner','tenant_admin','admin','manager','staff')
           limit 1`,[id,tenantId]
        )
        if (r.rowCount) {
          phone=r.rows[0].mobile_phone
          recipientLabel=r.rows[0].full_name||r.rows[0].email
        }
      } else if (isTenant && type==="sub") {
        const r=await pool.query(
          `select u.mobile_phone,u.full_name,u.email
           from crew_assignments ca
           join app_users u on u.id=ca.app_user_id
             and u.tenant_id=ca.tenant_id
           where ca.tenant_id=$1 and ca.job_id=$2
             and ca.app_user_id=$3 and ca.status in ('PENDING','active')
             and u.is_active=true and u.role='subcontractor'
           limit 1`,[tenantId,jobId,id]
        )
        if (r.rowCount) {
          phone=r.rows[0].mobile_phone
          recipientLabel=r.rows[0].full_name||r.rows[0].email
        }
      } else if (isTenant && type==="crew") {
        const r=await pool.query(
          `select m.mobile_phone,m.full_name
           from workforce_crew_members m
           join workforce_crew_job_assignments a
             on a.crew_member_id=m.id and a.tenant_id=m.tenant_id
             and a.subcontractor_company_id=m.subcontractor_company_id
           where a.tenant_id=$1 and a.job_id=$2 and m.id=$3
             and a.status='active' and m.is_active=true limit 1`,
          [tenantId,jobId,id]
        )
        if (r.rowCount) {
          phone=r.rows[0].mobile_phone
          recipientLabel=r.rows[0].full_name
        }
      }

      if (!phone)
        return reply.code(403).send({
          ok:false,error:"Recipient not authorized or phone unavailable"
        })

      const sms=await sendSMS(String(phone),message)
      const note=await pool.query(
        `insert into timeline_events
          (tenant_id,job_id,kind,message,meta,created_at)
         values ($1,$2,'staff_note',$3,$4::jsonb,now())
         returning id,message,meta,created_at`,
        [tenantId,jobId,message,JSON.stringify({
          author:actor.full_name||actor.email||"Team",
          author_app_user_id:Number(actor.id),
          note_type:"manual_sms_sent",
          stage_at_event:job.rows[0].stage||null,
          channel:"sms",
          recipient_type:type,
          recipient_id:id,
          recipient_label:recipientLabel,
          to:phone,
          sms_result:sms
        })]
      )
      return {ok:true,sms,note:note.rows[0]}
    } catch (err) {
      req.log.error(err)
      return reply.code(500).send({ok:false,error:"SMS failed"})
    }
  })

  // Navi 2.9: On-demand translation for authorized job communications.
  // Read-only: never changes notes, messages, or SMS delivery.
  app.post("/assets/:tenantSlug/job/:jobId/translate", async (req: any, reply) => {
    try {
      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      if (!Number.isSafeInteger(numericJobId) || numericJobId <= 0) {
        reply.code(400)
        return { ok: false, error: "Invalid job" }
      }

      const user = await requireAssignedJobAccess(
        req, reply, tenantId, numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      await ensureJobExists(tenantId, numericJobId)

      const { text, toLanguage } = req.body || {}
      const original = typeof text === "string" ? text.trim() : ""

      if (!original || original.length > 5000 ||
          (toLanguage !== "en" && toLanguage !== "es")) {
        reply.code(400)
        return { ok: false, error: "Invalid translation request" }
      }

      const result = await translateIncomingWorkforceMessage({
        text: original,
        toLanguage,
      })

      return { ok: true, ...result }
    } catch (err: any) {
      reply.code(400)
      return {
        ok: false,
        error: err?.message || "Translation unavailable",
      }
    }
  })

  app.post("/assets/:tenantSlug/job/:jobId/notes", async (req: any, reply) => {
    try {
      const { tenantSlug, jobId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)
      const user = await requireAssignedJobAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      const { message } = req.body || {}
      const noteAuthor = String(
        user.full_name || user.email || "Team"
      ).trim() || "Team"

      if (!String(message || "").trim()) {
        throw new Error("Note is required")
      }

      // Resolve workforce identity from the authenticated user, never the browser.
      let subcontractorCompanyId: number | null = null

      if (String(user.role) === "subcontractor") {
        const membership = await pool.query(
          `select distinct sc.id
           from subcontractor_company_users scu
           join subcontractor_companies sc
             on sc.id = scu.subcontractor_company_id
           where scu.app_user_id = $1
             and sc.tenant_id = $2
             and exists (
               select 1
               from crew_assignments ca
               where ca.tenant_id = $2
                 and ca.job_id = $3
                 and ca.app_user_id = $1
                 and ca.status in ('PENDING', 'active')
             )
           limit 2`,
          [Number(user.id), tenantId, numericJobId]
        )

        if (membership.rows.length !== 1) {
          reply.code(403)
          return { ok: false, error: "Unambiguous subcontractor company required" }
        }

        subcontractorCompanyId = Number(membership.rows[0].id)
      }

      const noteStageResult = await pool.query(
        `select stage from jobs
         where id=$1 and tenant_id=$2 limit 1`,
        [numericJobId, tenantId]
      )

      if (!noteStageResult.rowCount) {
        throw new Error("Job not found")
      }

      // Long forwarded emails can exceed the single-note storage policy.
      // Preserve the complete text in ordered parts, never truncate. The
      // transaction prevents a partial multi-part note after a failure.
      const fullNote = String(message).trim()
      const maxPartLength = 2500
      const parts: string[] = []
      for (let offset = 0; offset < fullNote.length; offset += maxPartLength) {
        parts.push(fullNote.slice(offset, offset + maxPartLength))
      }
      if (parts.length > 40) {
        reply.code(413)
        return { ok: false, error: "Note too long (maximum 100,000 characters)" }
      }
      const client = await pool.connect()
      try {
        await client.query("BEGIN")
        const records: any[] = []
        for (let index = 0; index < parts.length; index++) {
          const multipart = parts.length > 1
          const content = multipart
            ? `Long Note — Part ${index + 1} of ${parts.length}\n\n${parts[index]}`
            : parts[index]
          const result = await client.query(
            `insert into timeline_events
              (tenant_id, job_id, kind, message, meta, created_at)
             values ($1,$2,'staff_note',$3,$4::jsonb,now())
             returning id,message,meta,created_at`,
            [
              tenantId,
              numericJobId,
              content,
              JSON.stringify({
                author: noteAuthor,
                author_app_user_id: Number(user.id),
                stage_at_event: noteStageResult.rows[0].stage || null,
                ...(multipart ? { long_note_part: index + 1, long_note_total: parts.length } : {}),
                ...(subcontractorCompanyId !== null
                  ? {
                      communication_scope: "workforce",
                      subcontractor_company_id: subcontractorCompanyId,
                    }
                  : {}),
              }),
            ]
          )
          records.push(result.rows[0])
        }
        await client.query("COMMIT")
        return { ok: true, note: records[0], notes: records, parts: records.length }
      } catch(error) {
        try { await client.query("ROLLBACK") } catch {}
        throw error
      } finally {
        client.release()
      }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || "Add note failed" }
    }
  })

  app.delete("/assets/:tenantSlug/job/:jobId/notes/:noteId", async (req: any, reply) => {
    try {
      const { tenantSlug, jobId, noteId } = req.params
      const tenantId = await getTenantIdBySlug(tenantSlug)
      const numericJobId = Number(jobId)

      const user = await requireAssignedJobAccess(
        req,
        reply,
        tenantId,
        numericJobId
      )

      if (!user) {
        return { ok: false, error: "Not authorized" }
      }

      if (String(user.role) === "subcontractor") {
        reply.code(403)
        return { ok: false, error: "Subcontractors cannot delete notes" }
      }

      const result = await pool.query(
        `
        delete from timeline_events
        where tenant_id = $1
          and job_id = $2
          and id = $3
          and kind = 'staff_note'
        returning id
        `,
        [tenantId, Number(jobId), Number(noteId)]
      )

      if (!result.rowCount) {
        throw new Error("Note not found")
      }

      return { ok: true }
    } catch (err: any) {
      reply.code(400)
      return { ok: false, error: err?.message || "Delete note failed" }
    }
  })
}
