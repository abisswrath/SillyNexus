// Builds public/story-authoring/example-package.zip deterministically from
// example.story.json plus original, role-sized images with transparent sprites.
// Usage: node scripts/build-example-package.mjs [--check]
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { deflateRawSync, deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { ART_FRAMES } from '../src/core/artwork.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const kit = path.join(root, 'public', 'story-authoring')
const out = path.join(kit, 'example-package.zip')

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, tail])
}

// Original abstract art: a vertical gradient with a soft disc and horizon band.
const png = (hue, kind, [w, h] = ART_FRAMES.scene, cutout = false) => {
  const H = 240, W = Math.round(H * w / h), channels = cutout ? 4 : 3
  const raw = Buffer.alloc((W * channels + 1) * H)
  const hsl = (h, s, l) => {
    const a = s * Math.min(l, 1 - l)
    const f = (n) => {
      const k = (n + h / 30) % 12
      return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    }
    return [f(0), f(8), f(4)].map((v) => Math.round(v * 255))
  }
  for (let y = 0; y < H; y++) {
    const row = y * (W * channels + 1)
    raw[row] = 0
    for (let x = 0; x < W; x++) {
      const t = y / H
      let l = 0.2 + 0.4 * (kind === 'dark' ? 1 - t : t)
      const dx = x - W / 2
      const dy = y - H * 0.4
      const d = Math.sqrt(dx * dx + dy * dy)
      if (d < 38) l = Math.min(0.9, l + 0.35 * (1 - d / 38))
      if (kind === 'figure' && Math.abs(dx) < 26 && y > H * 0.45) l = 0.12
      const [r, g, b] = hsl((hue + t * 30) % 360, 0.55, l)
      const i = row + 1 + x * channels
      raw[i] = r
      raw[i + 1] = g
      raw[i + 2] = b
      if (cutout) raw[i + 3] = d < 38 || (Math.abs(dx) < 26 && y > H * 0.45 && y < H * 0.98) ? 255 : 0
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0)
  ihdr.writeUInt32BE(H, 4)
  ihdr[8] = 8
  ihdr[9] = cutout ? 6 : 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const IMAGES = {
  'images/cover.png': png(210, 'dark'),
  'images/characters/wren.png': png(30, 'figure', ART_FRAMES.portrait),
  'images/characters/odalys.png': png(350, 'figure', ART_FRAMES.portrait),
  'images/backgrounds/harbor-dusk.png': png(260, 'plain'),
  'images/backgrounds/lighthouse-interior.png': png(40, 'dark'),
  'images/foregrounds/odalys-stern.png': png(340, 'figure', [1, 1], true),
  'images/foregrounds/odalys-softened.png': png(10, 'figure', ART_FRAMES.scene, true),
}

const manifest = Buffer.from(readFileSync(path.join(kit, 'example.story.json'), 'utf8').replace(/\r\n/g, '\n'), 'utf8')
const files = { 'story.json': manifest, ...IMAGES }

const zip = () => {
  const locals = []
  const central = []
  let offset = 0
  for (const name of Object.keys(files).sort()) {
    const data = files[name]
    const deflated = deflateRawSync(data, { level: 9 })
    const useDeflate = deflated.length < data.length
    const body = useDeflate ? deflated : data
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(useDeflate ? 8 : 0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, body)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x0800, 8)
    cen.writeUInt16LE(useDeflate ? 8 : 0, 10)
    cen.writeUInt16LE(0, 12)
    cen.writeUInt16LE(0x0021, 14)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(body.length, 20)
    cen.writeUInt32LE(data.length, 24)
    cen.writeUInt16LE(nameBuf.length, 28)
    cen.writeUInt32LE(offset, 42)
    central.push(cen, nameBuf)
    offset += 30 + nameBuf.length + body.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const built = zip()
if (process.argv.includes('--check')) {
  if (!existsSync(out) || !readFileSync(out).equals(built)) {
    console.error('example-package.zip is out of date; run node scripts/build-example-package.mjs')
    process.exit(1)
  }
  console.log(`example-package.zip is up to date (${built.length} bytes, ${Object.keys(files).length} entries)`)
} else {
  writeFileSync(out, built)
  console.log(`wrote ${path.relative(root, out)} (${built.length} bytes, ${Object.keys(files).length} entries)`)
}
