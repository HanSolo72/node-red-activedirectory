'use strict'

const dns = require('dns').promises
const net = require('net')

function trimTrailingDot (value) {
  return String(value || '').trim().replace(/\.$/, '')
}

function normalizeDomain (value) {
  return trimTrailingDot(value).toLowerCase()
}

function parseUrl (url) {
  try {
    return new URL(String(url || ''))
  } catch (e) {
    throw new Error('Invalid LDAP URL: ' + String(url || ''))
  }
}

function defaultPortForProtocol (protocol) {
  return String(protocol || '').toLowerCase() === 'ldaps:' ? '636' : '389'
}

function cloneTlsOptions (tlsOptions) {
  if (!tlsOptions) {
    return undefined
  }

  const result = Object.assign({}, tlsOptions)

  if (Array.isArray(tlsOptions.ca)) {
    result.ca = tlsOptions.ca.slice()
  }

  return result
}

function buildUrl (parsedUrl, host, port) {
  const protocol = parsedUrl.protocol || 'ldap:'

  return protocol + '//' + host + ':' + port
}

function getDiscoveryDomain (clientConfig, parsedUrl) {
  const configuredDomain = normalizeDomain(clientConfig.discoveryDomain)

  if (configuredDomain) {
    return configuredDomain
  }

  return normalizeDomain(parsedUrl.hostname)
}

function buildSrvNames (domain, site) {
  const result = []
  const cleanDomain = normalizeDomain(domain)
  const cleanSite = String(site || '').trim()

  if (!cleanDomain) {
    return result
  }

  if (cleanSite) {
    result.push('_ldap._tcp.' + cleanSite + '._sites.dc._msdcs.' + cleanDomain)
  }

  result.push('_ldap._tcp.dc._msdcs.' + cleanDomain)
  result.push('_ldap._tcp.' + cleanDomain)
  return result
}

function sortSrvRecords (records) {
  return (records || []).slice().sort(function (a, b) {
    if (a.priority !== b.priority) {
      return a.priority - b.priority
    }

    if (a.weight !== b.weight) {
      return b.weight - a.weight
    }

    return String(a.name || '').localeCompare(String(b.name || ''))
  })
}

async function resolveDomainControllers (domain, site) {
  const srvNames = buildSrvNames(domain, site)
  const errors = []

  for (let i = 0; i < srvNames.length; i++) {
    const srvName = srvNames[i]

    try {
      const records = await dns.resolveSrv(srvName)

      if (records && records.length > 0) {
        return {
          srvName: srvName,
          records: sortSrvRecords(records),
          errors: errors
        }
      }
    } catch (e) {
      errors.push({ srvName: srvName, message: e.message })
    }
  }

  return {
    srvName: false,
    records: [],
    errors: errors
  }
}

function createDirectCandidate (clientConfig, parsedUrl, discovery) {
  return {
    url: String(clientConfig.url || ''),
    tlsOptions: cloneTlsOptions(clientConfig.tlsOptions),
    discovery: Object.assign({
      enabled: false,
      direct: true,
      host: parsedUrl.hostname || false
    }, discovery || {})
  }
}

function shouldAttemptAutomaticDiscovery (domain) {
  const cleanDomain = normalizeDomain(domain)

  if (!cleanDomain || net.isIP(cleanDomain)) {
    return false
  }

  if (cleanDomain === 'localhost') {
    return false
  }

  return cleanDomain.indexOf('.') > 0
}

async function getCandidateConfigs (clientConfig) {
  if (!clientConfig || !clientConfig.url) {
    throw new Error('No LDAP URL configured')
  }

  const parsedUrl = parseUrl(clientConfig.url)
  const domain = getDiscoveryDomain(clientConfig, parsedUrl)
  const directCandidate = createDirectCandidate(clientConfig, parsedUrl)

  if (!shouldAttemptAutomaticDiscovery(domain)) {
    return [directCandidate]
  }

  const site = String(clientConfig.discoverySite || '').trim()
  const port = parsedUrl.port || defaultPortForProtocol(parsedUrl.protocol)
  const resolved = await resolveDomainControllers(domain, site)

  if (!resolved.records || resolved.records.length === 0) {
    directCandidate.discovery = {
      enabled: true,
      automatic: true,
      fallbackToDirect: true,
      reason: 'No domain controller SRV records found for URL host',
      domain: domain,
      host: parsedUrl.hostname || false,
      errors: resolved.errors
    }

    return [directCandidate]
  }

  return resolved.records.map(function (record) {
    const host = trimTrailingDot(record.name)

    return {
      url: buildUrl(parsedUrl, host, port),
      tlsOptions: cloneTlsOptions(clientConfig.tlsOptions),
      discovery: {
        enabled: true,
        automatic: true,
        domain: domain,
        site: site || false,
        srvName: resolved.srvName,
        host: host,
        port: Number(port),
        priority: record.priority,
        weight: record.weight,
        direct: false
      }
    }
  })
}

function summarizeCandidates (candidates) {
  return (candidates || []).map(function (candidate) {
    return {
      url: candidate.url,
      discovery: candidate.discovery || false
    }
  })
}

module.exports = {
  getCandidateConfigs: getCandidateConfigs,
  summarizeCandidates: summarizeCandidates,
  resolveDomainControllers: resolveDomainControllers
}
