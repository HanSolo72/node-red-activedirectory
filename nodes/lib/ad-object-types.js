'use strict'

const valueUtils = require('./ad-value-utils')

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

const BASE_COMPUTER_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'cn',
  'name',
  'sAMAccountName',
  'dNSHostName',
  'operatingSystem',
  'operatingSystemVersion',
  'lastLogonTimestamp',
  'userAccountControl'
]

const BASE_CONTACT_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'cn',
  'name',
  'displayName',
  'mail',
  'givenName',
  'sn',
  'telephoneNumber'
]

const BASE_OU_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'ou',
  'name',
  'description'
]

const BASE_ANY_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'cn',
  'name',
  'objectClass',
  'objectCategory',
  'sAMAccountName',
  'userPrincipalName',
  'displayName',
  'mail'
]

const ACCOUNT_STATUS_ATTRIBUTES = [
  'userAccountControl',
  'lockoutTime',
  'accountExpires',
  'lastLogonTimestamp',
  'pwdLastSet'
]

const PASSWORD_EXPIRATION_ATTRIBUTES = [
  'msDS-UserPasswordExpiryTimeComputed'
]

const COMPUTED_LOCKOUT_ATTRIBUTES = [
  'msDS-User-Account-Control-Computed'
]

const MANAGER_LOOKUP_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'sAMAccountName',
  'userPrincipalName',
  'displayName',
  'mail'
]

const DIRECT_REPORT_LOOKUP_ATTRIBUTES = [
  'dn',
  'distinguishedName',
  'sAMAccountName',
  'userPrincipalName',
  'displayName',
  'mail',
  'department'
]

const VALID_OBJECT_TYPES = {
  user: true,
  group: true,
  computer: true,
  contact: true,
  organizationalUnit: true,
  any: true,
  custom: true
}

const OBJECT_TYPE_ALIASES = {
  users: 'user',
  groups: 'group',
  computers: 'computer',
  contacts: 'contact',
  ou: 'organizationalUnit',
  organizationalunit: 'organizationalUnit',
  organisationalunit: 'organizationalUnit',
  organizationalunits: 'organizationalUnit',
  anyobject: 'any',
  all: 'any',
  customldapfilter: 'custom',
  ldapfilter: 'custom'
}

const KNOWN_SEARCH_FIELDS = {
  sAMAccountName: true,
  userPrincipalName: true,
  cn: true,
  name: true,
  mail: true,
  displayName: true,
  distinguishedName: true,
  dNSHostName: true,
  custom: true
}

function normalizeObjectType (value, defaultValue) {
  const input = String(value || defaultValue || 'user').trim()

  if (VALID_OBJECT_TYPES[input]) {
    return input
  }

  const key = input.replace(/[^a-zA-Z]/g, '').toLowerCase()

  if (OBJECT_TYPE_ALIASES[key]) {
    return OBJECT_TYPE_ALIASES[key]
  }

  return defaultValue || 'user'
}

function getObjectTypeFilter (objectType) {
  switch (objectType) {
    case 'user':
      return '(&(objectCategory=person)(objectClass=user))'
    case 'group':
      return '(objectClass=group)'
    case 'computer':
      return '(objectClass=computer)'
    case 'contact':
      return '(&(objectCategory=person)(objectClass=contact))'
    case 'organizationalUnit':
      return '(objectClass=organizationalUnit)'
    case 'any':
    case 'custom':
    default:
      return '(objectClass=*)'
  }
}

function getMemberTypeFilter (memberFilter) {
  switch (memberFilter) {
    case 'users':
      return '(&(objectCategory=person)(objectClass=user))'
    case 'groups':
      return '(objectClass=group)'
    case 'computers':
      return '(objectClass=computer)'
    case 'all':
    default:
      return '(objectClass=*)'
  }
}

function getBaseAttributes (objectType) {
  switch (objectType) {
    case 'user':
      return BASE_USER_ATTRIBUTES
    case 'group':
      return BASE_GROUP_ATTRIBUTES
    case 'computer':
      return BASE_COMPUTER_ATTRIBUTES
    case 'contact':
      return BASE_CONTACT_ATTRIBUTES
    case 'organizationalUnit':
      return BASE_OU_ATTRIBUTES
    case 'any':
    case 'custom':
    default:
      return BASE_ANY_ATTRIBUTES
  }
}

