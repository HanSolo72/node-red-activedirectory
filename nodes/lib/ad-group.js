'use strict'

const utils = require('../ad-utils')
const valueUtils = require('./ad-value-utils')
const objectTypes = require('./ad-object-types')

const normalizeOutputValue = valueUtils.normalizeOutputValue
const getMemberTypeFilter = objectTypes.getMemberTypeFilter
const getLookupAttributes = objectTypes.getLookupAttributes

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

function sanitizeObject (obj, objectType, additionalAttributes) {
  return fallbackSanitizeObject(obj, getLookupAttributes(objectType, additionalAttributes))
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

async function getGroupRelatedObjects (ad, groupDn, recursive, memberFilter, additionalAttributes) {
  const escapedGroupDn = utils.escapeLdapFilterValue(groupDn)
  const membershipAttribute = recursive ? 'memberOf:1.2.840.113556.1.4.1941:=' : 'memberOf='
  const typeFilter = getMemberTypeFilter(memberFilter)
  const filter = '(&' + typeFilter + '(' + membershipAttribute + escapedGroupDn + '))'
  const attributes = getLookupAttributes('any', additionalAttributes)
  const search = await searchObjects(ad, filter, attributes)

  return search.objects.map(function (obj) {
    return sanitizeObject(obj, 'any', additionalAttributes)
  })
}

async function getParentGroups (ad, groupDn) {
  const escapedGroupDn = utils.escapeLdapFilterValue(groupDn)
  const filter = '(&(objectClass=group)(member=' + escapedGroupDn + '))'
  const search = await searchObjects(ad, filter, utils.getGroupAttributes())

  return search.objects.map(function (group) {
    return utils.sanitizeGroup(group)
  })
}


async function getGroupNestingDepth (ad, groupDn, maxDepth) {
  const rootDn = String(groupDn || '').trim()
  const depthLimit = normalizePositiveInteger(maxDepth, 25)

  if (!rootDn) {
    return 0
  }

  let depth = 0
  let currentLevel = [rootDn]
  const seen = {}
  seen[rootDn.toLowerCase()] = true

  for (let level = 1; level <= depthLimit && currentLevel.length > 0; level++) {
    const nextLevel = []

    for (let i = 0; i < currentLevel.length; i++) {
      const childGroups = await getGroupRelatedObjects(ad, currentLevel[i], false, 'groups', [])

      for (let j = 0; j < childGroups.length; j++) {
        const childDn = utils.getDnFromAdObject(childGroups[j])

        if (!childDn) {
          continue
        }

        const key = String(childDn).toLowerCase()

        if (seen[key]) {
          continue
        }

        seen[key] = true
        nextLevel.push(childDn)
      }
    }

    if (nextLevel.length > 0) {
      depth = level
    }

    currentLevel = nextLevel
  }

  return depth
}

async function buildGroupAnalysisOutput (ad, groupDn, memberFilter, additionalAttributes, options, cache) {
  const result = {}
  const cached = cache || {}
  const needCounts = options.returnMemberCount || options.returnEmptyGroupStatus || options.returnSummary || options.includeAnalysisForGroupDetails
  let directMembersForCounts = cached.directMembersForCounts || null
  let recursiveMembersForCounts = cached.recursiveMembersForCounts || null

  if (needCounts && !directMembersForCounts) {
    directMembersForCounts = await getGroupRelatedObjects(ad, groupDn, false, 'all', [])
  }

  if (needCounts && !recursiveMembersForCounts) {
    recursiveMembersForCounts = await getGroupRelatedObjects(ad, groupDn, true, 'all', [])
  }

  if (options.returnMemberCount || options.includeAnalysisForGroupDetails) {
    result.memberCount = recursiveMembersForCounts.length
    result.directMemberCount = directMembersForCounts.length
    result.nestedMemberCount = Math.max(0, recursiveMembersForCounts.length - directMembersForCounts.length)
  }

  if (options.returnEmptyGroupStatus || options.includeAnalysisForGroupDetails) {
    result.empty = directMembersForCounts.length === 0
  }

  if (options.returnNestedGroups || options.includeAnalysisForGroupDetails) {
    result.nestedGroups = cached.nestedGroups || await getGroupRelatedObjects(ad, groupDn, true, 'groups', additionalAttributes)
  }

  if (options.returnEffectiveMembers && !result.effectiveMembers) {
    result.effectiveMembers = cached.effectiveMembers || await getGroupRelatedObjects(ad, groupDn, true, memberFilter, additionalAttributes)
  }

  if (options.returnGroupNestingDepth || options.includeAnalysisForGroupDetails) {
    result.nestingDepth = await getGroupNestingDepth(ad, groupDn, options.groupNestingDepthLimit)
  }

  if (options.returnSummary) {
    result.summary = {
      type: 'group',
      empty: directMembersForCounts.length === 0,
      directMemberCount: directMembersForCounts.length,
      memberCount: recursiveMembersForCounts.length,
      nestedMemberCount: Math.max(0, recursiveMembersForCounts.length - directMembersForCounts.length)
    }

    if (result.nestingDepth !== undefined) {
      result.summary.nestingDepth = result.nestingDepth
    }
  }

  return result
}

async function buildGroupOutput (ad, group, groupDetails, memberFilter, additionalAttributes, groupAnalysisOptions) {
  const groupDn = utils.getDnFromAdObject(group)
  const output = {
    group: sanitizeObject(group, 'group', additionalAttributes)
  }
  const analysisOptions = groupAnalysisOptions || {}
  const cache = {}

  if (!groupDn) {
    output.warning = 'Group distinguishedName was not returned. Member details cannot be queried.'
    return output
  }

  if (groupDetails === 'directMembers' || groupDetails === 'allDetails') {
    output.directMembers = await getGroupRelatedObjects(ad, groupDn, false, memberFilter, additionalAttributes)
    output.members = output.directMembers
  }

  if (groupDetails === 'recursiveMembers' || groupDetails === 'allDetails') {
    output.effectiveMembers = await getGroupRelatedObjects(ad, groupDn, true, memberFilter, additionalAttributes)
    output.membersRecursive = output.effectiveMembers
    cache.effectiveMembers = output.effectiveMembers
  }

  if (groupDetails === 'memberOf' || groupDetails === 'allDetails') {
    output.memberOf = await getParentGroups(ad, groupDn)
  }

  if (groupDetails !== 'groupOnly') {
    analysisOptions.includeAnalysisForGroupDetails = true
  }

  const groupAnalysis = await buildGroupAnalysisOutput(ad, groupDn, memberFilter, additionalAttributes, analysisOptions, cache)
  Object.keys(groupAnalysis).forEach(function (key) {
    if (output[key] === undefined) {
      output[key] = groupAnalysis[key]
    }
  })

  return output
}


module.exports = {
  getGroupRelatedObjects: getGroupRelatedObjects,
  getParentGroups: getParentGroups,
  getGroupNestingDepth: getGroupNestingDepth,
  buildGroupAnalysisOutput: buildGroupAnalysisOutput,
  buildGroupOutput: buildGroupOutput
}
