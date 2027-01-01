import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from "@ant-design/icons"
import { useQuery } from "@tanstack/react-query"
import { Button, Checkbox, Col, ConfigProvider, Form, Grid, Input, InputNumber, Select, Slider, Typography } from "antd"
import { createContext, useContext, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { BLADE_COAST_EXCLUDED_KINGDOMS, COLUMN_KINDS, KINGDOM_IDS, LocaleCode, MAIN_CASTLE, MAIN_CASTLE_AREA_TYPES, OVERSEER_SERVICES, SKIP_MINUTES, TOOL_ROLES, type AccountCastle, type BladeCoastSetup, type BladeCoastTool, type BladeCoastUnit, type BuildPlan, type BuildPlanCastle, type BuildPlanRow, type BuildingChoice, type CastleRef, type GameItem, type GameItemKind, type ItemCatalog, type ItemSource, type PluginCatalogEntry, type PluginOptionDef, type RowColumn, type RowValue, type SkipTypes } from "@gge/contracts"
import { palette } from "@gge/ui"
import { orpc } from "../api.ts"
import { EMPTY_SETUP, missingPicks, unitOptions } from "../blade-coast.ts"
import { addCamp, addCastle, addRow, buildingOptions, castleOfPart, countOf, isCampPart, offeredTo, requirementOf, unplannedCastles } from "../build-plan.ts"
import { castleKey, castleOptions, toCastle } from "../castle-options.ts"
import { itemBlock, itemCode, itemLabel, itemOptionFilter, itemOptionLabel, itemSearchText } from "../item-names.ts"
import { rowsComplete, type SummaryWords } from "../panel-model.ts"
import { previewKey as previewKeyOf } from "../previews/keys.ts"
import { ArmyModeField, WavesField } from "./ArmyFields.tsx"
import { CommanderMapField } from "./CommanderMapField.tsx"
import { DiscordChannelInput } from "./DiscordChannelInput.tsx"

const KIND: Record<ItemCatalog, GameItemKind> = { banners: "banner", tools: "tool", troops: "troop", supportTools: "supportTool" }

export type ItemOption = { value: number; label: string; search?: string; text?: string; code?: number; disabled?: boolean; reason?: string }

/** antd names option -1 as the active one when no option can be (a search that matches nothing, or only greyed items), an id no element has. */
function ComboboxInput({ "aria-activedescendant": active, ...props }: ComponentProps<"input">) {
    return <input {...props} aria-activedescendant={active?.endsWith("_list_-1") ? undefined : active} />
}

/** antd's own placements, plus a sideways shift: a list wider than its select, in a row near either edge, stays on the screen. */
const onScreen = (points: [string, string], offsetY: number) =>
    ({ points, offset: [0, offsetY], overflow: { adjustX: true, adjustY: true, shiftX: true, shiftY: true }, htmlRegion: "visible" as const, dynamicInset: true })

/**
 * An item select's search, over each option's label: name, level, "#403" and "403". Its list may grow wider than a
 * narrow select, up to the screen less its margins, so an item's name, reason and code fit. The width is a number,
 * since `false` would also turn off the list's virtual scrolling and draw every one of hundreds of troops.
 */
export const itemSearch = {
    showSearch: { filterOption: itemOptionFilter },
    components: { input: ComboboxInput },
    popupMatchSelectWidth: 448,
    styles: { popup: { root: { maxWidth: "calc(100vw - 32px)" } } },
    builtinPlacements: {
        bottomLeft: onScreen(["tl", "bl"], 4),
        bottomRight: onScreen(["tr", "br"], 4),
        topLeft: onScreen(["bl", "tl"], -4),
        topRight: onScreen(["br", "tr"], -4),
    },
    // antd's empty list is a listbox with no options, which fails axe; with none, a search that matches nothing closes the list.
    notFoundContent: null,
}

/** The typed search is the picker's own state, so it can be cleared: with no empty list to close, antd would leave a search that matched nothing in the box like a chosen value. */
export const itemSearchHandlers = (setSearch: (text: string) => void) => ({
    onSearch: setSearch,
    onBlur: () => setSearch(""),
    onSelect: () => setSearch(""),
    onKeyDown: (event: Pick<KeyboardEvent, "key">) => { if (event.key === "Escape") setSearch("") },
})

export function useItemSearch() {
    const [searchValue, setSearchValue] = useState("")
    return { ...itemSearch, searchValue, ...itemSearchHandlers(setSearchValue) }
}

export const renderItemOption = (option: { data: ItemOption }) => option.data.code === undefined
    ? option.data.label
    : (
        <span style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", columnGap: 12, whiteSpace: "normal", overflowWrap: "anywhere" }}>
            <span>{option.data.text}</span>
            {option.data.reason && <span style={{ marginInlineStart: "auto", fontSize: 13, color: palette.muted }}>{option.data.reason}</span>}
            <span aria-hidden style={{ color: palette.muted, fontVariantNumeric: "tabular-nums" }}>{itemCode(option.data.code)}</span>
        </span>
    )

export function useGameItems(kinds: GameItemKind[], source?: ItemSource) {
    const { t, i18n } = useTranslation("client")
    const locale = LocaleCode.catch("en").parse(i18n.resolvedLanguage)
    const all = useQuery({ ...orpc.catalog.gameItems.queryOptions({ input: { kinds, locale } }), staleTime: Infinity }).data ?? []
    // A picker that orders the item offers only its latest version; one that picks from stock offers every version a castle may hold.
    const offered = source ? all.filter(item => !item.supersededBy) : all
    // Levels of one item share its name in the game's strings, so the level tells them apart, and the variant tells apart what still shares both.
    const nameOf = (item: GameItem) => itemLabel(item.localName, item, t)
    const optionOf = (item: GameItem): ItemOption => {
        const label = itemOptionLabel(nameOf(item), item.id)
        const block = itemBlock(item, source)
        const reason = block && t(`plugins.item.blocked.${block}`)
        // The label is the option's accessible name and a saved item's text in its field, so a greyed item's carries its reason.
        return { value: item.id, label: reason ? `${label}, ${reason}` : label, search: itemSearchText(label, item.name), text: nameOf(item), code: item.id, ...reason && { disabled: true, reason } }
    }
    return { offered, nameOf, optionOf, byId: new Map(all.map(item => [item.id, item])) }
}

export function useKingdomName() {
    const { t } = useTranslation("client")
    return (kingdom: number) => t(`plugins.kingdom.${kingdom}`, { defaultValue: t("plugins.kingdom.other", { id: kingdom }) })
}

/** One castle of the account, by kingdom and id. A picked castle the account no longer lists shows as nothing picked. */
export function CastleSelect({ castles, value, onChange, placeholder, ...aria }: {
    castles: AccountCastle[]; value?: CastleRef | null; onChange?: (v: CastleRef | null) => void; placeholder?: string; "aria-label"?: string; id?: string; style?: CSSProperties
}) {
    const { t } = useTranslation("client")
    const options = castleOptions(castles, t, useKingdomName())
    const chosen = new Map(options.flatMap(o => "options" in o ? o.options : [o]).map(o => [o.value, o.chosen]))
    const found = value && (value.id === MAIN_CASTLE
        ? castles.find(c => c.kingdom === value.kingdom && MAIN_CASTLE_AREA_TYPES.includes(c.type))
        : castles.find(c => c.kingdom === value.kingdom && c.id === value.id))
    return <Select {...aria} allowClear showSearch={{ optionFilterProp: "search" }} disabled={!castles.length} options={options} value={found ? castleKey(found) : undefined}
        labelRender={({ value: key }) => <span title={chosen.get(String(key))} style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{chosen.get(String(key))}</span>} placeholder={placeholder}
        status={value && castles.length && !found ? "warning" : undefined} onChange={(key?: string) => onChange?.(key ? toCastle(key) : null)} />
}

/** A number as a slider with its exact value in a field beside it. */
function SliderNumber({ value, onChange, min, max, step, suffix, label, id, disabled }: {
    value?: number | null; onChange?: (v: number | null) => void; min: number; max: number; step?: number; suffix?: string; label: string; id?: string; disabled?: boolean
}) {
    return (
        <div className="gge-slider-number">
            <Slider min={min} max={max} step={step ?? 1} value={value ?? min} onChange={onChange} disabled={disabled} tooltip={{ open: false }} ariaLabelForHandle={label} />
            <InputNumber id={id} min={min} max={max} step={step} value={value} onChange={onChange} suffix={suffix} disabled={disabled} />
        </div>
    )
}

/**
 * On a page with a plugin for each kingdom or each event: copies one option's value to the page's other plugins. A
 * Select marked `copyToAll` offers it. `each` is what a plugin of the page stands for, which the button names.
 */
export const CopyToAll = createContext<{ copy: (key: string, value: unknown) => void; each: "kingdoms" | "events" } | undefined>(undefined)

function CopyToAllButton({ optionKey, label }: { optionKey: string; label: string }) {
    const { t } = useTranslation("client")
    const all = useContext(CopyToAll)
    const form = Form.useFormInstance()
    if (!all) return null
    return <Button size="small" style={{ marginTop: 6 }} onClick={() => all.copy(optionKey, form.getFieldValue(["options", optionKey]))}>{t(all.each === "events" ? "plugins.copyToAllEvents" : "plugins.copyToAll", { label })}</Button>
}

/**
 * Items in the order the plugin tries them. Each row moves with its arrow buttons or Alt+Up/Down while focused,
 * and a polite live region says where it went.
 */
function OrderedList({ catalog, value = [], onChange, id }: { catalog: ItemCatalog; value?: number[]; onChange?: (v: number[]) => void; id?: string }) {
    const { t } = useTranslation("client")
    const { offered, nameOf, optionOf, byId } = useGameItems([KIND[catalog]])
    const [said, say] = useState("")
    const search = useItemSearch()
    const rows = useRef(new Map<number, HTMLLIElement>())
    const name = (itemId: number) => { const item = byId.get(itemId); return item ? itemOptionLabel(nameOf(item), itemId) : t("plugins.list.unknownItem", { id: itemId }) }

    function move(from: number, to: number, focus: "up" | "down" | "row") {
        if (to < 0 || to >= value.length)
            return
        const next = [...value]
        const [moved] = next.splice(from, 1)
        next.splice(to, 0, moved!)
        onChange?.(next)
        say(t("plugins.list.moved", { name: name(moved!), position: to + 1, count: next.length }))
        requestAnimationFrame(() => {
            const row = rows.current.get(moved!)
            const button = focus === "row" ? null : row?.querySelector<HTMLButtonElement>(`[data-move="${focus}"]:not([disabled])`)
            ;(button ?? row)?.focus()
        })
    }
    const onKey = (index: number) => (event: KeyboardEvent) => {
        if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown"))
            return
        event.preventDefault()
        move(index, event.key === "ArrowUp" ? index - 1 : index + 1, "row")
    }
    const remove = (index: number) => {
        say(t("plugins.list.removed", { name: name(value[index]!) }))
        onChange?.(value.filter((_, i) => i !== index))
    }
    const bonus = (itemId: number) => byId.get(itemId)?.fameBonus
    const addable = offered.filter(item => !value.includes(item.id))

    return (
        <div id={id} className="gge-ordered-list">
            {value.length === 0
                ? <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>{t("plugins.list.empty")}</Typography.Paragraph>
                : <ol style={{ listStyle: "none", padding: 0, margin: "0 0 8px" }}>
                    {value.map((itemId, index) => (
                        <li key={itemId} ref={el => { if (el) rows.current.set(itemId, el); else rows.current.delete(itemId) }}
                            tabIndex={0} onKeyDown={onKey(index)} aria-label={`${index + 1}. ${name(itemId)}`}
                            style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, padding: "0 4px 0 10px", borderBottom: `1px solid ${palette.rule}` }}>
                            <span aria-hidden style={{ width: 22, color: palette.muted, fontVariantNumeric: "tabular-nums" }}>{index + 1}</span>
                            <span style={{ flex: 1 }}>{byId.has(itemId) ? nameOf(byId.get(itemId)!) : name(itemId)}</span>
                            {byId.has(itemId) ? <span aria-hidden style={{ color: palette.muted, fontVariantNumeric: "tabular-nums" }}>{itemCode(itemId)}</span> : null}
                            {bonus(itemId) ? <span style={{ color: palette.muted, fontVariantNumeric: "tabular-nums" }}>{t("plugins.list.bonus", { value: bonus(itemId) })}</span> : null}
                            <Button type="text" data-move="up" icon={<ArrowUpOutlined />} disabled={index === 0} onClick={() => move(index, index - 1, "up")}
                                aria-label={t("plugins.list.moveUp", { name: name(itemId) })} style={{ minWidth: 44, height: 44 }} />
                            <Button type="text" data-move="down" icon={<ArrowDownOutlined />} disabled={index === value.length - 1} onClick={() => move(index, index + 1, "down")}
                                aria-label={t("plugins.list.moveDown", { name: name(itemId) })} style={{ minWidth: 44, height: 44 }} />
                            <Button type="text" icon={<DeleteOutlined />} onClick={() => remove(index)}
                                aria-label={t("plugins.list.remove", { name: name(itemId) })} style={{ minWidth: 44, height: 44 }} />
                        </li>
                    ))}
                </ol>}
            <Typography.Paragraph type="secondary" style={{ fontSize: 13, marginBottom: 8 }}>{t("plugins.list.hint")}</Typography.Paragraph>
            <Select {...search} value={null} aria-label={t("plugins.list.add")} placeholder={t("plugins.list.add")}
                suffixIcon={<PlusOutlined />} style={{ width: "100%" }} disabled={!addable.length}
                options={addable.map(optionOf)} optionRender={renderItemOption}
                onChange={(itemId: number) => {
                    onChange?.([...value, itemId])
                    say(t("plugins.list.added", { name: name(itemId), position: value.length + 1 }))
                }} />
            <span role="status" aria-live="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>{said}</span>
        </div>
    )
}

