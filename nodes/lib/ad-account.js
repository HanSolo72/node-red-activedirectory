'use strict'

const ACCOUNTDISABLE = 0x0002
const DONT_EXPIRE_PASSWORD = 0x10000
const AD_FILETIME_UNIX_EPOCH_OFFSET_MS = 11644473600000n
const AD_FILETIME_NEVER = 9223372036854775807n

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

function parseAdInteger (value) {
  if (value === undefined || value === null || value === '') {
    return null
  }

  if (Array.isArray(value)) {
    return value.length > 0 ? parseAdInteger(value[0]) : null
  }

  if (typeof value === 'number') {
    if (!isFinite(value)) {
      return null
    }

    return Math.trunc(value)
  }

  if (typeof value === 'bigint') {
    return value
  }

  if (typeof value === 'object') {
    if (value.low !== undefined && value.high !== undefined) {
      const low = BigInt(value.low >>> 0)
      const high = BigInt(value.high >>> 0)
      return (high << 32n) + low
    }

    if (value.value !== undefined) {
      return parseAdInteger(value.value)
    }
  }

  const text = String(value).trim()

  if (!/^-?\d+$/.test(text)) {
    return null
  }

  try {
    const asBigInt = BigInt(text)

    if (asBigInt <= BigInt(Number.MAX_SAFE_INTEGER) && asBigInt >= BigInt(Number.MIN_SAFE_INTEGER)) {
      return Number(asBigInt)
    }

    return asBigInt
  } catch (e) {
    return null
  }
}

function adFileTimeToDate (value, treatMaxAsNull) {
  const parsed = parseAdInteger(value)

  if (parsed === null) {
    return null
  }

  let fileTime

  if (typeof parsed === 'bigint') {
    fileTime = parsed
  } else {
    fileTime = BigInt(parsed)
  }

  if (fileTime <= 0n) {
    return null
  }

  if (treatMaxAsNull && fileTime >= AD_FILETIME_NEVER) {
    return null
  }

  const ms = (fileTime / 10000n) - AD_FILETIME_UNIX_EPOCH_OFFSET_MS

  if (ms <= 0n) {
    return null
  }

  const msNumber = Number(ms)

  if (!isFinite(msNumber)) {
    return null
  }

  const date = new Date(msNumber)

  if (isNaN(date.getTime())) {
    return null
  }

  return date
}

function adFileTimeToIsoString (value, treatMaxAsNull) {
  const date = adFileTimeToDate(value, treatMaxAsNull)
  return date ? date.toISOString() : null
}

function getUserAccountControlNumber (objOrValue) {
  const value = (objOrValue && typeof objOrValue === 'object' && !Array.isArray(objOrValue) && typeof objOrValue !== 'bigint')
    ? getObjectValue(objOrValue, 'userAccountControl')
    : objOrValue
  const parsed = parseAdInteger(value)

  if (parsed === null) {
    return null
  }

  return typeof parsed === 'bigint' ? Number(parsed) : parsed
}

function getUserAccountControlFlags (objOrValue) {
  const uacNumber = getUserAccountControlNumber(objOrValue)

  if (uacNumber === null) {
    return {
      raw: null,
      enabled: null,
      disabled: null,
      passwordNeverExpires: null
    }
  }

  const disabled = (uacNumber & ACCOUNTDISABLE) !== 0

  return {
    raw: uacNumber,
    enabled: !disabled,
    disabled: disabled,
    passwordNeverExpires: (uacNumber & DONT_EXPIRE_PASSWORD) !== 0
  }
}

function getEnabledFromUserAccountControl (obj) {
  const flags = getUserAccountControlFlags(obj)
  return flags.enabled
}

const isAccountEnabled = getEnabledFromUserAccountControl

function getPasswordNeverExpiresFromUserAccountControl (obj) {
  const flags = getUserAccountControlFlags(obj)
  return flags.passwordNeverExpires
}

const isPasswordNeverExpires = getPasswordNeverExpiresFromUserAccountControl

const LOCKOUT_BIT = 0x0010n
const COMPUTED_ACCOUNT_CONTROL_MAX = 0x7FFFFFFFn

