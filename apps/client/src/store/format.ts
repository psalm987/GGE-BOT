import { durationParts } from "../overseers-model.ts"

export function spanText(ms: number, language: string): string {
    return durationParts(ms).map(({ unit, value }) => new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "narrow" }).format(value)).join(" ")
}
