const $ = (selector) => document.querySelector(selector)
const fmt = (value) => value.toLocaleString("en-US")
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  )
const names = {
  tui: "Terminal UI",
  core: "Core engine",
  desktop: "Desktop",
  providers: "Providers",
  plugins: "Plugins",
  web: "Web app",
  "ide-acp": "IDE & ACP",
  "sdk-api": "SDK & API",
  mcp: "MCP",
  "sessions-storage": "Sessions & storage",
  service: "Service",
  cli: "CLI",
  "install-upgrade": "Install & upgrade",
  auth: "Authentication",
  network: "Network",
  mobile: "Mobile",
  "model-behavior": "Model behaviour",
  uncategorized: "Uncategorized",
}
const severityNames = { critical: "Critical", high: "High", medium: "Medium", low: "Low", untriaged: "Untriaged" }
const statusNames = { open: "Open", progress: "In progress", fixed: "Fixed in fork" }
const shortNames = {
  ...names,
  uncategorized: "Uncat.",
  core: "Core",
  tui: "Terminal",
  "sdk-api": "SDK/API",
  "ide-acp": "IDE/ACP",
  "sessions-storage": "Sessions",
}
const defaults = {
  search: "",
  area: "all",
  severity: "all",
  status: "all",
  pr: false,
  group: "area",
  selected: null,
  page: 0,
}
const state = {
  data: null,
  ...readView(),
}
const perPage = 20
let bubbleKey = ""
const issueCount = (count) => `${fmt(count)} ${count === 1 ? "issue" : "issues"}`

function readView() {
  const params = new URLSearchParams(location.search)
  const view = { ...defaults }
  for (const key of ["search", "area", "severity", "status", "group"]) if (params.has(key)) view[key] = params.get(key)
  if (!Object.hasOwn(severityNames, view.severity)) view.severity = "all"
  if (!Object.hasOwn(statusNames, view.status)) view.status = "all"
  if (view.group !== "severity") view.group = "area"
  view.pr = params.get("pr") === "1"
  view.page = Math.max(0, Number.parseInt(params.get("page"), 10) || 0)
  if (Object.hasOwn(severityNames, params.get("selectedSeverity")))
    view.selected = { area: params.get("selectedArea") || "uncategorized", severity: params.get("selectedSeverity") }
  return view
}
function saveView() {
  const url = new URL(location.href)
  for (const key of [...Object.keys(defaults), "selectedArea", "selectedSeverity"]) url.searchParams.delete(key)
  for (const key of ["search", "area", "severity", "status", "group"])
    if (state[key] !== defaults[key]) url.searchParams.set(key, state[key])
  if (state.pr) url.searchParams.set("pr", "1")
  if (state.page) url.searchParams.set("page", state.page)
  if (state.selected) {
    url.searchParams.set("selectedArea", state.selected.area)
    url.searchParams.set("selectedSeverity", state.selected.severity)
  }
  const view = Object.fromEntries(Object.keys(defaults).map((key) => [key, state[key]]))
  if (url.href !== location.href) history.pushState({ opencode: view }, "", url)
  else history.replaceState({ opencode: view }, "", url)
}
function explore() {
  const url = new URL(location.href)
  if (url.hash !== "#issues") {
    url.hash = "issues"
    history.pushState(history.state, "", url)
  }
  $("#issues-title").focus({ preventScroll: true })
  $("#issues").scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  })
}
function focusBubble() {
  const bubble =
    [...document.querySelectorAll(".bubble")].find((element) => element.dataset.key === bubbleKey) ||
    $(".bubble.chosen") ||
    $(".bubble")
  bubble?.focus({ preventScroll: true })
}
function chooseGroup(group) {
  state.selected = { area: group.area, severity: group.severity }
  bubbleKey = group.key
  state.page = 0
  render()
  focusBubble()
}

