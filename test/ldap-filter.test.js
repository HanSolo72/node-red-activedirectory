'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { BerWriter, EqualityFilter, FilterParser } = require('ldapts')
const compile = require('../nodes/ldap-filter')

function wire (filter) {
  const writer = new BerWriter()
  ;(typeof filter === 'string' ? FilterParser.parseString(filter) : filter).write(writer)
  return writer.buffer
}

test('binary RFC4515 equality values preserve every octet on the wire', () => {
  const bytes = Buffer.from([0, 1, 42, 40, 41, 92, 127, 128, 195, 255])
  const filter = '(objectSid=' + Array.from(bytes, byte => '\\' + byte.toString(16).padStart(2, '0')).join('') + ')'
  assert.deepEqual(wire(compile(filter)), wire(new EqualityFilter({ attribute: 'objectSid', value: bytes })))
})

for (const [escaped, literal] of [
  ['(cn=M\\c3\\bcller)', '(cn=Müller)'],
  ['(&(objectClass=group)(!(cn=Gr\\c3\\bcnen))(|(cn=Müller)(cn=G\\c3\\a4ste)))', '(&(objectClass=group)(!(cn=Grünen))(|(cn=Müller)(cn=Gäste)))'],
  ['(cn=Günter\\c3\\9f)', '(cn=Günterß)'],
  ['(cn=M\\c3\\bcl*\\2a)', '(cn=Mül*\\2a)'],
  ['(memberOf:1.2.840.113556.1.4.1941:=CN=G\\c3\\a4ste,DC=example,DC=test)', '(memberOf:1.2.840.113556.1.4.1941:=CN=Gäste,DC=example,DC=test)']
]) {
  test('escaped UTF-8 matches literal Unicode BER: ' + escaped, () => {
    assert.deepEqual(wire(compile(escaped)), wire(literal))
  })
}

test('private-use marker characters in real input cannot collide with escaped bytes', () => {
  const value = Buffer.concat([Buffer.from('\uE000\uE000literal'), Buffer.from([128])])
  assert.deepEqual(wire(compile('(cn=\uE000\uE000literal\\80)')), wire(new EqualityFilter({ attribute: 'cn', value })))
})

test('ASCII filters and precompiled objects are unchanged; malformed escapes still fail', () => {
  assert.equal(compile('(cn=literal\\2a)'), '(cn=literal\\2a)')
  const filter = new EqualityFilter({ attribute: 'cn', value: 'unchanged' })
  assert.equal(compile(filter), filter)
  assert.throws(() => compile('(cn=\\80\\zz)'), /Invalid escaped/)
})
