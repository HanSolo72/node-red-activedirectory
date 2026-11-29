'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const valueUtils = require('../nodes/lib/ad-value-utils')

test('toBoolean handles common Node-RED style values', function () {
  assert.equal(valueUtils.toBoolean(true, false), true)
  assert.equal(valueUtils.toBoolean(false, true), false)
  assert.equal(valueUtils.toBoolean('true', false), true)
  assert.equal(valueUtils.toBoolean('1', false), true)
  assert.equal(valueUtils.toBoolean('yes', false), true)
  assert.equal(valueUtils.toBoolean('on', false), true)
  assert.equal(valueUtils.toBoolean('false', true), false)
  assert.equal(valueUtils.toBoolean('0', true), false)
  assert.equal(valueUtils.toBoolean('no', true), false)
  assert.equal(valueUtils.toBoolean('off', true), false)
  assert.equal(valueUtils.toBoolean(undefined, true), true)
})

test('parseAttributes and mergeAttributes normalize lists without changing order', function () {
  assert.deepEqual(valueUtils.parseAttributes('mail, department, mail, telephoneNumber'), [
    'mail',
    'department',
    'telephoneNumber'
  ])

  assert.deepEqual(valueUtils.parseAttributes(['mail', 'department, telephoneNumber']), [
    'mail',
    'department',
    'telephoneNumber'
  ])

  assert.deepEqual(valueUtils.mergeAttributes(['dn', 'mail'], ['mail', 'displayName'], ['DN', 'telephoneNumber']), [
    'dn',
    'mail',
    'displayName',
    'telephoneNumber'
  ])
})

test('normalizeOutputValue converts empty LDAP arrays to null', function () {
  assert.equal(valueUtils.normalizeOutputValue('homePhone', []), null)
  assert.equal(valueUtils.isEmptyLdapValue([]), true)
  assert.equal(valueUtils.isEmptyLdapValue(''), false)
})

test('normalizeOutputValue converts objectGUID buffers to readable GUID strings', function () {
  const bytes = Buffer.from([
    0x78, 0x56, 0x34, 0x12,
    0x34, 0x12,
    0x78, 0x56,
    0x90, 0xab,
    0xcd, 0xef, 0x12, 0x34, 0x56, 0x78
  ])

  assert.equal(valueUtils.normalizeOutputValue('objectGUID', bytes), '12345678-1234-5678-90ab-cdef12345678')
})

test('normalizeOutputValue converts objectSid buffers to readable SID strings', function () {
  const bytes = Buffer.from([
    0x01, 0x02,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x05,
    0x20, 0x00, 0x00, 0x00,
    0x20, 0x02, 0x00, 0x00
  ])

  assert.equal(valueUtils.normalizeOutputValue('objectSid', bytes), 'S-1-5-32-544')
})

test('normalizeObjectValues normalizes all supported attributes in an object', function () {
  const bytes = Buffer.from([
    0x78, 0x56, 0x34, 0x12,
    0x34, 0x12,
    0x78, 0x56,
    0x90, 0xab,
    0xcd, 0xef, 0x12, 0x34, 0x56, 0x78
  ])

  assert.deepEqual(valueUtils.normalizeObjectValues({
    objectGUID: bytes,
    mobile: [],
    mail: 'john.smith@example.com'
  }), {
    objectGUID: '12345678-1234-5678-90ab-cdef12345678',
    mobile: null,
    mail: 'john.smith@example.com'
  })
})

test('uniqueStrings removes duplicates case-insensitively and keeps first spelling', function () {
  assert.deepEqual(valueUtils.uniqueStrings(['Mail', 'mail', ' cn ', '', null, 'CN']), ['Mail', 'cn'])
})
