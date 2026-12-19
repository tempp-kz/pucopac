import { readGroups, applyGroupDirectives, resolveIndexGroups, writeGroups, CLASSIC_FOLDERS, normalizeGroupReading, stableBookCompare } from "./puko-index-groups.mjs"
import { readTitles, validateResolved, applyDirectives, writeTitles } from "./puko-public-titles.mjs"

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"

const PUBLIC_ROOTS = [
  "01 一般書籍",
  "02 市販雑誌 雑誌名順",
  "03 シリーズ 出版社順",
  "05 古典 著者出生地分類",
  "07 外国語書籍",
  "11 著者",
]

const AUTHOR_ROOT = "11 著者"
const CLASSICS_ROOT = "05 古典 著者出生地分類"
const GENERAL_BOOK_ROOT = "01 一般書籍"
const MAGAZINE_ROOT = "02 市販雑誌 雑誌名順"
const SERIES_ROOT = "03 シリーズ 出版社順"
const ALLOWED_OUTPUT_NAMES = new Set(["content-preview", "content"])
const KANA_FOLDERS = ["あ", "か", "さ", "た", "な", "は", "ま", "や", "ら", "わ"]
const SPECIAL_ROW = "数字・英語"
const KANA_HEADINGS = {
  あ: ["あ", "い", "う", "え", "お"],
  か: ["か", "き", "く", "け", "こ"],
  さ: ["さ", "し", "す", "せ", "そ"],
  た: ["た", "ち", "つ", "て", "と"],
  な: ["な", "に", "ぬ", "ね", "の"],
  は: ["は", "ひ", "ふ", "へ", "ほ"],
  ま: ["ま", "み", "む", "め", "も"],
  や: ["や", "ゆ", "よ"],
  ら: ["ら", "り", "る", "れ", "ろ"],
  わ: ["わ", "を", "ん"],
}
const KANA_BASE = new Map([
  ["ぁ", "あ"],
  ["ぃ", "い"],
  ["ぅ", "う"],
  ["ゔ", "う"],
  ["ぇ", "え"],
  ["ぉ", "お"],
  ["が", "か"],
  ["ぎ", "き"],
  ["ぐ", "く"],
  ["げ", "け"],
  ["ご", "こ"],
  ["ざ", "さ"],
  ["じ", "し"],
  ["ず", "す"],
  ["ぜ", "せ"],
  ["ぞ", "そ"],
  ["だ", "た"],
  ["ぢ", "ち"],
  ["っ", "つ"],
  ["づ", "つ"],
  ["で", "て"],
  ["ど", "と"],
  ["ば", "は"],
  ["ぱ", "は"],
  ["び", "ひ"],
  ["ぴ", "ひ"],
  ["ぶ", "ふ"],
  ["ぷ", "ふ"],
  ["べ", "へ"],
  ["ぺ", "へ"],
  ["ぼ", "ほ"],
  ["ぽ", "ほ"],
  ["ゃ", "や"],
  ["ゅ", "ゆ"],
  ["ょ", "よ"],
  ["ゎ", "わ"],
  ["ゐ", "い"],
  ["ゑ", "え"],
])
const NDC_CLASSES = [
  { code: "000", digit: "0", label: "総記（雑誌除）" },
  { code: "100", digit: "1", label: "哲学" },
  { code: "200", digit: "2", label: "歴史" },
  { code: "300", digit: "3", label: "社会科学" },
  { code: "400", digit: "4", label: "自然科学" },
  { code: "500", digit: "5", label: "技術・工学" },
  { code: "600", digit: "6", label: "産業" },
  { code: "700", digit: "7", label: "芸術・美術" },
  { code: "800", digit: "8", label: "言語" },
  { code: "900", digit: "9", label: "文学" },
]

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const NDC_LABELS_PATH = path.join(REPO_ROOT, "data", "ndc10-labels.json")
const NDC_LABELS = JSON.parse(fs.readFileSync(NDC_LABELS_PATH, "utf8")).labels

function fail(message) {
  throw new Error(message)
}

function ndcLabel(code) {
  const label = NDC_LABELS[code]
  if (!label) fail(`NDC分類名が見つかりません: ${code}`)
  return label
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === "--publish") {
      args.publish = true
      continue
    }
    if (!token.startsWith("--")) fail(`不明な引数です: ${token}`)
    const key = token.slice(2)
    const value = argv[i + 1]
    if (!value || value.startsWith("--")) fail(`${token} の値がありません`)
    args[key] = value
    i += 1
  }
  if (!args.source) fail("--source を指定してください")
  if (!args.output) fail("--output を指定してください")
  if (!args["id-map"]) fail("--id-map を指定してください")
  return args
}

function normalizeNewlines(text) {
  return text.replace(/\r\n?/g, "\n")
}

function normalizedRelative(from, to) {
  return path.relative(from, to).split(path.sep).join("/")
}

function isSameOrInside(candidate, parent) {
  const rel = path.relative(parent, candidate)
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))
}

function assertSafePaths(sourceRoot, outputRoot, idMapPath, publish) {
  if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) {
    fail(`変換元フォルダが存在しません: ${sourceRoot}`)
  }

  const outputName = path.basename(outputRoot)
  if (!ALLOWED_OUTPUT_NAMES.has(outputName)) {
    fail(`出力先の末尾は content-preview または content にしてください: ${outputRoot}`)
  }
  if (outputName === "content" && !publish) {
    fail(
      "content を置き換える場合は --publish が必要です。試験時は content-preview を使ってください",
    )
  }

  if (isSameOrInside(outputRoot, sourceRoot) || isSameOrInside(sourceRoot, outputRoot)) {
    fail("変換元と出力先が重なっています。原本保護のため中止しました")
  }
  if (isSameOrInside(idMapPath, sourceRoot)) {
    fail("ID対応表が変換元の中にあります。原本保護のため中止しました")
  }
}

function listMarkdownFiles(root) {
  const files = []
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) visit(fullPath)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) files.push(fullPath)
    }
  }
  visit(root)
  return files
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")
}

function splitFrontmatter(text, filePath) {
  const normalized = normalizeNewlines(text)
  const lines = normalized.split("\n")
  if (lines[0]?.trim() !== "---") {
    return { frontmatter: [], body: normalized, hadFrontmatter: false }
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---")
  if (end < 0) fail(`frontmatter の終端 --- がありません: ${filePath}`)
  return {
    frontmatter: lines.slice(1, end),
    body: lines.slice(end + 1).join("\n"),
    hadFrontmatter: true,
  }
}

function yamlScalar(value) {
  let result = value.trim()
  if (
    (result.startsWith('"') && result.endsWith('"')) ||
    (result.startsWith("'") && result.endsWith("'"))
  ) {
    result = result.slice(1, -1)
  }
  result = result.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
  result = result.replace(/\[\[([^\]]+)\]\]/g, "$1")
  return result.trim()
}

