'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')
const valueUtils = require('./lib/ad-value-utils')
const objectTypes = require('./lib/ad-object-types')
const accountUtils = require('./lib/ad-account')
const groupUtils = require('./lib/ad-group')

const toBoolean = valueUtils.toBoolean
const parseAttributes = valueUtils.parseAttributes
const normalizeOutputValue = valueUtils.normalizeOutputValue

const KNOWN_SEARCH_FIELDS = objectTypes.KNOWN_SEARCH_FIELDS
const MANAGER_LOOKUP_ATTRIBUTES = objectTypes.MANAGER_LOOKUP_ATTRIBUTES
const DIRECT_REPORT_LOOKUP_ATTRIBUTES = objectTypes.DIRECT_REPORT_LOOKUP_ATTRIBUTES
const normalizeObjectType = objectTypes.normalizeObjectType
const getObjectTypeFilter = objectTypes.getObjectTypeFilter
const getLookupAttributes = objectTypes.getLookupAttributes

const adFileTimeToIsoString = accountUtils.adFileTimeToIsoString
const getEnabledFromUserAccountControl = accountUtils.getEnabledFromUserAccountControl
const buildAccountStatus = accountUtils.buildAccountStatus
const buildStaleStatus = accountUtils.buildStaleStatus
const buildBasicSummary = accountUtils.buildBasicSummary

function normalizePositiveInteger (value, defaultValue) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  const parsed = parseInt(value, 10)

  if (!isFinite(parsed) || parsed < 0) {
    return defaultValue
  }

  return parsed
}

function normalizeGroupDetails (value, defaultValue) {
  const input = String(value || defaultValue || 'groupOnly').trim()
  const valid = {
    groupOnly: true,
    directMembers: true,
    recursiveMembers: true,
    memberOf: true,
    allDetails: true
  }

  if (valid[input]) {
    return input
  }

  return defaultValue || 'groupOnly'
}

function normalizeMemberFilter (value, defaultValue) {
  const input = String(value || defaultValue || 'all').trim()
  const valid = {
    all: true,
    users: true,
    groups: true,
    computers: true
  }

  if (valid[input]) {
    return input
  }

  return defaultValue || 'all'
}

function parseLookupAttributes (value, defaultAttributes) {
  const parsed = parseAttributes(value)

  if (parsed.length > 0) {
    return parsed
  }

  return (defaultAttributes || []).slice()
}

function asArrayValues (value) {
  if (value === undefined || value === null) {
    return []
  }

  if (Array.isArray(value)) {
    return value.filter(function (item) {
      return item !== undefined && item !== null && String(item).trim() !== ''
    })
  }

  if (String(value).trim() === '') {
    return []
  }

  return [value]
}

function sanitizeComputerObject (computer, additionalAttributes) {
  const output = sanitizeObject(computer, 'computer', additionalAttributes)

  if (!output) {
    return output
  }

  const lastLogonTimestamp = utils.getObjectValue(computer, 'lastLogonTimestamp')

  if (lastLogonTimestamp !== undefined && lastLogonTimestamp !== null) {
    output.lastLogonTimestamp = adFileTimeToIsoString(lastLogonTimestamp, true)
  }

  const enabled = getEnabledFromUserAccountControl(computer)

  if (enabled !== null) {
    output.enabled = enabled
  }

  return output
}


async function buildObjectSummary (ad, obj, objectType, staleThresholdDays) {
  const staleStatus = (objectType === 'user' || objectType === 'computer')
    ? buildStaleStatus(obj, staleThresholdDays)
    : null
  const summary = buildBasicSummary(obj, objectType, staleStatus)

  if (objectType === 'user') {
    const userDn = utils.getDnFromAdObject(obj)

    if (userDn) {
      const memberships = await utils.getUserGroupMemberships(ad, userDn)
      summary.directGroupCount = memberships.groups.length
      summary.groupCount = memberships.groupsRecursive.length
    }
  }

  return summary
}

function normalizeSearchField (searchField, customSearchAttribute) {
  const field = String(searchField || '').trim()

  if (field === 'custom') {
    return String(customSearchAttribute || '').trim()
  }

  return field || 'sAMAccountName'
}

