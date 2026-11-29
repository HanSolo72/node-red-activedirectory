'use strict'

const net = require('node:net')

function dnsDomain (value) {
  const domain = String(value || '').trim().replace(/\.$/, '').toLowerCase()
  if (net.isIP(domain) || !domain.includes('.')) return ''
  return domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) ? domain : ''
}

function domainFromBaseDN (value) {
  // Only accept an unescaped DNS-label DC suffix. Never infer a domain from
  // a controller hostname (dc01.example.com is not the account domain).
  const suffix = String(value || '').match(/(?:^|,)\s*(DC\s*=\s*[a-z0-9-]+(?:\s*,\s*DC\s*=\s*[a-z0-9-]+)*)\s*$/i)
  return suffix ? dnsDomain(suffix[1].split(',').map(part => part.split('=')[1].trim()).join('.')) : ''
}

module.exports = async function resolveBindIdentity (client, username, config, candidate) {
  const identity = String(username || '').trim()
  if (!identity || identity.includes('@') || identity.includes('\\') || /^\s*[a-z][a-z0-9-]*\s*=/i.test(identity)) return identity
  const discovery = candidate && candidate.discovery
  let domain = dnsDomain(config && config.discoveryDomain)
  if (!domain && discovery && discovery.direct === false) domain = dnsDomain(discovery.domain)
  if (!domain) domain = domainFromBaseDN(config && config.baseDN)
  if (!domain) {
    // RootDSE is read before sending a password, not after a rejected bind.
    const result = await client.search('', { scope: 'base', filter: '(objectClass=*)', attributes: ['defaultNamingContext'] })
    const entry = result && result.searchEntries && result.searchEntries[0]
    const key = entry && Object.keys(entry).find(key => key.toLowerCase() === 'defaultnamingcontext')
    const context = key && entry[key]
    domain = domainFromBaseDN(Array.isArray(context) ? context[0] : context)
  }
  if (!domain) throw new Error('Cannot determine the domain for a short bind username. Use a UPN, DOMAIN\\user or distinguished name, or configure the domain Base DN.')
  return identity + '@' + domain
}

module.exports.domainFromBaseDN = domainFromBaseDN
