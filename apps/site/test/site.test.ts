import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, inject, test } from "vitest"
import { LEGAL_VERSION } from "@gge/contracts"

const dist = inject("dist")
const read = (file: string) => readFileSync(join(dist, file), "utf8")
const PAGES = ["index.html", "terms/index.html", "refunds/index.html", "privacy/index.html", "404.html"]
const attributes = (html: string, name: string) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map(match => match[1]!)

describe.each(PAGES)("%s", page => {
    const html = read(page)

    test("every link within the site has a page and a place on it", () => {
        const dead = attributes(html, "href").filter(href => /^[/#]/.test(href)).filter(href => {
            const [path, anchor] = href.split("#") as [string, string?]
            const file = path === "" ? page : path.endsWith("/") ? `${path.slice(1)}index.html` : path.slice(1)
            return !existsSync(join(dist, file)) || (anchor && !read(file).includes(`id="${anchor}"`))
        })
        expect(dead).toEqual([])
    })

    test("loads nothing from another site", () => {
        const loaded = [...attributes(html, "src"), ...[...html.matchAll(/<link rel="(?:stylesheet|icon|preload)" href="([^"]*)"/g)].map(m => m[1]!), ...[...html.matchAll(/url\(([^)]*)\)/g)].map(m => m[1]!)]
        expect(loaded.filter(url => /^["']?(https?:)?\/\//.test(url))).toEqual([])
    })

    test("has its own title and description", () => {
        expect(html.match(/<title>([^<]+)</)![1]!.length).toBeGreaterThan(10)
        expect(html).toMatch(/<meta name="description" content="[^"]{10,160}"/)
    })
})

test.each(["terms", "refunds", "privacy"])("%s is the version players accept", name => {
    const html = read(`${name}/index.html`)
    expect(html).toContain(`<time datetime="${LEGAL_VERSION}"`)
    expect(html).toContain(`<link rel="canonical" href="https://site.test/${name}/"`)
})

test("the home page answers whether an account can get banned", () => {
    expect(read("index.html")).toMatch(/Can my game account get banned\?<\/summary><p>Yes\./)
})

test("the preloaded fonts are the ones the page uses", () => {
    const html = read("index.html")
    const preloaded = [...html.matchAll(/<link rel="preload" href="([^"]+)"/g)].map(match => match[1]!)
    expect(preloaded).toHaveLength(2)
    for (const font of preloaded) expect(html).toContain(`url(${font})`)
})

test("every sign-up button on the home page offers the 7-day trial", () => {
    const buttons = [...read("index.html").matchAll(/<a class="btn" href="https:\/\/app\.site\.test\/signup">([^<]*)<\/a>/g)].map(match => match[1])
    expect(buttons).toEqual(Array(3).fill("Try free for 7 days"))
})

describe("the price", () => {
    const pricing = read("index.html").match(/<section class="price" id="pricing"[\s\S]*?<\/section>/)?.[0] ?? ""

    test("is shown for one account and added up for several", () => {
        expect(pricing).toContain("28 days")
        expect([...pricing.matchAll(/<td>([^<]+)<\/td>/g)].map(match => match[1])).toEqual(["$8.49", "$25.47", "$42.45", "$84.90"])
    })

    test("says that licences aren't on sale yet", () => {
        expect(pricing).toContain("Licences aren't on sale yet")
    })

    test("is the one in the terms, which never sell by the month", () => {
        const terms = read("terms/index.html")
        expect(terms).toContain("US$8.49")
        expect(terms).toContain("28 days")
        expect(terms + read("refunds/index.html")).not.toMatch(/a month|each month|Basic plan|Team package/)
    })
})

// About 600 clip paths once froze Chrome for 6 seconds; the shading is cut into plain paths instead.
test("the home page stays light to draw", () => {
    expect(read("index.html").match(/<clipPath/g)!.length).toBeLessThanOrEqual(5)
})

// Chrome and Firefox don't match "[data-theme=dark] .by-day" inside a <use>, which put flames on the soldiers' flags by day.
test("no style reaches into a shared drawing from outside it", () => {
    const html = read("index.html")
    const drawn = new Set([...html.matchAll(/<symbol[\s\S]*?<\/symbol>/g)].flatMap(([symbol]) => attributes(symbol, "class")))
    expect([...drawn]).toContain("by-night")
    const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]).join("")
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].map(match => match[1]!)
    expect(selectors.filter(selector => [...drawn].some(name => new RegExp(`(data-theme|\\.vt|\\.away)[^,]*[ >][^{]*\\.${name}(?![\\w-])`).test(selector)))).toEqual([])
})

test("search engines get every page but the 404", () => {
    const sitemap = readdirSync(dist).filter(file => /^sitemap-\d+\.xml$/.test(file)).map(read).join("")
    expect([...sitemap.matchAll(/<loc>([^<]+)</g)].map(m => m[1]).sort()).toEqual(["https://site.test/", "https://site.test/privacy/", "https://site.test/refunds/", "https://site.test/terms/"])
    expect(read("404.html")).toContain('<meta name="robots" content="noindex"')
    expect(read("robots.txt")).toContain("Sitemap: https://site.test/sitemap-index.xml")
})

test("a build without its addresses stops and names what is missing", { timeout: 60_000 }, () => {
    const { PUBLIC_SITE_URL: _, PUBLIC_CLIENT_URL: __, ...env } = process.env
    const { status, stdout, stderr } = spawnSync("npx", ["astro", "build", "--outDir", join(dist, "never")], { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8", env: { ...env, PUBLIC_DOCS_URL: "https://docs.site.test" } })
    expect(status).not.toBe(0)
    expect(stdout + stderr).toMatch(/Set PUBLIC_SITE_URL, PUBLIC_CLIENT_URL to build/)
})
