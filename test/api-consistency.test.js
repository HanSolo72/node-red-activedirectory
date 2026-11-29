'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const outputUtils = require('../nodes/output-utils')

const root = path.join(__dirname, '..')
const nodesDir = path.join(root, 'nodes')
const functionalNodes = [
  'ms-ad-object-lookup',
  'ms-ad-authenticate-user',
  'ms-ad-is-user-member-of',
  'ms-ad-ldap-query',
  'ms-ad-user-account-action',
  'ms-ad-group-membership-action',
  'ms-ad-set-user-attribute'
]

test('shared output helper always provides stable success and operation fields', () => {
  assert.deepEqual(outputUtils.success('objectLookup', { count: 0 }), {
    success: true,
    operation: 'objectLookup',
    count: 0
  })

  const error = { code: 'TEST_ERROR' }
  assert.deepEqual(outputUtils.failure('ldapQuery', error, { count: 0 }), {
    success: false,
    operation: 'ldapQuery',
    count: 0,
    error: error
  })

  assert.deepEqual(outputUtils.success('x', { success: false, operation: 'wrong' }), {
    success: true,
    operation: 'x'
  })
})

test('all result-producing runtime nodes use the shared output helper', () => {
  for (const name of functionalNodes) {
    const source = fs.readFileSync(path.join(nodesDir, name + '.js'), 'utf8')
    assert.match(source, /require\('\.\/output-utils'\)/, name + ' must use output-utils')
  }
})

test('all functional nodes use msg.ad.baseDN as the common override and LDAP query has no custom Base DN property setting', () => {
  const baseDnSource = fs.readFileSync(path.join(nodesDir, 'base-dn.js'), 'utf8')
  assert.match(baseDnSource, /msg\.ad\.baseDN/)

  for (const name of functionalNodes) {
    const html = fs.readFileSync(path.join(nodesDir, name + '.html'), 'utf8')
    assert.match(html, /node-input-baseDN/, name + ' must keep the node-specific Base DN field')
    for (const lang of ['en-US', 'de-DE']) {
      const help = fs.readFileSync(path.join(nodesDir, 'locales', lang, name + '.html'), 'utf8')
      assert.match(help, /msg\.ad\.baseDN/, name + ' must document msg.ad.baseDN in help')
    }
  }

  const ldapJs = fs.readFileSync(path.join(nodesDir, 'ms-ad-ldap-query.js'), 'utf8')
  const ldapHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-ldap-query.html'), 'utf8')
  const ldapExample = fs.readFileSync(path.join(root, 'examples', '04-ms-ad-ldap-query.json'), 'utf8')

  assert.doesNotMatch(ldapJs, /baseDNProperty/)
  assert.doesNotMatch(ldapHtml, /baseDNProperty|base_dn_property/)
  assert.doesNotMatch(ldapExample, /baseDNProperty/)
})

test('localized help documents the common success and operation fields for every functional node', () => {
  for (const lang of ['en-US', 'de-DE']) {
    for (const name of functionalNodes) {
      const help = fs.readFileSync(path.join(nodesDir, 'locales', lang, name + '.html'), 'utf8')
      assert.match(help, /success/, `${lang}/${name} help must document success`)
      assert.match(help, /operation/, `${lang}/${name} help must document operation`)
    }
  }
})

test('all functional runtime nodes use the shared input helper', () => {
  for (const name of functionalNodes) {
    const source = fs.readFileSync(path.join(nodesDir, name + '.js'), 'utf8')
    assert.match(source, /require\('\.\/input-utils'\)/, name + ' must use input-utils')
  }
})

test('development legacy input aliases are removed instead of carried into the public API', () => {
  const currentSourceFiles = functionalNodes.map(name => path.join(nodesDir, name + '.js'))
    .concat(functionalNodes.map(name => path.join(nodesDir, name + '.html')))
    .concat(fs.readdirSync(path.join(root, 'examples')).filter(name => name.endsWith('.json')).map(name => path.join(root, 'examples', name)))
    .concat([path.join(nodesDir, 'base-dn.js'), path.join(nodesDir, 'error-utils.js')])

  const combined = currentSourceFiles.map(file => fs.readFileSync(file, 'utf8')).join('\n')

  assert.doesNotMatch(combined, /msg\.baseDN/)
  assert.doesNotMatch(combined, /ad\.userAccountAction/)
  assert.doesNotMatch(combined, /ad\.membershipState/)
  assert.doesNotMatch(combined, /ad\.memberSearchField/)
  assert.doesNotMatch(combined, /ad\.errorDetails/)
  assert.doesNotMatch(combined, /memberProperty/)
  assert.doesNotMatch(combined, /memberSearchField/)

  const membershipSource = fs.readFileSync(path.join(nodesDir, 'ms-ad-is-user-member-of.js'), 'utf8')
  const membershipHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-is-user-member-of.html'), 'utf8')
  assert.doesNotMatch(membershipSource, /usernameProperty|ad\.username/)
  assert.doesNotMatch(membershipHtml, /usernameProperty/)

  const ldapSource = fs.readFileSync(path.join(nodesDir, 'ms-ad-ldap-query.js'), 'utf8')
  const ldapHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-ldap-query.html'), 'utf8')
  assert.doesNotMatch(ldapSource, /scopeProperty|attributesProperty/)
  assert.doesNotMatch(ldapHtml, /scopeProperty|attributesProperty|scope_property|attributes_property/)
})

