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
const state = {
  data: null,
  search: "",
  area: "all",
  severity: "all",
  status: "all",
  pr: false,
  group: "area",
  selected: null,
  page: 0,
  ...history.state?.opencode,
}
const perPage = 20

function filtered() {
  return state.data.issues.filter(
    (issue) =>
      (state.area === "all" || issue.area === state.area) &&
      (state.severity === "all" || issue.severity === state.severity) &&
      (state.status === "all" || issue.status === state.status) &&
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
  $("#search").value = state.search
  $("#area-filter").value = state.area
  $("#status-filter").value = state.status
  $("#pr-only").checked = state.pr
  $("#group").value = state.group
  const issues = filtered()
  const rows = selected(issues)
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
        `<button class="legend-item ${state.severity === key ? "active" : ""}" data-severity="${key}" aria-pressed="${state.severity === key}"><i class="swatch ${key}"></i>${label}<span>${fmt(all.filter((issue) => issue.severity === key).length)}</span></button>`,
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
  $("#selection-name").textContent = state.selected ? groupName(state.selected) : "All issues"
  $("#selection-copy").textContent = state.selected
    ? "A closer look at this slice of the backlog."
    : "Select a circle to explore a product area and its severity."
  $("#selection-count").textContent = fmt(rows.length)
  $("#clear-selection").hidden = !state.selected
  $("#selection-stats").innerHTML = Object.entries(statusNames)
    .map(
      ([key, name]) =>
        `<button data-status="${key}"><span>${name}</span><strong>${fmt(rows.filter((issue) => issue.status === key).length)}</strong></button>`,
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
          $("#issues").scrollIntoView({ behavior: "smooth" })
        }),
    )
  const active = all.filter((issue) => issue.status === "progress")
  $("#flight-count").textContent = active.length
  $("#active-fixes").innerHTML =
    active
      .slice(0, 2)
      .map(
        (issue) =>
          `<button class="active-fix" data-number="${issue.number}"><span class="fix-symbol">↗</span><span><span class="fix-title">${escape(issue.title)}</span><small>#${issue.number} <span>· ${issue.prs.some((pr) => pr.state === "open") ? "Pull request open" : "Work started · PR pending"}</span></small></span></button>`,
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
          $("#issues").scrollIntoView({ behavior: "smooth" })
        }),
    )
  $(".all-fixes")?.addEventListener("click", () => {
    reset()
    state.status = "progress"
    $("#status-filter").value = "progress"
    render()
    $("#issues").scrollIntoView({ behavior: "smooth" })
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
        `<tr><td><a class="issue-link" href="${issue.url}" target="_blank" rel="noreferrer">${escape(issue.title)} <span>↗</span></a><small class="issue-id">#${issue.number} <span>· ${escape(issue.type)}</span></small></td><td>${escape(names[issue.area] || issue.area)}</td><td><span class="severity-label"><i class="swatch ${issue.severity}"></i>${severityNames[issue.severity]}</span></td><td><span class="status ${issue.status}">${statusNames[issue.status]}</span></td><td>${issue.prs.length ? issue.prs.map((pr) => `<a class="pr-link" href="${pr.url}" target="_blank" rel="noreferrer" title="${escape(pr.title)}">↗ #${pr.number} <small>${pr.state}</small></a>`).join("") : `<span class="no-pr">${issue.status === "progress" ? "PR pending" : "—"}</span>`}</td></tr>`,
    )
    .join("")
  $("#table-empty").hidden = rows.length > 0
  $("#page-label").textContent = rows.length
    ? `${fmt(state.page * perPage + 1)}–${fmt(Math.min((state.page + 1) * perPage, rows.length))} of ${fmt(rows.length)} issues`
    : "0 issues"
  $("#previous").disabled = state.page === 0
  $("#next").disabled = state.page === last
  const filters = [
    state.selected && groupName(state.selected),
    state.area !== "all" && (names[state.area] || state.area),
    state.severity !== "all" && severityNames[state.severity],
    state.status !== "all" && statusNames[state.status],
    state.pr && "With fork PRs",
    state.search && `Search: ${state.search}`,
  ].filter(Boolean)
  $("#filter-summary").hidden = !filters.length
  $("#filter-summary").innerHTML =
    `${escape(filters.join(" / "))} <button class="text-button" id="clear-filters">Clear all ×</button>`
  $("#clear-filters")?.addEventListener("click", () => {
    reset()
    render()
  })
  $("#coverage").textContent =
    `${fmt(state.data.upstreamOpen)} open upstream issues covered · anomalyco/opencode → sohan-demo-org/opencode`
  // Keep the view on its history entry so returning from GitHub restores the
  // same selection and rows, not just the browser-restored native form inputs.
  history.replaceState(
    {
      ...history.state,
      opencode: {
        search: state.search,
        area: state.area,
        severity: state.severity,
        status: state.status,
        pr: state.pr,
        group: state.group,
        selected: state.selected,
        page: state.page,
      },
    },
    "",
  )
}