function buildLookupFilter (objectType, searchField, customSearchAttribute, searchValue) {
  const value = String(searchValue || '').trim()

  if (!value) {
    throw new Error('Search value is required.')
  }

  if (objectType === 'custom') {
    if (!/^\s*\(.+\)\s*$/.test(value)) {
      throw new Error('Custom LDAP filter must be a complete LDAP filter, for example: (&(objectClass=user)(department=IT)).')
    }

    return value
  }

  const field = normalizeSearchField(searchField, customSearchAttribute)

  if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(field)) {
    throw new Error('Invalid LDAP attribute name for search field: ' + field)
  }

  const typeFilter = getObjectTypeFilter(objectType)
  const escapedValue = utils.escapeLdapFilterValue(value)
  let valueFilter = '(' + field + '=' + escapedValue + ')'

  if (objectType === 'computer' && field.toLowerCase() === 'samaccountname' && !value.endsWith('$')) {
    valueFilter = '(|(sAMAccountName=' + escapedValue + ')(sAMAccountName=' + utils.escapeLdapFilterValue(value + '$') + '))'
  }

  return '(&' + typeFilter + valueFilter + ')'
}

function flattenResults (results) {
  const objects = []
  const seen = {}

  Object.keys(results || {}).forEach(function (key) {
    if (key === 'searchReferences') {
      return
    }

    const value = results[key]

    if (!Array.isArray(value)) {
      return
    }

    value.forEach(function (obj) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return
      }

      if (Object.keys(obj).length === 0) {
        return
      }

      const dn = utils.getDnFromAdObject(obj)
      const objectKey = dn ? dn.toLowerCase() : JSON.stringify(obj)

      if (!objectKey || seen[objectKey]) {
        return
      }

      seen[objectKey] = true
      objects.push(obj)
    })
  })

  return objects
}

function sanitizeObject (obj, objectType, additionalAttributes) {
  return fallbackSanitizeObject(obj, getLookupAttributes(objectType, additionalAttributes))
}

function getDnFromOutputObject (obj) {
  if (!obj) {
    return null
  }

  if (obj.group) {
    return utils.getDnFromAdObject(obj.group)
  }

  return utils.getDnFromAdObject(obj)
}

function fallbackSanitizeObject (obj, attributes) {
  if (!obj) {
    return null
  }

  const result = {}

  ;(attributes || []).forEach(function (attr) {
    const value = utils.getObjectValue(obj, attr)

    if (value !== undefined && value !== null) {
      result[attr] = normalizeOutputValue(attr, value)
    }
  })

  const dn = utils.getDnFromAdObject(obj)

  if (dn && !result.dn) {
    result.dn = dn
  }

  return result
}

async function searchObjects (ad, filter, attributes) {
  const results = await utils.findAd(ad, {
    filter: filter,
    attributes: attributes
  })

  return {
    raw: results,
    objects: flattenResults(results)
  }
}

async function lookupUserByDn (ad, dn, attributes) {
  const cleanDn = String(dn || '').trim()

  if (!cleanDn) {
    return null
  }

  const filter = '(&' +
    '(objectCategory=person)' +
    '(objectClass=user)' +
    '(distinguishedName=' + utils.escapeLdapFilterValue(cleanDn) + ')' +
    ')'

  const search = await searchObjects(ad, filter, attributes)

  if (search.objects.length === 0) {
    return null
  }

  return search.objects[0]
}

async function buildManagerOutput (ad, managerDn, managerAttributes) {
  if (!managerDn) {
    return null
  }

  const manager = await lookupUserByDn(ad, managerDn, getLookupAttributes('user', managerAttributes))

  if (!manager) {
    return { dn: String(managerDn) }
  }

  return sanitizeObject(manager, 'user', managerAttributes)
}

async function buildDirectReportsOutput (ad, directReportDns, directReportAttributes) {
  const dns = asArrayValues(directReportDns)
  const reports = []

  for (let i = 0; i < dns.length; i++) {
    const report = await lookupUserByDn(ad, dns[i], getLookupAttributes('user', directReportAttributes))

    if (report) {
      reports.push(sanitizeObject(report, 'user', directReportAttributes))
    } else {
      reports.push({ dn: String(dns[i]) })
    }
  }

  return reports
}

