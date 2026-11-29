'use strict'

function normalizeConnection (config) {
  const protocol = config.protocol === undefined || config.protocol === '' ? 'ldaps' : config.protocol
  if (protocol !== 'ldap' && protocol !== 'ldaps') throw new Error('Select LDAP or LDAPS.')
  const host = String(config.host || '').trim()
  if (!host || host.length > 253 || !host.replace(/\.$/, '').split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    throw new Error('Enter a domain, DC hostname or IPv4 address without protocol, port or path.')
  }
  const port = config.port === undefined || config.port === null ? '' : String(config.port).trim()
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error('Port must be empty or an integer from 1 to 65535.')
  return { protocol, host, port: port ? String(Number(port)) : '', url: protocol + '://' + host + (port ? ':' + Number(port) : '') }
}

module.exports = normalizeConnection
