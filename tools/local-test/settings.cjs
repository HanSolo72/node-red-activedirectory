'use strict'

module.exports = {
  uiHost: '127.0.0.1',
  uiPort: 18880,
  flowFile: 'flows.json',
  editorTheme: { projects: { enabled: false } },
  externalModules: { autoInstall: false },
  logging: { console: { level: 'info', metrics: false, audit: false } }
}
