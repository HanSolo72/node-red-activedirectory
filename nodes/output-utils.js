'use strict'

function copyData (target, data) {
  if (!data || typeof data !== 'object') {
    return target
  }

  Object.keys(data).forEach(function (key) {
    if (key !== 'success' && key !== 'operation') {
      target[key] = data[key]
    }
  })

  return target
}

function success (operation, data) {
  return copyData({
    success: true,
    operation: String(operation || '')
  }, data)
}

function failure (operation, error, data) {
  const result = copyData({
    success: false,
    operation: String(operation || '')
  }, data)

  if (error !== undefined) {
    result.error = error
  }

  return result
}

module.exports = {
  success: success,
  failure: failure
}
