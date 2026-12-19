"use strict"
;(() => {
  const $ = (id) => document.getElementById(id)
  const form = $("query"),
    field = (name) => form.elements.namedItem(name)
  const demo = Array.isArray(window.PUKO_SAMPLE)
  const root = demo
    ? "https://tempp-kz.github.io/pucopac/"
    : new URL("../", location.href).href
  const fmt = (n) => n.toLocaleString("ja-JP")
  const el = (type, text, cls) => {
    const e = document.createElement(type)
    if (text != null) e.textContent = text
    if (cls) e.className = cls
    return e
  }
  if (demo) {
    $("demo").hidden = false
    $("home").href = $("back").href = root
  }
  const norm = (s) =>
    String(s)
      .normalize("NFKC")
      .toLowerCase()
      .trim()
      .replace(/\s+/gu, " ")
      .replace(/[ァ-ヶ]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 96))
  const quote = (s) => '"' + s.replace(/"/g, '""') + '"'
  const names = [
    "q",
    "scope",
    "match",
    "title",
    "author",
    "publisher",
    "ndc",
    "keyword",
    "name",
    "from",
    "to",
  ]
  const map = {
    title: "t",
    author: "a",
    publisher: "p",
    ndc: "d",
    keyword: "k",
    name: "n",
  }
  function terms(value) {
    const groups = [[]]
    for (const m of value.matchAll(/(-?)"((?:""|[^"])*)"|([^\s"]+)|(")/gu)) {
      if (m[4]) throw Error("引用符の組み合わせを確認してください。")
      if (m[3] === "OR") {
        if (!groups.at(-1).length)
          throw Error("OR の前後に検索語を入れてください。")
        groups.push([])
        continue
      }
      const no = m[1] === "-" || !!m[3]?.startsWith("-")
      const word = norm(
        m[3] ? m[3].slice(no ? 1 : 0) : m[2].replace(/""/g, '"'),
      )
      if (!word) throw Error("検索語を入力してください。")
      groups.at(-1).push({ word, no })
    }
    if (!groups.at(-1).length) throw Error("OR の後に検索語を入れてください。")
    return groups
  }
  function prepare(raw) {
    const author = raw.id.startsWith("A")
    const v = {}
    for (const key of ["a", "p", "k", "n", "d"]) v[key] = raw[key].map(norm)
    // Keep each reading separate. Only readings receive an additional compact key.
    const readings = raw.r.flatMap((value) => {
      const original = norm(value)
      const compact = original.replaceAll(" ", "")
      return compact && compact !== original ? [original, compact] : [original]
    })
    v.t = author ? [] : [norm(raw.title), ...readings]
    if (author) v.a.push(...readings)
    v.all = [
      ...Object.values(v).flat(),
      norm(raw.y),
      norm(raw.id),
      ...raw.extra.map(norm),
    ]
    const year = norm(raw.y).match(/(?:^|\D)(\d{4})(?!\d)/)
    return { raw, v, author, year: year ? Number(year[1]) : null }
  }
  function run(rows, params) {
    const conditions = []
    const exact = params.get("match") === "exact"
    for (const [name, key] of Object.entries({
      q: ["k", "n"].includes(params.get("scope")) ? params.get("scope") : "all",
      ...map,
    })) {
      const value = params.get(name)?.trim()
      if (!value) continue
      const groups = terms(value)
      conditions.push((v) =>
        groups.some((group) =>
          group.every(
            ({ word, no }) =>
              v[key].some((item) =>
                exact ? item === word : item.includes(word),
              ) !== no,
          ),
        ),
      )
    }
    const years = ["from", "to"].map((k) => norm(params.get(k) || ""))
    if (years.some((y) => y && !/^\d{4}$/.test(y)))
      throw Error("出版年は西暦4桁で入力してください。")
    const lo = Number(years[0] || 0),
      hi = Number(years[1] || 9999)
    if (lo > hi) throw Error("出版年の開始と終了を確認してください。")
    if (!conditions.length && !years.some(Boolean)) return null
    const ranking = termsForRank(params)
    const result = { book: [], author: [] }
    for (const r of rows) {
      if (years.some(Boolean) && (!r.year || r.year < lo || r.year > hi))
        continue
      if (!conditions.every((test) => test(r.v))) continue
      const title = norm(r.raw.title)
      const score = ranking.reduce(
        (s, w) =>
          s +
          (title === w
            ? 10
            : title.startsWith(w)
              ? 6
              : title.includes(w)
                ? 4
                : [...r.v.a, ...r.v.n, ...r.v.k].some((z) => z.includes(w))
                  ? 2
                  : 0),
        0,
      )
      result[r.author ? "author" : "book"].push({ score, row: r.raw })
    }
    for (const a of Object.values(result))
      a.sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id))
    return result
  }
  function termsForRank(p) {
    const q = p.get("q")?.trim()
    return q
      ? terms(q)
          .flat()
          .filter((x) => !x.no)
          .map((x) => x.word)
      : []
  }
  let rows, cache, last, current
  const url = (p) => (demo ? "#" + p : "?" + p)
  function move(p) {
    if (demo) {
      if (location.hash.slice(1) === p.toString()) draw()
      else location.hash = p.toString()
    } else {
      history.pushState(null, "", url(p))
      draw()
    }
  }
  function change(changes) {
    const p = new URLSearchParams(current)
    for (const [k, v] of Object.entries(changes)) p.set(k, v)
    return p
  }
  function termLink(s, key) {
    const a = el("a", s, key === "n" ? "person" : "")
    const q = /[\s"]/.test(s) || s.startsWith("-") || s === "OR" ? quote(s) : s
    a.href = url(
      new URLSearchParams({
        q,
        scope: key,
        match: "exact",
        size: $("size").value,
      }),
    )
    a.title = (key === "k" ? "関連キーワード" : "固有名詞") + "で完全一致検索"
    return a
  }
  function draw() {
    if (!rows) return
    const params = new URLSearchParams(
      demo ? location.hash.slice(1) : location.search,
    )
    form.reset()
    for (const name of names)
      if (params.has(name)) field(name).value = params.get(name)
    if (!field("scope").value) field("scope").value = "all"
    if (!field("match").value) field("match").value = "partial"
    $("advanced").open =
      params.has("detail") || names.slice(3).some((k) => params.has(k))
    const size = [20, 50, 100].includes(+params.get("size"))
      ? +params.get("size")
      : matchMedia("(max-width:800px)").matches
        ? 20
        : 100
    $("size").value = size
    $("results").hidden = true
    $("hits").replaceChildren()
    $("msg").hidden = false
    try {
      const key = JSON.stringify(names.map((k) => params.get(k)))
      if (last !== key) {
        cache = run(rows, params)
        last = key
      }
      if (!cache) {
        $("msg").textContent = "検索語または詳細条件を入力してください。"
        return
      }
      const group = ["author", "book"].includes(params.get("group"))
        ? params.get("group")
        : cache.book.length || !cache.author.length
          ? "book"
          : "author"
      const list = cache[group],
        total = list.length
      for (const b of $("tabs").children) {
        const g = b.dataset.group
        b.textContent =
          (g === "book" ? "書籍・雑誌" : "著者") +
          "（" +
          fmt(cache[g].length) +
          "件）"
        b.setAttribute("aria-pressed", String(group === g))
      }
      const pages = Math.ceil(total / size)
      const page = Math.max(
        1,
        Math.min(pages, Math.trunc(+params.get("page")) || 1),
      )
      const start = (page - 1) * size
      current = new URLSearchParams(params)
      current.set("group", group)
      current.set("size", size)
      $("count").textContent = total
        ? "全" +
          fmt(total) +
          "件中 " +
          fmt(start + 1) +
          "～" +
          fmt(Math.min(total, start + size)) +
          "件を表示"
        : "該当する資料はありません（0件）"
      for (const nav of document.querySelectorAll("nav")) {
        nav.replaceChildren()
        if (pages <= 1) {
          nav.style.display = "none"
          continue
        }
        nav.style.display = ""
        for (const [label, n] of [
          ["最初", 1],
          ["前へ", page - 1],
          [page + " / " + pages, 0],
          ["次へ", page + 1],
          ["最後", pages],
        ]) {
          if (label.includes("/")) {
            nav.append(el("span", label))
            continue
          }
          const a = el("a", label)
          if (n < 1 || n > pages || page === n)
            a.setAttribute("aria-disabled", "true")
          else a.href = url(change({ page: n }))
          nav.append(a)
        }
      }
      for (const [i, { row }] of list.slice(start, start + size).entries()) {
        const li = el("li"),
          box = el("div"),
          a = el(row.sample ? "span" : "a", row.title, "hit")
        if (!row.sample) a.href = root + row.url
        const meta = el("div", null, "meta")
        for (const s of [
          group === "book" ? row.a.join("、") : row.r.join("、"),
          row.p.join("、"),
          row.y,
          row.id,
        ])
          if (s) meta.append(el("span", s))
        box.append(a, meta)
        const tags = el("div", null, "tags")
        for (const k of ["k", "n"])
          for (const s of row[k].slice(0, 3)) tags.append(termLink(s, k))
        if (tags.childElementCount) box.append(tags)
        li.append(el("span", fmt(start + i + 1) + ".", "num"), box)
        $("hits").append(li)
      }
      $("msg").hidden = true
      $("results").hidden = false
      document.title = (params.get("q") || "詳細検索") + " | ぷ庫OPAC"
      if (params.has("page") || params.has("group"))
        $("results").scrollIntoView()
      else window.scrollTo(0, 0)
    } catch (e) {
      $("msg").textContent = e.message
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    const p = new URLSearchParams()
    for (const [k, v] of new FormData(form)) if (v.trim()) p.set(k, v.trim())
    if ($("advanced").open) p.set("detail", "1")
    p.set("size", $("size").value)
    move(p)
  }
  $("clear").onclick = () =>
    move(new URLSearchParams({ detail: 1, size: $("size").value }))
  for (const b of $("tabs").children)
    b.onclick = () => move(change({ group: b.dataset.group, page: 1 }))
  $("size").onchange = () => move(change({ size: $("size").value, page: 1 }))
  window.addEventListener(demo ? "hashchange" : "popstate", draw)
  async function init() {
    try {
      let data = window.PUKO_SAMPLE
      if (!demo) {
        const res = await fetch(document.body.dataset.catalog)
        if (!res.ok) throw Error()
        data = await res.json()
      }
      rows = data.map(prepare)
      draw()
    } catch {
      $("msg").textContent =
        "検索データを読み込めませんでした。ページを再読み込みしてください。"
    }
  }
  init()
})()
