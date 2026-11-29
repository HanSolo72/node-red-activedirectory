'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire, wrap } = require('node:module')
const nodeRedUtil = require('@node-red/util').util

// Load the actual runtime code with per-test dependencies. No global module
// hooks, installed LDAP library or live directory are needed.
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

function networkError (code) {
  return Object.assign(new Error('Mock connection failure: ' + code), { code })
}

function rejection (subStatus) {
  return Object.assign(new Error('80090308: LdapErr: data ' + subStatus + ', v2580'), {
    name: 'InvalidCredentialsError',
    code: 49
  })
}

function createClientHarness (behavior) {
  const calls = { clients: [], binds: [], searches: [], modifies: [], unbinds: [] }
  const candidates = [{ url: 'ldaps://dc-a.example.test' }, { url: 'ldaps://dc-b.example.test' }]
  class Client {
    constructor (options) {
      this.url = options.url
      calls.clients.push(this.url)
    }

    async bind (username, password) {
      calls.binds.push({ url: this.url, username, password })
      if (behavior.bind) return behavior.bind(this.url, username, password)
    }

    async search (baseDN, options) {
      calls.searches.push({ url: this.url, baseDN, options })
      if (behavior.search) return behavior.search(this.url, baseDN, options)
      return { searchEntries: [{ defaultNamingContext: 'DC=example,DC=test' }] }
    }

    async modify (dn, changes) {
      calls.modifies.push({ url: this.url, dn, changes })
      if (behavior.modify) return behavior.modify(this.url, dn, changes)
    }

    async unbind () {
      calls.unbinds.push(this.url)
    }
  }
  const dependencies = {
    ldapts: { Client },
    './server-discovery': {
      getCandidateConfigs: async () => candidates,
      summarizeCandidates: items => items
    }
  }
  const resolveBaseDN = loadNode('base-dn', dependencies)
  const client = loadNode('ad-client', { ...dependencies, './base-dn': resolveBaseDN })
  const config = {
    url: 'ldaps://example.test',
    baseDN: 'DC=example,DC=test',
    username: 'service@example.test',
    password: 'mock-service-password'
  }
  return { client, resolveBaseDN, config, calls, candidates }
}

test('short service username is qualified in connection test, RootDSE detection and operation bind', async () => {
  const { client, calls } = createClientHarness({})
  const config = { url: 'ldaps://example.test', baseDN: '', credentials: { username: 'service', password: 'mock-password' } }
  assert.equal((await client.testConnection(config)).authenticated, true)
  const ad = await client.createClient(null, config, {}, '')
  await client.search(ad, { filter: '(objectClass=user)' })
  assert.deepEqual(calls.binds.map(call => call.username), ['service@example.test', 'service@example.test', 'service@example.test'])
})

test('connection test reports effective TLS options when saved custom settings are disabled', async () => {
  const { client, config } = createClientHarness({})
  const savedConfig = {
    ...config,
    tlsEnabled: false,
    rejectUnauthorized: false,
    tlsServername: 'override.example.test',
    caCert: 'inactive data',
    caCertPath: 'inactive-file.pem'
  }
  const { tls } = await client.testConnection(savedConfig)
  const defaultVerification = process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'
  assert.deepEqual(tls, {
    enabled: true,
    customOptions: false,
    verified: defaultVerification,
    rejectUnauthorized: defaultVerification,
    tlsName: false,
    caCertificateConfigured: false,
    caCertificatePath: false
  })
})

test('short service username never triggers alternate identities after a rejected password', async () => {
  for (const operation of ['connection', 'rootDSE', 'search']) {
    const error = rejection('52e')
    const { client, resolveBaseDN, calls, config } = createClientHarness({ bind: async () => { throw error } })
    const nodeConfig = { url: config.url, credentials: { username: 'service', password: 'wrong-password' } }
    await assert.rejects(async () => {
      if (operation === 'connection') return client.testConnection(nodeConfig)
      if (operation === 'rootDSE') return resolveBaseDN(null, null, {}, nodeConfig, {}, undefined, 'service', 'wrong-password')
      return client.search({ ...config, username: 'service' }, {})
    }, failure => failure === error)
    assert.deepEqual(calls.binds.map(call => call.username), ['service@example.test'])
  }
})

test('short login identity stays qualified across transport failover', async () => {
  const { client, config, calls } = createClientHarness({ bind: async url => { if (url.includes('dc-a')) throw networkError('ECONNREFUSED') } })
  assert.equal((await client.authenticate(config, 'alice', 'mock-password')).authenticated, true)
  assert.deepEqual(calls.binds.map(call => call.username), ['alice@example.test', 'alice@example.test'])
})

