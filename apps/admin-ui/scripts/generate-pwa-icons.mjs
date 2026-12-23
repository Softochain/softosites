// Draws the installable admin's icons (public/pwa/*.png) from public/favicon.svg: the mark in the admin's ink on its
// light background. Run from apps/admin-ui after changing the logo: `node scripts/generate-pwa-icons.mjs`.
// "maskable" icons keep the mark inside the central safe zone, since launchers crop them to a circle or squircle.
import { readFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const here = (path) => fileURLToPath(new URL(path, import.meta.url))
const BACKGROUND = '#f9f9f8' // --background (light) in src/styles.css
const INK = '#0a0a0a'

// The favicon switches its stroke colour with the system theme; an icon has one look
const mark = readFileSync(here('../public/favicon.svg'), 'utf8')
  .replace(/<style>.*?<\/style>/s, '')
  .replace(/<path /g, `<path fill="none" stroke="${INK}" stroke-width="30" `)

async function icon(file, size, scale) {
  const inner = Math.round(size * scale)
  const logo = await sharp(Buffer.from(mark), { density: 72 * Math.ceil(inner / 500) * 2 })
    .resize(inner, inner)
    .png()
    .toBuffer()
  await sharp({ create: { width: size, height: size, channels: 4, background: BACKGROUND } })
    .composite([{ input: logo, gravity: 'center' }])
    .png({ compressionLevel: 9 })
    .toFile(here(`../public/pwa/${file}`))
  console.log(`public/pwa/${file}`)
}

mkdirSync(here('../public/pwa'), { recursive: true })
await icon('icon-192.png', 192, 0.8)
await icon('icon-512.png', 512, 0.8)
// The safe zone is a circle of 80% of the size; the mark's corners stay inside it at 60%
await icon('maskable-512.png', 512, 0.6)
await icon('apple-touch-icon.png', 180, 0.75)
