import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { CollapsiblePanel } from "../src/CollapsiblePanel.tsx"

const render = (props: Partial<Parameters<typeof CollapsiblePanel>[0]>) =>
    renderToStaticMarkup(createElement(CollapsiblePanel, { title: "Limits", ...props }, createElement("p", null, "Inside")))

test("a closed panel shows its summary, says it is collapsed, and keeps its body mounted but hidden", () => {
    const html = render({ summary: "4 on · radius 50" })
    expect(html).toContain("4 on · radius 50")
    expect(html).toContain('aria-expanded="false"')
    expect(html).toMatch(/<div id="[^"]+" class="gge-collapse-body" hidden="">\s*<p>Inside<\/p>/)
})

test("an open panel hides its summary, since the fields show the values", () => {
    const html = render({ summary: "4 on · radius 50", defaultOpen: true })
    expect(html).not.toContain("4 on · radius 50")
    expect(html).toContain('aria-expanded="true"')
    expect(html).not.toContain('hidden=""')
})

test("a controlled panel follows the open it is given", () => {
    expect(render({ open: true, defaultOpen: false })).toContain('aria-expanded="true"')
    expect(render({ open: false, defaultOpen: true })).toContain('aria-expanded="false"')
})

test("the lead control sits before the toggle, outside it", () => {
    const html = render({ lead: createElement("input", { type: "checkbox", "aria-label": "On" }) })
    expect(html.indexOf("aria-label=\"On\"")).toBeLessThan(html.indexOf("gge-collapse-toggle"))
    expect(html.slice(html.indexOf("gge-collapse-toggle"))).not.toContain("<input")
})
