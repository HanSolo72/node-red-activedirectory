'use strict'

const adClient = require('./ad-client')
const normalizeConnection = require('./connection-settings')

function toBoolean (value, defaultValue) {
  if (value === undefined || value === null || value === '') {
    return defaultValue
  }

  if (typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'string') {
    return value.toLowerCase() === 'true'
  }

  return defaultValue
}

function hasPlainCredentialValue (value) {
  const text = String(value || '')

  return text && text !== '__PWRD__' && text !== '__PWRD__.'
}

function getExistingConfigNode (RED, id) {
  if (!id) {
    return null
  }

  try {
    return RED.nodes.getNode(id)
  } catch (e) {
    return null
  }
}

function buildTestConfig (RED, body) {
  const request = body || {}
  const existingNode = getExistingConfigNode(RED, request.id)
  const existingCredentials = existingNode && existingNode.credentials ? existingNode.credentials : {}
  const username = hasPlainCredentialValue(request.username) ? request.username : existingCredentials.username
  const password = hasPlainCredentialValue(request.password) ? request.password : existingCredentials.password

  return {
    name: request.name || (existingNode && existingNode.name) || '',
    ...normalizeConnection({
      protocol: request.protocol !== undefined ? request.protocol : (existingNode && existingNode.protocol),
      host: request.host !== undefined ? request.host : (existingNode && existingNode.host),
      port: request.port !== undefined ? request.port : (existingNode && existingNode.port)
    }),
    baseDN: request.baseDN !== undefined ? request.baseDN : ((existingNode && existingNode.baseDN) || ''),
    tlsEnabled: toBoolean(request.tlsEnabled, existingNode ? existingNode.tlsEnabled : false),
    rejectUnauthorized: toBoolean(request.rejectUnauthorized, existingNode ? existingNode.rejectUnauthorized : true),
    tlsServername: request.tlsServername !== undefined ? request.tlsServername : ((existingNode && existingNode.tlsServername) || ''),
    caCert: request.caCert !== undefined ? request.caCert : ((existingNode && existingNode.caCert) || ''),
    caCertPath: request.caCertPath !== undefined ? request.caCertPath : ((existingNode && existingNode.caCertPath) || ''),
    discoverDomainControllers: toBoolean(request.discoverDomainControllers, existingNode ? existingNode.discoverDomainControllers : false),
    discoveryDomain: request.discoveryDomain !== undefined ? request.discoveryDomain : ((existingNode && existingNode.discoveryDomain) || ''),
    discoverySite: request.discoverySite !== undefined ? request.discoverySite : ((existingNode && existingNode.discoverySite) || ''),
    credentials: {
      username: username,
      password: password
    }
  }
}

module.exports = function (RED) {
  function ActiveDirectoryConfigNode (config) {
    RED.nodes.createNode(this, config)

    this.name = config.name
    try {
      Object.assign(this, normalizeConnection(config))
    } catch (error) {
      this.url = ''
      this.status({ fill: 'red', shape: 'dot', text: 'configuration error' })
      this.error(error.message)
    }
    this.baseDN = config.baseDN || ''

    this.tlsEnabled = config.tlsEnabled === true || config.tlsEnabled === 'true'
    this.rejectUnauthorized = !(config.rejectUnauthorized === false || config.rejectUnauthorized === 'false')
    this.tlsServername = config.tlsServername || ''
    this.caCert = config.caCert || ''
    this.caCertPath = config.caCertPath || ''
    this.discoverDomainControllers = config.discoverDomainControllers === true || config.discoverDomainControllers === 'true'
    this.discoveryDomain = config.discoveryDomain || ''
    this.discoverySite = config.discoverySite || ''
  }

  RED.nodes.registerType('ms-ad-config', ActiveDirectoryConfigNode, {
    credentials: {
      username: {
        type: 'text'
      },
      password: {
        type: 'password'
      }
    }
  })

  if (RED.httpAdmin) {
    const needsPermission = RED.auth && RED.auth.needsPermission
      ? RED.auth.needsPermission('ms-ad-config.write')
      : function (req, res, next) { next() }

    RED.httpAdmin.post('/ms-ad/config/test', needsPermission, async function (req, res) {
      try {
        const testConfig = buildTestConfig(RED, req.body || {})
        const result = await adClient.testConnection(testConfig)

        res.json(result)
      } catch (e) {
        res.status(500).json({
          connected: false,
          error: adClient.formatConnectionError(e)
        })
      }
    })
  }
}
