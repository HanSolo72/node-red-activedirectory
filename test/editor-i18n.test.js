'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const nodesDir = path.join(__dirname, '..', 'nodes')
const localeDir = path.join(nodesDir, 'locales', 'de-DE')
const resourcesDir = path.join(__dirname, '..', 'resources')

function getPath (object, dottedPath) {
  return dottedPath.split('.').reduce((value, key) => value && value[key], object)
}

function loadGermanCatalogs () {
  const catalogs = {}
  for (const name of fs.readdirSync(localeDir).filter(name => name.endsWith('.json'))) {
    catalogs[path.basename(name, '.json')] = JSON.parse(fs.readFileSync(path.join(localeDir, name), 'utf8'))
  }
  return catalogs
}

function extractEditorScript (name) {
  const html = fs.readFileSync(path.join(nodesDir, name + '.html'), 'utf8')
  const match = html.match(/<script type="text\/javascript">([\s\S]*?)<\/script>/)
  assert.ok(match, name + ' must contain an editor registration script')
  return match[1]
}

function createEditorContext () {
  const catalogs = loadGermanCatalogs()
  const definitions = {}

  function translate (key) {
    let scoped = key
    const packagePrefix = '@hansolo72/node-red-activedirectory/'
    if (scoped.startsWith(packagePrefix)) {
      scoped = scoped.slice(packagePrefix.length)
    }

    const separator = scoped.indexOf(':')
    if (separator < 0) {
      return key
    }

    const namespace = scoped.slice(0, separator)
    const messageKey = scoped.slice(separator + 1)
    const catalog = catalogs[namespace]
    const value = catalog && getPath(catalog, messageKey)
    return typeof value === 'string' ? value : key
  }

  const sandbox = {
    RED: {
      _: translate,
      utils: {
        validatePropertyExpression: function (value) {
          try {
            require('@node-red/util').util.normalisePropertyExpression(value)
            return true
          } catch (error) {
            return false
          }
        }
      },
      nodes: {
        registerType: function (type, definition) {
          definitions[type] = definition
        }
      }
    }
  }
  sandbox.window = sandbox
  const context = vm.createContext(sandbox)
  const sharedEditorSource = fs.readFileSync(path.join(resourcesDir, 'hansolo-ad-editor.js'), 'utf8')
  vm.runInContext(sharedEditorSource, context, { filename: 'hansolo-ad-editor.js' })

  return { context, definitions }
}

test('editor i18n helpers remain scoped to each node after all editor scripts load', () => {
  const { context, definitions } = createEditorContext()
  const nodeFiles = [
    'config',
    'ms-ad-object-lookup',
    'ms-ad-authenticate-user',
    'ms-ad-is-user-member-of',
    'ms-ad-ldap-query',
    'ms-ad-user-account-action',
    'ms-ad-group-membership-action',
    'ms-ad-set-user-attribute'
  ]

  for (const name of nodeFiles) {
    vm.runInContext(extractEditorScript(name), context, { filename: name + '.html' })
  }

  assert.equal(context.hansoloAdNodeNamespace, undefined)
  assert.equal(context.hansoloAdEditorText, undefined)
  assert.equal(typeof context.HanSoloAdEditor.text, 'function')

  assert.equal(definitions['ms-ad-object-lookup'].label.call({ name: '', objectType: 'user' }), 'Benutzersuche')
  assert.equal(definitions['ms-ad-authenticate-user'].label.call({ name: '' }), 'Authentifizieren')
  assert.equal(definitions['ms-ad-is-user-member-of'].label.call({ name: '' }), 'Gruppenmitglied?')
  assert.equal(definitions['ms-ad-ldap-query'].label.call({ name: '' }), 'LDAP-Abfrage')
  assert.equal(definitions['ms-ad-user-account-action'].label.call({ name: '', action: 'disable' }), 'Benutzer deaktivieren')
  assert.equal(definitions['ms-ad-user-account-action'].label.call({ name: '', action: 'enable' }), 'Benutzer aktivieren')
  assert.equal(definitions['ms-ad-group-membership-action'].label.call({ name: '', desiredState: 'present' }), 'Mitglied soll vorhanden sein')
  assert.equal(definitions['ms-ad-set-user-attribute'].label.call({ name: '', action: 'set', attribute: '' }), 'Attribut setzen')
})

