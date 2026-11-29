'use strict'

const i18nUtils = require('./i18n-utils')
const inputUtils = require('./input-utils')

function includeErrorDetails (RED, msg, defaultValue) {
  return inputUtils.resolveBoolean(RED, msg, 'includeErrorDetails', defaultValue || false, false)
}


function getErrorText (error) {
  if (!error) {
    return ''
  }

  if (typeof error === 'string') {
    return error
  }

  return [
    error.name,
    error.code,
    error.message,
    error.diagnosticMessage,
    error.responseErrorMessage,
    error.stack
  ].filter(Boolean).join(' ')
}

function extractAdSubStatus (text) {
  const match = String(text || '').match(/data\s+([0-9a-f]{3,4})/i)

  return match ? match[1].toLowerCase() : null
}

function classifyAdSubStatus (subStatus) {
  const map = {
    '525': {
      code: 'USER_NOT_FOUND',
      message: 'User not found.',
      hint: 'Check the username, UPN or distinguishedName.'
    },
    '52e': {
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid username or password.',
      hint: 'Check the entered username and password.'
    },
    '52f': {
      code: 'ACCOUNT_RESTRICTION',
      message: 'Account restrictions prevent this logon.',
      hint: 'Check account restrictions, authentication policies, tiering restrictions, Protected Users, NTLM restrictions and network logon restrictions.'
    },
    '530': {
      code: 'LOGON_TIME_RESTRICTION',
      message: 'User is not permitted to log on at this time.',
      hint: 'Check AD logon hours for the user.'
    },
    '531': {
      code: 'LOGON_WORKSTATION_RESTRICTION',
      message: 'User is not permitted to log on from this workstation.',
      hint: 'Check AD logon workstation restrictions for the user.'
    },
    '532': {
      code: 'PASSWORD_EXPIRED',
      message: 'Password has expired.',
      hint: 'The user must change the password before logging on.'
    },
    '533': {
      code: 'ACCOUNT_DISABLED',
      message: 'Account is disabled.',
      hint: 'Enable the account before authentication is possible.'
    },
    '701': {
      code: 'ACCOUNT_EXPIRED',
      message: 'Account has expired.',
      hint: 'Check account expiration settings in Active Directory.'
    },
    '773': {
      code: 'PASSWORD_MUST_CHANGE',
      message: 'Password must be changed before logon.',
      hint: 'The user must set a new password before authentication is possible.'
    },
    '775': {
      code: 'ACCOUNT_LOCKED',
      message: 'Account is locked.',
      hint: 'Unlock the account before authentication is possible.'
    }
  }

  return map[subStatus] || null
}