module.exports = function (RED) {
  function objectLookupNode (config) {
    RED.nodes.createNode(this, config)

    const node = this
    const configNode = RED.nodes.getNode(config.configName)

    if (!configNode) {
      node.status({ fill: 'red', shape: 'dot', text: i18nUtils.status(node, 'configurationError', 'configuration error') })
      node.error('No valid Active Directory configuration specified')
      return
    }

    node.url = configNode.url
    node.baseDN = config.baseDN || ''
    node.objectType = config.objectType || 'user'
    node.searchField = config.searchField || 'sAMAccountName'
    node.customSearchAttribute = config.customSearchAttribute || ''
    node.searchValueProperty = inputUtils.inputPath(config, 'searchValueProperty', 'ad.searchValue')
    node.additionalAttributes = config.additionalAttributes || ''
    node.returnFirstOnly = toBoolean(config.returnFirstOnly, false)
    node.requireExactlyOne = toBoolean(config.requireExactlyOne, false)
    node.setAdDn = toBoolean(config.setAdDn, false)
    node.returnAccountStatus = toBoolean(config.returnAccountStatus, false)
    node.returnPasswordExpiration = toBoolean(config.returnPasswordExpiration, false)
    node.passwordExpirationWarningDays = normalizePositiveInteger(config.passwordExpirationWarningDays, 14)
    node.returnManager = toBoolean(config.returnManager, false)
    node.managerAttributes = config.managerAttributes || MANAGER_LOOKUP_ATTRIBUTES.join(', ')
    node.returnDirectReports = toBoolean(config.returnDirectReports, false)
    node.directReportAttributes = config.directReportAttributes || DIRECT_REPORT_LOOKUP_ATTRIBUTES.join(', ')
    node.returnStaleStatus = toBoolean(config.returnStaleStatus, false)
    node.staleThresholdDays = normalizePositiveInteger(config.staleThresholdDays, 90)
    node.returnSummary = toBoolean(config.returnSummary, false)
    node.returnRaw = toBoolean(config.returnRaw, false)
    node.groupDetails = config.groupDetails || 'groupOnly'
    node.memberFilter = config.memberFilter || 'all'
    node.returnNestedGroups = toBoolean(config.returnNestedGroups, false)
    node.returnEffectiveMembers = toBoolean(config.returnEffectiveMembers, false)
    node.returnMemberCount = toBoolean(config.returnMemberCount, false)
    node.returnEmptyGroupStatus = toBoolean(config.returnEmptyGroupStatus, false)
    node.returnGroupNestingDepth = toBoolean(config.returnGroupNestingDepth, false)
    node.groupNestingDepthLimit = normalizePositiveInteger(config.groupNestingDepthLimit, 25)
    node.outputProperty = config.outputProperty || 'payload'


    node.on('input', async function (msg) {
      try {
        const searchValue = inputUtils.getProperty(RED, msg, node.searchValueProperty)
      const msgObjectType = inputUtils.getOverride(RED, msg, 'objectType')
      const objectType = normalizeObjectType(msgObjectType, node.objectType)
      const msgSearchField = inputUtils.getOverride(RED, msg, 'searchField')
      let searchField = String(msgSearchField !== undefined ? msgSearchField : node.searchField || 'sAMAccountName').trim()
      let customSearchAttribute = inputUtils.resolve(RED, msg, 'customSearchAttribute', node.customSearchAttribute)
      const additionalAttributesValue = inputUtils.resolve(RED, msg, 'additionalAttributes', node.additionalAttributes)
      const additionalAttributes = parseAttributes(additionalAttributesValue)
      const returnFirstOnly = toBoolean(inputUtils.resolve(RED, msg, 'returnFirstOnly', node.returnFirstOnly), false)
      const requireExactlyOne = toBoolean(inputUtils.resolve(RED, msg, 'requireExactlyOne', node.requireExactlyOne), false)
      const setAdDn = toBoolean(inputUtils.resolve(RED, msg, 'setAdDn', node.setAdDn), false)
      const returnAccountStatus = toBoolean(inputUtils.resolve(RED, msg, 'returnAccountStatus', node.returnAccountStatus), false)
      const returnPasswordExpiration = toBoolean(inputUtils.resolve(RED, msg, 'returnPasswordExpiration', node.returnPasswordExpiration), false)
      const passwordExpirationWarningDays = normalizePositiveInteger(inputUtils.resolve(RED, msg, 'passwordExpirationWarningDays', node.passwordExpirationWarningDays), node.passwordExpirationWarningDays)
      const returnManager = toBoolean(inputUtils.resolve(RED, msg, 'returnManager', node.returnManager), false)
      const managerAttributes = parseLookupAttributes(inputUtils.resolve(RED, msg, 'managerAttributes', node.managerAttributes), MANAGER_LOOKUP_ATTRIBUTES)
      const returnDirectReports = toBoolean(inputUtils.resolve(RED, msg, 'returnDirectReports', node.returnDirectReports), false)
      const directReportAttributes = parseLookupAttributes(inputUtils.resolve(RED, msg, 'directReportAttributes', node.directReportAttributes), DIRECT_REPORT_LOOKUP_ATTRIBUTES)
      const returnStaleStatus = toBoolean(inputUtils.resolve(RED, msg, 'returnStaleStatus', node.returnStaleStatus), false)
      const staleThresholdDays = normalizePositiveInteger(inputUtils.resolve(RED, msg, 'staleThresholdDays', node.staleThresholdDays), node.staleThresholdDays)
      const returnSummary = toBoolean(inputUtils.resolve(RED, msg, 'returnSummary', node.returnSummary), false)
      const returnRaw = toBoolean(inputUtils.resolve(RED, msg, 'returnRaw', node.returnRaw), false)
      const groupDetails = normalizeGroupDetails(inputUtils.resolve(RED, msg, 'groupDetails', node.groupDetails), node.groupDetails)
      const memberFilter = normalizeMemberFilter(inputUtils.resolve(RED, msg, 'memberFilter', node.memberFilter), node.memberFilter)
      const returnNestedGroups = toBoolean(inputUtils.resolve(RED, msg, 'returnNestedGroups', node.returnNestedGroups), false)
      const returnEffectiveMembers = toBoolean(inputUtils.resolve(RED, msg, 'returnEffectiveMembers', node.returnEffectiveMembers), false)
      const returnMemberCount = toBoolean(inputUtils.resolve(RED, msg, 'returnMemberCount', node.returnMemberCount), false)
      const returnEmptyGroupStatus = toBoolean(inputUtils.resolve(RED, msg, 'returnEmptyGroupStatus', node.returnEmptyGroupStatus), false)
      const returnGroupNestingDepth = toBoolean(inputUtils.resolve(RED, msg, 'returnGroupNestingDepth', node.returnGroupNestingDepth), false)
      const groupNestingDepthLimit = normalizePositiveInteger(inputUtils.resolve(RED, msg, 'groupNestingDepthLimit', node.groupNestingDepthLimit), node.groupNestingDepthLimit)

      if (!KNOWN_SEARCH_FIELDS[searchField] && /^[a-zA-Z][a-zA-Z0-9-]*$/.test(searchField)) {
        customSearchAttribute = searchField
        searchField = 'custom'
      }

      if (!searchValue) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_SEARCH_VALUE',
          message: 'Search value is required.',
          hint: 'Pass the search value in msg.' + node.searchValueProperty,
          operation: 'objectLookup'
        }, errorUtils.includeErrorDetails(RED, msg), node)
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure('objectLookup', error))
        utils.cleanupSecrets(RED, msg)
        node.send(msg)
        return
      }

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'connecting', 'connecting') })

        const ad = await adClient.createClient(node, configNode, msg, node.baseDN)
        const filter = buildLookupFilter(objectType, searchField, customSearchAttribute, searchValue)
        const attributes = getLookupAttributes(objectType, additionalAttributes, returnAccountStatus, returnPasswordExpiration, returnManager, returnDirectReports, returnStaleStatus, returnSummary)

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'queryingObjects', 'querying objects') })

        const search = await searchObjects(ad, filter, attributes)
        let foundObjects = search.objects
        const totalCount = foundObjects.length

        if (requireExactlyOne && totalCount !== 1) {
          const code = totalCount === 0 ? 'OBJECT_NOT_FOUND' : 'AMBIGUOUS_OBJECT_LOOKUP'
          const error = errorUtils.createError(null, {
            code: code,
            message: 'Expected exactly one result, but found ' + totalCount + '.',
            hint: totalCount === 0 ? 'Check object type, search field, search value and Base DN.' : 'Use a more specific search value or distinguishedName.',
            operation: 'objectLookup',
            details: {
              objectType: objectType,
              searchField: objectType === 'custom' ? 'custom LDAP filter' : normalizeSearchField(searchField, customSearchAttribute),
              searchValue: searchValue,
              count: totalCount
            }
          }, errorUtils.includeErrorDetails(RED, msg), node)

          msg.error = error
          const output = outputUtils.failure('objectLookup', error, {
            objectType: objectType,
            searchField: objectType === 'custom' ? 'custom LDAP filter' : normalizeSearchField(searchField, customSearchAttribute),
            searchValue: searchValue,
            count: totalCount,
            objects: []
          })

          if (returnRaw) {
            output.raw = search.raw
          }

          utils.setMessageProperty(RED, msg, node.outputProperty, output)

          node.status({ fill: 'red', shape: 'dot', text: totalCount === 0 ? i18nUtils.status(node, 'noObjectFound', 'no object found') : i18nUtils.status(node, 'ambiguousLookup', 'ambiguous lookup') })
          utils.cleanupSecrets(RED, msg)
          node.send(msg)
          return
        }

        if (returnFirstOnly && foundObjects.length > 1) {
          foundObjects = foundObjects.slice(0, 1)
        }

        let outputObjects

        if (objectType === 'group') {
          outputObjects = []

          const groupAnalysisOptions = {
            returnNestedGroups: returnNestedGroups,
            returnEffectiveMembers: returnEffectiveMembers,
            returnMemberCount: returnMemberCount,
            returnEmptyGroupStatus: returnEmptyGroupStatus,
            returnGroupNestingDepth: returnGroupNestingDepth,
            groupNestingDepthLimit: groupNestingDepthLimit,
            returnSummary: returnSummary
          }

          for (let i = 0; i < foundObjects.length; i++) {
            outputObjects.push(await groupUtils.buildGroupOutput(ad, foundObjects[i], groupDetails, memberFilter, additionalAttributes, groupAnalysisOptions))
          }
        } else {
          outputObjects = []

          for (let i = 0; i < foundObjects.length; i++) {
            const obj = foundObjects[i]
            const output = objectType === 'computer'
              ? sanitizeComputerObject(obj, additionalAttributes)
              : sanitizeObject(obj, objectType, additionalAttributes)

            if (objectType === 'user' && (returnAccountStatus || returnPasswordExpiration)) {
              output.accountStatus = buildAccountStatus(obj, returnPasswordExpiration, passwordExpirationWarningDays)
            }

            if (objectType === 'user' && returnManager) {
              output.manager = await buildManagerOutput(ad, utils.getObjectValue(obj, 'manager'), managerAttributes)
            }

            if (objectType === 'user' && returnDirectReports) {
              output.directReports = await buildDirectReportsOutput(ad, utils.getObjectValue(obj, 'directReports'), directReportAttributes)
            }

            if ((objectType === 'user' || objectType === 'computer') && returnStaleStatus) {
              output.staleStatus = buildStaleStatus(obj, staleThresholdDays)
            }

            if (returnSummary) {
              output.summary = await buildObjectSummary(ad, obj, objectType, staleThresholdDays)
            }

            outputObjects.push(output)
          }
        }

        const output = outputUtils.success('objectLookup', {
          objectType: objectType,
          searchField: objectType === 'custom' ? 'custom LDAP filter' : normalizeSearchField(searchField, customSearchAttribute),
          searchValue: searchValue,
          count: outputObjects.length,
          objects: outputObjects
        })

        if (outputObjects.length === 1) {
          output.object = outputObjects[0]
        }

        if (returnFirstOnly && totalCount > outputObjects.length) {
          output.totalCount = totalCount
        }

        if (returnRaw) {
          output.raw = search.raw
        }

        utils.setMessageProperty(RED, msg, node.outputProperty, output)

        if (setAdDn && totalCount === 1 && outputObjects.length === 1) {
          const outputDn = getDnFromOutputObject(outputObjects[0])

          if (outputDn) {
            if (!msg.ad || typeof msg.ad !== 'object') {
              msg.ad = {}
            }

            msg.ad.dn = outputDn
          }
        }

        node.status({ fill: 'green', shape: 'dot', text: i18nUtils.status(node, 'objectsFound', 'objects found: {{count}}', { count: outputObjects.length }) })
        utils.cleanupSecrets(RED, msg)
        node.send(msg)
      } catch (e) {
        const error = errorUtils.createError(e, { operation: 'objectLookup' }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'Object lookup error: ' + error.message
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        utils.cleanupSecrets(RED, msg)
        node.error(errTxt, msg)
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure('objectLookup', error))
        utils.cleanupSecrets(RED, msg)
        node.send(msg)
      }
    })
  }

  RED.nodes.registerType('ms-ad-object-lookup', objectLookupNode)
}