test('advanced paths are optional and only active paths require valid syntax', () => {
  const { context, definitions } = createEditorContext()
  for (const name of ['ms-ad-user-account-action', 'ms-ad-group-membership-action', 'ms-ad-set-user-attribute', 'ms-ad-is-user-member-of', 'ms-ad-authenticate-user', 'ms-ad-object-lookup', 'ms-ad-ldap-query']) {
    vm.runInContext(extractEditorScript(name), context, { filename: name + '.html' })
    const definition = definitions[name]
    assert.equal(definition.defaults.customInputPaths.value, false)
    for (const property of ['userProperty', 'groupProperty', 'valueProperty', 'usernameProperty', 'passwordProperty', 'searchValueProperty', 'queryProperty']) {
      const field = definition.defaults[property]
      if (!field) continue
      assert.equal(field.value, '')
      assert.notEqual(field.required, true)
      assert.equal(field.validate.call({ customInputPaths: false }, 'invalid['), true)
      assert.equal(field.validate.call({ customInputPaths: true }, ''), true)
      assert.equal(field.validate.call({ customInputPaths: true }, '  '), true)
      assert.equal(field.validate.call({ customInputPaths: true }, ' msg.payload[0].value '), true)
      assert.equal(field.validate.call({ customInputPaths: true }, 'invalid['), false)
      assert.equal(field.validate.call({ customInputPaths: false, _editingCustomInputPaths: true }, 'invalid['), false)
      assert.equal(field.validate.call({ customInputPaths: true, _editingCustomInputPaths: false }, 'invalid['), true)
    }
    const output = definition.defaults.outputProperty
    assert.equal(output.value, '')
    for (const enabled of [false, true]) {
      assert.equal(output.validate.call({ customInputPaths: enabled }, ''), true)
      assert.equal(output.validate.call({ customInputPaths: enabled }, '  '), true)
      assert.equal(output.validate.call({ customInputPaths: enabled }, ' msg.result[0].data '), true)
      assert.equal(output.validate.call({ customInputPaths: enabled }, 'invalid['), false)
    }
    const edited = { customInputPaths: false, _editingCustomInputPaths: true }
    definition.oneditcancel.call(edited)
    assert.equal(edited._editingCustomInputPaths, undefined)
    assert.equal(edited.customInputPaths, false)
  }
})

test('German palette labels stay compact', () => {
  const { context, definitions } = createEditorContext()
  const nodeFiles = [
    'ms-ad-object-lookup',
    'ms-ad-authenticate-user',
    'ms-ad-is-user-member-of',
    'ms-ad-ldap-query',
    'ms-ad-user-account-action',
    'ms-ad-group-membership-action',
    'ms-ad-set-user-attribute'
  ]

  for (const name of nodeFiles) {
    vm.runInContext(extractEditorScript(name), context, { filename: name + '.html' })
  }

  const expected = {
    'ms-ad-object-lookup': 'Objektsuche',
    'ms-ad-authenticate-user': 'Anmeldung prüfen',
    'ms-ad-is-user-member-of': 'Mitglied prüfen',
    'ms-ad-ldap-query': 'LDAP-Abfrage',
    'ms-ad-user-account-action': 'Konto-Aktion',
    'ms-ad-group-membership-action': 'Mitgliedschaft',
    'ms-ad-set-user-attribute': 'Attribut setzen'
  }

  for (const [type, label] of Object.entries(expected)) {
    assert.equal(definitions[type].paletteLabel, label)
    assert.doesNotMatch(label, /\u00ad/, type + ' palette label must not contain soft hyphens')
    assert.doesNotMatch(label, / \- | - /, type + ' palette label must not add spaces around hyphens')
    assert.ok(label.length <= 16, type + ' palette label should stay compact')
  }
})


