// The SoftoChain tracking runtime (src/runtime/track.ts, built to built/track.js). It is served with
// ?v={modified time}, like a theme's own assets, so browsers and the CDN keep it for good.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const file = join('built', 'track.js')
let version: string | undefined

export function trackScriptUrl() {
  if (version === undefined || import.meta.env.DEV) {
    try {
      version = Math.floor(statSync(file).mtimeMs).toString(36)
    } catch {
      version = ''
    }
  }
  return `/shopnex/track.js${version ? `?v=${version}` : ''}`
}

export const readTrackScript = () => readFileSync(file)
