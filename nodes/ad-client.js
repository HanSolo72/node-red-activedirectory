'use strict'

const { Client, Attribute, Change } = require('ldapts')
const buildTlsOptions = require('./tls-options')
const resolveBaseDN = require('./base-dn')
const serverDiscovery = require('./server-discovery')
const errorUtils = require('./error-utils')
const resolveBindIdentity = require('./bind-identity')
const compileFilter = require('./ldap-filter')

function getCredentials (configNode) {
  return {
    username: configNode && configNode.credentials ? configNode.credentials.username : undefined,
    password: configNode && configNode.credentials ? configNode.credentials.password : undefined
  }
}

function escapeLdapFilterValue (value) {
  return String(value || '')
    .replace(/\\/g, '\\5c')
    .replace(/\*/g, '\\2a')
    .replace(/\(/g, '\\28')
    .replace(/\)/g, '\\29')
    .replace(/\0/g, '\\00')
}

function isDistinguishedName (value) {
  return /^\s*[a-z][a-z0-9-]*\s*=.+,/i.test(String(value || ''))
}

function firstValue (value) {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return null
    }

    return value.length === 1 ? value[0] : value
  }

  if (value && typeof value === 'object' && Array.isArray(value.values)) {
    return value.values.length === 1 ? value.values[0] : value.values
  }

  return value
}


function isByteArray (value) {
  return Array.isArray(value) && value.every(function (item) {
    return typeof item === 'number' && item >= 0 && item <= 255
  })
}

function toByteArray (value) {
  if (value === undefined || value === null) {
    return null
  }

  if (Buffer.isBuffer(value)) {
    return Array.prototype.slice.call(value, 0)
  }

  if (value instanceof Uint8Array) {
    return Array.prototype.slice.call(value, 0)
  }

  if (value instanceof ArrayBuffer) {
    return Array.prototype.slice.call(new Uint8Array(value), 0)
  }

  if (value && typeof value === 'object' && value.type === 'Buffer' && isByteArray(value.data)) {
    return value.data.slice()
  }

  if (isByteArray(value)) {
    return value.slice()
  }

  return null
}

function byteToHex (value) {
  return value.toString(16).padStart(2, '0')
}

function bytesToHex (bytes) {
  return bytes.map(byteToHex).join('')
}

function formatObjectGuid (value) {
  const bytes = toByteArray(value)

  if (!bytes || bytes.length !== 16) {
    return null
  }

  return [
    bytesToHex([bytes[3], bytes[2], bytes[1], bytes[0]]),
    bytesToHex([bytes[5], bytes[4]]),
    bytesToHex([bytes[7], bytes[6]]),
    bytesToHex(bytes.slice(8, 10)),
    bytesToHex(bytes.slice(10, 16))
  ].join('-')
}

function formatObjectSid (value) {
  const bytes = toByteArray(value)

  if (!bytes || bytes.length < 8) {
    return null
  }

  const revision = bytes[0]
  const subAuthorityCount = bytes[1]
  const expectedLength = 8 + (subAuthorityCount * 4)

  if (bytes.length < expectedLength) {
    return null
  }

  let authority = 0

  for (let i = 2; i < 8; i++) {
    authority = (authority * 256) + bytes[i]
  }

  const parts = ['S', String(revision), String(authority)]

  for (let i = 0; i < subAuthorityCount; i++) {
    const offset = 8 + (i * 4)
    const value32 = (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>> 0

    parts.push(String(value32))
  }

  return parts.join('-')
}

function normalizeAttributeValue (attributeName, value) {
  const key = String(attributeName || '').toLowerCase()

  if (key !== 'objectguid' && key !== 'objectsid') {
    return value
  }

  if (key === 'objectguid') {
    const guid = formatObjectGuid(value)

    if (guid) {
      return guid
    }
  }

  if (key === 'objectsid') {
    const sid = formatObjectSid(value)

    if (sid) {
      return sid
    }
  }

  if (Array.isArray(value) && !isByteArray(value)) {
    return value.map(function (item) {
      return normalizeAttributeValue(attributeName, item)
    })
  }

  return value
}

function getObjectValue (obj, attr) {
  if (!obj || !attr) {
    return undefined
  }

  if (obj[attr] !== undefined) {
    return obj[attr]
  }

  const wanted = String(attr).toLowerCase()
  const keys = Object.keys(obj)

  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === wanted) {
      return obj[keys[i]]
    }
  }

  return undefined
}