for (const subStatus of ['52e', '525', '532', '533', '775']) {
  test('a rejected LDAP bind stops DC failover (AD ' + subStatus + ')', async () => {
    const error = rejection(subStatus)
    const { client, config, calls } = createClientHarness({ bind: async () => { throw error } })
    const result = await client.authenticate(config, 'alice@example.test', 'wrong-password')
    assert.equal(result.authenticated, false)
    assert.equal(result.error, error)
    assert.equal(calls.binds.length, 1)
    assert.equal(calls.unbinds.length, 1)
    assert.equal(error.attemptedServers.length, 1)
  })
}

test('authentication still fails over after a transport failure with the same identity', async () => {
  const { client, config, calls } = createClientHarness({
    bind: async url => { if (url.includes('dc-a')) throw networkError('ECONNREFUSED') }
  })
  const result = await client.authenticate(config, 'alice@example.test', 'mock-password')
  assert.equal(result.authenticated, true)
  assert.deepEqual(calls.binds.map(call => call.username), ['alice@example.test', 'alice@example.test'])
  assert.equal(calls.unbinds.length, 2)
})

test('exhausted transport failures preserve all attempted servers', async () => {
  const { client, config, calls } = createClientHarness({ bind: async () => { throw networkError('ETIMEDOUT') } })
  const result = await client.authenticate(config, 'alice@example.test', 'mock-password')
  assert.equal(result.authenticated, false)
  assert.equal(result.error.attemptedServers.length, 2)
  assert.equal(calls.unbinds.length, 2)
})

for (const error of [
  Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' }),
  new Error('Unknown LDAP failure')
]) {
  test('bind failover stops for ' + error.message, async () => {
    const { client, config, calls } = createClientHarness({ bind: async () => { throw error } })
    const result = await client.authenticate(config, 'alice@example.test', 'mock-password')
    assert.equal(result.authenticated, false)
    assert.equal(result.error, error)
    assert.equal(calls.binds.length, 1)
    assert.equal(calls.unbinds.length, 1)
  })
}

for (const entryPoint of ['rootDSE', 'connectionTest']) {
  test(entryPoint + ' does not retry rejected service credentials', async () => {
    const error = rejection('52e')
    const { client, resolveBaseDN, config, calls } = createClientHarness({ bind: async () => { throw error } })
    const configNode = { ...config, baseDN: '', credentials: { username: config.username, password: config.password } }
    const operation = entryPoint === 'rootDSE'
      ? () => resolveBaseDN(null, null, {}, configNode, {}, undefined, config.username, config.password)
      : () => client.testConnection(configNode)
    await assert.rejects(operation, e => e === error && e.attemptedServers.length === 1)
    assert.equal(calls.binds.length, 1)
    assert.equal(calls.unbinds.length, 1)
  })

  test(entryPoint + ' still fails over after a transport failure', async () => {
    const { client, resolveBaseDN, config, calls } = createClientHarness({
      bind: async url => { if (url.includes('dc-a')) throw networkError('ECONNRESET') }
    })
    const configNode = { ...config, baseDN: '', credentials: { username: config.username, password: config.password } }
    if (entryPoint === 'rootDSE') {
      assert.equal(await resolveBaseDN(null, null, {}, configNode, {}, undefined, config.username, config.password), config.baseDN)
    } else {
      assert.equal((await client.testConnection(configNode)).connected, true)
    }
    assert.equal(calls.binds.length, 2)
    assert.equal(calls.unbinds.length, 2)
  })
}

test('a started Modify is never replayed after a lost response', async () => {
  const error = networkError('ECONNRESET')
  const { client, config, calls } = createClientHarness({ modify: async () => { throw error } })
  await assert.rejects(() => client.modify(config, 'CN=Alice,DC=example,DC=test', []), e => e === error)
  assert.equal(calls.modifies.length, 1)
  assert.equal(calls.binds.length, 1)
  assert.equal(calls.unbinds.length, 1)
  assert.equal(error.attemptedServers.length, 1)
})

test('Modify may fail over before writing when the bind has a transport failure', async () => {
  const { client, config, calls } = createClientHarness({
    bind: async url => { if (url.includes('dc-a')) throw networkError('ECONNREFUSED') }
  })
  assert.equal(await client.modify(config, 'CN=Alice,DC=example,DC=test', []), true)
  assert.equal(calls.binds.length, 2)
  assert.equal(calls.modifies.length, 1)
  assert.match(calls.modifies[0].url, /dc-b/)
  assert.equal(calls.unbinds.length, 2)
})

