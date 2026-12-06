const MAX_DOCUMENT_CHARS = 20000
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
const SUPPORTED_EXTENSIONS = new Set(['pdf', 'docx', 'txt', 'md'])

function extensionOf(name) {
  const value = String(name || '')
  return value.includes('.') ? value.split('.').pop().toLowerCase() : ''
}

function truncate(value, limit = MAX_DOCUMENT_CHARS) {
  const chars = Array.from(String(value || ''))
  return {
    text: chars.slice(0, limit).join(''),
    originalChars: chars.length,
    truncated: chars.length > limit,
  }
}

async function readDecodedFile(file) {
  const buffer = await file.arrayBuffer()
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer)
    } catch {
      throw new Error('文本文件编码无法识别，请转成 UTF-8 后再试')
    }
  }
}

async function inflate(bytes, format = 'deflate') {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器不支持读取这个文件，请换最新版 Chrome、Edge 或 Safari')
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function inflatePdfStream(bytes) {
  try {
    return await inflate(bytes, 'deflate')
  } catch {
    return inflate(bytes, 'deflate-raw')
  }
}

function decodeUtf8(bytes) {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

function readUint32(view, offset) {
  return view.getUint32(offset, true)
}

function findEndOfCentralDirectory(view) {
  const minimum = Math.max(0, view.byteLength - 0xffff - 22)
  for (let offset = view.byteLength - 22; offset >= minimum; offset -= 1) {
    if (readUint32(view, offset) === 0x06054b50) return offset
  }
  return -1
}

async function readZipEntry(buffer, wantedName) {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const eocd = findEndOfCentralDirectory(view)
  if (eocd < 0) throw new Error('DOCX 文件结构不完整，无法读取正文')
  const entryCount = view.getUint16(eocd + 10, true)
  let offset = readUint32(view, eocd + 16)

  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > view.byteLength || readUint32(view, offset) !== 0x02014b50) {
      throw new Error('DOCX 文件目录损坏，无法读取正文')
    }
    const method = view.getUint16(offset + 10, true)
    const compressedSize = readUint32(view, offset + 20)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localOffset = readUint32(view, offset + 42)
    const nameStart = offset + 46
    const name = decodeUtf8(bytes.slice(nameStart, nameStart + nameLength))

    if (name === wantedName) {
      if (localOffset + 30 > view.byteLength || readUint32(view, localOffset) !== 0x04034b50) {
        throw new Error('DOCX 文件正文位置损坏，无法读取')
      }
      const localNameLength = view.getUint16(localOffset + 26, true)
      const localExtraLength = view.getUint16(localOffset + 28, true)
      const dataStart = localOffset + 30 + localNameLength + localExtraLength
      const compressed = bytes.slice(dataStart, dataStart + compressedSize)
      if (method === 0) return compressed
      if (method === 8) return inflate(compressed, 'deflate-raw')
      throw new Error('DOCX 使用了暂不支持的压缩格式')
    }
    offset = nameStart + nameLength + extraLength + commentLength
  }
  return null
}

function decodeXmlEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, number) => String.fromCodePoint(Number.parseInt(number, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

async function extractDocx(file) {
  const xmlBytes = await readZipEntry(await file.arrayBuffer(), 'word/document.xml')
  if (!xmlBytes) throw new Error('DOCX 里没有找到正文，文件可能已损坏')
  const xml = decodeUtf8(xmlBytes)
  const text = decodeXmlEntities(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) throw new Error('没有从 DOCX 里读到文字')
  return text
}

function hexBytes(hex) {
  const clean = String(hex || '').replace(/\s+/g, '')
  if (!clean || clean.length % 2) return []
  const output = []
  for (let index = 0; index < clean.length; index += 2) {
    output.push(Number.parseInt(clean.slice(index, index + 2), 16))
  }
  return output
}

function bytesKey(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

function unicodeFromHex(hex) {
  const bytes = hexBytes(hex)
  if (!bytes.length) return ''
  try {
    return new TextDecoder('utf-16be', { fatal: false }).decode(new Uint8Array(bytes))
  } catch {
    return String.fromCodePoint(Number.parseInt(hex, 16) || 0)
  }
}

function parseCMap(text, map) {
  const source = String(text || '')
  for (const block of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) {
      map.set(pair[1].toUpperCase(), unicodeFromHex(pair[2]))
    }
  }
  for (const block of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1]
    for (const range of body.matchAll(
      /<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(<([0-9a-f]+)>|\[([\s\S]*?)\])/gi,
    )) {
      const start = Number.parseInt(range[1], 16)
      const end = Number.parseInt(range[2], 16)
      const width = range[1].length
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 65535) {
        continue
      }
      if (range[4]) {
        const destination = Number.parseInt(range[4], 16)
        for (let code = start; code <= end; code += 1) {
          const key = code.toString(16).padStart(width, '0').toUpperCase()
          const value = (destination + code - start)
            .toString(16)
            .padStart(range[4].length, '0')
          map.set(key, unicodeFromHex(value))
        }
      } else {
        const destinations = Array.from(range[5].matchAll(/<([0-9a-f]+)>/gi))
        destinations.forEach((item, index) => {
          const key = (start + index).toString(16).padStart(width, '0').toUpperCase()
          map.set(key, unicodeFromHex(item[1]))
        })
      }
    }
  }
}

