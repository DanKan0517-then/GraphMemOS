// Turns dist-single/index.html into a page body for the claude.ai artifact host:
// drops the doctype/html/head/body wrappers and keeps title, metas, font links, styles and scripts.
import { readFileSync, writeFileSync } from 'node:fs'

const src = readFileSync('dist-single/index.html', 'utf8')
const head = src.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? ''
const body = src.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? ''
const keep = (re) => head.match(re) ?? []
const parts = [
  ...keep(/<title>[\s\S]*?<\/title>/gi),
  ...keep(/<meta(?![^>]*charset)[^>]*>/gi).filter((m) => !/name="viewport"/i.test(m)),
  ...keep(/<link[^>]*>/gi).filter((l) => /fonts\.(googleapis|gstatic)\.com/.test(l)),
  ...keep(/<style[^>]*>[\s\S]*?<\/style>/gi),
  body.trim(),
  ...keep(/<script[^>]*>[\s\S]*?<\/script>/gi),
]
writeFileSync('dist-single/artifact.html', parts.join('\n'))
console.log('artifact.html', (Buffer.byteLength(parts.join('\n')) / 1024).toFixed(0) + ' KB')
