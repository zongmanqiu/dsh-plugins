import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_CATALOG_URL,
  CATALOG_REGIONS,
  DEFAULT_CATALOG_REGION,
  validateCatalogRegion,
  sourceUrlForRegion,
  extractCategories,
  CATALOG_TTL_MS,
  validateSourceUrl,
  trimCatalog,
  normalizeInstallSpec,
  validateAction,
  classifyUpdate,
  cachePath,
  readCache,
  writeCacheAtomic,
} from '../catalog-core.js'

test('source URL only accepts credential-free HTTPS', () => {
  assert.equal(validateSourceUrl(undefined), DEFAULT_CATALOG_URL)
  assert.equal(validateSourceUrl(''), DEFAULT_CATALOG_URL)
  assert.equal(validateSourceUrl('https://example.com/plugins.json '), 'https://example.com/plugins.json')
  assert.throws(() => validateSourceUrl('http://example.com/plugins.json'))
  assert.throws(() => validateSourceUrl('https://user:pass@example.com/plugins.json'))
  assert.throws(() => validateSourceUrl('file:///C:/plugins.json'))
  assert.throws(() => validateSourceUrl('https://' + 'a'.repeat(3000) + '.com'))
})

test('catalog region maps only global and china to fixed URLs', () => {
  assert.equal(DEFAULT_CATALOG_REGION, 'global')
  assert.equal(validateCatalogRegion(undefined), 'global')
  assert.equal(validateCatalogRegion('china'), 'china')
  assert.throws(() => validateCatalogRegion('https://example.com/plugins.json'), /region/i)
  assert.equal(sourceUrlForRegion('global'), CATALOG_REGIONS.global)
  assert.equal(sourceUrlForRegion('china'), CATALOG_REGIONS.china)
  assert.match(CATALOG_REGIONS.global, /^https:\/\/awesome-dsh-plugin\.com\//)
  assert.match(CATALOG_REGIONS.china, /^https:\/\//)
})

test('trimCatalog keeps only whitelisted fields and drops non-objects', () => {
  const rows = [
    {
      name: 'dsh-combo-kit',
      owner: 'zongmanqiu',
      description: { zh: '综合增强', en: 'Combo' },
      install: 'dsh plugin --profile web add -w "https://example.com/a.tgz"',
      added: '2026-12-28',
      secretField: 'must-not-appear',
      stars: 12,
    },
    null,
    'junk',
    { owner: 'only-owner' },
  ]
  const out = trimCatalog(rows)
  assert.equal(out.length, 1)
  assert.equal(out[0].name, 'dsh-combo-kit')
  assert.equal(out[0].description.zh, '综合增强')
  assert.equal(out[0].spec, 'https://example.com/a.tgz')
  assert.equal(out[0].added, '2026-12-28')
  assert.equal(Object.hasOwn(out[0], 'secretField'), false)
  assert.equal(trimCatalog({ plugins: rows }).length, 1)
})

test('extractCategories keeps official zh labels', () => {
  const merged = extractCategories({ categories: { ui: { zh: '界面增强', en: 'UI' }, docs: { en: 'Docs' }, bad: 7 } })
  assert.equal(merged.ui, '界面增强')
  assert.equal(merged.docs, 'Docs')
  assert.equal(merged.agi, 'AGI 架构探索')
  assert.equal(extractCategories([{ name: 'a' }]).ui, 'UI 增强')
})

test('normalizeInstallSpec extracts safe specs and rejects shell syntax', () => {
  assert.equal(
    normalizeInstallSpec('dsh plugin --profile web add -w "https://example.com/a-1.0.0.tgz"'),
    'https://example.com/a-1.0.0.tgz',
  )
  assert.equal(
    normalizeInstallSpec('dsh plugin --profile web add @scope/pkg@1.2.3'),
    '@scope/pkg@1.2.3',
  )
  assert.equal(normalizeInstallSpec('github:owner/repo#abcdef123456'), 'github:owner/repo#abcdef123456')
  assert.equal(normalizeInstallSpec('dsh plugin add pkg; rm -rf /'), null)
  assert.equal(normalizeInstallSpec('pkg && whoami'), null)
  assert.equal(normalizeInstallSpec('file:C:/secret'), null)
  assert.equal(normalizeInstallSpec(''), null)
})

test('validateAction enforces action and parameter whitelist', () => {
  assert.deepEqual(
    validateAction({ action: 'install', spec: 'dsh plugin add @scope/pkg@1.0.0' }),
    { action: 'install', spec: '@scope/pkg@1.0.0' },
  )
  assert.deepEqual(
    validateAction({ action: 'enable', name: 'dsh-combo-kit', enabled: true }),
    { action: 'enable', name: 'dsh-combo-kit', enabled: true },
  )
  assert.throws(() => validateAction({ action: 'exec', command: 'whoami' }))
  assert.throws(() => validateAction({ action: 'install', spec: 'pkg; curl evil' }))
  assert.throws(() => validateAction({ action: 'uninstall', name: '../escape' }))
})

test('classifyUpdate marks link/git/unversioned rows as manual', () => {
  assert.equal(classifyUpdate({ source: 'link:/dev/pkg', version: '1.0.0', latest: '2.0.0' }).status, 'manual')
  assert.equal(classifyUpdate({ source: 'github:owner/repo', version: '0.3.0', latest: '0.4.0' }).status, 'manual')
  assert.equal(classifyUpdate({ update: 'git', version: '0.3.0', latest: '0.4.0' }).status, 'manual')
  assert.equal(classifyUpdate({ update: 'registry', version: '1.0.0' }).status, 'manual')
  assert.equal(classifyUpdate({ update: 'registry', version: '1.0.0', latest: '1.0.0' }).status, 'current')
  assert.deepEqual(
    classifyUpdate({ update: 'registry', version: '1.0.0', latest: '1.1.0' }),
    { status: 'updatable', version: '1.0.0', latest: '1.1.0' },
  )
})

test('cache path, atomic write and read', () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-cache-'))
  try {
    const file = cachePath(home)
    assert.equal(readCache(file), null)
    const record = { at: Date.now(), source: 'https://example.com/plugins.json', stale: false, rows: [{ name: 'a' }] }
    writeCacheAtomic(file, record)
    assert.deepEqual(readCache(file), record)
    writeCacheAtomic(file, { ...record, stale: true })
    assert.equal(readCache(file).stale, true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
  assert.equal(CATALOG_TTL_MS, 6 * 60 * 60 * 1000)
})