const emptyRow = (columns: RowColumn[]) => Object.fromEntries(columns.flatMap(c => c.type === "number" && c.default !== undefined ? [[c.key, c.default]]
    : c.type === "choice" ? [[c.key, 0]] : []))


/** A saved item the plugin can no longer order stays, greyed with its reason and the field marked, until the player picks another. */
function ItemSelect({ kinds, source, value, onChange, label }: { kinds: GameItemKind[]; source?: ItemSource; value?: number; onChange: (v: number | undefined) => void; label: string }) {
    const { offered, optionOf, byId } = useGameItems(kinds, source)
    const search = useItemSearch()
    const saved = value === undefined ? undefined : byId.get(value)
    return <Select {...search}aria-label={label} value={value} onChange={onChange} style={{ width: "100%" }} optionRender={renderItemOption}
        status={saved && itemBlock(saved, source) ? "warning" : undefined} options={offered.map(optionOf)} />
}

function KingdomSelect({ value, onChange, label, exclude = [] }: { value?: number; onChange: (v: number | undefined) => void; label: string; exclude?: readonly number[] }) {
    const kingdomName = useKingdomName()
    return <Select aria-label={label} value={value} onChange={onChange} style={{ width: "100%" }}
        options={KINGDOM_IDS.filter(kingdom => !exclude.includes(kingdom)).map(kingdom => ({ value: kingdom, label: kingdomName(kingdom) }))} />
}

