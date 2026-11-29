'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const examplesDir = path.join(__dirname, '..', 'examples')

function readExamples () {
  return fs.readdirSync(examplesDir)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => ({
      name,
      flow: JSON.parse(fs.readFileSync(path.join(examplesDir, name), 'utf8'))
    }))
}

test('packaged example flows are valid JSON arrays with comments', () => {
  const examples = readExamples()
  assert.equal(examples.length, 8)

  for (const example of examples) {
    assert.ok(Array.isArray(example.flow), `${example.name} must contain a flow array`)
    assert.ok(example.flow.length > 0, `${example.name} must not be empty`)
    assert.ok(example.flow.some(node => node.type === 'comment'), `${example.name} must contain a comment node`)
  }
})

test('example AD nodes reference a local configuration node without embedded credentials', () => {
  for (const example of readExamples()) {
    const configs = new Map(example.flow
      .filter(node => node.type === 'ms-ad-config')
      .map(node => [node.id, node]))

    assert.ok(configs.size >= 1, `${example.name} must contain an AD config node`)

    for (const config of configs.values()) {
      assert.equal(Object.hasOwn(config, 'username'), false, `${example.name} must not embed a bind username`)
      assert.equal(Object.hasOwn(config, 'password'), false, `${example.name} must not embed a bind password`)
    }

    for (const node of example.flow.filter(node => Object.hasOwn(node, 'configName'))) {
      assert.ok(configs.has(node.configName), `${example.name}: ${node.type} references an unknown AD config node`)
    }
  }
})

test('safe write examples keep dry run enabled', () => {
  const safeWrite = readExamples().find(example => example.name === '05-safe-write-actions.json')
  assert.ok(safeWrite)

  const writeTypes = new Set(['ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute'])
  const writeNodes = safeWrite.flow.filter(node => writeTypes.has(node.type))

  assert.equal(writeNodes.length, 3)
  for (const node of writeNodes) {
    assert.equal(node.dryRun, true, `${node.type} must keep dryRun enabled`)
  }
})


test('example Inject nodes use readable nested msg properties instead of a combined ad JSON object', () => {
  for (const example of readExamples()) {
    for (const inject of example.flow.filter(node => node.type === 'inject')) {
      assert.ok(Array.isArray(inject.props), `${example.name}: Inject node must contain props`)
      assert.equal(inject.props.some(prop => prop.p === 'ad'), false, `${example.name}: Inject node must not set the whole msg.ad object`)
    }
  }
})

test('example AD nodes leave name empty so Node-RED can use localized default labels', () => {
  const adTypes = new Set(['ms-ad-object-lookup', 'ms-ad-authenticate-user', 'ms-ad-is-user-member-of', 'ms-ad-ldap-query', 'ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute'])

  for (const example of readExamples()) {
    for (const node of example.flow.filter(node => adTypes.has(node.type))) {
      assert.equal(node.name || '', '', `${example.name}: ${node.type} should use its localized default label`)
    }
  }
})


test('examples use only the canonical configurable input property names', () => {
  const combined = readExamples().map(example => JSON.stringify(example.flow)).join('\n')

  assert.doesNotMatch(combined, /memberProperty|memberSearchField|scopeProperty|attributesProperty|baseDNProperty/)

  const membership = readExamples().find(example => example.name === '03-ms-ad-is-user-member-of.json')
  const membershipNode = membership.flow.find(node => node.type === 'ms-ad-is-user-member-of')
  assert.equal(membershipNode.customInputPaths, false)
  assert.equal(membershipNode.userProperty, undefined)
  assert.equal(membershipNode.groupProperty, undefined)

  const safeWrite = readExamples().find(example => example.name === '05-safe-write-actions.json')
  const groupAction = safeWrite.flow.find(node => node.type === 'ms-ad-group-membership-action')
  assert.equal(groupAction.customInputPaths, false)
  assert.equal(groupAction.userProperty, undefined)
  assert.equal(groupAction.groupProperty, undefined)

  const ldap = readExamples().find(example => example.name === '04-ms-ad-ldap-query.json')
  const ldapNode = ldap.flow.find(node => node.type === 'ms-ad-ldap-query')
  assert.equal(ldapNode.queryProperty, undefined)
  assert.equal(ldapNode.customInputPaths, false)
  assert.equal(Object.hasOwn(ldapNode, 'scopeProperty'), false)
  assert.equal(Object.hasOwn(ldapNode, 'attributesProperty'), false)
})

