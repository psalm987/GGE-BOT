// Drives the new admin app the way a person does, against a running `pnpm dev` stack.
// Usage: node drive-admin.cjs [out-dir]   (default: .verify-evidence/<time>-admin)
const path = require("node:path")
const pw = process.env.HOME + "/.cache/gge-bot-verify/pw/node_modules/"
const { chromium } = require(pw + "playwright")
const { adminSessionCookie, nextCode } = require("./dev-totp.cjs")
const { insertLogLine, storeBanReports, storePluginSettings, storeProblemHours, withDatabase } = require("./dev-db.cjs")
const axeSource = require("fs").readFileSync(pw + "axe-core/axe.min.js", "utf8")
const CLIENT_URL = process.env.CLIENT_URL ?? "http://localhost:5173"
const ADMIN_URL = process.env.ADMIN_URL ?? "http://localhost:5174"
const API_URL = process.env.API_URL ?? "http://127.0.0.1:3000"
const out = process.argv[2] ?? path.join(__dirname, "../../../../.verify-evidence", `${new Date().toISOString().replace(/[:.]/g, "-")}-admin`)
require("fs").mkdirSync(out, { recursive: true })
const base = ADMIN_URL
const assert = (ok, what) => { if (!ok) throw new Error("FAILED: " + what); console.log("ok:", what) }
/** The query client's staleTime in an app's api.ts, so a wait for stale data follows the app. */
const staleTimeOf = app => Number(require("fs").readFileSync(path.join(__dirname, `../../../../apps/${app}/src/api.ts`), "utf8").match(/staleTime: ([\d_]+)/)[1].replaceAll("_", ""))

async function axe(page, name) {
    await page.waitForTimeout(700)
    await page.addScriptTag({ content: axeSource })
    const result = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] })).violations.map(v => `${v.id} (${v.impact}): ${v.nodes.length} node(s) e.g. ${v.nodes[0].target.join(" ")}`))
    console.log(`axe ${name}: ${result.length ? "\n  " + result.join("\n  ") : "no WCAG A/AA violations"}`)
}

const call = async (path, body, cookie) => {
    const res = await fetch(`${API_URL}/rpc/${path}`, { method: "POST", headers: { origin: CLIENT_URL, "content-type": "application/json", ...(cookie && { cookie }) }, body: JSON.stringify({ json: body }) })
    return { json: (await res.json()).json, cookie: res.headers.getSetCookie()[0]?.split(";")[0] }
}

// A fresh sign-in each time: the run disables demo midway, which ends demo's sessions.
const asDemo = async () => (await call("auth/login", { login: "demo", password: "demo-password" })).cookie
const ironhold = async cookie => (await call("accounts/list", {}, cookie)).json.find(a => a.name === "Ironhold")

/**
 * Sets Ironhold running, with a schedule whose only window is two to three hours away, so it is sleeping.
 * Returns the tag its rows should show, in this machine's time as the browser formats it, and how to start it and take the schedule off again.
 */
async function restoreIronholdAsleep() {
    const cookie = await asDemo()
    const { id } = await ironhold(cookie)
    const hour = new Date().getUTCHours()
    const clock = hours => `${String((hour + hours) % 24).padStart(2, "0")}:15`
    await call("accounts/update", { id, schedule: { tz: "UTC", jitterMinutes: 0, windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: clock(2), end: clock(3) }] } }, cookie)
    const start = async () => call("accounts/setDesiredState", { ids: [id], state: "running" }, await asDemo())
    await start()
    const until = new Date((await ironhold(cookie)).sleepingUntil)
    const tag = `Sleeping until ${until.toLocaleDateString("en-US", { weekday: "short" })} ${String(until.getHours()).padStart(2, "0")}:${String(until.getMinutes()).padStart(2, "0")}`
    return { tag, start, clearSchedule: async () => call("accounts/update", { id, schedule: null }, await asDemo()) }
}

async function signIn(page, username) {
    await page.goto(`${base}/login`)
    await page.getByLabel("Username or email").fill(username)
    await page.getByLabel("Password").fill("demo-password")
    await page.getByRole("button", { name: "Sign in" }).click()
}

/** Types a current authenticator code and submits; true when the API took it. Another run may have just spent this step's code, so callers retry. */
async function submitCode(page, button, procedure) {
    for (let attempt = 0; attempt < 3; attempt++) {
        await page.getByLabel("Authenticator code").fill(await nextCode())
        const [response] = await Promise.all([
            page.waitForResponse(r => r.url().endsWith(`/admin/rpc/${procedure}`)),
            page.getByRole("button", { name: button, exact: true }).click(),
        ])
        if (response.ok())
            return
        // The button ignores a click while it still shows the refused try as loading.
        await page.waitForTimeout(1000)
    }
    throw new Error(`FAILED: ${procedure} refused three authenticator codes`)
}

const nav = (page, name) => page.getByRole("menuitem", { name }).click()
const confirm = (page, name) => page.locator(".ant-popover").getByRole("button", { name, exact: true }).click()

async function driveCrash(browser) {
    const ui = JSON.parse(require("fs").readFileSync(path.join(__dirname, "../../../../packages/i18n/catalogs/en/ui.json"), "utf8"))
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const [name, value] = (await adminSessionCookie({ apiUrl: API_URL, adminUrl: ADMIN_URL })).split("=")
    await context.addCookies([{ name, value, url: ADMIN_URL }])
    const page = await context.newPage()
    const crash = page.locator("[role=alert].gge-crash")
    await page.route("**/admin/rpc/users/list", async route => {
        const response = await route.fetch()
        const body = await response.json()
        body.json.items[0].plan = { planId: "basic", isTrial: false, endsAt: "not a date" }
        await route.fulfill({ response, json: body })
    })
    await page.goto(`${base}/users`)
    await crash.waitFor()
    assert(await page.locator(".gge-content [role=alert].gge-crash").isVisible() && await page.getByRole("menuitem", { name: "Overview" }).isVisible(),
        "a crash in an admin page shows the message in the page's place, with the menu still there")
    await crash.locator("summary", { hasText: ui["crash.details"] }).click()
    const details = await crash.locator("pre").innerText()
    assert(/TypeError/.test(details) && new RegExp(`${ui["crash.where"]}\\n\\s+at \\S+`).test(details), `Details holds the error and, under "${ui["crash.where"]}", the components it happened in`)
    await axe(page, "admin crash message")
    await page.screenshot({ path: `${out}/admin-crash-1440.png` })
    await page.unroute("**/admin/rpc/users/list")
    // The broken answer stays in the query cache, so a reconnect after it went stale fetches a good one first.
    await page.waitForTimeout(staleTimeOf("admin") + 1000)
    const refetched = page.waitForResponse(response => response.url().includes("/admin/rpc/users/list") && response.ok())
    await context.setOffline(true)
    await page.waitForTimeout(300)
    await context.setOffline(false)
    await refetched
    assert(await crash.isVisible(), "the message stays while the users are fetched again")
    await nav(page, "Users")
    await page.getByRole("table").waitFor()
    assert(await crash.count() === 0, "picking the same page again from the menu shows it again, with the broken answer gone")
    await context.close()
}

