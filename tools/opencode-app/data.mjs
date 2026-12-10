export const severities = ["critical", "high", "medium", "low", "untriaged"]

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
      links
        .get(number)
        .push({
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
        severity: severities.find((severity) => labels.includes(`severity:${severity}`)) || "untriaged",
        type: labels.find((label) => label.startsWith("type/"))?.slice(5) || "unclassified",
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