test('all examples have valid wiring, current connections and only manual dry-run write entry points', () => {
  const allIds = new Set()
  for (const { name, flow } of readExamples()) {
    const ids = new Set(flow.map(n => n.id))
    assert.equal(ids.size, flow.length)
    for (const n of flow) {
      assert.ok(!allIds.has(n.id), name + ': duplicate ID across examples'); allIds.add(n.id)
      for (const wire of (n.wires || []).flat()) assert.ok(ids.has(wire), name + ': broken wire')
      if (n.type === 'ms-ad-config') {
        assert.equal(n.protocol, 'ldaps'); assert.equal(n.host, 'dc.example.com'); assert.equal(n.url, undefined)
      }
      if (n.type === 'inject') {
        assert.equal(n.once, false); assert.equal(n.repeat, ''); assert.equal(n.crontab, '')
        if (flow.some(n => ['ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute'].includes(n.type))) {
          assert.ok(n.props.some(p => p.p === 'ad.dryRun' && p.v === 'true' && p.vt === 'bool'))
        }
      }
      if (['ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute'].includes(n.type)) {
        assert.equal(n.dryRun, true); assert.equal(n.wires.length, 2)
        assert.ok(n.wires.every(w => w.length > 0))
      }
      if (n.type === 'function') {
        assert.equal(n.initialize, ''); assert.equal(n.finalize, '')
        assert.doesNotMatch(n.func, /dryRun\s*=\s*false/)
        new Function('msg', n.func) // syntax check of shipped code
      }
    }
  }
})

function exampleFunction (file, name, msg) {
  const flow = readExamples().find(e => e.name === file).flow
  const fn = flow.find(n => n.type === 'function' && n.name === name)
  assert.ok(fn)
  return new Function('msg', fn.func)(structuredClone(msg))
}

test('read/edit/replace example preserves lists, handles scalars/absence and stops on failed lookups', () => {
  const run = (raw, mode, value) => exampleFunction('08-read-edit-replace-list.json', 'Build full replacement list', {
    ad: {}, lookup: { success: true, count: 1, object: { dn: 'CN=Example,DC=example,DC=com', otherTelephone: raw } }, editMode: mode, editValue: value
  })
  assert.deepEqual(run(['a', 'b'], 'add', 'c')[0].ad.value, ['a', 'b', 'c'])
  assert.deepEqual(run(['a', 'b'], 'add', 'a')[0].ad.value, ['a', 'b'])
  assert.deepEqual(run(['a', 'b'], 'remove', 'a')[0].ad.value, ['b'])
  assert.deepEqual(run('a', 'remove', 'a')[0].ad.value, [])
  assert.deepEqual(run(undefined, 'add', 'a')[0].ad.value, ['a'])
  assert.equal(run(['a'], 'add', 'b')[0].ad.dryRun, true)
  assert.equal(run([42], 'add', 'b')[0], null)
  assert.equal(exampleFunction('08-read-edit-replace-list.json', 'Build full replacement list', { ad: {}, lookup: { success: false } })[0], null)
})

test('DN examples guard resolution and build dn/multiDn array or newline values', () => {
  const file = '07-resolve-dn-values.json', first = 'CN=One,DC=example,DC=com', second = 'CN=Two,DC=example,DC=com'
  const input = { ad: {}, lookup: { success: true, count: 1, object: { dn: first } } }
  const manager = exampleFunction(file, 'Use resolved manager DN', input)[0]
  assert.equal(manager.ad.valueType, 'dn'); assert.equal(manager.ad.value, first); assert.equal(manager.ad.dryRun, true)
  const next = exampleFunction(file, 'Save first DN; resolve second', input)[0]
  next.lookup.object.dn = second
  const array = exampleFunction(file, 'Use resolved DN array', next)[0]
  assert.equal(array.ad.valueType, 'multiDn'); assert.deepEqual(array.ad.value, [first, second])
  next.dnFormat = 'lines'
  assert.equal(exampleFunction(file, 'Use resolved DN array', next)[0].ad.value, first + '\n' + second)
  for (const name of ['Use resolved manager DN', 'Save first DN; resolve second', 'Use resolved DN array']) {
    assert.equal(exampleFunction(file, name, { ad: {}, lookup: { success: true, count: 2 } })[0], null)
  }
})

test('new example result handlers separate changed/no-op/error outcomes', () => {
  for (const file of ['06-attribute-values-and-overrides.json', '07-resolve-dn-values.json', '08-read-edit-replace-list.json']) {
    const run = msg => exampleFunction(file, 'Inspect result and msg.error', msg)
    assert.ok(run({ ad: { result: { success: true, dryRun: true, changed: true, alreadyInDesiredState: false } } })[0])
    assert.ok(run({ ad: { result: { success: true, changed: false, alreadyInDesiredState: true } } })[1])
    assert.deepEqual(run({ ad: {}, error: { message: 'Test error' } })[2].payload.error, { message: 'Test error' })
  }
})