/** Signs the admin in on a fresh page. */
async function adminPage(browser) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.on("pageerror", error => { throw error })
    await signIn(page, "admin")
    await page.getByRole("heading", { name: "Two-factor sign-in" }).waitFor()
    await submitCode(page, "Verify", "auth/verifyTotp")
    await page.getByRole("heading", { name: "Overview", exact: true }).waitFor()
    return page
}
const noOverflowAt390 = async (page, what) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(600)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert(overflow === 0, `no horizontal overflow at 390 on ${what} (diff ${overflow})`)
}

/** Opens `path` in German and in Arabic at 1440 and 390: the title translated, the right direction, no overflow, axe. */
async function inOtherLanguages(page, path, name, titles) {
    for (const [lng, title] of Object.entries(titles)) {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.evaluate(locale => localStorage.setItem("gge.locale", locale), lng)
        await page.goto(`${base}${path}`)
        await page.getByText(title).first().waitFor({ timeout: 10_000 })
        await page.waitForLoadState("networkidle")
        assert(await page.evaluate(() => document.documentElement.dir || "ltr") === (lng === "ar" ? "rtl" : "ltr"), `${name} reads the right way in ${lng}`)
        await axe(page, `${name} in ${lng}`)
        await page.screenshot({ path: `${out}/admin-${name}-${lng}-1440.png`, fullPage: true })
        await noOverflowAt390(page, `${name} in ${lng}`)
        await page.screenshot({ path: `${out}/admin-${name}-${lng}-390.png` })
    }
    await page.evaluate(() => localStorage.setItem("gge.locale", "en"))
}

/** The Problems page: groups across accounts, what is new, the accounts behind one, and the filters in the URL. */
async function driveProblems(browser) {
    const khan = { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED" }
    await storeProblemHours([
        { ...khan, accountName: "Ironhold", count: 40, hoursAgo: 1 }, { ...khan, accountName: "Ravenmoor", count: 8, hoursAgo: 2 },
        { accountName: "Ironhold", plugin: "feast", command: "bfs", error: "ALREADY_PURCHASED", count: 3, hoursAgo: 3 },
        { accountName: "Ironhold", plugin: "feast", command: "bfs", error: "ALREADY_PURCHASED", count: 48, hoursAgo: 30 },
        { accountName: "Brightwater", plugin: "old", command: "gaa", error: "TIMED_OUT", count: 1, hoursAgo: 340 },
    ])
    const page = await adminPage(browser)
    await nav(page, "Problems")
    const rows = page.locator(".ant-table-tbody > tr.ant-table-row")
    await rows.nth(1).waitFor()
    const [first, second] = await rows.allTextContents()
    assert(/attackKhan.*New.*cra.*LORD_IS_USED.*2.*48/.test(first), `the refusal on two accounts comes first and is new (${first})`)
    assert(/feast/.test(second) && !/New/.test(second) && second.includes("2 an hour"), `one seen the day before shows its earlier rate and isn't new (${second})`)
    await rows.first().getByRole("button").first().click()
    await page.getByRole("link", { name: "Ravenmoor" }).waitFor()
    assert((await page.getByRole("link", { name: "Ironhold" }).getAttribute("href")).includes("tab=accounts&account="), "expanding it names its accounts, linked to their history")
    await axe(page, "problems")
    await page.screenshot({ path: `${out}/admin-problems-1440.png`, fullPage: true })
    await page.getByText("1 hour", { exact: true }).click()
    await page.waitForURL(/range=1h/)
    await page.reload()
    await rows.first().waitFor()
    assert(await rows.count() === 1, "one hour, kept in the URL across a reload, leaves the one from the last hour")
    await page.goto(`${base}/problems?plugin=nothing`)
    await page.getByText("No refusals").waitFor()
    assert(true, "a filter that matches nothing says so")
    await page.goto(`${base}/problems`)
    await rows.first().waitFor()
    await noOverflowAt390(page, "problems")
    await axe(page, "problems at 390")
    await page.screenshot({ path: `${out}/admin-problems-390.png` })
    await inOtherLanguages(page, "/problems", "problems", { de: "Ablehnungen durch das Spiel", ar: "رفض اللعبة" })
    await storeProblemHours([])
    await page.close()
}

/** The Control page: turning a plugin off for everyone, what players see, a changed reason, and turning it on again. */
async function driveControl(browser) {
    const clearBlocks = () => withDatabase(db => db.query("delete from plugin_blocks"))
    const before = (await ironhold(await asDemo())).plugins
    const FIRST = "Its orders get accounts refused", SECOND = "Fixed in the next update"
    await clearBlocks()
    for (const plugin of ["refineryToolsmith", "recruitTools"])
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: true, options: before[plugin]?.options ?? {} })
    const player = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    player.on("pageerror", error => { throw error })
    try {
        const { id } = await ironhold(await asDemo())
        await player.goto(`${CLIENT_URL}/login`)
        await player.getByLabel("Username or email").fill("demo")
        await player.getByLabel("Password", { exact: true }).fill("demo-password")
        await player.getByRole("button", { name: "Sign in", exact: true }).click()
        await player.waitForURL(url => !url.pathname.startsWith("/login"))
        const recruitPage = `${CLIENT_URL}/m/recruit-tools-heal?account=${id}`
        const offTitle = player.getByText("Recruit and tools is turned off by NeiseBot")

        const page = await adminPage(browser)
        await nav(page, "Control")
        const row = page.locator(".ant-table-tbody > tr.ant-table-row").filter({ hasText: "refineryToolsmith" })
        await row.waitFor()
        const keys = await page.locator(".ant-table-tbody code").allTextContents()
        assert(keys.length > 20 && !keys.includes("skips") && !keys.includes("stock"), `Control lists ${keys.length} plugins, without the ones every bot needs`)
        assert(await page.getByText("The runner isn't reporting").count() === 1, "Control warns that the runner is down")
        assert(await page.getByText("Turned off for everyone").count() === 0, "no bar while every plugin is on")
        await axe(page, "control")
        await page.screenshot({ path: `${out}/admin-control-1440.png` })

        await row.getByRole("button", { name: /^Turn off/ }).click()
        const dialog = page.getByRole("dialog")
        await dialog.getByLabel("Reason").waitFor()
        const body = await dialog.textContent()
        assert(/Accounts with it on: \d+\./.test(body) && /This also stops Recruit and tools/.test(body) && /up to \d+/.test(body), "the dialog says how many accounts, which other plugin and how many bots")
        await dialog.getByRole("button", { name: "Turn off plugin" }).click()
        await dialog.getByText("Enter a reason.").waitFor()
        assert((await call("plugins/catalog", {}, await asDemo())).json.every(p => !p.blocked), "an empty reason is refused and changes nothing")
        await page.waitForTimeout(400)
        await axe(page, "turn off dialog")
        await page.screenshot({ path: `${out}/admin-control-dialog-1440.png` })
        await dialog.getByLabel("Reason").fill(FIRST)
        await dialog.getByRole("button", { name: "Turn off plugin" }).click()
        await row.getByText("Turned off", { exact: true }).waitFor()
        assert((await row.textContent()).includes(FIRST) && (await row.textContent()).includes("admin"), "the row says it is off, why and by whom")
        await dialog.waitFor({ state: "detached" })
        await axe(page, "control with a plugin off")
        await page.screenshot({ path: `${out}/admin-control-off-1440.png` })
        for (const other of ["Overview", "Users"]) {
            await nav(page, other)
            await page.getByRole("heading", { name: other, exact: true }).waitFor()
            await page.getByText(/^Turned off for everyone: Refinery/).waitFor()
        }
        assert(true, "every admin page has a bar naming it")

        await player.goto(recruitPage)
        await offTitle.first().waitFor()
        assert(await offTitle.count() === 2 && await player.getByText("Your settings are kept").count() === 1, "the player sees the banner, and a notice on the page of the plugin it stops")
        assert(await player.getByText(FIRST).count() >= 2, "both give the admin's reason")
        await axe(player, "player with a plugin off")
        await player.screenshot({ path: `${out}/client-plugin-off-1440.png` })
        await noOverflowAt390(player, "the player's page")
        await player.screenshot({ path: `${out}/client-plugin-off-390.png` })
        await player.setViewportSize({ width: 1440, height: 900 })
        const saved = (await ironhold(await asDemo())).plugins
        assert(saved.recruitTools.enabled && saved.refineryToolsmith.enabled, "the player's own switches stay on")
        const own = player.getByRole("switch").first()
        assert(await own.isEnabled(), "and can still be changed")

        await nav(page, "Control")
        await row.getByRole("button", { name: /^Change/ }).click()
        assert(await dialog.getByLabel("Reason").inputValue() === FIRST, "changing the reason starts from the one given")
        await dialog.getByLabel("Reason").fill(SECOND)
        await dialog.getByRole("button", { name: "Save" }).click()
        await row.getByText(SECOND).waitFor()
        await player.reload()
        await player.getByText(SECOND).first().waitFor()
        assert(await player.getByText(FIRST).count() === 0, "a changed reason reaches the player")

        await inOtherLanguages(page, "/control", "control", { de: "Ausgeschaltet", ar: "متوقفة" })
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(`${base}/control`)
        await row.waitFor()
        await noOverflowAt390(page, "control")
        await axe(page, "control at 390")
        await page.screenshot({ path: `${out}/admin-control-390.png` })
        await row.getByRole("button", { name: /^Change/ }).click()
        await dialog.getByLabel("Reason").waitFor()
        await noOverflowAt390(page, "the dialog")
        await axe(page, "dialog at 390")
        await page.screenshot({ path: `${out}/admin-control-dialog-390.png` })
        await dialog.getByRole("button", { name: "Cancel" }).click()
        await page.setViewportSize({ width: 1440, height: 900 })

        await row.getByRole("button", { name: "Turn on again" }).click()
        await confirm(page, "Turn on again")
        await row.getByText("Turned off", { exact: true }).waitFor({ state: "detached" })
        await page.getByText(/^Turned off for everyone/).waitFor({ state: "detached" })
        await player.reload()
        await player.getByRole("switch").first().waitFor()
        await player.waitForLoadState("networkidle")
        assert(await offTitle.count() === 0, "turning it on again takes the bar, the banner and the notice away")

        await withDatabase(db => db.query("insert into plugin_blocks (plugin_key, reason) values ('oldPlugin', 'Left behind')"))
        await page.reload()
        const old = page.locator(".ant-table-tbody > tr.ant-table-row").filter({ hasText: "oldPlugin" })
        await old.getByText("No longer in this version").waitFor()
        await old.getByRole("button", { name: "Remove" }).click()
        await confirm(page, "Remove")
        await old.waitFor({ state: "detached" })
        assert(true, "a block on a plugin that left the catalog can be removed")

        await storeProblemHours([
            { accountName: "Ironhold", plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", count: 40, hoursAgo: 1 },
            { accountName: "Ironhold", plugin: "ggeBot", command: "gaa", error: "TIMED_OUT", count: 4, hoursAgo: 1 },
        ])
        await nav(page, "Problems")
        const problem = plugin => page.locator(".ant-table-tbody > tr.ant-table-row").filter({ hasText: plugin })
        const khanOff = problem("attackKhan").getByRole("button", { name: /^Turn off/ })
        await khanOff.waitFor()
        assert(await problem("ggeBot").getByRole("button", { name: /^Turn off/ }).count() === 0, "Problems offers the button for a plugin, not for a core script")
        await khanOff.click()
        await dialog.getByLabel("Reason").waitFor()
        await dialog.getByRole("button", { name: "Cancel" }).click()
        assert(true, "it opens the same dialog")
        await page.close()
    } finally {
        await player.close()
        await clearBlocks()
        await storeProblemHours([])
        for (const plugin of ["refineryToolsmith", "recruitTools"])
            await storePluginSettings({ accountName: "Ironhold", plugin, enabled: before[plugin]?.enabled ?? false, options: before[plugin]?.options ?? {} })
    }
}