function parseComputedAccountControl (value) {
  if (Array.isArray(value)) {
    return value.length === 1 ? parseComputedAccountControl(value[0]) : null
  }

  if (typeof value === 'bigint') {
    return value >= 0n && value <= COMPUTED_ACCOUNT_CONTROL_MAX ? value : null
  }

  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > Number(COMPUTED_ACCOUNT_CONTROL_MAX)) {
      return null
    }

    return BigInt(value)
  }

  if (typeof value === 'string') {
    const text = value.trim()

    if (!/^\d+$/.test(text)) {
      return null
    }

    try {
      const parsed = BigInt(text)
      return parsed <= COMPUTED_ACCOUNT_CONTROL_MAX ? parsed : null
    } catch (e) {
      return null
    }
  }

  return null
}

function isAccountLocked (user) {
  const flags = parseComputedAccountControl(getObjectValue(user, 'msDS-User-Account-Control-Computed'))

  if (flags === null) {
    return null
  }

  return (flags & LOCKOUT_BIT) !== 0n
}

function buildPasswordExpirationStatus (user, warningThresholdDays, passwordNeverExpiresOverride) {
  const thresholdDays = normalizePositiveInteger(warningThresholdDays, 14)
  const expiryValue = getObjectValue(user, 'msDS-UserPasswordExpiryTimeComputed')
  const expiryInteger = parseAdInteger(expiryValue)
  const pwdLastSetInteger = parseAdInteger(getObjectValue(user, 'pwdLastSet'))
  const passwordNeverExpires = passwordNeverExpiresOverride === undefined
    ? getPasswordNeverExpiresFromUserAccountControl(user)
    : passwordNeverExpiresOverride

  if (passwordNeverExpires === true) {
    return {
      expires: false,
      reason: 'PASSWORD_NEVER_EXPIRES',
      passwordExpires: false,
      passwordExpiresInDays: false,
      warning: false,
      warningThresholdDays: thresholdDays
    }
  }

  if (expiryInteger === null) {
    return {
      available: false,
      reason: 'PASSWORD_EXPIRY_NOT_RETURNED',
      passwordExpires: false,
      passwordExpiresInDays: false,
      warning: false,
      warningThresholdDays: thresholdDays
    }
  }

  const expiryBigInt = typeof expiryInteger === 'bigint' ? expiryInteger : BigInt(expiryInteger)

  if (expiryBigInt >= AD_FILETIME_NEVER) {
    return {
      expires: false,
      reason: 'PASSWORD_NEVER_EXPIRES',
      passwordExpires: false,
      passwordExpiresInDays: false,
      warning: false,
      warningThresholdDays: thresholdDays
    }
  }

  if (expiryBigInt <= 0n) {
    const pwdLastSetBigInt = pwdLastSetInteger === null ? null : (typeof pwdLastSetInteger === 'bigint' ? pwdLastSetInteger : BigInt(pwdLastSetInteger))

    if (pwdLastSetBigInt !== null && pwdLastSetBigInt <= 0n) {
      return {
        expires: true,
        reason: 'MUST_CHANGE_AT_NEXT_LOGON',
        passwordExpires: 'now',
        passwordExpiresInDays: 0,
        warning: true,
        warningThresholdDays: thresholdDays
      }
    }

    return {
      available: false,
      reason: 'PASSWORD_EXPIRY_NOT_AVAILABLE',
      passwordExpires: false,
      passwordExpiresInDays: false,
      warning: false,
      warningThresholdDays: thresholdDays
    }
  }

  const passwordExpires = adFileTimeToIsoString(expiryValue, false)

  if (!passwordExpires) {
    return {
      available: false,
      reason: 'PASSWORD_EXPIRY_INVALID',
      passwordExpires: false,
      passwordExpiresInDays: false,
      warning: false,
      warningThresholdDays: thresholdDays
    }
  }

  const expiresAtMs = Date.parse(passwordExpires)
  const diffMs = expiresAtMs - Date.now()
  const expiresInDays = Math.ceil(diffMs / 86400000)

  return {
    expires: true,
    passwordExpires: passwordExpires,
    passwordExpiresInDays: expiresInDays,
    warning: expiresInDays <= thresholdDays,
    warningThresholdDays: thresholdDays
  }
}