function filtered(includeStatus = true) {
  return state.data.issues.filter(
    (issue) =>
      (state.area === "all" || issue.area === state.area) &&
      (state.severity === "all" || issue.severity === state.severity) &&
      (!includeStatus || state.status === "all" || issue.status === state.status) &&
      (!state.pr || issue.prs.length) &&
      `${issue.number} ${issue.title}`.toLowerCase().includes(state.search.toLowerCase().replace(/^#/, "")),
  )
}
function selected(issues) {
  return state.selected
    ? issues.filter(
        (issue) =>
          issue.severity === state.selected.severity &&
          (state.group === "severity" || issue.area === state.selected.area),
      )
    : issues
}
function groupName(group) {
  return state.group === "severity"
    ? severityNames[group.severity]
    : `${names[group.area] || group.area} · ${severityNames[group.severity]}`
}
function render() {
  if (!state.data) return
  const focus = document.activeElement
  const restore = focus.closest?.(
    "#legend, #selection-stats, #group-list, #active-fixes, #filter-summary, #map-filters, #issue-rows",
  )
    ? focus.dataset.focus || focus.id
    : null
  const focusedBubble = focus.closest?.(".bubble")?.dataset.key
  $("#search").value = state.search
  $("#area-filter").value = state.selected && state.group === "area" ? state.selected.area : state.area
  $("#severity-filter").value = state.selected?.severity || state.severity
  $("#status-filter").value = state.status
  $("#pr-only").checked = state.pr
  $("#group").value = state.group
  // Status narrows the explorer, not the comparative map or group totals.
  const issues = filtered(false)
  const groupRows = selected(issues)
  const rows = groupRows.filter((issue) => state.status === "all" || issue.status === state.status)
  const all = state.data.issues
  $("#total").textContent = fmt(all.length)
  Object.keys(statusNames).forEach((status) => {
    $(`#${status === "progress" ? "progress" : status}-count`).textContent = fmt(
      all.filter((issue) => issue.status === status).length,
    )
  })
  document
    .querySelectorAll("[data-quick]")
    .forEach((button) => button.classList.toggle("selected", state.status === button.dataset.quick))
  $("#legend").innerHTML = Object.entries(severityNames)
    .map(
      ([key, label]) =>
        `<button class="legend-item ${state.severity === key ? "active" : ""}" data-focus="legend-${key}" data-severity="${key}" aria-pressed="${state.severity === key}"><i class="swatch ${key}"></i>${label}<span>${fmt(issues.filter((issue) => issue.severity === key).length)}</span></button>`,
    )
    .join("")
  $("#legend")
    .querySelectorAll("button")
    .forEach(
      (button) =>
        (button.onclick = () => {
          state.severity = state.severity === button.dataset.severity ? "all" : button.dataset.severity
          resetSelection()
          render()
        }),
    )
  renderChart(issues)
  const estimated = issues.filter((issue) => issue.severitySource === "estimated").length
  $("#severity-note").textContent =
    `${fmt(estimated)} estimated · ${fmt(issues.length - estimated)} upstream-labelled. Estimates use title wording; labels always win. Status filters apply to the list only.`
  $("#selection-name").textContent = state.selected
    ? groupName(state.selected)
    : state.area !== "all"
      ? names[state.area] || state.area
      : state.severity !== "all"
        ? severityNames[state.severity]
        : issues.length === all.length
          ? "All issues"
          : "Filtered issues"
  $("#selection-copy").textContent =
    `${issueCount(rows.length)} in the list${state.status !== "all" ? ` · ${statusNames[state.status]}` : ""}. Group totals below include every status.`
  $("#selection-count").textContent = fmt(groupRows.length)
  $("#clear-selection").hidden = !state.selected
  $("#selection-stats").innerHTML = Object.entries(statusNames)
    .map(
      ([key, name]) =>
        `<button data-focus="status-${key}" data-status="${key}" aria-pressed="${state.status === key}"><span>${name}</span><strong>${fmt(groupRows.filter((issue) => issue.status === key).length)}</strong></button>`,
    )
    .join("")
  $("#selection-stats")
    .querySelectorAll("button")
    .forEach(
      (button) =>
        (button.onclick = () => {
          state.status = button.dataset.status
          state.page = 0
          $("#status-filter").value = state.status
          render()
          explore()
        }),
    )
  const active = groupRows.filter((issue) => issue.status === "progress")
  $("#flight-count").textContent = active.length
  $("#active-fixes").innerHTML =
    active
      .slice(0, 2)
      .map(
        (issue) =>
          `<button class="active-fix" data-focus="fix-${issue.number}" data-number="${issue.number}"><span class="fix-symbol">↓</span><span><span class="fix-title">${escape(issue.title)}</span><small>#${issue.number} <span>· ${issue.prs.some((pr) => pr.state === "open") ? "Pull request open" : "Work started · PR pending"}</span></small></span></button>`,
      )
      .join("") || '<p class="muted">No active fixes right now.</p>'
  if (active.length > 2)
    $("#active-fixes").insertAdjacentHTML(
      "beforeend",
      `<button class="text-button all-fixes">View all ${active.length} active fixes →</button>`,
    )
  $("#active-fixes")
    .querySelectorAll("[data-number]")
    .forEach(
      (button) =>
        (button.onclick = () => {
          reset()
          state.search = button.dataset.number
          $("#search").value = state.search
          render()
          explore()
        }),
    )
  $(".all-fixes")?.addEventListener("click", () => {
    state.status = "progress"
    $("#status-filter").value = "progress"
    render()
    explore()
  })
  $("#results-count").textContent = fmt(rows.length)
  const last = Math.max(0, Math.ceil(rows.length / perPage) - 1)
  state.page = Math.min(state.page, last)
  const sorted = [...rows].sort(
    (a, b) => Number(b.status === "progress") - Number(a.status === "progress") || b.number - a.number,
  )
  $("#issue-rows").innerHTML = sorted
    .slice(state.page * perPage, (state.page + 1) * perPage)
    .map(
      (issue) =>
        `<tr><td data-label="Issue"><a class="issue-link" data-focus="issue-${issue.number}" href="${issue.url}" target="_blank" rel="noreferrer">${escape(issue.title)} <span>↗</span></a><small class="issue-id">#${issue.number} <span>· ${escape(issue.type)}</span></small></td><td data-label="Product area">${escape(names[issue.area] || issue.area)}</td><td data-label="Severity"><span class="severity-label"><i class="swatch ${issue.severity}"></i>${severityNames[issue.severity]}</span><small class="severity-source" title="${escape(issue.severityReason || "")}">${issue.severitySource === "estimated" ? "Estimated · title heuristic" : "Upstream label"}</small></td><td data-label="Status"><span class="status ${issue.status}">${statusNames[issue.status]}</span></td><td data-label="Fork pull requests">${issue.prs.length ? issue.prs.map((pr) => `<a class="pr-link" data-focus="pr-${issue.number}-${pr.number}" href="${pr.url}" target="_blank" rel="noreferrer" aria-label="Fork PR #${pr.number}: ${escape(pr.title)} — ${pr.state}">#${pr.number} ${escape(pr.title)} <small>· ${pr.state} ↗</small></a>`).join("") : `<span class="no-pr">${issue.status === "progress" ? "PR pending" : "—"}</span>`}</td></tr>`,
    )
    .join("")
  $("#table-empty").hidden = rows.length > 0
  $("#page-label").textContent = rows.length
    ? `${fmt(state.page * perPage + 1)}–${fmt(Math.min((state.page + 1) * perPage, rows.length))} of ${issueCount(rows.length)}`
    : "0 issues"
  $("#previous").disabled = state.page === 0
  $("#next").disabled = state.page === last
  const filters = [
    ["selected", state.selected && groupName(state.selected)],
    ["area", state.area !== "all" && (names[state.area] || state.area)],
    ["severity", state.severity !== "all" && severityNames[state.severity]],
    ["status", state.status !== "all" && `${statusNames[state.status]} (list)`],
    ["pr", state.pr && "With fork PRs"],
    ["search", state.search && `Search: ${state.search}`],
  ].filter(([, label]) => label)
  const summaries = [$("#filter-summary"), $("#map-filters")]
  summaries.forEach((summary) => {
    summary.hidden = !filters.length
    summary.innerHTML = `<div class="chips">${filters.map(([key, label]) => `<button class="filter-chip" data-remove="${key}" data-focus="${summary.id}-${key}" aria-label="Remove ${escape(label)} filter">${escape(label)} ×</button>`).join("")}</div><button class="text-button" data-remove="all">Clear all ×</button>`
    summary.querySelectorAll("[data-remove]").forEach(
      (button) =>
        (button.onclick = () => {
          const key = button.dataset.remove
          if (key === "all") reset()
          else state[key] = defaults[key]
          state.page = 0
          render()
          $(summary.id === "map-filters" ? "#group" : "#search").focus({ preventScroll: true })
        }),
    )
  })
  $("#coverage").textContent =
    `${fmt(state.data.upstreamOpen)} open upstream issues covered · anomalyco/opencode → sohan-demo-org/opencode`
  saveView()
  if (focusedBubble) focusBubble()
  if (restore) document.querySelector(`[data-focus="${CSS.escape(restore)}"]`)?.focus({ preventScroll: true })
}

function renderChart(issues) {
  const groups = new Map()
  issues.forEach((issue) => {
    const key = state.group === "severity" ? issue.severity : `${issue.area}:${issue.severity}`
    if (!groups.has(key)) groups.set(key, { key, area: issue.area, severity: issue.severity, count: 0, estimated: 0 })
    groups.get(key).count++
    groups.get(key).estimated += Number(issue.severitySource === "estimated")
  })
  const nodes = [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map((group) => ({ ...group, r: Math.sqrt(group.count) }))
  const chart = $("#chart")
  chart.replaceChildren()
  $("#tooltip").hidden = true
  $("#chart-empty").hidden = nodes.length > 0
  $("#group-count").textContent = `(${nodes.length})`
  $("#group-list").innerHTML = nodes
    .map(
      (node) =>
        `<button class="group-item" data-focus="directory-${escape(node.key)}" data-key="${escape(node.key)}"><i class="swatch ${node.severity}"></i><span>${escape(groupName(node))}<small>${fmt(node.estimated)} estimated · ${fmt(node.count - node.estimated)} upstream-labelled</small></span><strong>${fmt(node.count)}</strong></button>`,
    )
    .join("")
  $("#group-list")
    .querySelectorAll("button")
    .forEach(
      (button) =>
        (button.onclick = () => {
          chooseGroup(groups.get(button.dataset.key))
          $("#view-issues").focus()
        }),
    )
  if (!nodes.length) return
  d3.packSiblings(nodes)
  const wide = window.innerWidth > 800
  chart.setAttribute("viewBox", wide ? "0 0 1000 440" : "0 0 1000 610")
  // Anchor the largest group beside the rest to use a shared screen's width.
  // Every radius still uses the same square-root scale.
  if (wide && nodes.length > 2) {
    const rest = nodes.slice(1)
    d3.packSiblings(rest)
    const enclosure = d3.packEnclose(rest)
    nodes[0].x = 0
    nodes[0].y = 0
    rest.forEach((node) => {
      node.x += nodes[0].r + enclosure.r + 6 - enclosure.x
      node.y -= enclosure.y
    })
  }
  const bounds = {
    left: Math.min(...nodes.map((node) => node.x - node.r)),
    right: Math.max(...nodes.map((node) => node.x + node.r)),
    top: Math.min(...nodes.map((node) => node.y - node.r)),
    bottom: Math.max(...nodes.map((node) => node.y + node.r)),
  }
  const scale = Math.min(930 / (bounds.right - bounds.left), (wide ? 390 : 550) / (bounds.bottom - bounds.top))
  const svg = (tag, attrs, text) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag)
    Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value))
    if (text !== undefined) element.textContent = text
    return element
  }
  nodes.forEach((node) => {
    const r = node.r * scale
    const miniature = state.group === "severity" && r < 24
    const textScale = Math.max(1, 0.9 / Math.min(chart.clientWidth / 1000, chart.clientHeight / (wide ? 440 : 610)))
    const g = svg("g", {
      class: `bubble ${node.severity}${state.selected && groupName(state.selected) === groupName(node) ? " chosen" : ""}`,
      transform: miniature
        ? `translate(750,${(wide ? 350 : 510) + nodes.filter((entry) => entry.r * scale < 24).indexOf(node) * 42})`
        : `translate(${500 + (node.x - (bounds.right + bounds.left) / 2) * scale},${(wide ? 220 : 305) + (node.y - (bounds.bottom + bounds.top) / 2) * scale})`,
      tabindex: node.key === (nodes.some((entry) => entry.key === bubbleKey) ? bubbleKey : nodes[0].key) ? "0" : "-1",
      role: "button",
      "data-key": node.key,
      "aria-pressed": Boolean(state.selected && groupName(state.selected) === groupName(node)),
      "aria-label": `${groupName(node)}: ${issueCount(node.count)}. ${node.estimated} estimated, ${node.count - node.estimated} upstream-labelled. Select to inspect.`,
    })
    const target = Math.max(r + 4, 12 / Math.min(chart.clientWidth / 1000, chart.clientHeight / (wide ? 440 : 610)))
    g.append(
      svg("circle", { r, class: "bubble-fill" }),
      svg("circle", { r: target, class: "bubble-ring" }),
      svg("circle", { r: target, class: "bubble-target" }),
    )
    if (miniature) {
      g.append(svg("line", { x1: 0, x2: 18 * textScale, stroke: "var(--text-muted)", "stroke-width": 1 }))
      g.append(
        svg(
          "text",
          {
            class: "bubble-name",
            x: 24 * textScale,
            y: 5 * textScale,
            "font-size": 16 * textScale,
            style: "fill:var(--text);text-anchor:start",
          },
          `${severityNames[node.severity]} · ${fmt(node.count)}`,
        ),
      )
    } else if (r > 24 || state.group === "severity") {
      g.append(
        svg(
          "text",
          {
            class: "bubble-count",
            y: r > 42 ? -8 * textScale : Math.min(5 * textScale, r * 0.25),
            "font-size": Math.min(
              (r > 110 ? 48 : r > 56 ? 30 : 19) * textScale,
              r * (r > 42 ? 0.65 : 0.85),
              (r * 1.4) / (fmt(node.count).length * 0.6),
            ),
            style: r < 24 ? "fill:var(--text)" : "",
          },
          fmt(node.count),
        ),
      )
      const label =
        state.group === "severity"
          ? severityNames[node.severity]
          : (r > 110 ? names[node.area] : shortNames[node.area]) || node.area
      const fontSize = Math.min(
        (state.group === "severity" || r > 110 ? 19 : 15) * textScale,
        (r * 1.7) / (label.length * 0.55),
      )
      const screenScale = Math.min(chart.clientWidth / 1000, chart.clientHeight / (wide ? 440 : 610))
      if ((r > 42 && fontSize * screenScale >= 10.5) || state.group === "severity")
        g.append(
          svg(
            "text",
            {
              class: "bubble-name",
              y: Math.min(18 * textScale, r * 0.6),
              "font-size": fontSize,
              style: "",
            },
            label,
          ),
        )
      if (r > 85 && state.group !== "severity")
        g.append(
          svg(
            "text",
            { class: "bubble-caption", y: 42 * textScale, "font-size": 12 * textScale },
            `${severityNames[node.severity]} · ${node.estimated ? "includes estimates" : "upstream label"}`,
          ),
        )
    }
    const choose = () => chooseGroup(node)
    g.addEventListener("click", choose)
    g.addEventListener("keydown", (event) => {
      if (["Enter", " "].includes(event.key)) {
        event.preventDefault()
        choose()
      }
      if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault()
        const index = nodes.indexOf(node)
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? nodes.length - 1
              : (index + (["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1) + nodes.length) % nodes.length
        bubbleKey = nodes[next].key
        chart
          .querySelectorAll(".bubble")
          .forEach((bubble) => bubble.setAttribute("tabindex", bubble.dataset.key === bubbleKey ? "0" : "-1"))
        focusBubble()
      }
    })
    const showTip = (event) => {
      const tip = $("#tooltip"),
        box = $(".chart-wrap").getBoundingClientRect()
      tip.hidden = false
      tip.textContent = `${groupName(node)} · ${issueCount(node.count)} · ${fmt(node.estimated)} estimated / ${fmt(node.count - node.estimated)} upstream-labelled`
      const bounds = g.getBoundingClientRect()
      tip.style.left = `${Math.min(Math.max(8, (event.clientX ?? bounds.left) - box.left + 12), Math.max(8, box.width - tip.offsetWidth - 8))}px`
      tip.style.top = `${Math.max(4, (event.clientY ?? bounds.top) - box.top - tip.offsetHeight - 10)}px`
    }
    g.addEventListener("pointermove", showTip)
    g.addEventListener("focus", (event) => {
      bubbleKey = node.key
      chart.querySelectorAll(".bubble").forEach((bubble) => bubble.setAttribute("tabindex", bubble === g ? "0" : "-1"))
      showTip(event)
    })
    g.addEventListener("blur", () => {
      $("#tooltip").hidden = true
    })
    g.addEventListener("pointerleave", () => {
      $("#tooltip").hidden = true
    })
    chart.append(g)
  })
}

function resetSelection() {
  state.selected = null
  state.page = 0
}
function reset() {
  Object.assign(state, { ...defaults, group: state.group })
  $("#search").value = ""
  $("#area-filter").value = "all"
  $("#status-filter").value = "all"
  $("#pr-only").checked = false
}
document.querySelectorAll(".reset").forEach(
  (button) =>
    (button.onclick = () => {
      reset()
      render()
    }),
)
$("#search").oninput = (event) => {
  state.search = event.target.value
  state.page = 0
  render()
}
$("#area-filter").onchange = (event) => {
  state.severity = state.selected?.severity || state.severity
  state.area = event.target.value
  resetSelection()
  render()
}
$("#status-filter").onchange = (event) => {
  state.status = event.target.value
  state.page = 0
  render()
}
$("#severity-filter").onchange = (event) => {
  state.area = state.selected && state.group === "area" ? state.selected.area : state.area
  state.severity = event.target.value
  resetSelection()
  render()
}
$("#pr-only").onchange = (event) => {
  state.pr = event.target.checked
  state.page = 0
  render()
}
$("#group").onchange = (event) => {
  state.group = event.target.value
  resetSelection()
  render()
}
$("#clear-selection").onclick = () => {
  resetSelection()
  render()
  focusBubble()
}
$("#view-issues").onclick = explore
$("#back-map").onclick = () => {
  const url = new URL(location.href)
  url.hash = "map"
  history.pushState(history.state, "", url)
  $("#map").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })
  focusBubble()
}
$("#previous").onclick = () => {
  state.page--
  render()
}
$("#next").onclick = () => {
  state.page++
  render()
}
document.querySelectorAll("[data-quick]").forEach(
  (button) =>
    (button.onclick = () => {
      reset()
      state.status = button.dataset.quick
      $("#status-filter").value = state.status
      render()
    }),
)
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    $("#tooltip").hidden = true
    if (state.selected) {
      event.preventDefault()
      resetSelection()
      render()
      focusBubble()
    }
    $("#tooltip").hidden = true
  }
  if (event.key === "/" && !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault()
    $("#search").focus()
  }
})
$("#export").onclick = () => {
  const rows = selected(filtered()).map((issue) => [
    issue.number,
    issue.title,
    names[issue.area] || issue.area,
    severityNames[issue.severity],
    issue.severitySource,
    issue.severityReason,
    statusNames[issue.status],
    issue.url,
    issue.prs.map((pr) => pr.url).join(" "),
  ])
  const csv = [
    ["Issue", "Title", "Area", "Severity", "Severity source", "Severity reasoning", "Status", "URL", "Fork PRs"],
    ...rows,
  ]
    .map((row) =>
      row
        .map(
          (value) =>
            `"${String(value)
              .replace(/^[=+@-]/, "'$&")
              .replace(/"/g, '""')}"`,
        )
        .join(","),
    )
    .join("\r\n")
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = "opencode-issues.csv"
  link.click()
  URL.revokeObjectURL(url)
}
async function load() {
  let received = false
  await fetch("/api/issues")
    .then(async (response) => {
      const data = await response.json()
      if (!response.ok)
        throw new Error(
          data.error ||
            "Fetching the first complete GitHub snapshot. No data is available yet; retrying automatically.",
        )
      received = true
      const changed = state.data?.updated !== data.updated
      state.data = data
      $("#notice").hidden = !data.error
      $("#notice").textContent = data.error || ""
      const stale = Date.now() - new Date(data.updated).getTime() > 15 * 60 * 1000
      $("#sync-label").textContent = data.error || stale ? "Snapshot needs refresh" : "GitHub connected"
      $("#sync-dot").classList.toggle("stale", Boolean(data.error || stale))
      $("#updated").textContent =
        `Synced ${new Date(data.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · every 5 min`
      if (changed) {
        $("#area-filter").innerHTML =
          '<option value="all">All areas</option>' +
          [...new Set(data.issues.map((issue) => issue.area))]
            .sort((a, b) => (names[a] || a).localeCompare(names[b] || b))
            .map((area) => `<option value="${escape(area)}">${escape(names[area] || area)}</option>`)
            .join("")
        $("#area-filter").value = state.area
        render()
      }
    })
    .catch((error) => {
      $("#notice").hidden = false
      const connection = !received && error instanceof TypeError
      $("#notice").textContent = received
        ? "Issue data loaded, but the view could not render. Try Reload to rebuild the view."
        : connection
          ? `${navigator.onLine ? "Cannot reach the app server" : "Your browser is offline"}. ${state.data ? "The visible data is a stale snapshot, not live counts." : "No snapshot has loaded in this browser yet."} Reconnect or use Reload; retrying automatically.`
          : error.message
      $("#sync-label").textContent = received
        ? "Display unavailable"
        : connection
          ? state.data
            ? "Connection lost · stale snapshot"
            : "App connection unavailable"
          : "First snapshot unavailable"
      $("#sync-dot").classList.add("stale")
    })
}
$("#reload").onclick = load
void load()
setInterval(load, 60_000)
window.addEventListener("resize", () => {
  if (state.data) renderChart(filtered(false))
})
window.addEventListener("popstate", () => {
  Object.assign(state, readView())
  render()
  if (location.hash === "#issues") {
    $("#issues-title").focus({ preventScroll: true })
    $("#issues").scrollIntoView({ behavior: "instant" })
  } else {
    $("#map").scrollIntoView({ behavior: "instant" })
    focusBubble()
  }
})
window.addEventListener("pageshow", () =>
  requestAnimationFrame(() => {
    Object.assign(state, readView())
    render()
  }),
)
