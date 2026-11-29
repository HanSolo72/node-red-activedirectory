'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const account = require('../nodes/lib/ad-account')
const objectTypes = require('../nodes/lib/ad-object-types')
const COMPUTED_LOCKOUT_ATTRIBUTE = 'msDS-User-Account-Control-Computed'

function fileTimeFromIso (isoString) {
  const unixMs = BigInt(Date.parse(isoString))
  return String((unixMs + 11644473600000n) * 10000n)
}

test('parseAdInteger supports strings, numbers, arrays and large integers', function () {
  assert.equal(account.parseAdInteger('66048'), 66048)
  assert.equal(account.parseAdInteger(['66048']), 66048)
  assert.equal(account.parseAdInteger(66048.9), 66048)
  assert.equal(account.parseAdInteger('9223372036854775807'), 9223372036854775807n)
  assert.equal(account.parseAdInteger('not-a-number'), null)
})

test('adFileTimeToIsoString converts AD FILETIME values and handles max values', function () {
  assert.equal(account.adFileTimeToIsoString('133201124606626668', false), '2023-02-05T23:14:20.662Z')
  assert.equal(account.adFileTimeToIsoString('9223372036854775807', true), null)
  assert.equal(account.adFileTimeToIsoString('0', false), null)
})

test('UAC helpers detect enabled, disabled and password-never-expires states', function () {
  assert.equal(account.getEnabledFromUserAccountControl({ userAccountControl: '512' }), true)
  assert.equal(account.getEnabledFromUserAccountControl({ userAccountControl: '514' }), false)
  assert.equal(account.getPasswordNeverExpiresFromUserAccountControl({ userAccountControl: '66048' }), true)

  assert.deepEqual(account.getUserAccountControlFlags('66050'), {
    raw: 66050,
    enabled: false,
    disabled: true,
    passwordNeverExpires: true
  })
})

function assertLocked (user, expected) {
  assert.equal(account.buildAccountStatus(user, false, 14).locked, expected)
  assert.equal(account.buildBasicSummary(user, 'user', null).locked, expected)
}

test('buildAccountStatus normalizes accountExpires special values without treating a missing lockout value as unlocked', function () {
  assert.deepEqual(account.buildAccountStatus({
    userAccountControl: '66048',
    lockoutTime: [],
    accountExpires: '9223372036854775807',
    lastLogonTimestamp: '134264972333286320',
    pwdLastSet: '133201124606626668'
  }, false, 14), {
    enabled: true,
    locked: null,
    passwordNeverExpires: true,
    accountExpires: false,
    lastLogonTimestamp: '2026-06-21T06:33:53.328Z',
    pwdLastSet: '2023-02-05T23:14:20.662Z'
  })
})

test('locked follows the computed lockout bit for an active lock', function () {
  assertLocked({
    userAccountControl: '512',
    lockoutTime: '134000000000000000',
    'msDS-User-Account-Control-Computed': '16'
  }, true)
  assertLocked({
    'msDS-User-Account-Control-Computed': 8388624
  }, true)
})

test('locked stays false after automatic unlock while lockoutTime remains positive', function () {
  assertLocked({
    userAccountControl: '512',
    lockoutTime: '134000000000000000',
    'msDS-User-Account-Control-Computed': '8388608'
  }, false)
})

test('a computed lockout value of zero is a known unlocked state', function () {
  assertLocked({
    lockoutTime: '0',
    'msDS-User-Account-Control-Computed': 0
  }, false)
  assertLocked({
    'msDS-User-Account-Control-Computed': '0'
  }, false)
})

test('locked keeps integer flag results and rejects values the FILETIME parser would accept', function () {
  assert.equal(account.parseAdInteger(16.9), 16)
  assert.equal(account.parseAdInteger('4294967312'), 4294967312)
  assertLocked({ 'msDS-User-Account-Control-Computed': 0 }, false)
  assertLocked({ 'msDS-User-Account-Control-Computed': '0' }, false)
  assertLocked({ 'msDS-User-Account-Control-Computed': 16 }, true)
  assertLocked({ 'msDS-User-Account-Control-Computed': '16' }, true)
  assertLocked({ 'msDS-User-Account-Control-Computed': ['0'] }, false)
  assertLocked({ 'msDS-User-Account-Control-Computed': ['16'] }, true)
})

test('computed account-control flags accept 2147483647 and reject 2147483648', function () {
  for (const value of [2147483647, '2147483647']) {
    const user = { 'msDS-User-Account-Control-Computed': value }
    assert.equal(account.buildAccountStatus(user, false, 14).locked, true)
    assert.equal(account.buildBasicSummary(user, 'user', null).locked, true)
  }

  for (const value of [2147483648, '2147483648']) {
    const user = { 'msDS-User-Account-Control-Computed': value }
    assert.equal(account.buildAccountStatus(user, false, 14).locked, null)
    assert.equal(account.buildBasicSummary(user, 'user', null).locked, null)
  }
})

