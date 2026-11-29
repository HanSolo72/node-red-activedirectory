'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const writeUtils = require('./write-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')

const BLOCKED_ATTRIBUTES = {
  dn: true,
  distinguishedname: true,
  objectguid: true,
  objectsid: true,
  objectclass: true,
  objectcategory: true,
  samaccountname: true,
  userprincipalname: true,
  memberof: true,
  member: true,
  useraccountcontrol: true,
  unicodepwd: true,
  userpassword: true,
  pwdlastset: true,
  lockouttime: true,
  accountexpires: true,
  lastlogontimestamp: true,
  whencreated: true,
  whenchanged: true,
  badpwdcount: true,
  badpasswordtime: true,
  lastlogon: true,
  lastlogoff: true,
  primarygroupid: true,
  admincount: true,
  msdsuserpasswordexpirytimecomputed: true,
  'msds-userpasswordexpirytimecomputed': true
}

const SUPPORTED_VALUE_TYPES = {
  string: true,
  number: true,
  boolean: true,
  date: true,
  dn: true,
  multiString: true,
  multiDn: true,
  raw: true
}

function normalizeAction (value, defaultValue) {
  const action = String(value || defaultValue || 'set').trim()
  return action === 'clear' ? 'clear' : 'set'
}

function normalizeValueType (value, defaultValue) {
  const type = String(value || defaultValue || 'string').trim()
  return SUPPORTED_VALUE_TYPES[type] ? type : null
}

function isValidAttributeName (value) {
  return /^[a-zA-Z][a-zA-Z0-9-]*$/.test(String(value || '').trim())
}

function normalizeAttributeName (value) {
  return String(value || '').trim()
}

function isBlockedAttribute (attributeName) {
  return !!BLOCKED_ATTRIBUTES[String(attributeName || '').toLowerCase()]
}

function unsupportedTypeError (type) {
  return 'Unsupported value type: ' + type + '. Supported types are: string, number, boolean, date, dn, multiString, multiDn, raw.'
}

function formatGeneralizedTime (value) {
  const date = value instanceof Date ? value : new Date(value)

  if (isNaN(date.getTime())) {
    throw new Error('Invalid date value: ' + value)
  }

  const pad = function (number) {
    return String(number).padStart(2, '0')
  }

  return String(date.getUTCFullYear()) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) + '.0Z'
}

function parseBooleanValue (value) {
  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'number') {
    return value !== 0
  }

  const normalized = String(value).trim().toLowerCase()

  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true
  }

  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false
  }

  throw new Error('Invalid boolean value: ' + value)
}

function normalizeMultiStringValue (value) {
  if (Array.isArray(value)) {
    return value.map(function (item) {
      return String(item)
    })
  }

  if (value === undefined || value === null) {
    return []
  }

  return String(value)
    .split(/\r?\n/)
    .map(function (item) {
      return item.trim()
    })
    .filter(Boolean)
}

function convertValue (value, valueType) {
  if (valueType === 'string') {
    return String(value)
  }

  if (valueType === 'number') {
    const parsed = Number(value)

    if (!isFinite(parsed)) {
      throw new Error('Invalid number value: ' + value)
    }

    return String(parsed)
  }

  if (valueType === 'boolean') {
    return parseBooleanValue(value) ? 'TRUE' : 'FALSE'
  }

  if (valueType === 'date') {
    return formatGeneralizedTime(value)
  }

  if (valueType === 'dn') {
    const dn = String(value || '').trim()

    if (!utils.isDistinguishedName(dn)) {
      throw new Error('Invalid distinguishedName value: ' + value)
    }

    return dn
  }

  if (valueType === 'multiDn') {
    if (!Array.isArray(value) && typeof value !== 'string') {
      throw new Error('multiDn requires an array of DNs or a newline-separated string.')
    }
    const entries = Array.isArray(value) ? value : value.split(/\r?\n/).map(item => item.trim()).filter(Boolean)
    return entries.map(function (entry) {
      if (typeof entry !== 'string') throw new Error('Each multiDn entry must be a distinguishedName string.')
      return convertValue(entry, 'dn')
    })
  }

  if (valueType === 'multiString') {
    return normalizeMultiStringValue(value)
  }

  if (valueType === 'raw') {
    if (Array.isArray(value)) {
      return value.map(function (item) {
        return String(item)
      })
    }

    return String(value)
  }

  throw new Error(unsupportedTypeError(valueType))
}

