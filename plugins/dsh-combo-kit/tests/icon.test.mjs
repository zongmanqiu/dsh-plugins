import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const icon = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'icon.svg'), 'utf8')

test('the icon follows the 36px transparent DSH artwork rules and has no background tile', () => {
  assert.match(icon, /<svg\b[^>]*\bwidth="36"[^>]*\bheight="36"[^>]*\bviewBox="0 0 36 36"/)
  assert.match(icon, /\bfill="none"/)
  assert.doesNotMatch(icon, /<rect[^>]*\b(?:x="0"[^>]*y="0"|width="36"|height="36")/i)
  assert.doesNotMatch(icon, /<(?:script|style|image|foreignObject|text)\b/i)
  assert.doesNotMatch(icon, /(?:xlink:)?href\s*=|url\(\s*['"]?(?:https?:|data:)/i)
  const ids = new Set([...icon.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]))
  const refs = [...icon.matchAll(/url\(#([^)]+)\)/g)].map(match => match[1])
  assert.ok(refs.length > 0, 'the icon keeps its gradient in-file')
  for (const ref of refs) assert.ok(ids.has(ref), `unresolved local reference: ${ref}`)
  assert.ok(Buffer.byteLength(icon) < 4096)
})
