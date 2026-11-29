'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const helper = require('node-red-node-test-helper')
const adClient = require('../nodes/ad-client')

// The actual Node-RED Node/Flow machinery dispatches these messages. Storage
// is in memory, the config is a fixture, and directory access is forbidden.
test('real Node-RED dispatch handles missing msg.ad in all three write nodes', { timeout: 10000 }, async t => {
  helper.init(require.resolve('node-red'))
  const connection = t.mock.method(adClient, 'createClient', async () => {
    throw new Error('Unexpected directory access in missing-input regression')
  })
  const names = ['ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute']
  function registerConfig (RED) {
    RED.nodes.registerType('test-ms-ad-config', function (config) {
      RED.nodes.createNode(this, config)
    })
  }
  const flow = [{ id: 'test-flow', type: 'tab', label: 'Missing input regression' }, { id: 'config', type: 'test-ms-ad-config' }]
  for (const name of names) {
    flow.push({ id: 'write-' + name, z: 'test-flow', type: name, configName: 'config', dryRun: true, attribute: 'displayName', wires: [[], [name + '-result']] })
    flow.push({ id: name + '-result', z: 'test-flow', type: 'helper' })
  }
  try {
    await helper.load([registerConfig, ...names.map(name => require('../nodes/' + name))], flow)
    for (const name of names) {
      for (const input of [{ payload: 'test' }, { payload: 'test', ad: null }]) {
        const output = once(helper.getNode(name + '-result'), 'input', { signal: AbortSignal.timeout(2000) })
        helper.getNode('write-' + name).receive(input)
        const [msg] = await output
        assert.equal(msg.payload.success, false)
        assert.equal(msg.payload.error.code, 'MISSING_INPUT')
        assert.equal(msg.payload.dryRun, true)
      }
    }
    assert.equal(connection.mock.callCount(), 0)
  } finally {
    await helper.unload()
  }
})

test('real Node-RED nodes use standard paths until custom paths are explicitly enabled', { timeout: 10000 }, async t => {
  helper.init(require.resolve('node-red'))
  const connection = t.mock.method(adClient, 'createClient', async () => {
    throw new Error('Directory access intentionally blocked after input resolution')
  })
  const names = ['ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute', 'ms-ad-is-user-member-of', 'ms-ad-authenticate-user', 'ms-ad-object-lookup', 'ms-ad-ldap-query']
  function registerConfig (RED) {
    RED.nodes.registerType('test-path-config', function (config) { RED.nodes.createNode(this, config) })
  }
  const propertyKeys = { userProperty: 'user', groupProperty: 'group', valueProperty: 'value', usernameProperty: 'username', passwordProperty: 'password', searchValueProperty: 'searchValue', queryProperty: 'query' }
  const paths = prefix => Object.fromEntries(Object.entries(propertyKeys).map(([key, value]) => [key, prefix + '.' + value]))
  const inputs = { user: 'alice', group: 'staff', value: 'Updated', username: 'alice@example.invalid', password: 'test-secret', searchValue: 'alice', query: '(objectClass=user)' }
  const scenarios = [
    { id: 'default', config: paths('old'), msg: { ad: inputs } },
    { id: 'custom', config: { customInputPaths: true, ...paths('msg.payload[0]'), outputProperty: ' msg.result.data ' }, msg: { payload: [inputs] }, customOutput: true },
    { id: 'empty', config: { customInputPaths: true, ...Object.fromEntries(Object.keys(propertyKeys).map(key => [key, '  '])), outputProperty: '  ' }, msg: { ad: inputs } },
    { id: 'inactive', config: { customInputPaths: false, ...paths('request') }, msg: { request: inputs }, missing: true },
    { id: 'independent-output', config: { customInputPaths: false, ...paths('invalid['), outputProperty: 'result.data' }, msg: { ad: inputs, payload: 'Keep original content' }, customOutput: true }
  ]
  const missingCodes = { 'ms-ad-authenticate-user': 'MISSING_CREDENTIALS', 'ms-ad-object-lookup': 'MISSING_SEARCH_VALUE', 'ms-ad-ldap-query': 'MISSING_QUERY' }
  const flow = [{ id: 'test-path-flow', type: 'tab' }, { id: 'config', type: 'test-path-config' }]
  for (const name of names) {
    for (const scenario of scenarios) {
      const id = name + '-' + scenario.id
      const wires = ['ms-ad-object-lookup', 'ms-ad-ldap-query'].includes(name) ? [[id + '-result']] : [[], [id + '-result']]
      flow.push({ id, z: 'test-path-flow', type: name, configName: 'config', dryRun: true, attribute: 'displayName', ...scenario.config, wires })
      flow.push({ id: id + '-result', z: 'test-path-flow', type: 'helper' })
    }
  }
  try {
    await helper.load([registerConfig, ...names.map(name => require('../nodes/' + name))], flow)
    for (const name of names) {
      for (const scenario of scenarios) {
        const id = name + '-' + scenario.id
        const before = connection.mock.callCount()
        const output = once(helper.getNode(id + '-result'), 'input', { signal: AbortSignal.timeout(2000) })
        helper.getNode(id).receive(structuredClone(scenario.msg))
        const [msg] = await output
        const result = scenario.customOutput ? msg.result.data : msg.payload
        assert.equal(result.success, false, id)
        assert.equal(result.error.code, scenario.missing ? (missingCodes[name] || 'MISSING_INPUT') : 'LDAP_ERROR', id)
        if (scenario.id === 'independent-output') assert.equal(msg.payload, 'Keep original content', id)
        if (scenario.id === 'custom') {
          assert.equal(msg.payload[0].user, 'alice', id)
          if (name === 'ms-ad-authenticate-user') assert.equal(msg.payload[0].password, undefined, id + ' must remove the active custom password')
        }
        assert.equal(msg.ad && msg.ad.password, undefined, id + ' must remove standard passwords')
        assert.equal(connection.mock.callCount() - before, scenario.missing ? 0 : 1, id)
      }
    }
  } finally {
    await helper.unload()
  }
})
