'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire, wrap } = require('node:module')

const userDn = 'CN=Alice,DC=example,DC=test'
const primaryDn = 'CN=Domain Users,DC=example,DC=test'
const parentDn = 'CN=All staff,DC=example,DC=test'
const primary = { dn: primaryDn, sAMAccountName: 'Domain Users' }
const parent = { dn: parentDn, sAMAccountName: 'All staff' }
const user = { dn: userDn, sAMAccountName: 'alice', objectSid: 'S-1-5-21-100-200-300-1100', primaryGroupID: '513' }

function utilsWith (search) {
  const filename = path.join(__dirname, '../nodes/ad-utils.js')
  const realRequire = createRequire(filename)
  const module = { exports: {} }
  const client = { search }
  const requireDependency = request => request === './ad-client' ? client : realRequire(request)
  vm.runInThisContext(wrap(fs.readFileSync(filename, 'utf8')), { filename })(module.exports, requireDependency, module, filename, path.dirname(filename))
  return module.exports
}

function directory (filter) {
  if (filter.includes('objectSid=S-1-5-21-100-200-300-513')) return { groups: [primary] }
  if (filter.includes('(objectCategory=person)')) return filter.includes('(memberOf:') ? { users: [] } : { users: [user] }
  if (filter.includes('member:1.2.840.113556.1.4.1941:=' + primaryDn)) return { groups: [parent] }
  if (filter.includes('(distinguishedName=' + primaryDn + ')')) return { groups: [primary] }
  if (filter.includes('(distinguishedName=' + parentDn + ')')) return { groups: [parent] }
  if (filter.includes('(member=' + primaryDn + ')')) return { groups: [parent] }
  return { groups: [] }
}

test('a group DN must resolve to an actual group, including objectClass validation', async () => {
  const filters = []
  const utils = utilsWith(async (ad, opts) => { filters.push(opts.filter); return { groups: [] } })
  const result = await utils.isUserMemberOf({}, ['alice'], 'CN=Missing,DC=example,DC=test', [])
  assert.equal(result.groupFound, false)
  assert.equal(filters.length, 1)
  assert.ok(filters[0].includes('(objectClass=group)'))
  assert.ok(filters[0].includes('(distinguishedName=CN=Missing,DC=example,DC=test)'))
})

for (const target of [primaryDn, parentDn]) {
  test('primary group and its ancestors authorize with a real membership path: ' + target, async () => {
    const utils = utilsWith(async (ad, opts) => directory(opts.filter))
    const result = await utils.isUserMemberOf({}, ['alice'], target, [])
    assert.equal(result.groupFound, true)
    assert.equal(result.authorized, true)
    assert.deepEqual(result.path, target === primaryDn ? [userDn, primaryDn] : [userDn, primaryDn, parentDn])
    assert.equal(result.user.objectSid, undefined, 'Internal primary-group lookup fields must not leak into the user result')
    assert.equal(result.user.primaryGroupID, undefined)
  })
}

test('a primary group does not authorize an unrelated target group', async () => {
  const utils = utilsWith(async (ad, opts) => {
    if (opts.filter.includes('(objectCategory=person)')) return opts.filter.includes('(memberOf:') ? { users: [] } : { users: [user] }
    if (opts.filter.includes('objectSid=S-1-5-21-100-200-300-513')) return { groups: [primary] }
    if (opts.filter.includes('(distinguishedName=' + parentDn + ')') && !opts.filter.includes('member:')) return { groups: [parent] }
    return { groups: [] }
  })
  assert.equal((await utils.isUserMemberOf({}, ['alice'], parentDn, [])).authorized, false)
})

test('user group summary adds primary group and ancestors and deduplicates by DN', async () => {
  const utils = utilsWith(async (ad, opts) => {
    if (opts.filter.includes('(objectCategory=person)')) return { users: [user] }
    if (opts.filter.includes('objectSid=')) return { groups: [primary] }
    if (opts.filter.includes('member:')) return { groups: [parent, { ...primary, dn: primaryDn.toUpperCase() }] }
    return { groups: [primary] }
  })
  const result = await utils.getUserGroupMemberships({}, userDn)
  assert.equal(result.groups.length, 1)
  assert.equal(result.groupsRecursive.length, 2)
})