function normalizeComparableValue (value) {
  if (value === undefined || value === null) {
    return []
  }

  // LDAP normalization collapses a one-value attribute to a scalar. Compare
  // value lists so the same singleton (or an absent/empty list) is a no-op.
  return (Array.isArray(value) ? value : [value]).map(function (item) {
    return String(item)
  }).sort()
}

function valuesEqual (oldValue, newValue) {
  const oldComparable = normalizeComparableValue(oldValue)
  const newComparable = normalizeComparableValue(newValue)

  return JSON.stringify(oldComparable) === JSON.stringify(newComparable)
}

function getOldValue (user, attributeName) {
  const value = utils.getObjectValue(user, attributeName)

  if (Array.isArray(value) && value.length === 0) {
    return null
  }

  return value === undefined ? null : value
}

function normalizeOneChange (change, fallback) {
  const source = change || {}
  const attribute = normalizeAttributeName(source.attribute !== undefined ? source.attribute : fallback.attribute)
  const action = normalizeAction(source.action, fallback.action)
  const rawType = source.type !== undefined ? source.type : (source.valueType !== undefined ? source.valueType : fallback.valueType)
  const valueType = normalizeValueType(rawType, fallback.valueType)
  const value = source.value !== undefined ? source.value : fallback.value

  if (!attribute) {
    throw new Error('Attribute is required.')
  }

  if (!isValidAttributeName(attribute)) {
    throw new Error('Invalid attribute name: ' + attribute)
  }

  if (isBlockedAttribute(attribute)) {
    throw new Error('Attribute is blocked for this node: ' + attribute)
  }

  if (!valueType) {
    throw new Error(unsupportedTypeError(rawType))
  }

  if (action === 'set' && value === undefined) {
    throw new Error('Value is required when action is set for attribute: ' + attribute)
  }

  return {
    attribute: attribute,
    action: action,
    type: valueType,
    value: value
  }
}

function getChangesFromMessageOrConfig (RED, msg, node) {
  const msgChanges = inputUtils.getOverride(RED, msg, 'attributeChanges')
  const fallback = {
    attribute: inputUtils.resolve(RED, msg, 'attribute', node.attribute),
    action: inputUtils.resolve(RED, msg, 'attributeAction', node.action),
    valueType: inputUtils.resolve(RED, msg, 'valueType', node.valueType),
    value: inputUtils.getProperty(RED, msg, node.valueProperty)
  }

  if (fallback.value === undefined && node.value !== undefined) {
    fallback.value = node.value
  }

  if (Array.isArray(msgChanges)) {
    if (msgChanges.length === 0) {
      throw new Error('msg.ad.attributeChanges is empty.')
    }

    return msgChanges.map(function (change) {
      return normalizeOneChange(change, fallback)
    })
  }

  return [normalizeOneChange(null, fallback)]
}

function uniqueAttributesForRead (changes) {
  const result = ['dn', 'distinguishedName', 'sAMAccountName', 'userPrincipalName', 'displayName', 'mail']
  const seen = {}

  result.forEach(function (attribute) {
    seen[attribute.toLowerCase()] = true
  })

  changes.forEach(function (change) {
    const key = change.attribute.toLowerCase()

    if (!seen[key]) {
      seen[key] = true
      result.push(change.attribute)
    }
  })

  return result
}

async function resolveUserWithAttributes (ad, identity, searchField, attributes) {
  const original = writeUtils.USER_WRITE_ATTRIBUTES.slice()
  const merged = original.concat(attributes || [])
  const filter = writeUtils.buildUserFilter ? writeUtils.buildUserFilter(identity, searchField) : null

  if (filter) {
    const results = await utils.findAd(ad, {
      filter: filter,
      attributes: merged
    })
    const users = results && results.users ? results.users : []

    if (users.length === 0) {
      throw new Error('User not found: ' + identity)
    }

    if (users.length > 1) {
      throw new Error('User input is ambiguous. Found ' + users.length + ' matching users. Please use userPrincipalName or distinguishedName.')
    }

    const dn = utils.getDnFromAdObject(users[0])

    if (!dn) {
      throw new Error('User was found, but no distinguishedName was returned.')
    }

    return users[0]
  }

  // Fallback for older helper versions.
  return writeUtils.resolveUserExactlyOne(ad, identity, searchField)
}

function buildResult (operation, dryRun, target, changed, changes, unsupportedTypes) {
  const result = outputUtils.success(operation, {
    dryRun: dryRun,
    changed: changed,
    alreadyInDesiredState: !changed,
    target: target,
    changes: changes
  })

  if (unsupportedTypes && unsupportedTypes.length > 0) {
    result.unsupportedTypes = unsupportedTypes
  }

  return result
}

