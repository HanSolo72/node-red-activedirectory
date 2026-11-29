'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const modules = [
  '../nodes/error-utils',
  '../nodes/input-utils',
  '../nodes/output-utils',
  '../nodes/lib/ad-value-utils',
  '../nodes/lib/ad-object-types',
  '../nodes/lib/ad-account'
]

test('pure helper modules load without circular import failures', function () {
  modules.forEach(function (modulePath) {
    const loaded = require(modulePath)
    assert.equal(typeof loaded, 'object', modulePath + ' should export an object')
  })
})
