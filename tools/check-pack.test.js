'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const checker = require('./check-pack')

const pkg = {
  name: '@hansolo72/node-red-activedirectory',
  version: '0.0.70',
  'node-red': {
    nodes: {
      'ms-ad-config': './nodes/config.js',
      'ms-ad-object-lookup': './nodes/ms-ad-object-lookup.js'
    }
  }
}

const required = [
  'README.md',
  'LICENSE',
  'NOTICE.md',
  'resources/hansolo-ad-editor.css',
  'resources/hansolo-ad-editor.js',
  'examples/01-ms-ad-object-lookup.json',
  'examples/02-ms-ad-authenticate-user.json',
  'examples/03-ms-ad-is-user-member-of.json',
  'examples/04-ms-ad-ldap-query.json',
  'examples/05-safe-write-actions.json',
  'examples/06-attribute-values-and-overrides.json',
  'examples/07-resolve-dn-values.json',
  'examples/08-read-edit-replace-list.json'
]

function manifest (extraFiles) {
  return {
    name: pkg.name,
    version: pkg.version,
    files: [
      'nodes/config.js',
      'nodes/ms-ad-object-lookup.js'
    ].concat(required, extraFiles || []).map(function (file) {
      return { path: 'package/' + file }
    })
  }
}

test('package preview accepts the required release files', function () {
  assert.deepEqual(checker.checkPack(manifest(), pkg), [])
})

test('package preview rejects a different name or version', function () {
  const renamed = manifest()
  renamed.name = 'other'
  renamed.version = '1.2.3'
  const errors = checker.checkPack(renamed, pkg)
  assert.match(errors.join('\n'), /package name/)
  assert.match(errors.join('\n'), /package version/)
})

test('package preview rejects a missing registered node, document, editor resource or example', function () {
  const incomplete = manifest()
  incomplete.files = incomplete.files.filter(function (file) {
    return !/config\.js$|README\.md$|LICENSE$|NOTICE\.md$|hansolo-ad-editor\.css$|01-ms-ad-object-lookup\.json$/.test(file.path)
  })
  const errors = checker.checkPack(incomplete, pkg)
  assert.match(errors.join('\n'), /registered node ms-ad-config is missing/)
  assert.match(errors.join('\n'), /README\.md/)
  assert.match(errors.join('\n'), /LICENSE/)
  assert.match(errors.join('\n'), /NOTICE\.md/)
  assert.match(errors.join('\n'), /hansolo-ad-editor\.css/)
  assert.match(errors.join('\n'), /01-ms-ad-object-lookup\.json/)
})

test('package preview rejects images and local test data', function () {
  const errors = checker.checkPack(manifest([
    'docs/images/ms-ad-object-lookup-flow.png',
    'nodes/icon.png',
    '.local-test/ad-test.json',
    'tools/local-test/smoke.cjs',
    'live-readonly-report.json',
    'hansolo72-node-red-activedirectory-0.0.70.tgz'
  ]), pkg)
  const text = errors.join('\n')
  assert.match(text, /docs\/images/)
  assert.match(text, /PNG file/)
  assert.match(text, /local test data[\s\S]*\.local-test\/ad-test\.json/)
  assert.match(text, /local test data[\s\S]*tools\/local-test\/smoke\.cjs/)
  assert.match(text, /local test data[\s\S]*live-readonly-report\.json/)
  assert.match(text, /local package archive/)
})

test('package checker rejects a required flow that is already missing from the checkout', function (t) {
  const tmpRoot = fs.realpathSync(os.tmpdir())
  const checkout = fs.mkdtempSync(path.join(tmpRoot, 'ad-pack-fixture-'))
  t.after(function () {
    const resolved = fs.realpathSync(checkout)
    assert.equal(path.dirname(resolved), tmpRoot, 'Only remove the isolated fixture directory')
    fs.rmSync(resolved, { recursive: true })
  })

  const missing = 'examples/03-ms-ad-is-user-member-of.json'
  const incomplete = manifest()
  incomplete.files = incomplete.files.filter(file => file.path !== 'package/' + missing)
  for (const file of incomplete.files) {
    const target = path.join(checkout, file.path.slice('package/'.length))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, '')
  }
  fs.writeFileSync(path.join(checkout, 'package.json'), JSON.stringify(pkg))
  const script = path.join(checkout, 'tools', 'check-pack.js')
  fs.mkdirSync(path.dirname(script))
  fs.copyFileSync(require.resolve('./check-pack'), script)
  assert.equal(fs.existsSync(path.join(checkout, missing)), false)

  const result = spawnSync(process.execPath, [script], {
    cwd: checkout,
    encoding: 'utf8',
    input: JSON.stringify([incomplete])
  })
  assert.equal(result.status, 1, result.stderr)
  assert.equal(result.stderr.trim(), 'required package file is missing: ' + missing)
})

for (const file of [
  '.local-history-backup/notes.txt',
  'nested/.local-history-backup/deep/notes.txt',
  'flows_cred.json',
  'nested/deep/flows_cred.json'
]) {
  test('package preview rejects local data at ' + file, function () {
    assert.deepEqual(checker.checkPack(manifest([file]), pkg), [
      'local test data must not be packed: ' + file
    ])
  })
}

test('package preview rejects both CI package checker files', function () {
  const files = ['tools/check-pack.js', 'tools/check-pack.test.js']
  assert.deepEqual(checker.checkPack(manifest(files), pkg), files.map(function (file) {
    return 'CI package checker file must not be packed: ' + file
  }))
})


test('package preview allows only the reviewed README screenshots', function () {
  const approved = ['docs/images/object-lookup-flow.png', 'docs/images/ldap-query-editor.png', 'docs/images/set-attribute-editor.png']
  assert.deepEqual(checker.checkPack(manifest(approved), pkg), [])
  for (const file of ['docs/images/private.png', 'nested/docs/images/object-lookup-flow.png', '.local-test/docs/images/ldap-query-editor.png']) {
    assert.ok(checker.checkPack(manifest([file]), pkg).length > 0, file)
  }
})