function classifyText (text) {
  const normalizedText = String(text || '')
  const adSubStatus = classifyAdSubStatus(extractAdSubStatus(normalizedText))

  if (adSubStatus) {
    return adSubStatus
  }

  if (/userAccountControl.*(?:not returned|could not be read)|(?:not returned|could not be read).*userAccountControl/i.test(normalizedText)) {
    return {
      code: 'USER_ACCOUNT_CONTROL_UNAVAILABLE',
      message: 'Required Active Directory attribute userAccountControl could not be read.',
      hint: 'Check that the configured AD account has read access to userAccountControl for the target user.'
    }
  }

  if (/lockoutTime.*(?:not returned|could not be read)|(?:not returned|could not be read).*lockoutTime/i.test(normalizedText)) {
    return {
      code: 'LOCKOUT_TIME_UNAVAILABLE',
      message: 'Required Active Directory attribute lockoutTime could not be read.',
      hint: 'Check that the configured AD account has read access to lockoutTime for the target user.'
    }
  }

  if (/InsufficientAccessRights|insufficient access rights|insufficientAccessRights|LDAP(?: error)?(?: code)?\s*50|resultCode[^0-9]*50|00002098|INSUFF_ACCESS_RIGHTS|problem\s+4003/i.test(normalizedText)) {
    return {
      code: 'INSUFFICIENT_ACCESS_RIGHTS',
      message: 'The configured Active Directory account does not have sufficient permissions for this operation.',
      hint: 'Use an AD Config whose bind account has the required read or write permissions for the target object and attribute.'
    }
  }

  if (/UNABLE_TO_VERIFY|SELF_SIGNED|CERT_HAS_EXPIRED|CERT_ALTNAME_INVALID|Hostname\/IP does not match|certificate/i.test(normalizedText)) {
    return {
      code: 'LDAP_TLS_CERTIFICATE_ERROR',
      message: 'TLS certificate validation failed.',
      hint: 'Check CA certificate, CA certificate path, TLS Name and the Domain Controller certificate.'
    }
  }

  if (/InvalidCredentials|invalidCredentials|LDAPInvalidCredentials|LDAP_INVALID_CREDENTIALS|invalid username or password|authentication failed|LDAP error code 49|\b49\b/i.test(normalizedText)) {
    return {
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid username or password.',
      hint: 'Check the entered username and password.'
    }
  }

  if (/account disabled|ACCOUNT_DISABLED/i.test(normalizedText)) {
    return {
      code: 'ACCOUNT_DISABLED',
      message: 'Account is disabled.',
      hint: 'Enable the account before authentication is possible.'
    }
  }

  if (/account locked|ACCOUNT_LOCKED|locked out/i.test(normalizedText)) {
    return {
      code: 'ACCOUNT_LOCKED',
      message: 'Account is locked.',
      hint: 'Unlock the account before authentication is possible.'
    }
  }

  if (/password expired|PASSWORD_EXPIRED/i.test(normalizedText)) {
    return {
      code: 'PASSWORD_EXPIRED',
      message: 'Password has expired.',
      hint: 'The user must change the password before logging on.'
    }
  }

  if (/password must be changed|PASSWORD_MUST_CHANGE/i.test(normalizedText)) {
    return {
      code: 'PASSWORD_MUST_CHANGE',
      message: 'Password must be changed before logon.',
      hint: 'The user must set a new password before authentication is possible.'
    }
  }

  if (/group name is ambiguous|group input is ambiguous|ambiguous group/i.test(normalizedText)) {
    return {
      code: 'AMBIGUOUS_GROUP_NAME',
      message: 'Group name is ambiguous.',
      hint: 'Use a distinguishedName or a more specific group search value.'
    }
  }

  if (/user input is ambiguous|ambiguous user/i.test(normalizedText)) {
    return {
      code: 'AMBIGUOUS_USER_INPUT',
      message: 'User input is ambiguous.',
      hint: 'Use userPrincipalName or distinguishedName.'
    }
  }

  if (/group not found|required group not found/i.test(normalizedText)) {
    return {
      code: 'GROUP_NOT_FOUND',
      message: 'Group not found.',
      hint: 'Check group name, sAMAccountName, cn or distinguishedName.'
    }
  }

  if (/user not found/i.test(normalizedText)) {
    return {
      code: 'USER_NOT_FOUND',
      message: 'User not found.',
      hint: 'Check the username, UPN or distinguishedName.'
    }
  }

  if (/RootDSE did not return defaultNamingContext|baseDN missing|base DN missing|No baseDN|defaultNamingContext/i.test(normalizedText)) {
    return {
      code: 'BASE_DN_MISSING',
      message: 'Base DN could not be determined.',
      hint: 'Configure Base DN manually or check RootDSE/defaultNamingContext access.'
    }
  }

  if (/Referral|RefErr|0000202B|LDAP_REFERRAL|resultCode[^0-9]*10|referral/i.test(normalizedText)) {
    return {
      code: 'LDAP_REFERRAL_ERROR',
      message: 'LDAP referral could not be followed.',
      hint: 'Use a domain-specific Base DN or connect to the correct Domain Controller.'
    }
  }

  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(normalizedText)) {
    return {
      code: 'LDAP_DNS_ERROR',
      message: 'LDAP server name could not be resolved.',
      hint: 'Check DNS resolution from the Node-RED server.'
    }
  }

  if (/ECONNREFUSED/i.test(normalizedText)) {
    return {
      code: 'LDAP_CONNECTION_REFUSED',
      message: 'LDAP connection was refused.',
      hint: 'Check host, port, firewall and whether LDAP or LDAPS is listening.'
    }
  }

  if (/ETIMEDOUT|timeout/i.test(normalizedText)) {
    return {
      code: 'LDAP_CONNECTION_TIMEOUT',
      message: 'LDAP connection timed out.',
      hint: 'Check network connectivity and firewall rules.'
    }
  }

  if (/No valid Active Directory configuration|configuration/i.test(normalizedText)) {
    return {
      code: 'CONFIGURATION_ERROR',
      message: 'Active Directory configuration is invalid.',
      hint: 'Select a valid AD Config node and check the configuration.'
    }
  }

  return {
    code: 'LDAP_ERROR',
    message: normalizedText || 'LDAP operation failed.',
    hint: 'Check the technical details or enable msg.ad.includeErrorDetails for raw error data.'
  }
}

function rawError (error) {
  if (!error) {
    return null
  }

  if (typeof error === 'string') {
    return error
  }

  const raw = {
    name: error.name || undefined,
    code: error.code || undefined,
    message: error.message || undefined,
    diagnosticMessage: error.diagnosticMessage || undefined,
    responseErrorMessage: error.responseErrorMessage || undefined
  }

  if (Array.isArray(error.attemptedServers)) {
    raw.attemptedServers = error.attemptedServers
  }

  Object.keys(raw).forEach(function (key) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') {
      delete raw[key]
    }
  })

  return Object.keys(raw).length > 0 ? raw : String(error)
}