test('only real input data paths remain configurable in the editor', () => {
  const expectedProperties = {
    'ms-ad-object-lookup': ['searchValueProperty'],
    'ms-ad-authenticate-user': ['usernameProperty', 'passwordProperty'],
    'ms-ad-is-user-member-of': ['userProperty', 'groupProperty'],
    'ms-ad-ldap-query': ['queryProperty'],
    'ms-ad-user-account-action': ['userProperty'],
    'ms-ad-group-membership-action': ['userProperty', 'groupProperty'],
    'ms-ad-set-user-attribute': ['userProperty', 'valueProperty']
  }

  const forbiddenControlPropertyNames = [
    'baseDNProperty',
    'scopeProperty',
    'attributesProperty',
    'actionProperty',
    'desiredStateProperty',
    'dryRunProperty',
    'userSearchFieldProperty',
    'groupSearchFieldProperty',
    'searchFieldProperty'
  ]

  for (const [name, properties] of Object.entries(expectedProperties)) {
    const html = fs.readFileSync(path.join(nodesDir, name + '.html'), 'utf8')
    for (const property of properties) {
      assert.match(html, new RegExp('node-input-' + property), name + ' must expose ' + property)
    }
    for (const property of forbiddenControlPropertyNames) {
      assert.doesNotMatch(html, new RegExp(property), name + ' must not expose control path ' + property)
    }
  }
})

test('shared editor fields and path labels stay identical across all functional nodes', () => {
  const htmlFiles = functionalNodes.map(name => fs.readFileSync(path.join(nodesDir, name + '.html'), 'utf8'))

  const commonHtmlPatterns = [
    /<label for="node-input-baseDN"[^>]*data-i18n="\[html\]hansoloAd\.labels\.base_dn"[^>]*>[\s\S]*?<\/label>\s*<input type="text" id="node-input-baseDN"[^>]*placeholder="DC=example,DC=com \(optional, auto-detected if empty\)"[^>]*>/,
    /<label for="node-input-outputProperty"[^>]*data-i18n="\[html\]hansoloAd\.labels\.output_property"[^>]*>[\s\S]*?<\/label>\s*<input type="text" id="node-input-outputProperty"[^>]*placeholder="payload"[^>]*>/,
  ]

  for (const html of htmlFiles) {
    for (const pattern of commonHtmlPatterns) {
      assert.match(html, pattern)
    }
  }

  for (const lang of ['en-US', 'de-DE']) {
    const catalogs = functionalNodes.map(name => JSON.parse(fs.readFileSync(path.join(nodesDir, 'locales', lang, name + '.json'), 'utf8')).hansoloAd)
    const commonPaths = [
      ['labels', 'base_dn'],
      ['placeholders', 'dc_example_dc_com_optional_auto_detected_if_empty'],
      ['labels', 'output_property'],
      ['placeholders', 'payload'],
      ['texts', 'input_paths'],
      ['texts', 'output_path'],
      ['texts', 'use_custom_input_paths']
    ]

    for (const dotted of commonPaths) {
      const values = catalogs.map(catalog => dotted.reduce((value, key) => value && value[key], catalog))
      assert.equal(new Set(values).size, 1, lang + ' common locale text differs for ' + dotted.join('.'))
      assert.equal(typeof values[0], 'string', lang + ' common locale key missing: ' + dotted.join('.'))
    }
  }
})

test('user-target nodes share the same user property and search-field editor conventions', () => {
  const userTargetNodes = ['ms-ad-is-user-member-of', 'ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute']

  for (const name of userTargetNodes) {
    const html = fs.readFileSync(path.join(nodesDir, name + '.html'), 'utf8')
    assert.match(html, /id="node-input-userProperty"[^>]*placeholder="ad\.user"/)
    assert.match(html, /id="node-input-userSearchField"/)
    for (const lang of ['en-US', 'de-DE']) {
      const help = fs.readFileSync(path.join(nodesDir, 'locales', lang, name + '.html'), 'utf8')
      assert.match(help, /msg\.ad\.userSearchField/)
    }
  }

  for (const lang of ['en-US', 'de-DE']) {
    const catalogs = userTargetNodes.map(name => JSON.parse(fs.readFileSync(path.join(nodesDir, 'locales', lang, name + '.json'), 'utf8')).hansoloAd)
    const paths = [
      ['labels', 'user_property'],
      ['labels', 'user_search_field'],
      ['placeholders', 'ad_user'],
    ]

    for (const dotted of paths) {
      const values = catalogs.map(catalog => dotted.reduce((value, key) => value && value[key], catalog))
      assert.equal(new Set(values).size, 1, lang + ' user convention differs for ' + dotted.join('.'))
      assert.equal(typeof values[0], 'string', lang + ' user convention key missing: ' + dotted.join('.'))
    }
  }
})
