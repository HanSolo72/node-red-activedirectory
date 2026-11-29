'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const pkg = require('../package.json')

test('runtime and editor register only the eight namespaced types and reference the namespaced config', () => {
  const expected = ['ms-ad-config', 'ms-ad-object-lookup', 'ms-ad-authenticate-user', 'ms-ad-is-user-member-of', 'ms-ad-ldap-query', 'ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute']
  assert.deepEqual(Object.keys(pkg['node-red'].nodes), expected)
  const runtime = [], editor = {}
  for (const [type, file] of Object.entries(pkg['node-red'].nodes)) {
    require(path.join('..', file))({ nodes: { registerType: name => runtime.push(name) } })
    const html = fs.readFileSync(path.join(__dirname, '..', file.replace(/\.js$/, '.html')), 'utf8')
    const script = html.match(/<script type="text\/javascript">([\s\S]*?)<\/script>/)[1]
    vm.runInNewContext(script, { RED: { nodes: { registerType: (name, definition) => { editor[name] = definition } } }, HanSoloAdEditor: { text: (namespace, key, fallback) => fallback } })
    assert.ok(editor[type])
    if (type !== 'ms-ad-config') assert.equal(editor[type].defaults.configName.type, 'ms-ad-config')
  }
  assert.deepEqual(runtime, expected)
  assert.deepEqual(Object.keys(editor), expected)
})

test('connection-test button uses the namespaced route under a custom admin root and its permission guard', async t => {
  const client = require('../nodes/ad-client')
  const check = t.mock.method(client, 'testConnection', async config => ({ connected: true, url: config.url }))
  const guard = () => {}
  let route, handler, permission, definition, click, ajax
  require('../nodes/config')({ nodes: { registerType: () => {}, getNode: () => null }, auth: { needsPermission: name => { permission = name; return guard } }, httpAdmin: { post: (url, middleware, fn) => { route = url; assert.equal(middleware, guard); handler = fn } } })
  const element = { on: (event, fn) => { if (event === 'click') click = fn }, attr: () => {}, val: () => '', is: () => true, html: () => '', addClass: () => {}, text: () => {}, css: () => {}, show: () => {} }
  const $ = selector => ({ ...element, val: () => selector === '#node-config-input-protocol' ? 'ldaps' : selector === '#node-config-input-host' ? 'example.invalid' : '' })
  $.ajax = options => { ajax = options }
  const html = fs.readFileSync(path.join(__dirname, '../nodes/config.html'), 'utf8')
  vm.runInNewContext(html.match(/<script type="text\/javascript">([\s\S]*?)<\/script>/)[1], { $, RED: { nodes: { registerType: (name, value) => { definition = value } } }, HanSoloAdEditor: { prepareDependencies: () => {} } })
  definition.oneditprepare.call({ id: 'config' })
  click({ preventDefault: () => {} })
  assert.equal(route, '/ms-ad/config/test')
  assert.equal(permission, 'ms-ad-config.write')
  assert.equal(ajax.type, 'POST')
  assert.equal(new URL(ajax.url, 'http://localhost/custom-admin/').pathname, '/custom-admin' + route)
  let response
  await handler({ body: JSON.parse(ajax.data) }, { json: value => { response = value } })
  assert.equal(response.connected, true)
  assert.equal(response.url, 'ldaps://example.invalid')
  assert.equal(definition.defaults.protocol.value, 'ldaps')
  assert.equal(definition.defaults.url, undefined)
  assert.equal(definition.defaults.host.validate('ldaps://example.invalid'), false)
  assert.equal(definition.defaults.port.validate('65536'), false)
  assert.equal(check.mock.callCount(), 1)
})