/**
 * More columns than this don't fit a card at 1440 px as one line, so each row of such a table becomes a box whose
 * fields, each under its own name, wrap onto as many lines as the card needs.
 */
const MAX_TABLE_COLUMNS = 6

/**
 * A table the player adds rows to: per castle, kingdom, tool or troop, with numbers and choices. The rows of an
 * `ordered` one, which the plugin tries from the top, move with arrow buttons, and a polite live region says where.
 */
function Rows({ columns, castles, scope, ordered = false, value = [], onChange, id }: { columns: RowColumn[]; castles: AccountCastle[]; scope: string; ordered?: boolean; value?: RowValue[]; onChange?: (v: RowValue[]) => void; id?: string }) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    /** A plugin may name a column in its own words with `<plugin>.<option>.<column>.column`. */
    const header = (c: RowColumn) => tb(`${scope}.${c.key}.column`, { defaultValue: tb(c.key, { defaultValue: c.key }) })
    const set = (index: number, key: string, cell: RowValue[string] | null | undefined) =>
        onChange?.(value.map((row, i) => {
            if (i !== index)
                return row
            const next = { ...row }
            if (cell === undefined || cell === null) delete next[key]
            else next[key] = cell
            return next
        }))
    const { componentDisabled: disabled } = ConfigProvider.useConfig()
    /** A number that a ticked box of its row stands in for. It keeps its value for when the box is unticked. */
    const replaced = (c: RowColumn, row: RowValue) => columns.some(other => other.type === "checkbox" && other.insteadOf === c.key && row[other.key] === true)
    const [said, say] = useState("")
    const body = useRef<HTMLDivElement>(null)
    /** A row by its first choice, such as the currency it pays with, or else by its number. */
    const nameOf = (row: RowValue, index: number) => {
        const column = columns.find(c => c.type === "choice")
        const choice = column?.selection[row[column.key] as number]
        return choice === undefined ? String(index + 1) : tb(choice, { defaultValue: choice })
    }
    function move(from: number, to: number, focus: "up" | "down") {
        const next = [...value]
        const [moved] = next.splice(from, 1)
        next.splice(to, 0, moved!)
        onChange?.(next)
        say(t("plugins.list.moved", { name: nameOf(moved!, from), position: to + 1, count: next.length }))
        requestAnimationFrame(() => {
            const row = body.current?.querySelector(`[data-row="${to}"]`)
            ;(row?.querySelector<HTMLButtonElement>(`[data-move="${focus}"]:not([disabled])`) ?? row?.querySelector<HTMLButtonElement>("[data-move]:not([disabled])"))?.focus()
        })
    }
    // On a phone an ordered table would scroll its arrow buttons out of sight and cut its choices short.
    const narrow = Grid.useBreakpoint().md === false && ordered
    const boxed = narrow || columns.length > MAX_TABLE_COLUMNS
    const template = boxed ? `repeat(auto-fill, minmax(${narrow ? 120 : 150}px, 1fr))`
        : `${columns.map(c => c.type === "checkbox" ? "minmax(56px, auto)" : c.type === "number" ? "minmax(96px, 0.6fr)" : "minmax(120px, 1fr)").join(" ")} ${ordered ? 132 : 44}px`
    const rowStyle: CSSProperties = boxed
        ? { display: "grid", gridTemplateColumns: template, gap: 8, alignItems: "end", padding: 12, border: `1px solid ${palette.rule}`, borderRadius: 8 }
        : { display: "grid", gridTemplateColumns: template, gap: 8, alignItems: "center" }
    const cellName = { color: palette.muted, fontSize: 13 }
    const words = (name: "empty" | "add") => tb(`${scope}.${name}`, { defaultValue: t(`plugins.rows.${name}`) })
    return (
        <div id={id} ref={body}>
            {value.length === 0
                ? <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>{words("empty")}</Typography.Paragraph>
                : <div style={{ display: "grid", gap: 8, marginBottom: 8, overflowX: boxed ? undefined : "auto" }}>
                    {!boxed && <div aria-hidden style={{ display: "grid", gridTemplateColumns: template, gap: 8, ...cellName }}>
                        {columns.map(c => <span key={c.key}>{header(c)}</span>)}
                        <span />
                    </div>}
                    {value.map((row, index) => (
                        <div key={index} data-row={index} style={rowStyle}>
                            {columns.map(c => {
                                const label = t("plugins.rows.cell", { column: header(c), row: index + 1 })
                                return (
                                    <div key={c.key} style={boxed ? { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 4, minWidth: 0, gridColumn: narrow && c.type === "choice" ? "1 / -1" : undefined } : undefined}>
                                        {boxed && <span aria-hidden style={cellName}>{header(c)}</span>}
                                        {c.type === "castle" ? <CastleSelect castles={castles} aria-label={label} style={boxed ? { width: "100%" } : undefined} value={row[c.key] as CastleRef | undefined} onChange={v => set(index, c.key, v)} />
                                            : c.type === "kingdom" ? <KingdomSelect label={label} value={row[c.key] as number | undefined} exclude={c.exclude} onChange={v => set(index, c.key, v)} />
                                            : c.type === "number" ? <InputNumber aria-label={label} min={c.min} max={c.max} precision={0} value={row[c.key] as number | undefined} style={{ width: "100%" }} disabled={disabled || replaced(c, row)}
                                                onChange={v => set(index, c.key, v ?? undefined)} />
                                            : c.type === "checkbox" ? <Checkbox aria-label={label} checked={row[c.key] === true} onChange={event => set(index, c.key, event.target.checked || undefined)} style={{ minHeight: 44, alignItems: "center" }} />
                                            : c.type === "choice" ? <Select aria-label={label} value={row[c.key] as number | undefined} style={{ width: "100%" }} onChange={v => set(index, c.key, v)}
                                                options={c.selection.map((choice, value) => ({ value, label: tb(choice, { defaultValue: choice }) }))} />
                                            : <ItemSelect kinds={COLUMN_KINDS[c.type]} source={c.source} label={label} value={row[c.key] as number | undefined} onChange={v => set(index, c.key, v)} />}
                                    </div>
                                )
                            })}
                            <div style={{ display: "flex", justifySelf: boxed ? "end" : undefined, gridColumn: narrow ? "1 / -1" : undefined }}>
                                {ordered && <>
                                    <Button type="text" data-move="up" icon={<ArrowUpOutlined />} disabled={index === 0} onClick={() => move(index, index - 1, "up")}
                                        aria-label={t("plugins.list.moveUp", { name: nameOf(row, index) })} style={{ minWidth: 44, height: 44 }} />
                                    <Button type="text" data-move="down" icon={<ArrowDownOutlined />} disabled={index === value.length - 1} onClick={() => move(index, index + 1, "down")}
                                        aria-label={t("plugins.list.moveDown", { name: nameOf(row, index) })} style={{ minWidth: 44, height: 44 }} />
                                </>}
                                <Button type="text" icon={<DeleteOutlined />} aria-label={t("plugins.rows.remove", { row: index + 1 })}
                                    style={{ minWidth: 44, height: 44 }} onClick={() => onChange?.(value.filter((_, i) => i !== index))} />
                            </div>
                        </div>
                    ))}
                </div>}
            <Button icon={<PlusOutlined />} onClick={() => onChange?.([...value, emptyRow(columns)])}>{words("add")}</Button>
            {ordered && <span role="status" aria-live="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>{said}</span>}
        </div>
    )
}

