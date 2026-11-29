'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')

const AUTHENTICATION_RESULT_CODES = {
  INVALID_CREDENTIALS: true,
  USER_NOT_FOUND: true,
  ACCOUNT_RESTRICTION: true,
  LOGON_TIME_RESTRICTION: true,
  LOGON_WORKSTATION_RESTRICTION: true,
  PASSWORD_EXPIRED: true,
  ACCOUNT_DISABLED: true,
  ACCOUNT_EXPIRED: true,
  PASSWORD_MUST_CHANGE: true,
  ACCOUNT_LOCKED: true,
  AUTHENTICATION_FAILED: true
}

function isAuthenticationResult (code) {
  return Boolean(AUTHENTICATION_RESULT_CODES[code])
}

module.exports = function (RED) {
  function authenticateUserNode (config) {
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
    node.usernameProperty = inputUtils.inputPath(config, 'usernameProperty', 'ad.username')
    node.passwordProperty = inputUtils.inputPath(config, 'passwordProperty', 'ad.password')
    node.requiredGroup = config.requiredGroup || ''
    node.additionalAttributes = config.additionalAttributes || ''
    node.outputProperty = config.outputProperty || 'payload'

    node.on('input', async function (msg) {
      const operation = 'authenticateUser'
      const username = inputUtils.getProperty(RED, msg, node.usernameProperty)
      const password = inputUtils.getProperty(RED, msg, node.passwordProperty)
      const additionalAttributes = utils.parseUserAttributes(inputUtils.resolve(RED, msg, 'additionalAttributes', node.additionalAttributes))
      const requiredGroup = String(inputUtils.resolve(RED, msg, 'requiredGroup', node.requiredGroup) || '').trim()

      if (!username || !String(username).trim() || !password) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_CREDENTIALS',
          message: 'Username and password are required.',
          hint: 'Pass credentials in msg.' + node.usernameProperty + ' and msg.' + node.passwordProperty,
          operation: 'authenticateUser'
        }, errorUtils.includeErrorDetails(RED, msg), node)
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          authenticated: false,
          authorized: false
        }))
        utils.cleanupSecrets(RED, msg, node.passwordProperty)
        node.send([null, msg])
        return
      }

      try {
        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'connecting', 'connecting') })

        const client = await adClient.createClient(node, configNode, msg, node.baseDN)
        const ad = client
        const isUPN = String(username).includes('@')
        const isDownLevelLogonName = String(username).includes('\\')
        let foundUser = null
        let loginName = String(username).trim()

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'authenticating', 'authenticating') })

        if (!isUPN && !isDownLevelLogonName) {
          node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'resolvingUser', 'resolving user') })
          foundUser = await utils.findUserByIdentity(ad, [username], additionalAttributes)

          if (foundUser) {
            const upn = utils.getObjectValue(foundUser, 'userPrincipalName')
            const dn = utils.getDnFromAdObject(foundUser)

            loginName = upn || dn || loginName
          }
        }

        // Select one identity before binding. Trying aliases after a rejected
        // password would multiply failed logons for the same account.
        const authResult = await adClient.authenticate(ad, loginName, password)

        if (!authResult.authenticated) {
          const authError = errorUtils.createError(authResult.error, {
            operation: 'authenticateUser',
            details: {
              triedLoginNames: [loginName]
            }
          }, errorUtils.includeErrorDetails(RED, msg), node)

          const expectedResult = isAuthenticationResult(authError.code)
          node.status({ fill: expectedResult ? 'yellow' : 'red', shape: 'dot', text: errorUtils.statusText(authError.code, node) })
          msg.error = authError
          const authOutput = expectedResult
            ? outputUtils.success(operation, {
                authenticated: false,
                authorized: false,
                username: username,
                error: authError
              })
            : outputUtils.failure(operation, authError, {
                authenticated: false,
                authorized: false,
                username: username
              })
          utils.setMessageProperty(RED, msg, node.outputProperty, authOutput)
          utils.cleanupSecrets(RED, msg, node.passwordProperty)
          node.send([null, msg])
          return
        }

        const identityValues = utils.getIdentityValuesForUser(username, foundUser, authResult.loginName)

        if (!foundUser && (additionalAttributes.length > 0 || requiredGroup)) {
          foundUser = await utils.findUserByIdentity(ad, identityValues, additionalAttributes)
        }

        if (!requiredGroup) {
          const output = outputUtils.success(operation, {
            authenticated: true,
            authorized: true,
            username: username
          })

          if (additionalAttributes.length > 0 && foundUser) {
            output.user = foundUser
          }

          utils.setMessageProperty(RED, msg, node.outputProperty, output)

          node.status({ fill: 'green', shape: 'dot', text: i18nUtils.status(node, 'authenticatedAuthorized', 'authenticated and authorized') })
          utils.cleanupSecrets(RED, msg, node.passwordProperty)
          node.send([msg, null])
          return
        }

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'checkingAuthorization', 'checking authorization') })

        const authorization = await utils.isUserMemberOf(ad, identityValues, requiredGroup, additionalAttributes)

        if (!authorization.groupFound) {
          const error = errorUtils.createError(null, {
            code: 'GROUP_NOT_FOUND',
            message: 'Required group not found: ' + requiredGroup,
            hint: 'Check the configured required group name or use its distinguishedName.',
            operation: 'authorizeUser'
          }, errorUtils.includeErrorDetails(RED, msg), node)
          msg.error = error
          utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
            authenticated: true,
            authorized: false,
            username: username,
            requiredGroup: requiredGroup
          }))
          node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
          utils.cleanupSecrets(RED, msg, node.passwordProperty)
          node.send([null, msg])
          return
        }

        const output = outputUtils.success(operation, {
          authenticated: true,
          authorized: authorization.authorized,
          username: username,
          requiredGroup: requiredGroup,
          requiredGroupDn: authorization.groupDn
        })

        if (authorization.authorized && authorization.path && authorization.path.length > 0) {
          output.path = authorization.path
        }

        if (authorization.user) {
          output.user = authorization.user
        } else if (additionalAttributes.length > 0 && foundUser) {
          output.user = foundUser
        }

        utils.setMessageProperty(RED, msg, node.outputProperty, output)

        node.status({
          fill: authorization.authorized ? 'green' : 'yellow',
          shape: 'dot',
          text: authorization.authorized ? i18nUtils.status(node, 'authenticatedAuthorized', 'authenticated and authorized') : i18nUtils.status(node, 'authenticatedNotAuthorized', 'authenticated, not authorized')
        })

        utils.cleanupSecrets(RED, msg, node.passwordProperty)

        if (authorization.authorized) {
          node.send([msg, null])
        } else {
          const error = errorUtils.createError(null, {
            code: 'AUTHENTICATED_NOT_AUTHORIZED',
            message: 'Authenticated but not authorized.',
            hint: 'The user authenticated successfully but is not a member of the required group.',
            operation: 'authorizeUser'
          }, errorUtils.includeErrorDetails(RED, msg), node)
          output.error = error
          utils.setMessageProperty(RED, msg, node.outputProperty, output)
          msg.error = error
          node.send([null, msg])
        }
      } catch (e) {
        const error = errorUtils.createError(e, { operation: 'authenticateUser' }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'Authentication error: ' + error.message
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        utils.cleanupSecrets(RED, msg, node.passwordProperty)
        node.error(errTxt, msg)
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          authenticated: false,
          authorized: false,
          username: username
        }))
        utils.cleanupSecrets(RED, msg, node.passwordProperty)
        node.send([null, msg])
      }
    })
  }

  RED.nodes.registerType('ms-ad-authenticate-user', authenticateUserNode)
}
