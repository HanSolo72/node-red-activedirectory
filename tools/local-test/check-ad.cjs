'use strict'

// Read-only checks. No user/group objects are changed and no password is logged.
const dns = require('node:dns/promises')
const tls = require('node:tls')
const { createRequire } = require('node:module')
const path = require('node:path')
const readTestDomain = require('./ad-target.cjs')
const installed = createRequire(path.resolve(__dirname, '../../.local-test/runtime/node_modules/@hansolo72/node-red-activedirectory/package.json'))
const { Client } = installed('ldapts')
const ad = installed('./nodes/ad-client')

async function main () {
  console.log('Node.js:', process.version, '| native system CA:', process.execArgv.includes('--use-system-ca') || process.env.NODE_USE_SYSTEM_CA === '1', '| extra CA file:', Boolean(process.env.NODE_EXTRA_CA_CERTS))
  let domain
  try {
    domain = readTestDomain()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
    return
  }
  if (!domain) {
    console.error('Set AD_TEST_DOMAIN or configure .local-test/ad-test.json before checking AD.')
    process.exitCode = 1
    return
  }
  const records = await dns.resolveSrv('_ldap._tcp.dc._msdcs.' + domain)
  records.sort((a, b) => a.priority - b.priority || b.weight - a.weight)
  const host = records[0].name.replace(/\.$/, '')
  console.log('DNS SRV:', host, records[0].port)
  const client = new Client({ url: 'ldap://' + host + ':' + records[0].port, timeout: 5000, connectTimeout: 5000 })
  try {
    const result = await client.search('', { scope: 'base', filter: '(objectClass=*)', attributes: ['defaultNamingContext', 'dnsHostName'] })
    if (!result.searchEntries.length) throw new Error('RootDSE returned no entries')
    console.log('Live AD RootDSE:', JSON.stringify(result.searchEntries[0]))
  } finally {
    await client.unbind().catch(() => {})
  }
  const tlsReady = await new Promise(resolve => {
    let completed = false
    function finish (ready) {
      if (completed) return
      completed = true
      socket.destroy()
      resolve(ready)
    }
    const socket = tls.connect({ host, port: 636, servername: host, rejectUnauthorized: true })
    socket.setTimeout(5000)
    socket.once('secureConnect', () => { console.log('LDAPS certificate: trusted,', socket.getProtocol()); finish(true) })
    socket.once('error', error => { if (!completed) console.log('LDAPS unavailable with strict certificate validation:', error.code); finish(false) })
    socket.once('timeout', () => { if (!completed) console.log('LDAPS timed out'); finish(false) })
  })
  if (!tlsReady) throw new Error('Verified LDAPS is required. Check the domain CA in the Windows trusted store and enable --use-system-ca.')
  if (!process.env.AD_TEST_USERNAME || !process.env.AD_TEST_PASSWORD) {
    console.log('SKIPPED: authenticated package connection test (AD_TEST_USERNAME / AD_TEST_PASSWORD missing). Windows domain membership does not supply LDAP simple-bind credentials.')
    return
  }
  const result = await ad.testConnection({ url: 'ldaps://' + host + ':636', baseDN: '', tlsEnabled: true, rejectUnauthorized: true, credentials: { username: process.env.AD_TEST_USERNAME, password: process.env.AD_TEST_PASSWORD } })
  if (!result.connected) throw new Error('Authenticated connection test failed')
  console.log('Authenticated package connection test: PASS')
}

main().catch(error => { console.error('AD readiness check failed:', error.code || error.name); process.exitCode = 1 })
