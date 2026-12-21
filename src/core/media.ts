/** A conservative fallback for media whose dimensions or model-specific rules are unknown. */
const FALLBACK_TOKENS = 1_000

type Dimensions = { width: number; height: number }

/** Read only headers; never download remote media or decode image pixels. */
const dimensions = (data: Uint8Array): Dimensions | undefined => {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (bytes.length >= 10 && (bytes.toString("ascii", 0, 6) === "GIF87a" || bytes.toString("ascii", 0, 6) === "GIF89a")) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
  }
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const format = bytes.toString("ascii", 12, 16)
    if (format === "VP8X") return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
    if (format === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    if (format === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    }
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 0xff) return undefined
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (marker === undefined || marker === 0xda || marker === 0xd9) return undefined
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
    if (offset + 2 > bytes.length) return undefined
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) return undefined
    if (length >= 7 && [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) }
    }
    offset += length
  }
  return undefined
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? value as Record<string, unknown> : {}

/** Remote sources are not durable snapshots: credentials and expiry are not stored with them. */
export const hasRemoteMedia = (parts: readonly Record<string, unknown>[]): boolean => parts.some((part) => {
  if (part.type === "media") {
    const source = record(record(part.media).source)
    return source.type === "url" || source.type === "ref"
  }
  if (part.type !== "tool-result") return false
  const result = record(part.result)
  return result.type === "content" && Array.isArray(result.value) && result.value.some((value) => {
    const item = record(value)
    return item.type === "file" && typeof item.uri === "string" && item.uri.includes("://")
  })
})

// Most headers fit in the first 3 KiB. A larger second read supports JPEGs with metadata while
// bounding work for malformed files; never download remote media or decode all image bytes.
const dimensionsFrom = (value: unknown): Dimensions | undefined => {
  if (value instanceof Uint8Array) return dimensions(value.subarray(0, 3_072)) ?? dimensions(value.subarray(0, 98_304))
  if (typeof value !== "string") return undefined
  let start = 0
  if (value.startsWith("data:")) {
    start = value.indexOf(",") + 1
    if (!start || !value.slice(0, start).includes(";base64")) return undefined
  } else if (value.includes("://")) return undefined
  return dimensions(Buffer.from(value.slice(start, start + 4_096), "base64")) ??
    dimensions(Buffer.from(value.slice(start, start + 131_072), "base64"))
}

/** Estimate a user media part or an image file in a tool result. */
export const mediaTokens = (value: unknown, model?: string): number => {
  const item = record(value)
  const asset = item.type === "media" ? record(item.media) : item
  const source = record(asset.source)
  const mime = String(asset.mediaType ?? asset.mime ?? source.mediaType ?? "")
  if (item.type !== "media" && (item.type !== "file" || !mime.toLowerCase().startsWith("image/"))) return 0
  if (!/^(openai|azure)\/gpt-6(?:\.\d+)?-astra(?:$|[-#])/.test(model ?? "")) return FALLBACK_TOKENS
  if (mime && !mime.toLowerCase().startsWith("image/")) return FALLBACK_TOKENS
  const info = record(asset.info)
  const size = typeof info.width === "number" && typeof info.height === "number"
    ? { width: info.width, height: info.height } : dimensionsFrom(source.data ?? asset.uri)
  if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) return FALLBACK_TOKENS

  let { width, height } = size
  const metadata = record(item.providerMetadata)
  const detail = record(metadata.openai ?? metadata.azure).detail
  const maxDimension = detail === "low" ? 512 : 65_535
  const scale = Math.min(1, maxDimension / Math.max(width, height))
  width = Math.max(1, Math.floor(width * scale))
  height = Math.max(1, Math.floor(height * scale))
  let patches = Math.ceil(width / 32) * Math.ceil(height / 32)
  if (detail === "high" && patches > 2_500) {
    const shrink = Math.sqrt((32 ** 2 * 2_500) / (width * height))
    const adjusted = shrink * Math.min(
      Math.floor(width * shrink / 32) / (width * shrink / 32),
      Math.floor(height * shrink / 32) / (height * shrink / 32),
    )
    width = Math.max(1, Math.floor(width * adjusted))
    height = Math.max(1, Math.floor(height * adjusted))
    patches = Math.ceil(width / 32) * Math.ceil(height / 32)
  }
  return Math.ceil(patches * 1.2)
}
