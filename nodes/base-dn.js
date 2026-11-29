'use strict'

const i18nUtils = require('./i18n-utils')
const { Client } = require('ldapts')
const serverDiscovery = require('./server-discovery')
const errorUtils = require('./error-utils')
const resolveBindIdentity = require('./bind-identity')

function normalizeBaseDN (value) {
  return String(value || '').trim()
}

function firstValue (value) {
  if (Array.isArray(value)) {
    return value.length > 0 ? value[0] : ''
  }

  if (value && typeof value === 'object') {
    if (Array.isArray(value.values)) {
      return value.values.length > 0 ? value.values[0] : ''
    }

    if (value.value) {
      return value.value
    }
  }

  return value || ''
}

function getAttributeFromEntryObject (obj, name) {
  if (!obj) {
    return ''
  }

  if (obj[name] !== undefined) {
    return firstValue(obj[name])
  }

  const wanted = String(name).toLowerCase()
  const keys = Object.keys(obj)

  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === wanted) {
      return firstValue(obj[keys[i]])
    }
  }

  return ''
}

function getDefaultNamingContextFromResult (result) {
  if (!result) {
    return ''
  }

  const defaultNamingContext = firstValue(result.defaultNamingContext || result.defaultnamingcontext)

  if (defaultNamingContext) {
    return String(defaultNamingContext).trim()
  }

  const rootDomainNamingContext = firstValue(result.rootDomainNamingContext || result.rootdomainnamingcontext)

  if (rootDomainNamingContext) {
    return String(rootDomainNamingContext).trim()
  }

  const namingContexts = result.namingContexts || result.namingcontexts

  if (Array.isArray(namingContexts)) {
    for (let i = 0; i < namingContexts.length; i++) {
      const context = String(namingContexts[i] || '').trim()

      if (/^dc=/i.test(context)) {
        return context
      }
    }
  }

  if (typeof namingContexts === 'string' && /^dc=/i.test(namingContexts.trim())) {
    return namingContexts.trim()
  }

  return ''
}

function createLdaptsClient (url, tlsOptions) {
  const options = {
    url: url
  }

  if (tlsOptions) {
    options.tlsOptions = tlsOptions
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

async function lookupBaseDNWithCandidate (candidate, username, password, clientConfig) {
  const client = createLdaptsClient(candidate.url, candidate.tlsOptions)

  try {
    if (username && password) {
      await client.bind(await resolveBindIdentity(client, username, clientConfig, candidate), password)
    }

    const result = await client.search('', {
      scope: 'base',
      filter: '(objectClass=*)',
      attributes: [
        'defaultNamingContext',
        'rootDomainNamingContext',
        'namingContexts'
      ]
    })

    const entries = result && result.searchEntries ? result.searchEntries : []
    const rootDse = entries.length > 0 ? entries[0] : {}
    const baseDN = getDefaultNamingContextFromResult(rootDse)

    if (!baseDN) {
      throw new Error('RootDSE did not return defaultNamingContext')
    }

    return baseDN
  } finally {
    await unbindQuietly(client)
  }
}

async function lookupWithLdapts (clientConfig, username, password) {
  const candidates = await serverDiscovery.getCandidateConfigs(clientConfig)
  const attempts = []
  let lastError

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]

    try {
      return await lookupBaseDNWithCandidate(candidate, username, password, clientConfig)
    } catch (e) {
      lastError = e
      attempts.push({
        url: candidate.url,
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

  throw new Error('No LDAP server candidate available for baseDN lookup')
}

module.exports = async function resolveBaseDN (unusedLdapLibrary, node, config, configNode, msg, tlsOptions, username, password) {
  const messageAdBaseDN = msg && msg.ad && typeof msg.ad === 'object' ? msg.ad.baseDN : ''
  const configuredBaseDN = normalizeBaseDN(
    messageAdBaseDN ||
    (config && config.baseDN) ||
    (configNode && configNode.baseDN)
  )

  if (configuredBaseDN) {
    return configuredBaseDN
  }

  if (configNode && configNode._resolvedBaseDN) {
    return configNode._resolvedBaseDN
  }

  if (configNode && configNode._baseDNLookupPromise) {
    return configNode._baseDNLookupPromise
  }

  const url = (configNode && configNode.url) || (node && node.url)

  if (!url) {
    throw new Error('No LDAP URL configured for baseDN lookup')
  }

  if (node) {
    node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'detectingBaseDN', 'detecting baseDN') })
  }

  const lookupPromise = lookupWithLdapts({
    url: url,
    tlsOptions: tlsOptions,
    discoverDomainControllers: configNode && configNode.discoverDomainControllers,
    discoveryDomain: configNode && configNode.discoveryDomain,
    discoverySite: configNode && configNode.discoverySite
  }, username, password)

  if (configNode) {
    configNode._baseDNLookupPromise = lookupPromise
  }

  try {
    const baseDN = await lookupPromise

    if (configNode) {
      configNode._resolvedBaseDN = baseDN
    }

    if (node) {
      node.log('Got baseDN from RootDSE -> ' + baseDN)
      node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'baseDnDetected', 'baseDN: "{{baseDN}}"', { baseDN: baseDN }) })
    }

    return baseDN
  } finally {
    if (configNode) {
      delete configNode._baseDNLookupPromise
    }
  }
}

module.exports.getAttributeFromEntryObject = getAttributeFromEntryObject
module.exports.getDefaultNamingContextFromResult = getDefaultNamingContextFromResult