function getYamlValues(lines, key) {
  const values = []
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const keyPattern = new RegExp(`^${escaped}:\\s*(.*)$`)
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(keyPattern)
    if (!match) continue
    if (match[1].trim()) values.push(yamlScalar(match[1]))
    for (let j = i + 1; j < lines.length; j += 1) {
      if (/^[^\s#][^:]*:/.test(lines[j])) break
      const listItem = lines[j].match(/^\s*-\s*(.+)$/)
      if (listItem) values.push(yamlScalar(listItem[1]))
    }
    break
  }
  return values.filter(Boolean)
}

function removeYamlFields(lines, fields) {
  const result = []
  let skipping = false
  for (const line of lines) {
    const topLevel = line.match(/^([^\s#][^:]*):/)
    if (topLevel) {
      skipping = fields.has(topLevel[1].trim())
      if (skipping) continue
    }
    if (!skipping) result.push(line)
  }
  return result
}

function removeObsidianLinkSyntax(line) {
  return line.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1")
}

function removeTocSection(body) {
  const lines = normalizeNewlines(body).split("\n")
  const result = []
  let skipping = false
  let removed = false
  for (const line of lines) {
    if (/^\s*■\s*目次一覧\s*$/.test(line)) {
      skipping = true
      removed = true
      continue
    }
    if (skipping && /^\s*■\s*\S/.test(line)) skipping = false
    if (!skipping) result.push(line)
  }
  return { body: result.join("\n"), removed }
}

function removeClassicIntro(body) {
  const lines = normalizeNewlines(body).split("\n")
  const rangePattern = /■\s*レンジ/
  const rangeIndex = lines.findIndex((line) => rangePattern.test(line))
  if (rangeIndex < 0) return { body, removed: false, missingRange: true }
  const markerIndex = lines[rangeIndex].search(rangePattern)
  const inlineIntro = lines[rangeIndex].slice(0, markerIndex).trim() !== ""
  const kept = lines.slice(rangeIndex)
  if (inlineIntro) kept[0] = kept[0].slice(markerIndex)
  const removed = lines.slice(0, rangeIndex).some((line) => line.trim() !== "") || inlineIntro
  return { body: kept.join("\n"), removed, missingRange: false }
}

function removeMarkdownSection(body, sectionTitle) {
  const lines = normalizeNewlines(body).split("\n")
  const result = []
  let skipping = false
  let skippedLevel = 0
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/)
    if (!skipping && heading && heading[2] === sectionTitle) {
      skipping = true
      skippedLevel = heading[1].length
      continue
    }
    if (skipping && heading && heading[1].length <= skippedLevel) skipping = false
    if (!skipping) result.push(line)
  }
  return result.join("\n")
}

function removeDataviewBlocks(body) {
  const lines = normalizeNewlines(body).split("\n")
  const result = []
  let skipping = false
  for (const line of lines) {
    if (!skipping && /^```dataview\s*$/i.test(line.trim())) {
      skipping = true
      continue
    }
    if (skipping && /^```\s*$/.test(line.trim())) {
      skipping = false
      continue
    }
    if (!skipping) result.push(line)
  }
  return result.join("\n")
}

function withTitle(body, title, replaceExisting = false) {
  const trimmed = normalizeNewlines(body).trim()
  if (/^#\s+/.test(trimmed)) {
    if (!replaceExisting) return `${trimmed}\n`
    const replaced = trimmed.replace(/^#\s+.*$/m, `# ${title}`)
    return `${replaced}\n`
  }
  if (!trimmed) return `# ${title}\n`
  return `# ${title}\n\n${trimmed}\n`
}

function yamlQuote(value) {
  return JSON.stringify(String(value))
}

function readIdMap(idMapPath) {
  if (!fs.existsSync(idMapPath)) return { version: 1, records: {} }
  const parsed = JSON.parse(fs.readFileSync(idMapPath, "utf8"))
  if (!parsed || parsed.version !== 1 || typeof parsed.records !== "object") {
    fail(`ID対応表の形式が不正です: ${idMapPath}`)
  }
  return parsed
}

function nextId(records, prefix) {
  let max = 0
  for (const value of Object.values(records)) {
    const match = String(value).match(new RegExp(`^${prefix}(\\d+)$`))
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `${prefix}${String(max + 1).padStart(6, "0")}`
}

function ensureId(idMap, relativePath, prefix) {
  if (idMap.records[relativePath]) return idMap.records[relativePath]
  const id = nextId(idMap.records, prefix)
  idMap.records[relativePath] = id
  return id
}

function writeUtf8(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, { encoding: "utf8" })
}

function formatFrontmatter(originalLines, title, opacId, internalDir) {
  const removedFields = new Set([
    "title",
    "ID",
    "OPAC_ID",
    "初版・底本の発行年",
    "公開書名",
    "内部区分",
    "AI生成",
  ])
  const retained = removeYamlFields(originalLines, removedFields)
    .map((line) => removeObsidianLinkSyntax(line).trimEnd())
    .filter((line, index, array) => !(line.trim() === "" && array[index - 1]?.trim() === ""))

  const result = [`title: ${yamlQuote(title)}`, `OPAC_ID: ${opacId}`]
  if (retained.length) result.push(...retained)
  result.push(`内部区分: ${yamlQuote(internalDir || ".")}`, "AI生成: true")
  return `---\n${result.join("\n").replace(/\n+$/g, "")}\n---`
}

function markdownTable(cells, columns = 3) {
  const lines = [
    `| ${Array(columns).fill("").join(" | ")} |`,
    `| ${Array(columns).fill("---").join(" | ")} |`,
  ]
  for (let index = 0; index < cells.length; index += columns) {
    const row = cells.slice(index, index + columns)
    while (row.length < columns) row.push("")
    lines.push(`| ${row.join(" | ")} |`)
  }
  return lines
}

function directFolder(relativePath, root) {
  if (!relativePath.startsWith(`${root}/`)) return null
  const remainder = relativePath.slice(root.length + 1)
  const slash = remainder.indexOf("/")
  return slash < 0 ? null : remainder.slice(0, slash)
}

function sortedFolders(folderCounts) {
  return [...folderCounts.keys()].sort((left, right) => {
    const leftKana = KANA_FOLDERS.indexOf(left)
    const rightKana = KANA_FOLDERS.indexOf(right)
    if (leftKana >= 0 && rightKana >= 0) return leftKana - rightKana
    if (leftKana >= 0) return -1
    if (rightKana >= 0) return 1
    return left.localeCompare(right, "ja")
  })
}

function folderLabel(folder) {
  return KANA_FOLDERS.includes(folder) ? `${folder}行` : folder
}

function normalizeNdcValue(value) {
  return String(value)
    .trim()
    .replace(/[０-９]/g, (character) => String(character.charCodeAt(0) - 0xfee0))
}

function ndcCodesFor(values) {
  const codes = []
  for (const value of values) {
    const normalized = normalizeNdcValue(value)
    const match = normalized.match(/^(\d{3})/)
    if (match && !codes.includes(match[1])) codes.push(match[1])
  }
  return codes
}

function ndcClassFor(codes) {
  for (const code of codes) {
    const ndcClass = NDC_CLASSES.find((item) => item.digit === code[0])
    if (ndcClass) return ndcClass
  }
  return null
}

function naturalCompare(left, right) {
  return left.localeCompare(right, "ja", { numeric: true, sensitivity: "base" })
}

function katakanaToHiragana(value) {
  return String(value)
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/g, (character) => String.fromCharCode(character.charCodeAt(0) - 0x60))
}

function normalizeReading(value) {
  return katakanaToHiragana(value)
    .replace(/^[\s　「」『』【】〔〕〈〉《》（）()［］\[\]｛｝{}・･、。…‥―—‐−〜～]+/u, "")
    .replace(/[\s　]+/g, " ")
    .trim()
}

function readingHeading(reading) {
  const normalized = normalizeReading(reading)
  if (!normalized) return null
  const initial = [...normalized][0]
  return KANA_BASE.get(initial) || initial
}

function readingParts(reading) {
  return normalizeReading(reading)
    .split(/[\s\u3000・･=＝.．/／]+/u)
    .filter(Boolean)
}

function isForeignStyleAuthorTitle(title) {
  return /^[ァ-ヿA-Za-zＡ-Ｚａ-ｚ]/u.test(String(title).trim())
}

function readingPlacement(record, row) {
  const reading = readingValue(record)
  if (!reading) return null

  const headings = new Set(KANA_HEADINGS[row])
  const normalized = normalizeReading(reading)
  if (record.type !== "author") {
    const heading = readingHeading(normalized)
    return headings.has(heading) ? { heading, sortKey: normalized } : null
  }

  const candidates = readingParts(normalized)
    .map((part) => ({ part, heading: readingHeading(part) }))
    .filter(({ heading }) => headings.has(heading))
  if (!candidates.length) return null

  const candidate = isForeignStyleAuthorTitle(record.title)
    ? candidates[candidates.length - 1]
    : candidates[0]
  return {
    heading: candidate.heading,
    sortKey: `${normalizeReading(candidate.part)} ${normalized}`,
  }
}

function directRowRecords(records, root, row) {
  const prefix = `${root}/${row}/`
  return records.filter((record) => {
    if (!record.relativePath.startsWith(prefix)) return false
    return !record.relativePath.slice(prefix.length).includes("/")
  })
}

function readingValue(record) {
  return record.type === "author" ? record.authorReading : record.titleReading
}

function compareByReading(left, right) {
  const byReading = naturalCompare(left.sortKey, right.sortKey)
  if (byReading !== 0) return byReading
  return naturalCompare(left.record.title, right.record.title) || String(left.record.opacId).localeCompare(String(right.record.opacId), "en")
}

function markdownLinkLabel(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]")
}

function recordLink(record, fromRelativePath, label = record.title) {
  const wikiTarget = record.relativePath.replace(/\.md$/i, "")
  const needsMarkdownLink = /[\[\]]/u.test(wikiTarget) || /[\[\]]/u.test(String(label))

  if (!needsMarkdownLink) return `[[${wikiTarget}|${label}]]`

  const rootedTarget = `./${record.relativePath}`

  return `[${markdownLinkLabel(label)}](<${rootedTarget}>)`
}

function readingIndexEntry(record, fromRelativePath) {
  const link = recordLink(record, fromRelativePath)
  if (record.type === "author") return `- ${link}`
  const authorText = record.authors.length ? ` — ${record.authors.join("、")}` : ""
  return `- ${link}${authorText}`
}

function kanaAnchor(label) {
  return label === "読み未確認" ? "kana-pending" : "kana-" + label.codePointAt(0).toString(16)
}

function readingGroups(root, row, records, stats) {
  const rowRecords = directRowRecords(records, root, row)
  if (!rowRecords.length) return null

  const headings = KANA_HEADINGS[row]
  const groups = new Map(headings.map((heading) => [heading, []]))
  const unconfirmed = []
  for (const record of rowRecords) {
    const reading = readingValue(record)
    const placement = readingPlacement(record, row)
    if (placement) {
      groups.get(placement.heading).push({ record, sortKey: placement.sortKey })
    } else {
      unconfirmed.push(record)
      if (reading && stats) {
        stats.readingWarnings.push(
          `${record.relativePath}: 読み「${reading}」から${row}行の索引語を特定できません`,
        )
      }
    }
  }

  const sections = headings.map((label) => ({ label, count: groups.get(label).length }))
  if (unconfirmed.length) sections.push({ label: "読み未確認", count: unconfirmed.length })
  return { rowRecords, headings, groups, unconfirmed, sections }
}

function makeReadingRowPage(root, row, records, stats) {
  const grouped = readingGroups(root, row, records, stats)
  if (!grouped) return null
  const { rowRecords, headings, groups, unconfirmed, sections } = grouped
  const confirmedCount = rowRecords.length - unconfirmed.length
  const itemLabel = root === AUTHOR_ROOT ? "名" : "冊"
  const readingLabel = root === AUTHOR_ROOT ? "ふりがな" : "書名読み"
  const title = `${root === AUTHOR_ROOT ? "著者" : root === MAGAZINE_ROOT ? "市販雑誌" : "一般書籍"} ${folderLabel(row)}`
  const lines = [
    "---",
    `title: ${yamlQuote(title)}`,
    "cssclasses:",
    "  - puko-custom-folder-index",
    "---",
    "",
    `# ${title}`,
    "",
    `**${rowRecords.length}${itemLabel}**（読み確認済み ${confirmedCount}${itemLabel}・未確認 ${unconfirmed.length}${itemLabel}）`,
    "",
    `${readingLabel}を確認できたものを先頭のかな別に掲載し、空欄または行と一致しないものを末尾に掲載しています。`,
  ]

  lines.push("", sections.filter(({ count }) => count)
    .map(({ label }) => `[${label}](#${kanaAnchor(label)})`).join("　・　"))

  for (const heading of headings) {
    const headingRecords = groups.get(heading).sort(compareByReading)
    if (!headingRecords.length) continue
    lines.push("", `<div id="${kanaAnchor(heading)}"></div>`, "", `## ${heading}　${headingRecords.length}${itemLabel}`, "")
    const pageRelativePath = `${root}/${row}/index.md`
    lines.push(...headingRecords.map(({ record }) => readingIndexEntry(record, pageRelativePath)))
  }

  if (unconfirmed.length) {
    unconfirmed.sort((left, right) => naturalCompare(left.title, right.title))
    lines.push("", `<div id="${kanaAnchor("読み未確認")}"></div>`, "", `## 読み未確認　${unconfirmed.length}${itemLabel}`, "")
    const pageRelativePath = `${root}/${row}/index.md`
    lines.push(...unconfirmed.map((record) => readingIndexEntry(record, pageRelativePath)))
  }

  lines.push("")
  return { content: lines.join("\n"), confirmedCount, unconfirmedCount: unconfirmed.length }
}

function specialIndexPlacement(record) {
  const normalized = String(record.title).normalize("NFKC").trim()
  if (!normalized) return { heading: "その他", sortKey: "" }

  const sortKey = normalized.replace(/\s+/gu, "")
  const initial = [...normalized][0]
  if (/^[0-9]$/u.test(initial)) {
    return { heading: "数字", sortKey }
  }
  if (/^[A-Za-z]$/u.test(initial)) {
    return { heading: initial.toUpperCase(), sortKey }
  }
  return { heading: "その他", sortKey }
}

function specialHeadingCompare(left, right) {
  if (left === "数字") return right === "数字" ? 0 : -1
  if (right === "数字") return 1
  if (left === "その他") return right === "その他" ? 0 : 1
  if (right === "その他") return -1
  return left.localeCompare(right, "en", { sensitivity: "base" })
}

function makeSpecialRowPage(root, records) {
  const rowRecords = directRowRecords(records, root, SPECIAL_ROW)
  if (!rowRecords.length) return null

  const itemLabel = root === AUTHOR_ROOT ? "名" : "冊"
  const title = `${root === AUTHOR_ROOT ? "著者" : root === MAGAZINE_ROOT ? "市販雑誌" : "一般書籍"} ${SPECIAL_ROW}`
  const groups = new Map()

  for (const record of rowRecords) {
    const placement = specialIndexPlacement(record)
    const items = groups.get(placement.heading) || []
    items.push({ record, sortKey: placement.sortKey })
    groups.set(placement.heading, items)
  }

  const lines = [
    "---",
    `title: ${yamlQuote(title)}`,
    "cssclasses:",
    "  - puko-custom-folder-index",
    "---",
    "",
    `# ${title}`,
    "",
    `**${rowRecords.length}${itemLabel}**`,
    "",
    "タイトルの先頭文字を正規化し、数字、A–Z、その他の順に掲載しています。",
  ]

  const headings = [...groups.keys()].sort(specialHeadingCompare)

  for (const heading of headings) {
    const items = groups.get(heading).sort((left, right) => {
      const byTitle = naturalCompare(left.sortKey, right.sortKey)
      if (byTitle !== 0) return byTitle
      return naturalCompare(left.record.title, right.record.title) || String(left.record.opacId).localeCompare(String(right.record.opacId), "en")
    })

    lines.push("", `## ${heading}　${items.length}${itemLabel}`, "")
    const pageRelativePath = `${root}/${SPECIAL_ROW}/index.md`
    lines.push(...items.map(({ record }) => readingIndexEntry(record, pageRelativePath)))
  }

  lines.push("")
  return lines.join("\n")
}

function unicodeCompare(left, right) {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function seriesLocation(record) {
  if (!record.relativePath.startsWith(`${SERIES_ROOT}/`)) return null
  const parts = record.relativePath.split("/")
  if (parts.length < 4) return null
  return { row: parts[1], publisher: parts[2] }
}

function seriesDisplayTitle(record) {
  return record.title
}

function publisherGroups(records) {
  const groups = new Map()
  for (const record of records) {
    const location = seriesLocation(record)
    if (!location) continue
    const rowGroups = groups.get(location.row) || new Map()
    const books = rowGroups.get(location.publisher) || []
    books.push(record)
    rowGroups.set(location.publisher, books)
    groups.set(location.row, rowGroups)
  }
  return groups
}

function publisherCells(row, rowGroups) {
  return [...rowGroups.entries()]
    .sort(([left], [right]) => unicodeCompare(left, right))
    .map(([publisher, books]) => {
      const target = `${SERIES_ROOT}/${row}/${publisher}/`
      return `[[${target}\\|${publisher}]]　${books.length}件`
    })
}

function makeSeriesRootPage(seriesBooks) {
  const groups = publisherGroups(seriesBooks)
  const lines = [
    "---",
    'title: "03 シリーズ・出版社順"',
    "cssclasses:",
    "  - puko-custom-folder-index",
    "---",
    "",
    "# 03 シリーズ・出版社順",
    "",
    `**${seriesBooks.length}件**`,
    "",
    "出版社を行別に掲載しています。出版社名から、その出版社のシリーズ所蔵一覧へ移動できます。",
  ]
  for (const row of sortedFolders(
    new Map([...groups].map(([name, values]) => [name, values.size])),
  )) {
    const rowGroups = groups.get(row)
    lines.push("", `## ${folderLabel(row)}`, "", ...markdownTable(publisherCells(row, rowGroups)))
  }
  lines.push("")
  return lines.join("\n")
}

function makeSeriesRowPage(row, rowGroups) {
  const bookCount = [...rowGroups.values()].reduce((sum, books) => sum + books.length, 0)
  const title = `${folderLabel(row)}の出版社`
  return [
    "---",
    `title: ${yamlQuote(title)}`,
    "cssclasses:",
    "  - puko-custom-folder-index",
    "---",
    "",
    `# ${title}`,
    "",
    `**${bookCount}件・${rowGroups.size}出版社**`,
    "",
    ...markdownTable(publisherCells(row, rowGroups)),
    "",
  ].join("\n")
}

function makeGroupedIndex(title, books, pagePath) {
  const groups = new Map(), unconfirmed = []
  for (const record of books) {
    if (!record.titleReading) { unconfirmed.push(record); continue }
    if (!record.indexGroup) fail(`誌名・シリーズ名の本人確認が必要です: ${record.relativePath}`)
    const name = record.indexGroup.groupName
    const group = groups.get(name) || {name, reading:record.indexGroup.reading, books:[]}
    group.books.push(record); groups.set(name, group)
  }
  const sorted = [...groups.values()].sort((a,b) => naturalCompare(normalizeGroupReading(a.reading), normalizeGroupReading(b.reading)) || naturalCompare(a.name,b.name))
  const lines = ["---", `title: ${yamlQuote(title)}`, "cssclasses:", "  - puko-custom-folder-index", "---", "", `# ${title}`, "",
    `**${books.length}件**（読み確認済み ${books.length-unconfirmed.length}件・未整理・未確認 ${unconfirmed.length}件）`, ""]
  if (sorted.length) lines.push(...markdownTable(sorted.map(g => `[[#${g.name}\\|${g.name}]]　${g.books.length}件`),4))
  for (const g of sorted) {
    lines.push("", `## ${g.name}`, "", `${g.books.length}件`, "", ...g.books.sort(stableBookCompare).map(b=>`- ${recordLink(b,pagePath)}`))
  }
  if (unconfirmed.length) lines.push("", "## 未整理・未確認", "", ...unconfirmed.sort(stableBookCompare).map(b=>`- ${recordLink(b,pagePath)}`))
  lines.push(""); return lines.join("\n")
}
function makeMagazinePage(row, books) {
  const items=directRowRecords(books,MAGAZINE_ROOT,row)
  if (!items.length) return null
  return makeGroupedIndex(`市販雑誌 ${folderLabel(row)}`,items,`${MAGAZINE_ROOT}/${row}/index.md`)
}
function makePublisherPage(row, publisher, books) {
  return makeGroupedIndex(publisher,books,`${SERIES_ROOT}/${row}/${publisher}/index.md`)
}
function makeClassicPage(folder, books) {
  const items=books.filter(b=>b.relativePath.startsWith(`${CLASSICS_ROOT}/${folder}/`) && b.relativePath.split("/").length===3)
  if (!items.length) return null
  const confirmed=items.filter(b=>b.titleReading).sort((a,b)=>naturalCompare(normalizeReading(a.titleReading),normalizeReading(b.titleReading))||stableBookCompare(a,b))
  const pending=items.filter(b=>!b.titleReading).sort(stableBookCompare)
  const page=`${CLASSICS_ROOT}/${folder}/index.md`
  const lines=["---",`title: ${yamlQuote(folder)}`,"cssclasses:","  - puko-custom-folder-index","---","",`# ${folder}`,"",`**${items.length}件**（読み確認済み ${confirmed.length}件・未確認 ${pending.length}件）`,""]
  const headings=new Map()
  for(const b of confirmed){const key=readingHeading(b.titleReading);const list=headings.get(key)||[];list.push(b);headings.set(key,list)}
  for(const [heading,list] of headings)lines.push("",`## ${heading}`,"",...list.map(b=>readingIndexEntry(b,page)))
  if(pending.length)lines.push("","## 読み未確認","",...pending.map(b=>readingIndexEntry(b,page)))
  lines.push("");return lines.join("\n")
}

function makeRootSection(records, root) {
  const rootRecords = records.filter((record) => record.relativePath.startsWith(`${root}/`))
  if (!rootRecords.length) return []

  const folderCounts = new Map()
  for (const record of rootRecords) {
    const folder = directFolder(record.relativePath, root)
    if (folder) folderCounts.set(folder, (folderCounts.get(folder) || 0) + 1)
  }

  const lines = ["", `### [[${root}/|${root}]]　${rootRecords.length}件`]
  const folders = sortedFolders(folderCounts)
  const cell = (folder) => {
    if (!folderCounts.has(folder)) return ""
    return `[[${root}/${folder}/\\|${folderLabel(folder)}]]　${folderCounts.get(folder)}件`
  }
  if (root === CLASSICS_ROOT) {
    const layout = ["日本古典 1853年以前", "東洋古典 1840年以前", "西洋古典 1769年以前",
      null, "東洋法典", "西洋法典"]
    const extra = folders.filter((folder) => !layout.includes(folder))
    lines.push("", '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0.6rem 1rem;overflow-wrap:anywhere">')
    for (const folder of [...layout, ...extra]) {
      if (!folderCounts.has(folder)) {
        lines.push("", '<div aria-hidden="true"></div>')
        continue
      }
      lines.push("", '<div>', "", `[[${root}/${folder}/|${folder}]]　${folderCounts.get(folder)}件`, "", "</div>")
    }
    lines.push("", "</div>", "")
  } else if (root === GENERAL_BOOK_ROOT || root === AUTHOR_ROOT) {
    lines.push("", "| 行・件数 | 読み別 |", "| --- | --- |")
    for (const folder of folders) {
      const grouped = KANA_FOLDERS.includes(folder) && readingGroups(root, folder, rootRecords)
      const links = grouped ? grouped.sections.map(({ label, count }) => {
        if (!count) return `${label} 0件`
        const target = `${root}/${folder}/#${kanaAnchor(label)}`
        return `[[${target}\\|${label} ${count}件]]`
      }) : []
      lines.push(`| ${cell(folder)} | ${links.join("　")} |`)
    }
  } else if (folders.length) {
    lines.push("", ...markdownTable(folders.map(cell)))
  }
  return lines
}

function bookDetail(record, name) {
  const body = splitFrontmatter(record.sourceText, record.sourcePath).body
  const match = body.match(new RegExp(`^${name}::[ \\t]*(.+)$`, "m"))
  return match ? match[1].trim() : "記載なし"
}

function latestInBatch(candidates, kind) {
  if (!candidates.length) return null
  return [...candidates].sort((a, b) =>
    kind === "new"
      ? a.opacId.localeCompare(b.opacId) || a.relativePath.localeCompare(b.relativePath, "ja")
      : a.relativePath.localeCompare(b.relativePath, "ja"),
  ).at(-1)
}

function gitText(args) {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, "-c", "core.quotepath=false", ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 8 * 1024 * 1024,
    }).trim()
  } catch {
    return null
  }
}

