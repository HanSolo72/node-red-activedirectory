'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire, wrap } = require('node:module')
const { Attribute, Change } = require('ldapts')
const nodeRedUtil = require('@node-red/util').util

const USER_DN = 'CN=Alice,OU=People,DC=example,DC=test'
const GROUP_DN = 'CN=Staff,OU=Groups,DC=example,DC=test'
const BASE_DN = 'DC=example,DC=test'
const DC_A = 'ldaps://dc-a.example.test'
const DC_B = 'ldaps://dc-b.example.test'
const user = {
  dn: USER_DN,
  objectClass: ['person', 'user'],
  sAMAccountName: 'alice',
  userPrincipalName: 'alice@example.test',
  displayName: 'Alice',
  userAccountControl: '66080',
  lockoutTime: '133333333333333337'
}
const group = { dn: GROUP_DN, objectClass: ['group'], sAMAccountName: 'staff', cn: 'Staff' }

function loadNode (name, dependencies) {
  const filename = path.join(__dirname, '..', 'nodes', name + '.js')
  const localRequire = createRequire(filename)
  const module = { exports: {} }
  const requireDependency = request => Object.prototype.hasOwnProperty.call(dependencies, request)
    ? dependencies[request]
    : localRequire(request)
  vm.runInThisContext(wrap(fs.readFileSync(filename, 'utf8')), { filename })(
    module.exports, requireDependency, module, filename, path.dirname(filename)
  )
  return module.exports
}

// Run the real node, input/write helpers, LDAP result classification, Change /
// Attribute creation and bind/modify retry policy. Only Node-RED hosting, DNS
// discovery and the LDAP transport are doubles; no directory is contacted.
function createHarness (name, config = {}, responses = [[user]], behavior = {}) {
  const pending = responses.slice()
  const calls = { clients: [], searches: [], modifies: [], errors: [], outputs: [], unexpected: [] }
  class Client {
    constructor (options) {
      this.call = { url: options.url, phase: pending.length ? 'read' : 'write', unbound: false }
      calls.clients.push(this.call)
    }

    async bind () {
      if (behavior.bind) await behavior.bind(this.call)
    }

    async search (baseDN, options) {
      calls.searches.push({ baseDN, ...options, filter: String(options.filter) })
      if (!pending.length) {
        calls.unexpected.push('Unexpected LDAP search')
        throw new Error('Unexpected LDAP search')
      }
      const response = pending.shift()
      if (response instanceof Error) throw response
      return { searchEntries: structuredClone(response) }
    }

    async modify (dn, changes) {
      calls.modifies.push({ url: this.call.url, dn, changes })
      if (behavior.modify) await behavior.modify()
    }

    async unbind () {
      this.call.unbound = true
    }
  }
  const dependencies = {
    ldapts: { Client, Attribute, Change },
    './server-discovery': { getCandidateConfigs: async () => [{ url: DC_A }, { url: DC_B }] }
  }
  const client = loadNode('ad-client', { ...dependencies, './base-dn': loadNode('base-dn', dependencies) })
  const utils = loadNode('ad-utils', { './ad-client': client })
  let Constructor
  const RED = {
    nodes: {
      getNode: () => ({ url: 'ldaps://example.test', baseDN: BASE_DN, credentials: { username: 'reader@example.test', password: 'test-only-bind-secret' } }),
      registerType: (type, ctor) => { Constructor = ctor },
      createNode: node => {
        node.status = () => {}
        node.on = (event, callback) => { node[event] = callback }
        node.error = (text, msg) => calls.errors.push(structuredClone(msg))
        node.send = output => calls.outputs.push(structuredClone(output))
      }
    },
    util: nodeRedUtil
  }
  loadNode(name, {
    './ad-client': client,
    './ad-utils': utils,
    './write-utils': loadNode('write-utils', { './ad-utils': utils })
  })(RED)
  const node = new Constructor({ configName: 'test', ...config })
  return {
    calls,
    async run (ad = {}, extra = {}) {
      const msg = {
        _msgid: 'write-test',
        ad: { user: 'alice', group: 'staff', value: 'Updated', password: 'test-only-secret', credentials: { password: 'test-only-secret' }, ...ad },
        password: 'test-only-secret',
        payload: { password: 'test-only-secret', credentials: { password: 'test-only-secret' } },
        credentials: { password: 'test-only-secret' },
        req: { body: { password: 'test-only-secret', pass: 'test-only-secret', credentials: { password: 'test-only-secret' }, keep: 'public' } },
        tlsOptions: { rejectUnauthorized: true },
        ...extra
      }
      await node.input(msg)
      assert.deepEqual(calls.unexpected, [])
      assert.equal(calls.outputs.length, 1)
      assert.ok(calls.clients.every(call => call.unbound), 'all LDAP connections must close')
      const result = nodeRedUtil.getMessageProperty(msg, config.outputProperty || 'payload')
      assert.equal(calls.outputs[0][result.success ? 1 : 0], null)
      assert.equal(calls.outputs[0][result.success ? 0 : 1]._msgid, 'write-test')
      for (const snapshot of [msg, ...calls.errors, ...calls.outputs[0].filter(Boolean)]) {
        assert.doesNotMatch(JSON.stringify(snapshot), /test-only-secret|test-only-bind-secret/)
        assert.equal(snapshot.tlsOptions, undefined)
        assert.equal(snapshot.req.body.keep, 'public')
      }
      if (result.success) assert.equal(calls.errors.length, 0)
      return result
    }
  }
}

