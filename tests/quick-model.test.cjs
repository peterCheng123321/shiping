const { test } = require('node:test')
const assert = require('node:assert/strict')
const load = require('./load-source.cjs')

test('quick model selection keeps the other mode, credentials and edited profile consistent across restart', (t) => {
  const persisted = new Map()
  global.localStorage = {
    getItem: (key) => persisted.get(key) ?? null,
    setItem: (key, value) => persisted.set(key, value),
    removeItem: (key) => persisted.delete(key)
  }
  t.after(() => delete global.localStorage)
  const open = () => load('src/renderer/src/lib/store/settings.ts').useSettingsStore.getState
  const state = open()
  const original = state().screenshotProfileId
  assert.equal(original, state().conversationProfileId)
  state().setApiBaseURL('http://localhost:4567/v1')
  state().updateCredential({
    apiKey: 'fixture',
    apiHeaders: 'X-Route: fixture',
    disableThinking: true
  })
  state().setModel('first-model')
  state().setModeModel('screenshot', 'text-only', false)
  assert.equal(state().apiProfiles.length, 1)
  state().setModeModel('screenshot', 'second-model', true)
  const separate = state().screenshotProfileId
  const current = () => state().apiProfiles.find((p) => p.id === state().screenshotProfileId)
  assert.notEqual(separate, original)
  assert.equal(state().conversationProfileId, original)
  assert.equal(state().model, 'first-model')
  assert.equal(current().apiKey, 'fixture')
  assert.equal(current().apiHeaders, 'X-Route: fixture')
  assert.equal(current().disableThinking, true)
  state().setModeProfile('screenshot', original)
  state().setModeModel('screenshot', 'second-model', true)
  assert.equal(state().screenshotProfileId, separate)
  assert.equal(state().apiProfiles.length, 2)
  state().setActiveProfile(separate)
  state().setModeModel('screenshot', 'third-model')
  assert.equal(state().model, 'third-model')
  assert.equal(current().vision, undefined)
  const restarted = open()()
  assert.equal(restarted.model, 'third-model')
  assert.equal(restarted.apiProfiles.find((p) => p.id === original).model, 'first-model')
  assert.equal(restarted.modelByBaseURL['http://localhost:4567/v1'], 'third-model')
  state().setModeModel('conversation', 'text-only', false)
  state().setModeModel('screenshot', 'text-only')
  assert.equal(current().model, 'third-model', 'a saved text-only model stays disabled offline')
})
