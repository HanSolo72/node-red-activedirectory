'use strict'

const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const readTestDomain = require('./ad-target.cjs')
const base = 'http://127.0.0.1:18880'
const prefix = 'local-ad-smoke-'

async function request (route, options = {}) {
  const response = await fetch(base + route, { ...options, signal: AbortSignal.timeout(5000) })
  assert.ok(response.ok, route + ': HTTP ' + response.status)
  return response
}

async function main () {
  let ready = false
  for (let i = 0; i < 30; i++) {
    try { await request('/'); ready = true; break } catch { await delay(500) }
  }
  assert.ok(ready, 'Local Node-RED must start')
  const modules = await (await request('/nodes', { headers: { Accept: 'application/json' } })).json()
  const installed = modules.filter(module => module.module === '@hansolo72/node-red-activedirectory')
  assert.ok(installed.length, 'TGZ package must be loaded')
  const types = installed.flatMap(node => node.types)
  const expected = ['ms-ad-config', 'ms-ad-object-lookup', 'ms-ad-authenticate-user', 'ms-ad-is-user-member-of', 'ms-ad-ldap-query', 'ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute']
  for (const type of expected) assert.ok(types.includes(type), type + ' must be registered')
  const editor = await (await request('/nodes', { headers: { Accept: 'text/html' } })).text()
  for (const type of expected) assert.ok(editor.includes('data-template-name="' + type + '"'), type + ' editor template must be served')
  const original = await (await request('/flows', { headers: { 'Node-RED-API-Version': 'v2' } })).json()
  const tab = { id: prefix + 'tab', type: 'tab', label: 'Local package smoke (no AD writes)', disabled: false }
  const domain = readTestDomain() || 'example.invalid'
  const config = { id: prefix + 'config', type: 'ms-ad-config', name: 'Local AD test', protocol: 'ldaps', host: domain, port: '', baseDN: '', tlsEnabled: true, rejectUnauthorized: true }
  const flows = [tab, config, ...expected.filter(type => type !== 'ms-ad-config').map((type, index) => ({ id: prefix + index, type, z: tab.id, name: 'Smoke: ' + type, configName: config.id, x: 250, y: 60 + index * 60, wires: [[]] }))]
  // No inject nodes: deploying these nodes never performs an AD operation.
  const ownedIds = new Set(flows.map(node => node.id))
  for (const previous of original.flows.filter(node => String(node.id).startsWith(prefix))) {
    assert.ok(flows.some(node => node.id === previous.id && node.type === previous.type), 'Unrecognized smoke ID; refusing to replace it')
  }
  // Preserve edited smoke nodes and saved config credentials on subsequent runs.
  // A node label is a user-editable name, never an authentication status.
  const smokeFlows = flows.map(node => {
    const previous = original.flows.find(existing => existing.id === node.id)
    if (!previous) return node
    return previous
  })
  await request('/flows', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Node-RED-API-Version': 'v2', 'Node-RED-Deployment-Type': 'nodes' }, body: JSON.stringify({ rev: original.rev, flows: [...original.flows.filter(node => !ownedIds.has(node.id)), ...smokeFlows] }) })
  const deployed = await (await request('/flows')).json()
  for (const node of flows) assert.ok(deployed.some(candidate => candidate.id === node.id && candidate.type === node.type), node.type + ' must deploy')
  console.log('PASS: editor HTTP, all 8 runtime registrations, all 8 editor templates, deploy/readback of all AD nodes. No AD operations triggered.')
  console.log('Installed package version:', installed[0].version)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
