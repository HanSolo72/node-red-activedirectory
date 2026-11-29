'use strict'

const i18nUtils = require('./i18n-utils')
const adClient = require('./ad-client')
const utils = require('./ad-utils')
const inputUtils = require('./input-utils')
const writeUtils = require('./write-utils')
const errorUtils = require('./error-utils')
const outputUtils = require('./output-utils')

function getOperationName (desiredState) {
  return desiredState === 'absent' ? 'ensureMemberAbsent' : 'ensureMemberPresent'
}

module.exports = function (RED) {
  function groupMembershipActionNode (config) {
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
    node.groupProperty = inputUtils.inputPath(config, 'groupProperty', 'ad.group')
    node.userSearchField = config.userSearchField || 'auto'
    node.groupSearchField = config.groupSearchField || 'auto'
    node.desiredState = config.desiredState || 'present'
    node.dryRun = writeUtils.toBoolean(config.dryRun, true)
    node.outputProperty = config.outputProperty || 'payload'

    node.on('input', async function (msg) {
      const userInput = inputUtils.getProperty(RED, msg, node.userProperty)
      const groupInput = inputUtils.getProperty(RED, msg, node.groupProperty)
      const desiredState = writeUtils.normalizeDesiredState(inputUtils.resolve(RED, msg, 'desiredState', node.desiredState), node.desiredState)
      const operation = getOperationName(desiredState)
      const userSearchField = writeUtils.normalizeUserSearchField(inputUtils.resolve(RED, msg, 'userSearchField', node.userSearchField))
      const groupSearchField = writeUtils.normalizeGroupSearchField(inputUtils.resolve(RED, msg, 'groupSearchField', node.groupSearchField))
      const dryRun = inputUtils.resolveBoolean(RED, msg, 'dryRun', node.dryRun, true)

      if (!userInput || !groupInput) {
        const error = errorUtils.createError(null, {
          code: 'MISSING_INPUT',
          message: 'User and group input are required.',
          hint: 'Pass the user in msg.' + node.userProperty + ' and the group in msg.' + node.groupProperty + '.',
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
        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'resolving', 'resolving') })

        const ad = await adClient.createClient(node, configNode, msg, node.baseDN)
        const member = await writeUtils.resolveUserExactlyOne(ad, userInput, userSearchField)
        const group = await writeUtils.resolveGroupExactlyOne(ad, groupInput, groupSearchField)
        const memberSummary = writeUtils.summarizeUser(userInput, userSearchField, member)
        const groupSummary = writeUtils.summarizeGroup(groupInput, groupSearchField, group)
        const memberDn = memberSummary.dn
        const groupDn = groupSummary.dn

        node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'checking', 'checking') })

        const isMember = await writeUtils.isDirectGroupMember(ad, groupDn, memberDn)
        const shouldBeMember = desiredState === 'present'
        const changed = isMember !== shouldBeMember
        const changes = {}

        if (changed) {
          changes.member = {
            old: isMember,
            new: shouldBeMember,
            memberDn: memberDn,
            groupDn: groupDn
          }

          if (!dryRun) {
            node.status({ fill: 'blue', shape: 'ring', text: i18nUtils.status(node, 'writing', 'writing') })
            const operationType = shouldBeMember ? 'add' : 'delete'
            await adClient.modify(ad, groupDn, adClient.createLdapChange(operationType, 'member', memberDn))
          }
        }

        utils.setMessageProperty(RED, msg, node.outputProperty, outputUtils.success(operation, {
          dryRun: dryRun,
          desiredState: desiredState,
          changed: changed,
          alreadyInDesiredState: !changed,
          member: memberSummary,
          group: groupSummary,
          directMemberBefore: isMember,
          directMemberAfter: shouldBeMember,
          changes: changes
        }))

        node.status({ fill: 'green', shape: 'dot', text: changed ? (dryRun ? i18nUtils.status(node, 'dryRun', 'dry run') : i18nUtils.status(node, 'changed', 'changed')) : i18nUtils.status(node, 'noChange', 'no change') })
        utils.cleanupSecrets(RED, msg)
        node.send([msg, null])
      } catch (e) {
        const error = errorUtils.createError(e, { operation: operation }, errorUtils.includeErrorDetails(RED, msg), node)
        const errTxt = 'Group membership action error: ' + error.message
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

  RED.nodes.registerType('ms-ad-group-membership-action', groupMembershipActionNode)
}