function assertModify (calls, dn, expected) {
  assert.equal(calls.modifies.length, 1)
  assert.equal(calls.modifies[0].dn, dn)
  assert.ok(calls.modifies[0].changes.every(change => change instanceof Change && change.modification instanceof Attribute))
  assert.deepEqual(calls.modifies[0].changes.map(change => ({
    operation: change.operation,
    attribute: change.modification.type,
    values: change.modification.values
  })), expected)
}

function assertFailure (result, calls, code) {
  assert.equal(result.success, false)
  assert.equal(result.error.code, code)
  assert.equal(result.error.operation, result.operation)
  assert.equal(calls.modifies.length, 0)
}

const modes = [
  { label: 'defaults to dry-run', config: {}, input: {}, dryRun: true },
  { label: 'writes when configured', config: { dryRun: false }, input: {}, dryRun: false },
  { label: 'message can force dry-run', config: { dryRun: false }, input: { dryRun: 'true' }, dryRun: true },
  { label: 'message can explicitly enable writes', config: { dryRun: true }, input: { dryRun: 'false' }, dryRun: false }
]

const accountCases = [
  { action: 'disable', operation: 'disableUser', attribute: 'userAccountControl', before: 66080, after: 66082 },
  { action: 'enable', operation: 'enableUser', attribute: 'userAccountControl', before: 66082, after: 66080 },
  { action: 'unlock', operation: 'unlockUser', attribute: 'lockoutTime', before: '133333333333333337', after: '0' }
]

for (const scenario of accountCases) {
  for (const mode of modes) {
    test('account ' + scenario.action + ' ' + mode.label, async () => {
      const harness = createHarness('ms-ad-user-account-action', { action: scenario.action, ...mode.config }, [[{ ...user, [scenario.attribute]: String(scenario.before) }]])
      const result = await harness.run(mode.input)
      assert.equal(result.success, true)
      assert.equal(result.operation, scenario.operation)
      assert.equal(result.dryRun, mode.dryRun)
      assert.equal(result.changed, true)
      assert.equal(result.alreadyInDesiredState, false)
      assert.equal(result.target.dn, USER_DN)
      assert.deepEqual(result.changes, { [scenario.attribute]: { old: scenario.before, new: scenario.after } })
      assert.ok(harness.calls.searches[0].attributes.includes(scenario.attribute))
      if (mode.dryRun) assert.equal(harness.calls.modifies.length, 0)
      else assertModify(harness.calls, USER_DN, [{ operation: 'replace', attribute: scenario.attribute, values: [String(scenario.after)] }])
    })
  }

  test('account ' + scenario.action + ' skips an already satisfied state', async () => {
    const harness = createHarness('ms-ad-user-account-action', { action: scenario.action, dryRun: false }, [[{ ...user, [scenario.attribute]: String(scenario.after) }]])
    const result = await harness.run()
    assert.equal(result.success, true)
    assert.equal(result.changed, false)
    assert.equal(result.alreadyInDesiredState, true)
    assert.deepEqual(result.changes, {})
    assert.equal(harness.calls.modifies.length, 0)
  })

  test('account ' + scenario.action + ' refuses a missing required attribute', async () => {
    const entry = { ...user }
    delete entry[scenario.attribute]
    const harness = createHarness('ms-ad-user-account-action', { action: scenario.action, dryRun: false }, [[entry]])
    assertFailure(await harness.run(), harness.calls, scenario.action === 'unlock' ? 'LOCKOUT_TIME_UNAVAILABLE' : 'USER_ACCOUNT_CONTROL_UNAVAILABLE')
  })
}

