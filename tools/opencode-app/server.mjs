import { createServer } from "node:http"
import { readFile, writeFile, mkdir, rename } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { normalize, references, estimateSeverity } from "./data.mjs"

const run = promisify(execFile)
const root = new URL("./", import.meta.url)
const cache = new URL("data/snapshot.json", root)
const active = (process.env.ACTIVE_ISSUES || "").split(",").filter(Boolean).map(Number)
const snapshot = { data: null, refreshing: false, error: null }
await mkdir(new URL("data/", root), { recursive: true })
await readFile(cache, "utf8")
  .then((data) => {
    snapshot.data = JSON.parse(data)
    // Upgrade a prior complete cache without waiting for a full GitHub fetch.
    snapshot.data.issues = snapshot.data.issues.map((issue) =>
      issue.severitySource
        ? issue
        : {
            ...issue,
            ...(issue.severity === "untriaged"
              ? estimateSeverity(issue.title, issue.type)
              : { severitySource: "upstream", severityReason: `Upstream severity:${issue.severity} label` }),
          },
    )
  })
  .catch(() => {})

async function github(path, paginate = false) {
  const result = await run("gh", ["api", ...(paginate ? ["--paginate", "--slurp"] : []), path], {
    maxBuffer: 100 * 1024 * 1024,
    timeout: 180_000,
  })
  return JSON.parse(result.stdout)
}

async function refresh() {
  if (snapshot.refreshing) return
  snapshot.refreshing = true
  await Promise.all([
    github("repos/anomalyco/opencode/issues?state=open&per_page=100", true),
    github("repos/sohan-demo-org/opencode/pulls?state=all&per_page=100", true),
  ])
    .then(async ([pages, pulls]) => {
      const issues = pages.flat().filter((issue) => !issue.pull_request)
      const prs = pulls.flat()
      const missing = [...new Set(prs.flatMap((pr) => references(`${pr.title}\n${pr.body || ""}`)))].filter(
        (number) => !issues.some((issue) => issue.number === number),
      )
      // Include resolved issues only when a fork PR actually references them.
      for (const number of missing) issues.push(await github(`repos/anomalyco/opencode/issues/${number}`))
      const data = {
        updated: new Date().toISOString(),
        upstreamOpen: pages.flat().filter((issue) => !issue.pull_request).length,
        issues: normalize(issues, prs, active),
      }
      await writeFile(new URL("data/snapshot.next.json", root), JSON.stringify(data))
      await rename(new URL("data/snapshot.next.json", root), cache)
      snapshot.data = data
      snapshot.error = null
      console.log(`Synced ${data.issues.length} issues and ${prs.length} fork PRs`)
    })
    .catch(() => {
      snapshot.error = snapshot.data
        ? "GitHub sync failed. Showing the last complete snapshot; retrying automatically."
        : "GitHub sync failed before the first complete snapshot. No issue data is available yet; retrying automatically."
      console.error(snapshot.error)
    })
    .finally(() => {
      snapshot.refreshing = false
    })
}

const files = {
  "/": ["public/index.html", "text/html"],
  "/app.js": ["public/app.js", "text/javascript"],
  "/style.css": ["public/style.css", "text/css"],
  "/icon.svg": ["public/icon.svg", "image/svg+xml"],
  "/icon-192.png": ["public/icon-192.png", "image/png"],
  "/icon-512.png": ["public/icon-512.png", "image/png"],
  "/manifest.webmanifest": ["public/manifest.webmanifest", "application/manifest+json"],
  "/hierarchy.js": ["node_modules/d3-hierarchy/dist/d3-hierarchy.min.js", "text/javascript"],
}
createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("Cache-Control", "no-cache")
  if (path === "/api/issues") {
    res.writeHead(snapshot.data ? 200 : 503, { "Content-Type": "application/json" })
    return res.end(JSON.stringify({ ...snapshot.data, refreshing: snapshot.refreshing, error: snapshot.error }))
  }
  const file = files[path]
  if (!file) {
    res.writeHead(404)
    return res.end("Not found")
  }
  await readFile(new URL(file[0], root))
    .then((data) => {
      res.writeHead(200, { "Content-Type": file[1] })
      res.end(data)
    })
    .catch(() => {
      res.writeHead(404)
      res.end("Not found")
    })
}).listen(Number(process.env.PORT || 3100), "0.0.0.0", () =>
  console.log(`OpenCode app listening on ${process.env.PORT || 3100}`),
)
void refresh()
setInterval(refresh, 5 * 60 * 1000)