function latestPublishedPicks(booksByPath) {
  const picks = { newest: null, reading: null }
  const commits = gitText(["log", "--format=%H", "-n", "100", "--", "content"])
  if (!commits) return picks
  for (const commit of commits.split("\n")) {
    const parent = gitText(["rev-parse", `${commit}^`])
    if (!parent) continue
    const changes = gitText(["diff", "--name-status", "-M", parent, commit, "--", "content"])
    if (!changes) continue
    const added = []
    const changed = []
    for (const line of changes.split("\n")) {
      const parts = line.split("\t")
      const status = parts[0]
      const newPath = parts.at(-1)?.replace(/^content\//, "")
      const record = booksByPath.get(newPath)
      if (!record) continue
      if (status === "A") {
        added.push(record)
      } else if (status === "M" || status?.startsWith("R")) {
        changed.push({ record, oldPath: parts[1], newPath: parts.at(-1) })
      }
    }
    if (!picks.newest) picks.newest = latestInBatch(added, "new")
    if (!picks.reading) {
      changed.sort((a, b) => b.record.relativePath.localeCompare(a.record.relativePath, "ja"))
      for (const item of changed) {
        const oldText = gitText(["show", `${parent}:${item.oldPath}`])
        const newText = gitText(["show", `${commit}:${item.newPath}`])
        if (!oldText || !newText) continue
        const oldReading = getYamlValues(splitFrontmatter(oldText, item.oldPath).frontmatter, "書名読み")[0] || ""
        const newReading = getYamlValues(splitFrontmatter(newText, item.newPath).frontmatter, "書名読み")[0] || ""
        if (newReading && oldReading !== newReading) {
          picks.reading = item.record
          break
        }
      }
    }
    if (picks.newest && picks.reading) break
  }
  return picks
}

function topPicks(records) {
  const books = records.filter((record) => record.type === "book")
  const booksByPath = new Map(books.map((record) => [record.relativePath, record]))
  const currentNew = []
  const currentReading = []
  for (const record of books) {
    const oldPath = path.join(REPO_ROOT, "content", ...record.relativePath.split("/"))
    if (!fs.existsSync(oldPath)) {
      currentNew.push(record)
      continue
    }
    const oldText = fs.readFileSync(oldPath, "utf8")
    const oldReading = getYamlValues(splitFrontmatter(oldText, oldPath).frontmatter, "書名読み")[0] || ""
    if (record.titleReading && record.titleReading !== oldReading) currentReading.push(record)
  }
  const oldIndex = path.join(REPO_ROOT, "content", "index.md")
  const oldText = fs.existsSync(oldIndex) ? fs.readFileSync(oldIndex, "utf8") : ""
  const match = oldText.match(/<!-- puko-top-state:([^\n]+) -->/)
  let previous = {}
  if (match) {
    try { previous = JSON.parse(match[1]) } catch { /* Use published history. */ }
  }
  const published = (!previous.newest || !previous.reading) ? latestPublishedPicks(booksByPath) : {}
  return {
    newest: latestInBatch(currentNew, "new") || booksByPath.get(previous.newest) || published.newest || null,
    reading: latestInBatch(currentReading, "reading") || booksByPath.get(previous.reading) || published.reading || null,
  }
}

function topBookLines(label, record) {
  if (!record) return [`### ${label}`, "", "該当する公開履歴を確認できません。", ""]
  return [
    `### ${label}`,
    "",
    recordLink(record, "index.md"),
    "",
    `概要：${bookDetail(record, "概要")}`,
    "",
    `読みやすさ：${bookDetail(record, "読みやすさ")}`,
    "",
  ]
}

function htmlAttribute(value) {
  return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

function makeIndex(records) {
  const books = records.filter((record) => record.type === "book")
  const authors = records.filter((record) => record.type === "author")
  const magazines = books.filter((book) => book.relativePath.startsWith(`${MAGAZINE_ROOT}/`))
  const bookCount = books.length - magazines.length
  const classifiedBooks = books.filter((book) => book.ndcClass)
  const updateDate = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
  }).format(new Date())
  const lines = [
    "---",
    'title: "ぷ庫OPAC"',
    "---",
    "",
    "![ぷ庫OPAC](./static/og-image.png)",
    "",
    "ここは個人書庫の蔵書検索用OPACです。  ",
    "目的：僕の資料検索（外出時・資料検索時）  ",
    "仕様：",
    "",
    "> ・NotebookLMを用いて所蔵資料から書誌・分類・概要等を作成しており、誤りを含む可能性があります。",
    ">",
    "> ・出版年は手持ち蔵書の出版年で、増版の場合はその版の出版年を記載しています。",
    ">",
    "> ・書籍・雑誌の本文・図版は公開していません。",
    "",
    "検索方針：",
    "",
    "> ・サイドバーの検索窓からの入力は部分一致検索です。",
    ">",
    "> ・複数の検索語をスペースで区切ると、すべての語を含む資料を検索できます。",
    ">",
    "> ・各書誌の「関連キーワード」をクリックすると、同じ語が「関連キーワード」に登録されている書誌を完全一致で検索します。",
    ">",
    "> ・各書誌の「固有名詞」をクリックすると、同じ語が「固有名詞」に登録されている書誌を完全一致で検索します。",
    "",
    "現在の作業進捗状況：",
    "",
    `　最終更新日：${updateDate}`,
    `　整理済書籍：${bookCount}冊`,
    `　整理済雑誌：${magazines.length}冊`,
    "",
    "## 所蔵区分から探す",
  ]

  for (const root of PUBLIC_ROOTS) {
    const rootRecords = root === AUTHOR_ROOT ? authors : books
    lines.push(...makeRootSection(rootRecords, root))
  }

  lines.push(
    "",
    "## NDCから探す",
    "",
    "| 集計 | 冊数 |",
    "| --- | ---: |",
    `| 合計資料数（書籍・雑誌） | ${books.length} |`,
    `| 分類済冊数 | ${classifiedBooks.length} |`,
  )
  for (const ndcClass of NDC_CLASSES) {
    const count = books.filter((book) =>
      book.ndcCodes.some((code) => code.startsWith(ndcClass.digit)),
    ).length
    lines.push(
      `| [[NDC/${ndcClass.code} ${ndcClass.label}\\|${ndcClass.code}]]　${ndcClass.label} | ${count} |`,
    )
  }
  const picks = topPicks(records)
  const state = JSON.stringify({
    newest: picks.newest?.relativePath || null,
    reading: picks.reading?.relativePath || null,
  })
  lines.push(
    "",
    "---",
    "",
    "## 書誌ピックアップ",
    "",
    ...topBookLines("最新の追加", picks.newest),
    ...topBookLines("最新の書名読み更新", picks.reading),
    "### ランダム",
    "",
    '<button type="button" id="puko-random-refresh">更新</button>',
    "",
    `<div id="puko-random-book" data-exclude-new="${htmlAttribute(picks.newest?.relativePath || "")}" data-exclude-reading="${htmlAttribute(picks.reading?.relativePath || "")}">読み込み中…</div>`,
    "",
    "---",
    "",
    `<!-- puko-top-state:${state} -->`,
    "",
  )
  return lines.join("\n")
}