function normalizeObjectClass (obj) {
  const objectClass = getObjectValue(obj, 'objectClass')

  if (Array.isArray(objectClass)) {
    return objectClass.map(function (item) {
      return String(item || '').toLowerCase()
    })
  }

  if (objectClass !== undefined && objectClass !== null) {
    return [String(objectClass).toLowerCase()]
  }

  return []
}

function hasObjectClass (obj, objectClassName) {
  return normalizeObjectClass(obj).indexOf(String(objectClassName || '').toLowerCase()) >= 0
}

function normalizeEntry (entry) {
  const result = {}

  function copyPlainObject (source) {
    if (!source || typeof source !== 'object') {
      return
    }

    Object.keys(source).forEach(function (key) {
      if (key === 'attributes' || key === 'controls' || key === 'object') {
        return
      }

      if (source[key] !== undefined && source[key] !== null) {
        result[key] = normalizeAttributeValue(key, firstValue(source[key]))
      }
    })
  }

  copyPlainObject(entry && entry.object)
  copyPlainObject(entry)

  if (entry && Array.isArray(entry.attributes)) {
    entry.attributes.forEach(function (attribute) {
      const type = attribute && (attribute.type || attribute.name)

      if (!type) {
        return
      }

      const values = attribute.values !== undefined ? attribute.values : (attribute.vals !== undefined ? attribute.vals : attribute.value)
      result[type] = normalizeAttributeValue(type, firstValue(values))
    })
  }

  const dn = (entry && (entry.dn || entry.objectName || entry.objectNameString)) ||
    (entry && entry.object && (entry.object.dn || entry.object.objectName || entry.object.objectNameString)) ||
    result.dn ||
    result.objectName ||
    result.objectNameString ||
    result.distinguishedName

  if (dn) {
    result.dn = String(firstValue(dn))

    if (!result.distinguishedName) {
      result.distinguishedName = result.dn
    }
  }

  return result
}

function classifySearchEntries (entries) {
  const results = {
    users: [],
    groups: [],
    computers: [],
    contacts: [],
    organizationalUnits: [],
    other: [],
    all: []
  }

  ;(entries || []).forEach(function (entry) {
    const obj = normalizeEntry(entry)

    results.all.push(obj)

    if (hasObjectClass(obj, 'computer')) {
      results.computers.push(obj)
    } else if (hasObjectClass(obj, 'group')) {
      results.groups.push(obj)
    } else if (hasObjectClass(obj, 'contact')) {
      results.contacts.push(obj)
    } else if (hasObjectClass(obj, 'organizationalUnit')) {
      results.organizationalUnits.push(obj)
    } else if (hasObjectClass(obj, 'user')) {
      results.users.push(obj)
    } else {
      results.other.push(obj)
    }
  })

  return results
}

function sanitizeSearchAttributes (attributes) {
  if (!Array.isArray(attributes)) {
    return attributes
  }

  const result = []
  const seen = {}

  attributes.forEach(function (attribute) {
    const value = String(attribute || '').trim()
    const key = value.toLowerCase()

    if (!value || key === 'dn' || seen[key]) {
      return
    }

    seen[key] = true
    result.push(value)
  })

  if (result.length === 0 && attributes.length > 0) {
    return ['distinguishedName']
  }

  return result
}


function ensureSearchAttribute (attributes, attributeName) {
  const result = Array.isArray(attributes) ? attributes.slice() : []
  const wanted = String(attributeName || '').toLowerCase()

  for (let i = 0; i < result.length; i++) {
    if (String(result[i] || '').toLowerCase() === wanted) {
      return result
    }
  }

  result.push(attributeName)
  return result
}

function ensureSearchAttributesForClassification (attributes) {
  let result = Array.isArray(attributes) ? attributes.slice() : attributes

  if (!Array.isArray(result)) {
    return result
  }

  result = ensureSearchAttribute(result, 'objectClass')
  result = ensureSearchAttribute(result, 'distinguishedName')
  return result
}

function createRawClient (clientConfig) {
  const options = {
    url: clientConfig.url
  }

  if (clientConfig.tlsOptions) {
    options.tlsOptions = clientConfig.tlsOptions
  }

  return new Client(options)
}

async function unbindQuietly (client) {
  if (!client) {
    return
  }

  try {
    await client.unbind()
  } catch (e) {
    // ignore unbind errors
  }
}