/** Long pages: the header and sidebar stay, nothing draws over the header, a new page opens at its top and Back returns to the place left. */
async function driveScroll(browser) {
    const page = await adminPage(browser)
    const y = () => page.evaluate(() => Math.round(window.scrollY))
    const scrollTo = async top => { await page.evaluate(value => window.scrollTo(0, value), top); await page.waitForTimeout(300) }
    const rows = page.locator(".ant-table-tbody > tr.ant-table-row")
    await nav(page, "Users")
    await rows.first().waitFor()
    await nav(page, "Control")
    await page.getByRole("heading", { name: "Control", exact: true }).waitFor()
    await rows.nth(20).waitFor()
    for (const width of [1440, 1024, 390]) {
        await page.setViewportSize({ width, height: 640 })
        await scrollTo(900)
        const seen = await page.evaluate(() => {
            const top = selector => document.querySelector(selector)?.getBoundingClientRect().top
            const header = document.querySelector(".ant-layout-header"), box = header.getBoundingClientRect()
            const covered = Array.from({ length: 40 }, (_, i) => box.left + (i + 0.5) * box.width / 40).filter(x => !header.contains(document.elementFromPoint(x, 50)))
            return { header: box.top, sider: top(".ant-layout-sider") ?? 0, columns: top(".ant-table-header"), covered: covered.length }
        })
        assert(seen.header === 0 && seen.sider === 0 && seen.columns === 64 && seen.covered === 0, `at ${width} the header, sidebar and column names stay while Control scrolls, with nothing over the header (${JSON.stringify(seen)})`)
    }
    await page.setViewportSize({ width: 1440, height: 640 })
    await scrollTo(900)
    await page.screenshot({ path: `${out}/admin-control-scrolled.png` })
    await nav(page, "Users")
    await page.getByRole("heading", { name: "Users", exact: true }).waitFor()
    await page.waitForTimeout(500)
    assert(await y() === 0, "a page opened from the menu starts at its top")
    await page.goBack()
    await rows.nth(20).waitFor()
    await page.waitForTimeout(500)
    assert(Math.abs(await y() - 900) < 60, `Back returns to where Control was left (${await y()})`)
    await page.close()
}