function makeNdcPage(ndcClass, books) {
  const title = `NDC ${ndcClass.code} ${ndcClass.label}`
  const lines = [
    "---",
    `title: ${yamlQuote(title)}`,
    "---",
    "",
    `# ${title}`,
    "",
    `公開書籍のうち、NDCの先頭1桁が「${ndcClass.digit}」のものを掲載しています。`,
    "",
    `**${books.length}件**`,
  ]

  const groups = new Map()
  for (const book of books) {
    for (const code of book.ndcCodes.filter((value) => value.startsWith(ndcClass.digit))) {
      const codeBooks = groups.get(code) || []
      codeBooks.push(book)
      groups.set(code, codeBooks)
    }
  }
  const codes = [...groups.keys()].sort((left, right) => Number(left) - Number(right))
  if (codes.length) {
    lines.push("", "## このページの分類", "")
    for (const code of codes) {
      const label = ndcLabel(code)
      const heading = `NDC: ${code}　${label}　${groups.get(code).length}件`
      lines.push(`- [[#${heading}|NDC: ${code}　${label}]]　${groups.get(code).length}件`)
    }
  }

  for (const code of codes) {
    const codeBooks = [...groups.get(code)].sort((left, right) =>
      naturalCompare(left.title, right.title),
    )
    const label = ndcLabel(code)
    lines.push("", `## NDC: ${code}　${label}　${codeBooks.length}件`, "")
    for (const book of codeBooks) {
      const authorText = book.authors.length ? ` — ${book.authors.join("、")}` : ""
      const pageRelativePath = `NDC/${ndcClass.code} ${ndcClass.label}.md`
      lines.push(`- ${recordLink(book, pageRelativePath)}${authorText}（NDC: ${code}）`)
    }
  }

  lines.push("")
  return lines.join("\n")
}