function buildAccountStatus (user, includePasswordExpiration, warningThresholdDays) {
  const passwordNeverExpires = getPasswordNeverExpiresFromUserAccountControl(user)

  const accountStatus = {
    enabled: getEnabledFromUserAccountControl(user),
    locked: isAccountLocked(user),
    passwordNeverExpires: passwordNeverExpires,
    accountExpires: adFileTimeToIsoString(getObjectValue(user, 'accountExpires'), true) || false,
    lastLogonTimestamp: adFileTimeToIsoString(getObjectValue(user, 'lastLogonTimestamp'), true),
    pwdLastSet: adFileTimeToIsoString(getObjectValue(user, 'pwdLastSet'), false)
  }

  if (includePasswordExpiration) {
    accountStatus.passwordExpiration = buildPasswordExpirationStatus(user, warningThresholdDays, passwordNeverExpires)
  }

  return accountStatus
}

function getInactiveDaysFromIso (isoString) {
  if (!isoString) {
    return null
  }

  const timestamp = Date.parse(isoString)

  if (!isFinite(timestamp)) {
    return null
  }

  const diffMs = Date.now() - timestamp

  if (diffMs < 0) {
    return 0
  }

  return Math.floor(diffMs / 86400000)
}

function buildStaleStatus (obj, thresholdDays) {
  const normalizedThresholdDays = normalizePositiveInteger(thresholdDays, 90)
  const lastLogonTimestamp = adFileTimeToIsoString(getObjectValue(obj, 'lastLogonTimestamp'), true)
  const inactiveDays = getInactiveDaysFromIso(lastLogonTimestamp)

  if (inactiveDays === null) {
    return {
      stale: true,
      reason: 'NO_LAST_LOGON_TIMESTAMP',
      lastLogonTimestamp: null,
      inactiveDays: false,
      inactiveThresholdDays: normalizedThresholdDays
    }
  }

  return {
    stale: inactiveDays >= normalizedThresholdDays,
    lastLogonTimestamp: lastLogonTimestamp,
    inactiveDays: inactiveDays,
    inactiveThresholdDays: normalizedThresholdDays
  }
}

function buildBasicSummary (obj, objectType, staleStatus) {
  const summary = {
    type: objectType
  }

  if (objectType === 'user' || objectType === 'computer') {
    summary.enabled = getEnabledFromUserAccountControl(obj)

    if (staleStatus) {
      summary.stale = staleStatus.stale
      summary.inactiveDays = staleStatus.inactiveDays
    }
  }

  if (objectType === 'user') {
    summary.locked = isAccountLocked(obj)
    summary.passwordNeverExpires = getPasswordNeverExpiresFromUserAccountControl(obj)
    summary.hasManager = asArrayValues(getObjectValue(obj, 'manager')).length > 0
    summary.hasMail = asArrayValues(getObjectValue(obj, 'mail')).length > 0
  }

  if (objectType === 'computer') {
    summary.hasDnsHostName = asArrayValues(getObjectValue(obj, 'dNSHostName')).length > 0
    summary.hasOperatingSystem = asArrayValues(getObjectValue(obj, 'operatingSystem')).length > 0
  }

  if (objectType === 'contact') {
    summary.hasMail = asArrayValues(getObjectValue(obj, 'mail')).length > 0
  }

  return summary
}

const buildStatusSummary = buildBasicSummary

module.exports = {
  parseAdInteger: parseAdInteger,
  adFileTimeToDate: adFileTimeToDate,
  adFileTimeToIsoString: adFileTimeToIsoString,
  getUserAccountControlFlags: getUserAccountControlFlags,
  getEnabledFromUserAccountControl: getEnabledFromUserAccountControl,
  isAccountEnabled: isAccountEnabled,
  isAccountLocked: isAccountLocked,
  getPasswordNeverExpiresFromUserAccountControl: getPasswordNeverExpiresFromUserAccountControl,
  isPasswordNeverExpires: isPasswordNeverExpires,
  buildAccountStatus: buildAccountStatus,
  buildPasswordExpirationStatus: buildPasswordExpirationStatus,
  buildStaleStatus: buildStaleStatus,
  buildBasicSummary: buildBasicSummary,
  buildStatusSummary: buildStatusSummary
}
