'use strict'

const utils = require('./ad-utils')

const ACCOUNTDISABLE = 0x0002

const USER_WRITE_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'sAMAccountName',
  'userPrincipalName',
  'displayName',
  'mail',
  'userAccountControl',
  'lockoutTime',
  'objectClass'
]

const GROUP_WRITE_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'cn',
  'name',
  'sAMAccountName',
  'description',
  'objectClass'
]

function toBoolean (value, defaultValue) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'number') {
    return value !== 0
  }

  if (typeof value === 'string') {
    const normalized = value.toLowerCase().trim()

    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
      return true
    }

    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
      return false
    }
  }

  return defaultValue
}

function normalizeUserSearchField (value) {
  const field = String(value || 'auto').trim()
  const valid = {
    auto: true,
    distinguishedName: true,
    sAMAccountName: true,
    userPrincipalName: true
  }

  return valid[field] ? field : 'auto'
}

function normalizeGroupSearchField (value) {
  const field = String(value || 'auto').trim()
  const valid = {
    auto: true,
    distinguishedName: true,
    sAMAccountName: true,
    cn: true,
    name: true
  }

  return valid[field] ? field : 'auto'
}

function normalizeUserAccountAction (value, defaultValue) {
  const action = String(value || defaultValue || 'disable').trim()
  const valid = {
    disable: true,
    enable: true,
    unlock: true
  }

  return valid[action] ? action : (defaultValue || 'disable')
}

function normalizeDesiredState (value, defaultValue) {
  const state = String(value || defaultValue || 'present').trim()
  const valid = {
    present: true,
    absent: true
  }

  return valid[state] ? state : (defaultValue || 'present')
}

function getSamFromDownLevelLogonName (identity) {
  const value = String(identity || '').trim()
  const slashIndex = value.indexOf('\\')

  if (slashIndex >= 0 && slashIndex < value.length - 1) {
    return value.substring(slashIndex + 1).trim()
  }

  return ''
}

function attributeFilter (attributeName, value) {
  return '(' + attributeName + '=' + utils.escapeLdapFilterValue(value) + ')'
}

function anyFilter (filters) {
  if (filters.length === 0) {
    return ''
  }

  if (filters.length === 1) {
    return filters[0]
  }

  return '(|' + filters.join('') + ')'
}

function buildUserFilter (identity, searchField) {
  const value = String(identity || '').trim()
  const field = normalizeUserSearchField(searchField)

  if (!value) {
    return ''
  }

  if (field === 'distinguishedName') {
    return '(&(objectCategory=person)(objectClass=user)' + attributeFilter('distinguishedName', value) + ')'
  }

  if (field === 'sAMAccountName') {
    return '(&(objectCategory=person)(objectClass=user)' + attributeFilter('sAMAccountName', value) + ')'
  }

  if (field === 'userPrincipalName') {
    return '(&(objectCategory=person)(objectClass=user)' + attributeFilter('userPrincipalName', value) + ')'
  }

  if (utils.isDistinguishedName(value)) {
    return '(&(objectCategory=person)(objectClass=user)' + attributeFilter('distinguishedName', value) + ')'
  }

  const filters = [
    attributeFilter('sAMAccountName', value),
    attributeFilter('userPrincipalName', value)
  ]
  const sam = getSamFromDownLevelLogonName(value)

  if (sam) {
    filters.push(attributeFilter('sAMAccountName', sam))
  }

  return '(&(objectCategory=person)(objectClass=user)' + anyFilter(filters) + ')'
}

function buildGroupFilter (identity, searchField) {
  const value = String(identity || '').trim()
  const field = normalizeGroupSearchField(searchField)

  if (!value) {
    return ''
  }

  if (field !== 'auto') {
    return '(&(objectClass=group)' + attributeFilter(field, value) + ')'
  }

  if (utils.isDistinguishedName(value)) {
    return '(&(objectClass=group)' + attributeFilter('distinguishedName', value) + ')'
  }

  return '(&(objectClass=group)' + anyFilter([
    attributeFilter('sAMAccountName', value),
    attributeFilter('cn', value),
    attributeFilter('name', value)
  ]) + ')'
}

