import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { expect, test } from "vitest"
import type { PluginState } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import deBot from "../../../packages/bot-core/locales/de.json"
import deClient from "../../../packages/i18n/catalogs/de/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { usePluginPill } from "../src/components/PluginPanels.tsx"

const i18n = createServerI18n({ en: { client, bot }, de: { client: deClient, bot: deBot } })
function Reason({ report }: { report: PluginState }) {
    return <>{usePluginPill(true, true, report)?.reason}</>
}
const reason = (language: string, report: PluginState) =>
    renderToStaticMarkup(<I18nextProvider i18n={i18n.cloneInstance({ lng: language })}><Reason report={report} /></I18nextProvider>).replace(/&#x27;/g, "'")

test("a status that names a kingdom by its id shows the kingdom's name in the reader's language", () => {
    const report = { plugin: "autoStation", state: "running", reasonKey: "statusStationFixedNoCastle", params: { at: "938:461", kingdom: 2 } } as PluginState
    expect(reason("en", report)).toBe("No player's castle stands at the fixed destination 938:461 (Everwinter Glacier), so troops won't be sent there. Check its coordinates and kingdom.")
    expect(reason("de", report)).toContain("938:461 (Der Immerwinter-Gletscher)")
})
