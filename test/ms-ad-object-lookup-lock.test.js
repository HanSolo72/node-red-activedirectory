'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire, wrap } = require('node:module')
const nodeRedUtil = require('@node-red/util').util

const COMPUTED_LOCKOUT_ATTRIBUTE = 'msDS-User-Account-Control-Computed'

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

function createObjectLookup (config, client) {
  const utils = loadNode('ad-utils', { './ad-client': client })
  let Constructor
  const RED = {
    nodes: {
      getNode: () => ({ url: 'ldaps://example.test' }),
      registerType: (type, ctor) => { Constructor = ctor },
      createNode: node => {
        node.status = () => {}
        node.on = (event, callback) => { node[event] = callback }
        node.error = () => {}
        node.send = () => {}
      }
    },
    util: nodeRedUtil
  }
  loadNode('ms-ad-object-lookup', {
    './ad-client': client,
    './ad-utils': utils,
    './write-utils': loadNode('write-utils', { './ad-utils': utils }),
    './lib/ad-group': loadNode('lib/ad-group', { '../ad-utils': utils })
  })(RED)
  return new Constructor(config)
}

function userEntry (computedValue) {
  const user = {
    dn: 'CN=Alice,DC=example,DC=test',
    distinguishedName: 'CN=Alice,DC=example,DC=test',
    sAMAccountName: 'alice',
    userAccountControl: '512',
    lockoutTime: '134000000000000000',
    objectClass: ['user']
  }

  if (computedValue !== undefined) {
    user[COMPUTED_LOCKOUT_ATTRIBUTE] = computedValue
  }

  return user
}

async function runLookup (mode, computedValue) {
  const searches = []
  const client = {
    createClient: async () => ({}),
    search: async (ad, options) => {
      searches.push(options)
      if (String(options.filter).includes('(objectClass=group)')) {
        return { groups: [] }
      }
      return { users: [userEntry(computedValue)] }
    }
  }
  const node = createObjectLookup({
    configName: 'mock',
    objectType: 'user',
    searchField: 'sAMAccountName',
    returnAccountStatus: mode === 'accountStatus',
    returnSummary: mode === 'summary',
    returnPasswordExpiration: mode === 'passwordExpiration'
  }, client)
  const msg = { ad: { searchValue: 'alice' } }
  await node.input(msg)
  return { searches, payload: msg.payload }
}

function lockedFrom (payload, mode) {
  const object = payload.object
  return mode === 'summary' ? object.summary.locked : object.accountStatus.locked
}

for (const mode of ['accountStatus', 'summary', 'passwordExpiration']) {
  test('object lookup ' + mode + ' requests the computed lockout attribute and ignores a stale positive lockoutTime', async () => {
    const { searches, payload } = await runLookup(mode, '0')
    const lookup = searches[0]

    assert.equal(payload.success, true)
    assert.match(lookup.filter, /\(sAMAccountName=alice\)/)
    assert.ok(lookup.attributes.includes(COMPUTED_LOCKOUT_ATTRIBUTE))
    assert.equal(lockedFrom(payload, mode), false)
    assert.equal(payload.objects[0] === payload.object, true)
  })
}

for (const computedValue of [-1, '-1', 16.9, '16.9', 4294967312, '4294967312']) {
  for (const mode of ['accountStatus', 'summary', 'passwordExpiration']) {
    test('object lookup ' + mode + ' returns null for invalid computed flag ' + JSON.stringify(computedValue), async () => {
      const { searches, payload } = await runLookup(mode, computedValue)

      assert.equal(payload.success, true)
      assert.ok(searches[0].attributes.includes(COMPUTED_LOCKOUT_ATTRIBUTE))
      assert.equal(lockedFrom(payload, mode), null)
    })
  }
}
