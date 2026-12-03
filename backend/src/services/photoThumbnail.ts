import fs from "fs"
import path from "path"
import { randomUUID } from "crypto"
import sharp from "sharp"

function getUploadRoot() {
  return process.env.UPLOAD_ROOT || path.join(process.cwd(), "uploads")
}

// Thumbnail cache is derived data only. Originals are never modified.
const thumbnailInFlight = new Map<string, Promise<string>>()

export async function ensurePhotoThumbnail(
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


