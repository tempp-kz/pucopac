import { readFile, mkdir, copyFile, writeFile, access } from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import type { ProcessedContent } from "./plugins/vfile"

function values(...items: unknown[]): string[] {
  return [
    ...new Set(
      items
        .flat(Infinity)
        .filter((v) => typeof v === "string" || typeof v === "number")
        .map((v) => String(v).trim())
        .filter(Boolean),
    ),
  ]
}

// Index only the public, rendered OPAC records. Never serialize an entire VFile.
export async function emitPuko(content: ProcessedContent[], output: string) {
  const seen = new Set<string>()
  const rows = []
  for (const [, file] of content) {
    const { slug, text, frontmatter } = file.data
    const m = frontmatter as Record<string, unknown> | undefined
    if (!m || m.draft || m.private || m.encrypted || m.publish === false)
      continue
    if (!m.OPAC_ID) {
      if (
        /^(01 |02 |03 |05 |07 |11 )/.test(String(file.data.relativePath)) &&
        !String(file.data.relativePath).endsWith("/index.md")
      ) {
        throw new Error("Missing OPAC_ID: " + file.data.relativePath)
      }
      continue
    }
    const id = String(m.OPAC_ID)
    if (
      !slug ||
      !/^[AB]\d{6}$/.test(id) ||
      seen.has(id) ||
      !m.title ||
      String(slug)
        .split("/")
        .some((part) => !part || part === ".." || part === ".")
    ) {
      throw new Error("OPAC index: invalid or duplicate record " + id)
    }
    await access(path.join(output, slug + ".html"))
    seen.add(id)
    const title = String(m.title)
    const a = id.startsWith("A") ? [title] : values(m.著者)
    const r = values(m.書名読み, m.タイトル読み, m.ふりがな)
    const k = values(m.関連キーワード),
      n = values(m.固有名詞)
    const p = values(m.出版社),
      d = values(m.NDC),
      y = values(m.出版年)[0] || ""
    const extra = values(
      m.aliases,
      m.シリーズ,
      m.レーベル名,
      m["サブタイトル・旧題"],
      m.編者,
      m.訳者,
      m.監修,
      m.原著者,
      m.キーワード,
      m.巻数,
      ...Object.entries(m)
        .filter(([key]) => key.startsWith("基本分類_"))
        .map(([, v]) => v),
      text,
    )
    rows.push({
      id,
      title,
      a,
      r,
      k,
      n,
      p,
      d,
      y,
      extra,
      url: slug.split("/").map(encodeURIComponent).join("/"),
    })
  }
  if (!rows.length) throw new Error("No public OPAC records")
  rows.sort((a, b) => a.id.localeCompare(b.id))
  const dir = path.join(output, "search")
  await mkdir(dir)
  const data = JSON.stringify(rows)
  const name =
    "catalog-" +
    createHash("sha256").update(data).digest("hex").slice(0, 16) +
    ".json"
  const source = path.resolve("quartz/puko")
  for (const f of ["sidebar.js", "sidebar.css", "search.js", "search.css"]) {
    await copyFile(path.join(source, f), path.join(dir, f))
  }
  const html = await readFile(path.join(source, "index.html"), "utf8")
  await writeFile(path.join(dir, name), data)
  await writeFile(
    path.join(dir, "index.html"),
    html.replace("CATALOG_JSON", name),
  )
  console.log("Puko search records", rows.length)
}
