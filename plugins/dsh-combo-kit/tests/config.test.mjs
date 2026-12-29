import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CONFIG,
  SOUND_OPTIONS,
  SOUND_VOLUME_RANGE,
  SOUND_FIELDS,
  GIT_FIELDS,
  readValue,
  validateUiPatch,
  extractGitConfig,
} from '../index.js'

test('defaults contain exactly the sound, volume, catalog region and eight git fields', () => {
  assert.deepEqual(SOUND_OPTIONS, ['off', 'soft', 'chime', 'bell', 'urgent'])
  assert.deepEqual(SOUND_VOLUME_RANGE, { min: 50, max: 200, default: 100 })
  assert.deepEqual(Object.keys(SOUND_FIELDS), [
    'notifySoundDone', 'notifySoundFailed', 'notifySoundAttention',
  ])
  assert.deepEqual(Object.keys(DEFAULT_CONFIG).sort(), [
    ...Object.keys(SOUND_FIELDS), 'notifyVolume', 'catalogRegion', ...GIT_FIELDS,
  ].sort())
  assert.equal(DEFAULT_CONFIG.notifySoundDone, 'chime')
  assert.equal(DEFAULT_CONFIG.notifySoundFailed, 'urgent')
  assert.equal(DEFAULT_CONFIG.notifySoundAttention, 'bell')
  assert.equal(DEFAULT_CONFIG.notifyVolume, 100)
  assert.equal(DEFAULT_CONFIG.catalogRegion, 'global')
  assert.equal(DEFAULT_CONFIG.autoSync, false)
  for (const key of ['enableAutoWidth', 'enableRestart', 'enableSessionDelete', 'enableNotify', 'enableGitSync']) {
    assert.equal(key in DEFAULT_CONFIG, false, key)
  }
})

test('UI patches accept only volume, sound choices and catalog region', () => {
  assert.deepEqual(validateUiPatch({ notifyVolume: 150, notifySoundDone: 'soft' }), {
    notifyVolume: 150,
    notifySoundDone: 'soft',
  })
  assert.deepEqual(validateUiPatch({ notifyVolume: 50 }), { notifyVolume: 50 })
  assert.deepEqual(validateUiPatch({ notifyVolume: 200 }), { notifyVolume: 200 })
  assert.deepEqual(validateUiPatch({ catalogRegion: 'china' }), { catalogRegion: 'china' })
  assert.deepEqual(validateUiPatch({ catalogRegion: 'global' }), {
    catalogRegion: 'global',
  })
  for (const value of [49, 201, 100.5, '100', null]) {
    assert.throws(() => validateUiPatch({ notifyVolume: value }), /notifyVolume/i)
  }
  for (const key of ['enableAutoWidth', 'enableRestart', 'enableSessionDelete', 'enableNotify', 'enableGitSync']) {
    assert.throws(() => validateUiPatch({ [key]: false }), /unsupported/i, key)
  }
  assert.throws(() => validateUiPatch({ autoSync: true }), /unsupported/i)
  assert.throws(() => validateUiPatch({ catalogRegion: 'https://example.com/plugins.json' }), /region/i)
  assert.throws(() => validateUiPatch({ catalogRegion: 'us' }), /region/i)
  assert.throws(() => validateUiPatch({ notifySoundFailed: 'explode' }), /sound/i)
  assert.throws(() => validateUiPatch(null), /object/i)
})

test('volatile references and plain values use the same reader', () => {
  const ref = { get: () => 150 }
  assert.equal(readValue(ref, 100), 150)
  assert.equal(readValue(undefined, 100), 100)
  assert.equal(readValue(null, 'chime'), 'chime')
})

test('git extraction keeps the original git fields and ignores UI fields', () => {
  const config = {
    ...DEFAULT_CONFIG,
    notifySoundDone: 'off',
    notifyVolume: 175,
    autoSync: true,
    everyDays: 3,
    repoUrl: 'https://example.invalid/private.git',
    syncSessions: true,
    snapshotKeep: 7,
    branch: 'backup',
  }
  assert.deepEqual(extractGitConfig(config), {
    autoSync: true,
    everyDays: 3,
    repoUrl: 'https://example.invalid/private.git',
    syncSettings: true,
    syncPluginConfigs: true,
    syncSessions: true,
    snapshotKeep: 7,
    branch: 'backup',
  })
})
