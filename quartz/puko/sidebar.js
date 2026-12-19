;(() => {
  if (window.pukoSidebarReady) return
  window.pukoSidebarReady = true
  function mount() {
    const base = document.body.dataset.basepath || ""
    const url = base + "/search/"
    const side = document.querySelector(".sidebar.left")
    if (side && !side.querySelector(".pk-find")) {
      const form = document.createElement("form")
      form.action = url
      form.role = "search"
      form.className = "pk-find"
      form.innerHTML = `<div><input type="search" name="q" placeholder="蔵書・著者を検索" aria-label="検索語" required><button aria-label="検索"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="M15 15L22 22"/></svg></button></div>
      <fieldset aria-label="検索範囲"><label><input type="radio" name="scope" value="all" checked>全項目</label><label><input type="radio" name="scope" value="k">キーワードのみ</label><label><input type="radio" name="scope" value="n">固有名詞のみ</label></fieldset>
      <a data-router-ignore>詳細検索</a>`
      const detail = form.querySelector("a")
      function sync() {
        const params = new URLSearchParams(new FormData(form))
        params.set("detail", "1")
        detail.href = url + "?" + params
      }
      form.oninput = sync
      form.onchange = sync
      sync()
      side.prepend(form)
    }
    for (const row of document.querySelectorAll(".note-properties-row")) {
      const key = row.querySelector(".note-properties-key")?.textContent.trim()
      const scope =
        key === "関連キーワード" ? "k" : key === "固有名詞" ? "n" : null
      if (!scope) continue
      for (const span of row.querySelectorAll(
        ".note-properties-text,.note-properties-number",
      )) {
        const q = span.textContent.trim()
        if (!q || span.querySelector(".pk-term")) continue
        const a = document.createElement("a")
        a.textContent = q
        a.className = "pk-term"
        a.dataset.routerIgnore = ""
        a.href =
          url +
          "?" +
          new URLSearchParams({
            q:
              /[\s"]/.test(q) || q.startsWith("-") || q === "OR"
                ? '"' + q.replace(/"/g, '""') + '"'
                : q,
            scope,
            match: "exact",
          })
        a.title = key + "で完全一致検索"
        span.replaceChildren(a)
      }
    }
  }
  document.addEventListener("nav", mount)
  mount()
})()
