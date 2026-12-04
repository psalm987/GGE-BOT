import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import i18next from "i18next"
import { I18nextProvider, initReactI18next } from "react-i18next"
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest"
import ui from "../../i18n/catalogs/en/ui.json"
import { ErrorBoundary } from "../src/ErrorBoundary.tsx"

// Without a DOM the tests drive the boundary through React's own contract: getDerivedStateFromError when a child
// throws, componentDidCatch after, getDerivedStateFromProps on the next render. The live driver proves it in the app.
const i18n = i18next.createInstance()
beforeAll(() => i18n.use(initReactI18next).init({
    lng: "en", defaultNS: "common", ns: ["common", "ui"], keySeparator: false, nsSeparator: false,
    resources: { en: { common: {}, ui } }, react: { useSuspense: false },
}))
afterEach(() => vi.restoreAllMocks())

const render = (node: ReactNode) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, node))
const crash = new TypeError("Cannot read properties of undefined (reading 'icon')")

/** The boundary as React leaves it after a child threw while it rendered. */
function crashed(resetKey?: string) {
    const boundary = new ErrorBoundary({ children: createElement("p", null, "the live map"), resetKey })
    boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError(crash) }
    return boundary
}

describe("the error boundary", () => {
    test("shows its children while nothing has thrown", () => {
        expect(render(createElement(ErrorBoundary, null, createElement("p", null, "the live map")))).toBe("<p>the live map</p>")
    })

    test("puts a message with Reload and Go to Overview where a crashed child was, instead of a blank page", () => {
        const html = render(crashed().render())
        expect(html).not.toContain("the live map")
        expect(html).toContain('role="alert"')
        expect(html).toContain(ui["crash.title"])
        expect(html).toContain(`>${ui["crash.reload"]}<`)
        expect(html).toMatch(new RegExp(`href="/"[^>]*>(<[^>]+>)*${ui["crash.home"]}<`))
    })

    test("keeps the error's own words under Details, folded away, so a player can send them", () => {
        const html = render(crashed().render())
        expect(html).toMatch(/<details[^>]*><summary[^>]*>Details<\/summary>/)
        expect(html).toContain("TypeError: Cannot read properties of undefined (reading &#x27;icon&#x27;)")
    })

    test("shows something readable when what was thrown is not an Error", () => {
        const boundary = new ErrorBoundary({ children: null })
        boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError("plain words") }
        expect(render(boundary.render())).toContain("plain words")
    })

    test("writes the error and where it happened to the console", () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {})
        crashed().componentDidCatch(crash, { componentStack: "\n    at LiveMap" })
        expect(log).toHaveBeenCalledWith(expect.any(String), crash, "\n    at LiveMap")
    })

    test("brings its children back when the reset key changes, such as after moving to another page", () => {
        const { state } = crashed("/m/live-map")
        expect(ErrorBoundary.getDerivedStateFromProps({ children: null, resetKey: "/m/live-map" }, state)).toBeNull()
        expect(ErrorBoundary.getDerivedStateFromProps({ children: null, resetKey: "/logs" }, state)).toEqual({ crash: null, resetKey: "/logs" })
    })
})