/** The time skips one plugin may spend: the ones the account's Skips settings allow, or its own pick. */
function SkipTypesField({ value = null, onChange, id, label }: { value?: SkipTypes; onChange?: (v: SkipTypes) => void; id?: string; label: string }) {
    const { t } = useTranslation("client")
    return (
        <div id={id} style={{ display: "grid", gap: 8 }}>
            <Checkbox checked={value === null} onChange={event => onChange?.(event.target.checked ? null : [...SKIP_MINUTES])}>{t("plugins.skips.follow")}</Checkbox>
            {value !== null && (
                <Checkbox.Group aria-label={label} value={value} onChange={picked => onChange?.(SKIP_MINUTES.filter(minutes => picked.includes(minutes)))}
                    options={SKIP_MINUTES.map(minutes => ({ value: minutes, label: t(`plugins.skips.minutes.${minutes}`) }))} />
            )}
        </div>
    )
}

/**
 * The Blade Coast plugin's setup: the castle that supplies the camp (never Berimond), the troop, and a tool for each
 * defence the islands have. A tool picked for one defence isn't offered for another. What is still missing is said
 * under the fields; a part-filled setup still saves.
 */
function BladeCoastSetupField({ troops, tools, castles, value, onChange, id }: {
    troops: BladeCoastUnit[]; tools: BladeCoastTool[]; castles: AccountCastle[]; value?: BladeCoastSetup | null; onChange?: (v: BladeCoastSetup) => void; id?: string
}) {
    const { t, i18n } = useTranslation("client")
    const { t: tg } = useTranslation("game")
    const setup = value ?? EMPTY_SETUP
    const set = (patch: Partial<BladeCoastSetup>) => onChange?.({ ...setup, ...patch })
    const words = {
        name: (unit: BladeCoastUnit) => tg(unit.nameKey, { defaultValue: unit.name }),
        level: (name: string, level: number) => t("plugins.bladeSetup.level", { name, level }),
        group: (group: string) => t(`plugins.bladeSetup.group.${group}`),
    }
    const typeOf = (choice: string | null) => choice?.split("#")[0]
    const missing = missingPicks(setup)
    const field = (key: string, label: string, control: ReactNode) => (
        <div key={key} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 4, minWidth: 0 }}>
            <label htmlFor={`${id}-${key}`} style={{ color: palette.muted, fontSize: 13 }}>{label}</label>
            {control}
        </div>
    )
    const unitSelect = (key: string, label: string, options: ReturnType<typeof unitOptions>, choice: string | null, pick: (v: string | null) => void) =>
        field(key, label, <Select id={`${id}-${key}`} allowClear showSearch={{ optionFilterProp: "label" }} options={options} value={choice ?? undefined}
            placeholder={t("plugins.bladeSetup.choose")} status={choice ? undefined : "warning"} onChange={(v?: string) => pick(v ?? null)} style={{ width: "100%" }} />)
    return (
        <div id={id} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 220px), 1fr))", gap: 12 }}>
            {field("castle", t("plugins.bladeSetup.castle"), (
                <CastleSelect id={`${id}-castle`} castles={castles.filter(c => !BLADE_COAST_EXCLUDED_KINGDOMS.includes(c.kingdom))} value={setup.castle}
                    placeholder={t("plugins.bladeSetup.choose")} onChange={castle => set({ castle })} style={{ width: "100%" }} />
            ))}
            {unitSelect("troop", t("plugins.bladeSetup.troop"), unitOptions(troops, words), setup.troop, troop => set({ troop }))}
            {TOOL_ROLES.map(role => {
                const elsewhere = new Set(TOOL_ROLES.filter(other => other !== role).flatMap(other => typeOf(setup.tools[other]) ?? []))
                return unitSelect(role, t(`plugins.bladeSetup.tool.${role}`), unitOptions(tools.filter(tool => tool.roles.includes(role)), words, elsewhere),
                    setup.tools[role], choice => set({ tools: { ...setup.tools, [role]: choice } }))
            })}
            {castles.length === 0 && <Typography.Text type="secondary" style={{ gridColumn: "1 / -1" }}>{t("plugins.castle.none")}</Typography.Text>}
            {missing.length > 0 && (
                <Typography.Text type="warning" role="status" style={{ gridColumn: "1 / -1" }}>
                    {t("plugins.bladeSetup.missing", { list: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(missing.map(part => t(`plugins.bladeSetup.part.${part}`))) })}
                </Typography.Text>
            )}
        </div>
    )
}

