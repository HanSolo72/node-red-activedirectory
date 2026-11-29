'use strict'

// ldapts 8 decodes RFC4515 escaped octets to JS characters and then writes
// UTF-8 strings, changing bytes >= 0x80. Keep its grammar parser, but preserve
// escaped bytes until the public BER writer serializes assertion values.
module.exports = function compileFilter (source) {
  if (typeof source !== 'string' || !/\\[89a-f][0-9a-f]/i.test(source)) return source
  const { FilterParser } = require('ldapts')
  let marker = '\uE000'
  while (source.includes(marker)) marker += '\uE000'
  const escapedByte = new RegExp(marker + '([0-9a-f]{2})' + marker, 'gi')
  const protectedSource = source.replace(/\\([0-9a-f]{2})/gi, (_, hex) => marker + hex + marker)
  const parsed = FilterParser.parseString(protectedSource)
  function octets (value) {
    const chunks = []
    let offset = 0
    for (const match of value.matchAll(escapedByte)) {
      chunks.push(Buffer.from(value.slice(offset, match.index), 'utf8'), Buffer.from([parseInt(match[1], 16)]))
      offset = match.index + match[0].length
    }
    chunks.push(Buffer.from(value.slice(offset), 'utf8'))
    return Buffer.concat(chunks)
  }
  return {
    type: parsed.type,
    toString: () => source,
    write: writer => {
      const byteWriter = new Proxy(writer, {
        get (target, property) {
          if (property === 'writeString') {
            return (value, tag = 0x04) => typeof value === 'string' && value.includes(marker)
              ? target.writeBuffer(octets(value), tag)
              : target.writeString(value, tag)
          }
          const member = target[property]
          return typeof member === 'function' ? member.bind(target) : member
        }
      })
      parsed.write(byteWriter)
    }
  }
}