function normalizeLookupOptions (optionsOrObjectType, additionalAttributes, includeAccountStatusAttributes, includePasswordExpirationAttributes, includeManager, includeDirectReports, includeStaleStatus, includeSummary) {
  if (optionsOrObjectType && typeof optionsOrObjectType === 'object' && !Array.isArray(optionsOrObjectType)) {
    return optionsOrObjectType
  }

  return {
    objectType: optionsOrObjectType,
    additionalAttributes: additionalAttributes,
    returnAccountStatus: includeAccountStatusAttributes,
    returnPasswordExpiration: includePasswordExpirationAttributes,
    returnManager: includeManager,
    returnDirectReports: includeDirectReports,
    returnStaleStatus: includeStaleStatus,
    returnSummary: includeSummary
  }
}

function getLookupAttributes (optionsOrObjectType, additionalAttributes, includeAccountStatusAttributes, includePasswordExpirationAttributes, includeManager, includeDirectReports, includeStaleStatus, includeSummary) {
  const options = normalizeLookupOptions(optionsOrObjectType, additionalAttributes, includeAccountStatusAttributes, includePasswordExpirationAttributes, includeManager, includeDirectReports, includeStaleStatus, includeSummary)
  const objectType = normalizeObjectType(options.objectType, 'user')
  const extraAttributes = valueUtils.parseAttributes(options.additionalAttributes)
  let attributes = valueUtils.mergeAttributes(getBaseAttributes(objectType), extraAttributes)

  if (objectType === 'user' && (options.returnAccountStatus || options.returnPasswordExpiration || options.returnStaleStatus || options.returnSummary)) {
    attributes = valueUtils.mergeAttributes(attributes, ACCOUNT_STATUS_ATTRIBUTES)
  }

  // Password expiration returns accountStatus, which includes the same locked field as the summary.
  if (objectType === 'user' && (options.returnAccountStatus || options.returnPasswordExpiration || options.returnSummary)) {
    attributes = valueUtils.mergeAttributes(attributes, COMPUTED_LOCKOUT_ATTRIBUTES)
  }

  if (objectType === 'user' && options.returnPasswordExpiration) {
    attributes = valueUtils.mergeAttributes(attributes, PASSWORD_EXPIRATION_ATTRIBUTES)
  }

  if (objectType === 'user' && (options.returnManager || options.returnSummary)) {
    attributes = valueUtils.mergeAttributes(attributes, ['manager'])
  }

  if (objectType === 'user' && options.returnDirectReports) {
    attributes = valueUtils.mergeAttributes(attributes, ['directReports'])
  }

  if (objectType === 'computer' && (options.returnStaleStatus || options.returnSummary)) {
    attributes = valueUtils.mergeAttributes(attributes, ['lastLogonTimestamp', 'userAccountControl'])
  }

  return attributes
}

function isUserObjectType (objectType) {
  return normalizeObjectType(objectType) === 'user'
}

function isGroupObjectType (objectType) {
  return normalizeObjectType(objectType) === 'group'
}

function isComputerObjectType (objectType) {
  return normalizeObjectType(objectType) === 'computer'
}

module.exports = {
  BASE_USER_ATTRIBUTES: BASE_USER_ATTRIBUTES,
  BASE_GROUP_ATTRIBUTES: BASE_GROUP_ATTRIBUTES,
  BASE_COMPUTER_ATTRIBUTES: BASE_COMPUTER_ATTRIBUTES,
  BASE_CONTACT_ATTRIBUTES: BASE_CONTACT_ATTRIBUTES,
  BASE_OU_ATTRIBUTES: BASE_OU_ATTRIBUTES,
  BASE_ANY_ATTRIBUTES: BASE_ANY_ATTRIBUTES,
  VALID_OBJECT_TYPES: VALID_OBJECT_TYPES,
  OBJECT_TYPE_ALIASES: OBJECT_TYPE_ALIASES,
  KNOWN_SEARCH_FIELDS: KNOWN_SEARCH_FIELDS,
  MANAGER_LOOKUP_ATTRIBUTES: MANAGER_LOOKUP_ATTRIBUTES,
  DIRECT_REPORT_LOOKUP_ATTRIBUTES: DIRECT_REPORT_LOOKUP_ATTRIBUTES,
  normalizeObjectType: normalizeObjectType,
  getObjectTypeFilter: getObjectTypeFilter,
  getMemberTypeFilter: getMemberTypeFilter,
  getBaseAttributes: getBaseAttributes,
  getLookupAttributes: getLookupAttributes,
  isUserObjectType: isUserObjectType,
  isGroupObjectType: isGroupObjectType,
  isComputerObjectType: isComputerObjectType
}
