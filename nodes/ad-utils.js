'use strict'

const adClient = require('./ad-client')
const inputUtils = require('./input-utils')

const BASE_USER_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'sAMAccountName',
  'userPrincipalName',
  'displayName',
  'mail'
]

const BASE_GROUP_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'cn',
  'name',
  'sAMAccountName',
  'description'
]

const BLOCKED_USER_ATTRIBUTES = {
  unicodepwd: true,
  userpassword: true,
  supplementalcredentials: true,
  ntpwdhash: true,
  lmpwdhash: true
}

function setMessageProperty (RED, msg, path, value) {
  const normalized = inputUtils.normalizePropertyPath(path, 'payload') || 'payload'
  RED.util.setMessageProperty(msg, normalized, value, true)
  return msg
}

function deleteMessageProperty (RED, msg, path) {
  const normalized = inputUtils.normalizePropertyPath(path)

  if (!normalized) {
    return
  }

  const parts = RED.util.normalisePropertyExpression(normalized, msg)
  let obj = msg

  for (let i = 0; i < parts.length - 1; i++) {
    if (!obj || typeof obj !== 'object') {
      return
    }

    obj = obj[parts[i]]
  }

  if (obj && typeof obj === 'object') {
    delete obj[parts[parts.length - 1]]
  }
}

function cleanupSecrets (RED, msg, passwordProperty) {
  delete msg.tlsOptions
  delete msg.password
  delete msg.credentials

  deleteMessageProperty(RED, msg, passwordProperty)
  deleteMessageProperty(RED, msg, 'ad.password')
  deleteMessageProperty(RED, msg, 'payload.password')
  deleteMessageProperty(RED, msg, 'password')
  deleteMessageProperty(RED, msg, 'credentials')

  if (msg.payload && typeof msg.payload === 'object') {
    delete msg.payload.password
    delete msg.payload.credentials
  }

  if (msg.ad && typeof msg.ad === 'object') {
    delete msg.ad.password
    delete msg.ad.credentials
  }

  // HTTP In nodes keep submitted form fields in msg.req.body.
  // Remove common secret fields there as well, otherwise Debug nodes
  // using the complete msg object can still show the cleartext password.
  if (msg.req && msg.req.body && typeof msg.req.body === 'object') {
    delete msg.req.body.password
    delete msg.req.body.credentials
    delete msg.req.body.pass
  }

  return msg
}

function escapeLdapFilterValue (value) {
  return String(value || '')
    .replace(/\\/g, '\\5c')
    .replace(/\*/g, '\\2a')
    .replace(/\(/g, '\\28')
    .replace(/\)/g, '\\29')
    .replace(/\0/g, '\\00')
}

function isDistinguishedName (value) {
  return /^\s*[a-z][a-z0-9-]*\s*=.+,/i.test(String(value || ''))
}

function getObjectValue (obj, attr) {
  if (!obj || !attr) {
    return undefined
  }

  if (obj[attr] !== undefined) {
    return obj[attr]
  }

  const wanted = String(attr).toLowerCase()
  const keys = Object.keys(obj)

  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === wanted) {
      return obj[keys[i]]
    }
  }

  return undefined
}

function getDnFromAdObject (obj) {
  if (!obj) {
    return null
  }

  return getObjectValue(obj, 'dn') || getObjectValue(obj, 'distinguishedName') || null
}

function normalizeOutputValue (value) {
  if (Array.isArray(value) && value.length === 0) {
    return null
  }

  return value
}

function parseAttributeList (value, blockedMap) {
  const result = []
  const seen = {}

  String(value || '')
    .split(',')
    .map(function (attr) {
      return attr.trim()
    })
    .filter(Boolean)
    .forEach(function (attr) {
      if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(attr)) {
        return
      }

      const key = attr.toLowerCase()

      if (blockedMap && blockedMap[key]) {
        return
      }

      if (!seen[key]) {
        seen[key] = true
        result.push(attr)
      }
    })

  return result
}

function mergeAttributes (baseAttributes, additionalAttributes) {
  const result = []
  const seen = {}

  ;(baseAttributes || []).concat(additionalAttributes || []).forEach(function (attr) {
    const key = String(attr || '').toLowerCase()

    if (!key || seen[key]) {
      return
    }

    seen[key] = true
    result.push(attr)
  })

  return result
}

function getUserAttributes (additionalAttributes) {
  return mergeAttributes(BASE_USER_ATTRIBUTES, additionalAttributes || [])
}

