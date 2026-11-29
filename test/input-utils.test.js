'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const inputUtils = require('../nodes/input-utils')
const RED = { util: require('@node-red/util').util }

test('custom input paths are opt-in and inactive saved paths are ignored', () => {
  for (const customInputPaths of [undefined, false]) {
    for (const [property, standard] of [['userProperty', 'ad.user'], ['groupProperty', 'ad.group'], ['valueProperty', 'ad.value']]) {
      assert.equal(inputUtils.inputPath({ customInputPaths, [property]: 'payload.old' }, property, standard), standard)
    }
  }
})

test('active custom input paths normalize msg prefixes and fall back when empty', () => {
  for (const [property, standard] of [['userProperty', 'ad.user'], ['groupProperty', 'ad.group'], ['valueProperty', 'ad.value']]) {
    assert.equal(inputUtils.inputPath({ customInputPaths: true, [property]: ' msg.payload[0].value ' }, property, standard), 'payload[0].value')
    for (const empty of [undefined, '', '  ']) {
      assert.equal(inputUtils.inputPath({ customInputPaths: true, [property]: empty }, property, standard), standard)
    }
  }
})

test('missing or null parent properties use defaults without changing the message', () => {
  for (const msg of [{}, { ad: null }, { payload: { employee: null } }]) {
    const original = structuredClone(msg)
    assert.equal(inputUtils.resolve(RED, msg, 'action', 'disable'), 'disable')
    assert.equal(inputUtils.resolveBoolean(RED, msg, 'dryRun', true, true), true)
    assert.equal(inputUtils.getProperty(RED, msg, 'payload.employee.login', 'fallback'), 'fallback')
    assert.deepEqual(msg, original)
  }
})

test('real Node-RED bracket paths preserve values and tolerate missing array entries', () => {
  const msg = { records: [{ 'login.name': 'alice', enabled: false, count: 0 }] }
  assert.equal(inputUtils.getProperty(RED, msg, 'msg.records[0]["login.name"]'), 'alice')
  assert.equal(inputUtils.getProperty(RED, msg, 'records[0].enabled', true), false)
  assert.equal(inputUtils.getProperty(RED, msg, 'records[0].count', 10), 0)
  assert.equal(inputUtils.getProperty(RED, msg, 'records[1].name', 'fallback'), 'fallback')
})

test('property paths are relative to msg and may optionally include the msg prefix', () => {
  const msg = {
    ad: { user: 'alice' },
    payload: { employee: { login: 'bob' } }
  }

  assert.equal(inputUtils.normalizePropertyPath('msg.ad.user'), 'ad.user')
  assert.equal(inputUtils.normalizePropertyPath(' ad.user '), 'ad.user')
  assert.equal(inputUtils.getProperty(RED, msg, 'ad.user'), 'alice')
  assert.equal(inputUtils.getProperty(RED, msg, 'msg.payload.employee.login'), 'bob')
  assert.equal(inputUtils.getProperty(RED, msg, 'missing.path', 'fallback'), 'fallback')
})

test('fixed control overrides live below msg.ad and preserve false and zero values', () => {
  const msg = {
    ad: {
      dryRun: false,
      sizeLimit: 0,
      scope: 'sub'
    }
  }

  assert.equal(inputUtils.getOverride(RED, msg, 'dryRun', true), false)
  assert.equal(inputUtils.getOverride(RED, msg, 'sizeLimit', 100), 0)
  assert.equal(inputUtils.resolve(RED, msg, 'scope', 'base'), 'sub')
  assert.equal(inputUtils.resolve(RED, {}, 'scope', 'base'), 'base')
})

test('boolean values are normalized consistently', () => {
  assert.equal(inputUtils.toBoolean(true, false), true)
  assert.equal(inputUtils.toBoolean('true', false), true)
  assert.equal(inputUtils.toBoolean('1', false), true)
  assert.equal(inputUtils.toBoolean('yes', false), true)
  assert.equal(inputUtils.toBoolean('on', false), true)
  assert.equal(inputUtils.toBoolean(false, true), false)
  assert.equal(inputUtils.toBoolean('false', true), false)
  assert.equal(inputUtils.toBoolean('0', true), false)
  assert.equal(inputUtils.toBoolean('no', true), false)
  assert.equal(inputUtils.toBoolean('off', true), false)
  assert.equal(inputUtils.toBoolean('invalid', true), true)
})

test('integer values are normalized consistently with optional bounds', () => {
  assert.equal(inputUtils.toInteger('25', 10), 25)
  assert.equal(inputUtils.toInteger(4.9, 10), 4)
  assert.equal(inputUtils.toInteger('invalid', 10), 10)
  assert.equal(inputUtils.toInteger(0, 10, { min: 0 }), 0)
  assert.equal(inputUtils.toInteger(-1, 10, { min: 0 }), 10)
  assert.equal(inputUtils.toInteger(101, 10, { max: 100 }), 10)
})

test('list values accept arrays and comma-separated strings', () => {
  assert.deepEqual(inputUtils.toList([' mail ', '', 'displayName']), ['mail', 'displayName'])
  assert.deepEqual(inputUtils.toList('mail, displayName, userPrincipalName'), ['mail', 'displayName', 'userPrincipalName'])
  assert.deepEqual(inputUtils.toList(''), [])
})