function summarizeUser (input, searchField, user) {
  return {
    input: input,
    searchField: normalizeUserSearchField(searchField),
    dn: utils.getDnFromAdObject(user),
    sAMAccountName: utils.getObjectValue(user, 'sAMAccountName') || null,
    userPrincipalName: utils.getObjectValue(user, 'userPrincipalName') || null,
    displayName: utils.getObjectValue(user, 'displayName') || null,
    mail: utils.getObjectValue(user, 'mail') || null
  }
}

function summarizeGroup (input, searchField, group) {
  return {
    input: input,
    searchField: normalizeGroupSearchField(searchField),
    dn: utils.getDnFromAdObject(group),
    cn: utils.getObjectValue(group, 'cn') || null,
    name: utils.getObjectValue(group, 'name') || null,
    sAMAccountName: utils.getObjectValue(group, 'sAMAccountName') || null
  }
}

async function resolveUserExactlyOne (ad, identity, searchField) {
  const filter = buildUserFilter(identity, searchField)

  if (!filter) {
    throw new Error('User input is required.')
  }

  const results = await utils.findAd(ad, {
    filter: filter,
    attributes: USER_WRITE_ATTRIBUTES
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

async function resolveGroupExactlyOne (ad, identity, searchField) {
  const filter = buildGroupFilter(identity, searchField)

  if (!filter) {
    throw new Error('Group input is required.')
  }

  const results = await utils.findAd(ad, {
    filter: filter,
    attributes: GROUP_WRITE_ATTRIBUTES
  })
  const groups = results && results.groups ? results.groups : []

  if (groups.length === 0) {
    throw new Error('Group not found: ' + identity)
  }

  if (groups.length > 1) {
    throw new Error('Group input is ambiguous. Found ' + groups.length + ' matching groups. Please use distinguishedName.')
  }

  const dn = utils.getDnFromAdObject(groups[0])

  if (!dn) {
    throw new Error('Group was found, but no distinguishedName was returned.')
  }

  return groups[0]
}

function parseInteger (value, defaultValue) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? parseInteger(value[0], defaultValue) : defaultValue
  }

  const parsed = parseInt(String(value), 10)

  return isFinite(parsed) ? parsed : defaultValue
}

function parseBigIntValue (value, defaultValue) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? parseBigIntValue(value[0], defaultValue) : defaultValue
  }

  try {
    return BigInt(String(value))
  } catch (e) {
    return defaultValue
  }
}

async function isDirectGroupMember (ad, groupDn, memberDn) {
  const results = await utils.findAd(ad, {
    filter: '(&' +
      '(objectClass=group)' +
      attributeFilter('distinguishedName', groupDn) +
      attributeFilter('member', memberDn) +
      ')',
    attributes: ['distinguishedName', 'objectClass']
  })
  const groups = results && results.groups ? results.groups : []

  return groups.length > 0
}

module.exports = {
  ACCOUNTDISABLE: ACCOUNTDISABLE,
  USER_WRITE_ATTRIBUTES: USER_WRITE_ATTRIBUTES,
  GROUP_WRITE_ATTRIBUTES: GROUP_WRITE_ATTRIBUTES,
  toBoolean: toBoolean,
  normalizeUserSearchField: normalizeUserSearchField,
  normalizeGroupSearchField: normalizeGroupSearchField,
  normalizeUserAccountAction: normalizeUserAccountAction,
  normalizeDesiredState: normalizeDesiredState,
  buildUserFilter: buildUserFilter,
  buildGroupFilter: buildGroupFilter,
  summarizeUser: summarizeUser,
  summarizeGroup: summarizeGroup,
  resolveUserExactlyOne: resolveUserExactlyOne,
  resolveGroupExactlyOne: resolveGroupExactlyOne,
  parseInteger: parseInteger,
  parseBigIntValue: parseBigIntValue,
  isDirectGroupMember: isDirectGroupMember
}
