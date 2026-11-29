'use strict'

function normalizePropertyPath (path, defaultPath) {
  const result = String(path || defaultPath || '').trim()
  return result.replace(/^msg\./i, '')
}

function getProperty (RED, msg, path, defaultValue) {
  const normalized = normalizePropertyPath(path)

  if (!normalized) {
    return defaultValue
  }

  // Node-RED's getMessageProperty throws when an intermediate object is
  // missing. Optional msg.ad overrides and custom input paths must instead
  // fall back to their defaults, using Node-RED's own property-path parser.
  const parts = RED.util.normalisePropertyExpression(normalized, msg)
  let value = msg
  for (const key of parts) {
    if (value === undefined || value === null) {
      return defaultValue
    }
    value = value[key]
  }
  return value === undefined ? defaultValue : value
}

function getOverride (RED, msg, propertyName, defaultValue) {
  return getProperty(RED, msg, 'ad.' + String(propertyName || '').trim(), defaultValue)
}

function inputPath (config, propertyName, defaultPath) {
  return toBoolean(config.customInputPaths, false)
    ? normalizePropertyPath(config[propertyName], defaultPath) || defaultPath
    : defaultPath
}

function resolve (RED, msg, propertyName, configuredValue) {
  return getOverride(RED, msg, propertyName, configuredValue)
}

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

  const normalized = String(value).trim().toLowerCase()

  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true
  }

  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false
  }

  return defaultValue
}

function resolveBoolean (RED, msg, propertyName, configuredValue, defaultValue) {
  return toBoolean(resolve(RED, msg, propertyName, configuredValue), defaultValue)
}

function toInteger (value, defaultValue, options) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  const numberValue = Number(value)

  if (!Number.isFinite(numberValue)) {
    return defaultValue
  }

  const integerValue = Math.floor(numberValue)
  const settings = options || {}

  if (settings.min !== undefined && integerValue < settings.min) {
    return defaultValue
  }

  if (settings.max !== undefined && integerValue > settings.max) {
    return defaultValue
  }

  return integerValue
}

function resolveInteger (RED, msg, propertyName, configuredValue, defaultValue, options) {
  return toInteger(resolve(RED, msg, propertyName, configuredValue), defaultValue, options)
}

function toList (value) {
  if (Array.isArray(value)) {
    return value
      .map(function (item) { return String(item || '').trim() })
      .filter(Boolean)
  }

  if (value === undefined || value === null || value === '') {
    return []
  }

  return String(value)
    .split(',')
    .map(function (item) { return item.trim() })
    .filter(Boolean)
}

module.exports = {
  inputPath: inputPath,
  normalizePropertyPath: normalizePropertyPath,
  getProperty: getProperty,
  getOverride: getOverride,
  resolve: resolve,
  toBoolean: toBoolean,
  resolveBoolean: resolveBoolean,
  toInteger: toInteger,
  resolveInteger: resolveInteger,
  toList: toList
}