test('account action message override preserves unrelated account-control bits', async () => {
  const harness = createHarness('ms-ad-user-account-action', { action: 'unlock', dryRun: false })
  const result = await harness.run({ action: 'disable' })
  assert.equal(result.operation, 'disableUser')
  assertModify(harness.calls, USER_DN, [{ operation: 'replace', attribute: 'userAccountControl', values: ['66082'] }])
})

for (const desiredState of ['present', 'absent']) {
  const shouldBeMember = desiredState === 'present'
  for (const mode of modes) {
    test('membership ' + desiredState + ' ' + mode.label, async () => {
      const harness = createHarness('ms-ad-group-membership-action', { desiredState, ...mode.config }, [[user], [group], shouldBeMember ? [] : [group]])
      const result = await harness.run(mode.input)
      assert.equal(result.success, true)
      assert.equal(result.operation, shouldBeMember ? 'ensureMemberPresent' : 'ensureMemberAbsent')
      assert.equal(result.dryRun, mode.dryRun)
      assert.equal(result.changed, true)
      assert.equal(result.alreadyInDesiredState, false)
      assert.equal(result.desiredState, desiredState)
      assert.equal(result.member.dn, USER_DN)
      assert.equal(result.group.dn, GROUP_DN)
      assert.equal(result.directMemberBefore, !shouldBeMember)
      assert.equal(result.directMemberAfter, shouldBeMember)
      assert.deepEqual(result.changes.member, { old: !shouldBeMember, new: shouldBeMember, memberDn: USER_DN, groupDn: GROUP_DN })
      assert.equal(harness.calls.searches[2].filter, '(&(objectClass=group)(distinguishedName=' + GROUP_DN + ')(member=' + USER_DN + '))')
      if (mode.dryRun) assert.equal(harness.calls.modifies.length, 0)
      else assertModify(harness.calls, GROUP_DN, [{ operation: shouldBeMember ? 'add' : 'delete', attribute: 'member', values: [USER_DN] }])
    })
  }

  test('membership ' + desiredState + ' skips an already satisfied direct state', async () => {
    const harness = createHarness('ms-ad-group-membership-action', { desiredState, dryRun: false }, [[user], [group], shouldBeMember ? [group] : []])
    const result = await harness.run()
    assert.equal(result.success, true)
    assert.equal(result.changed, false)
    assert.equal(result.alreadyInDesiredState, true)
    assert.deepEqual(result.changes, {})
    assert.equal(harness.calls.modifies.length, 0)
  })
}

test('membership writes use direct membership even when the user has inherited groups', async () => {
  const harness = createHarness('ms-ad-group-membership-action', { desiredState: 'absent', dryRun: false }, [[{ ...user, memberOf: [GROUP_DN], primaryGroupID: '513' }], [group], []])
  const result = await harness.run({ desiredState: 'present' })
  assert.equal(result.operation, 'ensureMemberPresent')
  assert.equal(result.directMemberBefore, false)
  assert.doesNotMatch(harness.calls.searches[2].filter, /1\.2\.840\.113556\.1\.4\.1941/)
  assertModify(harness.calls, GROUP_DN, [{ operation: 'add', attribute: 'member', values: [USER_DN] }])
})