async function withBoundClient (clientOrConfig, callback, overrideCredentials, options) {
  const clientConfig = clientOrConfig && clientOrConfig.config ? clientOrConfig.config : clientOrConfig
  const credentials = overrideCredentials || {}
  const username = credentials.username !== undefined ? credentials.username : clientConfig.username
  const password = credentials.password !== undefined ? credentials.password : clientConfig.password
  const candidates = await serverDiscovery.getCandidateConfigs(clientConfig)
  const attempts = []
  let lastError

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    const client = createRawClient(candidate)
    let operationStarted = false

    try {
      if (username && password) {
        await client.bind(await resolveBindIdentity(client, username, clientConfig, candidate), password)
      }

      clientConfig._lastConnectedUrl = candidate.url
      clientConfig._lastConnectedDiscovery = candidate.discovery || false
      operationStarted = true
      return await callback(client, candidate)
    } catch (e) {
      lastError = e
      attempts.push({
        url: candidate.url,
        message: e.message
      })
      e.attemptedServers = attempts

      // Once a write starts, a lost response does not prove that it failed.
      // Replaying it against another DC could apply the change twice.
      if (!errorUtils.isRetryableConnectionError(e) ||
          (operationStarted && options && options.retryOperation === false)) {
        throw e
      }
    } finally {
      await unbindQuietly(client)
    }
  }

  if (lastError) {
    lastError.attemptedServers = attempts
    throw lastError
  }

  throw new Error('No LDAP server candidate available')
}

async function createClient (node, configNode, msg, configuredBaseDN) {
  if (!configNode) {
    throw new Error('No valid Active Directory configuration specified')
  }

  const credentials = getCredentials(configNode)
  const tlsOptions = buildTlsOptions(configNode)
  const baseDN = await resolveBaseDN(
    null,
    node,
    { baseDN: configuredBaseDN || '' },
    configNode,
    msg,
    tlsOptions,
    credentials.username,
    credentials.password
  )

  const clientConfig = {
    url: configNode.url,
    baseDN: baseDN,
    username: credentials.username,
    password: credentials.password,
    tlsOptions: tlsOptions,
    discoverDomainControllers: configNode.discoverDomainControllers,
    discoveryDomain: configNode.discoveryDomain,
    discoverySite: configNode.discoverySite
  }

  return {
    config: clientConfig,
    url: configNode.url,
    baseDN: baseDN,
    tlsOptions: tlsOptions,
    username: credentials.username,
    password: credentials.password
  }
}

async function close () {
  // Connections are opened per operation and closed automatically.
}

async function search (clientOrConfig, opts) {
  const clientConfig = clientOrConfig && clientOrConfig.config ? clientOrConfig.config : clientOrConfig

  return withBoundClient(clientConfig, async function (client) {
    const searchOptions = {
      scope: opts && opts.scope ? opts.scope : 'sub',
      filter: compileFilter(opts && opts.filter ? opts.filter : '(objectClass=*)'),
      explicitBufferAttributes: ['objectSid', 'objectGUID']
    }

    if (opts && opts.attributes) {
      searchOptions.attributes = ensureSearchAttributesForClassification(sanitizeSearchAttributes(opts.attributes))
    }

    if (opts && opts.sizeLimit !== undefined) {
      searchOptions.sizeLimit = opts.sizeLimit
    }

    if (opts && opts.timeLimit !== undefined) {
      searchOptions.timeLimit = opts.timeLimit
    }

    if (opts && opts.paged !== undefined) {
      searchOptions.paged = opts.paged
    }

    const result = await client.search(clientConfig.baseDN, searchOptions)
    const entries = result && result.searchEntries ? result.searchEntries : []
    const classified = classifySearchEntries(entries)

    classified.searchReferences = result && result.searchReferences ? result.searchReferences : []
    return classified
  })
}


function createLdapChange (operation, attributeName, values) {
  const hasValues = values !== undefined && values !== null
  const valueList = hasValues ? (Array.isArray(values) ? values : [values]) : []

  return new Change({
    operation: operation,
    modification: new Attribute({
      type: attributeName,
      values: valueList.map(function (value) {
        return String(value)
      })
    })
  })
}

async function modify (clientOrConfig, dn, changes) {
  const clientConfig = clientOrConfig && clientOrConfig.config ? clientOrConfig.config : clientOrConfig
  const changeList = Array.isArray(changes) ? changes : [changes]

  return withBoundClient(clientConfig, async function (client) {
    await client.modify(String(dn), changeList)
    return true
  }, undefined, { retryOperation: false })
}

