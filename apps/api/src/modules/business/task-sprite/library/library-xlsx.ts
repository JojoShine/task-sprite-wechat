import type { LibraryExcelMergeRange, LibraryExcelPreview, LibraryExcelSheetPreview } from '@template/contracts'
import { MAX_EXCEL_COLS_PER_SHEET, MAX_EXCEL_ROWS_PER_SHEET, MAX_EXCEL_SHEETS } from './library-types.js'
import { readZipBuffer } from './library-zip.js'

const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

function unescapeXml(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const regex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(tag)) !== null) {
    attrs[match[1]] = unescapeXml(match[2] ?? match[3] ?? '')
  }
  return attrs
}

function colLettersToIndex(letters: string): number {
  let index = 0
  const upper = letters.toUpperCase()
  for (let i = 0; i < upper.length; i++) {
    index = index * 26 + (upper.charCodeAt(i) - 64)
  }
  return index - 1
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim())
  if (!match) return null
  const col = colLettersToIndex(match[1])
  const row = parseInt(match[2], 10) - 1
  if (col < 0 || row < 0) return null
  return { row, col }
}

function formatExcelDateSerial(serial: number, date1904: boolean): string {
  const epochOffset = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const ms = epochOffset + Math.round(serial * 86400) * 1000
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) return String(serial)
  const hasTime = Math.abs(serial - Math.floor(serial)) > 1e-6
  const iso = date.toISOString()
  return hasTime ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10)
}

function looksLikeDateFormat(formatCode: string): boolean {
  const cleaned = formatCode.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '')
  return /[yYdDhHsS]/.test(cleaned) || /[mM]/.test(cleaned)
}