for (const action of ['set', 'clear']) {
  for (const mode of modes) {
    test('attribute ' + action + ' ' + mode.label, async () => {
      const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'displayName', action, ...mode.config })
      const result = await harness.run(mode.input)
      assert.equal(result.success, true)
      assert.equal(result.operation, 'setUserAttribute')
      assert.equal(result.dryRun, mode.dryRun)
      assert.equal(result.changed, true)
      assert.equal(result.alreadyInDesiredState, false)
      assert.equal(result.target.dn, USER_DN)
      assert.deepEqual(result.changes.displayName, { action, type: 'string', old: 'Alice', new: action === 'set' ? 'Updated' : null, changed: true })
      if (mode.dryRun) assert.equal(harness.calls.modifies.length, 0)
      else assertModify(harness.calls, USER_DN, [{ operation: action === 'set' ? 'replace' : 'delete', attribute: 'displayName', values: action === 'set' ? ['Updated'] : [] }])
    })
  }
}

for (const scenario of [
  { type: 'string', value: 42, expected: ['42'] },
  { type: 'number', value: '0', expected: ['0'] },
  { type: 'boolean', value: false, expected: ['FALSE'] },
  { type: 'date', value: '2026-11-19T13:15:16+02:00', expected: ['20261119111516.0Z'] },
  { type: 'dn', value: '  ' + USER_DN + '  ', expected: [USER_DN] },
  { type: 'multiString', value: ' first\r\n\n second ', expected: ['first', 'second'] },
  { type: 'raw', value: [1, false], expected: ['1', 'false'] }
]) {
  test('attribute conversion reaches LDAP as ' + scenario.type, async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'description', valueType: scenario.type, dryRun: false })
    const result = await harness.run({ value: scenario.value })
    assert.equal(result.success, true)
    assert.ok(harness.calls.searches[0].attributes.includes('description'))
    assertModify(harness.calls, USER_DN, [{ operation: 'replace', attribute: 'description', values: scenario.expected }])
  })
}

for (const scenario of [
  { label: 'scalar', old: 'Alice', value: 'Alice', type: 'string' },
  { label: 'unordered multiple values', old: ['b', 'a'], value: ['a', 'b'], type: 'multiString' },
  { label: 'one multivalue normalized to a scalar by LDAP', old: ['Alice'], value: ['Alice'], type: 'multiString' },
  { label: 'one raw value normalized to a scalar by LDAP', old: 'Alice', value: ['Alice'], type: 'raw' },
  { label: 'empty values on an absent attribute', old: undefined, value: [], type: 'multiString' }
]) {
  test('attribute set skips unchanged ' + scenario.label, async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'description', valueType: scenario.type, dryRun: false }, [[{ ...user, description: scenario.old }]])
    const result = await harness.run({ value: scenario.value })
    assert.equal(result.success, true)
    assert.equal(result.changed, false)
    assert.equal(result.alreadyInDesiredState, true)
    assert.equal(result.changes.description.changed, false)
    assert.equal(harness.calls.modifies.length, 0)
  })
}

for (const old of [undefined, null, []]) {
  test('clearing an absent attribute is a no-op: ' + JSON.stringify(old), async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'description', action: 'clear', dryRun: false }, [[{ ...user, description: old }]])
    const result = await harness.run({ value: undefined })
    assert.equal(result.success, true)
    assert.equal(result.changed, false)
    assert.equal(result.alreadyInDesiredState, true)
    assert.equal(harness.calls.modifies.length, 0)
  })
}

for (const scenario of [
  { label: 'different singleton', old: 'Alice', value: ['Bob'], type: 'multiString', expected: ['Bob'] },
  { label: 'removing all existing values', old: ['Alice'], value: [], type: 'multiString', expected: [] },
  { label: 'removing one existing value', old: ['Alice', 'Bob'], value: ['Alice'], type: 'multiString', expected: ['Alice'] },
  { label: 'empty string is a value, not an absent attribute', old: undefined, value: '', type: 'string', expected: [''] }
]) {
  test('attribute comparison still writes ' + scenario.label, async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'description', valueType: scenario.type, dryRun: false }, [[{ ...user, description: scenario.old }]])
    const result = await harness.run({ value: scenario.value })
    assert.equal(result.success, true)
    assert.equal(result.changed, true)
    assertModify(harness.calls, USER_DN, [{ operation: 'replace', attribute: 'description', values: scenario.expected }])
  })
}