function transformBook(record, stats) {
  const { frontmatter, body } = splitFrontmatter(record.sourceText, record.sourcePath)
  let transformedBody = body
  if (record.relativePath.startsWith(`${CLASSICS_ROOT}/`)) {
    const classic = removeClassicIntro(transformedBody)
    transformedBody = classic.body
    if (classic.removed) stats.classicIntrosRemoved += 1
    if (classic.missingRange) stats.warnings.push(`■ レンジがない古典: ${record.relativePath}`)
  }
  const toc = removeTocSection(transformedBody)
  transformedBody = withTitle(toc.body, record.title, record.title !== record.fileTitle)
  if (toc.removed) stats.tocsRemoved += 1

  const internalDir = path.posix.dirname(record.relativePath)
  return `${formatFrontmatter(frontmatter, record.title, record.opacId, internalDir)}\n\n${transformedBody}`
}

function transformAuthor(record, booksByAuthor) {
  const { frontmatter, body } = splitFrontmatter(record.sourceText, record.sourcePath)
  let transformedBody = removeDataviewBlocks(body)
  transformedBody = removeMarkdownSection(transformedBody, "著書一覧")
  transformedBody = transformedBody.replace(/^(ふりがな|生まれ年|国籍|属性):[ \t]+$/gm, "$1:")
  transformedBody = withTitle(transformedBody, record.title).trimEnd()
  const works = booksByAuthor.get(record.title) || []
  const workLines = works.length
    ? works.map((book) => `- ${recordLink(book, record.relativePath)}`)
    : ["該当する公開書籍はありません。"]
  transformedBody += `\n\n##### 著書一覧\n\n${workLines.join("\n")}\n`

  const internalDir = path.posix.dirname(record.relativePath)
  return `${formatFrontmatter(frontmatter, record.title, record.opacId, internalDir)}\n\n${transformedBody}`
}

function sameValues(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}


function readTargetPlan(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"))

  if (
    !parsed ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.write) ||
    !Array.isArray(parsed.delete)
  ) {
    fail("差分対象ファイルの形式が不正です")
  }

  const validate = (values, label) => {
    const result = []
    const seen = new Set()

    for (const value of values) {
      if (
        typeof value !== "string" ||
        !value ||
        value.includes("\\") ||
        path.posix.isAbsolute(value) ||
        value.split("/").includes("..") ||
        !value.toLowerCase().endsWith(".md")
      ) {
        fail(
          "差分対象パスが不正です: " +
            label +
            ": " +
            String(value),
        )
      }

      if (seen.has(value)) {
        fail(
          "差分対象パスが重複しています: " +
            label +
            ": " +
            value,
        )
      }

      seen.add(value)
      result.push(value)
    }

    return result
  }

  const write = validate(parsed.write, "write")
  const remove = validate(parsed.delete, "delete")
  const writeSet = new Set(write)

  for (const value of remove) {
    if (writeSet.has(value)) {
      fail(
        "WRITEとDELETEの両方に含まれています: " +
          value,
      )
    }
  }

  return { write, delete: remove }
}

