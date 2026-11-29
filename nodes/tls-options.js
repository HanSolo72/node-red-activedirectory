'use strict'

const fs = require('fs')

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

function normalizeCertificate (cert) {
  return String(cert || '').replace(/\r\n/g, '\n').trim()
}

function readCertificateFile (certPath) {
  const fileName = String(certPath || '').trim()

  if (!fileName) {
    return ''
  }

  return normalizeCertificate(fs.readFileSync(fileName, 'utf8'))
}

function validateCertificate (cert) {
  if (!cert) {
    return
  }

  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(cert)) {
    throw new Error('The CA certificate field must not contain a private key.')
  }

  if (!cert.includes('-----BEGIN CERTIFICATE-----') || !cert.includes('-----END CERTIFICATE-----')) {
    throw new Error('The CA certificate must be PEM encoded and include BEGIN/END CERTIFICATE markers.')
  }
}

module.exports = function buildTlsOptions (configNode) {
  const useConfigTls = configNode && toBoolean(configNode.tlsEnabled, false)

  if (!useConfigTls) {
    return undefined
  }

  const tlsOptions = {}

  if (useConfigTls) {
    tlsOptions.rejectUnauthorized = toBoolean(configNode.rejectUnauthorized, true)

    if (configNode.tlsServername && configNode.tlsServername.trim()) {
      tlsOptions.servername = configNode.tlsServername.trim()
    }

    const caCertificates = []
    const caCert = normalizeCertificate(configNode.caCert)
    const caCertFromFile = readCertificateFile(configNode.caCertPath)

    if (caCert) {
      validateCertificate(caCert)
      caCertificates.push(caCert)
    }

    if (caCertFromFile) {
      validateCertificate(caCertFromFile)
      caCertificates.push(caCertFromFile)
    }

    if (caCertificates.length > 0) {
      tlsOptions.ca = caCertificates
    }
  }

  return Object.keys(tlsOptions).length > 0 ? tlsOptions : undefined
}
