import { $ } from "bun"

const [script, ...args] = Bun.argv.slice(2)
if (script !== "dev" && script !== "dev:vite") throw new Error("Expected dev or dev:vite")

const password = await service(["get", "password"])
const server = await service(["status"])
const child = Bun.spawn([process.execPath, "run", script, ...args, "--server", server], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: { ...process.env, OPENCODE_TUI_CHANNEL: "dev", OPENCODE_PASSWORD: password },
})
process.exitCode = await child.exited

async function service(args: string[]) {
  const result = await $`opencode service ${args}`.quiet().nothrow()
  if (result.exitCode !== 0) {
    process.stderr.write(result.stderr)
    process.exit(result.exitCode)
  }
  return result.text().replace(/[\r\n]+$/, "")
}