module.exports = function (RED) {
  function setUserAttributeNode (config) {
    RED.nodes.createNode(this, config)

    const node = this
    const configNode = RED.nodes.getNode(config.configName)

    if (!configNode) {
      node.status({ fill: 'red', shape: 'dot', text: i18nUtils.status(node, 'configurationError', 'configuration error') })
      node.error('No valid Active Directory configuration specified')
      return
    }

    node.baseDN = config.baseDN || ''
    node.userProperty = inputUtils.inputPath(config, 'userProperty', 'ad.user')
    node.userSearchField = config.userSearchField || 'auto'
    node.attribute = config.attribute || ''
    node.action = config.action || 'set'
    node.valueType = config.valueType || 'string'
    node.value = config.value
    node.valueProperty = inputUtils.inputPath(config, 'valueProperty', 'ad.value')
    node.dryRun = writeUtils.toBoolean(config.dryRun, true)
    node.outputProperty = config.outputProperty || 'payload'

    node.on('input', async function (msg) {
      const userInput = inputUtils.getProperty(RED, msg, node.userProperty)
      const userSearchField = writeUtils.normalizeUserSearchField(inputUtils.resolve(RED, msg, 'userSearchField', node.userSearchField))
      const dryRun = inputUtils.resolveBoolean(RED, msg, 'dryRun', node.dryRun, true)
      const operation = 'setUserAttribute'

      if (!userInput) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_INPUT',
          message: 'User input is required.',
          hint: 'Pass the user in msg.' + node.userProperty + '.',
          operation: operation
        }, errorUtils.includeErrorDetails(RED, msg), node)
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          dryRun: dryRun
        }))
        utils.cleanupSecrets(RED, msg)
        node.send([null, msg])
        return
      }

      try {
        const requestedChanges = getChangesFromMessageOrConfig(RED, msg, node)
        const attributesToRead = uniqueAttributesForRead(requestedChanges)

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'resolvingUser', 'resolving user') })

        const ad = await adClient.createClient(node, configNode, msg, node.baseDN)
        const user = await resolveUserWithAttributes(ad, userInput, userSearchField, attributesToRead)
        const target = writeUtils.summarizeUser(userInput, userSearchField, user)
        const targetDn = target.dn
        const ldapChanges = []
        const changes = {}
        let changed = false

        requestedChanges.forEach(function (requestedChange) {
          const attribute = requestedChange.attribute
          const oldValue = getOldValue(user, attribute)
          let newValue = null
          let attributeChanged = false

          if (requestedChange.action === 'clear') {
            attributeChanged = oldValue !== null

            changes[attribute] = {
              action: 'clear',
              type: requestedChange.type,
              old: oldValue,
              new: null,
              changed: attributeChanged
            }

            if (attributeChanged) {
              ldapChanges.push(adClient.createLdapChange('delete', attribute))
            }
          } else {
            newValue = convertValue(requestedChange.value, requestedChange.type)
            attributeChanged = !valuesEqual(oldValue, newValue)

            changes[attribute] = {
              action: 'set',
              type: requestedChange.type,
              old: oldValue,
              new: newValue,
              changed: attributeChanged
            }

            if (attributeChanged) {
              ldapChanges.push(adClient.createLdapChange('replace', attribute, newValue))
            }
          }

          if (attributeChanged) {
            changed = true
          }
        })

        if (changed && !dryRun) {
          node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'writing', 'writing') })
          await adClient.modify(ad, targetDn, ldapChanges)
        }

        utils.setMessageProperty(RED, msg, node.outputProperty, buildResult(operation, dryRun, target, changed, changes, []))
        node.status({ fill: 'green', shape: 'dot', text: changed ? (dryRun ? i18nUtils.status(node, 'dryRun', 'dry run') : i18nUtils.status(node, 'changed', 'changed')) : i18nUtils.status(node, 'noChange', 'no change') })
        utils.cleanupSecrets(RED, msg)
        node.send([msg, null])
      } catch (e) {
        const error = errorUtils.createError(e, { operation: operation }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'Set user attribute error: ' + error.message
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        utils.cleanupSecrets(RED, msg)
        node.error(errTxt, msg)
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          dryRun: dryRun,
          supportedValueTypes: Object.keys(SUPPORTED_VALUE_TYPES),
          blockedAttributes: Object.keys(BLOCKED_ATTRIBUTES)
        }))
        utils.cleanupSecrets(RED, msg)
        node.send([null, msg])
      }
    })
  }

  RED.nodes.registerType('ms-ad-set-user-attribute', setUserAttributeNode)
}
