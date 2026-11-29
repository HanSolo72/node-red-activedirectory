'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const writeUtils = require('./write-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')

module.exports = function (RED) {
  function isUserMemberOfNode (config) {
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
    node.userProperty = inputUtils.inputPath(config, 'userProperty', 'ad.user')
    node.userSearchField = config.userSearchField || 'auto'
    node.groupProperty = inputUtils.inputPath(config, 'groupProperty', 'ad.group')
    node.outputProperty = config.outputProperty || 'payload'


    node.on('input', async function (msg) {
      const operation = 'checkGroupMembership'
      const userInput = inputUtils.getProperty(RED, msg, node.userProperty)
      const group = inputUtils.getProperty(RED, msg, node.groupProperty)
      const userSearchField = writeUtils.normalizeUserSearchField(inputUtils.resolve(RED, msg, 'userSearchField', node.userSearchField))

      if (!userInput || !group) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_INPUT',
          message: 'User and group are required.',
          hint: 'Pass the user in msg.' + node.userProperty + ' and the group in msg.' + node.groupProperty + '.',
          operation: 'checkGroupMembership'
        }, errorUtils.includeErrorDetails(RED, msg), node)
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          user: userInput,
          userSearchField: userSearchField,
          group: group,
          member: false
        }))
        utils.cleanupSecrets(RED, msg)
        node.send([null, msg])
        return
      }

      try {
        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'connecting', 'connecting') })

        const ad = await adClient.createClient(node, configNode, msg, node.baseDN)

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'resolvingUser', 'resolving user') })
        const user = await writeUtils.resolveUserExactlyOne(ad, userInput, userSearchField)
        const identityValues = utils.getIdentityValuesForUser(userInput, user)

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'checkingMembership', 'checking membership') })

        const authorization = await utils.isUserMemberOf(ad, identityValues, group, [])

        if (!authorization.groupFound) {
          const error = errorUtils.createError(null, {
            code: 'GROUP_NOT_FOUND',
            message: 'Group not found: ' + group,
            hint: 'Check group name, sAMAccountName, cn or distinguishedName.',
            operation: 'checkGroupMembership'
          }, errorUtils.includeErrorDetails(RED, msg), node)
          msg.error = error
          utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
            user: userInput,
            userSearchField: userSearchField,
            group: group,
            member: false
          }))
          node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
          utils.cleanupSecrets(RED, msg)
          node.send([null, msg])
          return
        }

        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.success(operation, {
          user: userInput,
          userSearchField: userSearchField,
          group: group,
          groupDn: authorization.groupDn,
          member: authorization.authorized,
          path: authorization.path || []
        }))

        node.status({
          fill: authorization.authorized ? 'green' : 'yellow',
          shape: 'dot',
          text: authorization.authorized ? 'member' : 'not member'
        })

        utils.cleanupSecrets(RED, msg)

        if (authorization.authorized) {
          node.send([msg, null])
        } else {
          node.send([null, msg])
        }
      } catch (e) {
        const error = errorUtils.createError(e, { operation: 'checkGroupMembership' }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'Membership check error: ' + error.message
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        utils.cleanupSecrets(RED, msg)
        node.error(errTxt, msg)
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          user: userInput,
          userSearchField: userSearchField,
          group: group,
          member: false
        }))
        utils.cleanupSecrets(RED, msg)
        node.send([null, msg])
      }
    })
  }

  RED.nodes.registerType('ms-ad-is-user-member-of', isUserMemberOfNode)
}
