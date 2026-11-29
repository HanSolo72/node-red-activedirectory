'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const resolve = require('../nodes/bind-identity')

const noSearch = { search: async () => { throw new Error('Unexpected anonymous search') } }

test('short bind identity uses the discovered domain, not the selected controller', async () => {
  const candidate = { url: 'ldaps://dc01.example.test', discovery: { direct: false, domain: 'example.test' } }
  assert.equal(await resolve(noSearch, ' Alice ', { url: 'ldaps://example.test' }, candidate), 'Alice@example.test')
})

test('explicit domain and domain components of a search base qualify short names', async () => {
  assert.equal(await resolve(noSearch, 'alice', { discoveryDomain: 'EXAMPLE.TEST.' }), 'alice@example.test')
  assert.equal(await resolve(noSearch, 'alice', { baseDN: 'OU=People,DC=example,DC=test' }), 'alice@example.test')
  assert.equal(resolve.domainFromBaseDN('DC=company,OU=People,DC=example,DC=test'), 'example.test')
  assert.equal(resolve.domainFromBaseDN('CN=foo,DC=invalid\\,name,DC=test'), '')
})

test('UPN, down-level names and distinguished names remain unchanged', async () => {
  for (const name of ['alice@other.test', 'EXAMPLE\\alice', 'CN=Alice,OU=People,DC=example,DC=test']) {
    assert.equal(await resolve(noSearch, name, {}), name)
  }
})

test('a direct DC or IP URL uses anonymous RootDSE rather than guessing a UPN suffix', async () => {
  for (const url of ['ldaps://dc01.example.test', 'ldaps://192.0.2.1']) {
    let searches = 0
    const client = { search: async (base, options) => {
      searches++
      assert.equal(base, '')
      assert.equal(options.scope, 'base')
      return { searchEntries: [{ defaultNamingContext: ['DC=example,DC=test'] }] }
    } }
    assert.equal(await resolve(client, 'alice', { url }, { discovery: { domain: 'dc01.example.test', direct: true } }), 'alice@example.test')
    assert.equal(searches, 1)
  }
})

test('missing domain fails before a password bind; RootDSE transport errors are preserved', async () => {
  await assert.rejects(resolve({ search: async () => ({ searchEntries: [] }) }, 'alice', {}), /Cannot determine the domain/)
  const error = Object.assign(new Error('connection failed'), { code: 'ECONNRESET' })
  await assert.rejects(resolve({ search: async () => { throw error } }, 'alice', {}), failure => failure === error)
})
