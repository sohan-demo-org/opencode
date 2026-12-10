export const severities = ["critical", "high", "medium", "low", "untriaged"]

// Triage hints, not confirmed impact. Upstream labels always override these.
export function estimateSeverity(title, type = "") {
  const rules = [
    [
      "critical",
      /data loss|data corruption|corrupt(?:s|ed|ing)? (?:data|database)|auth(?:orization|entication)? bypass|bypass(?:ed|es)? .*polic|leak(?:s|ed|ing)? .*secret|remote code execution|\b(?:wipe|wipes|wiped)\b|delet(?:es|ed|ing) .*files|discards .*changes/i,
      "Possible security exposure or data loss",
    ],
    [
      "high",
      /crash|\bhang(?:s|ing)?\b|freez|infinite loop|out of memory|unusable|cannot (?:start|launch|connect|login)|can.t (?:start|launch|connect|login)|unable to (?:start|launch|connect|login)|fails? to (?:start|launch)|won.t (?:start|launch)|100% (?:cpu|memory)|deadlock/i,
      "Possible blocked core flow or runtime failure",
    ],
    [
      "low",
      /\b(?:docs?|documentation|typo|spelling|cosmetic|alignment|icon|colour|color|font|padding|spacing|feature request|enhancement)\b/i,
      "Documentation, presentation, or enhancement wording",
    ],
  ]
  const match = rules.find(([, pattern]) => pattern.test(title))
  return {
    severity: match?.[0] || (type === "feature" || type === "enhancement" ? "low" : "medium"),
    severitySource: "estimated",
    severityReason:
      match?.[2] ||
      (type === "feature" || type === "enhancement"
        ? "Enhancement label"
        : "Default triage estimate; impact not established by title"),
  }
}

// Only qualified upstream references count: bare #123 refers to the fork.
export function references(text = "") {
  return [
    ...new Set(
      [...text.matchAll(/(?:https:\/\/github\.com\/anomalyco\/opencode\/issues\/|\banomalyco\/opencode#)(\d+)\b/g)].map(
        (match) => Number(match[1]),
      ),
    ),
  ]
}

export function normalize(raw, prs, active = []) {
  const links = new Map()
  prs.forEach((pr) =>
    references(`${pr.title}\n${pr.body || ""}`).forEach((number) => {
      if (!links.has(number)) links.set(number, [])
      links.get(number).push({
        number: pr.number,
        title: pr.title,
        state: pr.merged_at ? "merged" : pr.state,
        url: `https://github.com/sohan-demo-org/opencode/pull/${pr.number}`,
      })
    }),
  )
  return [...new Map(raw.filter((issue) => !issue.pull_request).map((issue) => [issue.number, issue])).values()]
    .map((issue) => {
      const labels = issue.labels.map((label) => label.name)
      const pulls = links.get(issue.number) || []
      const severity = severities.find(
        (severity) => severity !== "untriaged" && labels.includes(`severity:${severity}`),
      )
      const type = labels.find((label) => label.startsWith("type/"))?.slice(5) || "unclassified"
      return {
        number: issue.number,
        title: issue.title,
        url: `https://github.com/anomalyco/opencode/issues/${issue.number}`,
        state: issue.state,
        updated: issue.updated_at,
        area:
          labels
            .filter((label) => label.startsWith("area/"))
            .sort()[0]
            ?.slice(5) || "uncategorized",
        ...(severity
          ? { severity, severitySource: "upstream", severityReason: `Upstream severity:${severity} label` }
          : estimateSeverity(issue.title, type)),
        type,
        status: pulls.some((pr) => pr.state === "merged")
          ? "fixed"
          : pulls.some((pr) => pr.state === "open") || active.includes(issue.number)
            ? "progress"
            : "open",
        prs: pulls,
      }
    })
    .filter((issue) => issue.state === "open" || issue.prs.some((pr) => pr.state === "merged" || pr.state === "open"))
}