test('German editor translations and inline authentication group field are present', () => {
  const objectHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-object-lookup.html'), 'utf8')
  const authHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-authenticate-user.html'), 'utf8')
  const groupHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-group-membership-action.html'), 'utf8')
  const attributeHtml = fs.readFileSync(path.join(nodesDir, 'ms-ad-set-user-attribute.html'), 'utf8')
  const catalogs = loadGermanCatalogs()

  const help = fs.readFileSync(path.join(localeDir, 'ms-ad-object-lookup.html'), 'utf8')
  assert.match(help, /msg\.ad\.baseDN/)
  assert.match(objectHtml, /data-i18n="\[html\]hansoloAd\.texts\.set_msg_ad_dn_when_exactly_one_object_with_a_dn_is_found"/)
  assert.match(objectHtml, /data-i18n="\[html\]hansoloAd\.texts\.include_the_internal_ldap_result_in_msg_payload_raw"/)

  assert.equal(getPath(catalogs['ms-ad-authenticate-user'], 'hansoloAd.labels.group_membership'), '<i class="fa fa-users"></i> Gruppenmitgliedschaft')
  assert.match(authHtml, /<div class="form-row hansolo-ad-inline-row">\s*<label for="node-input-requiredGroup"/)

  assert.equal(getPath(catalogs['ms-ad-group-membership-action'], 'hansoloAd.headings.desired_state'), 'Zielzustand')
  assert.equal(getPath(catalogs['ms-ad-set-user-attribute'], 'hansoloAd.headings.attribute_change'), 'Attributänderung')

  assert.doesNotMatch(groupHtml, /data-help-name=/)
  assert.doesNotMatch(attributeHtml, /data-help-name=/)
})

