'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const connection = require('../nodes/connection-settings')

test('connection fields select secure defaults and custom ports without reading legacy URLs', () => {
  assert.deepEqual(connection({host:' example.com '}), {protocol:'ldaps',host:'example.com',port:'',url:'ldaps://example.com'})
  assert.equal(connection({protocol:'ldap',host:'dc01.example.com'}).url, 'ldap://dc01.example.com')
  assert.equal(connection({protocol:'ldaps',host:'192.0.2.10',port:' 1636 '}).url, 'ldaps://192.0.2.10:1636')
  assert.equal(connection({host:'dc01',port:65535}).port, '65535')
  assert.throws(() => connection({url:'ldaps://old.example.com'}))
  for (const host of ['', 'ldaps://example.com', 'example.com:636', 'user@example.com', 'example.com/path', 'example.com?x', 'bad host', '-invalid']) assert.throws(() => connection({host}))
  for (const port of ['0','65536','1.5','1e3','-1','389/path']) assert.throws(() => connection({host:'example.com',port}))
  assert.throws(() => connection({host:'example.com',protocol:'https'}))
})

test('runtime config derives URL and reports invalid fields without throwing during deployment', () => {
  let Constructor
  const errors = []
  require('../nodes/config')({nodes:{registerType:(name,ctor)=>{Constructor=ctor},createNode:node=>{node.status=()=>{};node.error=message=>errors.push(message)}}})
  const node = new Constructor({protocol:'ldap',host:'dc.example.com',port:'1389'})
  assert.equal(node.url,'ldap://dc.example.com:1389')
  const invalid = new Constructor({url:'ldaps://old.example.com'})
  assert.equal(invalid.url,'')
  assert.equal(errors.length,1)
})

test('connection test uses saved new fields and credentials, and rejects invalid edits before LDAP', async t => {
  const client = require('../nodes/ad-client')
  const calls = t.mock.method(client,'testConnection',async cfg=>({connected:true,url:cfg.url}))
  const saved={protocol:'ldaps',host:'saved.example.com',port:'',credentials:{username:'fixture',password:'test-only'}}
  let handler
  require('../nodes/config')({nodes:{registerType:()=>{},getNode:()=>saved},httpAdmin:{post:(url,guard,fn)=>{handler=fn}}})
  let result, status=200
  const res={json:value=>{result=value},status:value=>{status=value;return res}}
  await handler({body:{id:'saved',password:'__PWRD__'}},res)
  assert.equal(result.url,'ldaps://saved.example.com')
  assert.equal(calls.mock.calls[0].arguments[0].credentials.password,'test-only')
  await handler({body:{id:'saved',protocol:'ldap',host:'new.example.com',port:'1389'}},res)
  assert.equal(result.url,'ldap://new.example.com:1389')
  await handler({body:{id:'saved',host:''}},res)
  assert.equal(status,500)
  assert.equal(calls.mock.callCount(),2)
})