function createError (error, context, includeDetails, localizerNode) {
  const ctx = context || {}
  const classified = ctx.code
    ? {
        code: ctx.code,
        message: ctx.message || (error && error.message) || String(error || 'Operation failed.'),
        hint: ctx.hint
      }
    : classifyText(getErrorText(error))

  const baseMessage = ctx.message || classified.message
  const baseHint = ctx.hint || classified.hint

  const result = {
    code: classified.code,
    message: localizerNode ? i18nUtils.translate(localizerNode, 'errors.' + classified.code + '.message', baseMessage) : baseMessage,
    hint: localizerNode ? i18nUtils.translate(localizerNode, 'errors.' + classified.code + '.hint', baseHint) : baseHint
  }

  if (ctx.operation) {
    result.operation = ctx.operation
  }

  if (ctx.target) {
    result.target = ctx.target
  }

  if (ctx.details) {
    result.details = ctx.details
  }

  if (includeDetails) {
    const raw = ctx.raw !== undefined ? ctx.raw : rawError(error)

    if (raw !== null && raw !== undefined) {
      result.raw = raw
    }
  }

  Object.keys(result).forEach(function (key) {
    if (result[key] === undefined || result[key] === null || result[key] === '') {
      delete result[key]
    }
  })

  return result
}

function statusText (code, localizerNode) {
  const map = {
    INVALID_CREDENTIALS: 'invalid credentials',
    ACCOUNT_RESTRICTION: 'account restriction',
    ACCOUNT_DISABLED: 'account disabled',
    ACCOUNT_LOCKED: 'account locked',
    PASSWORD_EXPIRED: 'password expired',
    PASSWORD_MUST_CHANGE: 'password must change',
    GROUP_NOT_FOUND: 'group not found',
    USER_NOT_FOUND: 'user not found',
    AUTHENTICATED_NOT_AUTHORIZED: 'not authorized',
    LDAP_TLS_CERTIFICATE_ERROR: 'TLS certificate error',
    BASE_DN_MISSING: 'baseDN error',
    AMBIGUOUS_GROUP_NAME: 'ambiguous group',
    AMBIGUOUS_USER_INPUT: 'ambiguous user',
    LDAP_REFERRAL_ERROR: 'referral error',
    LDAP_DNS_ERROR: 'DNS error',
    LDAP_CONNECTION_REFUSED: 'connection refused',
    LDAP_CONNECTION_TIMEOUT: 'connection timeout',
    CONFIGURATION_ERROR: 'configuration error',
    USER_ACCOUNT_CONTROL_UNAVAILABLE: 'attribute unavailable',
    LOCKOUT_TIME_UNAVAILABLE: 'attribute unavailable',
    INSUFFICIENT_ACCESS_RIGHTS: 'insufficient permissions',
    MISSING_INPUT: 'missing input',
    MISSING_CREDENTIALS: 'missing credentials',
    MISSING_QUERY: 'missing query',
    MISSING_SEARCH_VALUE: 'missing search value',
    OBJECT_NOT_FOUND: 'object not found',
    AMBIGUOUS_OBJECT_LOOKUP: 'ambiguous lookup',
    AUTHENTICATION_FAILED: 'authentication failed'
  }

  const fallback = map[code] || 'error'

  return localizerNode ? i18nUtils.status(localizerNode, code || 'LDAP_ERROR', fallback) : fallback
}

function isAuthenticationAccountStateError (code) {
  return [
    'ACCOUNT_RESTRICTION',
    'ACCOUNT_DISABLED',
    'ACCOUNT_LOCKED',
    'PASSWORD_EXPIRED',
    'PASSWORD_MUST_CHANGE',
    'ACCOUNT_EXPIRED',
    'LOGON_TIME_RESTRICTION',
    'LOGON_WORKSTATION_RESTRICTION'
  ].indexOf(code) >= 0
}

function isRetryableConnectionError (error) {
  if (!error) {
    return false
  }

  // Fail over only for recognized transport failures. LDAP rejections, TLS
  // validation failures and unknown errors must not cause another bind.
  const code = String(error.code || '')
  // Numeric codes are LDAP result codes, not transport errors. Diagnostic
  // text mentioning a timeout must not turn a server rejection into a retry.
  if (/^\d+$/.test(code)) {
    return false
  }

  const transportCode = /^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|ENETDOWN|ENOTFOUND|EAI_AGAIN)$/
  if (code) {
    return transportCode.test(code)
  }

  // ldapts can also report timeouts without a system error code.
  const classification = classifyText([
    error.name, error.message, error.diagnosticMessage, error.responseErrorMessage
  ].filter(Boolean).join(' ')).code
  if (['LDAP_ERROR', 'LDAP_CONNECTION_TIMEOUT', 'LDAP_CONNECTION_REFUSED', 'LDAP_DNS_ERROR'].indexOf(classification) < 0) {
    return false
  }

  return error.name === 'TimeoutError' ||
    /\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|ENETDOWN|ENOTFOUND|EAI_AGAIN)\b/.test(String(error.message || '')) ||
    /\b(?:connect|connection) (?:timeout|timed out)\b/i.test(String(error.message || ''))
}

module.exports = {
  includeErrorDetails: includeErrorDetails,
  createError: createError,
  statusText: statusText,
  isAuthenticationAccountStateError: isAuthenticationAccountStateError,
  isRetryableConnectionError: isRetryableConnectionError
}
