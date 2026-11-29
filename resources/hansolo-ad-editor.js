(function (global) {
  'use strict'

  function text (nodeNamespace, key, fallback, args) {
    var localKey = 'hansoloAd.' + key
    var scopedKey = nodeNamespace + ':' + localKey
    var packageScopedKey = '@hansolo72/node-red-activedirectory/' + nodeNamespace + ':' + localKey
    var value = RED._(scopedKey, args || {})

    if (value && value !== scopedKey && value !== localKey) {
      return value
    }

    value = RED._(packageScopedKey, args || {})
    if (value && value !== packageScopedKey && value !== localKey) {
      return value
    }

    value = RED._(localKey, args || {})
    return (!value || value === localKey) ? fallback : value
  }

  function normalizeInputPath (value, fallback) {
    return String(value || '').trim().replace(/^msg\./i, '') || fallback
  }

  function validatePath (value) {
    var path = normalizeInputPath(value, '')
    return !path || RED.utils.validatePropertyExpression(path)
  }

  function validateInputPath (value) {
    var enabled = this._editingCustomInputPaths !== undefined ? this._editingCustomInputPaths : this.customInputPaths
    return !enabled || validatePath(value)
  }

  function prepareInputPaths (node) {
    var toggle = $('#node-input-customInputPaths')
    var panel = $('#hansolo-ad-custom-input-paths')
    var section = $('#hansolo-ad-advanced-settings')
    var output = $('#node-input-outputProperty')

    function update () {
      var enabled = toggle.prop('checked')
      node._editingCustomInputPaths = enabled
      panel.prop('hidden', !enabled)
      $('.hansolo-ad-input-path').each(function () {
        var label = $(this)
        var fallback = label.attr('data-default-path')
        var value = $('#node-input-' + label.attr('data-input-property')).val()
        label.text('msg.' + (enabled ? normalizeInputPath(value, fallback) : fallback))
      })
      $('.hansolo-ad-output-path').text('msg.' + normalizeInputPath(output.val(), 'payload'))
    }

    toggle.on('change', function () {
      update()
      panel.find('input').trigger('change')
    })
    panel.find('input').on('input change', update)
    output.on('input change', update)
    if (toggle.prop('checked') || normalizeInputPath(output.val(), 'payload') !== 'payload') section.prop('open', true)
    update()
  }

  function finishInputPaths () {
    delete this._editingCustomInputPaths
  }

  // Match the runtime's effective options, including implicitly returned data.
  // Visibility never resets a saved value: msg overrides may still use it.
  function getEditorState (type, values) {
    var v = values || {}
    if (type === 'ms-ad-object-lookup') {
      var user = (v.objectType || 'user') === 'user'
      var group = v.objectType === 'group'
      var stale = user || v.objectType === 'computer'
      var details = v.groupDetails || 'groupOnly'
      var analysis = details !== 'groupOnly'
      var recursive = details === 'recursiveMembers' || details === 'allDetails'
      return {
        user: user,
        group: group,
        searchField: v.objectType !== 'custom',
        customAttribute: v.objectType !== 'custom' && v.searchField === 'custom',
        firstOnly: !v.requireExactlyOne,
        accountStatus: user && !v.returnPasswordExpiration,
        accountIncluded: user && !!v.returnPasswordExpiration,
        passwordWarning: user && !!v.returnPasswordExpiration,
        managerAttributes: user && !!v.returnManager,
        reportAttributes: user && !!v.returnDirectReports,
        staleOptions: stale,
        staleThreshold: stale && !!(v.returnStaleStatus || v.returnSummary),
        memberFilter: group && !!(details === 'directMembers' || recursive || v.returnEffectiveMembers),
        groupAnalysisOptions: group && !analysis,
        groupAnalysisIncluded: group && analysis,
        effectiveMembersOption: group && !recursive,
        effectiveMembersIncluded: group && recursive,
        depthLimit: group && !!(analysis || v.returnGroupNestingDepth)
      }
    }
    if (type === 'ms-ad-ldap-query') return { pageSize: !!v.paged }
    if (type === 'ms-ad-set-user-attribute') return { value: v.action !== 'clear' }
    if (type === 'ms-ad-config') return { customTls: !!v.tlsEnabled }
    return {}
  }

  function prepareDependencies (type) {
    var prefix = type === 'ms-ad-config' ? 'node-config-input-' : 'node-input-'
    var form = $('#' + prefix + 'name').closest('form')

    function values () {
      var result = {}
      form.find('input, select, textarea').each(function () {
        if (this.id.indexOf(prefix) === 0) {
          result[this.id.slice(prefix.length)] = this.type === 'checkbox' ? this.checked : $(this).val()
        }
      })
      return result
    }

    function update () {
      var state = getEditorState(type, values())
      form.find('[data-ad-visible]').each(function () {
        $(this).prop('hidden', !state[$(this).attr('data-ad-visible')])
      })
    }

    var initial = values()
    form.find('details[data-open-when]').each(function () {
      var fields = $(this).attr('data-open-when').split(',')
      $(this).prop('open', fields.some(function (field) { return !!initial[field] }))
    })
    form.find('input, select, textarea').on('change input', update)
    update()
  }

  function prepareAttributeType () {
    var attribute = $('#node-input-attribute')
    var valueType = $('#node-input-valueType')
    var previous = String(attribute.val() || '').trim().toLowerCase()
    var types = Object.create(null)
    $('#ms-ad-attribute-suggestions option').each(function () {
      types[String($(this).val()).toLowerCase()] = $(this).attr('data-value-type')
    })
    // Do not apply a suggestion when opening an existing node.
    attribute.off('.adAttributeType').on('input.adAttributeType change.adAttributeType', function () {
      var current = String(attribute.val() || '').trim().toLowerCase()
      if (current === previous) return
      previous = current
      if (types[current]) valueType.val(types[current]).trigger('change')
    })
  }

  global.HanSoloAdEditor = global.HanSoloAdEditor || {}
  global.HanSoloAdEditor.text = text
  global.HanSoloAdEditor.validateInputPath = validateInputPath
  global.HanSoloAdEditor.validatePath = validatePath
  global.HanSoloAdEditor.prepareInputPaths = prepareInputPaths
  global.HanSoloAdEditor.finishInputPaths = finishInputPaths
  global.HanSoloAdEditor.getEditorState = getEditorState
  global.HanSoloAdEditor.prepareAttributeType = prepareAttributeType
  global.HanSoloAdEditor.prepareDependencies = prepareDependencies
})(window)
