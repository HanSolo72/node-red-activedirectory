'use strict'

const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const DOCUMENTATION_IMAGES = new Set([
  'docs/images/object-lookup-flow.png',
  'docs/images/ldap-query-editor.png',
  'docs/images/set-attribute-editor.png'
])
const REQUIRED_PACKAGE_FILES = [
  'README.md',
  'LICENSE',
  'NOTICE.md',
  'resources/hansolo-ad-editor.css',
  'resources/hansolo-ad-editor.js',
  'examples/01-ms-ad-object-lookup.json',
  'examples/02-ms-ad-authenticate-user.json',
  'examples/03-ms-ad-is-user-member-of.json',
  'examples/04-ms-ad-ldap-query.json',
  'examples/05-safe-write-actions.json',
  'examples/06-attribute-values-and-overrides.json',
  'examples/07-resolve-dn-values.json',
  'examples/08-read-edit-replace-list.json'
]

function normalizePackPath (filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/^package\//, '')
}

function packPaths (manifest) {
  const files = manifest && Array.isArray(manifest.files) ? manifest.files : null

  if (!files) {
    throw new Error('npm pack JSON has no files array')
  }

  return files.map(function (file) {
    return normalizePackPath(typeof file === 'string' ? file : file.path)
  })
}

function forbiddenReason (filePath) {
  const normalized = normalizePackPath(filePath)
  const lower = normalized.toLowerCase()
  const segments = lower.split('/')
  const basename = segments.at(-1)

  if (DOCUMENTATION_IMAGES.has(normalized)) return null

  if (lower.endsWith('.png')) {
    return 'PNG file'
  }

  if ((segments.includes('docs') && segments.includes('images')) || lower.includes('docs/images')) {
    return 'docs/images'
  }

  if (segments.includes('.local-test') || segments.includes('local-test') ||
      segments.includes('.local-history-backup') || basename === 'flows_cred.json' ||
      basename === 'ad-test.json' || lower.endsWith('live-readonly-report.json')) {
    return 'local test data'
  }

  if (lower === 'tools/check-pack.js' || lower === 'tools/check-pack.test.js') {
    return 'CI package checker file'
  }

  if (lower.endsWith('.tgz')) {
    return 'local package archive'
  }

  return null
}

function checkPack (manifest, pkg) {
  const errors = []
  const paths = packPaths(manifest)
  const present = new Set(paths)

  if (manifest.name !== pkg.name) {
    errors.push('package name is ' + manifest.name + ', expected ' + pkg.name)
  }

  if (manifest.version !== pkg.version) {
    errors.push('package version is ' + manifest.version + ', expected ' + pkg.version)
  }

  Object.keys(pkg['node-red'].nodes).forEach(function (type) {
    const file = normalizePackPath(pkg['node-red'].nodes[type])

    if (!present.has(file)) {
      errors.push('registered node ' + type + ' is missing: ' + file)
    }
  })

  REQUIRED_PACKAGE_FILES.forEach(function (file) {
    if (!present.has(file)) {
      errors.push('required package file is missing: ' + file)
    }
  })

  paths.forEach(function (file) {
    const reason = forbiddenReason(file)

    if (reason) {
      errors.push(reason + ' must not be packed: ' + file)
    }
  })

  return errors
}

function parsePackOutput (text) {
  const trimmed = String(text || '').replace(/^\uFEFF/, '').trim()
  const start = trimmed.search(/[[{]/)

  if (start < 0) {
    throw new Error('npm pack did not return JSON')
  }

  const parsed = JSON.parse(trimmed.slice(start))
  const manifest = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed

  if (!manifest || typeof manifest !== 'object') {
    throw new Error('npm pack JSON did not contain a package manifest')
  }

  return manifest
}

function main () {
  const input = process.argv[2]
  const text = input ? fs.readFileSync(input, 'utf8') : fs.readFileSync(0, 'utf8')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const errors = checkPack(parsePackOutput(text), pkg)

  if (errors.length > 0) {
    errors.forEach(function (error) {
      console.error(error)
    })
    process.exit(1)
  }

  console.log('Package preview matches package.json and contains only approved documentation images and no local test data.')
}

module.exports = {
  checkPack: checkPack,
  forbiddenReason: forbiddenReason,
  normalizePackPath: normalizePackPath,
  parsePackOutput: parsePackOutput
}

if (require.main === module) {
  main()
}
