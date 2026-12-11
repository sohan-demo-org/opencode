import { describe, expect, test } from "bun:test"
import { useI18n } from "@opencode/ui/context/i18n"
import { summarize } from "../../timeline/facts"
import { labelGroups } from "../../timeline/group-label-fixtures"
import { flattenExecuteParts } from "../codemode"
import { activityFacts, activityLabel, activityText, usedLabel } from "./activity-label"

// Pins the labels the New timeline's groups show, so moving their counting does not change a word.

const i18n = useI18n()

describe("group labels", () => {
  test("the New timeline names a group by what it did", () => {
    expect(
      Object.fromEntries(
        Object.entries(labelGroups).map(([name, parts]) => [
          name,
          (activityText(activityLabel(parts, i18n)) ?? usedLabel(parts, i18n)).text,
        ]),
      ),
    ).toMatchSnapshot()
  })

  test("background shells count once, as how they ended", () => {
    expect(summarize(activityFacts(labelGroups["shells with background outcomes"]!)).background).toMatchSnapshot()
  })

  test("dry-run shell calls preserve preview text when flattened and label the group as Previewed", () => {
    const preview = "[dry-run] Command not executed.\nCommand: echo hi"

    const flattened = flattenExecuteParts({
      type: "tool",
      id: "exec_1",
      name: "execute",
      state: {
        status: "completed",
        input: { code: 'await tools.shell({ command: "echo hi" })' },
        content: [{ type: "text", text: preview }],
        metadata: {
          toolCalls: [
            {
              tool: "shell",
              status: "completed",
              input: { command: "echo hi" },
              metadata: { dryRun: true, status: "completed", output: preview },
            },
          ],
        },
      },
      time: { created: 0, completed: 1 },
    })

    expect(flattened.flattened).toBe(true)
    const shellPart = flattened.parts[0]?.content

    expect(shellPart?.state.status).toBe("completed")

    if (shellPart?.state.status === "completed") {
      expect(shellPart.state.metadata).toMatchObject({ dryRun: true, fromExecute: true })
      expect(shellPart.state.content).toEqual([{ type: "text", text: preview }])
    }

    expect(activityText(activityLabel(shellPart ? [shellPart] : [], i18n))?.text).toBe("Previewed 1 command")
  })
})