test('an entirely unchanged attribute batch never sends Modify', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { dryRun: false })
  const result = await harness.run({ attributeChanges: [
    { attribute: 'displayName', value: 'Alice' },
    { attribute: 'description', action: 'clear' },
    { attribute: 'otherTelephone', type: 'multiString', value: [] }
  ] })
  assert.equal(result.success, true)
  assert.equal(result.changed, false)
  assert.equal(result.alreadyInDesiredState, true)
  assert.ok(Object.values(result.changes).every(change => change.changed === false))
  assert.equal(harness.calls.modifies.length, 0)
})

for (const dryRun of [true, false]) {
  test('attribute batch plans all values and sends only changes in one Modify, dryRun=' + dryRun, async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { dryRun }, [[{ ...user, title: 'Old', telephoneNumber: '123' }]])
    const result = await harness.run({ attributeChanges: [
      { attribute: 'title', value: 'New' },
      { attribute: 'telephoneNumber', action: 'clear' },
      { attribute: 'displayName', value: 'Alice' },
      { attribute: 'otherTelephone', type: 'multiString', value: ['456', '789'] }
    ] })
    assert.equal(result.success, true)
    assert.equal(result.changed, true)
    assert.deepEqual(result.changes, {
      title: { action: 'set', type: 'string', old: 'Old', new: 'New', changed: true },
      telephoneNumber: { action: 'clear', type: 'string', old: '123', new: null, changed: true },
      displayName: { action: 'set', type: 'string', old: 'Alice', new: 'Alice', changed: false },
      otherTelephone: { action: 'set', type: 'multiString', old: null, new: ['456', '789'], changed: true }
    })
    for (const attribute of Object.keys(result.changes)) assert.ok(harness.calls.searches[0].attributes.includes(attribute))
    if (dryRun) assert.equal(harness.calls.modifies.length, 0)
    else assertModify(harness.calls, USER_DN, [
      { operation: 'replace', attribute: 'title', values: ['New'] },
      { operation: 'delete', attribute: 'telephoneNumber', values: [] },
      { operation: 'replace', attribute: 'otherTelephone', values: ['456', '789'] }
    ])
  })
}

for (const scenario of [
  { label: 'blocked account-control attribute', change: { attribute: 'USERACCOUNTCONTROL', value: '512' }, message: /blocked/ },
  { label: 'blocked password attribute', change: { attribute: 'unicodePwd', value: 'unused' }, message: /blocked/ },
  { label: 'invalid attribute name', change: { attribute: 'description;binary', value: 'x' }, message: /Invalid attribute name/ },
  { label: 'unsupported binary type', change: { attribute: 'description', type: 'binary', value: 'x' }, message: /Unsupported value type/ },
  { label: 'missing value', change: { attribute: 'description' }, message: /Value is required/ },
  { label: 'invalid number', change: { attribute: 'description', type: 'number', value: 'NaN' }, message: /Invalid number/ },
  { label: 'invalid boolean', change: { attribute: 'description', type: 'boolean', value: 'perhaps' }, message: /Invalid boolean/ },
  { label: 'invalid date', change: { attribute: 'description', type: 'date', value: 'not-a-date' }, message: /Invalid date/ },
  { label: 'invalid DN', change: { attribute: 'manager', type: 'dn', value: 'alice' }, message: /Invalid distinguishedName/ }
]) {
  test('attribute batch rejects ' + scenario.label + ' without partially writing earlier changes', async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { dryRun: false })
    const result = await harness.run({ value: undefined, attributeChanges: [{ attribute: 'displayName', value: 'Valid first change' }, scenario.change] })
    assertFailure(result, harness.calls, 'LDAP_ERROR')
    assert.match(result.error.message, scenario.message)
  })
}

test('empty attribute batch is rejected before connecting', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { dryRun: false })
  const result = await harness.run({ attributeChanges: [] })
  assertFailure(result, harness.calls, 'LDAP_ERROR')
  assert.match(result.error.message, /attributeChanges is empty/)
  assert.equal(harness.calls.clients.length, 0)
})

const writeNodes = [
  { name: 'ms-ad-user-account-action', operation: 'disableUser', config: {}, responses: [[user]] },
  { name: 'ms-ad-group-membership-action', operation: 'ensureMemberPresent', config: {}, responses: [[user], [group], []] },
  { name: 'ms-ad-set-user-attribute', operation: 'setUserAttribute', config: { attribute: 'displayName' }, responses: [[user]] }
]