function renderChart(issues) {
  const groups = new Map()
  issues.forEach((issue) => {
    const key = state.group === "severity" ? issue.severity : `${issue.area}:${issue.severity}`
    if (!groups.has(key)) groups.set(key, { key, area: issue.area, severity: issue.severity, count: 0 })
    groups.get(key).count++
  })
  const nodes = [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map((group) => ({ ...group, r: Math.sqrt(group.count) }))
  const chart = $("#chart")
  chart.replaceChildren()
  $("#tooltip").hidden = true
  $("#chart-empty").hidden = nodes.length > 0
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
    const g = svg("g", {
      class: `bubble ${node.severity}${state.selected && groupName(state.selected) === groupName(node) ? " chosen" : ""}`,
      transform: `translate(${500 + (node.x - (bounds.right + bounds.left) / 2) * scale},${(wide ? 220 : 305) + (node.y - (bounds.bottom + bounds.top) / 2) * scale})`,
      tabindex: "0",
      role: "button",
      "aria-pressed": Boolean(state.selected && groupName(state.selected) === groupName(node)),
      "aria-label": `${groupName(node)}: ${node.count} issues. Select to inspect.`,
    })
    g.append(
      svg("title", {}, `${groupName(node)} · ${fmt(node.count)} issues`),
      svg("circle", { r: Math.max(2, r - 2) }),
    )
    if (r > 24) {
      g.append(
        svg(
          "text",
          { class: "bubble-count", y: r > 56 ? -7 : -1, "font-size": r > 110 ? 48 : r > 56 ? 30 : 19 },
          fmt(node.count),
        ),
      )
      const label = state.group === "severity" ? severityNames[node.severity] : names[node.area] || node.area
      if (r > 46) g.append(svg("text", { class: "bubble-name", y: 18, "font-size": r > 110 ? 19 : 13 }, label))
      if (r > 85 && state.group !== "severity")
        g.append(
          svg("text", { class: "bubble-caption", y: 42, "font-size": 12 }, `${severityNames[node.severity]} severity`),
        )
    }
    const choose = () => {
      state.selected = { area: node.area, severity: node.severity }
      state.page = 0
      render()
      $(".bubble.chosen")?.focus({ preventScroll: true })
    }
    g.addEventListener("click", choose)
    g.addEventListener("keydown", (event) => {
      if (["Enter", " "].includes(event.key)) {
        event.preventDefault()
        choose()
      }
    })
    g.addEventListener("pointermove", (event) => {
      const tip = $("#tooltip"),
        box = $(".chart-wrap").getBoundingClientRect()
      tip.hidden = false
      tip.textContent = `${groupName(node)} · ${fmt(node.count)} issues · Click to explore`
      tip.style.left = `${Math.min(Math.max(8, event.clientX - box.left + 12), Math.max(8, box.width - tip.offsetWidth - 8))}px`
      tip.style.top = `${Math.max(4, event.clientY - box.top - 48)}px`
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
  Object.assign(state, { search: "", area: "all", severity: "all", status: "all", pr: false, selected: null, page: 0 })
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
  resetSelection()
  render()
}
$("#area-filter").onchange = (event) => {
  state.area = event.target.value
  resetSelection()
  render()
}
$("#status-filter").onchange = (event) => {
  state.status = event.target.value
  state.page = 0
  render()
}
$("#pr-only").onchange = (event) => {
  state.pr = event.target.checked
  resetSelection()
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
}
$("#view-issues").onclick = () => $("#issues").scrollIntoView({ behavior: "smooth" })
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
    statusNames[issue.status],
    issue.url,
    issue.prs.map((pr) => pr.url).join(" "),
  ])
  const csv = [["Issue", "Title", "Area", "Severity", "Status", "URL", "Fork PRs"], ...rows]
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
  await fetch("/api/issues")
    .then(async (response) => {
      const data = await response.json()
      if (!response.ok)
        throw new Error(
          data.error ||
            "Syncing all GitHub pages. The first load can take a minute; this page will update automatically.",
        )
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
      $("#notice").textContent = error.message
      $("#sync-label").textContent = "Waiting for GitHub"
      $("#sync-dot").classList.add("stale")
    })
}
$("#reload").onclick = load
void load()
setInterval(load, 60_000)
window.addEventListener("resize", () => {
  if (state.data) renderChart(filtered())
})
window.addEventListener("pageshow", () => requestAnimationFrame(() => render()))
