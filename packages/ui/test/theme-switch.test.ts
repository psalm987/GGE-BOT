import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import i18next from "i18next"
import { I18nextProvider, initReactI18next } from "react-i18next"
import { expect, test } from "vitest"
import ui from "../../i18n/catalogs/en/ui.json"
import { ThemeSwitch } from "../src/ThemeSwitch.tsx"

test("the switch reads its words from the ui catalog, where they live, under the app's default namespace", async () => {
    const instance = i18next.createInstance()
    await instance.use(initReactI18next).init({
        lng: "en",
        defaultNS: "common",
        ns: ["common", "ui"],
        keySeparator: false,
        nsSeparator: false,
        resources: { en: { common: {}, ui } },
        react: { useSuspense: false },
    })
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n: instance }, createElement(ThemeSwitch)))
    expect(html).toContain('aria-label="Theme"')
    for (const word of ["Dark", "Light", "Auto"]) expect(html).toContain(`>${word}</option>`)
})
