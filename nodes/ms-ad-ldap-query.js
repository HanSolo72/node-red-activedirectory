'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')

function toBoolean (value, defaultValue) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'string') {
    const normalized = value.toLowerCase().trim()

    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true
    }

    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false
    }
  }

  return defaultValue
}

function toPositiveIntegerOrEmpty (value) {
  if (value === undefined || value === null || value === '') {
    return undefined
  }

  const numberValue = Number(value)

  if (!Number.isFinite(numberValue) || numberValue < 0) {
    return undefined
  }

  return Math.floor(numberValue)
}

function toPageSize (value) {
  const numberValue = toPositiveIntegerOrEmpty(value)

  if (!numberValue || numberValue < 1) {
    return 1000
  }

  return numberValue
}

function normalizeScope (value, defaultValue) {
  const scope = String(value || defaultValue || 'sub').trim().toLowerCase()

  if (scope === 'base' || scope === 'one' || scope === 'sub') {
    return scope
  }

  return defaultValue || 'sub'
}

function parseAttributes (value) {
  if (Array.isArray(value)) {
    return value
      .map(function (attr) {
        return String(attr || '').trim()
      })
      .filter(function (attr, index, arr) {
        return attr && arr.indexOf(attr) === index
      })
  }

  return utils.parseAttributeList(value)
}


module.exports = function (RED) {
  function ldapQueryNode (config) {
    RED.nodes.createNode(this, config)

    const node = this
    const configNode = RED.nodes.getNode(config.configName)

    if (!configNode) {
      node.status({ fill: 'red', shape: 'dot', text: i18nUtils.status(node, 'configurationError', 'configuration error') })
      node.error('No valid Active Directory configuration specified')
      return
    }

    node.url = configNode.url
    node.baseDN = config.baseDN || ''
    node.queryProperty = inputUtils.inputPath(config, 'queryProperty', 'ad.query')
    node.attributes = config.attributes || ''
    node.scope = config.scope || 'sub'
    node.sizeLimit = config.sizeLimit || ''
    node.timeLimit = config.timeLimit || ''
    node.paged = toBoolean(config.paged, false)
    node.pageSize = config.pageSize || '1000'
    node.outputProperty = config.outputProperty || 'payload'


    node.on('input', async function (msg) {
      const query = inputUtils.getProperty(RED, msg, node.queryProperty)

      if (!query) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_QUERY',
          message: 'LDAP query is required.',
          hint: 'Pass the query in msg.' + node.queryProperty,
          operation: 'ldapQuery'
        }, errorUtils.includeErrorDetails(RED, msg), node)
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure('ldapQuery', error))
        utils.cleanupSecrets(RED, msg)
        node.send(msg)
        return
      }

      try {
        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'connecting', 'connecting') })

        const attributes = parseAttributes(inputUtils.resolve(RED, msg, 'attributes', node.attributes))
        const scope = normalizeScope(inputUtils.resolve(RED, msg, 'scope', node.scope), node.scope)
        const sizeLimit = toPositiveIntegerOrEmpty(inputUtils.resolve(RED, msg, 'sizeLimit', node.sizeLimit))
        const timeLimit = toPositiveIntegerOrEmpty(inputUtils.resolve(RED, msg, 'timeLimit', node.timeLimit))
        const paged = toBoolean(inputUtils.resolve(RED, msg, 'paged', node.paged), false)
        const pageSize = toPageSize(inputUtils.resolve(RED, msg, 'pageSize', node.pageSize))

        const opts = {
          filter: String(query),
          scope: scope
        }

        if (attributes.length > 0) {
          opts.attributes = attributes
        }

        if (sizeLimit !== undefined && sizeLimit > 0) {
          opts.sizeLimit = sizeLimit
        }

        if (timeLimit !== undefined && timeLimit > 0) {
          opts.timeLimit = timeLimit
        }

        if (paged) {
          opts.paged = {
            pageSize: pageSize,
            pagePause: false
          }
        }

        const ad = await adClient.createClient(node, configNode, msg, node.baseDN)

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'querying', 'querying') })
        const results = await adClient.search(ad, opts)

        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.success('ldapQuery', results))
        node.status({ fill: 'green', shape: 'dot', text: i18nUtils.status(node, 'querySuccessful', 'query successful') })
        utils.cleanupSecrets(RED, msg)
        node.send(msg)
      } catch (e) {
        const error = errorUtils.createError(e, { operation: 'ldapQuery' }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'LDAP query error: ' + error.message
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        utils.cleanupSecrets(RED, msg)
        node.error(errTxt, msg)
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure('ldapQuery', error))
        utils.cleanupSecrets(RED, msg)
        node.send(msg)
      }
    })
  }

  RED.nodes.registerType('ms-ad-ldap-query', ldapQueryNode)
}
