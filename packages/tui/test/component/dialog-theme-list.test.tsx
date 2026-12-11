/** @jsxImportSource @opentui/solid */
import { InputRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import path from "node:path"
import { onCleanup } from "solid-js"
import { DialogThemeList } from "../../src/component/dialog-theme-list"
import { ConfigProvider, type Info } from "../../src/config"
import { Keymap } from "../../src/context/keymap"
import { StorageProvider, useStorage, type Storage } from "../../src/context/storage"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

async function renderThemeDialog(input: { state: string; home: string; width?: number; height?: number }) {
  const info: Info = {}
  const service = {
    get: async () => info,
    update: async (update: (draft: Info) => void) => {
      update(info)
      return info
    },
  }
  let storage: Storage | undefined
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: input.state, home: input.home }}>
        <ConfigProvider config={createTuiResolvedConfig(info)} service={service}>
          <StorageProvider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <Keymap.Provider>
                <ToastProvider>
                  <DialogProvider>
                    <Modal
                      onStorage={(value) => {
                        storage = value
                      }}
                    />
                  </DialogProvider>
                </ToastProvider>
              </Keymap.Provider>
            </ThemeProvider>
          </StorageProvider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: input.width ?? 100, height: input.height ?? 30, kittyKeyboard: true },
  )
  await app.renderOnce()
  await app.waitFor(() => app.renderer.currentFocusedRenderable instanceof InputRenderable)
  return {
    app,
    get storage() {
      if (!storage) throw new Error("Storage not initialized")
      return storage
    },
  }
}

function Modal(props: { onStorage: (storage: Storage) => void }) {
  props.onStorage(useStorage())
  onCleanup(Keymap.use().mode.push("modal"))
  return <DialogThemeList />
}

test.each([100, 44])("stars and unstars a theme with ctrl+f and pins favorites to the top (width=%i)", async (width) => {
  await using dir = await tmpdir()
  const state = path.join(dir.path, "state")
  const home = path.join(dir.path, "home")
  const { app, storage } = await renderThemeDialog({ state, home, width })
  try {
    const initial = app.captureCharFrame()
    expect(initial).not.toContain("Favorites")
    expect(initial).toContain("favorite")

    // Filter to a theme near the middle/end of the alphabet, star it, then clear the filter.
    await app.mockInput.typeText("nord")
    await app.renderOnce()
    app.mockInput.pressKey("f", { ctrl: true })
    await app.renderOnce()

    const whileFiltered = app.captureCharFrame()
    expect(whileFiltered).toContain("nord")
    expect(whileFiltered).toContain("*")
    expect(whileFiltered).toContain("unfavorite")

    // Clear the search query so the full list is visible with Favorites pinned at the top.
    for (let i = 0; i < 4; i++) app.mockInput.pressBackspace()
    await app.renderOnce()

    const pinnedFrame = app.captureCharFrame()
    expect(pinnedFrame).toContain("Favorites")
    expect(pinnedFrame).toContain("Themes")
    expect(pinnedFrame.indexOf("Favorites")).toBeLessThan(pinnedFrame.indexOf("nord"))
    expect(pinnedFrame.indexOf("nord")).toBeLessThan(pinnedFrame.indexOf("Themes"))

    // Move to the pinned theme and unstar it.
    app.mockInput.pressKey("home")
    await app.renderOnce()
    app.mockInput.pressKey("f", { ctrl: true })
    await app.renderOnce()

    const unpinnedFrame = app.captureCharFrame()
    expect(unpinnedFrame).not.toContain("Favorites")
    expect(unpinnedFrame).not.toContain("unfavorite")
    await storage.flush()
  } finally {
    app.renderer.destroy()
  }
})

test("persists starred themes across restarts", async () => {
  await using dir = await tmpdir()
  const state = path.join(dir.path, "state")
  const home = path.join(dir.path, "home")

  // First run: star dracula and nord.
  const first = await renderThemeDialog({ state, home })
  try {
    await first.app.mockInput.typeText("dracula")
    await first.app.renderOnce()
    first.app.mockInput.pressKey("f", { ctrl: true })
    await first.app.renderOnce()

    for (let i = 0; i < 7; i++) first.app.mockInput.pressBackspace()
    await first.app.mockInput.typeText("nord")
    await first.app.renderOnce()
    first.app.mockInput.pressKey("f", { ctrl: true })
    await first.app.renderOnce()

    await first.storage.flush()
  } finally {
    first.app.renderer.destroy()
  }

  const persisted = await Bun.file(path.join(state, "test", "tui", "theme-favorites.json")).json()
  expect(persisted.favorites).toContain("dracula")
  expect(persisted.favorites).toContain("nord")

  // Second run (simulated restart): both themes remain pinned at the top under Favorites.
  const second = await renderThemeDialog({ state, home })
  try {
    const frame = second.app.captureCharFrame()
    expect(frame).toContain("Favorites")
    expect(frame).toContain("Themes")
    expect(frame.indexOf("Favorites")).toBeLessThan(frame.indexOf("dracula"))
    expect(frame.indexOf("dracula")).toBeLessThan(frame.indexOf("nord"))
    expect(frame.indexOf("nord")).toBeLessThan(frame.indexOf("Themes"))
  } finally {
    second.app.renderer.destroy()
  }
})

test("typing f filters by theme name only and does not match Favorites category", async () => {
  await using dir = await tmpdir()
  const state = path.join(dir.path, "state")
  const home = path.join(dir.path, "home")
  const { app, storage } = await renderThemeDialog({ state, home })
  try {
    // Pin nord (which has no 'f' in its name), then clear and search for 'f'.
    await app.mockInput.typeText("nord")
    await app.renderOnce()
    app.mockInput.pressKey("f", { ctrl: true })
    await app.renderOnce()
    for (let i = 0; i < 4; i++) app.mockInput.pressBackspace()
    await app.renderOnce()

    await app.mockInput.typeText("f")
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("flexoki")
    expect(frame).not.toContain("nord")
    expect(frame).not.toContain("unfavorite")

    // Unpinning while filtered keeps the same theme highlighted and previewed.
    app.mockInput.pressBackspace()
    await app.mockInput.typeText("nord")
    await app.renderOnce()
    app.mockInput.pressKey("f", { ctrl: true })
    await app.renderOnce()
    const afterUnpin = app.captureCharFrame()
    expect(afterUnpin).toContain("nord")
    expect(afterUnpin).not.toContain("unfavorite")
    await storage.flush()
  } finally {
    app.renderer.destroy()
  }
})