test('read operations retain failover for transport failures', async () => {
  const { client, config, calls } = createClientHarness({
    search: async url => {
      if (url.includes('dc-a')) throw networkError('ECONNRESET')
      return { searchEntries: [{ dn: 'CN=Alice,DC=example,DC=test', objectClass: ['person', 'user'] }] }
    }
  })
  const result = await client.search(config, { filter: '(objectClass=user)' })
  assert.equal(result.users.length, 1)
  assert.equal(calls.searches.length, 2)
  assert.equal(calls.unbinds.length, 2)
})

test('LDAP permission errors do not trigger read or write failover', async () => {
  const error = Object.assign(new Error('InsufficientAccessRightsError'), { code: 50 })
  for (const operation of ['search', 'modify']) {
    const { client, config, calls } = createClientHarness({ [operation]: async () => { throw error } })
    await assert.rejects(() => operation === 'search' ? client.search(config, {}) : client.modify(config, 'CN=Alice,DC=example,DC=test', []), e => e === error)
    assert.equal(calls.binds.length, 1)
    assert.equal(calls.unbinds.length, 1)
  }
})

function createRuntimeNode (name, config, client) {
  const utils = loadNode('ad-utils', { './ad-client': client })
  let Constructor
  const errors = []
  const outputs = []
  const RED = {
    nodes: {
      getNode: () => ({ url: 'ldaps://example.test' }),
      registerType: (type, ctor) => { Constructor = ctor },
      createNode: node => {
        node.status = () => {}
        node.on = (event, callback) => { node[event] = callback }
        // Snapshot at the moment Node-RED receives the message, before send.
        node.error = (text, msg) => errors.push(JSON.parse(JSON.stringify(msg)))
        node.send = output => outputs.push(JSON.parse(JSON.stringify(output)))
      }
    },
    util: nodeRedUtil
  }
  loadNode(name, {
    './ad-client': client,
    './ad-utils': utils,
    './write-utils': loadNode('write-utils', { './ad-utils': utils }),
    './lib/ad-group': loadNode('lib/ad-group', { '../ad-utils': utils })
  })(RED)
  return { node: new Constructor(config), errors, outputs }
}

for (const name of ['ms-ad-authenticate-user', 'ms-ad-object-lookup', 'ms-ad-ldap-query', 'ms-ad-is-user-member-of', 'ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute']) {
  test(name + ' removes secrets before node.error receives the failed message', async () => {
    const client = { createClient: async () => { throw new Error('Mock connection failure') } }
    const config = { configName: 'mock', customInputPaths: true, passwordProperty: 'login.secret', outputProperty: 'result', attribute: 'displayName' }
    const { node, errors, outputs } = createRuntimeNode(name, config, client)
    const msg = {
      login: { secret: 'mock-custom-password' },
      ad: { username: 'alice@example.test', password: 'mock-ad-password', user: 'alice', group: 'staff', searchValue: 'alice', query: '(objectClass=user)', value: 'Alice', credentials: { password: 'mock-secret' } },
      password: 'mock-top-level-password',
      credentials: { password: 'mock-secret' },
      payload: { password: 'mock-payload-password', credentials: { password: 'mock-secret' } },
      req: { body: { password: 'mock-form-password', pass: 'mock-form-pass', credentials: { password: 'mock-secret' }, keep: 'form-data' } },
      tlsOptions: { rejectUnauthorized: true }
    }
    await node.input(msg)
    assert.equal(errors.length, 1)
    assert.equal(outputs.length, 1)
    for (const snapshot of [errors[0], msg]) {
      assert.equal(snapshot.ad.password, undefined)
      assert.equal(snapshot.ad.credentials, undefined)
      assert.equal(snapshot.password, undefined)
      assert.equal(snapshot.credentials, undefined)
      assert.equal(snapshot.payload.password, undefined)
      assert.equal(snapshot.payload.credentials, undefined)
      assert.equal(snapshot.req.body.password, undefined)
      assert.equal(snapshot.req.body.pass, undefined)
      assert.equal(snapshot.req.body.credentials, undefined)
      assert.equal(snapshot.req.body.keep, 'form-data')
      assert.equal(snapshot.tlsOptions, undefined)
      if (name === 'ms-ad-authenticate-user') assert.equal(snapshot.login.secret, undefined)
    }
    assert.equal(msg.result.success, false)
  })
}

