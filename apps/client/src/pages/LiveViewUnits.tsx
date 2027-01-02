import { Button, Select, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { PublicAccount, ReadBack, UnitCount, UnitGroup } from "@gge/contracts"
import { Icon, ParchmentCard } from "@gge/ui"
import { UNIT_PLACES, castleRows, soldiersIn, unitsByPlace, type CastleRow, type PlaceUnits, type UnitPlace, type UnitRow, type UnitsByPlace } from "../live-units-model.ts"
import { ReadAgo, useUnitName } from "./LiveViewDefence.tsx"

const PLACE_ICON: Record<UnitPlace, string> = { home: "castle", travelling: "horseshoe", wounded: "healing-shield" }
const GROUP_ICON: Record<UnitGroup, string> = { defenders: "mail-shirt", attackers: "crossed-axes", defenceTools: "stone-wall", attackTools: "ballista" }
const ALL = "all"
/** A group shows this many kinds before "Show all". */
const KINDS_SHOWN = 6

const useNumber = () => {
    const { i18n } = useTranslation("client")
    return new Intl.NumberFormat(i18n.language)
}

/** What each castle, or all of them together, has at home, on the road and in the hospital. */
export function CastleUnitsCard({ readBack, castles }: { readBack: ReadBack; castles: NonNullable<PublicAccount["status"]>["castles"] }) {
    const { t } = useTranslation("client")
    const [chosen, setChosen] = useState(ALL)
    const title = t("liveView.army.title")
    if (!readBack.castles.length)
        return <ParchmentCard title={title}><Typography.Text type="secondary">{t("liveView.castles.none")}</Typography.Text></ParchmentCard>

    const rows = castleRows(readBack.castles, castles)
    const row = rows.find(({ key }) => key === chosen)
    const units = row?.units ?? unitsByPlace(readBack.castles)
    const read = readBack.castles.filter(({ kingdom, id }) => !row || row.kingdom === kingdom && row.id === id)
    const nameOf = ({ castle, id }: CastleRow) => castle?.name ?? t("liveView.castles.unnamed", { id })
    const kingdomOf = (kingdom: number) => t(`plugins.kingdom.${kingdom}`, { defaultValue: t("plugins.kingdom.other", { id: kingdom }) })
    const options = [
        { value: ALL, label: t("liveView.army.allCastles") },
        ...[...new Set(rows.map(({ kingdom }) => kingdom))].map(kingdom => ({
            label: kingdomOf(kingdom),
            options: rows.filter(r => r.kingdom === kingdom).map(r => ({ value: r.key, label: r.castle ? `${nameOf(r)} (${r.castle.x}:${r.castle.y})` : nameOf(r) })),
        })),
    ]
    return (
        <ParchmentCard title={title} extra={<ReadAgo at={Math.min(...read.map(({ readAt }) => readAt))} />}>
            <div className="gge-army">
                <Select aria-label={t("liveView.army.castle")} value={row?.key ?? ALL} onChange={setChosen} options={options} className="gge-army-picker" />
                <Split units={units} />
                {!row && rows.length > 1 && (
                    <section>
                        <h3 className="gge-display gge-live-kingdom-name">{t("liveView.army.byCastle")}</h3>
                        <ul className="gge-army-castles">
                            {rows.map(r => <li key={r.key}><CastleButton row={r} name={nameOf(r)} kingdom={kingdomOf(r.kingdom)} largest={Math.max(...rows.map(({ units }) => soldiersIn(units)))} onChoose={() => setChosen(r.key)} /></li>)}
                        </ul>
                    </section>
                )}
                <div className="gge-army-places">
                    {UNIT_PLACES.map(place => <Place key={`${row?.key ?? ALL}:${place}`} place={place} units={units[place]} />)}
                </div>
                <Typography.Paragraph type="secondary" className="gge-overview-note">{t("liveView.army.basis")}</Typography.Paragraph>
            </div>
        </ParchmentCard>
    )
}

/** A bar cut by where the soldiers are. Decorative: the figures always stand beside it. */
function Bar({ units }: { units: UnitsByPlace }) {
    return (
        <span className="gge-army-bar" aria-hidden>
            {UNIT_PLACES.map(place => units[place]?.soldiers ? <span key={place} data-place={place} style={{ flexGrow: units[place].soldiers }} /> : null)}
        </span>
    )
}

function Split({ units }: { units: UnitsByPlace }) {
    const { t, i18n } = useTranslation("client")
    const number = useNumber()
    const share = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 1 })
    const total = soldiersIn(units)
    return (
        <section className="gge-army-split">
            <h3 className="gge-army-split-head">
                <span>{t("liveView.army.split")}</span>
                <strong>{t("liveView.marches.troops", { formatted: number.format(total) })}</strong>
            </h3>
            <Bar units={units} />
            <ul className="gge-army-legend">
                {UNIT_PLACES.map(place => (
                    <li key={place} data-place={place}>
                        {t(`liveView.army.${place}`)} <strong>{units[place] && total ? share.format(units[place].soldiers / total) : "—"}</strong>
                    </li>
                ))}
            </ul>
        </section>
    )
}