async function authenticate (clientOrConfig, loginName, password) {
  const clientConfig = clientOrConfig && clientOrConfig.config ? clientOrConfig.config : clientOrConfig

  try {
    await withBoundClient(clientConfig, async function () {
      return true
    }, {
      username: loginName,
      password: password
    })

    return { authenticated: true, error: null, loginName: loginName }
  } catch (e) {
    return { authenticated: false, error: e, loginName: loginName }
  }
}

async function findUser (clientOrConfig, userName) {
  const identity = String(userName || '').trim()

  if (!identity) {
    return null
  }

  const escaped = escapeLdapFilterValue(identity)
  let filter

  if (isDistinguishedName(identity)) {
    filter = '(&(objectCategory=person)(objectClass=user)(distinguishedName=' + escaped + '))'
  } else {
    filter = '(&(objectCategory=person)(objectClass=user)(|(sAMAccountName=' + escaped + ')(userPrincipalName=' + escaped + ')(cn=' + escaped + ')(name=' + escaped + ')))'
  }

  const results = await search(clientOrConfig, {
    filter: filter,
    attributes: [
      'distinguishedName',
      'sAMAccountName',
      'userPrincipalName',
      'displayName',
      'mail',
      'objectClass'
    ]
  })

  return results.users && results.users.length > 0 ? results.users[0] : null
}

async function findGroup (clientOrConfig, groupName) {
  const identity = String(groupName || '').trim()

  if (!identity) {
    return null
  }

  const escaped = escapeLdapFilterValue(identity)
  let filter

  if (isDistinguishedName(identity)) {
    filter = '(&(objectClass=group)(distinguishedName=' + escaped + '))'
  } else {
    filter = '(&(objectClass=group)(|(cn=' + escaped + ')(name=' + escaped + ')(sAMAccountName=' + escaped + ')))'
  }

  const results = await search(clientOrConfig, {
    filter: filter,
    attributes: [
      'distinguishedName',
      'cn',
      'name',
      'sAMAccountName',
      'description',
      'objectClass'
    ]
  })

  return results.groups && results.groups.length > 0 ? results.groups[0] : null
}


function pickRootDseAttributes (rootDse) {
  const attributes = [
    'defaultNamingContext',
    'rootDomainNamingContext',
    'configurationNamingContext',
    'schemaNamingContext',
    'dnsHostName',
    'serverName',
    'supportedLDAPVersion',
    'namingContexts'
  ]
  const result = {}

  attributes.forEach(function (attribute) {
    const value = getObjectValue(rootDse, attribute)

    if (value !== undefined && value !== null) {
      result[attribute] = value
    }
  })

  return result
}

function formatConnectionError (error) {
  const result = errorUtils.createError(error, { operation: 'testConnection' }, true)

  if (error && Array.isArray(error.attemptedServers)) {
    result.attemptedServers = error.attemptedServers
  }

  return result
}

async function testConnectionWithCandidate (candidate, configNode, credentials, configuredBaseDN, tlsOptions, startedAt) {
  const client = createRawClient(candidate)
  const isLdaps = /^ldaps:\/\//i.test(String(candidate.url || configNode.url || ''))
  const rejectUnauthorized = tlsOptions?.rejectUnauthorized ?? process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0'

  try {
    let authenticated = false

    if (credentials.username && credentials.password) {
      await client.bind(await resolveBindIdentity(client, credentials.username, configNode, candidate), credentials.password)
      authenticated = true
    }

    const rootDseResult = await client.search('', {
      scope: 'base',
      filter: '(objectClass=*)',
      attributes: [
        'defaultNamingContext',
        'rootDomainNamingContext',
        'configurationNamingContext',
        'schemaNamingContext',
        'dnsHostName',
        'serverName',
        'supportedLDAPVersion',
        'namingContexts'
      ]
    })
    const rootDseEntries = rootDseResult && rootDseResult.searchEntries ? rootDseResult.searchEntries : []
    const rootDse = rootDseEntries.length > 0 ? normalizeEntry(rootDseEntries[0]) : {}
    const detectedBaseDN = resolveBaseDN.getDefaultNamingContextFromResult(rootDse)
    const effectiveBaseDN = configuredBaseDN || detectedBaseDN
    let baseDnSearch = false

    if (effectiveBaseDN) {
      await client.search(effectiveBaseDN, {
        scope: 'base',
        filter: '(objectClass=*)',
        attributes: [
          'distinguishedName',
          'objectClass'
        ]
      })
      baseDnSearch = true
    }

    return {
      connected: true,
      authenticated: authenticated,
      url: configNode.url,
      selectedUrl: candidate.url,
      baseDN: {
        configured: configuredBaseDN || false,
        detected: detectedBaseDN || false,
        effective: effectiveBaseDN || false,
        verified: baseDnSearch
      },
      rootDSE: pickRootDseAttributes(rootDse),
      tls: {
        enabled: isLdaps,
        customOptions: !!tlsOptions,
        verified: isLdaps && rejectUnauthorized,
        rejectUnauthorized: rejectUnauthorized,
        tlsName: tlsOptions?.servername || false,
        caCertificateConfigured: !!tlsOptions && !!String(configNode.caCert || '').trim(),
        caCertificatePath: (tlsOptions && String(configNode.caCertPath || '').trim()) || false
      },
      discovery: candidate.discovery || false,
      checks: {
        bind: authenticated,
        rootDSE: rootDseEntries.length > 0,
        baseDN: baseDnSearch
      },
      durationMs: Date.now() - startedAt
    }
  } finally {
    await unbindQuietly(client)
  }
}

