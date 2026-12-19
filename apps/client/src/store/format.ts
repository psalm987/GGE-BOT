import { durationParts } from "../overseers-model.ts"

export function spanText(ms: number, language: string): string {
    return durationParts(ms).map(({ unit, value }) => new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "narrow" }).format(value)).join(" ")
}

const AGO_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000]]

/** How long ago `ms` was, in its largest whole unit and at least a minute: "2 hours ago". */
export function agoText(ms: number, language: string): string {
    const [unit, size] = AGO_UNITS.find(([, length]) => ms >= length) ?? AGO_UNITS.at(-1)!
    return new Intl.RelativeTimeFormat(language, { numeric: "always" }).format(-Math.max(1, Math.floor(ms / size)), unit)
}