function CastleButton({ row, name, kingdom, largest, onChoose }: { row: CastleRow; name: string; kingdom: string; largest: number; onChoose: () => void }) {
    const { t } = useTranslation("client")
    const number = useNumber()
    return (
        <button type="button" className="gge-army-castle" onClick={onChoose}>
            <span className="gge-army-castle-head">
                <span className="gge-live-castle-name">{name}</span>
                <span className="gge-live-kingdom-tag">{kingdom}</span>
            </span>
            <span className="gge-army-castle-size" style={{ width: `${largest ? soldiersIn(row.units) / largest * 100 : 0}%` }}><Bar units={row.units} /></span>
            <span className="gge-army-legend">
                {UNIT_PLACES.map(place => (
                    <span key={place} data-place={place}>{t(`liveView.army.${place}`)} <strong>{row.units[place] ? number.format(row.units[place].soldiers) : "—"}</strong></span>
                ))}
            </span>
        </button>
    )
}

function Place({ place, units }: { place: UnitPlace; units: PlaceUnits | null }) {
    const { t } = useTranslation("client")
    const number = useNumber()
    return (
        <section className="gge-army-place" data-place={place}>
            <header>
                <Icon icon={PLACE_ICON[place]} size={40} />
                <h3 className="gge-display gge-live-kingdom-name">{t(`liveView.army.${place}`)}</h3>
                <dl>
                    <div><dt>{t("liveView.army.troops")}</dt><dd>{units ? number.format(units.soldiers) : "—"}</dd></div>
                    {place !== "wounded" && <div><dt>{t("liveView.army.tools")}</dt><dd>{units ? number.format(units.tools) : "—"}</dd></div>}
                </dl>
            </header>
            {units?.groups.length
                ? units.groups.map(row => <Group key={row.group} row={row} />)
                : <p className="gge-army-none">{t(units ? `liveView.army.none.${place}` : "liveView.army.unread")}</p>}
        </section>
    )
}

function Group({ row: { group, total, units } }: { row: UnitRow }) {
    const { t } = useTranslation("client")
    const number = useNumber()
    const nameOf = useUnitName()
    const [open, setOpen] = useState(false)
    const fallback = group.endsWith("Tools") ? "tool" : "unit"
    const largest = units[0]!.amount
    return (
        <div>
            <h4 className="gge-army-group"><Icon icon={GROUP_ICON[group]} size={20} /><span>{t(`liveView.units.${group}`)}</span><strong>{number.format(total)}</strong></h4>
            <ul className="gge-army-units">
                {(open ? units : units.slice(0, KINDS_SHOWN)).map(unit => <Unit key={unit.wodID} unit={unit} name={nameOf(unit.wodID, fallback)} largest={largest} />)}
            </ul>
            {units.length > KINDS_SHOWN && (
                <Button type="link" size="small" aria-expanded={open} onClick={() => setOpen(!open)}>
                    {open ? t("liveView.army.showFewer") : t("liveView.army.showAll", { formatted: number.format(units.length) })}
                </Button>
            )}
        </div>
    )
}

/** One kind of unit: its picture, name and amount, over a bar that compares it with the group's largest. */
function Unit({ unit: { wodID, amount }, name, largest }: { unit: UnitCount; name: string; largest: number }) {
    const number = useNumber()
    const [missing, setMissing] = useState(false)
    return (
        <li>
            <span className="gge-army-art">
                {!missing && <img src={`${import.meta.env.BASE_URL}item-icons/${wodID}.webp`} alt="" width={44} height={44} loading="lazy" onError={() => setMissing(true)} />}
            </span>
            <span className="gge-army-name">{name}</span>
            <strong>{number.format(amount)}</strong>
            <span className="gge-army-level" aria-hidden><span style={{ width: `${amount / largest * 100}%` }} /></span>
        </li>
    )
}