/**
 * The Build plugin's plan: a card for each castle with its two switches and a row for each building, its level and how
 * many. A castle and a building are added by picking them, so the plan never holds a half-filled row. A castle is
 * offered only the buildings of its kingdom and castle type, each once. Buildings are named by the game's own names.
 */
function BuildPlanField({ buildings, castles, value = [], onChange, id }: {
    buildings: BuildingChoice[]; castles: AccountCastle[]; value?: BuildPlan; onChange?: (v: BuildPlan) => void; id?: string
}) {
    const { t } = useTranslation("client")
    const { t: tg } = useTranslation("game")
    const kingdomName = useKingdomName()
    const byName = new Map(buildings.map(choice => [choice.name, choice]))
    const words = { name: (choice: BuildingChoice) => tg(choice.nameKey, { defaultValue: choice.label }), group: (category: string) => t(`plugins.buildPlan.category.${category}`) }
    const setPart = (index: number, patch: Partial<BuildPlanCastle>) => onChange?.(value.map((part, i) => i === index ? { ...part, ...patch } : part))
    const setRow = (index: number, at: number, patch: Partial<BuildPlanRow>) =>
        setPart(index, { rows: value[index]!.rows.map((row, j) => j === at ? { ...row, ...patch } : row) })
    const titleOf = (part: BuildPlanCastle) => {
        if (isCampPart(part.castle))
            return t("plugins.buildPlan.camp")
        const castle = castleOfPart(castles, part.castle)
        const option = castle && castleOptions([castle], t, kingdomName)[0]
        return option && !("options" in option)
            ? t("plugins.castle.chosen", { castle: option.label, kingdom: kingdomName(part.castle.kingdom) })
            : t("plugins.buildPlan.castleGone", { kingdom: kingdomName(part.castle.kingdom), id: part.castle.id })
    }
    const muted = { color: palette.muted, fontSize: 13 }
    return (
        <div id={id} style={{ display: "grid", gap: 12 }}>
            {value.length === 0 && <Typography.Text type="secondary">{t("plugins.buildPlan.empty")}</Typography.Text>}
            {value.map((part, index) => {
                const title = titleOf(part)
                const offered = offeredTo(buildings, part.castle.kingdom, castleOfPart(castles, part.castle))
                const planned = new Set(part.rows.map(row => row.building))
                return (
                    <section key={castleKey(part.castle)} aria-label={title} data-build-castle={castleKey(part.castle)}
                        style={{ display: "grid", gap: 8, border: `1px solid ${palette.rule}`, borderRadius: 8, padding: 12, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <Typography.Text strong style={{ flex: 1, minWidth: 0 }}>{title}</Typography.Text>
                            <Button type="text" icon={<DeleteOutlined />} aria-label={t("plugins.buildPlan.removeCastle", { castle: title })}
                                style={{ minWidth: 44, height: 44 }} onClick={() => onChange?.(value.filter((_, i) => i !== index))} />
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                            <Checkbox checked={part.useSkips} onChange={event => setPart(index, { useSkips: event.target.checked })}>{t("plugins.buildPlan.useSkips")}</Checkbox>
                            <Checkbox checked={part.buyExpansions} onChange={event => setPart(index, { buyExpansions: event.target.checked })}>{t("plugins.buildPlan.buyExpansions")}</Checkbox>
                            {isCampPart(part.castle) && <Checkbox checked={part.demolishMarket ?? false} onChange={event => setPart(index, { demolishMarket: event.target.checked })}>{t("plugins.buildPlan.demolishMarket")}</Checkbox>}
                        </div>
                        {part.rows.length === 0 && <Typography.Text type="secondary" style={muted}>{t("plugins.buildPlan.noRows")}</Typography.Text>}
                        {part.rows.map((row, at) => {
                            const choice = byName.get(row.building)
                            const name = choice ? words.name(choice) : row.building
                            const count = choice && countOf(choice)
                            const needs = choice && requirementOf(choice, row.level)
                            return (
                                <div key={row.building} data-build-row={row.building} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, borderTop: `1px solid ${palette.rule}`, paddingTop: 8 }}>
                                    <span style={{ flex: "1 1 160px", minWidth: 0 }}>{name}</span>
                                    {choice && count ? (
                                        <>
                                            <InputNumber aria-label={t("plugins.buildPlan.levelOf", { building: name })} prefix={t("plugins.buildPlan.level")} min={1} max={choice.maxLevel} precision={0}
                                                value={row.level} onChange={level => level !== null && setRow(index, at, { level })} style={{ flex: "0 0 128px" }} />
                                            {count.fixed
                                                ? <span style={{ ...muted, flex: "0 0 128px" }}>{t(count.all ? "plugins.buildPlan.all" : "plugins.buildPlan.one")}</span>
                                                : <InputNumber aria-label={t("plugins.buildPlan.countOf", { building: name })} prefix={t("plugins.buildPlan.count")} min={1} max={count.max} precision={0}
                                                    value={row.count} onChange={n => n !== null && setRow(index, at, { count: n })} style={{ flex: "0 0 128px" }} />}
                                        </>
                                    ) : <Typography.Text type="warning" style={{ flex: "1 1 200px" }}>{t("plugins.buildPlan.unknownBuilding")}</Typography.Text>}
                                    <Button type="text" icon={<DeleteOutlined />} aria-label={t("plugins.buildPlan.removeRow", { building: name })}
                                        style={{ minWidth: 44, height: 44 }} onClick={() => setPart(index, { rows: part.rows.filter((_, j) => j !== at) })} />
                                    {needs && (
                                        <span style={{ ...muted, flexBasis: "100%" }}>
                                            {t(needs.legendLevel > 0 ? "plugins.buildPlan.needsLegendLevel" : "plugins.buildPlan.needsLevel", { level: row.level, playerLevel: needs.level, legendLevel: needs.legendLevel })}
                                        </span>
                                    )}
                                </div>
                            )
                        })}
                        <Select value={null} showSearch={{ optionFilterProp: "label" }} aria-label={t("plugins.buildPlan.addBuildingTo", { castle: title })} placeholder={t("plugins.buildPlan.addBuilding")}
                            suffixIcon={<PlusOutlined />} options={buildingOptions(offered, words, planned)} disabled={offered.every(choice => planned.has(choice.name))}
                            onChange={(name: string) => onChange?.(addRow(value, index, byName.get(name)!))} />
                    </section>
                )
            })}
            {/* A new picker after each pick: one that keeps no value of its own would go on showing the castle just added. */}
            <CastleSelect key={value.length} castles={unplannedCastles(castles, value)} aria-label={t("plugins.buildPlan.addCastle")} placeholder={t("plugins.buildPlan.addCastle")}
                onChange={castle => castle && onChange?.(addCastle(value, castle))} />
            {!value.some(part => isCampPart(part.castle)) && <Button icon={<PlusOutlined />} style={{ justifySelf: "start" }} onClick={() => onChange?.(addCamp(value))}>{t("plugins.buildPlan.addCamp")}</Button>}
            {castles.length === 0 && <Typography.Text type="secondary">{t("plugins.castle.none")}</Typography.Text>}
        </div>
    )
}

