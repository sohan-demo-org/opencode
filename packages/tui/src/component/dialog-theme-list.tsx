import * as fuzzysort from "fuzzysort"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "../ui/dialog-select"
import { useThemes } from "../context/theme"
import { useDialog } from "../ui/dialog"
import { createMemo, createSignal, onCleanup } from "solid-js"
import { FavoriteMarker } from "./model-options"

/** `onClose` returns to the caller, e.g. Settings, instead of closing every dialog. */
export function DialogThemeList(props: { onClose?: () => void }) {
  const themes = useThemes()
  const [query, setQuery] = createSignal("")
  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const names = Object.keys(themes.all()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    const favoriteSet = new Set(themes.favorites())
    const needle = query().trim()

    if (needle) {
      return fuzzysort.go(needle, names).map((result) => ({
        title: result.target,
        value: result.target,
        footer: favoriteSet.has(result.target) ? <FavoriteMarker /> : undefined,
      }))
    }

    const pinned = names.filter((name) => favoriteSet.has(name))
    const remaining = names.filter((name) => !favoriteSet.has(name))

    if (pinned.length === 0) {
      return names.map((value) => ({
        title: value,
        value,
      }))
    }

    return [
      ...pinned.map((value) => ({
        title: value,
        value,
        category: "Favorites",
        footer: <FavoriteMarker />,
      })),
      ...remaining.map((value) => ({
        title: value,
        value,
        category: "Themes",
      })),
    ]
  })
  const dialog = useDialog()
  let confirmed = false
  let ref: DialogSelectRef<string>
  const initial = themes.selected

  onCleanup(() => {
    if (!confirmed) themes.set(initial)
  })

  return (
    <DialogSelect
      title="Themes"
      searchInTitle
      titlePlaceholder="Search themes"
      options={options()}
      flat={true}
      skipFilter={true}
      preserveSelection
      current={initial}
      onCancel={props.onClose}
      onMove={(opt) => {
        themes.set(opt.value)
      }}
      onSelect={(opt) => {
        themes.set(opt.value)
        confirmed = true
        if (props.onClose) return props.onClose()
        dialog.clear()
      }}
      actions={[
        {
          command: "theme.dialog.favorite",
          title: (option) => (option && themes.isFavorite(option.value) ? "unfavorite" : "favorite"),
          onTrigger: (option) => {
            themes.toggleFavorite(option.value)
          },
        },
      ]}
      ref={(r) => {
        ref = r
      }}
      onFilter={(next) => {
        setQuery(next)
        if (next.length === 0) {
          themes.set(initial)
          return
        }

        const first = ref.filtered[0]
        if (first) themes.set(first.value)
      }}
    />
  )
}