for (const spec of writeNodes) {
  for (const ad of [undefined, null]) {
    test(spec.name + ' handles msg.ad=' + String(ad) + ' without rejecting the input handler', async () => {
      const harness = createHarness(spec.name, spec.config)
      const result = await harness.run({}, { ad })
      assertFailure(result, harness.calls, 'MISSING_INPUT')
      assert.equal(result.dryRun, true)
      assert.equal(harness.calls.clients.length, 0)
    })
  }

  test(spec.name + ' uses configured defaults with custom inputs and no msg.ad', async () => {
    const harness = createHarness(spec.name, {
      ...spec.config, customInputPaths: true, userProperty: 'request.user', groupProperty: 'request.group', valueProperty: 'request.value'
    }, spec.responses)
    const result = await harness.run({}, { ad: undefined, request: { user: 'alice', group: 'staff', value: 'Updated' } })
    assert.equal(result.success, true)
    assert.equal(result.operation, spec.operation)
    assert.equal(result.dryRun, true)
    assert.equal(result.changed, true)
    assert.equal(harness.calls.modifies.length, 0)
  })

  test(spec.name + ' treats an unrecognized dry-run override as safe', async () => {
    const harness = createHarness(spec.name, { ...spec.config, dryRun: false }, spec.responses)
    const result = await harness.run({ dryRun: 'invalid' })
    assert.equal(result.success, true)
    assert.equal(result.dryRun, true)
    assert.equal(result.changed, true)
    assert.equal(harness.calls.modifies.length, 0)
  })

  test(spec.name + ' rejects missing input before any connection', async () => {
    const harness = createHarness(spec.name, { ...spec.config, dryRun: false })
    assertFailure(await harness.run({ user: undefined }), harness.calls, 'MISSING_INPUT')
    assert.equal(harness.calls.clients.length, 0)
  })

  for (const scenario of [
    { label: 'no user', entries: [], code: 'USER_NOT_FOUND' },
    { label: 'ambiguous user', entries: [user, { ...user, dn: 'CN=Other,' + BASE_DN }], code: 'AMBIGUOUS_USER_INPUT' },
    { label: 'user without DN', entries: [{ ...user, dn: undefined }], code: 'LDAP_ERROR' },
    { label: 'computer instead of user', entries: [{ ...user, objectClass: ['user', 'computer'] }], code: 'USER_NOT_FOUND' }
  ]) {
    test(spec.name + ' refuses to write with ' + scenario.label, async () => {
      const harness = createHarness(spec.name, { ...spec.config, dryRun: false }, [scenario.entries])
      assertFailure(await harness.run(), harness.calls, scenario.code)
      assert.equal(harness.calls.searches.length, 1)
    })
  }

  test(spec.name + ' does not write after a lookup permission error', async () => {
    const error = Object.assign(new Error('InsufficientAccessRightsError'), { code: 50 })
    const harness = createHarness(spec.name, { ...spec.config, dryRun: false }, [error])
    assertFailure(await harness.run(), harness.calls, 'INSUFFICIENT_ACCESS_RIGHTS')
    assert.equal(harness.calls.clients.length, 1)
  })

  for (const failure of [
    { label: 'permission denial', code: 50, message: 'InsufficientAccessRightsError', expected: 'INSUFFICIENT_ACCESS_RIGHTS' },
    { label: 'lost response', code: 'ECONNRESET', message: 'Mock ECONNRESET after Modify', expected: 'LDAP_ERROR' },
    { label: 'timeout', code: 'ETIMEDOUT', message: 'Mock ETIMEDOUT after Modify', expected: 'LDAP_CONNECTION_TIMEOUT' }
  ]) {
    test(spec.name + ' reports ' + failure.label + ' without replaying a started write', async () => {
      const error = Object.assign(new Error(failure.message), { code: failure.code })
      const harness = createHarness(spec.name, { ...spec.config, dryRun: false }, spec.responses, { modify: async () => { throw error } })
      const result = await harness.run({ includeErrorDetails: true })
      assert.equal(result.success, false)
      assert.equal(result.operation, spec.operation)
      assert.equal(result.error.code, failure.expected)
      assert.equal(result.dryRun, false)
      assert.equal(harness.calls.errors.length, 1)
      assert.equal(harness.calls.modifies.length, 1)
      assert.deepEqual(harness.calls.clients.filter(call => call.phase === 'write').map(call => call.url), [DC_A])
      assert.equal(result.error.raw.attemptedServers.length, 1)
    })
  }

  test(spec.name + ' fails over before Modify after a transport bind failure', async () => {
    const harness = createHarness(spec.name, { ...spec.config, dryRun: false }, spec.responses, {
      bind: async call => {
        if (call.phase === 'write' && call.url === DC_A) throw Object.assign(new Error('Mock ECONNREFUSED'), { code: 'ECONNREFUSED' })
      }
    })
    const result = await harness.run()
    assert.equal(result.success, true)
    assert.deepEqual(harness.calls.clients.filter(call => call.phase === 'write').map(call => call.url), [DC_A, DC_B])
    assert.equal(harness.calls.modifies.length, 1)
    assert.equal(harness.calls.modifies[0].url, DC_B)
  })

  test(spec.name + ' never fails over after rejected bind credentials for writing', async () => {
    const harness = createHarness(spec.name, { ...spec.config, dryRun: false }, spec.responses, {
      bind: async call => {
        if (call.phase === 'write') throw Object.assign(new Error('InvalidCredentialsError data 52e'), { code: 49 })
      }
    })
    assertFailure(await harness.run(), harness.calls, 'INVALID_CREDENTIALS')
    assert.deepEqual(harness.calls.clients.filter(call => call.phase === 'write').map(call => call.url), [DC_A])
  })

  test(spec.name + ' honors custom input and output properties and escaped search identities', async () => {
    const harness = createHarness(spec.name, {
      ...spec.config, customInputPaths: true, dryRun: false, userProperty: 'request.user', userSearchField: 'sAMAccountName',
      groupProperty: 'request.group', groupSearchField: 'cn', valueProperty: 'request.value', outputProperty: 'result.write'
    }, spec.responses)
    const result = await harness.run({ user: 'ignored', group: 'ignored', value: 'ignored' }, { request: { user: 'ali*(ce)', group: 'sta*(ff)', value: 'Custom value' } })
    assert.equal(result.success, true)
    assert.equal(result.operation, spec.operation)
    assert.equal(harness.calls.searches[0].filter, '(&(objectCategory=person)(objectClass=user)(sAMAccountName=ali\\2a\\28ce\\29))')
    if (spec.name === 'ms-ad-group-membership-action') {
      assert.equal(harness.calls.searches[1].filter, '(&(objectClass=group)(cn=sta\\2a\\28ff\\29))')
      assert.equal(harness.calls.modifies[0].dn, GROUP_DN)
    } else assert.equal(harness.calls.modifies[0].dn, USER_DN)
    if (spec.name === 'ms-ad-set-user-attribute') assert.equal(result.changes.displayName.new, 'Custom value')
  })
}

