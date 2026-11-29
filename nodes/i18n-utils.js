'use strict'

const NAMESPACE = 'hansoloAd'

function formatFallback (text, args) {
  let result = String(text || '')

  if (!args || typeof args !== 'object') {
    return result
  }

  Object.keys(args).forEach(function (key) {
    const value = args[key]
    result = result.replace(new RegExp('\\{\\{\\s*' + key + '\\s*\\}\\}', 'g'), value === undefined || value === null ? '' : String(value))
  })

  return result
}

function translate (node, key, fallback, args) {
  const fullKey = key && key.indexOf(NAMESPACE + '.') === 0 ? key : NAMESPACE + '.' + key
  let translated

  if (node && typeof node._ === 'function') {
    try {
      translated = node._(fullKey, args || {})
    } catch (e) {
      translated = undefined
    }
  }

  if (!translated || translated === fullKey || translated === key) {
    return formatFallback(fallback || key, args)
  }

  return translated
}

function status (node, key, fallback, args) {
  return translate(node, 'status.' + key, fallback, args)
}

module.exports = {
  translate: translate,
  status: status,
  NAMESPACE: NAMESPACE
}
