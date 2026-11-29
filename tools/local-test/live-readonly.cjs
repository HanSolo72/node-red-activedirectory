'use strict'

// Loaded only by the temporary node shim in the isolated localhost runtime.
// Passwords stay inside the runtime. The endpoint accepts no credentials or
// LDAP filters and returns only assertion summaries, never directory records.
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const { randomUUID } = require('node:crypto')
const installed = createRequire(path.resolve(__dirname, '../../.local-test/runtime/node_modules/@hansolo72/node-red-activedirectory/package.json'))
const { Client } = installed('ldapts')
const adClient = installed('./nodes/ad-client')
const resolveBindIdentity = installed('./nodes/bind-identity')
const prefix = 'local-ad-live-'

function escape (value) {
  return String(value).replace(/\\/g, '\\5c').replace(/\*/g, '\\2a').replace(/\(/g, '\\28').replace(/\)/g, '\\29').replace(/\0/g, '\\00')
}
function key (value) { return String(value || '').toLowerCase() }
function dns (entries) { return entries.map(entry => key(entry.dn)).sort() }

module.exports = function (RED) {
  const pending = new Map()
  let running = false
  RED.nodes.registerType('local-ad-live-result', function (config) {
    RED.nodes.createNode(this, config)
    this.on('input', msg => {
      const resolve = pending.get(msg._liveCase)
      if (resolve) resolve({ msg, payload: msg.payload, branch: config.branch })
    })
  })

  async function run () {
    const config = RED.nodes.getNode('local-ad-smoke-config')
    assert.ok(config && config.credentials && config.credentials.password, 'Saved AD credentials required')
    assert.equal(config.rejectUnauthorized, true, 'Certificate verification must remain enabled')
    const secret = config.credentials.password
    const rawConnection = await adClient.testConnection(config)
    assert.ok(rawConnection.authenticated && rawConnection.tls.verified, 'Strict saved connection required')
    const domain = rawConnection.discovery?.domain || new URL(config.url).hostname
    const report = { packageVersion: installed('./package.json').version, nodeVersion: process.version, domain, directoryWrites: 0, writeAttemptsBlocked: 0, cases: [] }
    const raw = new Client({ url: rawConnection.selectedUrl, connectTimeout: 5000, timeout: 10000, tlsOptions: { rejectUnauthorized: true } })
    async function search (base, filter, attributes, scope = 'sub') {
      return (await raw.search(base, { filter, attributes, scope, explicitBufferAttributes: ['objectSid', 'objectGUID'] })).searchEntries
    }
    async function invoke (name, ad, extra = {}) {
      const id = randomUUID()
      const target = RED.nodes.getNode(prefix + name)
      assert.ok(target, 'Live node must be deployed: ' + name)
      const response = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Node output timeout: ' + name)) }, 25000)
        pending.set(id, value => { clearTimeout(timer); pending.delete(id); resolve(value) })
        target.receive({ _liveCase: id, ad, ...extra })
      })
      assert.equal(response.msg.ad && response.msg.ad.password, undefined, 'Node must remove password')
      assert.equal(response.msg.credentials, undefined, 'Node must remove credentials')
      if (secret.length >= 4) assert.equal(JSON.stringify(response.msg).includes(secret), false, 'Node output must not contain saved password')
      return response
    }
    async function check (name, operation, available = true) {
      if (!available) { report.cases.push({ name, status: 'SKIP', reason: 'No existing directory fixture for this case' }); return }
      try {
        await operation()
        report.cases.push({ name, status: 'PASS' })
      } catch (error) {
        report.cases.push({ name, status: 'FAIL', reason: error.message && !error.message.includes(secret) ? error.message : error.name })
      }
      console.log('[read-only AD test]', report.cases.at(-1).status, name)
    }
    const originalWrites = new Map()
    for (const method of ['add', 'del', 'modify', 'modifyDN', 'exop']) {
      if (typeof Client.prototype[method] !== 'function') continue
      originalWrites.set(method, Client.prototype[method])
      Client.prototype[method] = function () {
        report.writeAttemptsBlocked++
        throw new Error('AD write operation forbidden by the read-only live-test guard')
      }
    }
    try {
      await raw.bind(await resolveBindIdentity(raw, config.credentials.username, config, { discovery: rawConnection.discovery }), secret)
      const base = rawConnection.baseDN.effective
      const identity = config.credentials.username
      const samInput = identity.includes('\\') ? identity.split('\\').pop() : identity
      const userFilter = /^(?:CN|OU)=/i.test(identity)
        ? '(distinguishedName=' + escape(identity) + ')'
        : '(|(sAMAccountName=' + escape(samInput) + ')(userPrincipalName=' + escape(identity) + '))'
      const users = await search(base, '(&(objectCategory=person)(objectClass=user)' + userFilter + ')', ['sAMAccountName', 'userPrincipalName', 'objectGUID', 'objectSid', 'primaryGroupID', 'userAccountControl', 'memberOf'])
      assert.equal(users.length, 1, 'Bind account must resolve to exactly one user')
      const user = users[0]
      const sam = user.sAMAccountName
      const upn = user.userPrincipalName
      const userDn = user.dn
      const sid = Buffer.from(user.objectSid)
      const primarySid = Buffer.from(sid)
      primarySid.writeUInt32LE(Number(user.primaryGroupID), primarySid.length - 4)
      const primarySidFilter = ['S', primarySid[0], primarySid.readUIntBE(2, 6), ...Array.from({ length: primarySid[1] }, (_, index) => primarySid.readUInt32LE(8 + 4 * index))].join('-')
      const primary = (await search(base, '(&(objectClass=group)(objectSid=' + primarySidFilter + '))', ['sAMAccountName']))[0]
      assert.ok(primary, 'Primary group fixture must exist')
      const direct = await search(base, '(&(objectClass=group)(member=' + escape(userDn) + '))', ['sAMAccountName'])
      const recursive = await search(base, '(&(objectClass=group)(member:1.2.840.113556.1.4.1941:=' + escape(userDn) + '))', ['sAMAccountName'])
      const primaryParents = await search(base, '(&(objectClass=group)(member:1.2.840.113556.1.4.1941:=' + escape(primary.dn) + '))', ['sAMAccountName'])
      const directKeys = new Set(direct.map(group => key(group.dn)))
      const nested = recursive.find(group => !directKeys.has(key(group.dn)))
      const nonmember = (await search(base, '(&(objectClass=group)(!(member:1.2.840.113556.1.4.1941:=' + escape(userDn) + '))(!(member:1.2.840.113556.1.4.1941:=' + escape(primary.dn) + '))(!(objectSid=' + primarySidFilter + ')))', ['sAMAccountName']))[0]
      const missing = '__codex_no_such_object_' + randomUUID()
      const missingDn = 'CN=' + missing + ',CN=Users,' + base
      report.fixtures = { directGroups: direct.length, recursiveGroupsExcludingPrimary: recursive.length, primaryGroup: true, primaryGroupParents: primaryParents.length, nestedGroupAvailable: Boolean(nested), nonmemberGroupAvailable: Boolean(nonmember) }

      for (const [field, value] of [['sAMAccountName', sam], ['userPrincipalName', upn], ['distinguishedName', userDn]]) {
        await check('lookup user by ' + field, async () => {
          const result = await invoke('lookup', { searchValue: value, searchField: field, requireExactlyOne: true, setAdDn: true, additionalAttributes: 'objectGUID, objectSid' })
          assert.equal(result.payload.success, true)
          assert.equal(result.payload.count, 1)
          assert.equal(key(result.payload.object.dn), key(userDn))
          assert.equal(key(result.msg.ad.dn), key(userDn))
          assert.match(result.payload.object.objectGUID, /^[a-f0-9-]{36}$/i)
          assert.match(result.payload.object.objectSid, /^S-1-/)
        }, Boolean(value))
      }
      await check('lookup custom input and output property paths', async () => {
        const result = await invoke('lookup-path', {}, { input: { identity: sam } })
        assert.equal(result.msg.result.data.success, true)
        assert.equal(result.msg.result.data.count, 1)
      })
      await check('lookup missing user yields empty success', async () => {
        const result = await invoke('lookup', { searchValue: missing })
        assert.equal(result.payload.success, true)
        assert.equal(result.payload.count, 0)
      })
      await check('lookup exact-one missing user yields OBJECT_NOT_FOUND', async () => {
        const result = await invoke('lookup', { searchValue: missing, requireExactlyOne: true })
        assert.equal(result.payload.success, false)
        assert.equal(result.payload.error.code, 'OBJECT_NOT_FOUND')
      })
      await check('lookup filter metacharacters cannot broaden search', async () => {
        const result = await invoke('lookup', { searchValue: '*)(objectClass=*)' })
        assert.equal(result.payload.success, true)
        assert.equal(result.payload.count, 0)
      })
      await check('lookup account status and computed password expiry', async () => {
        const result = await invoke('lookup', { searchValue: sam, returnAccountStatus: true, returnPasswordExpiration: true, returnStaleStatus: true })
        assert.equal(result.payload.success, true)
        assert.equal(result.payload.object.accountStatus.enabled, !(Number(user.userAccountControl) & 2))
        assert.ok(result.payload.object.accountStatus.passwordExpiration)
        assert.ok(result.payload.object.staleStatus)
      })
      await check('lookup summary includes primary and recursive group counts', async () => {
        const result = await invoke('lookup', { searchValue: sam, returnSummary: true })
        assert.equal(result.payload.success, true)
        assert.equal(result.payload.object.summary.directGroupCount, new Set([...direct.map(group => key(group.dn)), key(primary.dn)]).size)
        assert.equal(result.payload.object.summary.groupCount, new Set([...recursive.map(group => key(group.dn)), key(primary.dn), ...primaryParents.map(group => key(group.dn))]).size)
      })
      await check('lookup group by DN with direct member analysis', async () => {
        const group = direct[0] || primary
        const expected = await search(base, '(&(objectClass=user)(!(objectClass=computer))(memberOf=' + escape(group.dn) + '))', ['distinguishedName'])
        const result = await invoke('lookup', { objectType: 'group', searchField: 'distinguishedName', searchValue: group.dn, groupDetails: 'directMembers', memberFilter: 'users', returnMemberCount: true })
        assert.equal(result.payload.success, true)
        assert.ok(result.payload.object)
        assert.equal(result.payload.object.members.length, expected.length)
      })

      const exactFilter = '(&(objectClass=user)(sAMAccountName=' + escape(sam) + '))'
      await check('LDAP user query classification, attributes and deduplication', async () => {
        const result = await invoke('ldap', { query: exactFilter, attributes: ['sAMAccountName', 'objectGUID', 'objectSid'] })
        assert.equal(result.payload.success, true)
        assert.equal(result.payload.users.length, 1)
        assert.equal(result.payload.all.length, 1)
        assert.equal(result.payload.groups.length, 0)
        assert.match(result.payload.users[0].objectSid, /^S-1-/)
      })
      await check('LDAP base scope with per-message Base DN', async () => {
        const result = await invoke('ldap', { query: '(objectClass=*)', baseDN: userDn, scope: 'base', attributes: ['sAMAccountName'] })
        assert.equal(result.payload.success, true)
        assert.deepEqual(dns(result.payload.all), [key(userDn)])
      })
      for (const attribute of ['objectSid', 'objectGUID']) {
        await check('LDAP RFC4515 binary ' + attribute + ' filter', async () => {
          const binary = Buffer.from(user[attribute])
          const encoded = Array.from(binary, byte => '\\' + byte.toString(16).padStart(2, '0')).join('')
          const result = await invoke('ldap', { query: '(' + attribute + '=' + encoded + ')', attributes: ['sAMAccountName'] })
          assert.equal(result.payload.success, true)
          assert.deepEqual(dns(result.payload.users), [key(userDn)])
        })
      }
      const unicodeGroup = [primary, ...direct, ...recursive].find(group => /[^\x00-\x7f]/.test(String(group.sAMAccountName || '')))
      await check('LDAP escaped UTF-8 group name matches literal Unicode', async () => {
        const encoded = Array.from(Buffer.from(unicodeGroup.sAMAccountName, 'utf8'), byte => '\\' + byte.toString(16).padStart(2, '0')).join('')
        const result = await invoke('ldap', { query: '(sAMAccountName=' + encoded + ')', attributes: ['sAMAccountName'] })
        assert.equal(result.payload.success, true)
        assert.deepEqual(dns(result.payload.groups), [key(unicodeGroup.dn)])
      }, Boolean(unicodeGroup))
      await check('LDAP one-level scope matches direct LDAP', async () => {
        const expected = await search(base, '(objectClass=*)', ['distinguishedName'], 'one')
        const result = await invoke('ldap', { query: '(objectClass=*)', baseDN: base, scope: 'one', attributes: ['distinguishedName'] })
        assert.equal(result.payload.success, true)
        assert.deepEqual(dns(result.payload.all), dns(expected))
      })
      await check('LDAP pagination across multiple pages matches direct LDAP', async () => {
        const filter = '(&(objectClass=group)(member:1.2.840.113556.1.4.1941:=' + escape(userDn) + '))'
        const result = await invoke('ldap', { query: filter, attributes: ['sAMAccountName'], paged: true, pageSize: 1 })
        assert.equal(result.payload.success, true)
        assert.deepEqual(dns(result.payload.groups), dns(recursive))
      }, recursive.length > 1)
      await check('LDAP missing query fails without directory request', async () => {
        const result = await invoke('ldap', {})
        assert.equal(result.payload.success, false)
        assert.equal(result.payload.error.code, 'MISSING_QUERY')
      })
      await check('LDAP malformed filter yields structured failure', async () => {
        const result = await invoke('ldap', { query: '(objectClass=' })
        assert.equal(result.payload.success, false)
        assert.ok(result.payload.error.code)
      })
      await check('LDAP nonexistent user returns empty arrays', async () => {
        const result = await invoke('ldap', { query: '(sAMAccountName=' + missing + ')' })
        assert.equal(result.payload.success, true)
        assert.equal(result.payload.all.length, 0)
      })

      for (const [label, value] of [['UPN', upn], ['sAMAccountName', sam], ['DN', userDn]]) {
        await check('authenticate existing user by ' + label, async () => {
          const result = await invoke('auth', { username: value, password: secret })
          assert.equal(result.payload.success, true)
          assert.equal(result.payload.authenticated, true)
          assert.equal(result.payload.authorized, true)
          assert.equal(result.branch, 'success')
        }, Boolean(value))
      }
      await check('authentication missing password fails without bind', async () => {
        const result = await invoke('auth', { username: sam })
        assert.equal(result.payload.authenticated, false)
        assert.equal(result.payload.error.code, 'MISSING_CREDENTIALS')
        assert.equal(result.branch, 'negative')
      })

      for (const [label, group, expected] of [['direct', direct[0], true], ['nested', nested, true], ['primary', primary, true], ['primary ancestor', primaryParents[0], true], ['nonmember', nonmember, false]]) {
        await check('membership ' + label + ' group by DN', async () => {
          const result = await invoke('membership', { user: sam, group: group.dn })
          assert.equal(result.payload.success, true)
          assert.equal(result.payload.member, expected)
          assert.equal(result.branch, expected ? 'success' : 'negative')
          if (expected) {
            assert.equal(key(result.payload.path[0]), key(userDn))
            assert.equal(key(result.payload.path.at(-1)), key(group.dn))
          }
        }, Boolean(group))
      }
      await check('membership direct group by sAMAccountName', async () => {
        const result = await invoke('membership', { user: upn || sam, group: direct[0].sAMAccountName })
        assert.equal(result.payload.member, true)
      }, Boolean(direct[0]))
      for (const [label, value] of [['name', missing], ['DN', missingDn]]) {
        await check('membership missing group by ' + label, async () => {
          const result = await invoke('membership', { user: sam, group: value })
          assert.equal(result.payload.success, false)
          assert.equal(result.payload.error.code, 'GROUP_NOT_FOUND')
        })
      }
      await check('membership missing user yields USER_NOT_FOUND', async () => {
        const result = await invoke('membership', { user: missing, group: primary.dn })
        assert.equal(result.payload.success, false)
        assert.equal(result.payload.error.code, 'USER_NOT_FOUND')
      })
      for (const [label, group, authorized] of [['direct group', direct[0], true], ['primary group', primary, true], ['nonmember group', nonmember, false]]) {
        await check('authenticate and authorize against ' + label, async () => {
          const result = await invoke('auth', { username: sam, password: secret, requiredGroup: group.dn })
          assert.equal(result.payload.authenticated, true)
          assert.equal(result.payload.authorized, authorized)
          assert.equal(result.branch, authorized ? 'success' : 'negative')
        }, Boolean(group))
      }
      await check('authenticated user with missing required group is rejected', async () => {
        const result = await invoke('auth', { username: upn || sam, password: secret, requiredGroup: missingDn })
        assert.equal(result.payload.authenticated, true)
        assert.equal(result.payload.authorized, false)
        assert.equal(result.payload.error.code, 'GROUP_NOT_FOUND')
      })
    } finally {
      await raw.unbind().catch(() => {})
      for (const [method, original] of originalWrites) Client.prototype[method] = original
    }
    report.passed = report.cases.filter(item => item.status === 'PASS').length
    report.failed = report.cases.filter(item => item.status === 'FAIL').length
    report.skipped = report.cases.filter(item => item.status === 'SKIP').length
    return report
  }

  RED.httpAdmin.post('/local-ad-live/run', RED.auth.needsPermission('flows.write'), async (req, res) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return res.sendStatus(403)
    if (running) return res.status(409).json({ error: 'A read-only run is already active' })
    running = true
    try { res.json(await run()) } catch (error) { res.status(500).json({ error: error.name, code: error.code || 'LIVE_SETUP_FAILURE', assertion: error.code === 'ERR_ASSERTION' ? error.message : undefined }) } finally { running = false }
  })
}
