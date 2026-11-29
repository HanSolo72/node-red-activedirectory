'use strict'

const fs = require('node:fs')
const path = require('node:path')

module.exports = function readTestDomain () {
  let domain = process.env.AD_TEST_DOMAIN
  if (!domain) {
    try {
      domain = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../.local-test/ad-test.json'), 'utf8').replace(/^\uFEFF/, '')).domain
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Check the JSON in .local-test/ad-test.json.')
    }
  }
  if (!domain) return ''
  if (typeof domain !== 'string') throw new Error('The AD test domain must be a DNS name.')
  domain = domain.trim().replace(/\.$/, '')
  if (domain.length > 253 || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    throw new Error('The AD test domain must be a DNS name.')
  }
  return domain
}
