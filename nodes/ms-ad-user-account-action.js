'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const writeUtils = require('./write-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')

function getOperationName (action) {
  if (action === 'enable') {
    return 'enableUser'
  }

  if (action === 'unlock') {
    return 'unlockUser'
  }

  return 'disableUser'
}

function buildResult (operation, dryRun, target, changed, changes, alreadyInDesiredState) {
  return outputUtils.success(operation, {
    dryRun: dryRun,
    changed: changed,
    alreadyInDesiredState: alreadyInDesiredState,
    target: target,
    changes: changes
  })
}

module.exports = function (RED) {
  function userAccountActionNode (config) {
    RED.nodes.createNode(this, config)

    const node = this
    const configNode = RED.nodes.getNode(config.configName)

    if (!configNode) {
      node.status({ fill: 'red', shape: 'dot', text: i18nUtils.status(node, 'configurationError', 'configuration error') })
      node.error('No valid Active Directory configuration specified')
      return
    }

    node.baseDN = config.baseDN || ''
    node.userProperty = inputUtils.inputPath(config, 'userProperty', 'ad.user')
    node.userSearchField = config.userSearchField || 'auto'
    node.action = config.action || 'disable'
    node.dryRun = writeUtils.toBoolean(config.dryRun, true)
    node.outputProperty = config.outputProperty || 'payload'

    node.on('input', async function (msg) {
      const userInput = inputUtils.getProperty(RED, msg, node.userProperty)
      const action = writeUtils.normalizeUserAccountAction(inputUtils.resolve(RED, msg, 'action', node.action), node.action)
      const userSearchField = writeUtils.normalizeUserSearchField(inputUtils.resolve(RED, msg, 'userSearchField', node.userSearchField))
      const dryRun = inputUtils.resolveBoolean(RED, msg, 'dryRun', node.dryRun, true)
      const operation = getOperationName(action)

      if (!userInput) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_INPUT',
          message: 'User input is required.',
          hint: 'Pass the user in msg.' + node.userProperty + '.',
          operation: operation
        }, errorUtils.includeErrorDetails(RED, msg), node)
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          dryRun: dryRun
        }))
        utils.cleanupSecrets(RED, msg)
        node.send([null, msg])
        return
      }

      try {
        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'resolvingUser', 'resolving user') })

        const ad = await adClient.createClient(node, configNode, msg, node.baseDN)
        const user = await writeUtils.resolveUserExactlyOne(ad, userInput, userSearchField)
        const target = writeUtils.summarizeUser(userInput, userSearchField, user)
        const targetDn = target.dn
        const changes = {}
        let changed = false

        if (action === 'disable' || action === 'enable') {
          const oldValue = writeUtils.parseInteger(utils.getObjectValue(user, 'userAccountControl'), null)

          if (oldValue === null) {
            throw new Error('Required Active Directory attribute userAccountControl was not returned for the resolved user.')
          }

          const newValue = action === 'disable'
            ? (oldValue | writeUtils.ACCOUNTDISABLE)
            : (oldValue & ~writeUtils.ACCOUNTDISABLE)

          changed = oldValue !== newValue

          if (changed) {
            changes.userAccountControl = {
              old: oldValue,
              new: newValue
            }

            if (!dryRun) {
              node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'writing', 'writing') })
              await adClient.modify(ad, targetDn, adClient.createLdapChange('replace', 'userAccountControl', String(newValue)))
            }
          }
        } else if (action === 'unlock') {
          const lockoutTimeValue = utils.getObjectValue(user, 'lockoutTime')

          if (lockoutTimeValue === undefined || lockoutTimeValue === null || (Array.isArray(lockoutTimeValue) && lockoutTimeValue.length === 0)) {
            throw new Error('Required Active Directory attribute lockoutTime was not returned for the resolved user.')
          }

          const oldValue = writeUtils.parseBigIntValue(lockoutTimeValue, 0n)

          changed = oldValue > 0n

          if (changed) {
            changes.lockoutTime = {
              old: oldValue.toString(),
              new: '0'
            }

            if (!dryRun) {
              node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'writing', 'writing') })
              await adClient.modify(ad, targetDn, adClient.createLdapChange('replace', 'lockoutTime', '0'))
            }
          }
        }

        utils.setMessageProperty(RED, msg, node.outputProperty, buildResult(operation, dryRun, target, changed, changes, !changed))
        node.status({ fill: 'green', shape: 'dot', text: changed ? (dryRun ? i18nUtils.status(node, 'dryRun', 'dry run') : i18nUtils.status(node, 'changed', 'changed')) : i18nUtils.status(node, 'noChange', 'no change') })
        utils.cleanupSecrets(RED, msg)
        node.send([msg, null])
      } catch (e) {
        const error = errorUtils.createError(e, { operation: operation }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'User account action error: ' + error.message
        node.status({ fill: 'red', shape: 'dot', text: errorUtils.statusText(error.code, node) })
        utils.cleanupSecrets(RED, msg)
        node.error(errTxt, msg)
        msg.error = error
        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.failure(operation, error, {
          dryRun: dryRun
        }))
        utils.cleanupSecrets(RED, msg)
        node.send([null, msg])
      }
    })
  }

  RED.nodes.registerType('ms-ad-user-account-action', userAccountActionNode)
}