function getGroupAttributes (additionalAttributes) {
  return mergeAttributes(BASE_GROUP_ATTRIBUTES, additionalAttributes || [])
}

function sanitizeAdObject (obj, attributes) {
  if (!obj) {
    return null
  }

  const result = {}
  const attrList = attributes || []

  attrList.forEach(function (attr) {
    const value = getObjectValue(obj, attr)

    if (value !== undefined && value !== null) {
      result[attr] = normalizeOutputValue(value)
    }
  })

  const dn = getDnFromAdObject(obj)

  if (dn && !result.dn) {
    result.dn = dn
  }

  return result
}

function sanitizeUser (user, additionalAttributes) {
  return sanitizeAdObject(user, getUserAttributes(additionalAttributes))
}

function sanitizeGroup (group, additionalAttributes) {
  return sanitizeAdObject(group, getGroupAttributes(additionalAttributes))
}

function findAd (ad, opts) {
  return adClient.search(ad, opts)
}

function findGroup (ad, groupName) {
  return adClient.findGroup(ad, groupName)
}

function getUsersForGroup (ad, groupName) {
  return adClient.getUsersForGroup(ad, groupName)
}

function getGroupMembershipForGroup (ad, groupName) {
  return adClient.getGroupMembershipForGroup(ad, groupName)
}

async function resolveGroupDn (ad, requiredGroup) {
  const groupInput = String(requiredGroup || '').trim()

  if (!groupInput) {
    return null
  }

  const escapedGroup = escapeLdapFilterValue(groupInput)

  const opts = {
    filter: isDistinguishedName(groupInput)
      ? '(&(objectClass=group)(distinguishedName=' + escapedGroup + '))'
      : '(&(objectClass=group)(|(cn=' + escapedGroup + ')(name=' + escapedGroup + ')(sAMAccountName=' + escapedGroup + ')))',
    attributes: getGroupAttributes()
  }

  const results = await findAd(ad, opts)
  const groups = results && results.groups ? results.groups : []

  if (groups.length === 0) {
    return null
  }

  if (groups.length > 1) {
    throw new Error('Group name is ambiguous. Found ' + groups.length + ' matching groups. Please use the distinguishedName.')
  }

  const groupDn = getDnFromAdObject(groups[0])

  if (!groupDn) {
    throw new Error('Required group was found, but no distinguishedName was returned.')
  }

  return groupDn
}

function addIdentityFilter (filters, seen, value) {
  const identity = String(value || '').trim()

  if (!identity) {
    return
  }

  const key = identity.toLowerCase()

  if (seen[key]) {
    return
  }

  seen[key] = true

  const escapedIdentity = escapeLdapFilterValue(identity)

  if (isDistinguishedName(identity)) {
    filters.push('(distinguishedName=' + escapedIdentity + ')')
  } else {
    filters.push('(sAMAccountName=' + escapedIdentity + ')')
    filters.push('(userPrincipalName=' + escapedIdentity + ')')
  }

  const slashIndex = identity.indexOf('\\')

  if (slashIndex >= 0 && slashIndex < identity.length - 1) {
    const samOnly = identity.substring(slashIndex + 1).trim()

    if (samOnly) {
      addIdentityFilter(filters, seen, samOnly)
    }
  }
}

function buildUserIdentityFilter (identityValues) {
  const filters = []
  const seen = {}

  ;(identityValues || []).forEach(function (value) {
    addIdentityFilter(filters, seen, value)
  })

  if (filters.length === 0) {
    return ''
  }

  if (filters.length === 1) {
    return filters[0]
  }

  return '(|' + filters.join('') + ')'
}

async function findUserByIdentity (ad, identityValues, additionalAttributes) {
  const identityFilter = buildUserIdentityFilter(identityValues)

  if (!identityFilter) {
    return null
  }

  const filter = '(&' +
    '(objectCategory=person)' +
    '(objectClass=user)' +
    identityFilter +
    ')'

  const opts = {
    filter: filter,
    attributes: getUserAttributes(additionalAttributes)
  }

  const results = await findAd(ad, opts)
  const users = results && results.users ? results.users : []

  if (users.length === 0) {
    return null
  }

  return sanitizeUser(users[0], additionalAttributes)
}

function getIdentityValuesForUser (username, foundUser, loginName) {
  const identityValues = []

  if (username) {
    identityValues.push(username)
  }

  if (loginName) {
    identityValues.push(loginName)
  }

  if (foundUser) {
    const sam = getObjectValue(foundUser, 'sAMAccountName')
    const upn = getObjectValue(foundUser, 'userPrincipalName')
    const dn = getDnFromAdObject(foundUser)

    if (sam) {
      identityValues.push(sam)
    }

    if (upn) {
      identityValues.push(upn)
    }

    if (dn) {
      identityValues.push(dn)
    }
  }

  return identityValues
}

