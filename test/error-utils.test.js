'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const errors = require('../nodes/error-utils')

function classify (message) {
  return errors.createError(new Error(message), { operation: 'testOperation' }, true)
}

test('classifies AD invalid-credentials substatus values precisely', function () {
  assert.equal(classify('80090308: LdapErr: data 52e, v2580').code, 'INVALID_CREDENTIALS')
  assert.equal(classify('80090308: LdapErr: data 525, v2580').code, 'USER_NOT_FOUND')
  assert.equal(classify('80090308: LdapErr: data 52f, v65f4').code, 'ACCOUNT_RESTRICTION')
  assert.equal(classify('80090308: LdapErr: data 530, v2580').code, 'LOGON_TIME_RESTRICTION')
  assert.equal(classify('80090308: LdapErr: data 531, v2580').code, 'LOGON_WORKSTATION_RESTRICTION')
  assert.equal(classify('80090308: LdapErr: data 532, v2580').code, 'PASSWORD_EXPIRED')
  assert.equal(classify('80090308: LdapErr: data 533, v2580').code, 'ACCOUNT_DISABLED')
  assert.equal(classify('80090308: LdapErr: data 701, v2580').code, 'ACCOUNT_EXPIRED')
  assert.equal(classify('80090308: LdapErr: data 773, v2580').code, 'PASSWORD_MUST_CHANGE')
  assert.equal(classify('80090308: LdapErr: data 775, v2580').code, 'ACCOUNT_LOCKED')
})

test('classifies TLS, referral and connectivity errors', function () {
  assert.equal(classify("Hostname/IP does not match certificate's altnames").code, 'LDAP_TLS_CERTIFICATE_ERROR')
  assert.equal(classify('0000202B: RefErr: referral returned by server').code, 'LDAP_REFERRAL_ERROR')
  assert.equal(classify('getaddrinfo ENOTFOUND dc.example.com').code, 'LDAP_DNS_ERROR')
  assert.equal(classify('connect ECONNREFUSED 10.0.0.1:636').code, 'LDAP_CONNECTION_REFUSED')
  assert.equal(classify('operation timeout after 30000ms').code, 'LDAP_CONNECTION_TIMEOUT')
})

test('statusText knows account restriction', function () {
  assert.equal(errors.statusText('ACCOUNT_RESTRICTION'), 'account restriction')
})

test('authentication account-state helper treats restriction as account-state error', function () {
  assert.equal(errors.isAuthenticationAccountStateError('ACCOUNT_RESTRICTION'), true)
  assert.equal(errors.isAuthenticationAccountStateError('INVALID_CREDENTIALS'), false)
})


test('classifies missing account attributes and insufficient AD permissions clearly', function () {
  assert.equal(classify('Required Active Directory attribute userAccountControl was not returned for the resolved user.').code, 'USER_ACCOUNT_CONTROL_UNAVAILABLE')
  assert.equal(classify('Required Active Directory attribute lockoutTime was not returned for the resolved user.').code, 'LOCKOUT_TIME_UNAVAILABLE')
  assert.equal(classify('InsufficientAccessRightsError: LDAP error code 50').code, 'INSUFFICIENT_ACCESS_RIGHTS')
  assert.equal(classify('00002098: SecErr: DSID-03150F93, problem 4003 (INSUFF_ACCESS_RIGHTS), data 0').code, 'INSUFFICIENT_ACCESS_RIGHTS')
})

test('statusText knows permission-related errors', function () {
  assert.equal(errors.statusText('USER_ACCOUNT_CONTROL_UNAVAILABLE'), 'attribute unavailable')
  assert.equal(errors.statusText('LOCKOUT_TIME_UNAVAILABLE'), 'attribute unavailable')
  assert.equal(errors.statusText('INSUFFICIENT_ACCESS_RIGHTS'), 'insufficient permissions')
})

test('failover accepts only recognized transport failures', function () {
  for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ENOTFOUND', 'EAI_AGAIN']) {
    assert.equal(errors.isRetryableConnectionError(Object.assign(new Error('Connection failed'), { code })), true, code)
  }
  assert.equal(errors.isRetryableConnectionError(new Error('connect ECONNREFUSED mock-host')), true)
  assert.equal(errors.isRetryableConnectionError(new Error('Connection timeout')), true)
  assert.equal(errors.isRetryableConnectionError(Object.assign(new Error('Request timed out'), { name: 'TimeoutError' })), true)

  const terminalErrors = [
    null,
    new Error('Unknown failure'),
    new Error('LDAP operation time limit exceeded'),
    new Error('InvalidCredentials: data 52e, timeout policy'),
    Object.assign(new Error('Server rejected request after timeout'), { code: 49 }),
    Object.assign(new Error('Server rejected request after timeout'), { code: '50' }),
    Object.assign(new Error('Connection timeout'), { code: 'CERT_HAS_EXPIRED' }),
    new Error('Hostname/IP does not match certificate'),
    new Error('Referral returned by server')
  ]
  for (const error of terminalErrors) {
    assert.equal(errors.isRetryableConnectionError(error), false, String(error))
  }
})
