'use strict'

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

function parseAttributes (value) {
  const source = Array.isArray(value) ? value.join(',') : value
  const result = []
  const seen = {}

  String(source || '')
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

      if (!seen[key]) {
        seen[key] = true
        result.push(attr)
      }
    })

  return result
}

function mergeAttributes () {
  const result = []
  const seen = {}

  Array.prototype.slice.call(arguments).forEach(function (list) {
    ;(list || []).forEach(function (attr) {
      const value = String(attr || '').trim()
      const key = value.toLowerCase()

      if (!value || seen[key]) {
        return
      }

      seen[key] = true
      result.push(value)
    })
  })

  return result
}

function isByteArray (value) {
  return Array.isArray(value) && value.every(function (item) {
    return typeof item === 'number' && item >= 0 && item <= 255
  })
}

function toByteArray (value) {
  if (value === undefined || value === null) {
    return null
  }

  if (Buffer.isBuffer(value)) {
    return Array.prototype.slice.call(value, 0)
  }

  if (value instanceof Uint8Array) {
    return Array.prototype.slice.call(value, 0)
  }

  if (value instanceof ArrayBuffer) {
    return Array.prototype.slice.call(new Uint8Array(value), 0)
  }

  if (value && typeof value === 'object' && value.type === 'Buffer' && isByteArray(value.data)) {
    return value.data.slice()
  }

  if (isByteArray(value)) {
    return value.slice()
  }

  return null
}

function byteToHex (value) {
  return value.toString(16).padStart(2, '0')
}

function bytesToHex (bytes) {
  return bytes.map(byteToHex).join('')
}

function formatObjectGuid (value) {
  const bytes = toByteArray(value)

  if (!bytes || bytes.length !== 16) {
    return null
  }

  return [
    bytesToHex([bytes[3], bytes[2], bytes[1], bytes[0]]),
    bytesToHex([bytes[5], bytes[4]]),
    bytesToHex([bytes[7], bytes[6]]),
    bytesToHex(bytes.slice(8, 10)),
    bytesToHex(bytes.slice(10, 16))
  ].join('-')
}

function formatObjectSid (value) {
  const bytes = toByteArray(value)

  if (!bytes || bytes.length < 8) {
    return null
  }

  const revision = bytes[0]
  const subAuthorityCount = bytes[1]
  const expectedLength = 8 + (subAuthorityCount * 4)

  if (bytes.length < expectedLength) {
    return null
  }

  let authority = 0

  for (let i = 2; i < 8; i++) {
    authority = (authority * 256) + bytes[i]
  }

  const parts = ['S', String(revision), String(authority)]

  for (let i = 0; i < subAuthorityCount; i++) {
    const offset = 8 + (i * 4)
    const value32 = (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>> 0

    parts.push(String(value32))
  }

  return parts.join('-')
}

function normalizeOutputValue (attributeName, value) {
  let attr = attributeName
  let actualValue = value

  if (arguments.length === 1) {
    attr = ''
    actualValue = attributeName
  }

  if (Array.isArray(actualValue) && actualValue.length === 0) {
    return null
  }

  const key = String(attr || '').toLowerCase()

  if (key === 'objectguid') {
    const guid = formatObjectGuid(actualValue)

    if (guid) {
      return guid
    }
  }

  if (key === 'objectsid') {
    const sid = formatObjectSid(actualValue)

    if (sid) {
      return sid
    }
  }

  if ((key === 'objectguid' || key === 'objectsid') && Array.isArray(actualValue) && !isByteArray(actualValue)) {
    return actualValue.map(function (item) {
      return normalizeOutputValue(attr, item)
    })
  }

  return actualValue
}

function normalizeObjectValues (obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return obj
  }

  const result = {}

  Object.keys(obj).forEach(function (key) {
    result[key] = normalizeOutputValue(key, obj[key])
  })

  return result
}

function isEmptyLdapValue (value) {
  if (value === undefined || value === null) {
    return true
  }

  if (Array.isArray(value)) {
    return value.length === 0
  }

  return false
}

function uniqueStrings (values) {
  const result = []
  const seen = {}

  ;(values || []).forEach(function (value) {
    const text = String(value || '').trim()
    const key = text.toLowerCase()

    if (!text || seen[key]) {
      return
    }

    seen[key] = true
    result.push(text)
  })

  return result
}

module.exports = {
  toBoolean: toBoolean,
  parseAttributes: parseAttributes,
  mergeAttributes: mergeAttributes,
  normalizeOutputValue: normalizeOutputValue,
  normalizeObjectValues: normalizeObjectValues,
  isEmptyLdapValue: isEmptyLdapValue,
  uniqueStrings: uniqueStrings
}