async function checkRecursiveGroupMembership (ad, identityValues, requiredGroupDn, additionalAttributes) {
  const identityFilter = buildUserIdentityFilter(identityValues)

  if (!identityFilter) {
    throw new Error('No user identity available for authorization check.')
  }

  const escapedGroupDn = escapeLdapFilterValue(requiredGroupDn)

  const filter = '(&' +
    '(objectCategory=person)' +
    '(objectClass=user)' +
    identityFilter +
    '(memberOf:1.2.840.113556.1.4.1941:=' + escapedGroupDn + ')' +
    ')'

  const opts = {
    filter: filter,
    attributes: getUserAttributes(additionalAttributes)
  }

  const results = await findAd(ad, opts)
  const users = results && results.users ? results.users : []

  if (users.length === 0) {
    const user = await findUserByIdentity(ad, identityValues, mergeAttributes(additionalAttributes, ['objectSid', 'primaryGroupID']))
    const primary = user && await getPrimaryGroup(ad, user)
    const primaryDn = getDnFromAdObject(primary)
    if (primaryDn) {
      const directPrimary = primaryDn.toLowerCase() === String(requiredGroupDn).toLowerCase()
      const parents = directPrimary ? null : await findAd(ad, {
        filter: '(&(objectClass=group)(distinguishedName=' + escapeLdapFilterValue(requiredGroupDn) + ')(member:1.2.840.113556.1.4.1941:=' + escapeLdapFilterValue(primaryDn) + '))',
        attributes: getGroupAttributes()
      })
      if (directPrimary || (parents.groups && parents.groups.length > 0)) {
        return { authorized: true, user: sanitizeUser(user, additionalAttributes), primaryGroupDn: primaryDn }
      }
    }
  }

  return {
    authorized: users.length > 0,
    user: users.length > 0 ? sanitizeUser(users[0], additionalAttributes) : null
  }
}

async function getPrimaryGroup (ad, user) {
  const sid = String(getObjectValue(user, 'objectSid') || '')
  const ridValue = getObjectValue(user, 'primaryGroupID')
  const rid = Number(Array.isArray(ridValue) ? ridValue[0] : ridValue)
  if (!/^S-\d+-\d+(?:-\d+)+$/i.test(sid) || ridValue === undefined || !Number.isInteger(rid) || rid <= 0 || rid > 0xFFFFFFFF) return null
  const primarySid = sid.replace(/-\d+$/, '-' + rid)
  const results = await findAd(ad, { filter: '(&(objectClass=group)(objectSid=' + primarySid + '))', attributes: getGroupAttributes() })
  const groups = results && results.groups ? results.groups : []
  return groups.length === 1 ? groups[0] : null
}


async function getDirectParentGroupsForMemberDn (ad, memberDn) {
  const cleanDn = String(memberDn || '').trim()

  if (!cleanDn) {
    return []
  }

  const results = await findAd(ad, {
    filter: '(&' +
      '(objectClass=group)' +
      '(member=' + escapeLdapFilterValue(cleanDn) + ')' +
      ')',
    attributes: getGroupAttributes()
  })

  return results && results.groups ? results.groups : []
}

async function findGroupMembershipPath (ad, userDn, requiredGroupDn, primaryGroupDn) {
  const startDn = String(userDn || '').trim()
  const targetDn = String(requiredGroupDn || '').trim()

  if (!startDn || !targetDn) {
    return []
  }

  const targetKey = targetDn.toLowerCase()
  const queue = [{ dn: startDn, path: [startDn] }]
  const seen = {}
  seen[startDn.toLowerCase()] = true

  while (queue.length > 0) {
    const current = queue.shift()
    const parentGroups = await getDirectParentGroupsForMemberDn(ad, current.dn)
    if (current.dn === startDn && primaryGroupDn) parentGroups.push({ dn: primaryGroupDn })

    for (let i = 0; i < parentGroups.length; i++) {
      const parentDn = getDnFromAdObject(parentGroups[i])

      if (!parentDn) {
        continue
      }

      const parentKey = String(parentDn).toLowerCase()

      if (seen[parentKey]) {
        continue
      }

      const nextPath = current.path.concat([parentDn])

      if (parentKey === targetKey) {
        return nextPath
      }

      seen[parentKey] = true
      queue.push({ dn: parentDn, path: nextPath })
    }
  }

  return []
}