function parseDateStyleIndices(stylesXml: string | undefined): Set<number> {
  const dateStyles = new Set<number>()
  if (!stylesXml) return dateStyles

  const customDateFmtIds = new Set<number>()
  const numFmtRegex = /<(?:[a-zA-Z0-9_-]+:)?numFmt\b([^>]*)\/?>/g
  let match: RegExpExecArray | null
  while ((match = numFmtRegex.exec(stylesXml)) !== null) {
    const attrs = parseAttributes(match[1])
    const id = Number(attrs.numFmtId)
    if (Number.isFinite(id) && attrs.formatCode && looksLikeDateFormat(attrs.formatCode)) {
      customDateFmtIds.add(id)
    }
  }

  const cellXfsMatch = /<(?:[a-zA-Z0-9_-]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?cellXfs>/.exec(stylesXml)
  if (!cellXfsMatch) return dateStyles

  const xfRegex = /<(?:[a-zA-Z0-9_-]+:)?xf\b([^>]*)(?:\/>|>[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?xf>)/g
  let idx = 0
  while ((match = xfRegex.exec(cellXfsMatch[1])) !== null) {
    const attrs = parseAttributes(match[1])
    const numFmtId = Number(attrs.numFmtId)
    if (Number.isFinite(numFmtId) && (BUILTIN_DATE_FMT_IDS.has(numFmtId) || customDateFmtIds.has(numFmtId))) {
      dateStyles.add(idx)
    }
    idx++
  }

  return dateStyles
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return []
  const strings: string[] = []
  const siRegex = /<(?:[a-zA-Z0-9_-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?si>/g
  let siMatch: RegExpExecArray | null
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const body = siMatch[1]
    const tRegex = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/g
    const parts: string[] = []
    let tMatch: RegExpExecArray | null
    while ((tMatch = tRegex.exec(body)) !== null) {
      parts.push(unescapeXml(tMatch[1]))
    }
    strings.push(parts.join(''))
  }
  return strings
}

function resolveWorkbookTarget(target: string): string {
  const cleaned = target.replace(/\\/g, '/')
  if (cleaned.startsWith('/')) return cleaned.slice(1)
  if (cleaned.startsWith('xl/')) return cleaned
  return `xl/${cleaned.replace(/^\.\//, '')}`
}

function parseWorksheet(
  name: string,
  xml: string,
  sharedStrings: readonly string[],
  dateStyles: ReadonlySet<number>,
  date1904: boolean,
  maxRows: number,
  maxCols: number
): LibraryExcelSheetPreview {
  const rowMap = new Map<number, Map<number, string | number | boolean | null>>()
  let maxRowSeen = -1
  let maxColSeen = -1
  let truncatedRows = false
  let truncatedCols = false

  const rowRegex = /<(?:[a-zA-Z0-9_-]+:)?row\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?row>/g
  let rowMatch: RegExpExecArray | null
  let autoRowIndex = 0

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowAttrs = parseAttributes(rowMatch[1])
    const rowIndex = rowAttrs.r ? parseInt(rowAttrs.r, 10) - 1 : autoRowIndex
    autoRowIndex = rowIndex + 1

    if (rowIndex < 0) continue
    if (rowIndex >= maxRows) {
      truncatedRows = true
      continue
    }

    const rowBody = rowMatch[2]
    const cellRegex = /<(?:[a-zA-Z0-9_-]+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?c>)/g
    let cellMatch: RegExpExecArray | null
    let autoColIndex = 0

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = parseAttributes(cellMatch[1])
      const body = cellMatch[2] ?? ''
      const parsedRef = attrs.r ? parseCellRef(attrs.r) : null
      const r = parsedRef ? parsedRef.row : rowIndex
      const c = parsedRef ? parsedRef.col : autoColIndex
      autoColIndex = c + 1

      if (r >= maxRows) {
        truncatedRows = true
        continue
      }
      if (c >= maxCols) {
        truncatedCols = true
        continue
      }

      const cellType = attrs.t || 'n'
      let value: string | number | boolean | null = null

      if (cellType === 'inlineStr') {
        const tRegex = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/g
        const parts: string[] = []
        let tMatch: RegExpExecArray | null
        while ((tMatch = tRegex.exec(body)) !== null) {
          parts.push(unescapeXml(tMatch[1]))
        }
        value = parts.join('')
      } else {
        const vMatch = /<(?:[a-zA-Z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?v>/.exec(body)
        if (vMatch) {
          const rawValue = unescapeXml(vMatch[1])
          if (cellType === 's') {
            const sharedIdx = parseInt(rawValue, 10)
            value = Number.isFinite(sharedIdx) && sharedIdx >= 0 && sharedIdx < sharedStrings.length
              ? sharedStrings[sharedIdx]
              : rawValue
          } else if (cellType === 'b') {
            value = rawValue === '1' || rawValue.toLowerCase() === 'true'
          } else if (cellType === 'str' || cellType === 'e' || cellType === 'd') {
            value = rawValue
          } else {
            const num = Number(rawValue)
            if (Number.isFinite(num)) {
              const styleIdx = attrs.s !== undefined ? parseInt(attrs.s, 10) : -1
              value = dateStyles.has(styleIdx) ? formatExcelDateSerial(num, date1904) : num
            } else {
              value = rawValue
            }
          }
        }
      }

      if (value !== null) {
        if (r > maxRowSeen) maxRowSeen = r
        if (c > maxColSeen) maxColSeen = c
        let cols = rowMap.get(r)
        if (!cols) {
          cols = new Map()
          rowMap.set(r, cols)
        }
        cols.set(c, value)
      }
    }
  }

  const merges: LibraryExcelMergeRange[] = []
  const mergeRegex = /<(?:[a-zA-Z0-9_-]+:)?mergeCell\b([^>]*)\/?>/g
  let mergeMatch: RegExpExecArray | null
  while ((mergeMatch = mergeRegex.exec(xml)) !== null) {
    const attrs = parseAttributes(mergeMatch[1])
    if (!attrs.ref) continue
    const [startRef, endRef] = attrs.ref.split(':')
    const start = startRef ? parseCellRef(startRef) : null
    const end = endRef ? parseCellRef(endRef) : start
    if (start && end && start.row < maxRows && start.col < maxCols) {
      merges.push({
        startRow: start.row,
        startCol: start.col,
        endRow: Math.min(end.row, maxRows - 1),
        endCol: Math.min(end.col, maxCols - 1),
        ref: attrs.ref
      })
    }
  }

  const rowCount = maxRowSeen + 1
  const colCount = maxColSeen + 1
  const rows: Array<Array<string | number | boolean | null>> = []
  for (let r = 0; r < rowCount; r++) {
    const rowCells = rowMap.get(r)
    const rowArr: Array<string | number | boolean | null> = new Array(colCount).fill(null)
    if (rowCells) {
      for (const [c, val] of rowCells) {
        if (c < colCount) rowArr[c] = val
      }
    }
    rows.push(rowArr)
  }

  return {
    name,
    rowCount,
    colCount,
    truncatedRows,
    truncatedCols,
    rows,
    merges
  }
}

export interface ParseExcelOptions {
  maxSheets?: number
  maxRowsPerSheet?: number
  maxColsPerSheet?: number
}

export function parseXlsxWorkbook(buffer: Buffer, options: ParseExcelOptions = {}): LibraryExcelPreview {
  const maxSheets = options.maxSheets ?? MAX_EXCEL_SHEETS
  const maxRowsPerSheet = options.maxRowsPerSheet ?? MAX_EXCEL_ROWS_PER_SHEET
  const maxColsPerSheet = options.maxColsPerSheet ?? MAX_EXCEL_COLS_PER_SHEET

  const entries = readZipBuffer(buffer, {
    maxEntries: 500,
    maxTotalBytes: 60 * 1024 * 1024,
    maxEntryBytes: 30 * 1024 * 1024,
    strictBundlePaths: false
  })
  const files = new Map<string, string>()
  for (const entry of entries) {
    files.set(entry.name, entry.data.toString('utf8'))
  }

  const workbookXml = files.get('xl/workbook.xml')
  if (!workbookXml) {
    throw new Error('Invalid XLSX file: missing xl/workbook.xml')
  }

  const date1904 = /<(?:[a-zA-Z0-9_-]+:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](?:1|true)["']/i.test(workbookXml)

  const relsXml = files.get('xl/_rels/workbook.xml.rels') ?? ''
  const relMap = new Map<string, string>()
  const relRegex = /<(?:[a-zA-Z0-9_-]+:)?Relationship\b([^>]*)\/?>/g
  let relMatch: RegExpExecArray | null
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const attrs = parseAttributes(relMatch[1])
    if (attrs.Id && attrs.Target) {
      relMap.set(attrs.Id, resolveWorkbookTarget(attrs.Target))
    }
  }

  const sharedStrings = parseSharedStrings(files.get('xl/sharedStrings.xml'))
  const dateStyles = parseDateStyleIndices(files.get('xl/styles.xml'))

  const sheets: LibraryExcelSheetPreview[] = []
  const sheetRegex = /<(?:[a-zA-Z0-9_-]+:)?sheet\b([^>]*)\/?>/g
  let sheetMatch: RegExpExecArray | null
  let fallbackIndex = 1

  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    if (sheets.length >= maxSheets) break
    const attrs = parseAttributes(sheetMatch[1])
    const sheetName = attrs.name || `Sheet${fallbackIndex}`
    const rId = attrs['r:id'] || attrs.id
    const targetPath = (rId && relMap.get(rId)) || `xl/worksheets/sheet${fallbackIndex}.xml`
    fallbackIndex++

    const sheetXml = files.get(targetPath)
    if (!sheetXml) continue
    sheets.push(parseWorksheet(sheetName, sheetXml, sharedStrings, dateStyles, date1904, maxRowsPerSheet, maxColsPerSheet))
  }

  if (sheets.length === 0) {
    throw new Error('Invalid XLSX file: no readable worksheets found')
  }

  return {
    sheets,
    sheetCount: sheets.length,
    maxRowsPerSheet,
    maxColsPerSheet
  }
}