/** The lines under a field: what the field itself says (a range, a hint) and the plugin's own help for it. */
const extraOf = (...lines: (ReactNode | undefined)[]) => {
    const shown = lines.filter(Boolean)
    return shown.length ? <>{shown.map((line, i) => <div key={i}>{line}</div>)}</> : undefined
}

/** A checkbox is named by its label. The Overseers switches share a label, so each also names its service. */
function checkboxName(t: (key: string) => string, plugin: string, key: string, label: string) {
    const service = plugin === "overseers" ? OVERSEER_SERVICES.find(({ id }) => key === `${id}Auto`) : undefined
    return service ? `${label}: ${t(`overseerName${service.id[0]!.toUpperCase()}${service.id.slice(1)}`)}` : undefined
}

/** An option's name and a Select's choices in the reader's language, for the lines that name options outside their fields. */
export function useOptionWords(plugin: string): SummaryWords {
    const { t, i18n } = useTranslation("bot")
    const { t: tc } = useTranslation("client")
    const format = new Intl.NumberFormat(i18n.language)
    return {
        label: def => t(def.key ?? "", { defaultValue: tc(previewKeyOf(plugin, def), { defaultValue: def.key }) }),
        choice: (def, index) => {
            const option = def.type === "Select" ? def.selection[index] : undefined
            return option === undefined ? String(index) : t(option, { defaultValue: tc(`${previewKeyOf(plugin, def)}.${option}`, { defaultValue: option }) })
        },
        number: value => format.format(value),
    }
}

