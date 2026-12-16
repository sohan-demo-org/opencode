import { expect, test } from "bun:test"
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import pkg from "../../../package.json"

test("live launchers pass service credentials in the child environment and forward arguments and exit status", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencode-dev-live-"))
  try {
    const bin = path.join(root, process.platform === "win32" ? "opencode.cmd" : "opencode")
    await Bun.write(
      bin,
      process.platform === "win32"
        ? '@echo off\r\nif "%2"=="get" (echo fixture-password) else (echo http://127.0.0.1:1234)\r\n'
        : '#!/bin/sh\nif [ "$2" = get ]; then echo fixture-password; else echo http://127.0.0.1:1234; fi\n',
    )
    if (process.platform !== "win32") await chmod(bin, 0o755)
    await Bun.write(
      path.join(root, "package.json"),
      JSON.stringify({
        scripts: {
          "dev:live": pkg.scripts["dev:live"].replace("script/", ""),
          "dev:vite:live": pkg.scripts["dev:vite:live"].replace("script/", ""),
          dev: "bun child.ts dev",
          "dev:vite": "bun child.ts dev:vite",
        },
      }),
    )
    await copyFile(path.join(import.meta.dir, "../../../script/dev-live.ts"), path.join(root, "dev-live.ts"))
    await Bun.write(
      path.join(root, "child.ts"),
      `console.log(JSON.stringify({
        args: Bun.argv.slice(2),
        channel: process.env.OPENCODE_TUI_CHANNEL,
        receivedPassword: process.env.OPENCODE_PASSWORD === "fixture-password",
      }))
      process.exitCode = 23`,
    )

    for (const script of ["dev", "dev:vite"]) {
      const result = Bun.spawnSync([process.execPath, "run", `${script}:live`, "project with spaces", "--flag"], {
        cwd: root,
        env: { ...process.env, PATH: [root, path.dirname(process.execPath), process.env.PATH].join(path.delimiter) },
      })
      expect(result.exitCode).toBe(23)
      expect(JSON.parse(result.stdout.toString())).toEqual({
        args: [script, "project with spaces", "--flag", "--server", "http://127.0.0.1:1234"],
        channel: "dev",
        receivedPassword: true,
      })
      expect(result.stderr.toString()).not.toContain("fixture-password")
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
