import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { createHash } from "node:crypto"
import sharp from "sharp"
import { ensurePhotoThumbnail } from "../src/services/photoThumbnail"

test("Navigator 5.5 thumbnail: originals intact, concurrent requests deduplicated, reusable and smaller", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "navigator-thumbnail-"))
  const previous = process.env.UPLOAD_ROOT
  process.env.UPLOAD_ROOT = root
  try {
    const photo = path.join(root, "original.jpg")
    // Real pixel encoding; deterministic noise prevents unrealistic single-color compression.
    const width = 2200, height = 1500
    const pixels = Buffer.alloc(width * height * 3)
    let x = 123456789
    for (let i = 0; i < pixels.length; i++) {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5
      pixels[i] = x & 255
    }
    await sharp(pixels, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 90 }).toFile(photo)
    const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex")
    const before = hash(await readFile(photo))
    const copies = await Promise.all(Array.from({ length: 12 },
      () => ensurePhotoThumbnail(photo, 17, 88)))
    assert.equal(new Set(copies).size, 1, "same asset must reuse the same thumbnail path")
    const thumbPath = copies[0]
    const firstStat = await stat(thumbPath)
    const firstBytes = (await readFile(thumbPath)).length
    const originalBytes = (await stat(photo)).size
    assert.ok(firstBytes < originalBytes, "transferred bytes must decrease")
    const metadata = await sharp(thumbPath).metadata()
    assert.ok((metadata.width || 9999) <= 480 && (metadata.height || 9999) <= 480)
    assert.equal(metadata.format, "webp")
    const reused = await ensurePhotoThumbnail(photo, 17, 88)
    const secondStat = await stat(reused)
    assert.equal(reused, thumbPath)
    assert.equal(secondStat.mtimeMs, firstStat.mtimeMs, "repeated request must reuse existing thumbnail")
    assert.equal(hash(await readFile(photo)), before, "original bytes must remain unchanged")
    console.log(JSON.stringify({
      original_bytes: originalBytes,
      thumbnail_bytes: firstBytes,
      savings_percent: Number((100 * (1 - firstBytes / originalBytes)).toFixed(2)),
      parallel_requests: copies.length,
      distinct_thumbnail_paths: new Set(copies).size,
      reused_without_rewrite: secondStat.mtimeMs === firstStat.mtimeMs,
      original_hash_unchanged: true
    }))
  } finally {
    if (previous === undefined) delete process.env.UPLOAD_ROOT
    else process.env.UPLOAD_ROOT = previous
    await rm(root, { recursive: true, force: true })
  }
})