function renderTarget(
  relativePath,
  records,
  booksByAuthor,
  stats,
) {
  const record = records.find(
    (item) => item.relativePath === relativePath,
  )

  if (record) {
    return record.type === "author"
      ? transformAuthor(record, booksByAuthor)
      : transformBook(record, stats)
  }

  if (relativePath === "index.md") {
    return makeIndex(records)
  }

  const books = records.filter(
    (item) => item.type === "book",
  )

  const authors = records.filter(
    (item) => item.type === "author",
  )

  const readingMatch = relativePath.match(
    /^(01 一般書籍|02 市販雑誌 雑誌名順|11 著者)\/([^/]+)\/index\.md$/,
  )

  if (readingMatch) {
    const root = readingMatch[1]
    const row = readingMatch[2]

    const subset =
      root === AUTHOR_ROOT ? authors : books

    if (root === MAGAZINE_ROOT && (KANA_FOLDERS.includes(row) || row === SPECIAL_ROW)) return makeMagazinePage(row, subset)
    if (row === SPECIAL_ROW) {
      return makeSpecialRowPage(root, subset)
    }

    if (KANA_FOLDERS.includes(row)) {
      const page = makeReadingRowPage(
        root,
        row,
        subset,
        stats,
      )

      return page ? page.content : null
    }

    return null
  }

  for (const folder of CLASSIC_FOLDERS) {
    if (relativePath === `${CLASSICS_ROOT}/${folder}/index.md`) return makeClassicPage(folder, books)
  }

  const seriesBooks = books.filter((book) =>
    book.relativePath.startsWith(
      SERIES_ROOT + "/",
    ),
  )

  if (relativePath === SERIES_ROOT + "/index.md") {
    return seriesBooks.length
      ? makeSeriesRootPage(seriesBooks)
      : null
  }

  const seriesRowMatch = relativePath.match(
    /^03 シリーズ 出版社順\/([^/]+)\/index\.md$/,
  )

  if (seriesRowMatch) {
    const row = seriesRowMatch[1]

    const rowGroups =
      publisherGroups(seriesBooks).get(row)

    return rowGroups
      ? makeSeriesRowPage(row, rowGroups)
      : null
  }

  const publisherMatch = relativePath.match(
    /^03 シリーズ 出版社順\/([^/]+)\/([^/]+)\/index\.md$/,
  )

  if (publisherMatch) {
    const row = publisherMatch[1]
    const publisher = publisherMatch[2]

    const rowGroups =
      publisherGroups(seriesBooks).get(row)

    const publisherBooks =
      rowGroups && rowGroups.get(publisher)

    return publisherBooks
      ? makePublisherPage(
          row,
          publisher,
          publisherBooks,
        )
      : null
  }

  for (const ndcClass of NDC_CLASSES) {
    const target =
      "NDC/" +
      ndcClass.code +
      " " +
      ndcClass.label +
      ".md"

    if (relativePath === target) {
      const classBooks = books.filter((book) =>
        book.ndcCodes.some((code) =>
          code.startsWith(ndcClass.digit),
        ),
      )

      return makeNdcPage(
        ndcClass,
        classBooks,
      )
    }
  }

  return null
}

function runTargetBuild({
  targetPlanPath,
  verifyTitles,
  records,
  booksByAuthor,
  stats,
  outputRoot,
  idMap,
  idMapPath,
  beforeHashes,
  sourceFiles,
  stageRoot,
  backupRoot,
}) {
  if (
    !fs.existsSync(outputRoot) ||
    !fs.statSync(outputRoot).isDirectory()
  ) {
    fail(
      "差分buildの既存出力先がありません: " +
        outputRoot,
    )
  }

  const plan = readTargetPlan(targetPlanPath)

  for (const relativePath of plan.write) {
    const rendered = renderTarget(
      relativePath,
      records,
      booksByAuthor,
      stats,
    )

    if (rendered === null) {
      fail(
        "WRITE対象を現在のデータから生成できません: " +
          relativePath,
      )
    }

    writeUtf8(
      path.join(
        stageRoot,
        ...relativePath.split("/"),
      ),
      rendered,
    )
  }

  for (const relativePath of plan.delete) {
    const rendered = renderTarget(
      relativePath,
      records,
      booksByAuthor,
      stats,
    )

    if (rendered !== null) {
      fail(
        "DELETE対象は現在も生成対象です: " +
          relativePath,
      )
    }
  }

  const touched = [
    ...new Set([
      ...plan.write,
      ...plan.delete,
    ]),
  ]

  const originallyPresent = new Set()
  const idMapOriginallyPresent =
    fs.existsSync(idMapPath)
  const idMapBackupPath = path.join(
    backupRoot,
    "__opac-id-map.json",
  )

  let outputMutationStarted = false
  let idMapWriteAttempted = false

  const rollbackOutput = () => {
    if (!outputMutationStarted) return

    for (const relativePath of touched) {
      const destination = path.join(
        outputRoot,
        ...relativePath.split("/"),
      )

      if (originallyPresent.has(relativePath)) {
        const backupPath = path.join(
          backupRoot,
          ...relativePath.split("/"),
        )

        fs.mkdirSync(
          path.dirname(destination),
          { recursive: true },
        )

        fs.copyFileSync(
          backupPath,
          destination,
        )
      } else if (fs.existsSync(destination)) {
        fs.rmSync(
          destination,
          { force: true },
        )
      }
    }
  }

  const rollbackIdMap = () => {
    if (!idMapWriteAttempted) return

    if (idMapOriginallyPresent) {
      if (!fs.existsSync(idMapBackupPath)) {
        fail(
          "ID対応表のロールバック用バックアップがありません",
        )
      }

      fs.mkdirSync(
        path.dirname(idMapPath),
        { recursive: true },
      )

      fs.copyFileSync(
        idMapBackupPath,
        idMapPath,
      )
    } else if (fs.existsSync(idMapPath)) {
      fs.rmSync(
        idMapPath,
        { force: true },
      )
    }
  }

  const cleanup = () => {
    if (fs.existsSync(stageRoot)) {
      fs.rmSync(
        stageRoot,
        { recursive: true, force: true },
      )
    }

    if (fs.existsSync(backupRoot)) {
      fs.rmSync(
        backupRoot,
        { recursive: true, force: true },
      )
    }
  }

  try {
    fs.mkdirSync(
      backupRoot,
      { recursive: false },
    )

    for (const relativePath of touched) {
      const destination = path.join(
        outputRoot,
        ...relativePath.split("/"),
      )

      if (!fs.existsSync(destination)) {
        continue
      }

      if (!fs.statSync(destination).isFile()) {
        fail(
          "差分対象がファイルではありません: " +
            relativePath,
        )
      }

      const backupPath = path.join(
        backupRoot,
        ...relativePath.split("/"),
      )

      fs.mkdirSync(
        path.dirname(backupPath),
        { recursive: true },
      )

      fs.copyFileSync(
        destination,
        backupPath,
      )

      originallyPresent.add(relativePath)
    }

    if (idMapOriginallyPresent) {
      if (!fs.statSync(idMapPath).isFile()) {
        fail(
          "ID対応表がファイルではありません: " +
            idMapPath,
        )
      }

      fs.copyFileSync(
        idMapPath,
        idMapBackupPath,
      )
    }

    verifyTitles()
    outputMutationStarted = true

    for (const relativePath of plan.write) {
      const staged = path.join(
        stageRoot,
        ...relativePath.split("/"),
      )

      const destination = path.join(
        outputRoot,
        ...relativePath.split("/"),
      )

      fs.mkdirSync(
        path.dirname(destination),
        { recursive: true },
      )

      fs.copyFileSync(
        staged,
        destination,
      )
    }

    for (const relativePath of plan.delete) {
      const destination = path.join(
        outputRoot,
        ...relativePath.split("/"),
      )

      if (fs.existsSync(destination)) {
        fs.rmSync(
          destination,
          { force: true },
        )
      }
    }

    const auditResult = auditStage(
      records,
      outputRoot,
      idMap,
    )

    const changedSources = sourceFiles.filter(
      (file) =>
        beforeHashes.get(file) !==
        sha256File(file),
    )

    if (changedSources.length) {
      fail(
        "変換元ファイルの変化を検出しました: " +
          changedSources.join(", "),
      )
    }

    fs.mkdirSync(
      path.dirname(idMapPath),
      { recursive: true },
    )

    idMapWriteAttempted = true

    writeUtf8(
      idMapPath,
      JSON.stringify(idMap, null, 2) + "\n",
    )

    cleanup()

    return {
      ...auditResult,
      writeCount: plan.write.length,
      deleteCount: plan.delete.length,
    }
  } catch (error) {
    const rollbackErrors = []

    try {
      rollbackOutput()
    } catch (rollbackError) {
      rollbackErrors.push(
        "OUTPUT=" + rollbackError.message,
      )
    }

    try {
      rollbackIdMap()
    } catch (rollbackError) {
      rollbackErrors.push(
        "ID_MAP=" + rollbackError.message,
      )
    }

    try {
      cleanup()
    } catch (cleanupError) {
      rollbackErrors.push(
        "CLEANUP=" + cleanupError.message,
      )
    }

    if (rollbackErrors.length) {
      throw new Error(
        "差分build失敗後の復元処理にも失敗しました: " +
          "ORIGINAL=" +
          error.message +
          " ROLLBACK=" +
          rollbackErrors.join(" | "),
      )
    }

    throw error
  }
}