test('localized help files exist for every registered editor node and contain no editor helper expressions', () => {
  const helpNames = {
    config: 'ms-ad-config',
    'ms-ad-object-lookup': 'ms-ad-object-lookup',
    'ms-ad-authenticate-user': 'ms-ad-authenticate-user',
    'ms-ad-is-user-member-of': 'ms-ad-is-user-member-of',
    'ms-ad-ldap-query': 'ms-ad-ldap-query',
    'ms-ad-user-account-action': 'ms-ad-user-account-action',
    'ms-ad-group-membership-action': 'ms-ad-group-membership-action',
    'ms-ad-set-user-attribute': 'ms-ad-set-user-attribute'
  }

  for (const lang of ['en-US', 'de-DE']) {
    for (const [fileName, helpName] of Object.entries(helpNames)) {
      const file = path.join(nodesDir, 'locales', lang, fileName + '.html')
      assert.ok(fs.existsSync(file), `${lang}/${fileName}.html must exist`)
      const content = fs.readFileSync(file, 'utf8')
      assert.match(content, new RegExp(`data-help-name="${helpName}"`))
      assert.doesNotMatch(content, /hansoloAdEditorText\s*\(/)
    }
  }

  const germanMembershipHelp = fs.readFileSync(path.join(nodesDir, 'locales', 'de-DE', 'ms-ad-group-membership-action.html'), 'utf8')
  assert.match(germanMembershipHelp, /<h3>Zielzustand<\/h3>/)
  assert.match(germanMembershipHelp, /fügt den aufgelösten Benutzer-DN/)
  assert.doesNotMatch(germanMembershipHelp, /Ensures that|Member should be|The node only writes/)
})


test('all editor nodes load the shared editor resources instead of duplicating helper JavaScript or CSS', () => {
  const nodeFiles = [
    'config',
    'ms-ad-object-lookup',
    'ms-ad-authenticate-user',
    'ms-ad-is-user-member-of',
    'ms-ad-ldap-query',
    'ms-ad-user-account-action',
    'ms-ad-group-membership-action',
    'ms-ad-set-user-attribute'
  ]

  for (const name of nodeFiles) {
    const html = fs.readFileSync(path.join(nodesDir, name + '.html'), 'utf8')
    assert.match(html, /resources\/@hansolo72\/node-red-activedirectory\/hansolo-ad-editor\.js/, name + ' must load shared editor JavaScript')
    assert.match(html, /resources\/@hansolo72\/node-red-activedirectory\/hansolo-ad-editor\.css/, name + ' must load shared editor CSS')
    assert.doesNotMatch(html, /function\s+hansoloAdEditorText/, name + ' must not duplicate the i18n helper')
    assert.doesNotMatch(html, /<style>/, name + ' must not duplicate shared editor CSS')
  }
})

function editorState (type, values) {
  return createEditorContext().context.HanSoloAdEditor.getEditorState(type, values)
}

test('lookup editor exposes password warning only with user password expiration', () => {
  for (const objectType of ['user', 'computer', 'group', 'contact', 'organizationalUnit', 'any', 'custom']) {
    for (const returnPasswordExpiration of [false, true]) {
      const state = editorState('ms-ad-object-lookup', { objectType, returnPasswordExpiration })
      assert.equal(state.passwordWarning, objectType === 'user' && returnPasswordExpiration)
      assert.equal(state.accountStatus, objectType === 'user' && !returnPasswordExpiration)
      assert.equal(state.accountIncluded, objectType === 'user' && returnPasswordExpiration)
    }
  }
})

test('manager and direct-report attributes require their own user lookup option', () => {
  for (const objectType of ['user', 'computer', 'group']) {
    for (const returnManager of [false, true]) {
      for (const returnDirectReports of [false, true]) {
        const state = editorState('ms-ad-object-lookup', { objectType, returnManager, returnDirectReports })
        assert.equal(state.managerAttributes, objectType === 'user' && returnManager)
        assert.equal(state.reportAttributes, objectType === 'user' && returnDirectReports)
      }
    }
  }
})

test('inactivity threshold also applies to user and computer summaries', () => {
  for (const objectType of ['user', 'computer', 'group', 'any', 'custom']) {
    for (const returnStaleStatus of [false, true]) {
      for (const returnSummary of [false, true]) {
        const state = editorState('ms-ad-object-lookup', { objectType, returnStaleStatus, returnSummary })
        assert.equal(state.staleThreshold, ['user', 'computer'].includes(objectType) && (returnStaleStatus || returnSummary))
      }
    }
  }
})

test('group editor automatic results agree with the actual group output helper', async t => {
  const adClient = require('../nodes/ad-client')
  const groups = require('../nodes/lib/ad-group')
  t.mock.method(adClient, 'search', async () => ({ groups: [] }))
  const target = { dn: 'CN=Test,DC=example,DC=test' }
  for (const groupDetails of ['groupOnly', 'directMembers', 'recursiveMembers', 'memberOf', 'allDetails']) {
    const state = editorState('ms-ad-object-lookup', { objectType: 'group', groupDetails })
    const result = await groups.buildGroupOutput({}, target, groupDetails, 'all', [], {})
    for (const key of ['nestedGroups', 'memberCount', 'empty', 'nestingDepth']) {
      assert.equal(Object.hasOwn(result, key), state.groupAnalysisIncluded, groupDetails + ': ' + key)
    }
    assert.equal(Object.hasOwn(result, 'effectiveMembers'), state.effectiveMembersIncluded, groupDetails)
    assert.equal(Object.hasOwn(result, 'nestingDepth'), state.depthLimit, groupDetails)
    assert.equal(state.groupAnalysisOptions, !state.groupAnalysisIncluded, groupDetails)
    assert.equal(state.effectiveMembersOption, !state.effectiveMembersIncluded, groupDetails)
  }
})

test('member filter affects member lists, not counts or nested-group-only analysis', () => {
  for (const groupDetails of ['groupOnly', 'memberOf']) {
    assert.equal(editorState('ms-ad-object-lookup', { objectType: 'group', groupDetails, returnNestedGroups: true, returnMemberCount: true, returnSummary: true }).memberFilter, false)
    assert.equal(editorState('ms-ad-object-lookup', { objectType: 'group', groupDetails, returnEffectiveMembers: true }).memberFilter, true)
  }
  for (const groupDetails of ['directMembers', 'recursiveMembers', 'allDetails']) {
    assert.equal(editorState('ms-ad-object-lookup', { objectType: 'group', groupDetails }).memberFilter, true)
  }
  assert.equal(editorState('ms-ad-object-lookup', { objectType: 'group', returnGroupNestingDepth: true }).depthLimit, true)
  assert.equal(editorState('ms-ad-object-lookup', { objectType: 'user', returnGroupNestingDepth: true, returnEffectiveMembers: true }).depthLimit, false)
})

test('custom filters and exact-one matching hide only irrelevant lookup controls', () => {
  const config = { objectType: 'custom', searchField: 'custom', customSearchAttribute: 'employeeID', requireExactlyOne: true, returnFirstOnly: true }
  const original = structuredClone(config)
  const state = editorState('ms-ad-object-lookup', config)
  assert.equal(state.searchField, false)
  assert.equal(state.customAttribute, false)
  assert.equal(state.firstOnly, false)
  assert.deepEqual(config, original, 'visibility must preserve saved values')
  assert.equal(editorState('ms-ad-object-lookup', { ...config, objectType: 'user', requireExactlyOne: false }).customAttribute, true)
  assert.equal(editorState('ms-ad-object-lookup', { ...config, requireExactlyOne: false }).firstOnly, true)
})

test('paging, attribute clearing and TLS visibility preserve hidden defaults', () => {
  for (const [type,flag,off,on,key] of [
    ['ms-ad-ldap-query', 'paged', false, true, 'pageSize'],
    ['ms-ad-set-user-attribute', 'action', 'clear', 'set', 'value'],
    ['ms-ad-config', 'tlsEnabled', false, true, 'customTls']
  ]) {
    const config = { [flag]: off, pageSize: 123, value: 'Keep me', valueProperty: 'request.value', caCertPath: '/saved/ca.pem' }
    const original = structuredClone(config)
    assert.equal(editorState(type, config)[key], false)
    assert.deepEqual(config, original)
    assert.equal(editorState(type, { ...config, [flag]: on })[key], true)
  }
})

test('all operation help documents common message paths in both languages', () => {
  for (const lang of ['de-DE', 'en-US']) {
    const dir = path.join(nodesDir, 'locales', lang)
    for (const name of fs.readdirSync(dir).filter(f => f.startsWith('ms-ad-') && f.endsWith('.html'))) {
      const help = fs.readFileSync(path.join(dir, name), 'utf8')
      for (const field of ['ad.includeErrorDetails', '<code>msg.error</code>', 'msg.tlsOptions']) {
        assert.ok(help.includes(field), lang + '/' + name + ': ' + field)
      }
      if (name === 'ms-ad-object-lookup.html') {
        for (const field of ['ad.returnFirstOnly', 'ad.returnRaw']) assert.ok(help.includes(field), field)
      }
    }
  }
})

test('attribute type suggestions preserve saved/manual types and follow actual attribute changes', () => {
  const { context } = createEditorContext()
  const html = fs.readFileSync(path.join(nodesDir, 'ms-ad-set-user-attribute.html'), 'utf8')
  const options = [...html.matchAll(/<option value="([^"]+)" data-value-type="([^"]+)"/g)].map(m => ({ value: m[1], type: m[2] }))
  assert.equal(options.length, 53)
  let selected = 'countryCode', type = 'raw', handler, changes = 0
  const attribute = { val: () => selected, off: () => attribute, on: (events, fn) => { handler = fn; return attribute } }
  const valueType = { val: v => { type = v; return valueType }, trigger: () => { changes++; return valueType } }
  context.$ = selector => {
    if (selector === '#node-input-attribute') return attribute
    if (selector === '#node-input-valueType') return valueType
    if (selector === '#ms-ad-attribute-suggestions option') return { each: fn => options.forEach(o => fn.call(o)) }
    return { val: () => selector.value, attr: () => selector.type }
  }
  context.HanSoloAdEditor.prepareAttributeType()
  assert.equal(type, 'raw')
  handler(); assert.equal(type, 'raw')
  selected = 'secretary'; handler(); assert.equal(type, 'multiDn')
  type = 'dn'; handler(); assert.equal(type, 'dn') // delayed change event preserves manual choice
  selected = ' SECRETARY '; handler(); assert.equal(type, 'dn')
  selected = 'customSchemaAttribute'; handler(); assert.equal(type, 'dn')
  for (const [name, expected] of [['employeeNumber', 'string'], ['countryCode', 'number'], ['manager', 'dn'], ['carLicense', 'multiString']]) {
    selected = name; handler(); assert.equal(type, expected)
  }
  assert.equal(changes, 5)
  assert.match(html, /HanSoloAdEditor\.prepareAttributeType\(\)/)
})