/** One option of a plugin in its settings dialog, bound to the dialog form's `options.<key>`. The commander list and VIP cap are left to the module's commander picker. */
export function PluginOptionField({ entry, def, castles, hidden, warned, accountId }: {
    entry: PluginCatalogEntry; def: PluginOptionDef; castles: AccountCastle[]; hidden: boolean; accountId?: string
    /** Shows the option's own warning under it. */
    warned?: boolean
}) {
    const plugin = entry.key
    const { t, i18n } = useTranslation("bot")
    const { t: tc } = useTranslation("client")
    const { componentDisabled: disabled } = ConfigProvider.useConfig()
    const number = (value: number | undefined) => value === undefined ? undefined : new Intl.NumberFormat(i18n.language).format(value)
    if (def.type === "")
        return hidden ? null : <Col xs={0} sm={12} />
    // A module that is still "soon" has no bot text yet, so its previewed options carry theirs in the client's catalog.
    const previewKey = previewKeyOf(plugin, def)
    const label = t(def.key, { defaultValue: tc(previewKey, { defaultValue: def.key }) })
    const helpKey = `${plugin}.${def.key}.help`
    const help = def.type === "Label" ? undefined : i18n.exists(helpKey, { ns: "bot" }) ? t(helpKey) : i18n.exists(`${previewKey}.help`, { ns: "client" }) ? tc(`${previewKey}.help`) : undefined
    // antd gives every column a display, which beats the `hidden` attribute.
    const style = hidden ? { display: "none" } : undefined
    const half = { xs: 24, sm: 12, style }
    const full = { span: 24, style }
    if (def.type === "Label")
        return <Col {...full}><Typography.Text strong className="gge-display" style={{ color: palette.heading, fontSize: 13 }}>{label}</Typography.Text></Col>
    const name = ["options", def.key]
    switch (def.type) {
        case "Checkbox":
            return <Col {...half}><Form.Item name={name} valuePropName="checked" extra={extraOf(help)} style={{ marginBottom: 4 }}><Checkbox aria-label={checkboxName(t, plugin, def.key, label)}>{label}</Checkbox></Form.Item></Col>
        case "Select":
            return (
                <Col {...half}>
                    <Form.Item name={name} label={label} extra={extraOf(warned && <Typography.Text type="warning" role="status">{t(`${plugin}.${def.key}.warning`)}</Typography.Text>, help, def.copyToAll && <CopyToAllButton optionKey={def.key} label={label} />)}>
                        <Select options={def.selection.map((option, value) => ({ label: t(option, { defaultValue: tc(`${previewKey}.${option}`, { defaultValue: option }) }), value }))} />
                    </Form.Item>
                </Col>
            )
        case "Number":
            return (
                <Col {...half}>
                    <Form.Item name={name} label={label} extra={extraOf(tc("plugins.between", { min: number(def.min), max: number(def.max) }), help)}>
                        {def.display === "slider"
                            ? <SliderNumber min={def.min} max={def.max} step={def.step} label={label} suffix={def.unit ? tc(`plugins.unit.${def.unit}`) : undefined} />
                            : <InputNumber min={def.min} max={def.max} step={def.step} style={{ width: "100%" }}
                                suffix={def.unit ? tc(`plugins.unit.${def.unit}`) : undefined} />}
                    </Form.Item>
                </Col>
            )
        case "CastlePicker": {
            const listed = def.kingdom === undefined ? castles : castles.filter(c => c.kingdom === def.kingdom)
            return (
                <Col {...half}>
                    <Form.Item name={name} label={label} extra={extraOf(castles.length || accountId === undefined ? undefined : tc("plugins.castle.none"), help)}>
                        <CastleSelect castles={listed} placeholder={def.kingdom === undefined ? undefined : tc("plugins.castle.main")} />
                    </Form.Item>
                </Col>
            )
        }
        case "OrderedList":
            return <Col {...full}><Form.Item name={name} label={label} extra={extraOf(help)}><OrderedList catalog={def.catalog} /></Form.Item></Col>
        case "Rows":
            return (
                <Col {...full}>
                    <Form.Item name={name} label={def.card ? undefined : label} extra={extraOf(help)} rules={[{ validator: (_, rows?: RowValue[]) => rowsComplete(def.columns, rows) ? Promise.resolve() : Promise.reject(new Error(tc("plugins.rows.incomplete"))) }]}>
                        <Rows columns={def.columns} castles={castles} scope={`${plugin}.${def.key}`} ordered={def.ordered} />
                    </Form.Item>
                </Col>
            )
        case "SkipTypes":
            return <Col {...full}><Form.Item name={name} label={label} extra={extraOf(help)}><SkipTypesField label={label} /></Form.Item></Col>
        case "ArmyMode":
            return (
                <Col {...full}>
                    <Form.Item name={name} label={label} extra={extraOf(help)}>
                        <ArmyModeField label={label} source={def.autofill} defs={entry.options} wavesKey={entry.options.find(other => other.type === "Waves")?.key} />
                    </Form.Item>
                </Col>
            )
        case "CommanderMap":
            return <Col {...full}><Form.Item name={name} label={label} extra={extraOf(help)}><CommanderMapField buckets={def.buckets} keepsOwnList={def.keepsOwnList ?? []} accountId={accountId} disabled={disabled} /></Form.Item></Col>
        case "Waves":
            return <Col {...full}><Form.Item name={name} label={label} extra={extraOf(help)}><WavesField collapsed={hidden} accountId={accountId} targets={entry.targets} /></Form.Item></Col>
        case "BladeCoastSetup":
            return <Col {...full}><Form.Item name={name} label={label} extra={extraOf(help)}><BladeCoastSetupField troops={def.troops} tools={def.tools} castles={castles} /></Form.Item></Col>
        case "BuildPlan":
            return <Col {...full}><Form.Item name={name} label={label} extra={extraOf(help)}><BuildPlanField buildings={def.buildings} castles={castles} /></Form.Item></Col>
        case "Text":
        case "Channel": {
            const bounds = def.type === "Text" && (def.min !== undefined || def.max !== undefined)
            const hint = def.type === "Channel" ? tc("plugins.channelId")
                : bounds ? tc("plugins.between", { min: number(def.min) ?? tc("plugins.any"), max: number(def.max) ?? tc("plugins.any") }) : undefined
            return (
                <Col {...half}>
                    <Form.Item name={name} label={label} extra={extraOf(hint, help)}>
                        {def.type === "Channel"
                            ? <DiscordChannelInput placeholder={def.default ? tc("plugins.default", { value: def.default }) : undefined} />
                            : <Input inputMode={bounds ? "decimal" : undefined} placeholder={def.default ? tc("plugins.default", { value: def.default }) : undefined} />}
                    </Form.Item>
                </Col>
            )
        }
    }
}