function auditStage(records, stageRoot, idMap) {
  const issues = []
  const expectedPaths = records.map((record) => record.relativePath)
  const expectedSet = new Set(expectedPaths)
  const idMapPaths = Object.keys(idMap.records)

  if (idMapPaths.length !== records.length) {
    issues.push(`原典数とIDマップ数が一致しません: source=${records.length} idMap=${idMapPaths.length}`)
  }

  for (const relativePath of idMapPaths) {
    if (!expectedSet.has(relativePath)) {
      issues.push(`IDマップに現在の原典が存在しないパスがあります: ${relativePath}`)
    }
  }

  const seenIds = new Map()

  for (const record of records) {
    const mappedId = idMap.records[record.relativePath]

    if (mappedId !== record.opacId) {
      issues.push(
        `IDマップと生成レコードのOPAC_IDが一致しません: ${record.relativePath} map=${mappedId || "<none>"} record=${record.opacId}`,
      )
    }

    if (seenIds.has(record.opacId)) {
      issues.push(
        `OPAC_IDが重複しています: ${record.opacId} / ${seenIds.get(record.opacId)} / ${record.relativePath}`,
      )
    } else {
      seenIds.set(record.opacId, record.relativePath)
    }

    const publicPath = path.join(stageRoot, ...record.relativePath.split("/"))
    if (!fs.existsSync(publicPath)) {
      issues.push(`公開書誌レコードがありません: ${record.relativePath}`)
      continue
    }

    const publicText = fs.readFileSync(publicPath, "utf8")
    const publicParts = splitFrontmatter(publicText, publicPath)
    const sourceParts = splitFrontmatter(record.sourceText, record.sourcePath)

    const publicDisplayTitles = getYamlValues(publicParts.frontmatter, "公開書名")
    if (publicDisplayTitles.length > 0) {
      issues.push(`公開側に公開書名が残っています: ${record.relativePath}`)
    }

    const publicIds = getYamlValues(publicParts.frontmatter, "OPAC_ID")
    if (publicIds.length !== 1 || publicIds[0] !== record.opacId) {
      issues.push(
        `公開側OPAC_IDが不正です: ${record.relativePath} expected=${record.opacId} actual=${publicIds.join(",") || "<none>"}`,
      )
    }

    for (const key of ["関連キーワード", "固有名詞"]) {
      const sourceValues = getYamlValues(sourceParts.frontmatter, key)
      const publicValues = getYamlValues(publicParts.frontmatter, key)

      if (!sameValues(sourceValues, publicValues)) {
        issues.push(
          `${key}が原典と公開側で一致しません: ${record.relativePath}`,
        )
      }
    }

    if (record.type === "book") {
      const publicNdcCodes = ndcCodesFor(
        getYamlValues(publicParts.frontmatter, "NDC"),
      )

      if (!sameValues(record.ndcCodes, publicNdcCodes)) {
        issues.push(
          `NDC先頭3桁が原典と公開側で一致しません: ${record.relativePath} source=${record.ndcCodes.join(",")} public=${publicNdcCodes.join(",")}`,
        )
      }
    }

    for (const line of publicParts.frontmatter) {
      const keyMatch = line.match(/^([^\s#][^:]*):/)
      if (keyMatch && keyMatch[1].trim().startsWith("初版・底本")) {
        issues.push(
          `公開側に初版・底本項目が残っています: ${record.relativePath} / ${keyMatch[1].trim()}`,
        )
      }
    }

    if (
      normalizeNewlines(publicParts.body)
        .split("\n")
        .some((line) => /^\s*■\s*目次一覧\s*$/.test(line))
    ) {
      issues.push(`公開側に目次一覧が残っています: ${record.relativePath}`)
    }
  }

  let publicRecordCount = 0
  for (const stagedPath of listMarkdownFiles(stageRoot)) {
    const stagedText = fs.readFileSync(stagedPath, "utf8")
    const { frontmatter } = splitFrontmatter(stagedText, stagedPath)
    const ids = getYamlValues(frontmatter, "OPAC_ID")

    if (ids.length > 0) publicRecordCount += 1
  }

  if (publicRecordCount !== records.length) {
    issues.push(
      `公開書誌レコード数が原典数と一致しません: source=${records.length} public=${publicRecordCount}`,
    )
  }

  if (issues.length) {
    const limit = 50
    const shown = issues.slice(0, limit)
    const omitted =
      issues.length > limit
        ? `\n- ほか ${issues.length - limit}件`
        : ""

    fail(
      `ステージ監査に失敗しました（${issues.length}件）:\n- ${shown.join("\n- ")}${omitted}`,
    )
  }

  return {
    sourceCount: records.length,
    idMapCount: idMapPaths.length,
    publicRecordCount,
    uniqueIdCount: seenIds.size,
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const sourceRoot = path.resolve(args.source)
  const outputRoot = path.resolve(args.output)
  const idMapPath = path.resolve(args["id-map"])
  assertSafePaths(sourceRoot, outputRoot, idMapPath, Boolean(args.publish))

  const titlesPath = path.resolve(args["public-titles"] || path.join(REPO_ROOT, "data", "opac-public-titles.json"))
  const titlesInputHash = sha256File(titlesPath)
  const verifyTitles = () => { if (sha256File(titlesPath) !== titlesInputHash) fail("公開書名設定がビルド中に変更されました") }
  const groupsPath=path.resolve(args["index-groups"] || path.join(REPO_ROOT,"data","opac-index-groups.json"))
  const groupsInputHash=sha256File(groupsPath)
  let indexGroups=readGroups(groupsPath)
  const verifyGroups=()=>{ if(sha256File(groupsPath)!==groupsInputHash)fail("索引グループ設定がビルド中に変更されました") }
  let publicTitles = readTitles(titlesPath)
  if (Boolean(args["title-batch"]) !== Boolean(args["titles-preview-output"])) fail("公開書名Preview引数が不完全です")
  if (args["title-batch"] && (args.publish || path.basename(outputRoot) !== "content-preview" ||
      path.resolve(args["titles-preview-output"]) !== path.join(path.dirname(outputRoot), "opac-public-titles-preview.json") ||
      path.resolve(args["titles-preview-output"]) === titlesPath)) fail("公開書名Previewは隔離出力だけに使用できます")

  const sourceFiles = []
  for (const publicRoot of PUBLIC_ROOTS) {
    const rootPath = path.join(sourceRoot, publicRoot)
    if (!fs.existsSync(rootPath)) continue
    sourceFiles.push(...listMarkdownFiles(rootPath))
  }
  sourceFiles.sort((a, b) =>
    normalizedRelative(sourceRoot, a).localeCompare(normalizedRelative(sourceRoot, b), "ja"),
  )
  if (!sourceFiles.length) fail("公開対象のmdが見つかりません")

  const beforeHashes = new Map(sourceFiles.map((file) => [file, sha256File(file)]))
  const idMap = readIdMap(idMapPath)
  const records = sourceFiles.map((sourcePath) => {
    const sourceText = fs.readFileSync(sourcePath, "utf8")
    const relativePath = normalizedRelative(sourceRoot, sourcePath)
    const { frontmatter } = splitFrontmatter(sourceText, sourcePath)
    const type = relativePath.startsWith(`${AUTHOR_ROOT}/`) ? "author" : "book"
    const fileTitle = path.basename(sourcePath, path.extname(sourcePath))
    const title =
      type === "book"
        ? getYamlValues(frontmatter, "公開書名")[0] || fileTitle
        : fileTitle
    const authors = type === "book" ? getYamlValues(frontmatter, "著者") : []
    const titleReading =
      type === "book"
        ? getYamlValues(frontmatter, "書名読み")[0] ||
          getYamlValues(frontmatter, "タイトル読み")[0] ||
          ""
        : ""
    const authorReading = type === "author" ? getYamlValues(frontmatter, "ふりがな")[0] || "" : ""
    const ndcValues = type === "book" ? getYamlValues(frontmatter, "NDC") : []
    const ndcCodes = type === "book" ? ndcCodesFor(ndcValues) : []
    const ndcClass = type === "book" ? ndcClassFor(ndcCodes) : null
    const opacId = ensureId(idMap, relativePath, type === "author" ? "A" : "B")
    return {
      sourcePath,
      sourceText,
      relativePath,
      type,
      fileTitle,
      title,
      titleReading,
      series: type === "book" ? getYamlValues(frontmatter,"シリーズ") : [],
      authorReading,
      authors,
      ndcValues,
      ndcCodes,
      ndcClass,
      opacId,
    }
  })

  validateResolved(publicTitles, records)
  if (args["title-batch"]) {
    const batch = JSON.parse(fs.readFileSync(path.resolve(args["title-batch"]), "utf8").replace(/^\uFEFF/, ""))
    publicTitles = applyDirectives(publicTitles, batch, records)
    indexGroups = applyGroupDirectives(indexGroups, batch, records)
  }
  for (const record of records) {
    if (record.type === "book" && Object.hasOwn(publicTitles.records, record.opacId)) record.title = publicTitles.records[record.opacId]
  }
  const resolvedGroups=resolveIndexGroups(records,indexGroups)
  for(const record of records) record.indexGroup=resolvedGroups.get(record.relativePath)
  if (args["titles-preview-output"]) {
    writeTitles(path.resolve(args["titles-preview-output"]), publicTitles)
    writeGroups(path.join(path.dirname(outputRoot),"opac-index-groups-preview.json"),indexGroups)
  }

  records.sort((a, b) => a.title.localeCompare(b.title, "ja"))
  const booksByAuthor = new Map()
  for (const book of records.filter((record) => record.type === "book")) {
    for (const author of book.authors) {
      if (!booksByAuthor.has(author)) booksByAuthor.set(author, [])
      booksByAuthor.get(author).push(book)
    }
  }

  const parent = path.dirname(outputRoot)
  fs.mkdirSync(parent, { recursive: true })
  const stageRoot = path.join(parent, `.puko-staging-${process.pid}-${Date.now()}`)
  const backupRoot = path.join(parent, `.puko-backup-${process.pid}-${Date.now()}`)
  fs.mkdirSync(stageRoot, { recursive: false })

  const stats = {
    tocsRemoved: 0,
    classicIntrosRemoved: 0,
    warnings: [],
    readingWarnings: [],
    readingIndexPageCount: 0,
    specialIndexPageCount: 0,
    bookReadingsConfirmed: 0,
    bookReadingsUnconfirmed: 0,
    authorReadingsConfirmed: 0,
    authorReadingsUnconfirmed: 0,
  }
  try {
    if (args["targets-file"]) {
      const targetResult = runTargetBuild({
        targetPlanPath: path.resolve(
          args["targets-file"],
        ),
        verifyTitles: () => {verifyTitles();verifyGroups()},
        records,
        booksByAuthor,
        stats,
        outputRoot,
        idMap,
        idMapPath,
        beforeHashes,
        sourceFiles,
        stageRoot,
        backupRoot,
      })

      console.log(
        "ぷ庫OPAC用差分データを生成しました。",
      )

      console.log(
        "  WRITE: " +
          targetResult.writeCount +
          "件",
      )

      console.log(
        "  DELETE: " +
          targetResult.deleteCount +
          "件",
      )

      console.log(
        "  ステージ監査: 原典 " +
          targetResult.sourceCount +
          "件 / ID " +
          targetResult.idMapCount +
          "件 / 公開書誌 " +
          targetResult.publicRecordCount +
          "件 / 一意ID " +
          targetResult.uniqueIdCount +
          "件",
      )

      console.log(
        "  出力先: " +
          outputRoot,
      )

      console.log(
        "  変換元: ハッシュ照合済み（変更なし）",
      )

      return
    }

    for (const record of records) {
      const transformed =
        record.type === "author"
          ? transformAuthor(record, booksByAuthor)
          : transformBook(record, stats)
      writeUtf8(path.join(stageRoot, ...record.relativePath.split("/")), transformed)
    }
    writeUtf8(path.join(stageRoot, "index.md"), makeIndex(records))
    const books = records.filter((record) => record.type === "book")
    const authors = records.filter((record) => record.type === "author")
    for (const row of KANA_FOLDERS) {
      const bookIndex = makeReadingRowPage(GENERAL_BOOK_ROOT, row, books, stats)
      if (bookIndex) {
        writeUtf8(path.join(stageRoot, GENERAL_BOOK_ROOT, row, "index.md"), bookIndex.content)
        stats.readingIndexPageCount += 1
        stats.bookReadingsConfirmed += bookIndex.confirmedCount
        stats.bookReadingsUnconfirmed += bookIndex.unconfirmedCount
      }

      const magazineIndex = makeMagazinePage(row, books)
      if (magazineIndex) {
        writeUtf8(path.join(stageRoot, MAGAZINE_ROOT, row, "index.md"), magazineIndex)
        stats.readingIndexPageCount += 1
      }

      const authorIndex = makeReadingRowPage(AUTHOR_ROOT, row, authors, stats)
      if (authorIndex) {
        writeUtf8(path.join(stageRoot, AUTHOR_ROOT, row, "index.md"), authorIndex.content)
        stats.readingIndexPageCount += 1
        stats.authorReadingsConfirmed += authorIndex.confirmedCount
        stats.authorReadingsUnconfirmed += authorIndex.unconfirmedCount
      }
    }

    for (const [root, subset] of [
      [GENERAL_BOOK_ROOT, books],
      [MAGAZINE_ROOT, books],
      [AUTHOR_ROOT, authors],
    ]) {
      const specialIndex = root === MAGAZINE_ROOT ? makeMagazinePage(SPECIAL_ROW, subset) : makeSpecialRowPage(root, subset)
      if (specialIndex) {
        writeUtf8(
          path.join(stageRoot, root, SPECIAL_ROW, "index.md"),
          specialIndex,
        )
        stats.specialIndexPageCount += 1
      }
    }
    let seriesIndexPageCount = 0
    const seriesBooks = books.filter((book) => book.relativePath.startsWith(`${SERIES_ROOT}/`))
    if (seriesBooks.length) {
      const groups = publisherGroups(seriesBooks)
      writeUtf8(path.join(stageRoot, SERIES_ROOT, "index.md"), makeSeriesRootPage(seriesBooks))
      seriesIndexPageCount += 1
      for (const [row, rowGroups] of groups) {
        writeUtf8(
          path.join(stageRoot, SERIES_ROOT, row, "index.md"),
          makeSeriesRowPage(row, rowGroups),
        )
        seriesIndexPageCount += 1
        for (const [publisher, publisherBooks] of rowGroups) {
          writeUtf8(
            path.join(stageRoot, SERIES_ROOT, row, publisher, "index.md"),
            makePublisherPage(row, publisher, publisherBooks),
          )
          seriesIndexPageCount += 1
        }
      }
    }
    for (const folder of CLASSIC_FOLDERS) {
      const index=makeClassicPage(folder,books)
      if(index) writeUtf8(path.join(stageRoot,CLASSICS_ROOT,folder,"index.md"),index)
    }
    for (const ndcClass of NDC_CLASSES) {
      const classBooks = books.filter((book) =>
        book.ndcCodes.some((code) => code.startsWith(ndcClass.digit)),
      )
      writeUtf8(
        path.join(stageRoot, "NDC", `${ndcClass.code} ${ndcClass.label}.md`),
        makeNdcPage(ndcClass, classBooks),
      )
    }
    stats.seriesIndexPageCount = seriesIndexPageCount

    const auditResult = auditStage(records, stageRoot, idMap)

    const changedSources = sourceFiles.filter(
      (file) => beforeHashes.get(file) !== sha256File(file),
    )
    if (changedSources.length) {
      fail(`変換元ファイルの変化を検出しました: ${changedSources.join(", ")}`)
    }

    console.log(
      `  ステージ監査: 原典 ${auditResult.sourceCount}件 / ID ${auditResult.idMapCount}件 / 公開書誌 ${auditResult.publicRecordCount}件 / 一意ID ${auditResult.uniqueIdCount}件`,
    )

    verifyTitles(); verifyGroups()
    fs.mkdirSync(path.dirname(idMapPath), { recursive: true })
    writeUtf8(idMapPath, `${JSON.stringify(idMap, null, 2)}\n`)

    if (fs.existsSync(outputRoot)) fs.renameSync(outputRoot, backupRoot)
    try {
      fs.renameSync(stageRoot, outputRoot)
    } catch (error) {
      if (fs.existsSync(backupRoot)) fs.renameSync(backupRoot, outputRoot)
      throw error
    }
    if (fs.existsSync(backupRoot)) fs.rmSync(backupRoot, { recursive: true, force: true })
  } catch (error) {
    console.error(`BUILD_ORIGINAL_ERROR: ${error?.stack || error}`)
    if (fs.existsSync(stageRoot)) {
      try {
        fs.rmSync(stageRoot, { recursive: true, force: true })
      } catch (cleanupError) {
        console.error(`BUILD_CLEANUP_ERROR: ${cleanupError?.stack || cleanupError}`)
      }
    }
    throw error
  }

  const bookCount = records.filter((record) => record.type === "book").length
  const magazineCount = records.filter((record) => record.relativePath.startsWith(`${MAGAZINE_ROOT}/`)).length
  const authorCount = records.filter((record) => record.type === "author").length
  const ndcClassifiedCount = records.filter(
    (record) => record.type === "book" && record.ndcClass,
  ).length
  console.log("ぷ庫OPAC用データを生成しました。")
  console.log(`  書籍: ${bookCount - magazineCount}件`)
  console.log(`  市販雑誌: ${magazineCount}件`)
  console.log(`  著者: ${authorCount}件`)
  console.log(`  NDC分類済: ${ndcClassifiedCount}件`)
  console.log(`  シリーズ索引: ${stats.seriesIndexPageCount || 0}件`)
  console.log(`  読み索引: ${stats.readingIndexPageCount}件`)
  console.log(`  数字・英語索引: ${stats.specialIndexPageCount}件`)
  console.log(
    `  一般書籍の書名読み: 確認済み ${stats.bookReadingsConfirmed}件 / 未確認 ${stats.bookReadingsUnconfirmed}件`,
  )
  console.log(
    `  著者ふりがな: 確認済み ${stats.authorReadingsConfirmed}件 / 未確認 ${stats.authorReadingsUnconfirmed}件`,
  )
  console.log(`  目次を除外: ${stats.tocsRemoved}件`)
  console.log(`  古典の冒頭説明を除外: ${stats.classicIntrosRemoved}件`)
  console.log(`  出力先: ${outputRoot}`)
  console.log("  変換元: ハッシュ照合済み（変更なし）")
  for (const warning of stats.warnings) console.warn(`警告: ${warning}`)
  for (const warning of stats.readingWarnings) console.warn(`読み警告: ${warning}`)
}

try {
  main()
} catch (error) {
  console.error(`エラー: ${error.message}`)
  process.exitCode = 1
}
