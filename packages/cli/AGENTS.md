# CLI and TUI development guide

- Use `@opencode/client` and the location-scoped data in `packages/tui/src/context/data.tsx`.
- Preserve established TUI behavior unless the task intentionally changes it.
- CLI listeners that start a private standalone server must enforce any configured public-facing authentication separately. The standalone server's generated password only protects the private connection.