/** The Bans page and one ban: repeats, what bans share, the evidence, and the admin's note. */
async function driveBans(browser) {
    const HOUR = 3600_000, now = Date.now(), at = hours => new Date(now - hours * HOUR).toISOString()
    const snapshot = {
        version: 1, reason: "IS_BANNED", runnerVersion: "1.2.3", humanize: { login_sequence: true, breaks: false }, plugins: { attackKhan: { attackKhanHorse: "2", commanders: "1-20" }, feast: {} },
        proxy: { id: "11111111-1111-4111-8111-111111111111", label: "Paris", hostHint: "http://proxy.test:8080" },
        runs: [{ id: 1, startedAt: at(12), loggedInAt: at(12), endedAt: at(5), endReason: "error", error: "SOCKET_ERROR:1006" }, { id: 2, startedAt: at(4), loggedInAt: null, endedAt: null, endReason: null, error: null }],
        problems: [{ hour: at(6), plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", count: 100 }],
        logs: [
            { ts: at(7), level: 0, message: "Started", parts: null, plugin: "ggeBot" },
            { ts: at(5.5), level: 0, message: "hit", parts: ["[", "12:00", "] [", "attackKhan", "hittingTargetAttack", " ", "Khan camp"], plugin: "attackKhan" },
            { ts: at(4), level: 2, message: "IS_BANNED", parts: null, plugin: "ggeBot" },
        ],
    }
    const ban = (accountName, detected, played) => ({ accountName, detectedAt: at(detected), lastPlayedAt: at(played), bannedUntil: at(detected - 72), snapshot })
    const [id] = await storeBanReports([ban("Ashenfell", 4, 5), ban("Ashenfell", 3, 5), ban("Ironhold", 50, 51), ban("Ravenmoor", 60, 61), ban("Brightwater", 70, 71), ban("Thornwick", 80, 81)])
    const page = await adminPage(browser)
    await nav(page, "Bans")
    const row = page.getByRole("row").filter({ hasText: "Ashenfell" }).filter({ hasText: "Paris" })
    await row.waitFor()
    assert(await page.getByRole("row").filter({ hasText: "Ashenfell" }).getByText("No evidence kept").count() === 1, "the seeded ban from before reports is listed as having no evidence")
    const text = await row.textContent()
    assert(await row.count() === 1 && text.includes("Found again: 1") && text.includes("Paris") && text.includes("3 days"), `a ban found twice is one row with its proxy and length (${text})`)
    await page.getByText("What these bans share").waitFor()
    assert(await page.getByRole("row").filter({ hasText: "attackKhan" }).getByText("100% (5)").count() === 1, "five bans show what they share, each beside the accounts running now")
    await axe(page, "bans")
    await page.screenshot({ path: `${out}/admin-bans-1440.png`, fullPage: true })
    await page.getByLabel("Search by account or owner").fill("iron")
    await page.waitForURL(/q=iron/)
    await row.waitFor({ state: "detached" })
    assert(await page.getByText("What these bans share").count() === 0, "one matching ban is too few to compare")

    await page.goto(`${base}/bans/${id}`)
    await page.getByRole("heading", { name: "Ban of Ashenfell" }).waitFor()
    await page.getByText("SOCKET_ERROR:1006").waitFor()
    await page.getByText("LORD_IS_USED").waitFor()
    assert(await page.getByText("login_sequence", { exact: true }).count() === 1, "only the humanize flags that were on are named")
    await page.getByRole("button", { name: /attackKhan/ }).click()
    await page.getByText('"1-20"').waitFor()
    assert(await page.getByText("Following live").count() === 0, "a saved log doesn't claim to be live")
    assert(true, "a ban shows its runs, refusals and each plugin's options")
    await page.getByLabel("Admin note").fill("Khan at night")
    await page.getByRole("button", { name: "Save" }).click()
    await page.getByText("Note saved").waitFor()
    await page.reload()
    await page.getByLabel("Admin note").waitFor()
    assert(await page.getByLabel("Admin note").inputValue() === "Khan at night", "the note is there after a reload")
    const second = await browser.newContext({ storageState: await page.context().storageState() })
    const other = await second.newPage()
    await other.goto(page.url())
    await other.getByLabel("Admin note").fill("Seen by another admin")
    await other.getByRole("button", { name: "Save" }).click()
    await other.getByText("Note saved").waitFor()
    await second.close()
    // The app fetches again on return only once its data is 15 seconds old.
    await page.waitForTimeout(15_500)
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")))
    await page.waitForFunction(() => document.querySelector("textarea").value === "Seen by another admin", undefined, { timeout: 10_000 })
    assert(await page.getByRole("button", { name: "Save" }).isDisabled(), "another admin's note replaces an untouched draft")
    await axe(page, "one ban")
    await page.screenshot({ path: `${out}/admin-ban-1440.png`, fullPage: true })
    await noOverflowAt390(page, "one ban")
    await axe(page, "one ban at 390")
    await page.screenshot({ path: `${out}/admin-ban-390.png` })
    await page.goto(`${base}/bans/00000000-0000-4000-8000-000000000000`)
    await page.getByText("No such ban report").waitFor()
    assert(true, "an unknown ban says so")
    await page.goto(`${base}/bans`)
    await row.waitFor()
    await noOverflowAt390(page, "bans")
    await page.screenshot({ path: `${out}/admin-bans-390.png` })
    await inOtherLanguages(page, "/bans", "bans", { de: "Was diese Sperren gemeinsam haben", ar: "ما المشترك بين حالات الحظر هذه" })
    await inOtherLanguages(page, `/bans/${id}`, "ban", { de: "Sperre von Ashenfell", ar: "حظر Ashenfell" })
    await storeBanReports([])
    await page.close()
}

;(async () => {
    const only = { problems: driveProblems, bans: driveBans, control: driveControl, scroll: driveScroll }[process.env.DRIVE_ONLY]
    if (only) {
        const browser = await chromium.launch()
        await only(browser)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "crash") {
        const browser = await chromium.launch()
        await driveCrash(browser)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    const asleep = await restoreIronholdAsleep()
    const browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })

    await page.goto(base)
    await page.getByRole("heading", { name: "Admin sign in" }).waitFor()
    assert(true, "unauthenticated visit redirects to Admin sign in")
    await axe(page, "login")
    await page.screenshot({ path: `${out}/admin-login-1440.png` })
    await signIn(page, "demo")
    const alert = await page.getByRole("alert").first().textContent()
    assert(/not an admin/i.test(alert), `player demo is refused: "${alert}"`)

    await signIn(page, "admin")
    await page.getByRole("heading", { name: "Two-factor sign-in" }).waitFor()
    assert(await page.getByLabel("Authenticator code").getAttribute("autocomplete") === "one-time-code", "the right password leads to the authenticator code step, not into the app")
    await axe(page, "two-factor code")
    await page.screenshot({ path: `${out}/admin-2fa-code-1440.png` })
    await page.getByRole("button", { name: "Use a recovery code" }).click()
    await page.getByLabel("Recovery code").waitFor()
    assert(await page.getByLabel("Authenticator code").count() === 0, "Use a recovery code swaps the code field for a recovery code field")
    await axe(page, "two-factor recovery code")
    await page.screenshot({ path: `${out}/admin-2fa-recovery-1440.png` })
    await page.getByRole("button", { name: "Use an authenticator code" }).click()
    await page.getByLabel("Authenticator code").fill("12345")
    await page.getByRole("button", { name: "Verify" }).click()
    await page.getByText("Enter the 6-digit code").waitFor()
    assert(true, "a 5-digit code is caught in the form")
    await submitCode(page, "Verify", "auth/verifyTotp")
    await page.getByRole("heading", { name: "Overview" }).waitFor()
    assert(true, "a current authenticator code signs the admin in")
    await page.getByText("Game accounts").first().waitFor()
    assert(await page.getByText("The runner isn't reporting").isVisible(), "overview shows the runner warning")
    const stat = await page.locator(".ant-statistic").filter({ hasText: "Users" }).first().textContent()
    assert(/\d/.test(stat), `overview shows user count (${stat})`)
    assert(await page.getByText("Bots by state").isVisible(), "overview shows bots by state")
    await axe(page, "overview")
    await page.screenshot({ path: `${out}/admin-overview-1440.png` })
    const adminPicker = page.locator('header button[aria-haspopup="dialog"]:has(.anticon-global)')
    assert(await adminPicker.count() === 1 && /\(English\)$/.test(await adminPicker.getAttribute("aria-label")), "the admin header shows the language picker with the current language")
    await adminPicker.click()
    await page.locator(".gge-lang-option").nth(28).waitFor()
    assert(await page.locator(".gge-lang-option").count() === 29, "the admin picker lists Automatic and 28 languages")
    await page.screenshot({ path: `${out}/admin-language-picker-1440.png` })
    await page.keyboard.press("Escape")
    await page.getByRole("listbox").waitFor({ state: "hidden" })
    assert(await page.getByRole("menuitem", { name: "Invites" }).count() === 0, "there is no Invites page")

    await nav(page, "Accounts")
    const iron = page.getByRole("row").filter({ hasText: "Ironhold" })
    await iron.waitFor()
    await iron.getByText(asleep.tag, { exact: true }).waitFor()
    assert(true, `the Accounts table shows a started account outside its schedule as "${asleep.tag}"`)
    await axe(page, "accounts")
    await page.screenshot({ path: `${out}/admin-accounts-1440.png` })
    await iron.getByRole("button", { name: "Force stop" }).click()
    await confirm(page, "Force stop")
    await page.getByText("Account stopped").waitFor()
    await iron.getByRole("button", { name: "Force stop" }).waitFor({ state: "detached" })
    assert(true, "Ironhold force-stopped; the action disappears")
    assert(await iron.getByText("Sleeping").count() === 0, "a force-stopped account is no longer shown as sleeping")

    await nav(page, "Users")
    const demo = () => page.getByRole("row").filter({ hasText: "demo" }).filter({ hasText: /Player/ })
    await demo().getByRole("button", { name: "Disable" }).click()
    await page.getByText("Disabling ends their sessions and stops their bots.").waitFor()
    assert(true, "disable confirm explains the effect")
    await axe(page, "users with popconfirm")
    await confirm(page, "Disable")
    await demo().getByText("Disabled", { exact: true }).waitFor()
    assert(true, "demo is disabled")
    await demo().getByRole("button", { name: "Enable" }).click()
    await demo().getByText("Active", { exact: true }).waitFor()
    assert(true, "demo is re-enabled")
    const { cookie: demoCookie } = await call("auth/login", { login: "demo", password: "demo-password" })
    const addBot = name => call("accounts/create", { name, serverId: 26, password: "x" }, demoCookie)
    const owned = (await call("accounts/list", {}, demoCookie)).json.length
    const limit = page.getByLabel("Bot limit for demo")
    assert(await limit.inputValue() === "1", `demo starts at the default limit of 1 bot, owning ${owned} (existing bots are kept)`)
    assert((await addBot("Capped")).json.code === "FORBIDDEN", "demo is refused another bot at the limit")
    await limit.fill(String(owned + 1))
    await limit.blur()
    await page.getByText("Bot limit updated").waitFor()
    assert((await addBot("Capped")).json.name === "Capped", `after the admin raises demo's limit to ${owned + 1}, demo can add a bot`)
    await page.reload()
    await nav(page, "Users")
    assert(await page.getByLabel("Bot limit for demo").inputValue() === String(owned + 1), "the raised limit persisted")
    await page.screenshot({ path: `${out}/admin-users-bot-limit.png` })
    await call("accounts/remove", { ids: [(await call("accounts/list", {}, demoCookie)).json.find(a => a.name === "Capped").id] }, demoCookie)
    await page.getByLabel("Bot limit for demo").fill("1")
    await page.getByLabel("Bot limit for demo").blur()
    await page.getByText("Bot limit updated").waitFor()
    assert(true, "demo's limit and bots restored")
    const self = page.getByRole("row").filter({ hasText: "admin" }).filter({ hasText: /Admin/ }).first()
    assert(await self.getByRole("button", { name: /Reset 2FA/ }).count() === 0, "an admin gets no Reset 2FA action on their own row")
    await self.getByRole("button", { name: "Disable" }).click()
    await confirm(page, "Disable")
    await page.waitForTimeout(1500)
    const notices = await page.locator(".ant-message-notice").allTextContents()
    const refusal = notices.find(t => !/updated/i.test(t)) ?? ""
    assert(refusal.trim().length > 0, `self-disable refused: "${refusal}"`)
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${out}/admin-users-1440.png` })
    await axe(page, "users")

    const names = async () => (await page.locator(".ant-table-tbody tr.ant-table-row td:first-child").allTextContents()).map(t => t.trim())
    /** The table's first-column texts as soon as `ok` accepts them, so a request still in flight has landed; the last texts if none do within 8 s. */
    const rowsUntil = async ok => {
        let rows = await names()
        for (let i = 0; i < 32 && !ok(rows); i++) { await page.waitForTimeout(250); rows = await names() }
        return rows
    }
    const is = expected => rows => JSON.stringify(rows) === JSON.stringify(expected)
    const urlHas = part => page.waitForFunction(p => location.search.includes(p), part)

    await page.goto(`${base}/users?size=1`)
    await page.locator(".ant-table-tbody tr.ant-table-row").first().waitFor()
    const pageOne = await rowsUntil(r => r.length === 1)
    assert(pageOne.length === 1, `page size 1 in the URL shows 1 user (${pageOne})`)
    await page.locator(".ant-pagination-item-2").click()
    await urlHas("page=2")
    const pageTwo = await rowsUntil(r => r.length > 0 && r.every(n => !pageOne.includes(n)))
    assert(pageTwo.length > 0 && pageTwo.every(n => !pageOne.includes(n)), `page 2 shows different users (${pageTwo})`)
    await page.reload()
    await page.locator(".ant-table-tbody tr.ant-table-row").first().waitFor()
    assert(is(pageTwo)(await rowsUntil(is(pageTwo))), "reload keeps page 2")

    await page.goto(`${base}/users`)
    await page.getByLabel("Search users").fill("demo")
    await urlHas("q=demo")
    { const got = await rowsUntil(is(["demo"])); assert(is(["demo"])(got), `search narrows the table to the matching user (${got})`) }
    await page.reload()
    assert(await page.getByLabel("Search users").inputValue() === "demo", "reload keeps the search text")
    assert(is(["demo"])(await rowsUntil(is(["demo"]))), "reload keeps the search result")
    await page.goto(`${base}/users?size=1&page=2&q=m`)
    await page.locator(".ant-table-tbody tr.ant-table-row").first().waitFor()
    await page.getByLabel("Search users").fill("demo")
    await page.waitForFunction(() => !location.search.includes("page="))
    assert(is(["demo"])(await rowsUntil(is(["demo"]))), "changing the search returns to page 1")

    await page.goto(`${base}/users`)
    const allUsers = await rowsUntil(r => r.length > 1)
    await page.getByLabel("Filter by role").click()
    await page.locator(".ant-select-item-option").filter({ hasText: "Admin" }).click()
    await urlHas("role=admin")
    const adminsOnly = await rowsUntil(r => r.length < allUsers.length)
    assert(adminsOnly.length > 0 && adminsOnly.length < allUsers.length, `the role filter narrows the table (${allUsers.length} to ${adminsOnly.length})`)
    assert(await page.locator(".ant-table-tbody tr.ant-table-row").filter({ hasText: /Player/ }).count() === 0, "only admins are listed under the Admin filter")
    await axe(page, "users search and filters")
    await page.screenshot({ path: `${out}/admin-users-filtered-1440.png` })

    await page.goto(`${base}/accounts?size=1`)
    await page.locator(".ant-table-tbody tr.ant-table-row").first().waitFor()
    await page.getByLabel("Search accounts").fill("zzz-no-such-account")
    await page.getByText("No game accounts").waitFor()
    assert(true, "an account search with no match shows the empty state, with the search box still there")
    await page.getByLabel("Search accounts").fill("Ironhold")
    await page.locator(".ant-table-tbody tr.ant-table-row").filter({ hasText: "Ironhold" }).waitFor()
    await page.getByLabel("Filter by state").click()
    await page.locator(".ant-select-item-option").filter({ hasText: "Banned" }).click()
    await urlHas("state=banned")
    await page.waitForTimeout(700)
    assert(await page.locator(".ant-table-tbody tr.ant-table-row").filter({ hasText: "Ironhold" }).count() === 0, "the state filter removes accounts in other states")
    await axe(page, "accounts search and filters")
    await nav(page, "Users")

    await nav(page, "Audit")
    await page.getByRole("heading", { name: "Audit log" }).waitFor()
    await page.getByText("user.disable").first().waitFor()
    const text = await page.locator("tbody").textContent()
    for (const a of ["user.disable", "user.enable", "auth.login.admin"]) assert(text.includes(a), `audit shows ${a}`)
    assert(text.includes("admin"), "audit shows actor admin")
    assert(text.includes("account.force_stop"), "audit shows account.force_stop")
    await axe(page, "audit")
    await page.screenshot({ path: `${out}/admin-audit-1440.png` })

    await nav(page, "Users")
    await page.getByRole("link", { name: "demo", exact: true }).click()
    await page.waitForURL(/\/users\/[0-9a-f-]{36}$/)
    const demoPath = new URL(page.url()).pathname
    await page.getByRole("heading", { name: "demo", exact: true }).waitFor()
    assert(true, "clicking demo in Users opens its page")
    assert(await page.locator(".ant-menu-item-selected").textContent().then(t => /Users/.test(t)), "Users stays highlighted on the user page")
    const profile = await page.locator(".ant-descriptions").textContent()
    assert(profile.includes("demo") && profile.includes("Player") && profile.includes("demo@example.test"), "the profile shows demo's username, role and email")
    assert(/Last sign-in/.test(profile) && /player app/.test(profile), "the profile shows the last sign-in and sessions")
    assert(await page.getByRole("button", { name: "Sign demo out everywhere" }).isVisible(), "the profile has the user actions")
    await axe(page, "user profile")
    await page.screenshot({ path: `${out}/admin-user-profile-1440.png` })

    await page.getByRole("tab", { name: "Accounts" }).click()
    await page.waitForFunction(() => location.search.includes("tab=accounts"))
    await asleep.start()
    await page.reload()
    const ironRow = page.getByRole("row").filter({ hasText: "Ironhold" })
    await ironRow.getByText(asleep.tag, { exact: true }).waitFor()
    assert(true, `the user page's Accounts tab shows "${asleep.tag}" for the same account`)
    for (const name of ["Ravenmoor", "Brightwater", "Newkeep"])
        assert(await page.getByRole("row").filter({ hasText: name }).count() === 1, `the Accounts tab lists demo's ${name}`)
    const refused = `VERIFY_${Date.now()}`
    await insertLogLine({ accountName: "Ironhold", level: 1, plugin: "loginBonus", parts: ["loginBonusRefused", refused] })
    await insertLogLine({ accountName: "Ravenmoor", level: 1, plugin: "loginBonus", parts: ["loginBonusRefused", `${refused}_OTHER`] })
    await page.getByRole("button", { name: "Show runs and logs of Ironhold" }).click()
    const runsRegion = page.getByRole("region", { name: "Runs" })
    const logsRegion = page.getByRole("region", { name: "Logs" })
    await runsRegion.getByText("Server restart").first().waitFor()
    assert(true, "selecting Ironhold shows its runs")
    const adminLog = logsRegion.getByRole("log", { name: "Bot log" })
    const newest = adminLog.locator(".gge-term-row").last()
    await newest.getByText(`The game refused the daily login bonus: ${refused}`, { exact: true }).waitFor()
    assert(await newest.locator(".gge-term-tag").innerText() === "[loginBonus]" && await newest.locator(".gge-term-level").innerText() === "Warning",
        "selecting Ironhold shows its log in the terminal, newest at the bottom, in English with the tag and level in their own columns")
    assert(await adminLog.getByText(`${refused}_OTHER`).count() === 0 && await adminLog.locator(".gge-term-acct").count() === 0, "the admin terminal holds only Ironhold's lines, with no account column")
    await page.getByRole("button", { name: "Refresh" }).click()
    await newest.getByText(refused).waitFor()
    assert(true, "Refresh keeps the log on screen")
    await axe(page, "user accounts with logs and runs")
    await page.screenshot({ path: `${out}/admin-user-accounts-1440.png` })
    const accountsUrl = page.url().slice(page.url().indexOf("/users/"))

    await page.getByRole("tab", { name: "Audit" }).click()
    await page.waitForFunction(() => location.search.includes("tab=audit"))
    await page.getByText("auth.login.client").first().waitFor()
    assert(await page.locator("tbody tr.ant-table-row").count() > 0, "the Audit tab shows entries by or about demo")
    await axe(page, "user audit")
    await page.screenshot({ path: `${out}/admin-user-audit-1440.png` })
    await page.reload()
    await page.getByRole("tab", { name: "Audit", selected: true }).waitFor()
    await page.getByText("auth.login.client").first().waitFor()
    assert(true, "a reload keeps the Audit tab")

    await page.goto(`${base}/users/${crypto.randomUUID()}`)
    await page.getByText("No such user").waitFor()
    assert(true, "an unknown user id shows the not-found state")
    await axe(page, "user not found")
    await page.getByRole("link", { name: "Back to users" }).click()
    await page.getByRole("heading", { name: "Users", exact: true }).waitFor()
    assert(true, "the not-found state links back to Users")
    await nav(page, "Accounts")
    await page.getByRole("row").filter({ hasText: "Ravenmoor" }).getByRole("link", { name: "demo" }).click()
    await page.waitForURL(url => url.pathname === demoPath)
    assert(true, "an owner name in Accounts opens that user's page")

    await nav(page, "Settings")
    await page.getByRole("button", { name: "Regenerate recovery codes" }).click()
    const dialog = page.getByRole("dialog", { name: "Regenerate recovery codes" })
    await dialog.getByLabel("Authenticator code").waitFor()
    await axe(page, "settings regenerate recovery codes")
    await page.screenshot({ path: `${out}/admin-settings-regenerate-1440.png` })
    await submitCode(page, "Regenerate", "security/regenerateRecoveryCodes")
    const fresh = page.getByRole("dialog", { name: "Your new recovery codes" })
    await fresh.getByText("Shown once").waitFor()
    const codes = await fresh.getByRole("list", { name: "Recovery codes" }).getByRole("listitem").allTextContents()
    assert(codes.length === 10 && codes.every(c => /^[a-z2-9]{5}-[a-z2-9]{5}$/.test(c)), `regenerating with a current code shows 10 new recovery codes once (${codes.length})`)
    await axe(page, "settings new recovery codes")
    await page.screenshot({ path: `${out}/admin-settings-recovery-codes-1440.png` })
    await fresh.getByRole("button", { name: "I've saved them" }).click()
    await fresh.waitFor({ state: "hidden" })

    const proxySecret = "s3cr3t-proxy-pw"
    const proxyLabel = `Paris ${Date.now() % 100000}`
    const renamed = `${proxyLabel} B`
    const overflowAt390 = async what => {
        await page.waitForTimeout(600)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        assert(overflow === 0, `no horizontal overflow at 390 on ${what} (diff ${overflow})`)
    }
    await nav(page, "Proxies")
    await page.getByRole("heading", { name: "Proxies", exact: true }).waitFor()
    await page.getByText("Proxy pool").waitFor()
    if (await page.locator(".ant-table-tbody tr.ant-table-row").count() === 0) {
        await page.getByText("Without any, every bot connects directly from the server.").waitFor()
        assert(true, "with no proxies the page says bots connect directly")
        await axe(page, "proxies empty")
    }
    await page.getByRole("button", { name: "Add proxy" }).click()
    const adding = page.getByRole("dialog", { name: "Add a proxy" })
    await adding.getByLabel("Label").fill(proxyLabel)
    await adding.getByLabel("Proxy URL").fill(`ftp://user:${proxySecret}@127.0.0.1:21`)
    await adding.getByRole("button", { name: "Add proxy" }).click()
    await adding.getByText(/Use http, https, socks5 or socks5h with a host and a port/).waitFor()
    assert(true, "a proxy URL with an unsupported scheme is caught in the form")
    await adding.getByLabel("Proxy URL").fill(`socks5h://user:${proxySecret}@127.0.0.1`)
    await adding.getByRole("button", { name: "Add proxy" }).click()
    await page.waitForTimeout(400)
    assert(await adding.getByText(/Use http, https, socks5 or socks5h with a host and a port/).isVisible(), "a proxy URL without a port is caught in the form")
    await axe(page, "add proxy dialog")
    await page.screenshot({ path: `${out}/admin-proxy-add-1440.png` })
    await adding.getByLabel("Proxy URL").fill(`socks5h://user:${proxySecret}@127.0.0.1:1080`)
    await adding.getByRole("button", { name: "Add proxy" }).click()
    await page.getByText("Proxy added").waitFor()
    await adding.waitFor({ state: "hidden" })
    const proxyRow = label => page.getByRole("row").filter({ hasText: label })
    await proxyRow(proxyLabel).waitFor()
    const created = await proxyRow(proxyLabel).textContent()
    assert(created.includes("socks5h://127.0.0.1:1080") && created.includes("0/3") && created.includes("Not used yet"), `the new proxy's row shows its host, load 0/3 and that it is unused (${created})`)
    const listed = await page.evaluate(async () => (await fetch("/admin/rpc/proxies/list", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).text())
    assert(listed.includes("socks5h://127.0.0.1:1080"), "the proxy list the page loads carries the host hint")
    assert(!(await page.content()).includes(proxySecret) && !listed.includes(proxySecret) && !listed.includes("user:"), "neither the page nor the list it loads carries the proxy's username or password")
    await axe(page, "proxies")
    await page.screenshot({ path: `${out}/admin-proxies-1440.png` })

    await proxyRow(proxyLabel).getByRole("button", { name: `Edit ${proxyLabel}` }).click()
    const editing = page.getByRole("dialog", { name: `Edit ${proxyLabel}` })
    const urlField = editing.getByLabel("Proxy URL")
    assert(await urlField.inputValue() === "" && await urlField.getAttribute("placeholder") === "Leave empty to keep the current URL", "the edit dialog's URL field is empty and says to leave it empty to keep the URL")
    assert(await editing.getByLabel("Label").inputValue() === proxyLabel && await editing.getByLabel("Accounts").inputValue() === "3", "the edit dialog starts from the proxy's label and limit")
    await axe(page, "edit proxy dialog")
    await page.screenshot({ path: `${out}/admin-proxy-edit-1440.png` })
    await editing.getByLabel("Label").fill(renamed)
    await editing.getByRole("button", { name: "Save" }).click()
    await editing.waitFor({ state: "hidden" })
    await proxyRow(renamed).waitFor()
    assert((await proxyRow(renamed).textContent()).includes("socks5h://127.0.0.1:1080"), "renaming with the URL left empty keeps the proxy's host")

    const enabled = proxyRow(renamed).getByRole("switch", { name: `${renamed} enabled` })
    assert(await enabled.getAttribute("aria-checked") === "true", "a new proxy is enabled")
    await enabled.click()
    await proxyRow(renamed).getByRole("switch", { checked: false }).waitFor()
    await proxyRow(renamed).getByText("Off", { exact: true }).waitFor()
    assert(true, "turning the switch off shows the proxy as Off")
    await page.reload()
    await proxyRow(renamed).getByRole("switch", { checked: false }).waitFor()
    assert(true, "a reload keeps it off")
    await proxyRow(renamed).getByRole("switch").click()
    await proxyRow(renamed).getByRole("switch", { checked: true }).waitFor()
    assert(true, "the switch turns it back on")

    await nav(page, "Accounts")
    const pinned = page.getByRole("row").filter({ hasText: "Ravenmoor" })
    await pinned.waitFor()
    await page.getByLabel("Proxy for Ravenmoor").click()
    await page.locator(".ant-select-item-option").filter({ hasText: renamed }).click()
    await page.getByText("Proxy updated").last().waitFor()
    await pinned.getByText(`${renamed} (1/3)`).waitFor()
    assert(true, "pinning Ravenmoor on the Accounts table shows the proxy with load 1/3")
    await axe(page, "accounts with a pinned proxy")
    await page.screenshot({ path: `${out}/admin-accounts-proxy-1440.png` })
    await page.goto(base + accountsUrl)
    await page.getByRole("row").filter({ hasText: "Ravenmoor" }).getByText(`${renamed} (1/3)`).waitFor()
    assert(true, "the user page's Accounts tab shows the same pin")
    await axe(page, "user accounts with a pinned proxy")
    await nav(page, "Proxies")
    await proxyRow(renamed).getByText("1/3", { exact: true }).waitFor()
    assert(true, "the Proxies table counts the pinned account as load 1/3")

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/proxies`)
    await proxyRow(renamed).waitFor()
    await overflowAt390("proxies")
    await page.screenshot({ path: `${out}/admin-proxies-390.png` })
    await page.getByRole("button", { name: "Add proxy" }).click()
    await page.getByRole("dialog", { name: "Add a proxy" }).getByLabel("Label").waitFor()
    await overflowAt390("the add proxy dialog")
    await page.screenshot({ path: `${out}/admin-proxy-add-390.png` })
    await page.getByRole("dialog", { name: "Add a proxy" }).getByRole("button", { name: "Cancel" }).click()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${base}/proxies`)

    await proxyRow(renamed).getByRole("button", { name: `Delete ${renamed}` }).click()
    await page.getByText("Its accounts lose their proxy.").waitFor()
    assert(true, "the delete confirmation says its accounts lose their proxy")
    await axe(page, "proxies with delete confirmation")
    await confirm(page, "Delete")
    await page.getByText("Proxy deleted").waitFor()
    await proxyRow(renamed).waitFor({ state: "detached" })
    assert(true, "the proxy is deleted")
    await nav(page, "Accounts")
    await page.getByRole("row").filter({ hasText: "Ravenmoor" }).waitFor()
    await page.waitForTimeout(700)
    assert(await page.getByRole("row").filter({ hasText: renamed }).count() === 0, "Ravenmoor no longer shows the deleted proxy")
    await nav(page, "Audit")
    await page.getByText("admin.proxy.remove").first().waitFor()
    const proxyAudit = await page.locator("tbody").textContent()
    for (const a of ["admin.proxy.create", "admin.proxy.update", "admin.account.set_proxy", "admin.proxy.remove"]) assert(proxyAudit.includes(a), `audit shows ${a}`)
    assert(!(await page.content()).includes(proxySecret), "the audit page doesn't carry the proxy's password")

    await nav(page, "Billing")
    await page.getByText(/^(Free rules|Licences \(live\))$/).waitFor()
    assert(await page.getByRole("button", { name: /Turn billing (on|off)/ }).count() === 1, "Billing shows the switch's state, the Paystack key and one button that turns billing on or off")
    for (const tab of ["Settings", "Purchases"]) {
        await page.getByRole("tab", { name: tab }).click()
        await page.waitForTimeout(500)
        await axe(page, `billing ${tab}`)
        await page.screenshot({ path: `${out}/admin-billing-${tab.toLowerCase()}-1440.png`, fullPage: true })
    }
    await page.getByRole("tab", { name: "Settings" }).click()
    await page.getByLabel("Price of a licence (28 days)").waitFor()
    assert(true, "the Settings tab holds the licence's price")

    const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
    const shortcut = apple ? "Meta+k" : "Control+k"
    const paletteDialog = page.getByRole("dialog", { name: "Command palette" })
    const paletteSearch = paletteDialog.getByRole("combobox", { name: "Search pages, accounts, plugins and languages" })
    const billingTab = page.getByRole("tab", { name: "Settings" })
    await billingTab.focus()
    await page.keyboard.press(shortcut)
    await paletteSearch.waitFor()
    assert(await paletteDialog.locator(".gge-cmdk-group").allInnerTexts().then(g => g.join(",").toLowerCase() === "pages,session"), "the admin palette lists the admin's pages and signing out, and no player-only entries")
    await axe(page, "admin command palette")
    await paletteSearch.fill("audit")
    await page.keyboard.press("Enter")
    await page.waitForURL(/\/audit$/)
    assert(true, "typing 'audit' and Enter goes to the Audit page")
    await page.keyboard.press(shortcut)
    await paletteSearch.fill("italiano")
    await page.keyboard.press("Escape")
    await paletteDialog.waitFor({ state: "hidden" })
    assert(true, "Escape closes the admin palette")

    await nav(page, "Announcements")
    await page.getByRole("button", { name: "New announcement" }).first().click()
    const drawer = page.getByRole("dialog", { name: "New announcement" })
    const title = `Maintenance ${Date.now().toString(36)}`
    await drawer.getByText("Critical", { exact: true }).click()
    await drawer.getByLabel("Title").fill(title)
    await drawer.getByLabel("Message", { exact: true }).fill("Login servers are down. Bots will retry on their own.")
    await drawer.getByRole("switch", { name: "Players can close it" }).click()
    const preview = drawer.locator(".gge-alert")
    await preview.getByRole("button", { name: "Close this message" }).waitFor({ state: "detached" })
    assert(await preview.getAttribute("data-severity") === "critical" && (await preview.innerText()).includes(title) && await preview.getByRole("button", { name: "Close this message" }).count() === 0,
        "the drawer's preview follows the severity, the title and the close switch as they are set")
    await axe(page, "new announcement drawer")
    await page.screenshot({ path: `${out}/admin-announcement-drawer-1440.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await overflowAt390("the announcement drawer")
    await page.screenshot({ path: `${out}/admin-announcement-drawer-390.png`, fullPage: true })
    await page.setViewportSize({ width: 1440, height: 900 })
    await drawer.getByRole("button", { name: "Publish" }).click()
    await page.getByText("Announcement published").waitFor()
    const announcementRow = page.getByRole("row").filter({ hasText: title })
    await announcementRow.getByText("Live", { exact: true }).waitFor()
    assert(await announcementRow.getByText("Can't be closed").isVisible(), "the published announcement is listed as live and not closable")
    await axe(page, "announcements")
    await page.screenshot({ path: `${out}/admin-announcements-1440.png`, fullPage: true })
    await announcementRow.getByRole("button", { name: `End ${title} now` }).click()
    await confirm(page, "End now")
    await announcementRow.getByText("Ended", { exact: true }).waitFor()
    assert(true, "ending the announcement marks it ended")
    await nav(page, "Audit")
    await page.getByText("admin.announcement.end").first().waitFor()
    assert((await page.locator("tbody").textContent()).includes("admin.announcement.create"), "the audit shows the announcement's create and end")

    await page.setViewportSize({ width: 390, height: 844 })
    for (const [path, file] of [["/billing", "billing"], ["/announcements", "announcements"], ["/", "overview"], ["/users", "users"], ["/accounts", "accounts"], ["/proxies", "proxies"], ["/audit", "audit"], ["/settings", "settings"], [accountsUrl, "user page"]]) {
        await page.goto(base + path)
        await page.locator(".ant-layout-header").waitFor()
        if (file === "accounts" || file === "user page") await page.getByText(asleep.tag, { exact: true }).waitFor()
        await page.waitForTimeout(900)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        assert(overflow === 0, `no horizontal overflow at 390 on ${file} (diff ${overflow})`)
        if (["overview", "users", "accounts", "user page", "billing", "announcements"].includes(file)) await page.screenshot({ path: `${out}/admin-${file.replace(" ", "-")}-390.png` })
    }
    await asleep.clearSchedule()

    await browser.close()
    console.log("ALL OK")
})().catch(e => { console.error(e); process.exit(1) })