function unescapePdfLiteral(value) {
  const input = String(value || '')
  const output = []
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (char !== '\\') {
      output.push(char.charCodeAt(0) & 0xff)
      continue
    }
    index += 1
    if (index >= input.length) break
    const escaped = input[index]
    const escapes = {
      n: 10,
      r: 13,
      t: 9,
      b: 8,
      f: 12,
      '(': 40,
      ')': 41,
      '\\': 92,
    }
    if (Object.prototype.hasOwnProperty.call(escapes, escaped)) {
      output.push(escapes[escaped])
    } else if (/[0-7]/.test(escaped)) {
      let octal = escaped
      for (let count = 0; count < 2 && /[0-7]/.test(input[index + 1] || ''); count += 1) {
        octal += input[++index]
      }
      output.push(Number.parseInt(octal, 8) & 0xff)
    } else if (escaped === '\n') {
      // PDF 行尾转义不产生字符。
    } else if (escaped !== '\r') {
      output.push(escaped.charCodeAt(0) & 0xff)
    }
  }
  return new Uint8Array(output)
}

function decodePdfBytes(bytes, cmap) {
  if (!bytes.length) return ''
  let output = ''
  for (let index = 0; index < bytes.length;) {
    let matched = false
    for (const width of [2, 1]) {
      if (index + width > bytes.length) continue
      const key = bytesKey(bytes.slice(index, index + width))
      if (cmap.has(key)) {
        output += cmap.get(key)
        index += width
        matched = true
        break
      }
    }
    if (matched) continue
    const byte = bytes[index]
    if (byte >= 32 || byte === 9 || byte === 10 || byte === 13) {
      output += String.fromCharCode(byte)
    }
    index += 1
  }
  return output
}

function textFromContentStream(content, cmap) {
  const tokens = String(content || '').match(
    /\((?:\\.|[^\\)])*\)|<[0-9a-f\s]+>|T\*|TD|Td|ET|'|"/gi,
  ) || []
  let output = ''
  for (const token of tokens) {
    if (token.startsWith('(') && token.endsWith(')')) {
      output += decodePdfBytes(unescapePdfLiteral(token.slice(1, -1)), cmap)
    } else if (token.startsWith('<') && token.endsWith('>')) {
      output += decodePdfBytes(new Uint8Array(hexBytes(token.slice(1, -1))), cmap)
    } else if (/^(?:T\*|TD|Td|ET|'|")$/i.test(token)) {
      output += '\n'
    }
  }
  return output
}

function findPdfStreams(text) {
  const streams = []
  let cursor = 0
  while (cursor < text.length) {
    const marker = text.indexOf('stream', cursor)
    if (marker < 0) break
    let start = marker + 'stream'.length
    if (text[start] === '\r') start += 1
    if (text[start] === '\n') start += 1
    const end = text.indexOf('endstream', start)
    if (end < 0) break
    const dictionaryStart = Math.max(0, text.lastIndexOf('<<', marker))
    const dictionary = text.slice(dictionaryStart, marker)
    streams.push({
      start,
      end,
      flate: /\/FlateDecode\b/.test(dictionary),
      length: end - start,
    })
    cursor = end + 'endstream'.length
  }
  return streams
}

async function extractPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const source = new TextDecoder('latin1').decode(bytes)
  if (/\/Encrypt\b/.test(source)) {
    throw new Error('这份 PDF 已加密，暂时无法读取，请先取消密码保护')
  }

  const decodedStreams = []
  for (const stream of findPdfStreams(source)) {
    const raw = bytes.slice(stream.start, stream.end)
    if (!stream.flate) {
      decodedStreams.push(new TextDecoder('latin1').decode(raw))
      continue
    }
    try {
      decodedStreams.push(decodeUtf8(await inflatePdfStream(raw)))
    } catch {
      // 个别 PDF 带不可用的预测器或特殊滤镜，跳过该流继续找正文。
    }
  }

  const cmap = new Map()
  for (const stream of decodedStreams) {
    if (stream.includes('beginbfchar') || stream.includes('beginbfrange')) {
      parseCMap(stream, cmap)
    }
  }

  const pages = decodedStreams
    .filter((stream) => /\bBT\b[\s\S]*\bET\b/.test(stream))
    .map((stream) => textFromContentStream(stream, cmap))
  const text = pages
    .join('\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) {
    throw new Error('PDF 里没有可提取的文字；如果是扫描件，请把页面截图当图片发送')
  }
  return text
}

/**
 * 在浏览器内存中读取附件。TXT/MD 直接解码，DOCX/PDF 使用原生
 * DecompressionStream 解析，不写入磁盘，也不引入第三方依赖。
 */
export async function extractDocument(file) {
  if (!file) throw new Error('没有选择文档')
  const name = String(file.name || '文档')
  const extension = extensionOf(name)
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    throw new Error('只支持 PDF、DOCX、TXT 和 Markdown 文档')
  }
  if (Number(file.size || 0) > MAX_DOCUMENT_BYTES) {
    throw new Error('文档超过 25MB，请压缩后再试')
  }

  let text
  if (extension === 'txt' || extension === 'md') {
    text = await readDecodedFile(file)
  } else if (extension === 'docx') {
    text = await extractDocx(file)
  } else {
    text = await extractPdf(file)
  }
  const clipped = truncate(text)
  if (!clipped.text.trim()) throw new Error('没有从文档里读到文字')
  return {
    name,
    text: clipped.text,
    chars: Array.from(clipped.text).length,
    originalChars: clipped.originalChars,
    truncated: clipped.truncated,
  }
}