test('locked is null when the computed lockout value is missing or invalid', function () {
  assertLocked({ lockoutTime: '134000000000000000' }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': [] }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': '' }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': 'not-a-number' }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': -1 }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': '-1' }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': 16.9 }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': '16.9' }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': 4294967295 }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': '4294967295' }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': 4294967312 }, null)
  assertLocked({ 'msDS-User-Account-Control-Computed': '4294967312' }, null)
})

test('object lookup requests the computed lockout attribute for account status and summary', function () {
  const accountStatusAttributes = objectTypes.getLookupAttributes('user', [], true, false, false, false, false, false)
  const summaryAttributes = objectTypes.getLookupAttributes('user', [], false, false, false, false, false, true)
  const passwordExpirationAttributes = objectTypes.getLookupAttributes('user', [], false, true, false, false, false, false)
  const neither = objectTypes.getLookupAttributes('user', [], false, false, false, false, false, false)
  const staleOnly = objectTypes.getLookupAttributes('user', [], false, false, false, false, true, false)

  assert.ok(accountStatusAttributes.includes(COMPUTED_LOCKOUT_ATTRIBUTE))
  assert.ok(summaryAttributes.includes(COMPUTED_LOCKOUT_ATTRIBUTE))
  assert.ok(passwordExpirationAttributes.includes(COMPUTED_LOCKOUT_ATTRIBUTE))
  assert.equal(neither.includes(COMPUTED_LOCKOUT_ATTRIBUTE), false)
  assert.equal(staleOnly.includes(COMPUTED_LOCKOUT_ATTRIBUTE), false)
})

test('buildPasswordExpirationStatus calculates expiration date, days and warning flag', function () {
  const originalNow = Date.now
  Date.now = function () { return Date.parse('2026-06-19T08:00:00.000Z') }

  try {
    assert.deepEqual(account.buildPasswordExpirationStatus({
      userAccountControl: '512',
      pwdLastSet: fileTimeFromIso('2026-06-01T08:00:00.000Z'),
      msDS_UserPasswordExpiryTimeComputed: undefined,
      'msDS-UserPasswordExpiryTimeComputed': fileTimeFromIso('2026-07-15T08:00:00.000Z')
    }, 14), {
      expires: true,
      passwordExpires: '2026-07-15T08:00:00.000Z',
      passwordExpiresInDays: 26,
      warning: false,
      warningThresholdDays: 14
    })
  } finally {
    Date.now = originalNow
  }
})

test('buildPasswordExpirationStatus handles password-never-expires and must-change states', function () {
  assert.deepEqual(account.buildPasswordExpirationStatus({
    userAccountControl: '66048',
    pwdLastSet: '133201124606626668',
    'msDS-UserPasswordExpiryTimeComputed': '9223372036854775807'
  }, 14), {
    expires: false,
    reason: 'PASSWORD_NEVER_EXPIRES',
    passwordExpires: false,
    passwordExpiresInDays: false,
    warning: false,
    warningThresholdDays: 14
  })

  assert.deepEqual(account.buildPasswordExpirationStatus({
    userAccountControl: '512',
    pwdLastSet: '0',
    'msDS-UserPasswordExpiryTimeComputed': '0'
  }, 14), {
    expires: true,
    reason: 'MUST_CHANGE_AT_NEXT_LOGON',
    passwordExpires: 'now',
    passwordExpiresInDays: 0,
    warning: true,
    warningThresholdDays: 14
  })
})

test('buildStaleStatus marks objects stale based on lastLogonTimestamp threshold', function () {
  const originalNow = Date.now
  Date.now = function () { return Date.parse('2026-08-15T00:00:00.000Z') }

  try {
    assert.deepEqual(account.buildStaleStatus({
      lastLogonTimestamp: fileTimeFromIso('2026-05-01T00:00:00.000Z')
    }, 90), {
      stale: true,
      lastLogonTimestamp: '2026-05-01T00:00:00.000Z',
      inactiveDays: 106,
      inactiveThresholdDays: 90
    })

    assert.deepEqual(account.buildStaleStatus({}, 90), {
      stale: true,
      reason: 'NO_LAST_LOGON_TIMESTAMP',
      lastLogonTimestamp: null,
      inactiveDays: false,
      inactiveThresholdDays: 90
    })
  } finally {
    Date.now = originalNow
  }
})
