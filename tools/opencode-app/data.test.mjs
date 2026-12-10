import { test } from "node:test"
import assert from "node:assert/strict"
import { normalize, references, estimateSeverity } from "./data.mjs"

const issue = (number, labels = [], state = "open") => ({
  number,
  title: `Issue ${number}`,
  state,
  updated_at: "2026-12-10T00:00:00Z",
  labels: labels.map((name) => ({ name })),
})
const pr = (number, body, state = "open", merged_at = null) => ({
  number,
  title: "Fix upstream issue",
  body,
  state,
  merged_at,
})

test("links qualified upstream references, deduplicates, and ignores fork-local numbers", () => {
  assert.deepEqual(
    references(
      "Fix #55 and anomalyco/opencode#42; https://github.com/anomalyco/opencode/issues/42; https://github.com/anomalyco/opencode/issues/43#issuecomment-1; https://github.com/other/opencode/issues/90",
    ),
    [42, 43],
  )
})
test("all open issues survive, even without labels; areas never double count", () => {
  const labelled = issue(2, ["area/web", "area/core", "severity:low", "severity:high"])
  const result = normalize([issue(1), labelled, labelled], [])
  assert.equal(result.length, 2)
  assert.equal(result[0].area, "uncategorized")
  assert.equal(result[0].severity, "medium")
  assert.equal(result[0].severitySource, "estimated")
  assert.equal(result[1].area, "core")
  assert.equal(result[1].severity, "high")
  assert.equal(result[1].severitySource, "upstream")
})
test("severity estimates explain their provenance and never override an upstream label", () => {
  assert.equal(estimateSeverity("Undo deletes ignored files").severity, "critical")
  assert.equal(estimateSeverity("App crashes at startup").severity, "high")
  assert.equal(estimateSeverity("Docs spelling correction").severity, "low")
  assert.match(estimateSeverity("Unexpected behavior").severityReason, /impact not established/)
  const result = normalize([{ ...issue(1, ["severity:low"]), title: "App crashes at startup" }], [])[0]
  assert.equal(result.severity, "low")
  assert.equal(result.severitySource, "upstream")
})
test("active work and open PRs are in progress, closed unmerged PRs never mean fixed", () => {
  const result = normalize(
    [issue(1), issue(2), issue(3)],
    [pr(10, "anomalyco/opencode#2"), pr(11, "anomalyco/opencode#3", "closed")],
    [1],
  )
  assert.deepEqual(
    result.map((entry) => entry.status),
    ["progress", "progress", "open"],
  )
  assert.equal(result[1].prs[0].url, "https://github.com/sohan-demo-org/opencode/pull/10")
})
test("a merged fork fix wins over active work; historical linked fixes remain discoverable", () => {
  const result = normalize(
    [issue(1), issue(2, [], "closed"), issue(3, [], "closed")],
    [pr(20, "anomalyco/opencode#1 and anomalyco/opencode#2", "closed", "2026-12-10T00:00:00Z")],
    [1],
  )
  assert.deepEqual(
    result.map((entry) => entry.status),
    ["fixed", "fixed"],
  )
  assert.deepEqual(
    result.map((entry) => entry.number),
    [1, 2],
  )
})
test("pull requests in the upstream issue endpoint are not counted as issues", () => {
  assert.equal(normalize([issue(1), { ...issue(2), pull_request: {} }], []).length, 1)
})
