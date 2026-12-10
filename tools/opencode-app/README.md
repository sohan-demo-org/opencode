# OpenCode app

A standalone maintainer dashboard, separate from the shipped OpenCode clients. It includes every open upstream issue, packs area/severity groups into proportional bubbles, and links fixes from the fork. Unlabelled issues are explicitly untriaged. The explorer supports search, filters, pagination and CSV export.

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
- Highest explicit severity wins. Missing severity is **Untriaged**, not low. For multiple areas, the first alphabetically is used so totals are disjoint.

The circle's area is proportional to its issue count. Each circle is one area × severity, or one severity in the alternative grouping. A two-pixel visual gap separates adjacent circles; positions have no ranking meaning. Global controls filter the map; selecting a circle filters the detail panel and explorer.

## Verification

```sh
npm test --prefix tools/opencode-app
npm run build --prefix tools/opencode-app
```

No feature flag is needed: this explicitly launched standalone tool does not change any shipped OpenCode client or server. The app uses OpenCode's neutral surfaces and blue tokens from `packages/ui/src/styles/tokens/{theme,colors}.css`. Severity uses an ordered blue scale, with untriaged in grey-blue, and text labels rather than colour alone.
