'use strict'

const fs = require('node:fs')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { checkPack, parsePackOutput } = require('./check-pack')
const registry = 'https://registry.npmjs.org/'
const packageName = '@hansolo72/node-red-activedirectory'

function validateRelease (pkg, tag, lock) {
  if (pkg.name !== packageName) throw new Error('Unexpected package name')
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pkg.version)) throw new Error('Only stable numeric versions are published automatically')
  if (tag !== 'v' + pkg.version) throw new Error('Release tag must exactly match v' + pkg.version)
  if (lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) throw new Error('Lockfile version differs')
  if (pkg.private || pkg.publishConfig?.access !== 'public') throw new Error('Expected a public package')
  const expectedRepo = 'git+https://github.com/HanSolo72/node-red-activedirectory.git'
  if (pkg.repository?.url !== expectedRepo) throw new Error('Unexpected repository URL')
}

function hash (bytes, algorithm = 'sha256', encoding = 'hex') {
  return crypto.createHash(algorithm).update(bytes).digest(encoding)
}

function verifyBytes (bytes, manifest, expectedSha256) {
  if (manifest.integrity !== 'sha512-' + hash(bytes, 'sha512', 'base64')) throw new Error('Archive integrity mismatch')
  if (expectedSha256 && hash(bytes) !== expectedSha256) throw new Error('Artifact differs from the build job')
  return hash(bytes)
}

function inspectArchive (manifestFile, expectedSha256) {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  const manifest = parsePackOutput(fs.readFileSync(manifestFile, 'utf8'))
  const errors = checkPack(manifest, pkg)
  if (errors.length) throw new Error(errors.join('\n'))
  if (!/^[a-z0-9][a-z0-9._-]*\.tgz$/.test(manifest.filename)) throw new Error('Invalid archive filename')
  const bytes = fs.readFileSync(manifest.filename)
  const sha256 = verifyBytes(bytes, manifest, expectedSha256)
  const tar = args => execFileSync('tar', args, { maxBuffer: 16 * 1024 * 1024 })
  const entries = tar(['-tzf', manifest.filename]).toString().trim().split(/\r?\n/)
  const expected = manifest.files.map(f => 'package/' + f.path).sort()
  if (JSON.stringify(entries.slice().sort()) !== JSON.stringify(expected)) throw new Error('Tar entries differ from the package manifest')
  for (const entry of entries) {
    if (!entry.startsWith('package/') || entry.split('/').includes('..') || entry.includes('\\')) throw new Error('Unsafe tar entry')
    const source = entry.slice('package/'.length)
    const content = tar(['-xOzf', manifest.filename, entry])
    if (!content.equals(fs.readFileSync(source))) throw new Error('Archive does not match checkout: ' + source)
  }
  return { manifest, bytes, sha256 }
}

async function request (url) {
  return fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'Cache-Control': 'no-cache' } })
}

async function requireUnusedVersion (pkg) {
  const response = await request(registry + encodeURIComponent(pkg.name) + '/' + encodeURIComponent(pkg.version))
  if (response.status === 404) return
  if (response.ok) throw new Error('This npm version already exists; never republish it')
  throw new Error('Cannot confirm version availability: HTTP ' + response.status)
}

async function verifyPublished (manifest, bytes) {
  // npm may hold accepted uploads for scanning. Poll reads only, never repeat a publish.
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request(registry + encodeURIComponent(manifest.name))
    if (response.ok) {
      const metadata = await response.json()
      const version = metadata.versions?.[manifest.version]
      if (version) {
        if (version.dist.integrity !== manifest.integrity) throw new Error('Published integrity differs from the tested archive')
        const url = new URL(version.dist.tarball)
        if (url.origin !== new URL(registry).origin) throw new Error('Unexpected registry archive origin')
        const archive = await request(url)
        if (!archive.ok) throw new Error('Archive download failed: HTTP ' + archive.status)
        if (!Buffer.from(await archive.arrayBuffer()).equals(bytes)) throw new Error('Published archive bytes differ')
        if (metadata['dist-tags']?.latest !== manifest.version) throw new Error('latest does not point to this release')
        console.log('Verified public npm version, latest tag and exact TGZ bytes: ' + manifest.version)
        return
      }
    } else if (response.status !== 404 && response.status !== 429 && response.status < 500) {
      throw new Error('Registry verification failed: HTTP ' + response.status)
    }
    console.log('Waiting for npm availability (' + (attempt + 1) + '/40)')
    await new Promise(resolve => setTimeout(resolve, 30000))
  }
  throw new Error('npm accepted the upload but availability was not confirmed within 20 minutes. Inspect registry status; do not republish blindly.')
}

async function main () {
  const mode = process.argv[2]
  if (mode === 'preflight') {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'))
    validateRelease(pkg, process.env.RELEASE_TAG, lock)
    await requireUnusedVersion(pkg)
    console.log('Validated release tag and unused npm version: ' + pkg.version)
  } else if (mode === 'archive' || mode === 'published') {
    const result = inspectArchive(process.argv[3], process.env.EXPECTED_SHA256)
    if (mode === 'published') return verifyPublished(result.manifest, result.bytes)
    console.log('Verified TGZ: ' + result.manifest.filename + ' SHA256=' + result.sha256)
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'sha256=' + result.sha256 + '\nfilename=' + result.manifest.filename + '\n')
  } else throw new Error('Expected preflight, archive or published')
}

module.exports = { validateRelease, verifyBytes, requireUnusedVersion }
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
