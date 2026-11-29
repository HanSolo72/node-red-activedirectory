'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { validateRelease, verifyBytes, requireUnusedVersion } = require('./release.cjs')
const pkg = { name: '@hansolo72/node-red-activedirectory', version: '1.2.3', publishConfig: { access: 'public' }, repository: { url: 'git+https://github.com/HanSolo72/node-red-activedirectory.git' } }
const lock = { version: '1.2.3', packages: { '': { version: '1.2.3' } } }
test('release gate accepts matching stable tag and rejects mismatched tags or metadata', () => {
  assert.doesNotThrow(() => validateRelease(pkg, 'v1.2.3', lock))
  for (const tag of ['1.2.3', 'v1.2.4', 'v1.2.3; echo bad', undefined]) assert.throws(() => validateRelease(pkg, tag, lock))
  for (const change of [{ name: 'other' }, { version: '1.2.3-beta.1' }, { version: '01.2.3' }, { private: true }, { publishConfig: { access: 'restricted' } }, { repository: { url: 'other' } }]) assert.throws(() => validateRelease({ ...pkg, ...change }, 'v1.2.3', lock))
  assert.throws(() => validateRelease(pkg, 'v1.2.3', { ...lock, version: '1.2.2' }))
  assert.throws(() => validateRelease(pkg, 'v1.2.3', { ...lock, packages: {} }))
})
test('archive digest detects tampering and a substituted build artifact', () => {
  const bytes = Buffer.from('fixture archive')
  const manifest = { integrity: 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64') }
  const expected = crypto.createHash('sha256').update(bytes).digest('hex')
  assert.equal(verifyBytes(bytes, manifest, expected), expected)
  assert.throws(() => verifyBytes(Buffer.from('different'), manifest, expected))
  assert.throws(() => verifyBytes(bytes, manifest, '0'.repeat(64)))
})
test('availability gate fails closed on existing versions and registry errors', async t => {
  const original = global.fetch
  t.after(() => { global.fetch = original })
  global.fetch = async () => ({ status: 404, ok: false })
  await requireUnusedVersion(pkg)
  for (const status of [200, 401, 403, 429, 500]) {
    global.fetch = async () => ({ status, ok: status === 200 })
    await assert.rejects(requireUnusedVersion(pkg))
  }
})