test('membership requires group input before connecting', async () => {
  const harness = createHarness('ms-ad-group-membership-action', { dryRun: false })
  assertFailure(await harness.run({ group: '' }), harness.calls, 'MISSING_INPUT')
  assert.equal(harness.calls.clients.length, 0)
})

test('membership does not assume absence when the direct-membership check fails', async () => {
  const error = Object.assign(new Error('InsufficientAccessRightsError'), { code: 50 })
  const harness = createHarness('ms-ad-group-membership-action', { dryRun: false }, [[user], [group], error])
  assertFailure(await harness.run(), harness.calls, 'INSUFFICIENT_ACCESS_RIGHTS')
  assert.equal(harness.calls.searches.length, 3)
})

for (const scenario of [
  { label: 'missing group', entries: [], code: 'GROUP_NOT_FOUND' },
  { label: 'ambiguous group', entries: [group, { ...group, dn: 'CN=Other,' + BASE_DN }], code: 'AMBIGUOUS_GROUP_NAME' },
  { label: 'group without DN', entries: [{ ...group, dn: undefined }], code: 'LDAP_ERROR' },
  { label: 'user instead of group', entries: [user], code: 'GROUP_NOT_FOUND' }
]) {
  test('membership refuses a ' + scenario.label + ' even when the input is a DN', async () => {
    const harness = createHarness('ms-ad-group-membership-action', { dryRun: false }, [[user], scenario.entries])
    assertFailure(await harness.run({ group: GROUP_DN }), harness.calls, scenario.code)
    assert.equal(harness.calls.searches.length, 2)
    assert.equal(harness.calls.searches[1].filter, '(&(objectClass=group)(distinguishedName=' + GROUP_DN + '))')
  })
}