async function testConnection (configNode) {
  if (!configNode || !configNode.url) {
    throw new Error('No LDAP URL configured')
  }

  const startedAt = Date.now()
  const credentials = getCredentials(configNode)
  const tlsOptions = buildTlsOptions(configNode)
  const configuredBaseDN = String(configNode.baseDN || '').trim()
  const candidates = await serverDiscovery.getCandidateConfigs({
    url: configNode.url,
    tlsOptions: tlsOptions,
    discoverDomainControllers: configNode.discoverDomainControllers,
    discoveryDomain: configNode.discoveryDomain,
    discoverySite: configNode.discoverySite
  })
  const attempts = []
  let lastError

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]

    try {
      const result = await testConnectionWithCandidate(candidate, configNode, credentials, configuredBaseDN, tlsOptions, startedAt)

      result.discoveryCandidates = serverDiscovery.summarizeCandidates(candidates)
      result.connectionAttempts = attempts.concat([{ url: candidate.url, success: true }])
      return result
    } catch (e) {
      lastError = e
      attempts.push({
        url: candidate.url,
        success: false,
        message: e.message
      })
      if (!errorUtils.isRetryableConnectionError(e)) {
        e.attemptedServers = attempts
        throw e
      }
    }
  }

  if (lastError) {
    lastError.attemptedServers = attempts
    throw lastError
  }

  throw new Error('No LDAP server candidate available for connection test')
}

async function getUsersForGroup (clientOrConfig, groupName) {
  const group = await findGroup(clientOrConfig, groupName)

  if (!group) {
    return []
  }

  const groupDn = group.dn || group.distinguishedName

  if (!groupDn) {
    return []
  }

  const results = await search(clientOrConfig, {
    filter: '(&(objectCategory=person)(objectClass=user)(memberOf=' + escapeLdapFilterValue(groupDn) + '))',
    attributes: [
      'distinguishedName',
      'sAMAccountName',
      'userPrincipalName',
      'displayName',
      'mail',
      'objectClass'
    ]
  })

  return results.users || []
}

async function getGroupMembershipForGroup (clientOrConfig, groupName) {
  const group = await findGroup(clientOrConfig, groupName)

  if (!group) {
    return []
  }

  const groupDn = group.dn || group.distinguishedName

  if (!groupDn) {
    return []
  }

  const results = await search(clientOrConfig, {
    filter: '(&(objectClass=group)(member=' + escapeLdapFilterValue(groupDn) + '))',
    attributes: [
      'distinguishedName',
      'cn',
      'name',
      'sAMAccountName',
      'description',
      'objectClass'
    ]
  })

  return results.groups || []
}

module.exports = {
  Client: Client,
  createClient: createClient,
  close: close,
  getCredentials: getCredentials,
  search: search,
  authenticate: authenticate,
  createLdapChange: createLdapChange,
  modify: modify,
  findUser: findUser,
  findGroup: findGroup,
  getUsersForGroup: getUsersForGroup,
  getGroupMembershipForGroup: getGroupMembershipForGroup,
  testConnection: testConnection,
  formatConnectionError: formatConnectionError,
  normalizeEntry: normalizeEntry,
  normalizeAttributeValue: normalizeAttributeValue,
  classifySearchEntries: classifySearchEntries
}