for (const subStatus of ['52e', '525', '532', '533', '775']) {
  test('Authenticate user uses one resolved identity after AD rejection ' + subStatus, async () => {
    const calls = []
    const client = {
      createClient: async () => ({}),
      search: async () => ({ users: [{ dn: 'CN=Alice,DC=example,DC=test', sAMAccountName: 'alice', userPrincipalName: 'alice@example.test' }] }),
      authenticate: async (ad, loginName) => {
        calls.push(loginName)
        return { authenticated: false, error: rejection(subStatus), loginName }
      }
    }
    const { node, outputs } = createRuntimeNode('ms-ad-authenticate-user', { configName: 'mock' }, client)
    const msg = { ad: { username: 'alice', password: 'mock-password', includeErrorDetails: true } }
    await node.input(msg)
    assert.deepEqual(calls, ['alice@example.test'])
    assert.deepEqual(msg.payload.error.details.triedLoginNames, calls)
    assert.equal(msg.payload.authenticated, false)
    assert.equal(msg.ad.password, undefined)
    assert.equal(outputs[0][0], null)
  })
}

for (const username of ['alice@example.test', 'EXAMPLE\\alice', 'alice']) {
  test('successful authentication still supports ' + username, async () => {
    const client = {
      createClient: async (node, config, msg) => {
        assert.equal(msg.tlsOptions.rejectUnauthorized, true)
        return {}
      },
      search: async () => ({ users: [{ dn: 'CN=Alice,DC=example,DC=test', userPrincipalName: 'alice@example.test' }] }),
      authenticate: async (ad, loginName, password) => {
        assert.equal(password, 'mock-password')
        return { authenticated: true, error: null, loginName }
      }
    }
    const { node, outputs } = createRuntimeNode('ms-ad-authenticate-user', { configName: 'mock' }, client)
    const msg = { ad: { username, password: 'mock-password' }, tlsOptions: { rejectUnauthorized: true } }
    await node.input(msg)
    assert.equal(msg.payload.authenticated, true)
    assert.equal(msg.payload.authorized, true)
    assert.equal(msg.ad.password, undefined)
    assert.equal(outputs[0][1], null)
  })
}

// Use the same parser as input resolution, including quoted keys and arrays.
test('secret cleanup removes bracket-path passwords and preserves neighbouring data', () => {
  const utils = require('../nodes/ad-utils')
  const RED = { util: require('@node-red/util').util }
  const msg = { login: [{ 'secret.value': 'private', username: 'alice' }, { username: 'bob' }] }
  utils.cleanupSecrets(RED, msg, ' msg.login[0]["secret.value"] ')
  assert.deepEqual(msg.login, [{ username: 'alice' }, { username: 'bob' }])
  for (const path of ['login[2].password', 'missing.parent.password', 'empty.password']) {
    msg.empty = null
    assert.doesNotThrow(() => utils.cleanupSecrets(RED, msg, path))
  }
})

for (const tlsEnabled of [true, false]) {
  test('message cannot override or activate configuration TLS, enabled=' + tlsEnabled, async () => {
    const { client } = createClientHarness({})
    const ca = '-----BEGIN CERTIFICATE-----\nconfig-test-fixture\n-----END CERTIFICATE-----'
    const config = { url: 'ldaps://example.test', baseDN: 'DC=example,DC=test', tlsEnabled, rejectUnauthorized: true, tlsServername: 'dc.example.test', caCert: ca }
    const msg = { tlsOptions: { rejectUnauthorized: false, servername: 'untrusted.example.test', ca: ['message-ca'], ciphers: 'message-cipher' } }
    const ad = await client.createClient(null, config, msg, '')
    assert.deepEqual(ad.tlsOptions, tlsEnabled ? { rejectUnauthorized: true, servername: 'dc.example.test', ca: [ca] } : undefined)
    assert.deepEqual(ad.config.tlsOptions, ad.tlsOptions)
  })
}

test('TLS construction never reads the removed message override', async () => {
  const { client } = createClientHarness({})
  const msg = {}
  Object.defineProperty(msg, 'tlsOptions', { get () { throw new Error('Removed override was accessed') } })
  const ad = await client.createClient(null, { url: 'ldaps://example.test', baseDN: 'DC=example,DC=test', tlsEnabled: true, rejectUnauthorized: true }, msg, '')
  assert.deepEqual(ad.tlsOptions, { rejectUnauthorized: true })
})