async function isUserMemberOf (ad, identityValues, requiredGroup, additionalAttributes) {
  const requiredGroupDn = await resolveGroupDn(ad, requiredGroup)

  if (!requiredGroupDn) {
    return {
      authorized: false,
      groupDn: null,
      user: null,
      groupFound: false
    }
  }

  const authorization = await checkRecursiveGroupMembership(ad, identityValues, requiredGroupDn, additionalAttributes)
  let path = []

  if (authorization.authorized && authorization.user) {
    const userDn = getDnFromAdObject(authorization.user)
    path = await findGroupMembershipPath(ad, userDn, requiredGroupDn, authorization.primaryGroupDn)

    if (path.length === 0 && userDn) {
      path = [userDn, requiredGroupDn]
    }
  }

  return {
    authorized: authorization.authorized,
    groupDn: requiredGroupDn,
    user: authorization.user,
    groupFound: true,
    path: path
  }
}

async function getUserGroupMemberships (ad, userDn) {
  const escapedUserDn = escapeLdapFilterValue(userDn)

  const directFilter = '(&' +
    '(objectClass=group)' +
    '(member=' + escapedUserDn + ')' +
    ')'

  const recursiveFilter = '(&' +
    '(objectClass=group)' +
    '(member:1.2.840.113556.1.4.1941:=' + escapedUserDn + ')' +
    ')'

  const attributes = getGroupAttributes()

  const directResults = await findAd(ad, {
    filter: directFilter,
    attributes: attributes
  })

  const recursiveResults = await findAd(ad, {
    filter: recursiveFilter,
    attributes: attributes
  })

  const directGroups = directResults && directResults.groups ? directResults.groups.slice() : []
  const recursiveGroups = recursiveResults && recursiveResults.groups ? recursiveResults.groups.slice() : []
  const user = await findUserByIdentity(ad, [userDn], ['objectSid', 'primaryGroupID'])
  const primary = user && await getPrimaryGroup(ad, user)
  if (primary) {
    directGroups.push(primary)
    recursiveGroups.push(primary)
    const parents = await findAd(ad, { filter: '(&(objectClass=group)(member:1.2.840.113556.1.4.1941:=' + escapeLdapFilterValue(getDnFromAdObject(primary)) + '))', attributes: attributes })
    recursiveGroups.push(...(parents.groups || []))
  }
  function uniqueGroups (groups) {
    const seen = new Set()
    return groups.filter(group => {
      const dn = String(getDnFromAdObject(group) || '').toLowerCase()
      if (!dn || seen.has(dn)) return false
      seen.add(dn)
      return true
    })
  }

  return {
    groups: uniqueGroups(directGroups).map(function (group) {
      return sanitizeGroup(group)
    }),
    groupsRecursive: uniqueGroups(recursiveGroups).map(function (group) {
      return sanitizeGroup(group)
    })
  }
}

function parseUserAttributes (value) {
  return parseAttributeList(value, BLOCKED_USER_ATTRIBUTES)
}

module.exports = {
  BASE_USER_ATTRIBUTES: BASE_USER_ATTRIBUTES,
  BASE_GROUP_ATTRIBUTES: BASE_GROUP_ATTRIBUTES,
  setMessageProperty: setMessageProperty,
  deleteMessageProperty: deleteMessageProperty,
  cleanupSecrets: cleanupSecrets,
  escapeLdapFilterValue: escapeLdapFilterValue,
  isDistinguishedName: isDistinguishedName,
  getObjectValue: getObjectValue,
  getDnFromAdObject: getDnFromAdObject,
  normalizeOutputValue: normalizeOutputValue,
  parseAttributeList: parseAttributeList,
  parseUserAttributes: parseUserAttributes,
  getUserAttributes: getUserAttributes,
  getGroupAttributes: getGroupAttributes,
  sanitizeUser: sanitizeUser,
  sanitizeGroup: sanitizeGroup,
  findAd: findAd,
  findGroup: findGroup,
  getUsersForGroup: getUsersForGroup,
  getGroupMembershipForGroup: getGroupMembershipForGroup,
  resolveGroupDn: resolveGroupDn,
  findUserByIdentity: findUserByIdentity,
  getIdentityValuesForUser: getIdentityValuesForUser,
  checkRecursiveGroupMembership: checkRecursiveGroupMembership,
  isUserMemberOf: isUserMemberOf,
  findGroupMembershipPath: findGroupMembershipPath,
  getUserGroupMemberships: getUserGroupMemberships
}
