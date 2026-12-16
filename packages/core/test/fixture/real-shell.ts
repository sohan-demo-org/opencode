import { statSync } from "node:fs"
import path from "node:path"
import { ShellSelect } from "../../src/shell/select.js"

export function realShell(shell: string) {
  if (process.platform !== "win32" || shell !== "bash") return Bun.which(shell)

  const git = Bun.which("git")
  const roots = [
    git && path.resolve(git, "../../.."),
    ...[process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].map(
      (directory) => directory && path.join(directory, "Git"),
    ),
  ]
  return (
    ShellSelect.gitbash() ??
    roots
      .filter((directory): directory is string => Boolean(directory))
      .map((directory) => path.join(directory, "bin", "bash.exe"))
      .find((executable) => statSync(executable, { throwIfNoEntry: false })?.isFile()) ??
    Bun.which(shell, {
      PATH: (process.env.PATH ?? "")
        .split(path.delimiter)
        .filter((directory) => !/^(system32|syswow64|sysnative|windowsapps)$/i.test(path.basename(directory)))
        .join(path.delimiter),
    })
  )
}
