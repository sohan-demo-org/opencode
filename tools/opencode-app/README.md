# OpenCode app

A standalone maintainer dashboard, separate from the shipped OpenCode clients. It includes every open upstream issue, packs severity or area/severity groups into proportional bubbles, and links fixes from the fork. Missing severity labels get explicitly marked estimates. The explorer supports shareable URLs, search, composable filters, pagination and CSV export.

## Run

Requires Node 22+ and an authenticated GitHub CLI (`gh auth status`) with read access to both repositories. Credentials stay server-side; there is no GitHub token in the browser.

```sh
npm ci --prefix tools/opencode-app
npm run build --prefix tools/opencode-app
PORT=3100 ACTIVE_ISSUES=32825,64632,54026,52333,56288 npm start --prefix tools/opencode-app
```

`ACTIVE_ISSUES` is an optional comma-separated list of maintainer-declared active upstream issues, used before their PRs exist. Merged PRs take precedence. Remove abandoned work from this setting and restart the server.

The production server serves the static frontend and API on the same port. It fetches **all pages**, excluding pull requests from the upstream issues endpoint. A complete, atomically written snapshot is cached in ignored `data/snapshot.json` and refreshed every five minutes. A failed refresh preserves the last complete snapshot and displays a warning. The first load can take a minute. The browser checks for a new snapshot every minute.

## Definitions

- **Open:** an open upstream issue with no declared work or open/merged fork PR.
- **In progress:** an open fork PR or an issue in `ACTIVE_ISSUES`.
- **Fixed in fork:** at least one merged fork PR, even when upstream remains open.
- Closed upstream issues remain in the dashboard only if an open or merged fork PR references them. Closing an unmerged PR is not a fix.
- PR titles/descriptions must explicitly reference `anomalyco/opencode#123` or `https://github.com/anomalyco/opencode/issues/123`. Bare issue numbers refer to the fork and are ignored.
- Highest explicit severity wins. Missing severity receives an **Estimated** triage hint based on the issue title (and feature/enhancement type label). Possible data loss, corruption or security exposure → Critical; crashes, hangs and blocked startup → High; documentation, cosmetic and enhancement wording → Low; other titles → Medium by default, with impact explicitly unverified. These estimates are not confirmed impact and never override upstream severity labels. Their provenance and reasoning are included in the API, table and CSV; aggregate estimated/upstream counts appear in the legend note, tooltips and group directory.
- For multiple areas, the first alphabetically is used so totals are disjoint.

The filled circle's area is exactly proportional to its issue count (no minimum visual radius or subtractive gap). Transparent targets are at least 24px across, with a separate contrasting focus ring. Positions have no ranking meaning. Product area is the shared-screen default, with severity colouring and a fully labelled group directory for tiny groups. Severity grouping offers an overview, with separate labelled callouts for tiny groups. Arrow keys/Home/End move within the map's single tab stop, Enter/Space select, and Escape/Clear return to the originating circle.

Search, area, severity and PR controls filter the map. Selecting a circle narrows the detail panel and explorer without changing the map. **Status only filters the issue list**: comparative group totals and circle sizes remain stable. Fixes in this view follow the selected slice, not global totals. Each filter has a removable chip above the map and list. URL query parameters retain the full view on reload, shared links and browser Back/Forward; Explore and Back to map move focus and respect reduced-motion preferences. At narrow widths or browser zoom, table rows reflow into cards instead of horizontal panning.

## Verification

```sh
npm test --prefix tools/opencode-app
npm run build --prefix tools/opencode-app
```

No feature flag is needed: this explicitly launched standalone tool does not change any shipped OpenCode client or server. The app uses OpenCode's neutral surfaces and blue tokens from `packages/ui/src/styles/tokens/{theme,colors}.css`. Severity uses an ordered blue scale, with untriaged in grey-blue, and text labels rather than colour alone.
