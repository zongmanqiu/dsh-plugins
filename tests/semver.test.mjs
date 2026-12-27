import test from 'node:test'
import assert from 'node:assert/strict'
import { compareSemver, selectHighestVersion } from '../scripts/lib/semver.mjs'

test('semver compares release lines numerically', () => {
  assert.ok(compareSemver('0.4.0-rc.1', '0.3.0-rc.5') > 0)
  assert.ok(compareSemver('0.10.0', '0.9.9') > 0)
  assert.equal(compareSemver('0.4.0', '0.4.0'), 0)
})

test('semver orders prereleases below the matching release', () => {
  assert.ok(compareSemver('0.4.0-rc.1', '0.4.0-alpha.3') > 0)
  assert.ok(compareSemver('0.4.0', '0.4.0-rc.1') > 0)
  assert.ok(compareSemver('0.4.0-rc.10', '0.4.0-rc.2') > 0)
  assert.ok(compareSemver('0.5.0-alpha.1', '0.4.0-rc.1') > 0)
  assert.ok(compareSemver('0.4.0-alpha.2', '0.4.0-alpha.10') < 0)
  assert.ok(compareSemver('0.4.0-beta', '0.4.0-alpha.99') > 0)
})

test('build metadata does not affect precedence', () => {
  assert.equal(compareSemver('0.4.0-rc.1+build.2', '0.4.0-rc.1+build.9'), 0)
})

test('highest published version includes prereleases and ignores invalid entries', () => {
  assert.equal(selectHighestVersion([
    '0.3.0-rc.5',
    '0.4.0-alpha.3',
    '0.4.0-rc.1',
    'not-a-version',
  ]), '0.4.0-rc.1')
  assert.equal(selectHighestVersion(['0.4.0-rc.1', '0.4.0']), '0.4.0')
  assert.equal(selectHighestVersion([]), null)
})
