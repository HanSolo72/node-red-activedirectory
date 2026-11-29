'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../..')
const prefix = 'local-ad-live-'
const tabId = prefix + 'tab'
const base = 'http://127.0.0.1:18880'

function processScript (name) {
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, name + '.ps1')], { cwd: root, windowsHide: true, stdio: 'ignore', timeout: 30000 })
  return 'Local test runtime: ' + name + '\n'
}
async function request (route, options = {}) {
  const response = await fetch(base + route, { ...options, signal: AbortSignal.timeout(300000) })
  if (!response.ok) throw new Error(route + ': HTTP ' + response.status + ' ' + await response.text())
  return response
}
async function ready () {
  for (let i = 0; i < 40; i++) {
    try { await request('/'); return } catch { await delay(500) }
  }
  throw new Error('Test runtime did not start')
}
async function deploy (transform) {
  const current = await (await request('/flows', { headers: { 'Node-RED-API-Version': 'v2' } })).json()
  await request('/flows', { method: 'POST', headers: { 'Node-RED-API-Version': 'v2', 'Node-RED-Deployment-Type': 'nodes', 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: current.rev, flows: transform(current.flows) }) })
}
async function main () {
  const nodeDir = path.join(root, '.local-test/runtime/nodes')
  const shim = path.join(nodeDir, 'live-readonly.js')
  const html = path.join(nodeDir, 'live-readonly.html')
  await fs.mkdir(nodeDir, { recursive: true })
  // Refuse to overwrite any pre-existing helper, including an interrupted run.
  await fs.writeFile(shim, "module.exports = require('../../../tools/local-test/live-readonly.cjs')\n", { flag: 'wx' })
  let deployed = false
  let htmlCreated = false
  try {
    await fs.writeFile(html, '<script type="text/javascript">RED.nodes.registerType("local-ad-live-result",{category:"function",defaults:{name:{value:""},branch:{value:"single"}},inputs:1,outputs:0,label:function(){return "Local read-only result"}});</script>', { flag: 'wx' })
    htmlCreated = true
    process.stdout.write(processScript('stop'))
    process.stdout.write(processScript('start'))
    await ready()
    const sink = branch => prefix + 'result-' + branch
    const flows = [
      { id: tabId, type: 'tab', label: 'Temporary read-only AD verification' },
      ...['single', 'success', 'negative'].map(branch => ({ id: sink(branch), type: 'local-ad-live-result', z: tabId, branch, wires: [] })),
      ...[['lookup', 'ms-ad-object-lookup'], ['lookup-path', 'ms-ad-object-lookup'], ['ldap', 'ms-ad-ldap-query'], ['auth', 'ms-ad-authenticate-user'], ['membership', 'ms-ad-is-user-member-of']].map(([name, type]) => ({ id: prefix + name, type, z: tabId, name: 'Read-only live test: ' + name, configName: 'local-ad-smoke-config', ...(name === 'lookup-path' ? { customInputPaths: true, searchValueProperty: 'input.identity', outputProperty: 'result.data' } : {}), wires: ['auth', 'membership'].includes(name) ? [[sink('success')], [sink('negative')]] : [[sink('single')]] }))
    ]
    await deploy(existing => {
      assert.ok(!existing.some(node => String(node.id).startsWith(prefix)), 'Live test IDs already exist')
      return [...existing, ...flows]
    })
    deployed = true
    const report = await (await request('/local-ad-live/run', { method: 'POST' })).json()
    await fs.writeFile(path.join(root, '.local-test/live-readonly-report.json'), JSON.stringify(report, null, 2) + '\n')
    for (const result of report.cases) console.log(result.status + ': ' + result.name + (result.reason ? ' | ' + result.reason : ''))
    console.log(JSON.stringify({ packageVersion: report.packageVersion, passed: report.passed, failed: report.failed, skipped: report.skipped, fixtures: report.fixtures, directoryWrites: report.directoryWrites, writeAttemptsBlocked: report.writeAttemptsBlocked }))
    if (report.failed) process.exitCode = 1
  } finally {
    if (deployed) await deploy(existing => existing.filter(node => !String(node.id).startsWith(prefix)))
    await fs.unlink(shim)
    if (htmlCreated) await fs.unlink(html).catch(error => { if (error.code !== 'ENOENT') throw error })
    // A fresh process removes the temporary endpoint and releases credentials.
    process.stdout.write(processScript('stop'))
    process.stdout.write(processScript('start'))
    await ready()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