test('attribute message override beats editor and remains fixed with custom value paths', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'title', value: 'Editor', customInputPaths: true, valueProperty: 'input.value', dryRun: true })
  const result = await harness.run({ attribute: 'employeeID', value: 'Ignored standard path' }, { input: { value: '12345' } })
  assert.equal(result.success, true)
  assert.deepEqual(Object.keys(result.changes), ['employeeID'])
  assert.equal(result.changes.employeeID.new, '12345')
  assert.equal(harness.calls.modifies.length, 0)
})

test('attribute batch fields beat message overrides and missing fields inherit them', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'title', action: 'clear', valueType: 'boolean', value: false, dryRun: true })
  const result = await harness.run({ attribute: 'employeeID', attributeAction: 'set', valueType: 'string', value: 'Message', attributeChanges: [
    { attribute: 'employeeNumber', type: 'number', value: 12345 },
    {}
  ] })
  assert.equal(result.success, true)
  assert.deepEqual(Object.keys(result.changes), ['employeeNumber', 'employeeID'])
  assert.equal(result.changes.employeeNumber.new, '12345')
  assert.equal(result.changes.employeeID.new, 'Message')
  assert.equal(harness.calls.modifies.length, 0)
})

for (const value of [[USER_DN, GROUP_DN], '  ' + USER_DN + '\r\n\n' + GROUP_DN + '  ']) {
  test('multiDn accepts DN arrays and newline input without splitting commas: ' + typeof value, async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'secretary', valueType: 'string', dryRun: false })
    const result = await harness.run({ valueType: 'multiDn', value })
    assert.equal(result.success, true)
    assertModify(harness.calls, USER_DN, [{ operation: 'replace', attribute: 'secretary', values: [USER_DN, GROUP_DN] }])
  })
}
for (const value of [[USER_DN, 'not-a-dn'], [USER_DN, null], [USER_DN, {}], [USER_DN, ''], 42]) {
  test('multiDn rejects invalid lists before any partial batch write: ' + JSON.stringify(value), async () => {
    const harness = createHarness('ms-ad-set-user-attribute', { dryRun: false })
    const result = await harness.run({ attributeChanges: [{ attribute: 'title', value: 'Valid' }, { attribute: 'secretary', type: 'multiDn', value }] })
    assert.equal(result.success, false)
    assert.equal(harness.calls.modifies.length, 0)
  })
}
test('multiDn batch type overrides message type and unchanged DN lists are no-ops', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { valueType: 'number', dryRun: false }, [[{ ...user, secretary: [GROUP_DN, USER_DN] }]])
  const result = await harness.run({ valueType: 'boolean', attributeChanges: [{ attribute: 'secretary', type: 'multiDn', value: [USER_DN, GROUP_DN] }] })
  assert.equal(result.success, true)
  assert.equal(result.changed, false)
  assert.equal(harness.calls.modifies.length, 0)
})
test('multiDn dry run plans without writing', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'secretary', valueType: 'multiDn', dryRun: true })
  const result = await harness.run({ value: [USER_DN] })
  assert.equal(result.success, true)
  assert.deepEqual(result.changes.secretary.new, [USER_DN])
  assert.equal(harness.calls.modifies.length, 0)
})
test('multiDn clear needs no DN value', async () => {
  const harness = createHarness('ms-ad-set-user-attribute', { attribute: 'secretary', valueType: 'multiDn', dryRun: false }, [[{ ...user, secretary: [GROUP_DN] }]])
  const result = await harness.run({ attributeAction: 'clear', value: undefined })
  assert.equal(result.success, true)
  assertModify(harness.calls, USER_DN, [{ operation: 'delete', attribute: 'secretary', values: [] }])
})
