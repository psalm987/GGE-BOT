// Drives the new player app the way a person does, against a running `pnpm dev` stack.
// Usage: node drive-client.cjs [out-dir]   (default: .verify-evidence/<time>-client)
const path = require("node:path")
const pw = process.env.HOME + "/.cache/gge-bot-verify/pw/node_modules/"
const { chromium } = require(pw + "playwright")
const { isDeepStrictEqual } = require("node:util")
const { adminSessionCookie } = require("./dev-totp.cjs")
const { databaseUrl, insertLogLine, insertNotification, insertResources, storeActualState, storePluginSettings, storeProblems, storeSession, storeShopList, storeWheelPrizes, withDatabase } = require("./dev-db.cjs")
const axeSource = require("fs").readFileSync(pw + "axe-core/axe.min.js", "utf8")
const CLIENT_URL = process.env.CLIENT_URL ?? "http://localhost:5173"
const ADMIN_URL = process.env.ADMIN_URL ?? "http://localhost:5174"
const API_URL = process.env.API_URL ?? "http://127.0.0.1:3000"
const DEV_LOG = process.env.DEV_LOG ?? "/tmp/gge-dev.log"
const out = process.argv[2] ?? path.join(__dirname, "../../../../.verify-evidence", `${new Date().toISOString().replace(/[:.]/g, "-")}-client`)
require("fs").mkdirSync(out, { recursive: true })
const assert = (ok, what) => { if (!ok) throw new Error("FAILED: " + what); console.log("ok:", what) }
/** Opens an account card's "..." menu. */
const openMenu = (page, name) => page.getByRole("button", { name: `More actions for ${name}`, exact: true }).first().click()
/** Opens the account drawer on its Overview from the card's menu. */
const editAccount = async (page, name) => { await openMenu(page, name); await page.getByRole("menuitem", { name: `Edit ${name}`, exact: true }).click() }
/** The query client's staleTime in an app's api.ts, so a wait for stale data follows the app. */
const LEGAL_VERSION = require("fs").readFileSync(path.join(__dirname, "../../../../packages/contracts/src/legal.ts"), "utf8").match(/LEGAL_VERSION = "([^"]+)"/)[1]
const staleTimeOf = app => Number(require("fs").readFileSync(path.join(__dirname, `../../../../apps/${app}/src/api.ts`), "utf8").match(/staleTime: ([\d_]+)/)[1].replaceAll("_", ""))

async function axe(page, name) {
    await page.addScriptTag({ content: axeSource })
    const result = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] })).violations.map(v => `${v.id} (${v.impact}): ${v.nodes.length} node(s) e.g. ${v.nodes[0].target.join(" ")} ${v.nodes[0].html.slice(0, 160)}`))
    console.log(`axe ${name}: ${result.length ? "\n  " + result.join("\n  ") : "no WCAG A/AA violations"}`)
}

const selectShown = box => box.locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText().then(t => t.replace(/\s+/g, " ").trim())

/**
 * Opens the antd Select behind this combobox and returns its dropdown once it has settled. antd places the dropdown
 * after it mounts (it can flip from top to bottom) and slides it in, and a click that lands in that window hits where
 * the row used to be, so the dropdown stays open with the old value.
 */
async function openSelect(page, box, name) {
    await box.scrollIntoViewIfNeeded()
    await box.click()
    // A select that has just closed can swallow the click while its list fades out.
    const handle = await box.elementHandle()
    const expanded = () => page.waitForFunction(el => el.getAttribute("aria-expanded") === "true", handle, { timeout: 1500 }).then(() => true, () => false)
    if (!(await expanded()) && (await box.getAttribute("aria-expanded")) !== "true") { await box.click(); await expanded() }
    const controls = await box.getAttribute("aria-controls")
    const dropdown = controls ? page.locator(`.ant-select-dropdown:has([id="${controls}"])`) : page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last()
    await dropdown.waitFor()
    await settled(dropdown, name)
    return dropdown
}

/** Waits until the dropdown runs no motion and has kept its box and placement for a few frames. */
async function settled(dropdown, name) {
    const ok = await dropdown.evaluate(el => new Promise(resolve => {
        const deadline = performance.now() + 5000
        let last = "", still = 0
        const tick = () => {
            const r = el.getBoundingClientRect()
            const key = [r.x, r.y, r.width, r.height, el.className.match(/ant-select-dropdown-placement-\w+/)].join()
            const moving = /\bant-(slide|zoom)-\S+-(appear|enter|leave)\b/.test(el.className)
            still = !moving && key === last ? still + 1 : 0
            last = key
            if (still >= 3) return resolve(true)
            if (performance.now() > deadline) return resolve(false)
            requestAnimationFrame(tick)
        }
        tick()
    }))
    if (!ok) throw new Error(`FAILED: the dropdown of ${name} kept moving for 5 s`)
}

const isHidden = (dropdown, timeout) => dropdown.waitFor({ state: "hidden", timeout }).then(() => true, () => false)

/**
 * Picks an option of an antd Select by its text (the first one when text is empty) and checks that the select then
 * shows it. A click that leaves the dropdown open with the old value is retried once. Returns the option's text.
 * `type` types the text into the search box first.
 */
async function selectOption(page, box, name, text, { type = false } = {}) {
    const what = `"${text || "first option"}" in ${name}`
    const dropdown = await openSelect(page, box, name)
    if (type)
        await page.keyboard.type(text)
    // The list only draws the rows around the current choice, so start from its top.
    await dropdown.locator(".rc-virtual-list-holder").evaluate(el => { el.scrollTop = 0 }).catch(() => {})
    const options = dropdown.locator(".ant-select-item-option:not(.ant-select-item-option-disabled)")
    const option = text ? options.filter({ hasText: text }).first() : options.first()
    let label
    for (let attempt = 0; ; attempt++) {
        label = (await option.innerText()).trim()
        await option.click()
        if (await isHidden(dropdown, 3000))
            break
        if (attempt === 1) {
            await page.keyboard.press("Escape")
            throw new Error(`FAILED: picking ${what}: the dropdown stayed open after two clicks and the select shows "${await selectShown(box)}"`)
        }
        await settled(dropdown, name)
    }
    const shown = await selectShown(box)
    if (!shown.includes(label.replace(/\s+/g, " ")))
        throw new Error(`FAILED: picking ${what}: the select shows "${shown}", not "${label}"`)
    return label
}

/** The option texts of an antd Select. Leaves the dropdown closed. */
async function selectOptions(page, box, name) {
    const dropdown = await openSelect(page, box, name)
    const texts = await dropdown.locator(".ant-select-item-option").allInnerTexts()
    await page.keyboard.press("Escape")
    if (!(await isHidden(dropdown, 3000))) {
        await page.keyboard.press("Escape")
        if (!(await isHidden(dropdown, 3000)))
            throw new Error(`FAILED: the dropdown of ${name} stayed open after Escape`)
    }
    return texts
}

let adminCookie
/** Sets a player's bot limit through the admin API, as the seeded admin (signed in once per run). */
async function setMaxBots(username, maxBots) {
    adminCookie ??= await adminSessionCookie({ apiUrl: API_URL, adminUrl: ADMIN_URL })
    const call = async (path, body) => {
        const res = await fetch(`${API_URL}/admin/rpc/${path}`, { method: "POST", headers: { origin: ADMIN_URL, "content-type": "application/json", cookie: adminCookie }, body: JSON.stringify({ json: body }) })
        return (await res.json()).json
    }
    const user = (await call("users/list", { search: username })).items.find(u => u.username === username)
    await call("users/setMaxBots", { id: user.id, maxBots })
}

/** Fills the open add-account drawer and submits it. `beforeAdding` runs on the filled drawer first. */
async function addAccount(page, accountName, beforeAdding = async () => {}) {
    await page.getByLabel("Game account name").fill(accountName)
    await page.getByLabel("Server").click()
    await page.keyboard.type("Germany")
    await page.locator(".ant-select-item-option", { hasText: "Germany 1" }).click()
    await page.getByLabel("Game password").fill("hunter2")
    await beforeAdding()
    await page.getByRole("button", { name: "Add account", exact: true }).last().click()
    await page.getByText(`${accountName} added`).first().waitFor()
    await drawerClosed(page)
}

// The drawer keeps its own "Add account" button on screen until its close animation ends.
const drawerClosed = async page => {
    const wrapper = page.locator(".ant-drawer-content-wrapper")
    // An Escape pressed while the drawer is still sliding in is lost, so press it again if the drawer stays.
    for (let attempt = 0; attempt < 3; attempt++) {
        if (await wrapper.waitFor({ state: "hidden", timeout: 4000 }).then(() => true, () => false)) return
        await page.keyboard.press("Escape")
    }
    await wrapper.waitFor({ state: "hidden" })
}

/** The link in the newest email the dev API logged for an address (the log mailer prints every message). */
function emailedLink(address) {
    const lines = require("fs").readFileSync(DEV_LOG, "utf8").split("\n").reverse()
    for (const line of lines) {
        try {
            const entry = JSON.parse(line)
            if (entry.to === address) return entry.text.match(/https?:\/\/\S+/)[0]
        } catch {}
    }
    throw new Error(`no email logged for ${address}; start the stack with its output in ${DEV_LOG}`)
}

/** What the terminal's rendered rows show. The list is virtualised, so these are the rows in and near view. */
const sampleRows = log => log.evaluate(el => [...el.querySelectorAll(".gge-term-row")].map(row => ({
    level: row.dataset.level,
    tag: row.querySelector(".gge-term-tag")?.textContent ?? null,
    account: row.querySelector(".gge-term-acct")?.textContent ?? null,
    text: row.querySelector(".gge-term-msg")?.textContent ?? "",
})))
/** The rows once they stop changing for 400 ms, so a slow render on a loaded machine isn't read half done. */
async function termRows(log) {
    let last = JSON.stringify(await sampleRows(log)), steady = 0
    for (let i = 0; i < 60 && steady < 2; i++) {
        await new Promise(resolve => setTimeout(resolve, 200))
        const now = JSON.stringify(await sampleRows(log))
        steady = now === last ? steady + 1 : 0
        last = now
    }
    return JSON.parse(last)
}
const atBottom = log => log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight <= 8)
const rpc = (page, path, json = {}) => page.evaluate(async ([p, body]) => (await (await fetch(`/rpc/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: body }) })).json()).json, [path, json])

/** A sidebar link's name: the label, and the "Soon" tag a module that isn't built carries. */
const linkName = name => new RegExp(`^(Tab \\d+ of \\d+\\s*)?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( Soon)?$`)
/** On a phone the sidebar is a drawer behind the header's menu button. */
async function openSidebar(page) {
    if (page.viewportSize().width < 768) {
        await page.getByRole("button", { name: "Open menu" }).click()
        await page.getByRole("dialog").waitFor()
    }
}
const SIDEBAR_PAGES = ["Live view", "Offense", "Defense", "PvP", "Production & upkeep", "Account", "Virtual presets", "Discord", "Event worlds", "Store", "Trackers", "Logs", "Settings"]
const SIDEBAR_LINKS = ["Accounts", ...SIDEBAR_PAGES]
const tabNamed = (scope, name, selected) => scope.getByRole("tab", { name: new RegExp(`^(Tab \\d+ of \\d+\\s*)?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( On| Needs attention)?( Soon)?$`), ...selected !== undefined && { selected } })
/** The account card's Open link, which enters that account's Command Center. */
const openLink = (page, account = "Ironhold") => page.getByRole("article", { name: account, exact: true }).getByRole("link", { name: `Open ${account}`, exact: true })
const figuresPill = page => page.getByRole("button", { name: /^Account overview/ })
async function openFigures(page) {
    await figuresPill(page).click()
    const drawer = page.getByRole("dialog", { name: "Account overview" })
    await drawer.waitFor()
    return drawer
}
/** Opens the Command Center on an account from the account center, as a player does, and waits for its header. */
async function openAccount(page, account = "Ironhold") {
    await page.goto(CLIENT_URL)
    await openLink(page, account).click()
    await page.waitForURL(/\/a\/[^/]+\/live$/)
    await page.getByRole("combobox", { name: "Switch account" }).waitFor()
}
/** The account id in the Command Center's address. */
const accountIdOf = page => new URL(page.url()).pathname.split("/")[2]
async function sidebar(page, name) {
    if (SIDEBAR_PAGES.includes(name)) {
        await openSidebar(page)
        await page.getByRole("navigation", { name: "Modules" }).getByRole("link", { name: linkName(name) }).first().click()
        return
    }
    await searchFor(page, name)
}
async function searchFor(page, name) {
    const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
    const dialog = page.getByRole("dialog", { name: "Command palette" })
    const box = dialog.getByRole("combobox")
    for (let attempt = 0; attempt < 4 && !await box.isVisible(); attempt++) {
        await page.keyboard.press(apple ? "Meta+k" : "Control+k")
        await box.waitFor({ timeout: 3000 }).catch(() => {})
    }
    await box.fill(name)
    const option = dialog.getByRole("option").filter({ hasText: linkName(name) }).first()
    // A click that lands while the dialog is still zooming in is lost, so click again if the dialog stays.
    for (let attempt = 0; attempt < 3; attempt++) {
        await option.click()
        if (await dialog.waitFor({ state: "hidden", timeout: 4000 }).then(() => true, () => false)) return
    }
    await dialog.waitFor({ state: "hidden" })
}
const DIRTY_FOOTER = ".gge-panel-foot:has([data-state=changes])"
/** Opens every option card of the open panel, as a player reading all the settings would. */
async function openOptionCards(page) {
    await page.locator(".gge-panel-foot").waitFor()
    const closed = page.locator(".gge-panel .gge-group .gge-collapse-toggle[aria-expanded=false]:visible")
    for (let i = 0; i < 40 && await closed.count(); i++) await closed.first().click()
}
async function discardPanel(page) {
    const url = page.url()
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Cancel" }).click()
    await page.locator(DIRTY_FOOTER).waitFor({ state: "detached" })
    await page.goto(url)
    await openOptionCards(page)
}
async function openModule(page, module, account = "Ironhold") {
    await openAccount(page, account)
    await sidebar(page, module)
    await openOptionCards(page)
}

/** Opens a Store shop's Buying settings, which hold its buying plugin's panel, as a player does. */
async function openStoreSettings(page, shop, account = "Ironhold") {
    await openAccount(page, account)
    await sidebar(page, "Store")
    await page.getByRole("tab", { name: shop, exact: true }).click()
    await page.getByRole("tab", { name: shop, exact: true, selected: true }).waitFor()
    await page.getByRole("button", { name: "Buying settings" }).click()
    await page.getByRole("dialog", { name: "Buying settings" }).waitFor()
    await openOptionCards(page)
}

/** Opens a group of the Automation cards if it is closed, as a player does. */
async function openGroup(scope, name) {
    const toggle = scope.locator(".gge-auto").getByRole("button", { name: new RegExp(`^${name}`) })
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click()
}

/** The Towers page: a panel for each kingdom in the spec's order, the settings of one, and a config stored before the horse, tool and wave Selects. */
async function driveTowers(page) {
    const KINGDOMS = [["Green", "Great Empire", "attackBarronsGreatEmpire"], ["Sands", "Burning Sands", "attackBarronsBurningSands"], ["Ice", "Everwinter Glacier", "attackBarronsEverWinterGlacier"], ["Fire", "Fire Peaks", "attackBarronsFirePeaks"]]
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const stored = async plugin => (await account()).plugins[plugin] ?? { enabled: false, options: {} }
    for (const preset of await rpc(page, "virtualPresets/list"))
        await rpc(page, "virtualPresets/remove", { id: preset.id })
    for (const [, , plugin] of KINGDOMS.slice(1))
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: false, options: {} })
    await storePluginSettings({ accountName: "Ironhold", plugin: "attack", enabled: true, options: { ...(before.attack?.options ?? {}), attackLimit: "3500" } })
    await storePluginSettings({ accountName: "Ironhold", plugin: KINGDOMS[0][2], enabled: true, options: { useFeather: true, useCoin: false, useShields: true, attackWaves: "4", toolBudgetPerDay: 900 } })

    const panel = short => page.locator(`section.gge-kingdom[aria-label="${short}"]`)
    const chosen = async (scope, name) => (await scope.getByRole("combobox", { name, exact: true }).locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).trim()
    const pickOption = (scope, name, text) => selectOption(page, scope.getByRole("combobox", { name, exact: true }), name, text)
    const optionsOf = (scope, name) => selectOptions(page, scope.getByRole("combobox", { name, exact: true }), name)
    const open = async () => {
        await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`)
        await page.locator("section.gge-kingdom").first().waitFor()
        await openOptionCards(page)
        await page.waitForTimeout(300)
    }
    const saveBar = page.locator(DIRTY_FOOTER)

    await page.setViewportSize(WIDE_VIEW)
    await openAccount(page)
    await sidebar(page, "Towers")
    await panel("Green").waitFor()
    const heads = await page.locator("section.gge-kingdom > .gge-collapse-head .gge-collapse-toggle").allInnerTexts()
    assert(JSON.stringify(heads.map(text => text.replace(/\s+/g, " ").trim())) === JSON.stringify(KINGDOMS.map(([short, full], kid) => `${short} ${full} KID ${kid}`)),
        `the kingdoms come in the spec's order with their ids: ${heads.map(text => text.replace(/\s+/g, " ").trim()).join(" | ")}`)
    await open()
    assert(await panel("Green").getByRole("checkbox", { name: "Enable Green" }).isChecked(), "Green, which is on, has its box ticked")
    assert(await panel("Green").locator(":scope > .gge-collapse-head .gge-collapse-toggle").getAttribute("aria-expanded") === "true" && await panel("Ice").locator(":scope > .gge-collapse-head .gge-collapse-toggle").getAttribute("aria-expanded") === "false",
        "a kingdom that is on is open and one that is off is closed")
    assert(await page.locator(".gge-module-plugin-row").count() === 0, "the kingdoms' switches are in their headers, not repeated in the status card")

    const green = panel("Green")
    assert(await chosen(green, "Horse") === "Feather", "a config stored with Use fast horse feathers shows Horse as Feather")
    assert(await chosen(green, "Tools") === "Ladders, rams and mantlets", "stored wall tools and flank tools show as Ladders, rams and mantlets")
    assert(await chosen(green, "Waves") === "4 waves", "the stored text 4 shows as 4 waves")
    assert(await saveBar.count() === 0, "reading the old config changes nothing by itself")
    assert(await green.locator("[data-army-summary]").innerText() === "L·F·R+CY · 4w · Ladders, rams and mantlets", `the army line sums the old config up: ${await green.locator("[data-army-summary]").innerText()}`)

    const castles = await optionsOf(green, "Castle to attack from")
    assert(castles.length === 2 && castles[0].startsWith("Main castle · Ironhold (412:288)") && castles[1].startsWith("Outpost · Ironhold Watch (430:301)") && !castles.some(text => text.includes("Frostgate")), `Green's source castle lists only its own castles, each named by what it is: ${castles.join(" | ")}`)
    await pickOption(green, "Castle to attack from", "Ironhold Watch")

    const radius = green.locator(".ant-form-item", { has: page.getByText("Search radius", { exact: true }) })
    const slider = radius.getByRole("slider", { name: "Search radius" })
    assert(await slider.getAttribute("aria-valuenow") === "50" && await radius.getByRole("spinbutton").inputValue() === "50", "Search radius starts at 50 on the slider and in the field")
    await radius.getByRole("spinbutton").fill("80")
    await radius.getByRole("spinbutton").blur()
    assert(await slider.getAttribute("aria-valuenow") === "80", "typing 80 moves the slider")
    await slider.focus()
    await page.keyboard.press("ArrowRight")
    assert(await radius.getByRole("spinbutton").inputValue() === "81", "an arrow key on the slider moves the field to 81")
    assert(await green.getByRole("slider", { name: "Most attacks a day" }).count() === 1, "Most attacks a day has a slider beside its field")
    assert(await page.getByText("Tool budget a day").count() === 0, "the daily tool budget is gone from the page")
    await green.locator(".ant-form-item", { has: page.getByText("Most attacks a day", { exact: true }) }).getByRole("spinbutton").fill("25")
    await pickOption(green, "Tower filter", "Non-maxed only")

    const sands = panel("Sands")
    await sands.getByRole("checkbox", { name: "Enable Sands" }).check()
    assert(await sands.locator(":scope > .gge-collapse-head .gge-collapse-toggle").getAttribute("aria-expanded") === "true", "ticking Sands opens it")
    assert(await sands.getByText("This account has no castle in Burning Sands").isVisible() && await sands.locator("form").count() === 0, "a kingdom the account holds no castle in says so and shows no settings")
    await sands.getByRole("checkbox", { name: "Enable Sands" }).uncheck()

    const ice = panel("Ice")
    await ice.getByRole("checkbox", { name: "Enable Ice" }).check()
    await openOptionCards(page)
    const iceCastles = await optionsOf(ice, "Castle to attack from")
    assert(iceCastles.length === 1 && iceCastles[0].includes("Frostgate"), `Ice's source castle lists Frostgate alone: ${iceCastles.join(" | ")}`)
    assert(await chosen(ice, "Horse") === "Coin horse", "Ice starts on the coin horse")
    await green.getByRole("button", { name: "Apply to all kingdoms" }).click()
    await page.getByText("Horse copied to every kingdom").first().waitFor()
    assert(await chosen(ice, "Horse") === "Feather", "Apply to all kingdoms copies Green's horse to Ice")
    assert(!(await ice.getByText("Feather beyond", { exact: true }).isVisible()), "Feather beyond is hidden while the horse is Feather")
    await pickOption(ice, "Horse", "By distance")
    await ice.getByText("Feather beyond", { exact: true }).waitFor()
    assert(true, "choosing By distance shows Feather beyond")
    await pickOption(ice, "Horse", "Feather")
    await ice.getByText("Feather beyond", { exact: true }).waitFor({ state: "hidden" })
    assert(true, "going back to Feather hides it again")

    // Commanders: Ironhold has 18, which the seeded bot report says.
    const picker = page.locator("[data-commander-picker]")
    assert(await picker.locator("[data-order]").innerText() === "None picked: the bot sends any of your commanders, in the order that suits each attack." && await picker.locator(".gge-commander-tile[aria-pressed=true]").count() === 0, "the commander picker starts with no tile picked, so the player picks")
    assert(await picker.getByText("You have 18 commanders (positions 1–18).", { exact: false }).isVisible() && await picker.locator(".gge-commander-tile[data-beyond]").count() === 32, "the picker names the account's real range and dims the tiles past it")
    assert(await page.getByLabel("Commanders to use", { exact: true }).count() === 0, "no kingdom has a commander text field of its own")
    assert(await page.getByRole("complementary", { name: "Setup checks" }).count() === 0, "Towers has no Setup checks panel")
    await axe(page, "towers 1440")
    await page.screenshot({ path: `${out}/70-towers-1440.png`, fullPage: true })

    await saveBar.getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const savedGreen = await stored(KINGDOMS[0][2]), savedIce = await stored(KINGDOMS[2][2]), savedSands = await stored(KINGDOMS[1][2])
    const sorted = options => JSON.stringify(Object.entries(options).sort(([a], [b]) => a.localeCompare(b)))
    assert(sorted(savedGreen.options) === sorted({ sourceCastle: { kingdom: 0, id: 1002 }, towerFilter: 2, searchRadius: 81, maxPerDay: 25, horse: 2, tools: 2, attackWaves: 4 }),
        `Green saves the new options and none of the old ones, the old tool budget included: ${JSON.stringify(savedGreen.options)}`)
    assert(savedIce.enabled && savedIce.options.horse === 2 && !savedSands.enabled && savedSands.options.horse === 2, "each kingdom saves by itself: Ice on with the feather, Sands still off")
    await open()
    assert(await chosen(panel("Green"), "Tower filter") === "Non-maxed only" && await panel("Green").getByRole("slider", { name: "Search radius" }).getAttribute("aria-valuenow") === "81"
        && await panel("Ice").getByRole("checkbox", { name: "Enable Ice" }).isChecked(), "the saved kingdoms come back after a reload")

    const global = page.locator(".ant-card", { has: page.getByText("All kingdoms", { exact: true }) })
    assert((await global.getByText(/attacks in 24 hours/).innerText()).startsWith("3500"), "the Global card shows the account's daily cap")
    assert(await global.getByText(/ask for .* attacks a day between them/).count() === 0, "the kingdoms' 25 attacks a day fit under the account's cap, so the card says nothing about it")
    await panel("Green").locator(".ant-form-item", { has: page.getByText("Most attacks a day", { exact: true }) }).getByRole("spinbutton").fill("3900")
    assert(await global.getByText("The kingdoms that are on ask for 3900 attacks a day between them. The account's cap of 3500 still holds.").isVisible(), "kingdoms that ask for more than the account's cap get a warning on the card")
    await discardPanel(page)
    assert(await global.getByRole("link", { name: "Change it in Account settings" }).getAttribute("href") === `/a/${ironhold.id}/settings`, "and links to Account settings")
    const soon = await global.locator("li[data-soon]").allInnerTexts()
    assert(soon.length === 3 && soon.every(text => text.includes("Coming soon")) && ["Loot priority", "Stop after a defeat", "Speed bonus"].every((name, i) => soon[i].startsWith(name)),
        "loot priority, stop after a defeat and the speed bonus are listed as coming soon; VIP commanders moved to the picker")
    assert(await global.locator("input, button, [role=switch], [role=combobox]").count() === 0, "what is coming soon has no control to set")

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Towers at 390")
    await axe(page, "towers 390")
    await page.screenshot({ path: `${out}/70-towers-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    const made = await rpc(page, "virtualPresets/create", { name: "Towers, ranged first", plan: { kind: "manual", waves: Array.from({ length: 4 }, () => ({ kind: "preset", preset: 0 })), ast: [null, null, null], rw: [{ item: 1, amount: 40 }, ...Array(7).fill(null)] } })
    await page.goto(`${CLIENT_URL}/m/virtual-presets?account=${ironhold.id}`)
    await page.getByRole("button", { name: "Duplicate Towers, ranged first" }).click()
    await page.getByText("Towers, ranged first (copy) added").first().waitFor()
    const presets = await rpc(page, "virtualPresets/list")
    const copy = presets.find(preset => preset.name === "Towers, ranged first (copy)")
    assert(presets.length === 2 && copy && copy.id !== made.id && JSON.stringify(copy.plan) === JSON.stringify(made.plan), "Duplicate adds a second preset with the same waves under a name of its own")
    await axe(page, "virtual presets with a copy 1440")
    await page.screenshot({ path: `${out}/71-preset-duplicate-1440.png` })
    for (const preset of presets) await rpc(page, "virtualPresets/remove", { id: preset.id })

    await rpc(page, "account/setLocale", { locale: "ar" })
    await open()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the Towers page is right to left")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Towers in Arabic at 1440")
    await axe(page, "towers ar 1440")
    await page.screenshot({ path: `${out}/72-towers-ar-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Towers in Arabic at 390")
    await axe(page, "towers ar 390")
    await page.screenshot({ path: `${out}/72-towers-ar-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await rpc(page, "account/setLocale", { locale: null })
    for (const [, , plugin] of KINGDOMS)
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: Boolean(before[plugin]?.enabled), options: before[plugin]?.options ?? {} })
    await storePluginSettings({ accountName: "Ironhold", plugin: "attack", enabled: Boolean(before.attack?.enabled), options: before.attack?.options ?? {} })
    assert(JSON.stringify((await account()).plugins[KINGDOMS[0][2]] ?? null) === JSON.stringify(before[KINGDOMS[0][2]] ?? { enabled: false, options: {} }) || !before[KINGDOMS[0][2]], "Ironhold's tower settings are back as they were")
}

/**
 * The Phase C attack pages: Nomads and Samurai, Khan, Green Berimond and Storms. Each opens on a config stored before
 * its new options, shows what that config always meant, takes a new choice, saves it and shows it again after a reload.
 */
async function drivePhaseC(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const before = (await account()).plugins
    const stored = async plugin => (await account()).plugins[plugin] ?? { enabled: false, options: {} }
    const OLD = {
        attackNomads: { useFeather: true },
        attackKhan: { wavesTillChests: "2" },
        attackBerimondInvasion: { wavesTillChests: "4", reputation: true },
        attackStormForts: { buyDecoration: true },
    }
    for (const [plugin, options] of Object.entries(OLD))
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: false, options })

    const chosen = async name => (await page.getByRole("combobox", { name, exact: true }).first().locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).trim()
    const pickOption = (name, text) => selectOption(page, page.getByRole("combobox", { name, exact: true }).first(), name, text)
    const number = label => page.locator(".ant-form-item:visible", { has: page.getByText(label, { exact: true }) }).getByRole("spinbutton").first()
    const save = async () => {
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
    }
    const shots = async (file, what) => {
        await axe(page, `${what} 1440`)
        await page.screenshot({ path: `${out}/${file}-1440.png`, fullPage: true })
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, `no horizontal overflow on ${what} at 390`)
        await axe(page, `${what} 390`)
        await page.screenshot({ path: `${out}/${file}-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)
    }

    await openModule(page, "Nomads, Samurai and Daimyo")
    assert(await chosen("Camps to attack") === "Cycle mode with time skips (classic)", "a Nomads config stored before the target options cycles the camps with skips")
    assert(!(await page.getByText("Camp X", { exact: true }).first().isVisible()), "the camp's coordinates are hidden while every camp is attacked")
    await pickOption("Camps to attack", "Skip mode: one camp, uses time skips")
    await page.getByText("Camp X", { exact: true }).first().waitFor()
    await number("Camp X").fill("640")
    await number("Camp Y").fill("12")
    assert(await page.getByRole("radio", { name: "Autofill" }).first().isChecked(), "the army starts on Autofill")
    await save()
    const nomads = (await stored("attackNomads")).options
    assert(nomads.targetMode === 2 && nomads.targetX === 640 && nomads.targetY === 12 && nomads.horse === 2 && !("useFeather" in nomads), `Nomads saves one camp at 640:12 and the old feather as the Horse choice: ${JSON.stringify(nomads)}`)
    await openModule(page, "Nomads, Samurai and Daimyo")
    assert(await chosen("Camps to attack") === "Skip mode: one camp, uses time skips" && await number("Camp X").inputValue() === "640", "the one camp comes back after a reload")
    await shots("80-nomads", "nomads")

    await openModule(page, "Khan")
    assert(await chosen("Rage waves") === "1 wave" && await chosen("Tablet chest waves") === "Every later wave", "a stored wavesTillChests of 2 shows as one rage wave, then chests in every later wave")
    const khanSummary = await page.locator("[data-army-summary]").innerText()
    assert(khanSummary === "L·F·R+CY · all waves · Event tools", `the army line says event tools go while no tool option is on: ${khanSummary}`)
    const khanShutoff = await page.getByLabel("Stop at this score", { exact: true }).inputValue()
    assert(khanShutoff === "", `Khan's score shutoff starts empty, so the chain has no limit (${khanShutoff})`)
    await page.getByRole("checkbox", { name: "Tablets only: never taunt the Khan" }).check()
    await number("Pause hits at this many incoming Khan attacks").fill("120")
    assert(await number("Flaming arrows").inputValue() === "0", "the defence stock starts at 0, which buys nothing")
    await number("Flaming arrows").fill("500")
    const keepDefence = () => page.getByRole("checkbox", { name: "Refill the defence after each Khan attack" })
    assert(!(await keepDefence().isChecked()), "refilling the defence starts off")
    assert(await page.getByText("back to the layout they held when the plugin started", { exact: false }).isVisible(), "the defence refill's help says it restores the layout set in the game")
    await keepDefence().check()
    await save()
    const khan = (await stored("attackKhan")).options
    assert(khan.rageWaves === 1 && khan.tabletsOnly === true && khan.pauseAtTaunts === 120 && khan.stockFlamingArrows === 500 && khan.keepDefence === true && !("wavesTillChests" in khan), `Khan saves the new options and drops the old key: ${JSON.stringify(khan)}`)
    await openModule(page, "Khan")
    assert(await page.getByRole("checkbox", { name: "Tablets only: never taunt the Khan" }).isChecked() && await number("Pause hits at this many incoming Khan attacks").inputValue() === "120" && await keepDefence().isChecked(), "Khan's choices come back after a reload")
    await shots("81-khan", "khan")

    await openModule(page, "Green Berimond")
    assert(await chosen("Camp side") === "All camps" && await chosen("Event tools from") === "Wave 2", "a stored Berimond config attacks all camps, with event tools from the second wave as it always did")
    await pickOption("Camp side", "Red camps only")
    await save()
    const berimond = (await stored("attackBerimondInvasion")).options
    assert(berimond.campSide === 1 && berimond.reputation === true && !("wavesTillChests" in berimond), `Berimond saves the red side and drops the unread key: ${JSON.stringify(berimond)}`)
    await openModule(page, "Green Berimond")
    assert(await chosen("Camp side") === "Red camps only", "the camp side comes back after a reload")
    await shots("82-berimond", "green berimond")

    await openModule(page, "Storms")
    assert(await chosen("Decoration") === "Whale Lagoon" && await chosen("Fort order") === "Highest level first", "the old Buy decoration checkbox shows as the Whale Lagoon, and forts go by level")
    await pickOption("Fort order", "Nearest first")
    await pickOption("Decoration", "Tide Garden")
    await page.getByRole("checkbox", { name: "Buy 5-hour skips" }).check()
    await number("Scaling ladders").fill("2000")
    await save()
    const storms = (await stored("attackStormForts")).options
    assert(storms.fortOrder === 1 && storms.decoration === 2 && storms.buySkips5h === true && storms.stockLadders === 2000 && !("buyDecoration" in storms), `Storms saves the new options and drops the old key: ${JSON.stringify(storms)}`)
    await openModule(page, "Storms")
    assert(await chosen("Decoration") === "Tide Garden" && await number("Scaling ladders").inputValue() === "2000", "the Storm choices come back after a reload")
    await shots("83-storms", "storms")
    await page.getByRole("tab", { name: /Mead/ }).click()
    await page.getByText("Send mead when it lasts less than", { exact: true }).waitFor()
    assert(await number("Send mead when it lasts less than").inputValue() === "2.1", "the mead tab shows the threshold the plugin always used")
    await page.screenshot({ path: `${out}/83-storms-mead-1440.png`, fullPage: true })

    await rpc(page, "account/setLocale", { locale: "ar" })
    for (const [id, file] of [["nom-sam-daimyo", "80-nomads"], ["khan", "81-khan"], ["green-berimond", "82-berimond"], ["storms", "83-storms"]]) {
        await page.goto(`${CLIENT_URL}/m/${id}?account=${(await account()).id}`)
        await page.locator(".gge-panel-foot").waitFor()
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl" && await overflowOf(page) <= 0, `${id} is right to left in Arabic with no overflow at 1440`)
        await axe(page, `${id} ar 1440`)
        await page.screenshot({ path: `${out}/${file}-ar-1440.png`, fullPage: true })
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, `no horizontal overflow on ${id} in Arabic at 390`)
        await axe(page, `${id} ar 390`)
        await page.screenshot({ path: `${out}/${file}-ar-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)
    }
    await rpc(page, "account/setLocale", { locale: null })
    for (const plugin of Object.keys(OLD))
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: Boolean(before[plugin]?.enabled), options: before[plugin]?.options ?? {} })
}

/**
 * The Send food tab of Storms: a mead config saved before the food sender still shows and is never touched, the food
 * tab opens on its defaults, and a new threshold with Log only saves, reads back through the API and survives a reload.
 */
async function driveStormFood(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const before = (await account()).plugins
    const stored = async plugin => (await account()).plugins[plugin] ?? { enabled: false, options: {} }
    const MEAD = { refillBelowHours: 3, sourceReserve: 5000 }
    await storePluginSettings({ accountName: "Ironhold", plugin: "meadReplaceStorm", enabled: true, options: MEAD })
    await storePluginSettings({ accountName: "Ironhold", plugin: "foodSendStorm", enabled: false, options: {} })

    const number = label => page.locator(".ant-form-item:visible", { has: page.getByText(label, { exact: true }) }).getByRole("spinbutton").first()
    const skips = () => page.getByRole("checkbox", { name: "Skip a transfer that would land after the food runs out" })
    const logOnly = () => page.getByRole("checkbox", { name: "Log only: write the transfer to the log instead of sending it" })
    const foodTab = async () => {
        await page.getByRole("tab", { name: "Send food" }).click()
        await page.getByText("Send food when it lasts less than", { exact: true }).waitFor()
    }

    await openModule(page, "Storms")
    await page.getByRole("tab", { name: /Mead/ }).click()
    await page.getByText("Send mead when it lasts less than", { exact: true }).waitFor()
    const meadShown = [await number("Send mead when it lasts less than").inputValue(), await number("Mead the main castle keeps").inputValue()]
    assert(Number(meadShown[0]) === 3 && meadShown[1].replace(/\D/g, "") === "5000", `the mead tab shows the mead settings saved before the food sender: ${meadShown}`)
    await foodTab()
    assert(await number("Send food when it lasts less than").inputValue() === "2.1", "the food threshold starts at 2.1 hours")
    assert(await skips().isChecked() && !(await logOnly().isChecked()), "time skips start on and Log only starts off")
    assert(await page.getByText("Castles that send food", { exact: true }).first().isVisible(), "the food tab lists the castles that send food")
    assert(await page.getByText("never rubies", { exact: false }).first().isVisible(), "the skip help says the bot never spends rubies")
    await number("Send food when it lasts less than").fill("4")
    await logOnly().check()
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const food = (await stored("foodSendStorm")).options
    assert(food.foodRefillBelowHours === 4 && food.foodDryRun === true, `the food tab saves the threshold and Log only: ${JSON.stringify(food)}`)
    const mead = (await stored("meadReplaceStorm")).options
    assert(mead.refillBelowHours === 3 && mead.sourceReserve === 5000, `saving the food tab leaves the mead settings as they were: ${JSON.stringify(mead)}`)

    await openModule(page, "Storms")
    await foodTab()
    assert(Number(await number("Send food when it lasts less than").inputValue()) === 4 && await logOnly().isChecked(), "the food choices come back after a reload")
    await axe(page, "storms send food 1440")
    await page.screenshot({ path: `${out}/84-storms-food-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Send food tab at 390")
    await axe(page, "storms send food 390")
    await page.screenshot({ path: `${out}/84-storms-food-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    for (const plugin of ["meadReplaceStorm", "foodSendStorm"])
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: Boolean(before[plugin]?.enabled), options: before[plugin]?.options ?? {} })
}

/**
 * The Nomads and Samurai tabs of the event camp page: configs stored with the old horse, tool and score options show
 * as the same choices, the mode shows and hides the camp's coordinates and the skip types, the autofill options save
 * and come back, and the All events card.
 */
async function driveEventCamps(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const stored = async plugin => (await account()).plugins[plugin] ?? { enabled: false, options: {} }
    await storePluginSettings({ accountName: "Ironhold", plugin: "attackNomads", enabled: true, options: { useFeather: true, scoreShutoff: "5000", lowValueChests: true } })
    await storePluginSettings({ accountName: "Ironhold", plugin: "attackSamurai", enabled: false, options: { noChests: true, useCoin: true, scoreShutoff: "" } })

    const tab = () => page.locator(".gge-panel").getByRole("tabpanel")
    const chosen = async name => (await tab().getByRole("combobox", { name, exact: true }).locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).trim()
    const dropdownOf = name => openSelect(page, tab().getByRole("combobox", { name, exact: true }), name)
    const pickOption = (name, text) => selectOption(page, tab().getByRole("combobox", { name, exact: true }), name, text)
    const optionsOf = name => selectOptions(page, tab().getByRole("combobox", { name, exact: true }), name)
    const field = label => tab().locator(".ant-form-item", { has: page.getByText(label, { exact: true }) })
    const number = label => field(label).getByRole("spinbutton").first()
    const shown = label => tab().getByText(label, { exact: true }).first().isVisible()
    const summary = () => tab().locator("[data-army-summary]").innerText()
    const saveBar = page.locator(DIRTY_FOOTER)
    const open = async () => {
        await page.goto(`${CLIENT_URL}/m/nom-sam-daimyo?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await page.waitForTimeout(300)
    }
    const SKIP_TYPES = "Time skips the bot may use"

    await page.setViewportSize(WIDE_VIEW)
    await openModule(page, "Nomads, Samurai and Daimyo")
    await open()
    const tabs = await page.locator(".gge-panel").getByRole("tab").allInnerTexts()
    assert(JSON.stringify(tabs) === JSON.stringify(["Attack Nomads", "Attack Samurai", "Attack Daimyo"]), `each event has a tab of its own: ${tabs.join(" | ")}`)

    assert(await chosen("Camps to attack") === "Cycle mode with time skips (classic)", "a Nomads config stored before the modes stays on every camp with time skips")
    assert(await chosen("Event difficulty") === "Highest unlocked difficulty", "a config stored without a difficulty shows the highest unlocked one")
    assert(await chosen("Horse") === "Feather", "a config stored with Use fast horse feathers shows Horse as Feather")
    assert(await chosen("Tools") === "Wave 1 tools and event boosters", "a config stored with event tools allowed shows Tools as wave 1 tools and event boosters")
    assert(await number("Stop at this score").inputValue() === "5000", "the score stored as the text 5000 shows as the number 5000")
    assert(await number("Attacks per run").inputValue() === "0" && await number("Minimum troops").inputValue() === "0" && await chosen("Waves") === "All waves", "attacks per run, minimum troops and waves start on no limit, 0 and all waves")
    for (const side of ["Attack left flank", "Attack middle", "Attack right flank", "Attack courtyard"])
        assert(await tab().getByRole("checkbox", { name: side }).isChecked(), `${side} starts ticked`)
    assert(await summary() === "L·F·R+CY · all waves · Wave 1 tools and event boosters", `the Nomads army line names the default tools choice: ${await summary()}`)
    assert(await saveBar.count() === 0, "reading the old config changes nothing by itself")

    assert(!(await shown("Camp X")) && await shown(SKIP_TYPES), "the classic mode hides the camp's coordinates and shows the skip types")
    await pickOption("Camps to attack", "Cycle mode: every camp nearby, no skips")
    await tab().getByText(SKIP_TYPES, { exact: true }).first().waitFor({ state: "hidden" })
    assert(!(await shown("Camp X")), "Cycle mode hides the skip types and the camp's coordinates")
    await pickOption("Camps to attack", "Skip mode: one camp, uses time skips")
    await tab().getByText("Camp X", { exact: true }).first().waitFor()
    assert(await shown("Camp Y") && await shown(SKIP_TYPES), "Skip mode shows Camp X, Camp Y and the skip types")
    await number("Camp X").fill("640")
    await number("Camp Y").fill("12")

    // The list draws only the choices in view. Keeping the game's own difficulty is one step above the last choice.
    const difficulties = await dropdownOf("Event difficulty")
    await page.keyboard.press("ArrowUp")
    await page.keyboard.press("Enter")
    await difficulties.waitFor({ state: "hidden" })
    assert(await chosen("Event difficulty") === "Keep the game's current difficulty", "the difficulty list offers keeping the game's own difficulty")
    const castles = await optionsOf("Castle to attack from")
    assert(castles.length === 2 && castles[0].startsWith("Main castle · Ironhold") && castles[1].startsWith("Outpost · Ironhold Watch"), `the source castle lists only the Great Empire's castles: ${castles.join(" | ")}`)
    await pickOption("Castle to attack from", "Ironhold Watch")
    await number("Attacks per run").fill("5")

    assert(!(await shown("Feather beyond")), "Feather beyond is hidden while the horse is Feather")
    await pickOption("Horse", "By distance")
    await tab().getByText("Feather beyond", { exact: true }).first().waitFor()
    assert(await number("Feather beyond").inputValue() === "15", "choosing By distance shows Feather beyond, at 15")
    assert(await field("Feather beyond").getByText("clicks", { exact: true }).isVisible() && await tab().getByText("tiles", { exact: true }).count() === 0, "Feather beyond counts in clicks, not tiles")

    assert(JSON.stringify(await optionsOf("Tools")) === JSON.stringify(["No tools", "Wave 1 tools only", "Wave 1 tools and event boosters"]), "Tools offers no tools, wave 1 tools, and wave 1 tools with event boosters")
    await pickOption("Tools", "No tools")
    await pickOption("Waves", "2 waves")
    await number("Minimum troops").fill("300")
    await tab().getByRole("checkbox", { name: "Attack courtyard" }).uncheck()
    assert(await summary() === "L·F·R · 2w · No tools", `the army line follows the autofill options: ${await summary()}`)
    assert(await tab().getByRole("radio", { name: "Autofill" }).isChecked() && await tab().locator(".ant-modal, [role=dialog]").count() === 0, "the autofill options sit on the page under the Autofill switch, with no pop-up")

    await tab().getByRole("button", { name: "Apply to all events" }).click()
    await page.getByText("Horse copied to every event").first().waitFor()
    await page.getByRole("tab", { name: /Attack Samurai/ }).click()
    await page.locator("[id$=panel-attackNomads]").waitFor({ state: "hidden" })
    await tab().getByRole("combobox", { name: "Horse", exact: true }).waitFor()
    assert(await chosen("Horse") === "By distance", "Apply to all events copies the Nomads horse to Samurai")
    assert(await chosen("Tools") === "Wave 1 tools only", "a Samurai config stored with Don't use event tools shows Tools as wave 1 tools only")
    assert(await summary() === "L·F·R+CY · all waves · Wave 1 tools only", `the Samurai army line names its tools choice: ${await summary()}`)
    assert(await number("Stop at this score").inputValue() === "0", "a score stored as empty text shows as 0, which is no limit")
    assert((await optionsOf("Castle to attack from")).length === 2, "Samurai picks from the same castles")
    await page.getByRole("tab", { name: /Attack Nomads/ }).click()
    await page.locator("[id$=panel-attackSamurai]").waitFor({ state: "hidden" })

    const card = page.locator(".ant-card", { has: page.getByText("All events", { exact: true }) })
    assert((await card.getByText(/attacks in 24 hours/).innerText()).startsWith("4500"), "the All events card shows the account's daily cap")
    assert(await card.getByRole("link", { name: "Change it in Account settings" }).getAttribute("href") === `/a/${ironhold.id}/settings`, "and links to Account settings")
    const picker = page.locator("[data-commander-picker]")
    assert(await picker.getByText("One list for every attack on this page.", { exact: false }).isVisible() && await picker.getByText("You have 18 commanders (positions 1–18).", { exact: false }).isVisible(),
        "one commander picker serves both events and names the account's 18 commanders")
    const soon = await card.locator("li[data-soon]").allInnerTexts()
    assert(soon.length === 2 && soon.every(text => text.includes("Coming soon")) && ["Stop after a defeat", "Nomad Advisor"].every((name, i) => soon[i].startsWith(name)),
        "stop after a defeat and the Nomad Advisor are listed as coming soon; VIP commanders moved to the picker")
    assert(await card.locator("input, button, [role=switch], [role=combobox]").count() === 0, "what is coming soon has no control to set")
    await axe(page, "event camps 1440")
    await page.screenshot({ path: `${out}/90-event-camps-1440.png`, fullPage: true })

    await saveBar.getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const sorted = options => JSON.stringify(Object.entries(options).sort(([a], [b]) => a.localeCompare(b)))
    const nomads = await stored("attackNomads"), samurai = await stored("attackSamurai")
    const wanted = { targetMode: 2, targetX: 640, targetY: 12, eventDifficulty: 12, sourceCastle: { kingdom: 0, id: 1002 }, attacksPerRun: 5, scoreShutoff: 5000, tools: 0, attackWaves: 2, minTroops: 300, attackCourtyard: false, lowValueChests: true }
    assert(nomads.enabled && sorted(nomads.options) === sorted(wanted), `Nomads saves the new options and none of the old ones: ${JSON.stringify(nomads.options)}`)
    assert(!samurai.enabled && sorted(samurai.options) === sorted({ tools: 1 }), `Samurai saves by itself, with its old options as choices: ${JSON.stringify(samurai.options)}`)

    await open()
    assert(await chosen("Camps to attack") === "Skip mode: one camp, uses time skips" && await number("Camp X").inputValue() === "640" && await number("Camp Y").inputValue() === "12", "the mode and the camp come back after a reload")
    assert(await chosen("Event difficulty") === "Keep the game's current difficulty" && (await chosen("Castle to attack from")).startsWith("Outpost · Ironhold Watch"), "the difficulty and the source castle come back")
    assert(await chosen("Horse") === "By distance" && await chosen("Tools") === "No tools" && await chosen("Waves") === "2 waves" && await number("Minimum troops").inputValue() === "300" && await number("Attacks per run").inputValue() === "5",
        "the horse, tools, waves, minimum troops and attacks per run come back")
    assert(!(await tab().getByRole("checkbox", { name: "Attack courtyard" }).isChecked()) && await tab().getByRole("checkbox", { name: "Attack left flank" }).isChecked(), "the sides come back: courtyard off, left on")
    assert(await summary() === "L·F·R · 2w · No tools", "and the army line says the same after the reload")
    await page.screenshot({ path: `${out}/91-event-camps-saved-1440.png`, fullPage: true })

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the event camps at 390")
    await axe(page, "event camps 390")
    await page.screenshot({ path: `${out}/90-event-camps-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "account/setLocale", { locale: "ar" })
    await open()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the event camp page is right to left")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the event camps in Arabic at 1440")
    await axe(page, "event camps ar 1440")
    await page.screenshot({ path: `${out}/92-event-camps-ar-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the event camps in Arabic at 390")
    await axe(page, "event camps ar 390")
    await page.screenshot({ path: `${out}/92-event-camps-ar-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await rpc(page, "account/setLocale", { locale: null })
    for (const plugin of ["attackNomads", "attackSamurai"])
        await storePluginSettings({ accountName: "Ironhold", plugin, enabled: Boolean(before[plugin]?.enabled), options: before[plugin]?.options ?? {} })
}

/** The account drawer's Logs tab and the Logs page, as the seeded demo player, in English. */
async function driveLogs(page) {
    const searchOf = () => new URL(page.url()).searchParams
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    const accounts = await rpc(page, "accounts/list")
    const idOf = name => accounts.find(a => a.name === name).id
    const unique = () => 100000 + Math.floor(Math.random() * 900000)

    const mine = unique(), theirs = unique()
    await insertLogLine({ accountName: "Ironhold", level: 0, plugin: "feast", parts: ["consumed", mine] })
    await insertLogLine({ accountName: "Ravenmoor", level: 0, plugin: "feast", parts: ["consumed", theirs] })
    await editAccount(page, "Ironhold")
    await page.getByRole("tab", { name: "Logs" }).click()
    const drawer = page.getByRole("dialog")
    const drawerLog = drawer.getByRole("log", { name: "Bot log" })
    await drawerLog.getByText(`Feasts used this much food: ${mine}`).waitFor()
    const facets = await rpc(page, "logs/facets")
    const ironholdCount = facets.accounts.find(a => a.name === "Ironhold").count
    assert(await drawerLog.getByText(`Feasts used this much food: ${theirs}`).count() === 0, "the drawer's Logs tab shows Ironhold's new line and not Ravenmoor's")
    assert((await drawer.locator(".ant-segmented-item", { hasText: "All" }).innerText()).includes(String(ironholdCount)), `the drawer counts Ironhold's ${ironholdCount} lines, not every account's`)
    assert((await termRows(drawerLog)).every(row => row.account === null), "the drawer's terminal has no account column")
    await drawer.locator(".ant-segmented-item", { hasText: "Warning" }).click()
    await page.waitForTimeout(300)
    const warnings = await termRows(drawerLog)
    assert(warnings.length > 0 && warnings.every(row => row.level === "1"), "the drawer's level filter leaves only warnings")
    await axe(page, "account drawer logs")
    await page.screenshot({ path: `${out}/14-account-logs.png` })
    await page.keyboard.press("Escape")

    await page.setViewportSize({ width: 1440, height: 900 })
    await sidebar(page, "Logs")
    await page.waitForURL(/\/logs$/)
    const log = page.getByRole("log", { name: "Bot log" })
    const count = page.locator(".gge-logs-count")
    const showing = n => count.filter({ hasText: new RegExp(`^${n.toLocaleString("en")} of `) }).waitFor()
    // The URL changes at once, the list a moment later; a person clicks what the list shows.
    const showingAll = () => count.filter({ hasText: /^([\d,]+) of \1 lines$/ }).waitFor()
    await log.locator(".gge-term-row").first().waitFor()
    const all = await rpc(page, "logs/facets")
    await count.filter({ hasText: `${all.total.toLocaleString("en")} of ${all.total.toLocaleString("en")} lines` }).waitFor()
    assert(true, `the Logs nav item opens /logs with every line counted: ${all.total} of ${all.total}`)
    const rows = await termRows(log)
    assert(new Set(rows.map(r => r.account)).size > 1 && rows.every(r => r.tag?.startsWith("[")), "lines from several accounts show with a tag and an account chip")
    assert(await atBottom(log) && rows.at(-1).text.length > 0, "the newest line sits at the bottom")
    await page.screenshot({ path: `${out}/logs-1440.png` })

    const feed = await rpc(page, "logs/feed", { limit: 500 })
    await page.getByLabel("Filter text").fill("consumed")
    await page.waitForFunction(() => new URL(location.href).searchParams.get("q") === "consumed")
    const consumed = feed.filter(l => l.message.toLowerCase().includes("consumed")).length
    await showing(consumed)
    assert((await termRows(log)).every(r => r.text.toLowerCase().includes("consumed")), `the text filter narrows the list to ${consumed} lines and puts q=consumed in the URL`)
    await page.getByLabel("Filter text").fill("")
    await page.locator(".gge-logs-filters .ant-segmented-item", { hasText: "Error" }).click()
    await page.waitForFunction(() => new URL(location.href).searchParams.get("level") === "2")
    const errors = all.levels.find(l => l.level === 2).count
    await showing(errors)
    assert((await termRows(log)).every(r => r.level === "2"), `the Error level leaves the ${errors} errors and puts level=2 in the URL`)
    await page.getByRole("button", { name: "Clear filters" }).first().click()
    await page.waitForFunction(() => location.search === "")
    await showingAll()
    assert(true, "Clear filters empties the URL")

    await page.getByLabel("Tags").click()
    await page.locator(".ant-select-item-option", { hasText: "feast" }).click()
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => new URL(location.href).searchParams.getAll("tag").join() === "feast")
    const feasts = all.plugins.find(p => p.key === "feast").count
    await showing(feasts)
    assert((await termRows(log)).every(r => r.tag === "[feast]"), `picking feast in the tag select leaves its ${feasts} lines and puts tag=feast in the URL`)
    await page.getByRole("button", { name: "Clear filters" }).first().click()
    await page.waitForFunction(() => location.search === "")
    await showingAll()

    const tagButton = log.locator("button.gge-term-tag").last()
    const clickedTag = (await tagButton.innerText()).slice(1, -1)
    await tagButton.click()
    await page.waitForFunction(tag => new URL(location.href).searchParams.getAll("tag").join() === tag, clickedTag)
    await page.waitForTimeout(300)
    assert((await termRows(log)).every(r => r.tag === `[${clickedTag}]`), `clicking the tag [${clickedTag}] in a row filters to it`)
    const chip = log.locator("button.gge-term-acct").last()
    const chipName = await chip.innerText()
    await chip.click()
    await page.waitForFunction(id => new URL(location.href).searchParams.getAll("account").join() === id, idOf(chipName))
    await page.waitForTimeout(300)
    const narrowed = await termRows(log)
    assert(narrowed.length > 0 && narrowed.every(r => r.account === chipName && r.tag === `[${clickedTag}]`), `clicking the account chip ${chipName} adds it to the filters`)
    const shownText = await count.innerText()
    await page.screenshot({ path: `${out}/logs-filtered-1440.png` })

    await page.reload()
    await log.locator(".gge-term-row").first().waitFor()
    await count.filter({ hasText: shownText }).waitFor()
    assert(searchOf().getAll("tag").join() === clickedTag && searchOf().get("account") === idOf(chipName)
        && await page.locator(".gge-tag-chip", { hasText: clickedTag }).count() === 1, "a reload keeps the tag and account filters, in the URL and the selects")
    await page.goBack()
    await page.waitForFunction(() => !new URL(location.href).searchParams.has("account"))
    assert(searchOf().getAll("tag").join() === clickedTag, "Back undoes the account filter and keeps the tag")
    await page.goForward()
    await page.waitForFunction(() => new URL(location.href).searchParams.has("account"))
    await count.filter({ hasText: shownText }).waitFor()
    assert(true, "Forward brings the account filter back")

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download .txt" }).click()])
    const file = `${out}/${download.suggestedFilename()}`
    await download.saveAs(file)
    const fileLines = require("fs").readFileSync(file, "utf8").trimEnd().split("\n")
    const shown = Number(shownText.split(" ")[0].replace(/,/g, ""))
    assert(/^gge-bot-logs-.*\.txt$/.test(download.suggestedFilename()) && fileLines.length === shown
        && fileLines.every(line => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d (INFO |WARN |ERROR) /.test(line) && line.includes(`[${clickedTag}] ${chipName}: `)),
        `Download .txt saves the ${shown} filtered lines and nothing else`)
    await page.getByRole("button", { name: "Clear filters" }).first().click()
    await page.waitForFunction(() => location.search === "")
    await showingAll()
    assert(true, "Clear filters on the page empties the URL and shows every line again")

    await page.waitForTimeout(1500)
    const first = unique()
    await insertLogLine({ accountName: "Ironhold", level: 1, plugin: "feast", parts: ["consumed", first] })
    await log.getByText(`Feasts used this much food: ${first}`).waitFor()
    await page.waitForTimeout(300)
    assert((await termRows(log)).at(-1).text.includes(String(first)) && await atBottom(log) && await page.getByText("Following live").isVisible(),
        "a line written while following appears at the bottom and the view stays there")
    await log.hover()
    await page.mouse.wheel(0, -900)
    await page.getByText("Paused", { exact: true }).waitFor()
    const second = unique()
    await insertLogLine({ accountName: "Ravenmoor", level: 2, plugin: "ggeBot", parts: ["closedReason", "timedOut", " ", second] })
    const pill = page.getByRole("button", { name: "1 new line · Jump to latest" })
    await pill.waitFor()
    assert(!await atBottom(log), "scrolling up pauses following, and a new line shows the 1 new line · Jump to latest pill instead of moving the view")
    await page.screenshot({ path: `${out}/logs-live-pill-1440.png` })
    await pill.click()
    await page.getByText("Following live").waitFor()
    await page.waitForTimeout(800)
    assert((await termRows(log)).at(-1).text.includes(String(second)) && await atBottom(log) && await pill.count() === 0, "Jump to latest lands on the new line at the bottom and follows again")
    await axe(page, "logs 1440")

    await insertNotification({ accountName: "Ironhold" })
    await page.getByRole("button", { name: /^Notifications, [1-9]\d* unread$/ }).click()
    await page.getByRole("link", { name: "View logs for Ironhold" }).first().click()
    await page.waitForURL(url => url.pathname === "/logs" && url.searchParams.get("account") === idOf("Ironhold") && url.searchParams.get("level") === "2")
    await log.locator(".gge-term-row").first().waitFor()
    await page.waitForTimeout(300)
    assert((await termRows(log)).every(r => r.level === "2" && r.account === "Ironhold"), "a notification's View logs link opens Ironhold's errors on the Logs page")

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${CLIENT_URL}/logs`)
    await log.locator(".gge-term-row").first().waitFor()
    await page.waitForTimeout(500)
    assert(await overflow() === 0, "no horizontal overflow on /logs at 390")
    await page.screenshot({ path: `${out}/logs-390.png` })
    await axe(page, "logs 390")
    await page.locator("button", { hasText: /^Filters$/ }).click()
    const filtersDrawer = page.getByRole("dialog", { name: "Filters" })
    await filtersDrawer.locator(".ant-segmented-item", { hasText: "Warning" }).click()
    await page.waitForFunction(() => new URL(location.href).searchParams.get("level") === "1")
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${out}/logs-390-filters.png` })
    await axe(page, "logs 390 filters drawer")
    await filtersDrawer.getByRole("button", { name: /^Show [\d,]+ lines?$/ }).click()
    await page.locator("button", { hasText: /^Filters \(1\)$/ }).waitFor()
    await page.waitForTimeout(300)
    assert((await termRows(log)).every(r => r.level === "1") && await overflow() === 0, "at 390 the Filters drawer sets the level, the button counts it, and nothing overflows")
    await page.setViewportSize({ width: 320, height: 700 })
    await page.waitForTimeout(400)
    assert(await overflow() === 0, "no horizontal overflow on /logs at 320")
    await page.setViewportSize({ width: 1280, height: 860 })
}

const WIDE_VIEW = { width: 1440, height: 900 }, PHONE_VIEW = { width: 390, height: 844 }
const randomIp = () => `10.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`

/** One player-API call from outside a browser, as a fresh IP so the per-IP sign-up limit never trips. Returns the answer and any cookies set. */
async function clientCall(path, body, cookie) {
    const res = await fetch(`${API_URL}/rpc/${path}`, { method: "POST", headers: { origin: CLIENT_URL, "content-type": "application/json", "x-forwarded-for": randomIp(), ...(cookie && { cookie }) }, body: JSON.stringify({ json: body }) })
    return { json: (await res.json()).json, cookies: res.headers.getSetCookie().map(c => c.split(";")[0]) }
}

/** An admin-API call as the seeded admin. `meta` marks Date fields the way oRPC's wire format does. */
async function adminCall(path, body, meta) {
    adminCookie ??= await adminSessionCookie({ apiUrl: API_URL, adminUrl: ADMIN_URL })
    const res = await fetch(`${API_URL}/admin/rpc/${path}`, { method: "POST", headers: { origin: ADMIN_URL, "content-type": "application/json", cookie: adminCookie }, body: JSON.stringify({ json: body, meta }) })
    return (await res.json()).json
}

/** A player signed up and confirmed through the API: what billing needs as a starting point, with no gate to click through. */
async function verifiedPlayer(prefix) {
    const name = prefix + Date.now().toString(36)
    const email = `${name}@example.test`
    const { cookies } = await clientCall("auth/signup", { username: name, email, password: "a-strong-password", termsVersion: LEGAL_VERSION })
    await clientCall("auth/verifyEmail", { token: new URL(emailedLink(email)).searchParams.get("token") })
    return { name, email, cookie: cookies.find(c => c.startsWith("gge_session=")) }
}

const asCookie = (pair, url) => ({ name: pair.split("=")[0], value: pair.slice(pair.indexOf("=") + 1), url })
const overflowOf = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

/** axe and a screenshot at 1440 and at 390, with no sideways scroll on the phone. */
async function atBothWidths(page, file, what) {
    await page.setViewportSize(WIDE_VIEW)
    await axe(page, `${what} 1440`)
    await page.screenshot({ path: `${out}/${file}-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    await axe(page, `${what} 390`)
    assert(await overflowOf(page) <= 0, `no horizontal overflow on ${what} at 390`)
    await page.screenshot({ path: `${out}/${file}-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
}

/** A refusal the player reads on screen is the errors catalog's text for the code the API sent, not a string the API wrote into the page. */
async function driveErrors(browser) {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
    await page.goto(`${CLIENT_URL}/login`)
    await page.getByLabel("Username or email").fill("demo")
    await page.getByLabel("Password").fill("not-the-password")
    const answered = page.waitForResponse(response => response.url().includes("/rpc/auth/login"))
    await page.getByRole("button", { name: "Sign in" }).click()
    const body = (await (await answered).json()).json
    assert(body.data?.code === "WRONG_CREDENTIALS" && typeof body.data.params === "object", `a wrong password answers with its code and params (${JSON.stringify(body.data)})`)
    const alert = page.getByRole("alert").filter({ hasText: "Wrong username or password" })
    await alert.waitFor()
    assert(true, "the sign-in page shows the catalog text for WRONG_CREDENTIALS")
    await page.screenshot({ path: `${out}/30-error-rendered-from-code.png` })
    await axe(page, "sign-in with an error rendered from its code")

    const direct = await page.evaluate(async () => {
        const res = await fetch("/rpc/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: { login: "", password: "" } }) })
        const json = (await res.json()).json
        return { status: res.status, issue: json?.data?.issues?.[0]?.code, message: json?.message }
    })
    assert(direct.status === 400 && typeof direct.issue === "string", `an input the schema refuses answers with an issue code, which the client maps to zod.<code> (${direct.issue})`)
    await page.context().close()
}

/**
 * Licences, banners and Paystack. With billing off a new player sees no licence anywhere, and an announcement closes for
 * good. With the stack started on the stub Paystack it then goes live from the admin app: the player's two accounts keep
 * running time, three licences bought through the stub go to an account, to a second player by a shared link, and back
 * from the admin, who also ends time and gives some; then it goes back to free.
 */
async function driveBilling(browser) {
    const start = await adminCall("billing/status", {})
    if (start.billingLive)
        await adminCall("billing/setLive", { live: false })
    const p1 = await verifiedPlayer("b")
    const [server] = (await clientCall("servers/list", {}, p1.cookie)).json
    const tag = Date.now().toString(36)
    const [first, second, third] = ["Oakhold", "Pinehold", "Ashhold"].map(name => name + tag)
    const addAccount = async (name, cookie) => (await clientCall("accounts/create", { name, serverId: server.id, password: "pw", externalEvent: false, plugins: {} }, cookie)).json
    const player = await (await browser.newContext({ viewport: WIDE_VIEW })).newPage()
    await player.context().addCookies([asCookie(p1.cookie, CLIENT_URL)])
    const alertsLoaded = () => player.waitForResponse(r => r.url().includes("/rpc/alerts/list"))
    const banner = text => player.locator(".gge-alert", { hasText: text })

    let loaded = alertsLoaded()
    await player.goto(`${CLIENT_URL}/`)
    await player.getByText("No accounts yet").waitFor()
    await player.locator(".gge-center-tabs [role=tab]", { hasText: "Accounts" }).waitFor()
    await loaded
    assert(await player.locator(".gge-center-tabs [role=tab]", { hasText: "Licences" }).count() === 0, "billing off: the player's nav has no Licences")
    assert(await player.locator(".gge-alert").count() === 0, "billing off: a new player sees no licence, trial or points banner")
    await player.goto(`${CLIENT_URL}/plan`)
    await player.waitForURL(url => url.pathname === "/")
    assert(true, "billing off: /plan sends a player back to their accounts")
    await player.goto(`${CLIENT_URL}/settings`)
    await player.waitForFunction(() => document.querySelectorAll("[role=switch][aria-labelledby^=email-when-title]:not([disabled])").length === 9)
    assert(await player.getByRole("switch", { name: "Email me when my free trial starts" }).count() === 0, "billing off: Settings hides the four licence email switches and shows the nine about bots and attacks")

    const title = `Servers restart ${Date.now().toString(36)}`
    const announcement = await adminCall("announcements/create", {
        severity: "warning", title, body: "The game servers restart at 02:00 UTC. Your bots reconnect by themselves.", linkUrl: "https://example.com/status",
        startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: null, dismissible: true,
    }, [[1, "startsAt"]])
    await player.goto(`${CLIENT_URL}/`)
    await banner(title).waitFor()
    assert(await banner(title).getAttribute("role") === "status" && await banner(title).getByRole("link", { name: "Learn more" }).count() === 1, "an admin's announcement shows under the header as a status with its Learn more link")
    await atBothWidths(player, "billing-01-announcement", "announcement banner")
    await banner(title).getByRole("button", { name: "Close this message" }).click()
    await banner(title).waitFor({ state: "detached" })
    loaded = alertsLoaded()
    await player.reload()
    await loaded
    await player.getByText("No accounts yet").waitFor()
    assert(await banner(title).count() === 0, "a closed announcement stays closed after a reload")
    await adminCall("announcements/end", { id: announcement.id })

    if (!start.paystackConfigured) {
        console.log("skip: billing live steps need PAYSTACK_SECRET_KEY=sk_test_dummy and PAYSTACK_BASE_URL pointing at stub-paystack.cjs")
        return
    }

    adminCookie ??= await adminSessionCookie({ apiUrl: API_URL, adminUrl: ADMIN_URL })
    const admin = await (await browser.newContext({ viewport: WIDE_VIEW })).newPage()
    await admin.context().addCookies([asCookie(adminCookie, ADMIN_URL)])
    await admin.goto(`${ADMIN_URL}/billing`)
    await admin.getByText("Test key", { exact: true }).waitFor()
    assert(await admin.getByText("This is a Paystack test key: it takes no real money.").isVisible(), "the admin's Billing page warns that the Paystack key is a test key")
    await admin.getByRole("tab", { name: "Settings" }).click()
    const price = admin.getByLabel("Price of a licence (28 days)")
    const turnOn = admin.getByRole("button", { name: "Turn billing on" })
    await price.fill("")
    await admin.getByRole("button", { name: "Save", exact: true }).click()
    await admin.getByText("Set the price of a licence below and save it.").waitFor()
    assert(await turnOn.isDisabled(), "without a price, billing can't be turned on and the page says why")
    await atBothWidths(admin, "billing-02-admin-not-ready", "admin billing not ready")
    await price.fill("8.49")
    await admin.getByRole("button", { name: "Save", exact: true }).click()
    await admin.getByText("Settings saved").last().waitFor()
    await admin.getByText("Set the price of a licence below and save it.").waitFor({ state: "detached" })
    const priced = await adminCall("billing/settings", {})
    assert(priced.licencePriceMinor === 849 && priced.licenceCurrency === "USD", "the admin prices a licence at 8.49 USD on the Settings tab")
    assert(await turnOn.isEnabled(), "with every billing setting valid, billing can be turned on")
    await atBothWidths(admin, "billing-02-admin-settings", "admin billing settings")

    await setMaxBots(p1.name, 2)
    await addAccount(first, p1.cookie)
    await addAccount(second, p1.cookie)
    await player.goto(`${CLIENT_URL}/`)
    const card = name => player.locator(".gge-account-card", { hasText: name })
    await card(second).waitFor()
    assert(await player.getByText(/licence/i).count() === 0, "billing off: a player with two accounts sees the word licence nowhere on their accounts")

    await admin.getByRole("button", { name: "Turn billing on" }).click()
    const goLive = admin.getByRole("dialog", { name: "Go live with licences?" })
    await goLive.getByText(/active players? will get a 7-day trial licence/).waitFor()
    assert(await goLive.getByText("Every other game account that may run now gets 7 free days, so no bot stops today.").isVisible()
        && await goLive.getByText("This is a Paystack test key: it takes no real money.").isVisible(), "the go-live dialog says who gets a trial, that no bot stops, and warns about the test key again")
    await admin.waitForTimeout(400)
    await axe(admin, "admin go-live dialog")
    await admin.screenshot({ path: `${out}/billing-03-go-live-dialog-1440.png` })
    await goLive.getByRole("button", { name: "Turn billing on" }).click()
    await admin.getByText("Licences (live)").waitFor()
    assert(true, "going live turns the switch on")
    await atBothWidths(admin, "billing-04-admin-live", "admin billing live")

    const accountsOf = async cookie => (await clientCall("accounts/list", {}, cookie)).json
    assert((await accountsOf(p1.cookie)).every(a => a.entitled && a.licence), "once live, both of the player's accounts may still run, each on its own time")
    loaded = alertsLoaded()
    await player.goto(`${CLIENT_URL}/`)
    await loaded
    await card(second).waitFor()
    await atBothWidths(player, "billing-05-accounts-live", "accounts with licences")
    await sidebar(player, "Licences")
    await player.waitForURL(url => url.pathname === "/plan")
    const quantity = player.getByLabel("How many licences?")
    await quantity.fill("3")
    await player.getByRole("button", { name: "Pay $25.47" }).waitFor()
    assert(await player.getByText("3 licences: 3 game accounts for 28 days, or one for 84 days.").isVisible(), "the Licences page totals three licences at $25.47 and says what they are good for")
    await atBothWidths(player, "billing-06-licences", "licences page")

    await player.getByRole("button", { name: "Pay $25.47" }).click()
    await player.waitForURL(/\/plan\/return\?reference=gge_/)
    await player.getByText("Payment received").waitFor()
    assert(await player.getByText(/Your 3 licences are ready\.\s+You earned 3 points\./).isVisible(), "paying through the stub lands on the return page, which says what was bought and the points earned")
    await atBothWidths(player, "billing-07-return", "payment return page")
    await player.getByRole("button", { name: "Go to your licences" }).click()
    await player.getByRole("tab", { name: "Unused (3)" }).waitFor()
    await player.locator(".gge-points-balance", { hasText: "3 points" }).waitFor()
    assert(true, "the Licences page lists 3 unused licences and 3 points")
    await atBothWidths(player, "billing-08-unused", "unused licences")

    await addAccount(third, p1.cookie)
    await player.goto(`${CLIENT_URL}/`)
    await card(third).getByText("No licence").waitFor()
    assert(await card(third).getByRole("button", { name: `Start ${third}` }).count() === 0, "an account without a licence says so on its card and offers no Start")
    await atBothWidths(player, "billing-09-no-licence", "account without a licence")
    await card(third).getByRole("button", { name: /Use a licence/ }).first().click()
    const useDialog = player.getByRole("dialog", { name: `Use a licence on ${third}` })
    await useDialog.getByText("It can't be moved to another game account later.").waitFor()
    await player.waitForTimeout(400)
    await atBothWidths(player, "billing-10-use-dialog", "use a licence dialog")
    await useDialog.getByRole("button", { name: /^Use licence/ }).click()
    await useDialog.waitFor({ state: "hidden" })
    await card(third).getByText("Starts at the first sign-in").waitFor()
    assert((await accountsOf(p1.cookie)).find(a => a.name === third).entitled, "using a licence on the account lets it run, and its card says the time starts at the first sign-in")

    await player.goto(`${CLIENT_URL}/plan`)
    await player.getByRole("tab", { name: "Unused (2)" }).waitFor()
    const code = await player.locator("code.gge-code").first().innerText()
    assert(/^GGE-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(code), "each unused licence shows its code")

    const p2 = await verifiedPlayer("r")
    const theirs = `Elmhold${tag}`
    await addAccount(theirs, p2.cookie)
    const friend = await (await browser.newContext({ viewport: WIDE_VIEW })).newPage()
    await friend.goto(`${CLIENT_URL}/redeem?code=${encodeURIComponent(code)}`)
    await friend.getByText("Sign in or create an account to use your code").waitFor()
    await friend.getByLabel("Username or email").fill(p2.name)
    await friend.getByLabel("Password").fill("a-strong-password")
    await friend.getByRole("button", { name: "Sign in" }).click()
    await friend.getByRole("button", { name: /^Use licence/ }).waitFor()
    await atBothWidths(friend, "billing-11-redeem", "redeem link")
    await friend.getByRole("button", { name: /^Use licence/ }).click()
    await friend.waitForURL(url => url.pathname !== "/redeem")
    assert((await accountsOf(p2.cookie)).find(a => a.name === theirs).licence, "a second player opens the shared link signed out, signs in, and uses the licence on their own account")
    await player.reload()
    await player.getByRole("tab", { name: /^Past and given away/ }).click()
    await player.getByText(`Used by ${p2.name}`).waitFor()
    assert(await player.locator("code.gge-code", { hasText: code }).count() === 0, "the buyer sees who used the licence, and its code is gone")

    await admin.goto(`${ADMIN_URL}/users`)
    await admin.getByRole("row").filter({ hasText: p1.name }).waitFor()
    assert(/\b3\b/.test(await admin.getByRole("row").filter({ hasText: p1.name }).innerText()), "the admin's Users page counts the player's three licensed accounts")
    await admin.screenshot({ path: `${out}/billing-12-admin-users-1440.png` })
    await admin.getByRole("link", { name: p1.name }).click()
    await admin.getByRole("tab", { name: "Licences" }).click()
    const licenceRow = name => admin.getByRole("row").filter({ hasText: name })
    await licenceRow(first).first().waitFor()
    await admin.getByRole("button", { name: "Record purchase" }).click()
    const record = admin.getByRole("dialog", { name: `Record a purchase for ${p1.name}` })
    await record.getByLabel("Licences").fill("2")
    await record.getByRole("button", { name: "Record purchase" }).click()
    await admin.getByText("Purchase recorded").waitFor()
    await admin.locator(".ant-tag", { hasText: "Unused" }).nth(2).waitFor()
    assert(true, "the admin records a sale of two licences on the player's Licences tab and sees them unused")
    await admin.getByRole("button", { name: "Give licences" }).click()
    const give = admin.getByRole("dialog", { name: `Give licences to ${p1.name}` })
    await give.getByLabel("Days").fill("5")
    await give.getByLabel("Note").fill("Sorry for the outage")
    await admin.waitForTimeout(400)
    await admin.screenshot({ path: `${out}/billing-13-admin-give-1440.png` })
    await give.getByRole("button", { name: "Give licences" }).click()
    await admin.getByText("Licences given").waitFor()
    await licenceRow("Sorry for the outage").waitFor()
    await atBothWidths(admin, "billing-14-admin-user", "admin user licences")
    await licenceRow("Sorry for the outage").getByRole("button", { name: "Cancel" }).click()
    await admin.locator(".ant-popover").getByRole("button", { name: "Cancel" }).last().click()
    await licenceRow("Sorry for the outage").getByText("Cancelled").waitFor()
    assert(true, "the admin gives a 5-day licence and cancels it")

    const billed = admin.getByRole("switch", { name: `Billing for ${p1.name}` })
    const setBilled = async on => {
        await billed.click()
        await admin.locator(".ant-popover").getByRole("button", { name: on ? "Turn billing on" : "Turn billing off" }).click()
        await admin.waitForFunction(on => document.querySelector("[role=switch]").getAttribute("aria-checked") === String(on), on)
    }
    await admin.getByRole("tab", { name: "Profile" }).click()
    assert(await billed.getAttribute("aria-checked") === "true", "billing is on for a player by default")
    await setBilled(false)
    await player.goto(`${CLIENT_URL}/`)
    await card(first).waitFor()
    assert(await player.getByText(/licence/i).count() === 0, "with billing off for one player, that player sees no licence anywhere")
    await setBilled(true)
    await admin.waitForTimeout(400)
    await atBothWidths(admin, "billing-14b-admin-user-switch", "admin user billing switch")
    await player.reload()
    await card(first).waitFor()
    await player.locator(".gge-center-tabs [role=tab]", { hasText: "Licences" }).waitFor()
    assert(true, "turned on again, the player's licences are back")

    await admin.goto(`${ADMIN_URL}/billing`)
    await admin.getByRole("button", { name: "Turn billing off" }).click()
    await admin.locator(".ant-popover").getByRole("button", { name: "Turn billing off" }).click()
    await admin.getByText("Free rules").waitFor()
    const p1Id = (await adminCall("users/list", { search: p1.name })).items[0].id
    await admin.goto(`${ADMIN_URL}/users/${p1Id}`)
    await admin.getByText("Billing is off for everyone. This setting is kept and applies when billing is on.").waitFor()
    assert(await billed.isDisabled() && await billed.getAttribute("aria-checked") === "true", "with billing off for everyone, the player's own switch is kept but can't be changed")
    loaded = alertsLoaded()
    await player.goto(`${CLIENT_URL}/`)
    await loaded
    await card(third).getByText("Over plan limit").waitFor()
    assert(await player.locator(".gge-center-tabs [role=tab]", { hasText: "Licences" }).count() === 0 && await player.getByText(/licence/i).count() === 0, "back to free: no licence shows anywhere, and the bot limit decides again")
    await atBothWidths(player, "billing-15-back-to-free", "accounts back to free")

    for (const [who, cookie] of [[p1, p1.cookie], [p2, (await friend.context().cookies()).filter(c => c.name === "gge_session").map(c => `${c.name}=${c.value}`)[0]]])
        await clientCall("account/deleteMe", { password: "a-strong-password", confirmUsername: who.name }, cookie)
    await Promise.all([player.context().close(), admin.context().close(), friend.context().close()])
}

/** Ironhold's plugin settings dialogs, as the seeded demo: status, every option showing at once, no Setup checks, every option type, save and reopen. */
async function drivePluginSettings(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    // Starts from the seeded settings even after a run that failed before putting them back.
    const seeded = { ...ironhold.plugins, devSettingsPreview: { enabled: true, options: {} } }
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: seeded })
    const banners = await rpc(page, "catalog/gameItems", { kinds: ["banner"], locale: "en" })
    const bannerName = id => banners.find(b => b.id === id).name
    const saveBar = page.locator(DIRTY_FOOTER)
    const noToggleOrChecks = async what => {
        assert(await page.getByText("Setup checks").count() === 0 && await page.getByRole("complementary", { name: "Setup checks" }).count() === 0, `${what} has no Setup checks panel`)
        assert(await page.locator(".gge-panel-head .ant-segmented").count() === 0, `${what} has no Simple and Advanced toggle`)
    }

    // Nomads, Samurai and Daimyo has a tab for each plugin, so the form is the open tab's panel.
    await openModule(page, "Nomads, Samurai and Daimyo")
    let form = page.getByRole("tabpanel")
    const nomadsRow = page.getByRole("switch", { name: "Enable Attack Nomads" }).locator("xpath=ancestor::div[1]")
    assert(await nomadsRow.getByText("Waiting", { exact: true }).count() === 1, "the Attack Nomads row shows its Waiting pill while Ironhold runs")
    assert(await nomadsRow.getByText("The event isn't running. This resumes when it opens.").count() === 1, "the row says why in words")
    assert(await form.getByText("Attacks Nomad camps during the Nomad event until it ends or the score you set is reached.").count() === 1, "the page describes Attack Nomads")
    await noToggleOrChecks("the Nomads page")
    assert(await form.getByText("The bot stops for this event once it reaches this many points. Leave it at 0 for no limit.").first().isVisible(), "a field's help shows under it")
    assert(await form.getByText("Log only: write the attacks to the log instead of sending them").isVisible(), "the Log only option shows with every other option")
    assert(await form.getByLabel("Troop supply", { exact: true }).isVisible() && await form.getByText("Which troops autofill may take, by what they eat.").isVisible(), "the Troop supply option has a label and its help, where it used to show a raw key")
    assert(await form.getByText("Food troops only").count() === 0 && await form.getByText("Use food troops").count() === 0, "Troop supply is the one place the troops' food is chosen")
    assert(await form.getByText("supply", { exact: true }).count() === 0, "no raw option key shows on the page")
    await page.screenshot({ path: `${out}/40-module-nomads-all-options-1440.png` })
    const picker = page.locator("[data-commander-picker]")
    const pickedOrder = () => picker.locator("[data-order]").innerText()
    assert(await picker.getByText("You have 18 commanders (positions 1–18).", { exact: false }).isVisible(), "the commander picker names the account's real range")
    assert(await saveBar.count() === 0, "an untouched module page has no save bar")
    assert(await pickedOrder() === "None picked: the bot sends any of your commanders, in the order that suits each attack." && await picker.getByRole("button", { name: "Clear" }).isDisabled(), "an untouched page picks no commander, and Clear is off")
    for (const position of [1, 2, 3, 4, 5]) await picker.getByRole("button", { name: `Commander ${position}`, exact: true }).click()
    await saveBar.waitFor()
    assert(true, "a change brings up the sticky save bar")
    await page.screenshot({ path: `${out}/40-module-nomads-1440.png` })
    await axe(page, "nomads module 1440")
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    await axe(page, "nomads module 390")
    await page.screenshot({ path: `${out}/40-module-nomads-390.png` })
    await page.setViewportSize(WIDE_VIEW)
    await discardPanel(page)
    await saveBar.waitFor({ state: "detached" })
    const back = await pickedOrder()
    assert(back === "None picked: the bot sends any of your commanders, in the order that suits each attack.", `(${back}) Discard changes puts the saved commanders back, none picked, and takes the save bar away`)

    await openModule(page, "Settings preview (dev only)")
    form = page.locator(".gge-panel")
    assert(await form.getByText("Running this plugin ends the account’s beginner or peace protection.").count() === 1, "a peace-breaking plugin says so on its page")
    await noToggleOrChecks("the Settings preview page")
    const list = form.locator(".gge-ordered-list ol > li")
    const order = async () => (await list.allInnerTexts()).map(text => text.split("\n")[1])
    assert(JSON.stringify(await order()) === JSON.stringify([660, 661, 77].map(bannerName)), "the banner order starts at its default, named from the game's items")
    await list.first().focus()
    await page.keyboard.press("Alt+ArrowDown")
    await page.waitForTimeout(100)
    assert(JSON.stringify(await order()) === JSON.stringify([661, 660, 77].map(bannerName)), "Alt+Down on a focused banner moves it down one place")
    assert((await page.getByRole("status").filter({ hasText: "moved to position" }).innerText()).includes(`${bannerName(660)} #660 moved to position 2 of 3.`), "the move is announced to screen readers, with the banner's code")
    await form.getByRole("button", { name: `Move ${bannerName(77)} #77 up` }).focus()
    await page.keyboard.press("Enter")
    await page.waitForTimeout(100)
    assert(JSON.stringify(await order()) === JSON.stringify([661, 77, 660].map(bannerName)), "the Move up button works from the keyboard")
    await form.getByLabel("Stop before the event ends").fill("45")
    const openOption = text => page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: text })
    await form.getByLabel("Castle to attack from").focus()
    await page.keyboard.press("ArrowDown")
    await openOption("Ironhold Watch").waitFor()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await form.locator(".ant-select-content", { hasText: "Ironhold Watch" }).waitFor()
    assert(true, "the castle picker lists the castles the bot reported and picks one from the keyboard")
    await form.getByRole("button", { name: "Add row" }).click()
    await page.locator(".gge-panel-foot [data-state=invalid]").waitFor()
    assert(await page.locator(".gge-panel-foot").getByRole("button", { name: "Save changes" }).isDisabled(), "an unfinished row is named in the footer and Save changes waits")
    await form.getByLabel("Castle, row 1").click()
    await openOption("Frostgate").click()
    await form.getByLabel("Tool, row 1").click()
    await page.keyboard.type("Battering ram")
    await openOption("Battering ram").first().click()
    await form.getByLabel("Target, row 1").fill("1500")
    await page.locator(".gge-panel-foot [data-state=changes]").waitFor()
    assert(true, "the footer's warning clears once every column is filled")
    await page.screenshot({ path: `${out}/41-module-preview-1440.png` })
    await axe(page, "module page with every option type 1440")
    await saveBar.getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").waitFor()
    await saveBar.waitFor({ state: "detached" })
    const saved = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold").plugins.devSettingsPreview.options
    assert(JSON.stringify(saved.bannerOrder) === "[661,77,660]" && saved.stopMinutesBefore === 45 && saved.sourceCastle?.id === 1002 && saved.toolTargets?.[0]?.castle.id === 2001 && saved.toolTargets[0].target === 1500,
        `Save stores the order, the number, the castle and the row at once (${JSON.stringify(saved)})`)

    await openModule(page, "Settings preview (dev only)")
    assert(JSON.stringify(await order()) === JSON.stringify([661, 77, 660].map(bannerName)) && await form.getByLabel("Stop before the event ends").inputValue() === "45"
        && await form.getByText("Ironhold Watch").count() > 0, "reopened, the page shows what was saved")

    await page.setViewportSize({ width: 390, height: 844 })
    await openModule(page, "Nomads, Samurai and Daimyo")
    await page.waitForTimeout(400)
    form = page.getByRole("tabpanel")
    await noToggleOrChecks("the Nomads page on a phone")
    assert(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) === 0, "no horizontal overflow at 390 on a module page")
    await page.screenshot({ path: `${out}/42-module-390.png` })
    await axe(page, "nomads module 390")
    await page.setViewportSize({ width: 1440, height: 900 })

    await openModule(page, "Refinery and Toolsmith")
    form = page.locator(".gge-panel")
    await noToggleOrChecks("the Toolsmith page")
    assert(await form.getByText("Keep at least this much of each resource").first().isVisible() && await form.getByText("Log only: write the orders to the log instead of sending them").first().isVisible(),
        "the Toolsmith resource floor and log only show without a toggle")
    await form.getByRole("button", { name: "Add row" }).first().click()
    await form.getByLabel("Tool, row 1").click()
    await page.keyboard.type("Battering ram")
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: "Battering ram" }).first().click()
    await form.getByLabel("Stock, row 1").fill("1500")
    await page.screenshot({ path: `${out}/43-toolsmith-1440.png` })
    await axe(page, "toolsmith module 1440")
    await discardPanel(page)
    await saveBar.waitFor({ state: "detached" })

    await openStoreSettings(page, "Armourer")
    form = page.getByRole("dialog", { name: "Buying settings" }).locator(".gge-panel")
    await noToggleOrChecks("the Armourer's Buying settings")
    assert(/^4,?000$/.test(await form.getByLabel("Extra tools to buy on top of the shortfall").inputValue()), "Buy tools starts with a margin of 4,000")
    assert(await form.getByRole("checkbox", { name: "Spend coins above a limit on tools so none are lost" }).isChecked() === false, "the overflow burn shows, and is off by default")
    await page.screenshot({ path: `${out}/44-buy-tools-1440.png` })
    await axe(page, "armourer module 1440")

    await page.setViewportSize({ width: 390, height: 844 })
    for (const [module, shot] of [["Refinery and Toolsmith", "45-toolsmith-390"], ["Armourer", "46-buy-tools-390"]]) {
        if (module === "Armourer") await openStoreSettings(page, module)
        else await openModule(page, module)
        await page.waitForTimeout(400)
        assert(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) === 0, `no horizontal overflow at 390 on the ${module} page`)
        await page.screenshot({ path: `${out}/${shot}.png` })
        await axe(page, `${module} page 390`)
    }
    await page.setViewportSize({ width: 1280, height: 860 })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: seeded })
}

/**
 * The Auto Station page (every option showing, the gate fallback off with its ruby cost in the label, a fixed
 * destination row with its kingdom picker) and an incoming-attack notification in the bell, at 1440 and 390.
 */
async function driveStationSettings(page) {
    const shots = path.join(out, "station-run")
    require("fs").mkdirSync(shots, { recursive: true })
    await page.setViewportSize(WIDE_VIEW)
    await openModule(page, "Alert and autostation")
    const dialog = page.locator(".gge-panel")

    assert(await page.locator(".gge-panel-head .ant-segmented").count() === 0, "the Auto Station panel has no Simple and Advanced toggle")
    assert(await dialog.getByText("Running this plugin ends the account’s beginner or peace protection.").count() === 1, "the page's alert says stationing ends protection")
    assert(await dialog.getByText("Sending troops to an alliance castle ends your beginner or peace protection.").count() === 0, "the peace warning is not repeated as a heading in the form")
    assert(await dialog.getByText("When a player attacks one of your castles, moves its troops to a protected alliance castle just before the attack lands, then calls them home.").count() === 1, "the header describes Auto Station")
    assert(await dialog.getByLabel("Move the troops out this long before the attack lands").inputValue() === "60", "troops leave 60 seconds before the attack by default")
    const gate = dialog.getByLabel("If the troops are away and can't be home before the attack lands, open the gates", { exact: true })
    assert(await gate.isVisible(), "the gate fallback is shown")
    assert(await dialog.getByText("Opening the gates costs rubies, from 450 to 56,700 each time", { exact: false }).isVisible(), "the gate fallback's help names its ruby cost")
    assert(await dialog.locator(".ant-select-content", { hasText: /^Off$/ }).count() === 1, "the gate fallback is off by default")
    await dialog.getByRole("button", { name: "Add row" }).first().click()
    await dialog.getByLabel("Kingdom, row 1").click()
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: "Everwinter Glacier" }).first().click()
    await dialog.getByLabel("X, row 1").fill("310")
    await dialog.getByLabel("Y, row 1").fill("402")
    assert(await dialog.locator(".ant-select-content", { hasText: "Everwinter Glacier" }).count() === 1, "a fixed destination row picks its kingdom by name")
    await axe(page, "auto station page 1440")
    await page.screenshot({ path: `${shots}/auto-station-1440.png` })

    assert(await dialog.getByText("Log only: write the station, recall and gate commands to the log instead of sending them").isVisible(), "Log only shows with every other option")
    assert(await dialog.getByRole("checkbox", { name: "Watch your outposts and move their troops out when attacked" }).isChecked(), "your outposts are watched by default")
    assert(await dialog.getByText("Auto: alliance members' outposts can take in the troops too", { exact: true }).isVisible(), "the Auto outpost switch names alliance members' outposts")
    assert(await dialog.getByText("Auto: alliance outposts may take the troops too", { exact: true }).count() === 0, "the old outpost label is gone")
    await axe(page, "auto station page with Log only 1440")
    await page.screenshot({ path: `${shots}/auto-station-log-only-1440.png` })

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow at 390 on the Auto Station page")
    await axe(page, "auto station page 390")
    await page.screenshot({ path: `${shots}/auto-station-390.png` })
    await dialog.getByLabel("Kingdom, row 1").scrollIntoViewIfNeeded()
    const kingdom = await dialog.getByLabel("Kingdom, row 1").boundingBox()
    const form = await dialog.locator("form").boundingBox()
    assert(kingdom.x >= 0 && form.x + form.width <= PHONE_VIEW.width, `at 390 a destination row scrolls inside its table instead of widening the form past the screen (form ends at ${form.x + form.width})`)
    await page.screenshot({ path: `${shots}/auto-station-rows-390.png` })
    await discardPanel(page)
    await page.locator(DIRTY_FOOTER).waitFor({ state: "detached" })

    for (const [viewport, width] of [[WIDE_VIEW, 1440], [PHONE_VIEW, 390]]) {
        await page.setViewportSize(viewport)
        await page.goto(CLIENT_URL)
        const notice = await insertNotification({ accountName: "Ironhold", kind: "incoming_attack" })
        await page.getByRole("button", { name: /^Notifications, [1-9]\d* unread$/ }).click()
        const item = page.getByText("Raider is attacking Ironhold Keep on Ironhold").first()
        await item.waitFor()
        await page.getByText("Auto Station moves the troops out just before.", { exact: false }).first().waitFor()
        assert(true, `the bell words an incoming attack at ${width}`)
        const href = await page.getByRole("link", { name: "View logs for Ironhold" }).first().getAttribute("href")
        assert(href === `/a/${notice.accountId}/logs?tag=autoStation`, `its View logs link opens Ironhold's Auto Station lines (${href})`)
        await axe(page, `bell incoming attack ${width}`)
        assert(await overflowOf(page) <= 0, `no horizontal overflow at ${width} with the bell open`)
        await page.screenshot({ path: `${shots}/bell-incoming-attack-${width}.png` })
        await page.keyboard.press("Escape")
    }
    await page.setViewportSize({ width: 1280, height: 860 })
}

/** A castle short of troops: the bell's words and its View logs link, the notice that it has lasted 3 days, and the email switch, on until the player turns it off, at 1440 and 390. */
async function driveTroopsShort(page) {
    for (const [viewport, width] of [[WIDE_VIEW, 1440], [PHONE_VIEW, 390]]) {
        await page.setViewportSize(viewport)
        await page.goto(CLIENT_URL)
        const notice = await insertNotification({ accountName: "Ironhold", kind: "troops_short" })
        await page.getByRole("button", { name: /^Notifications, [1-9]\d* unread$/ }).click()
        await page.getByText("Attack Samurai is short of troops or tools on Ironhold").first().waitFor()
        await page.getByText("The castle holds too few of these for the wave plan: Elite demon (level 10), Ladder.", { exact: false }).first().waitFor()
        assert(true, `the bell names the plugin, the account and what the castle lacks at ${width}`)
        const href = await page.getByRole("link", { name: "View logs for Ironhold" }).first().getAttribute("href")
        assert(href === `/a/${notice.accountId}/logs?level=1`, `its View logs link opens Ironhold's warnings, where shortages are logged (${href})`)
        await axe(page, `bell troops short ${width}`)
        assert(await overflowOf(page) <= 0, `no horizontal overflow at ${width} with the bell open`)
        await page.screenshot({ path: `${out}/bell-troops-short-${width}.png` })
        await page.keyboard.press("Escape")
        await page.goto(CLIENT_URL)
        await insertNotification({ accountName: "Ironhold", kind: "troops_short_lasting" })
        await page.getByRole("button", { name: /^Notifications, [1-9]\d* unread$/ }).click()
        await page.getByText("It hasn't sent an attack from Ironhold Keep for at least 3 days.", { exact: false }).first().waitFor()
        assert(true, `the bell says a lasting shortage has gone on for 3 days at ${width}`)
        await page.screenshot({ path: `${out}/bell-troops-short-lasting-${width}.png` })
        await page.keyboard.press("Escape")
        await page.goto(CLIENT_URL)
        await insertNotification({ accountName: "Ironhold", kind: "troops_short_several" })
        await page.getByRole("button", { name: /^Notifications, [1-9]\d* unread$/ }).click()
        await page.getByText("Several attack plugins are short of troops or tools on Ironhold").first().waitFor()
        const listed = await page.getByText("Each one, its castle and what it lacks:", { exact: false }).first().innerText()
        assert(listed.includes("(Ironhold Keep): Crown of Khan chest;") && listed.split("(Ironhold Watch): Scaling ladder").length === 5 && !/attackBarrons|attackNomads/.test(listed), `one notice lists five plugins by name with their castles at ${width}: ${listed}`)
        await axe(page, `bell several troops short ${width}`)
        assert(await overflowOf(page) <= 0, `no horizontal overflow at ${width} with the combined notice open`)
        await page.screenshot({ path: `${out}/bell-troops-short-several-${width}.png` })
        await page.keyboard.press("Escape")
    }
    await page.setViewportSize(WIDE_VIEW)
    const mailSwitch = page.getByRole("switch", { name: "Email me when an attack plugin has been short of troops or tools for 3 days" })
    const openSettings = async () => {
        await page.goto(`${CLIENT_URL}/settings`)
        await mailSwitch.and(page.locator(":not([disabled])")).waitFor()
    }
    const flip = async on => {
        const saved = page.waitForResponse(r => r.url().includes("setNotificationPrefs") && r.ok())
        await mailSwitch.click()
        await saved
        await openSettings()
        assert(await mailSwitch.getAttribute("aria-checked") === String(on), `the email switch is ${on ? "on" : "off"} after a reload`)
    }
    await openSettings()
    assert(await mailSwitch.getAttribute("aria-checked") === "true", "the email for a lasting shortage starts on")
    await flip(false)
    await axe(page, "settings troops short 1440")
    await page.screenshot({ path: `${out}/settings-troops-short-1440.png` })
    await flip(true)
}

/** The Castle builder's Repair buildings tab: its options, a castle saved and read back through the API and after a reload, at 1440 and 390. */
async function driveRepairs(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const form = page.locator(".gge-panel")
    const openRepairs = async () => {
        await page.goto(`${CLIENT_URL}/m/castle-builder?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await page.getByRole("tab", { name: "Repair buildings" }).click()
        await form.getByLabel("Repair first").waitFor()
    }
    try {
        await page.setViewportSize(WIDE_VIEW)
        await openRepairs()
        assert(!await form.getByLabel("Log only", { exact: false }).last().isChecked(), "Log only is off by default on Repair buildings")
        await page.screenshot({ path: `${out}/repair-buildings-1440.png`, fullPage: true })
        await form.getByLabel("Repair first").click()
        await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: /^Defence first$/ }).click()
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const stored = (await account()).plugins.repairBuildings?.options
        assert(stored?.repairOrder === 1, `Defence first is stored as choice 1: ${JSON.stringify(stored)}`)
        await openRepairs()
        assert(await form.getByText("Defence first", { exact: true }).first().isVisible(), "after a reload it shows Defence first")
        await atBothWidths(page, "repair-buildings", "repair buildings")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: ironhold.plugins })
    }
}

/** The Daily chores page: the login bonus's reward choice, its help, a save read back through the API and after a reload, at 1440, 390 and in Arabic. */
async function driveDailyChores(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const form = page.locator(".gge-panel")
    const shown = async label => (await form.getByLabel(label).locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).trim()
    const openDailyChores = async () => {
        await page.goto(`${CLIENT_URL}/m/daily-chores?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await page.waitForTimeout(300)
    }
    try {
        await rpc(page, "account/setLocale", { locale: null })
        await page.setViewportSize(WIDE_VIEW)
        await openModule(page, "Daily chores")
        const card = form.locator(".ant-card", { hasText: "Daily login bonus" })
        assert(await card.getByLabel("Reward to pick").isVisible(), "the Daily login bonus card shows Reward to pick")
        for (const [name, text] of [["Resource carts", "from the carts in front of your main castle"], ["Free mercenary missions", "It never starts a mission that costs something"]])
            assert(await form.locator(".ant-card", { hasText: name }).getByText(text, { exact: false }).first().isVisible(), `the ${name} card says what it does`)
        assert(await shown("Reward to pick") === "VIP time or VIP points", `it starts on VIP time or VIP points: ${await shown("Reward to pick")}`)
        assert(await card.getByText("The game offers three rewards a day, a different three each day.", { exact: false }).isVisible(), "its help says the offer changes each day and names the fallback order")
        await form.getByLabel("Reward to pick").click()
        const choices = await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").allInnerTexts()
        assert(JSON.stringify(choices) === JSON.stringify(["VIP time or VIP points", "Troops", "Time skips", "Resources", "Decorations"]), `it offers the five kinds in the fallback order: ${choices.join(", ")}`)
        await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: /^Troops$/ }).click()
        await page.locator(DIRTY_FOOTER).waitFor()
        await page.locator(".ant-select-dropdown").last().waitFor({ state: "hidden" })
        await axe(page, "daily chores 1440")
        await page.screenshot({ path: `${out}/daily-chores-1440.png`, fullPage: true })
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const stored = (await account()).plugins.loginBonus?.options?.loginBonusReward
        assert(stored === 1, `Troops is stored as choice 1 through the API: ${JSON.stringify(stored)}`)
        await openDailyChores()
        assert(await shown("Reward to pick") === "Troops", "after a reload the page shows Troops")

        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Daily chores at 390")
        await axe(page, "daily chores 390")
        await page.screenshot({ path: `${out}/daily-chores-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)

        await rpc(page, "account/setLocale", { locale: "ar" })
        await openDailyChores()
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
        assert(await form.getByLabel("المكافأة المفضلة").isVisible() && await shown("المكافأة المفضلة") === "الجنود", "in Arabic the option and its choice are translated")
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Daily chores in Arabic")
        await axe(page, "daily chores Arabic 1440")
        await page.screenshot({ path: `${out}/daily-chores-ar-1440.png`, fullPage: true })
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: ironhold.plugins })
    }
    assert(JSON.stringify((await account()).plugins.loginBonus ?? null) === JSON.stringify(ironhold.plugins.loginBonus ?? null), "Ironhold's Daily login bonus settings are back as they were")
}

async function driveSidebar(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const nav = page.getByRole("navigation", { name: "Modules" })
    await page.setViewportSize(WIDE_VIEW)
    await openAccount(page)
    await page.goto(`${CLIENT_URL}/m/khan`)
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/offense/khan`)
    assert(true, "the old /m/khan address leads to Khan under the last opened account")
    await page.locator(".gge-panel-foot").waitFor()
    const labels = (await nav.locator("a[href]").allInnerTexts()).map(label => label.replace(/\nSoon$/, "").trim())
    assert(JSON.stringify(labels) === JSON.stringify(SIDEBAR_LINKS), `the sidebar is one list, Accounts first, then the pages (${labels.join(", ")})`)
    assert(!labels.some(label => ["Khan", "Storms", "Towers", "Plan", "Live map", "Automation"].includes(label)), "no routine, Plan, Live map or Automation page has its own sidebar link")
    assert(await nav.getByRole("link", { name: /Event worlds/ }).innerText().then(text => /Soon/.test(text)), "Event worlds carries the Soon tag")
    assert(await nav.locator(".gge-nav-group-button").count() === 0 && await nav.locator(".gge-nav-group").count() === 0, "the sidebar has no group heading")
    assert(await nav.locator("a[href]").first().getAttribute("href") === "/", "the first link goes to the account center")
    assert(await page.getByLabel("Find a module").count() === 0, "the sidebar has no filter box")
    assert(await nav.locator("[aria-current=page]").count() === 1 && await nav.locator("[aria-current=page]").innerText() === "Offense", "on Khan's page the current link is Offense")
    assert(await tabNamed(page, "Khan", true).count() === 1, "Khan is the selected tab of Offense")
    await nav.getByRole("link", { name: "Accounts", exact: true }).click()
    await page.waitForURL(url => url.pathname === "/")
    await page.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
    assert(true, "the Accounts link leads back to the account center")
    await page.goto(`${CLIENT_URL}/m/live-map`)
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/live/map`)
    await page.getByRole("button", { name: "Open the command palette" }).waitFor()
    assert(await nav.locator("[aria-current=page]").innerText() === "Live view" && await page.getByRole("tab", { name: "Live map", selected: true }).isVisible(), "Live map is the last tab of Live view, and Live view's link is the current one")
    await page.goto(`${CLIENT_URL}/logs`)
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/logs`)
    await page.getByRole("button", { name: "Open the command palette" }).waitFor()
    await searchFor(page, "Khan")
    await page.waitForURL(/\/offense\/khan/)
    assert(true, "Search reaches Khan in one step although the sidebar does not list it")
    await axe(page, "sidebar and module page 1440")
    await page.screenshot({ path: `${out}/60-sidebar-1440.png` })

    await sidebar(page, "Castle manager")
    await page.getByRole("link", { name: "Ask for it" }).waitFor()
    await page.getByText("Coming soon", { exact: true }).first().waitFor()
    assert(await page.getByRole("switch").count() === 0, "a coming-soon page has no switches")
    assert(await page.getByRole("link", { name: "Ask for it" }).count() === 1 && (await page.getByRole("link", { name: "Ask for it" }).getAttribute("href")).endsWith("/contact/"), "a coming-soon page links to the docs Contact page")
    await axe(page, "coming soon page 1440")
    await page.screenshot({ path: `${out}/61-coming-soon-1440.png` })

    const calls = []
    const onRequest = request => { if (request.url().includes("/rpc/")) calls.push(new URL(request.url()).pathname) }
    page.on("request", onRequest)
    await sidebar(page, "Castle manager")
    await page.getByText("Repairs", { exact: true }).waitFor()
    assert(await page.locator(".gge-panel").getByText("Coming soon", { exact: true }).count() === 1 && await page.locator(".gge-panel form").count() === 1, "a coming-soon page with a preview shows its Coming soon banner and a form")
    const controls = page.locator(".gge-panel form").locator("input, button, textarea, select")
    const enabled = await controls.evaluateAll(list => list.filter(el => !el.disabled).map(el => el.getAttribute("aria-label") ?? el.id ?? el.tagName))
    assert((await controls.count()) >= 5 && enabled.length === 0, `every control of the preview is disabled (${await controls.count()} controls, enabled: ${enabled.join(", ") || "none"})`)
    assert(await page.getByRole("switch").count() === 0 && await page.locator(DIRTY_FOOTER).count() === 0, "the preview has no switch and no save bar")
    const interval = page.getByLabel("Wall level", { exact: true })
    const intervalBefore = await interval.inputValue()
    await interval.click({ force: true })
    await page.keyboard.type("9")
    assert(await interval.inputValue() === intervalBefore, `typing at a preview field leaves its value at ${intervalBefore}`)
    assert(await page.locator(DIRTY_FOOTER).count() === 0, "typing at a preview control raises no save bar")
    page.off("request", onRequest)
    assert(calls.every(path => !path.includes("/plugins/") && !/virtualPresets\/(create|update|remove)/.test(path) && !path.includes("accounts/update")), `the preview page calls no plugin endpoint and writes no preset or setting (it may read the preset list for its disabled army fields) (${[...new Set(calls)].join(", ") || "none"})`)
    await axe(page, "coming soon preview 1440")
    await page.screenshot({ path: `${out}/62-castle-manager-preview-1440.png` })
    const { PREVIEWS } = await import(path.join(__dirname, "../../../../apps/client/src/previews/index.ts"))
    const english = require("../../../../packages/i18n/catalogs/en/client.json")
    let previews = 0
    const eventWorlds = ["coin-farmer", "bth-blacksmith", "influence-farming", "recruiter", "equipment-manager", "or-storms", "mp-builder"]
    for (const [id, preview] of Object.entries(PREVIEWS).filter(([id]) => !eventWorlds.includes(id))) {
        const name = english[`modules.${id}.name`]
        await sidebar(page, name)
        // The page before also has a form, so only this module's own text says the new page is up.
        await page.locator(".gge-panel-text", { hasText: english[`modules.${id}.description`] }).waitFor()
        const label = name
        const form = page.locator(".gge-panel form")
        const settings = preview.options.filter(def => def.type !== "Label" && def.type !== "").length
        await form.waitFor()
        const own = await form.getAttribute("id") === preview.key ? await form.locator(".ant-form-item").count() : 0
        const all = form.locator("input, button, textarea, select")
        const live = await all.evaluateAll(list => list.filter(el => !el.disabled).map(el => el.getAttribute("aria-label") ?? el.id ?? el.tagName))
        const raw = await page.locator(".gge-panel").evaluate(el => /previews\.|[a-z]+[A-Z][a-zA-Z]+\.help/.test(el.innerText))
        assert(await page.locator(".gge-panel").getByText("Coming soon", { exact: true }).count() === 1 && own === settings && live.length === 0 && !raw && await page.locator(DIRTY_FOOTER).count() === 0 && await page.getByRole("switch").count() === 0,
            `${label} is a preview: Coming soon once, its own ${own} of ${settings} settings, ${await all.count()} controls all disabled (enabled: ${live.join(", ") || "none"}), no raw key, no save bar`)
        await page.screenshot({ path: `${out}/63-preview-${label.toLowerCase().replace(/[^a-z]+/g, "-")}-1440.png` })
        previews += 1
    }
    const others = Object.keys(PREVIEWS).filter(id => !eventWorlds.includes(id)).length
    assert(previews === others && others > 0, `the sweep opened the ${others} other previews (${previews})`)
    await sidebar(page, "Leveller")
    await page.getByText("Tower level to reach", { exact: true }).waitFor()
    assert(await page.getByLabel("Tower level to reach").first().inputValue() === "70" && await page.locator(".gge-panel").getByRole("switch").first().isEnabled() && await page.locator(".gge-preview").count() === 0,
        "Leveller is a live module: its own switch, Tower level to reach 70 and no preview")
    console.log(`ok: sweep: ${previews} previews`)

    await page.goto(`${CLIENT_URL}/?account=${ironhold.id}&plugin=attackKhan`)
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/offense/khan`)
    assert(true, "an old ?account=&plugin= link lands on the module page for that account")

    await page.goto(`${CLIENT_URL}/m/account-settings?account=${ironhold.id}`)
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/settings`)
    await page.getByRole("tab", { name: "Account settings", selected: true }).waitFor()
    assert(await nav.getByRole("link", { name: /Account settings/ }).count() === 0, "the old Account settings module address opens Settings on its Account settings tab, and the sidebar lists no such module")

    await openModule(page, "Khan")
    const waves = page.getByLabel("Stop at this score", { exact: true })
    const before = await waves.inputValue()
    await waves.fill(before === "5000" ? "4000" : "5000")
    await page.locator(DIRTY_FOOTER).waitFor()
    await tabNamed(page, "Storms").click()
    await page.locator(".ant-modal-confirm-title", { hasText: "Discard your changes?" }).waitFor()
    assert(true, "switching to another tab with an unsaved change asks first")
    await page.getByRole("button", { name: "Keep editing" }).click()
    await page.getByRole("dialog", { name: "Discard your changes?" }).waitFor({ state: "hidden" })
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Cancel" }).click()
    await page.locator(DIRTY_FOOTER).waitFor({ state: "detached" })
    assert(await page.getByLabel("Stop at this score", { exact: true }).inputValue() === before, "Cancel puts the saved value back")

    await page.evaluate(() => localStorage.removeItem("gge.commandCenterNoticeSeen"))
    await page.goto(CLIENT_URL)
    await page.getByText("Each account has its own Command Center").waitFor()
    await page.getByRole("button", { name: "Got it" }).click()
    await page.reload()
    await page.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
    assert(await page.getByText("Each account has its own Command Center").count() === 0, "the moved notice shows once and stays closed after Got it")

    await page.setViewportSize(PHONE_VIEW)
    await page.goto(`${CLIENT_URL}/m/khan`)
    await page.locator(".gge-panel-foot").waitFor()
    assert(await page.getByRole("navigation", { name: "Modules" }).count() === 0, "on a phone the sidebar is closed until the menu button opens it")
    await openSidebar(page)
    await axe(page, "phone drawer 390")
    await page.screenshot({ path: `${out}/62-phone-drawer-390.png` })
    await page.getByRole("navigation", { name: "Modules" }).getByRole("link", { name: "Logs" }).click()
    await page.waitForURL(/\/logs$/)
    await page.getByRole("dialog").waitFor({ state: "hidden" })
    assert(await overflowOf(page) <= 0, "the drawer closes on navigation and nothing overflows at 390")
    await page.setViewportSize(WIDE_VIEW)
}

/** The dethrone list: two currencies added, each with its own limits, and the second moved to the top with the focus kept on it. */
async function driveDethroneOrder(page, dialog, plugin) {
    const add = dialog.getByRole("button", { name: "Add a currency" })
    await add.click()
    await add.click()
    await selectOption(page, dialog.getByRole("combobox", { name: "Pay with, row 2", exact: true }), "Pay with, row 2", "Exile, paid in Khan medals")
    for (const [row, each, total] of [[1, "24000", "72000"], [2, "15", "45"]]) {
        await dialog.getByLabel(`Most to spend on one dethrone, row ${row}`).fill(each)
        await dialog.getByLabel(`Most to spend on dethrones in one event, row ${row}`).fill(total)
    }
    assert(await dialog.getByRole("button", { name: "Move Exile, paid in coins up" }).isDisabled(), `${plugin}: the first currency can't move up`)
    await dialog.getByRole("button", { name: "Move Exile, paid in Khan medals up" }).click()
    await page.waitForTimeout(200)
    assert(await dialog.getByLabel("Most to spend on one dethrone, row 1").inputValue() === "15", `${plugin}: the currency moved to the top with its limits`)
    assert(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Move Exile, paid in Khan medals down", `${plugin}: the focus stays on the row that moved`)
    await add.scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${out}/dethrone-${plugin.split(" ").at(-1).toLowerCase()}-1440.png` })
}

/** The Foreign Lords and Bloodcrow glory pages: every option showing and the off-by-default safety options, at 1440 and 390. */
async function driveGlorySettings(page) {
    for (const [plugin, file, described] of [["Attack Foreign Lords", "50-glory-foreign", "Attacks Foreign Lords' camps during the Foreign Invasion event"], ["Attack Bloodcrows", "51-glory-bloodcrows", "Attacks Bloodcrow camps during the Bloodcrow event"]]) {
        await page.setViewportSize(WIDE_VIEW)
        await openModule(page, "Invasion events")
        await page.getByRole("tab", { name: plugin }).click()
        await page.getByRole("tab", { name: plugin, selected: true }).waitFor()
        await page.waitForTimeout(400)
        const dialog = page.getByRole("tabpanel", { name: plugin })

        assert(await page.locator(".gge-panel-head .ant-segmented").count() === 0, `${plugin}: the panel has no Simple and Advanced toggle`)
        assert(await dialog.getByText(described, { exact: false }).isVisible(), `${plugin}: the header describes the plugin`)
        assert(await dialog.getByText("Hard and above are rented with rubies when you pick one by hand", { exact: false }).isVisible(), `${plugin}: the difficulty help says tiers 5 and up are rented with rubies`)
        assert(await page.locator("[data-commander-picker]").isVisible(), `${plugin}: the page's commander picker shows above the tabs`)
        for (const label of ["Difficulty", "Stop at this score", "Stop before the event ends", "Horse"])
            assert(await dialog.getByLabel(label, { exact: true }).isVisible(), `${plugin}: shows ${label} (${await dialog.getByLabel(label, { exact: true }).count()} found, ${await page.getByRole("tabpanel").count()} panels)`)
        assert(await dialog.getByText("Dethrone camps before attacking them").isVisible(), `${plugin}: shows the dethrone setting`)
        assert(await dialog.locator(".ant-select-content", { hasText: "Highest unlocked without rubies" }).count() === 1, `${plugin}: the difficulty starts at the highest tier that needs no rubies`)
        await axe(page, `${plugin} module top 1440`)
        await page.screenshot({ path: `${out}/${file}-top-1440.png` })

        assert(await dialog.getByText("No currencies yet, so camps aren't dethroned.").isVisible(), `${plugin}: dethrone is off by default`)
        const protection = dialog.getByRole("checkbox", { name: /Attack while under protection/ })
        assert(await protection.isVisible() && !(await protection.isChecked()), `${plugin}: attacking under protection is off by default`)
        assert(await dialog.getByText("This ends your beginner or peace protection.", { exact: true }).isVisible(), `${plugin}: the protection option warns in words`)
        assert(await dialog.getByText("Log only: write the attacks to the log instead of sending them").isVisible(), `${plugin}: shows Log only`)
        await driveDethroneOrder(page, dialog, plugin)
        await axe(page, `${plugin} module with every option 1440`)
        await page.screenshot({ path: `${out}/${file}-1440.png` })
        await protection.scrollIntoViewIfNeeded()
        await page.screenshot({ path: `${out}/${file}-safety-1440.png` })

        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, `${plugin}: no horizontal overflow at 390 on the module page`)
        await axe(page, `${plugin} module 390`)
        await page.screenshot({ path: `${out}/${file}-390.png` })
        await dialog.getByRole("button", { name: "Add a currency" }).scrollIntoViewIfNeeded()
        const down = await dialog.getByRole("button", { name: "Move Exile, paid in Khan medals down" }).boundingBox()
        assert(down && down.x + down.width <= PHONE_VIEW.width, `${plugin}: a phone shows the dethrone list's arrow buttons without scrolling sideways`)
        await page.screenshot({ path: `${out}/${file}-dethrone-390.png` })
        await protection.scrollIntoViewIfNeeded()
        await page.screenshot({ path: `${out}/${file}-safety-390.png` })
    }
    await page.setViewportSize({ width: 1280, height: 860 })
}

/** What the army drivers share on Ironhold's Fortress page: the select and segmented pickers, the save bar and opening the module. */
function armyHelpers(page) {
    /** Picks an option of the select with this accessible name: by its text, or the first one. Returns the option's text. */
    const pick = (scope, name, text) => selectOption(page, scope.getByRole("combobox", { name, exact: true }), name, text)
    const segment = (scope, group, text) => scope.locator(`[aria-label="${group}"] .ant-segmented-item`, { hasText: text })
    const saveBar = page.locator(DIRTY_FOOTER)
    const save = async () => {
        await saveBar.getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        await saveBar.waitFor({ state: "detached" })
    }
    const openFortress = async () => {
        await openModule(page, "Fortress")
        await page.getByRole("tab", { name: "Attack fortresses (Burning Sands)", selected: true }).waitFor()
        await page.waitForTimeout(300)
        return page.getByRole("tabpanel")
    }
    return { pick, segment, saveBar, save, openFortress }
}

/**
 * The wave editor offers only the tools that can attack what the module attacks: the catalog names the Burning Sands
 * fortress plugin's targets, and on Ironhold's Fortress a wave's tool picker finds a tool allowed there and not one that
 * is barred. It saves nothing.
 */
async function driveWaveTargets(page) {
    const plugin = "attackFortressesBurningSands"
    const { targets } = (await rpc(page, "plugins/catalog")).find(entry => entry.key === plugin)
    assert(Array.isArray(targets) && targets.length > 0 && targets.every(target => target.kingdom === 1), `the catalog names what ${plugin} attacks: ${JSON.stringify(targets)}`)
    const hits = item => !item.attackTargets || item.attackTargets.some(a => targets.some(b => a.kingdom === b.kingdom && a.areaType === b.areaType))
    const tools = await rpc(page, "catalog/gameItems", { kinds: ["tool"], locale: "en" })
    const barred = tools.find(item => !hits(item)), allowed = tools.find(item => item.attackTargets && hits(item)) ?? tools.find(hits)
    assert(barred && allowed, `the dev items hold a tool barred at the fortress (#${barred?.id} ${barred?.name}) and one allowed there (#${allowed?.id} ${allowed?.name})`)

    const { segment, openFortress } = armyHelpers(page)
    await page.setViewportSize(WIDE_VIEW)
    const form = await openFortress()
    await segment(form, "Army", "Waves").click()
    await form.locator(".ant-collapse-header").first().click()
    await segment(form, "Wave 1 comes from", "Custom slots").click()
    const name = "Wave 1, Left flank, tool 1"
    const found = async id => {
        const dropdown = await openSelect(page, form.getByRole("combobox", { name, exact: true }), name)
        await page.keyboard.type(`#${id}`)
        await page.waitForTimeout(300)
        const texts = await dropdown.locator(".ant-select-item-option").allInnerTexts()
        if (id === barred.id)
            await page.screenshot({ path: `${out}/93-wave-targets-barred-1440.png` })
        await page.keyboard.press("Escape")
        await page.keyboard.press("Escape")
        return texts.some(text => new RegExp(`#${id}\\b`).test(text))
    }
    assert(await found(allowed.id), `the tool picker offers ${allowed.name} (#${allowed.id}), which can attack the fortress`)
    assert(!(await found(barred.id)), `the tool picker leaves out ${barred.name} (#${barred.id}), which can't`)
}

/** Sets the in-game presets Ironhold's bot last saw the game list, keeping the rest of its last report. */
const setGamePresets = gamePresets => withDatabase(db => db.query(
    `insert into bot_status (account_id, resources) select id, jsonb_build_object('gamePresets', $1::jsonb) from game_accounts where name = 'Ironhold'
     on conflict (account_id) do update set resources = coalesce(bot_status.resources, '{}'::jsonb) || jsonb_build_object('gamePresets', $1::jsonb)`,
    [JSON.stringify(gamePresets)]))

/**
 * In-game presets on Ironhold's Fortress, as the seeded demo player: the four presets of the 2026-11-22 trace offered by
 * name, one picked and saved as its number, a stored plan naming a preset the game doesn't list shown with a warning,
 * and the note for an account whose presets the bot hasn't read. Puts Ironhold's settings and report back at the end.
 */
async function driveGamePresets(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const plugin = "attackFortressesBurningSands"
    const stored = async () => (await rpc(page, "accounts/list")).find(a => a.id === ironhold.id).plugins[plugin]?.options ?? {}
    const { armyMode: _mode, waves: _waves, ...otherOptions } = ironhold.plugins[plugin]?.options ?? {}
    const before = { ...ironhold.plugins, ...(ironhold.plugins[plugin] && { [plugin]: { ...ironhold.plugins[plugin], options: otherOptions } }) }
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    const listed = [{ preset: 1, name: "shield" }, { preset: 2, name: "wall+moat" }, { preset: 3, name: "sand fire" }, { preset: 4, name: "samu" }]
    await setGamePresets(listed)
    const { pick, segment, save, openFortress } = armyHelpers(page)
    const choicesOf = async box => {
        await box.scrollIntoViewIfNeeded()
        await box.click()
        const options = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")
        await options.first().waitFor()
        // antd draws only the options in view, so the list is read one option at a time with the arrow keys.
        const active = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-active")
        // It opens on the picked option and wraps at the end, so it goes round once and is put back in list order.
        const seen = [await active.innerText()]
        for (let i = 0; i < 60; i++) {
            await page.keyboard.press("ArrowDown")
            const text = await active.innerText()
            if (text === seen[0]) break
            seen.push(text)
        }
        await page.keyboard.press("Escape")
        const first = Math.max(0, seen.indexOf("Empty (no troops)"))
        return [...seen.slice(first), ...seen.slice(0, first)]
    }

    await page.setViewportSize(WIDE_VIEW)
    let form = await openFortress()
    assert(JSON.stringify((await rpc(page, "accounts/list")).find(a => a.id === ironhold.id).status.gamePresets) === JSON.stringify(listed), "the API shows the presets the bot last saw the game list")
    await segment(form, "Army", "Waves").click()
    const headers = form.locator(".ant-collapse-header")
    await headers.nth(0).click()
    const box = form.getByRole("combobox", { name: "In-game preset for wave 1", exact: true })
    await box.waitFor()
    const choices = await choicesOf(box)
    assert(JSON.stringify(choices.slice(0, 6)) === JSON.stringify(["Empty (no troops)", "shield (preset 1)", "wall+moat (preset 2)", "sand fire (preset 3)", "samu (preset 4)", "Preset 5 (not in the game's list)"]), `the list offers each listed preset by name, then the slots the game didn't list (${JSON.stringify(choices.slice(0, 6))})`)
    assert(choices.length === 31 && choices[30] === "Preset 30 (not in the game's list)", `the list offers all 30 slots (${choices.length} choices, last ${choices.at(-1)})`)
    assert(await form.getByText("Pick a preset saved in the game.", { exact: false }).isVisible(), "the note says to pick a preset saved in the game")
    await pick(form, "In-game preset for wave 1", "samu (preset 4)")
    assert(await headers.nth(0).locator(".ant-tag").innerText() === "samu (preset 4)", "wave 1's tag names the preset")
    assert(await form.locator(".ant-alert-warning").count() === 0, "a listed preset brings no warning")
    await axe(page, "game presets 1440")
    await page.screenshot({ path: `${out}/95-game-presets-1440.png`, fullPage: true })
    await save()
    let options = await stored()
    assert(options.armyMode === "waves" && JSON.stringify(options.waves.waves[0]) === JSON.stringify({ kind: "preset", preset: 4 }), "the API stores wave 1 as preset 4")

    const naming9 = { ...options, waves: { ...options.waves, waves: [{ kind: "preset", preset: 9 }, ...options.waves.waves.slice(1)] } }
    const saved = (await rpc(page, "accounts/list")).find(a => a.id === ironhold.id).plugins
    const updated = await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...saved, [plugin]: { ...saved[plugin], options: naming9 } } })
    assert(updated?.plugins?.[plugin]?.options?.waves?.waves?.[0]?.preset === 9, `a plan naming preset 9 is stored through the API (${JSON.stringify(updated).slice(0, 300)})`)
    await page.reload()
    form = await openFortress()
    assert(await form.locator(".ant-alert-warning", { hasText: "A wave uses a preset the game didn't list" }).isVisible(), "a stored plan naming a preset the game doesn't list shows the warning")
    await form.locator(".ant-collapse-header").nth(0).click()
    const unlisted = form.getByRole("combobox", { name: "In-game preset for wave 1", exact: true })
    await unlisted.waitFor()
    assert(await form.locator(".ant-select-content", { hasText: "Preset 9 (not in the game's list)" }).count() === 1, "the wave shows preset 9 as not in the game's list")
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    await axe(page, "game presets unlisted 390")
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "nothing overflows at 390")
    await page.screenshot({ path: `${out}/96-game-presets-unlisted-390.png`, fullPage: true })

    await setGamePresets([])
    await page.setViewportSize(WIDE_VIEW)
    await page.reload()
    form = await openFortress()
    assert(await form.locator(".ant-alert-warning").count() === 0, "with no presets read, a named preset brings no warning")
    await form.locator(".ant-collapse-header").nth(0).click()
    assert(await form.getByText("The bot hasn't read this account's in-game presets yet.", { exact: false }).isVisible(), "an account whose presets aren't read says when the bot reads them")
    const unreadBox = form.getByRole("combobox", { name: "In-game preset for wave 1", exact: true })
    const waveOne = form.locator(".ant-collapse-header").nth(0)
    if (await waveOne.getAttribute("aria-expanded") !== "true") await waveOne.click()
    await unreadBox.waitFor()
    const unread = await choicesOf(unreadBox)
    assert(unread.length === 31 && unread[1] === "Preset 1" && unread[30] === "Preset 30", `before the bot has read the game's list, every slot is offered by number (${unread.length} choices: ${unread.slice(0, 3).join(", ")} … ${unread.at(-1)})`)
    await pick(form, "In-game preset for wave 1", "Preset 7")
    assert(await form.locator(".ant-collapse-header").nth(0).locator(".ant-tag").innerText() === "Preset 7", "wave 1's tag shows the picked slot")
    await save()
    options = await stored()
    assert(JSON.stringify(options.waves.waves[0]) === JSON.stringify({ kind: "preset", preset: 7 }), "a slot picked before the bot has read the list is stored as its number")
    await page.screenshot({ path: `${out}/97-game-presets-unread-1440.png`, fullPage: true })

    await rpc(page, "accounts/update", { id: ironhold.id, plugins: ironhold.plugins })
    assert(JSON.stringify((await stored()).waves ?? null) === JSON.stringify(ironhold.plugins[plugin]?.options?.waves ?? null), "Ironhold's settings are back as they were")
}

/**
 * The army settings, as the seeded demo player on Ironhold: the Autofill or Waves switch and its summary on Fortress, the
 * wave editor (every wave opened, an in-game preset, custom flanks, a support tool, a courtyard row), a save read back
 * through the API and after a reload, then a virtual preset made, sent by the module, refused for deletion while in
 * use, and deleted. Puts Ironhold's plugin settings back at the end.
 */
async function driveArmies(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const plugin = "attackFortressesBurningSands"
    const stored = async () => (await rpc(page, "accounts/list")).find(a => a.id === ironhold.id).plugins[plugin]?.options ?? {}
    // Starts from no army settings and no presets, even after a run that failed before putting them back.
    const { armyMode: _mode, waves: _waves, ...otherOptions } = ironhold.plugins[plugin]?.options ?? {}
    const before = { ...ironhold.plugins, ...(ironhold.plugins[plugin] && { [plugin]: { ...ironhold.plugins[plugin], options: otherOptions } }) }
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    for (const preset of await rpc(page, "virtualPresets/list"))
        await rpc(page, "virtualPresets/remove", { id: preset.id })
    const { pick, segment, saveBar, save, openFortress } = armyHelpers(page)

    await page.setViewportSize(WIDE_VIEW)
    let form = await openFortress()
    const summary = () => form.locator("[data-army-summary]").innerText()
    assert(await summary() === "L+CY · 3w · no tools", `Fortress starts on Autofill, summed up as "${await summary()}"`)
    assert(await form.getByLabel("Horse", { exact: true }).isVisible(), "the fortress plugin has a Horse choice")
    assert(await form.locator(".ant-select-content", { hasText: /^Feather$/ }).count() === 1, "the horse starts on the feather the plugin always rode")
    assert(await form.getByRole("region", { name: "Courtyard troops" }).count() === 0, "on Autofill the wave editor isn't drawn")
    assert(await form.getByLabel("Unit order", { exact: true }).isVisible() && await form.getByLabel("Troop supply", { exact: true }).isVisible(), "Unit order and Troop supply show on Autofill")
    await axe(page, "fortress autofill 1440")
    await page.screenshot({ path: `${out}/60-army-autofill-1440.png`, fullPage: true })

    await segment(form, "Army", "Waves").click()
    assert(await summary() === "No waves written yet", "switching to Waves says no waves are written yet")
    assert(!(await form.getByLabel("Unit order", { exact: true }).isVisible()), "the autofill options hide on Waves")
    assert(await saveBar.count() === 1, "the switch is a change to save")
    const headers = form.locator(".ant-collapse-header")
    assert(await headers.count() === 4 && await form.locator(".ant-collapse-header .ant-tag", { hasText: "Empty" }).count() === 4, "the editor lists waves 1 to 4, each Empty")
    for (let n = 1; n <= 4; n++) {
        await headers.nth(n - 1).click()
        await form.getByRole("combobox", { name: `In-game preset for wave ${n}`, exact: true }).waitFor()
    }
    assert(true, "each wave opens on its in-game preset choice")

    const presetBox = form.getByRole("combobox", { name: "In-game preset for wave 4", exact: true })
    await presetBox.scrollIntoViewIfNeeded()
    await presetBox.click()
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").first().waitFor()
    const presetChoices = await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").allInnerTexts()
    assert(presetChoices[0] === "Empty (no troops)" && presetChoices[1] === "Preset 1", `with no in-game presets read yet, the list offers Empty, then the 30 slots by number (${JSON.stringify(presetChoices)})`)
    await page.keyboard.press("Escape")

    await segment(form, "Wave 1 comes from", "Custom slots").click()
    const ranged = await pick(form, "Wave 1, Left flank, troop 1")
    await form.getByRole("spinbutton", { name: "Wave 1, Left flank, troop 1: how many" }).fill("40")
    const ladder = await pick(form, "Wave 1, Left flank, tool 1")
    await pick(form, "Wave 1, Front, troop 6")
    await form.getByRole("spinbutton", { name: "Wave 1, Front, troop 6: how many" }).fill("9999")
    await form.getByRole("spinbutton", { name: "Wave 1, Front, troop 6: how many" }).blur()
    assert(await headers.nth(0).locator(".ant-tag").innerText() === "Custom · 3 filled", "wave 1's tag counts its filled slots")
    await segment(form, "Wave 2 comes from", "Custom slots").click()
    await pick(form, "Wave 2, Right flank, troop 2")
    const support = await pick(form, "Support tool 1")
    await pick(form, "Courtyard row 1")
    await form.getByRole("spinbutton", { name: "Courtyard row 1: how many" }).fill("25")
    await form.getByRole("spinbutton", { name: "Courtyard row 1: how many" }).blur()
    assert(await summary() === "Waves written: 2 of 4 · Support tools: 1 · Courtyard rows: 1", `the summary counts what is written: "${await summary()}"`)
    await axe(page, "fortress waves editor 1440")
    await page.screenshot({ path: `${out}/61-army-waves-editor-1440.png`, fullPage: true })

    await save()
    let options = await stored()
    const troop = (await rpc(page, "catalog/gameItems", { kinds: ["troop"], locale: "en" }))[0]
    assert(options.armyMode === "waves" && options.waves.kind === "manual", "the API stores Waves mode and a written plan")
    assert(JSON.stringify(options.waves.waves[0].left.units[0]) === JSON.stringify({ item: troop.id, amount: 40 }), `wave 1's left flank holds 40 of ${ranged}`)
    assert(options.waves.waves[0].left.tools[0].amount === 10 && options.waves.waves[0].front.units[5].amount === 9999, `the tool slot (${ladder}) keeps its starting 10, and the last front slot its 9999`)
    assert(options.waves.waves[1].kind === "custom" && options.waves.waves[1].right.units[1] !== null && options.waves.waves[2].kind === "preset" && options.waves.waves[3].preset === 0, "wave 2 is custom, waves 3 and 4 are the empty preset")
    assert(options.waves.ast[0] !== null && options.waves.ast[1] === null && options.waves.rw[0].amount === 25 && options.waves.rw[1] === null, `the plan holds ${support} and a courtyard row of 25`)

    await page.reload()
    form = await openFortress()
    assert(await summary() === "Waves written: 2 of 4 · Support tools: 1 · Courtyard rows: 1", "after a reload the page still shows the saved plan's summary")
    assert(await form.locator(".ant-collapse-item-active").count() === 2, "the two written waves open by themselves")
    assert(await form.getByRole("spinbutton", { name: "Wave 1, Left flank, troop 1: how many" }).inputValue() === "40", "wave 1's amount reads back")
    assert(await form.getByRole("spinbutton", { name: "Courtyard row 1: how many" }).inputValue() === "25", "the courtyard row reads back")
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the wave editor at 390")
    await axe(page, "fortress waves editor 390")
    await page.screenshot({ path: `${out}/61-army-waves-editor-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    await segment(form, "Army", "Autofill").click()
    assert(await summary() === "L+CY · 3w · no tools", "back on Autofill the summary is the autofill's")
    await segment(form, "Army", "Waves").click()
    assert(await form.getByRole("spinbutton", { name: "Wave 1, Left flank, troop 1: how many" }).inputValue() === "40", "the plan is still there after a look at Autofill")
    assert(await saveBar.count() === 0, "and nothing is left to save")

    // Virtual presets: make one, send it from the module, and delete it.
    await sidebar(page, "Virtual presets")
    await page.getByRole("button", { name: "New preset" }).waitFor()
    assert(await page.getByText("No virtual presets yet.", { exact: false }).isVisible(), "the Virtual presets page starts empty for Ironhold")
    await axe(page, "virtual presets empty 1440")
    await page.getByRole("button", { name: "New preset" }).click()
    await page.getByRole("button", { name: "Save" }).click()
    assert(await page.getByRole("alert").filter({ hasText: "Give the preset a name." }).count() === 1, "a preset without a name is refused under its field")
    const name = `Ranged first ${Date.now().toString(36)}`
    await page.getByLabel("Name", { exact: true }).fill(name)
    await page.locator(".ant-collapse-header").nth(0).click()
    await segment(page, "Wave 1 comes from", "Custom slots").click()
    await pick(page, "Wave 1, Left flank, troop 1")
    await pick(page, "Courtyard row 2")
    await axe(page, "virtual preset editor 1440")
    await page.screenshot({ path: `${out}/62-virtual-preset-editor-1440.png`, fullPage: true })
    await page.getByRole("button", { name: "Save" }).click()
    await page.getByText(`${name} saved`).first().waitFor()
    const row = page.locator(".gge-preset-list li", { hasText: name })
    assert(await row.getByText("Waves written: 1 of 4 · Support tools: 0 · Courtyard rows: 1").count() === 1, "the list shows the new preset and what it holds")
    const [preset] = await rpc(page, "virtualPresets/list")
    assert(preset.name === name && preset.plan.waves[0].kind === "custom" && preset.plan.rw[1] !== null, "the API lists the preset with its plan")
    await atBothWidths(page, "63-virtual-presets-list", "virtual presets list")

    form = await openFortress()
    await segment(form, "Waves come from", "Virtual preset").click()
    assert(await summary() === `Virtual preset: ${name}`, "picking Virtual preset sums up as the preset's name")
    assert(await form.getByRole("region", { name: "Courtyard troops" }).count() === 0, "the written plan's editor gives way to the preset choice")
    await page.screenshot({ path: `${out}/64-army-virtual-1440.png`, fullPage: true })
    await save()
    options = await stored()
    assert(options.waves.kind === "virtual" && options.waves.presetId === preset.id, "the API stores the module's plan as that virtual preset")

    await sidebar(page, "Virtual presets")
    await page.locator(".gge-preset-list li", { hasText: name }).getByText("Sent by: Ironhold: Attack fortresses (Burning Sands)").waitFor()
    assert(true, "the list says which module sends the preset")
    await page.getByRole("button", { name: `Delete ${name}` }).click()
    const inUse = page.getByRole("dialog", { name: "This preset is in use" })
    assert(await inUse.getByText(`${name} is still sent by Ironhold: Attack fortresses (Burning Sands).`, { exact: false }).count() === 1, "deleting a preset a module still sends is stopped, naming the account and module")
    await page.screenshot({ path: `${out}/65-virtual-preset-in-use-1440.png` })
    await inUse.getByRole("button", { name: "OK" }).click()
    const refused = await rpc(page, "virtualPresets/remove", { id: preset.id })
    assert((await rpc(page, "virtualPresets/list")).length === 1, `the API refuses it too (${refused?.data?.code ?? refused?.code})`)

    form = await openFortress()
    await segment(form, "Waves come from", "Written here").click()
    assert(await summary() === "Waves written: 0 of 4 · Support tools: 0 · Courtyard rows: 0", "switching back to Written here starts a new plan, since the preset took the saved one's place")
    await segment(form, "Army", "Autofill").click()
    await save()
    assert((await stored()).waves.kind === "manual", "the module no longer names the preset")
    await sidebar(page, "Virtual presets")
    await page.getByRole("button", { name: `Delete ${name}` }).click()
    await page.getByRole("dialog", { name: `Delete ${name}?` }).getByRole("button", { name: "Delete" }).click()
    await page.getByText(`${name} deleted`).first().waitFor()
    assert((await rpc(page, "virtualPresets/list")).length === 0, "once no module sends it the preset deletes")

    // Right to left, and the settings as they were.
    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.goto(`${CLIENT_URL}/m/fortress?account=${ironhold.id}`)
    await page.locator("[data-army-summary]").first().waitFor()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the army settings in Arabic at 1440")
    await axe(page, "fortress army settings ar 1440")
    await page.screenshot({ path: `${out}/66-army-ar-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the army settings in Arabic at 390")
    await axe(page, "fortress army settings ar 390")
    await page.screenshot({ path: `${out}/66-army-ar-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    assert((await stored()).armyMode === undefined, "Ironhold's plugin settings are back as they were")
}

/**
 * The wave editor's growth, as the seeded demo player on Ironhold's Fortress: four waves to begin with, "Apply to the rest
 * of the waves" on wave 1, two waves added and one written apart, a save read back through the API and after a reload,
 * a wave removed, the plan grown to the 25-wave limit, and a one-wave plan that can't shrink or copy. Runs axe at 1440,
 * 390 and in Arabic. Puts Ironhold's plugin settings back at the end.
 */
async function driveUxWaves(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const plugin = "attackFortressesBurningSands"
    const stored = async () => (await rpc(page, "accounts/list")).find(a => a.id === ironhold.id).plugins[plugin]?.options ?? {}
    const { armyMode: _mode, waves: _waves, ...otherOptions } = ironhold.plugins[plugin]?.options ?? {}
    const before = { ...ironhold.plugins, ...(ironhold.plugins[plugin] && { [plugin]: { ...ironhold.plugins[plugin], options: otherOptions } }) }
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    const { pick, segment, saveBar, save, openFortress } = armyHelpers(page)

    await page.setViewportSize(WIDE_VIEW)
    let form = await openFortress()
    const summary = () => form.locator("[data-army-summary]").innerText()
    const count = () => form.locator("[data-wave-count]").innerText()
    const headers = form.locator(".ant-collapse-header")
    await segment(form, "Army", "Waves").click()
    assert(await count() === "4 of 25 waves" && await headers.count() === 4, "a new plan starts with 4 of 25 waves")
    assert(await form.getByRole("button", { name: "Add wave" }).isEnabled(), "Add wave is on below the limit")

    await headers.nth(0).click()
    await segment(form, "Wave 1 comes from", "Custom slots").click()
    await pick(form, "Wave 1, Left flank, troop 1")
    await form.getByRole("spinbutton", { name: "Wave 1, Left flank, troop 1: how many" }).fill("40")
    await pick(form, "Wave 1, Front, troop 6")
    await form.getByRole("spinbutton", { name: "Wave 1, Front, troop 6: how many" }).fill("500")
    await form.getByRole("spinbutton", { name: "Wave 1, Front, troop 6: how many" }).blur()
    await form.getByRole("button", { name: "Apply to the rest of the waves" }).click()
    const tags = await headers.locator(".ant-tag").allInnerTexts()
    assert(tags.length === 4 && tags.every(tag => tag === "Custom · 2 filled"), `wave 1 copied into waves 2 to 4 (${tags.join(" | ")})`)

    await form.getByRole("button", { name: "Add wave" }).click()
    await form.getByRole("button", { name: "Add wave" }).click()
    assert(await count() === "6 of 25 waves" && await headers.count() === 6, "two added waves make 6 of 25")
    assert(await headers.nth(5).locator(".ant-tag").innerText() === "Empty", "an added wave is empty")
    assert(await form.getByText("The game sends at most 4 waves", { exact: false }).isVisible(), "past 4 waves the editor says the game sends at most 4 plus the commander's")
    await headers.nth(5).click()
    await segment(form, "Wave 6 comes from", "Custom slots").click()
    await pick(form, "Wave 6, Right flank, troop 1")
    await form.getByRole("spinbutton", { name: "Wave 6, Right flank, troop 1: how many" }).fill("12")
    await form.getByRole("spinbutton", { name: "Wave 6, Right flank, troop 1: how many" }).blur()
    assert(await summary() === "Waves written: 5 of 6 · Support tools: 0 · Courtyard rows: 0", `the summary counts 5 of 6 (${await summary()})`)
    assert(await form.getByRole("button", { name: "Apply to the rest of the waves" }).count() === 1, "of the open waves 1 and 6 only the last has no Apply to the rest button")
    await axe(page, "six waves 1440")
    await page.screenshot({ path: `${out}/90-ux-waves-six-1440.png`, fullPage: true })

    await save()
    let waves = (await stored()).waves.waves
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    assert(waves.length === 6 && [1, 2, 3].every(i => same(waves[i], waves[0])) && waves[0].kind === "custom", "the API stores six waves, 2 to 4 equal to wave 1")
    assert(waves[4].kind === "preset" && waves[4].preset === 0 && waves[5].right.units[0].amount === 12, "wave 5 is empty and wave 6 holds 12 on the right flank")
    await page.reload()
    form = await openFortress()
    assert(await count() === "6 of 25 waves" && await summary() === "Waves written: 5 of 6 · Support tools: 0 · Courtyard rows: 0", "after a reload the six waves are still there")

    await form.locator(".ant-collapse-item-active").first().waitFor()
    await headers.nth(4).click()
    await form.getByRole("button", { name: "Remove wave 5" }).click()
    assert(await count() === "5 of 25 waves", "removing wave 5 leaves 5 of 25")
    await save()
    waves = (await stored()).waves.waves
    assert(waves.length === 5 && waves[4].right.units[0].amount === 12, "the API stores five waves, the one written apart now last")

    const add = form.getByRole("button", { name: "Add wave" })
    for (let i = 0; i < 20; i++) await add.click()
    assert(await count() === "25 of 25 waves" && await add.isDisabled(), "the plan stops at 25 waves and Add wave turns off")
    await axe(page, "twenty-five waves 1440")
    await page.screenshot({ path: `${out}/91-ux-waves-25-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the 25-wave editor at 390")
    await axe(page, "twenty-five waves 390")
    await page.screenshot({ path: `${out}/91-ux-waves-25-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await save()
    assert((await stored()).waves.waves.length === 25, "the API stores 25 waves")

    const one = { ...(await stored()).waves, waves: [(await stored()).waves.waves[0]] }
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...before, [plugin]: { ...before[plugin], options: { ...otherOptions, armyMode: "waves", waves: one } } } })
    await page.reload()
    form = await openFortress()
    assert(await count() === "1 of 25 waves", "a stored one-wave plan opens as 1 of 25")
    await headers.nth(0).click()
    assert(await form.getByRole("button", { name: "Remove wave 1" }).isDisabled() && await form.getByRole("button", { name: "Apply to the rest of the waves" }).count() === 0, "a single wave can't be removed or copied")

    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.goto(`${CLIENT_URL}/m/fortress?account=${ironhold.id}`)
    await page.locator("[data-wave-count]").first().waitFor()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the wave editor is right to left")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the wave editor in Arabic at 1440")
    await axe(page, "waves editor ar 1440")
    await page.screenshot({ path: `${out}/92-ux-waves-ar-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the wave editor in Arabic at 390")
    await axe(page, "waves editor ar 390")
    await page.screenshot({ path: `${out}/92-ux-waves-ar-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    assert((await stored()).armyMode === undefined, "Ironhold's plugin settings are back as they were")
}

/** The roster as account cards: figures from seeded reports, the amber border, the card's menu and bulk bar, 44 px targets on a phone, and light and dark shots. */
async function driveAccountCards(page) {
    await insertResources({ accountName: "Ravenmoor", resources: { cash: 2_000_000, gold: 90, attackDailyCount: 1204 } })
    await insertResources({ accountName: "Duskmere", resources: { cash: 500_000, attackDailyCount: 612 } })
    await insertResources({ accountName: "Thornwick", resources: { cash: 10_000 } })
    await setMaxBots("demo", 8)
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(CLIENT_URL)
    const cards = page.getByRole("article")
    const card = name => page.getByRole("article", { name, exact: true })
    await cards.first().waitFor()
    const listed = await rpc(page, "accounts/list")
    assert(await cards.count() === listed.length && await page.locator(".ant-table").count() === 0, `the roster is ${listed.length} cards, not a table`)
    assert(await card("Ravenmoor").locator("dd").nth(1).innerText() === "1,204", "an account's attacks today come from its last report, with locale grouping")
    assert(await card("Thornwick").locator("dd").nth(1).innerText() === "—", "an account that reported no attack count shows a dash")
    assert(await card("Duskmere").getAttribute("data-attention") !== null && await card("Ironhold").getAttribute("data-attention") === null, "only an account in an error state has the amber border")
    assert(await card("Duskmere").evaluate(el => getComputedStyle(el).borderTopColor) === await page.evaluate(() => { const probe = document.createElement("i"); probe.style.color = "var(--gge-amber)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color }), "the amber border is the theme's amber")
    assert(await card("Duskmere").getByText("Error", { exact: true }).isVisible(), "the error account says Error in words")
    const href = await card("Ironhold").getByRole("link", { name: "Open Ironhold", exact: true }).getAttribute("href")
    assert(href === `/a/${listed.find(a => a.name === "Ironhold").id}`, `a card's primary action is Open, to that account's Command Center (${href})`)
    await card("Ironhold").getByRole("button", { name: "More actions for Ironhold" }).click()
    await page.getByRole("menuitem", { name: /^Edit/ }).first().waitFor()
    assert(new URL(page.url()).pathname === "/", "a click on a card's own menu does not open the account")
    await page.keyboard.press("Escape")
    await card("Ironhold").locator(".gge-account-card-name").click()
    await page.waitForURL(url => url.pathname === `/a/${listed.find(a => a.name === "Ironhold").id}/live`)
    assert(true, "a click on a card's name opens that account's Command Center")
    await page.goto(CLIENT_URL)
    await cards.first().waitFor()
    assert(await card("Ironhold").getByRole("link", { name: /^Automation for/ }).count() === 0 && await card("Ironhold").getByRole("button", { name: /^Account settings for/ }).count() === 0, "a card has no Automation link and no gear")
    await axe(page, "account cards 1440")
    await page.screenshot({ path: `${out}/phase4-cards-light-1440.png`, fullPage: true })

    await card("Ironhold").getByRole("checkbox", { name: "Select Ironhold" }).check()
    await card("Ravenmoor").getByRole("checkbox", { name: "Select Ravenmoor" }).check()
    await page.getByText("2 selected").waitFor()
    assert(await card("Ironhold").getAttribute("data-selected") !== null, "a ticked card is marked")
    await page.getByRole("button", { name: /^(pause )?Stop$/ }).click()
    await card("Ironhold").getByRole("button", { name: "Start Ironhold" }).waitFor()
    await card("Ravenmoor").getByRole("button", { name: "Start Ravenmoor" }).waitFor()
    assert(true, "the bulk Stop stopped both ticked cards")
    await page.getByRole("button", { name: /^(caret-right )?Start$/ }).click()
    await card("Ironhold").getByRole("button", { name: "Stop Ironhold" }).waitFor()
    await card("Ravenmoor").getByRole("button", { name: "Stop Ravenmoor" }).waitFor()
    assert(true, "the bulk Start brought them back")
    await card("Ironhold").getByRole("checkbox").uncheck()
    await card("Ravenmoor").getByRole("checkbox").uncheck()
    await page.getByText("2 selected").waitFor({ state: "hidden" })

    const more = page.getByRole("button", { name: "More actions for Ironhold" })
    await more.focus()
    await page.keyboard.press("Enter")
    const menu = page.getByRole("menu")
    await menu.waitFor()
    assert(await menu.getByRole("menuitem").count() === 3 && await page.getByRole("menuitem", { name: "Edit Ironhold", exact: true }).isVisible() && await page.getByRole("menuitem", { name: "Remove Ironhold", exact: true }).isVisible(), "the keyboard opens the menu with Edit, Add event twin and Remove")
    await page.screenshot({ path: `${out}/phase4-cards-menu-1440.png` })
    await page.getByRole("menuitem", { name: "Remove Ironhold" }).click()
    await page.getByText("Remove 1 account?").waitFor()
    await page.screenshot({ path: `${out}/phase4-cards-remove-confirm-1440.png` })
    await page.getByRole("button", { name: "Cancel" }).click()
    await page.getByText("Remove 1 account?").waitFor({ state: "hidden" })
    assert(await card("Ironhold").isVisible() && (await rpc(page, "accounts/list")).length === listed.length, "cancelling the confirmation keeps the account")
    await editAccount(page, "Ironhold")
    await page.getByRole("dialog").getByLabel("Game account name").waitFor()
    assert(await page.getByRole("dialog").getByRole("tab").count() === 0, "Edit in the menu opens the drawer with the login only, with no tabs")
    await page.keyboard.press("Escape")
    await drawerClosed(page)
    const tile = page.getByRole("button", { name: "Add account", exact: true }).last()
    assert(await tile.isDisabled() === await page.getByRole("button", { name: "Add account", exact: true }).first().isDisabled(), "the Add account tile is disabled exactly when the header button is")

    await setMaxBots("demo", 2)
    await page.reload()
    await card("Newkeep").getByText("Over plan limit").waitFor()
    assert(await card("Newkeep").getByRole("button", { name: "Start Newkeep" }).isDisabled() && await card("Ironhold").getByText("Over plan limit").count() === 0, "an account past the plan shows Over plan limit with Start disabled, and the oldest accounts don't")
    await page.screenshot({ path: `${out}/phase4-cards-over-plan-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the roster at 390")
    const small = await card("Ironhold").locator("button, a[href], input").evaluateAll(els => els.map(el => { const box = (el.closest("label") ?? el).getBoundingClientRect(); return { label: el.getAttribute("aria-label") ?? el.textContent, w: Math.round(box.width), h: Math.round(box.height) } }).filter(t => t.w < 44 || t.h < 44))
    assert(small.length === 0, `every control on a card is at least 44 px at 390 (${JSON.stringify(small)})`)
    assert(await card("Ironhold").evaluate(el => el.getBoundingClientRect().width) > 300, "one card per row on a phone")
    await axe(page, "account cards 390")
    await page.screenshot({ path: `${out}/phase4-cards-light-390.png`, fullPage: true })
    await page.evaluate(() => localStorage.setItem("gge.theme", "dark"))
    await page.reload()
    await cards.first().waitFor()
    await axe(page, "account cards dark 390")
    await page.screenshot({ path: `${out}/phase4-cards-dark-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await page.waitForTimeout(300)
    await axe(page, "account cards dark 1440")
    await page.screenshot({ path: `${out}/phase4-cards-dark-1440.png`, fullPage: true })
    await page.evaluate(() => localStorage.removeItem("gge.theme"))
    await setMaxBots("demo", 1)
    await page.reload()
    await cards.first().waitFor()
}

const cardsFit = page => page.evaluate(() => [...document.querySelectorAll(".gge-account-grid > *")].every(el => { const box = el.getBoundingClientRect(); return box.left >= -1 && box.right <= innerWidth + 1 }))
async function driveOverviewShell(page, ironhold, other) {
    const pathOf = id => url => url.pathname === `/a/${id}/live`
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(CLIENT_URL)
    await openLink(page).waitFor()
    const header = page.locator(".gge-center-header")
    assert(await header.count() === 1 && await page.locator("header.ant-layout-header").count() === 1, "the account center has one header row")
    const brand = await header.innerText()
    assert(/NeiseBot/.test(brand) && /Account center/.test(brand) && await header.getByRole("tablist").getByRole("tab", { name: /Accounts$/ }).count() === 1, "the header holds the brand, Account center and the tabs")
    assert(await page.locator(".ant-layout-sider").count() === 0 && await page.getByRole("navigation", { name: "Modules" }).count() === 0, "the account center has no sidebar")
    assert(await page.getByRole("heading", { level: 1, name: "Accounts" }).isVisible() && await page.getByText("Open an account to manage its tasks").isVisible(), "the page head has the title and its line")
    assert(await page.locator(".gge-page-head").getByRole("button", { name: "Add account" }).isVisible(), "the page head has Add account")

    await header.getByRole("button", { name: /Command Center$/ }).click()
    await page.waitForURL(pathOf(ironhold.id))
    assert(true, "the Command Center button opens the last account")
    await page.goto(CLIENT_URL)
    const switcher = page.getByRole("combobox", { name: "Switch account" })
    await page.waitForFunction(name => document.querySelector(".gge-center-switch")?.innerText.startsWith(name), `${ironhold.name} · `, { timeout: 10_000 })
    assert((await selectShown(switcher)).startsWith(`${ironhold.name} · `), `the switcher shows the last account and its status (${await selectShown(switcher)})`)
    await switcher.click()
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: other.name }).first().click()
    await page.waitForURL(pathOf(other.id))
    assert(true, "the switcher opens the account picked")

    await page.goto(CLIENT_URL)
    await openLink(page).waitFor()
    await page.getByRole("article", { name: ironhold.name, exact: true }).locator(".gge-account-card-sub").click()
    await page.waitForURL(pathOf(ironhold.id))
    assert(true, "a click on the card's body opens its Command Center")

    await page.goto(CLIENT_URL)
    const drawer = await openFigures(page)
    await drawer.getByRole("button", { name: `Open ${ironhold.name}` }).click()
    await page.waitForURL(pathOf(ironhold.id))
    await page.getByRole("dialog", { name: "Account overview" }).waitFor({ state: "hidden" })
    assert(true, "the pill opens the drawer, and its account link opens that account")

    await page.evaluate(() => localStorage.removeItem("gge.lastAccount"))
    await page.goto(CLIENT_URL)
    await openLink(page).waitFor()
    assert(await header.getByRole("button", { name: /Command Center$/ }).isDisabled(), "with no account opened yet the Command Center button is off")
    await page.evaluate(id => localStorage.setItem("gge.lastAccount", id), ironhold.id)

    for (const [name, path] of [["accounts", "/"], ["plan", "/plan"], ["settings", "/settings"]]) {
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            for (const theme of ["light", "dark"]) {
                await page.setViewportSize({ width, height })
                await page.evaluate(t => t === "dark" ? localStorage.setItem("gge.theme", "dark") : localStorage.removeItem("gge.theme"), theme)
                await page.goto(CLIENT_URL + path)
                await page.locator(".gge-center-tabs").waitFor()
                await page.waitForTimeout(500)
                assert(await overflowOf(page) <= 0, `no horizontal overflow on the account center's ${name} at ${width}, ${theme}`)
                if (theme === "light") await axe(page, `account center ${name} ${width}`)
                await page.screenshot({ path: `${out}/account-center-${name}-${theme}-${width}.png` })
                if (name === "accounts") {
                    await openFigures(page)
                    await page.waitForTimeout(400)
                    if (theme === "light") await axe(page, `account center figures drawer ${width}`)
                    await page.screenshot({ path: `${out}/account-center-${name}-drawer-${theme}-${width}.png` })
                }
            }
        }
    }
    await page.evaluate(() => localStorage.removeItem("gge.theme"))
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.goto(CLIENT_URL)
    await page.getByRole("article").first().waitFor({ timeout: 90_000 })
    const box = await page.locator(".gge-figures-pill").boundingBox()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl" && box.x < 720, `in Arabic the pill is at the bottom left (x ${Math.round(box.x)})`)
    await axe(page, "account center Arabic 1440")
    await page.screenshot({ path: `${out}/account-center-accounts-ar-1440.png` })
    await rpc(page, "account/setLocale", { locale: null })
    await page.setViewportSize(WIDE_VIEW)
}

/** The Command Center: a card's Open, the sidebar and header, switching account on the same page, every tab by its own address, the old links, an unknown id. Light and dark, 1440 and 390. */
async function driveCommandCenter(page) {
    const accounts = await rpc(page, "accounts/list")
    const ironhold = accounts.find(a => a.name === "Ironhold"), other = accounts.find(a => a.name === "Ravenmoor")
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "running" })
    const nav = page.getByRole("navigation", { name: "Modules" })
    const shot = async name => {
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            for (const theme of ["light", "dark"]) {
                await page.setViewportSize({ width, height })
                await page.evaluate(t => t === "dark" ? localStorage.setItem("gge.theme", "dark") : localStorage.removeItem("gge.theme"), theme)
                await page.reload()
                await page.getByRole("combobox", { name: "Switch account" }).waitFor()
                await page.waitForTimeout(400)
                assert(await overflowOf(page) <= 0, `no horizontal overflow on ${name} at ${width}, ${theme}`)
                await page.screenshot({ path: `${out}/command-center-${name}-${theme}-${width}.png`, fullPage: false })
            }
        }
        await page.evaluate(() => localStorage.removeItem("gge.theme"))
        await page.setViewportSize(WIDE_VIEW)
    }

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(CLIENT_URL)
    await page.getByRole("tab", { name: /Accounts$/ }).waitFor()
    assert(await page.getByRole("navigation", { name: "Modules" }).count() === 0, "the account center has no sidebar")
    assert(await page.getByRole("tab", { name: /Accounts$/, selected: true }).count() === 1 && await page.getByRole("tab", { name: /Settings$/ }).count() === 1, "the account center has its own tabs, Accounts and Settings")
    await openLink(page).click()
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/live`)
    const labels = (await nav.locator("a[href]").allInnerTexts()).map(label => label.replace(/\nSoon$/, "").trim())
    assert(JSON.stringify(labels) === JSON.stringify(SIDEBAR_LINKS), `Open enters the Command Center with one sidebar list, Accounts first (${labels.join(", ")})`)
    assert(await nav.locator(".gge-nav-group-button").count() === 0, "the sidebar has no group heading")
    await nav.getByRole("link", { name: "Accounts", exact: true }).click()
    await page.waitForURL(url => url.pathname === "/")
    await page.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
    assert(true, "the Accounts link returns to the account center")
    await openLink(page).click()
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/live`)
    const switcher = page.getByRole("combobox", { name: "Switch account" })
    assert((await selectShown(switcher)).startsWith("Ironhold"), "the header's switcher shows the account")
    await page.getByText(/^Attacks today [\d,]+/).first().waitFor()
    assert(await page.getByText(/^Attacks today [\d,]+( \/ [\d,]+)?$/).first().isVisible(), "the header says Attacks today with the cap")
    assert(await page.getByRole("button", { name: /(Stop|Start) the bot$/ }).first().isVisible(), "the header has Start or Stop for the account")
    await page.getByRole("tab", { name: "Castles", selected: true }).waitFor()
    assert(true, "Live view opens on its Castles tab")
    await axe(page, "command center live 1440")
    await shot("live")
    await driveOverviewShell(page, ironhold, other)

    const tabs = [
        ["live", [["Castles", ""], ["Marches", "/marches"], ["Defence", "/defence"], ["Live map", "/map"]]],
        ["offense", [["Berimond", ""], ["Towers", "/towers"], ["Khan", "/khan"], ["Leveller", "/leveller"]]],
        ["defense", [["Alert and autostation", ""], ["Asset monitor", "/asset-monitor"]]],
        ["production", [["Recruit, tools and heal", ""], ["Native village", "/native-village"]]],
        ["account", [["Wheel spin", ""], ["Overseers", "/overseers"]]],
        ["discord", [["Discord attack alerts", ""], ["Discord event alerts", "/events"]]],
        ["event-worlds", [["Beyond the Horizon", ""]]],
        ["logs", [["Logs", ""], ["Run history", "/runs"]]],
        ["settings", [["Account settings", ""], ["Schedule", "/schedule"]]],
    ]
    for (const [pageKey, list] of tabs) {
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/${pageKey}`)
        await switcher.waitFor()
        for (const [name, suffix] of list) {
            await tabNamed(page, name).click()
            await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/${pageKey}${suffix}`)
            await tabNamed(page, name, true).waitFor()
            assert(await page.locator(".gge-crash").count() === 0, `/a/<id>/${pageKey}${suffix} opens the ${name} tab`)
        }
    }
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/event-worlds`)
    await page.getByText("Coming soon", { exact: true }).first().waitFor()
    assert(await page.getByRole("article").count() === 7, `Beyond the Horizon lists its 7 modules as Coming soon cards (${await page.getByRole("article").count()})`)
    await page.screenshot({ path: `${out}/command-center-event-worlds-1440.png` })

    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/logs/runs`)
    await switcher.waitFor()
    await switcher.click()
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option", { hasText: other.name }).first().click()
    await page.waitForURL(url => url.pathname === `/a/${other.id}/logs/runs`)
    assert(true, "switching account in the header stays on the same page")
    await page.waitForFunction(name => document.querySelector(".gge-account-switch")?.innerText.startsWith(name), other.name, { timeout: 10_000 }).catch(async () => { throw new Error(`FAILED: the switcher shows "${await selectShown(switcher)}", not ${other.name}`) })
    assert(true, "the switcher shows the new account")
    await page.goto(CLIENT_URL)
    await page.goto(`${CLIENT_URL}/m/khan`)
    await page.waitForURL(url => url.pathname === `/a/${other.id}/offense/khan`)
    assert(true, "an old link with no account leads into the last account opened")

    const redirects = [
        [`/automation?account=${ironhold.id}`, `/a/${ironhold.id}/offense`],
        [`/m/khan?account=${ironhold.id}`, `/a/${ironhold.id}/offense/khan`],
        [`/a/${ironhold.id}/automation/khan`, `/a/${ironhold.id}/offense/khan`],
        [`/m/armourer?account=${ironhold.id}`, `/a/${ironhold.id}/store/armourer`],
        [`/m/alert-autostation?account=${ironhold.id}`, `/a/${ironhold.id}/defense`],
        [`/m/live-map?account=${ironhold.id}`, `/a/${ironhold.id}/live/map`],
        [`/m/discord-attacks?account=${ironhold.id}`, `/a/${ironhold.id}/discord`],
        [`/logs?account=${ironhold.id}`, `/a/${ironhold.id}/logs`],
        [`/trackers?account=${ironhold.id}`, `/a/${ironhold.id}/trackers`],
        [`/?account=${ironhold.id}`, `/a/${ironhold.id}`],
    ]
    for (const [from, to] of redirects) {
        await page.goto(CLIENT_URL + from)
        await page.waitForURL(url => url.pathname === to || url.pathname === to + "/live", { timeout: 15_000 })
        assert(true, `${from} leads to ${to}`)
    }

    await page.goto(`${CLIENT_URL}/a/not-an-account/live`)
    await page.waitForURL(url => url.pathname === "/")
    await page.getByText("That account isn't in the list any more.").first().waitFor()
    assert(true, "an unknown account id goes back to the account center with a message")
    await page.screenshot({ path: `${out}/command-center-unknown-1440.png` })
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/live`)
    await switcher.waitFor()
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    await openSidebar(page)
    await axe(page, "command center phone drawer")
    await page.screenshot({ path: `${out}/command-center-drawer-390.png` })
    await page.keyboard.press("Escape")
    await page.setViewportSize(WIDE_VIEW)
}

async function driveGroupPages(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...before, nativeVillage: { enabled: true, options: {} }, attackKhan: { enabled: false, options: {} } } })
    const base = `/a/${ironhold.id}`
    const pathOf = () => new URL(page.url()).pathname
    const tabs = () => page.locator(".gge-page-tabs")
    const grab = async (name, heading, extra) => {
        for (const [width, height, label] of [[1440, 900, "1440"], [390, 844, "390"]]) {
            for (const theme of ["light", "dark"]) {
                await page.setViewportSize({ width, height })
                await page.evaluate(t => t === "dark" ? localStorage.setItem("gge.theme", "dark") : localStorage.removeItem("gge.theme"), theme)
                await page.reload()
                await page.getByRole("heading", { name: heading, level: 1 }).waitFor()
                await page.waitForTimeout(400)
                assert(await overflowOf(page) <= 0, `no horizontal overflow on ${heading} at ${label}, ${theme}`)
                await page.screenshot({ path: `${out}/group-${name}-${theme}-${label}.png`, fullPage: false })
                await axe(page, `${heading} ${label} ${theme}`)
                if (extra) await extra(label, theme)
            }
        }
        await page.evaluate(() => localStorage.removeItem("gge.theme"))
        await page.setViewportSize(WIDE_VIEW)
    }

    try {
        await page.setViewportSize(WIDE_VIEW)
        await page.goto(`${CLIENT_URL}${base}/offense`)
        await page.getByRole("heading", { name: "Offense", level: 1 }).waitFor()
        assert(await tabNamed(page, "Berimond", true).count() === 1 && pathOf() === `${base}/offense`, "Offense opens on its first tab, Berimond")
        const names = await tabs().getByRole("tab").allInnerTexts()
        assert(names.some(name => name.startsWith("Leveller")) && !names.some(name => /Soon/.test(name)), `every Offense module is live, Leveller too (${names.join(", ")})`)

        await tabNamed(page, "Khan").click()
        await page.waitForURL(url => url.pathname === `${base}/offense/khan`)
        await page.locator(".gge-panel-name", { hasText: "Khan" }).waitFor()
        assert(await page.locator(".gge-panel-name").count() === 1, "Khan's tab shows Khan's settings in the page")
        assert(await page.locator(".gge-panel-head .ant-segmented").count() === 0, "Khan has no Simple and Advanced toggle")

        await page.goto(`${CLIENT_URL}${base}/account`)
        await tabNamed(page, "Castle manager").click()
        await page.waitForURL(url => url.pathname === `${base}/account/castle-manager`)
        await page.getByText("Coming soon", { exact: true }).first().waitFor()
        const soonSwitches = page.locator(".gge-preview").getByRole("switch")
        assert(await soonSwitches.count() === await page.locator(".gge-preview").locator("[role=switch]:disabled, [role=switch][aria-disabled=true]").count() && await page.locator(DIRTY_FOOTER).count() === 0,
            "a Soon tab shows the Coming soon preview with only disabled switches and no save bar")

        await page.goto(`${CLIENT_URL}${base}/defense`)
        await page.getByRole("heading", { name: "Defense", level: 1 }).waitFor()
        assert(JSON.stringify((await tabs().getByRole("tab").allInnerTexts()).map(name => name.replace(/\n.*/, ""))) === JSON.stringify(["Alert and autostation", "Asset monitor"]), "Defense has the alert and the asset monitor, and no player attacks")
        await page.goto(`${CLIENT_URL}${base}/pvp`)
        await page.getByRole("heading", { name: "PvP", level: 1 }).waitFor()
        await page.locator(".gge-panel-name", { hasText: "Player attacks" }).waitFor()
        assert(await tabs().count() === 0 && await page.locator(".gge-panel-name").count() === 1, "PvP has one module, so it shows its settings with no tab bar")
        await page.goto(`${CLIENT_URL}${base}/production/feast-equipment`)
        await page.locator(".gge-panel-foot").waitFor()
        assert(await page.getByRole("tab", { name: "Feast", exact: true }).count() === 1 && await page.getByRole("tab", { name: /^Feasts and equipment/ }).count() === 1, "Feasts and equipment is a tab of Production & upkeep, with its plugins as tabs")

        await page.goto(`${CLIENT_URL}${base}/production`)
        await page.getByRole("heading", { name: "Production & upkeep", level: 1 }).waitFor()
        const village = tabs().getByRole("tab", { name: /^Native village/ })
        await village.locator('.gge-tab-dot[data-state="on"]').waitFor({ timeout: 15_000 })
        assert(await village.getByRole("img", { name: "On" }).count() === 1, "a tab whose module is on carries a dot named On")
        assert(await tabs().getByRole("tab", { name: /^Troop transfer/ }).locator(".gge-tab-dot").count() === 0, "a tab whose module is off carries none")
        await village.click()
        await page.waitForURL(url => url.pathname === `${base}/production/native-village`)
        await page.getByRole("switch", { name: "Enable Native village" }).waitFor()
        assert(await page.getByRole("switch", { name: "Enable Native village" }).getAttribute("aria-checked") === "true", "the module's own switch shows it on")

        for (const [from, to, tab] of [
            [`${base}/automation`, `${base}/offense`],
            [`${base}/automation/khan`, `${base}/offense/khan`],
            [`${base}/automation/shops?tab=feast`, `${base}/production/feast-equipment`, "feast"],
            [`${base}/automation/shops?tab=buyTools`, `${base}/store/armourer`],
            [`${base}/automation/nonsense`, `${base}/offense`],
            [`/m/armourer?account=${ironhold.id}`, `${base}/store/armourer`],
            [`/m/auto-feast?account=${ironhold.id}`, `${base}/production/feast-equipment`, "feast"],
            [`/m/alert-autostation?account=${ironhold.id}`, `${base}/defense`],
        ]) {
            await page.goto(`${CLIENT_URL}${from}`)
            await page.waitForURL(url => url.pathname === to && (!tab || url.searchParams.get("tab") === tab))
            assert(true, `${from.split("?")[0]} leads to ${to}${tab ? `?tab=${tab}` : ""}`)
        }
        await page.goto(`${CLIENT_URL}${base}/production/feast-equipment?tab=feast`)
        await page.getByRole("tab", { name: "Feast", selected: true }).waitFor()
        assert(await page.getByRole("navigation", { name: "Modules" }).locator("[aria-current=page]").innerText() === "Production & upkeep", "Feasts and equipment sits on Production & upkeep, which the sidebar marks")
        assert(await page.getByRole("navigation", { name: "Modules" }).getByRole("link", { name: "Shops" }).count() === 0, "the sidebar has no Shops page")

        await page.goto(`${CLIENT_URL}${base}/offense`)
        await grab("offense", "Offense")
        await page.goto(`${CLIENT_URL}${base}/defense`)
        await grab("defense", "Defense")
        await page.goto(`${CLIENT_URL}${base}/pvp`)
        await grab("pvp", "PvP")
        await page.goto(`${CLIENT_URL}${base}/production`)
        await grab("production", "Production & upkeep")

        await page.goto(`${CLIENT_URL}${base}/offense/khan`)
        await page.setViewportSize({ width: 320, height: 700 })
        await page.waitForTimeout(300)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Offense at 320")

        await page.setViewportSize(WIDE_VIEW)
        await rpc(page, "account/setLocale", { locale: "ar" })
        await page.goto(`${CLIENT_URL}${base}/offense`)
        await page.locator(".gge-page-tabs").waitFor()
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Offense in Arabic at 1440")
        await axe(page, "offense Arabic 1440")
        await page.screenshot({ path: `${out}/group-offense-ar-1440.png` })
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Offense in Arabic at 390")
        await axe(page, "offense Arabic 390")
        await page.screenshot({ path: `${out}/group-offense-ar-390.png` })
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
        await page.setViewportSize(WIDE_VIEW)
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
}

async function drivePanel(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const sands = async () => (await account()).plugins.attackFortressesBurningSands?.options ?? {}
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...before, attackFortressesBurningSands: { enabled: false, options: {} } } })
    const offense = `/a/${ironhold.id}/offense`
    const dialog = name => page.locator(".gge-panel", { has: page.locator(".gge-panel-name", { hasText: name }) })
    const footer = () => page.locator(".gge-panel-foot")
    const footerText = () => footer().locator(".gge-panel-foot-text").innerText()
    const tab = (name, selected) => tabNamed(page, name, selected)
    const radiusBox = () => dialog("Fortress").getByRole("spinbutton", { name: "Search radius" }).first()
    const theme = async (name, width) => {
        await page.evaluate(t => t === "dark" ? localStorage.setItem("gge.theme", "dark") : localStorage.removeItem("gge.theme"), name)
        await page.setViewportSize(width)
        await page.reload()
        await page.waitForTimeout(400)
    }
    const shoot = async (file, theme) => page.screenshot({ path: `${out}/${file}-${theme}.png` })

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}${offense}`)
    await page.getByRole("heading", { name: "Offense", level: 1 }).waitFor()
    assert(await tab("Fortress").count() === 1 && await tab("Towers").count() === 1, "Fortress and Towers are tabs of Offense")

    await tab("Fortress").click()
    await dialog("Fortress").waitFor()
    assert(new URL(page.url()).pathname === `${offense}/fortress`, `the tab opens the module at its own address (${page.url()})`)
    assert(await page.getByRole("heading", { name: "Offense", level: 1 }).isVisible() && await tab("Fortress", true).count() === 1, "the page keeps its heading and tab bar around the module")
    const head = dialog("Fortress").locator(".gge-panel-head")
    assert(await head.getByRole("heading", { name: "Fortress" }).isVisible() && /Attacks .* fortress/i.test(await head.locator(".gge-panel-text").innerText()), "the header names the module and says what it does")
    assert((await head.getByRole("link", { name: "Guide" }).getAttribute("href")).endsWith("/modules/fortress/"), "the Guide link goes to the module's docs page")
    assert(await head.locator(".ant-segmented").count() === 0, "the header has no Simple and Advanced toggle")
    assert(await footerText() === "No changes" && await footer().getByRole("button", { name: "Save changes" }).isDisabled(), "the footer says No changes and Save changes waits")
    assert(await dialog("Fortress").getByRole("tab").count() === 3, "a plugin tab each for the three fortress kingdoms")
    assert(await radiusBox().isVisible() && await dialog("Fortress").getByLabel("Castle to attack from").first().isVisible(), "the main and the finer settings show at once")
    await page.screenshot({ path: `${out}/panel-fortress-1440.png` })
    await axe(page, "panel 1440")
    await radiusBox().fill("1200")
    assert(await footerText() === "Unsaved changes: 1" && await footer().getByRole("button", { name: "Save changes" }).isEnabled(), "an edit counts in the footer and Save changes wakes")
    await footer().getByRole("button", { name: "Save changes" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    assert((await sands()).searchRadius === 1200, `Save stored the radius through the API (${JSON.stringify(await sands())})`)
    assert(await footerText() === "No changes", "after Save the footer says No changes again")

    await page.reload()
    await dialog("Fortress").waitFor()
    assert(new URL(page.url()).pathname === `${offense}/fortress`, "a reload keeps the tab open")
    assert((await radiusBox().inputValue()).replace(/\D/g, "") === "1200", "the saved value is back after the reload")
    await dialog("Fortress").getByLabel("Castle to attack from").first().focus()

    await dialog("Fortress").getByRole("tab").nth(1).click()
    assert(new URL(page.url()).searchParams.get("tab") === "attackFortressesEverWinterGlacier", "a plugin tab writes itself to the address")

    await radiusBox().fill("900")
    await footer().getByRole("button", { name: "Cancel" }).click()
    assert(new URL(page.url()).pathname.startsWith(`${offense}/fortress`) && await radiusBox().inputValue() !== "900" && await footerText() === "No changes", "Cancel drops the edit and stays on the tab")
    assert((await sands()).searchRadius === 1200, "Cancel saved nothing")

    await tab("Khan").click()
    await page.waitForURL(url => url.pathname === `${offense}/khan`)
    await page.goBack()
    await page.waitForURL(url => url.pathname === `${offense}/fortress`)
    await dialog("Fortress").waitFor()
    assert(true, "Back returns to the tab before")

    await radiusBox().fill("700")
    await tab("Khan").click()
    const guard = page.getByRole("dialog", { name: "Discard your changes?" })
    await guard.waitFor()
    await guard.getByRole("button", { name: /keep editing/i }).click()
    await guard.waitFor({ state: "hidden" })
    assert(new URL(page.url()).pathname === `${offense}/fortress`, "switching tabs with an unsaved change asks first, and Keep editing stays")
    await tab("Khan").click()
    await guard.waitFor()
    await guard.getByRole("button", { name: /^discard/i }).click()
    await page.waitForURL(url => url.pathname === `${offense}/khan`)
    assert((await sands()).searchRadius === 1200, "discarding saved nothing")

    await tab("Towers").click()
    await dialog("Towers").waitFor()
    assert(await dialog("Towers").locator(".gge-panel-body > :last-child[data-commander-picker], .gge-panel-body > [data-commander-picker]:last-child").count() === 1, "the commander picker is the last card of Towers")
    const cards = dialog("Towers").locator(".gge-group .gge-collapse-toggle")
    assert(await cards.count() > 0 && await dialog("Towers").locator(".gge-group .gge-collapse-toggle[aria-expanded=false]").count() === 0, "Towers' options are cards that all start open")
    await page.screenshot({ path: `${out}/panel-towers-1440.png` })

    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/production/feast-equipment`)
    await dialog("Feasts and equipment").waitFor()
    assert(await dialog("Feasts and equipment").getByRole("tab").count() === 2, "Feasts and equipment has a tab for each of its two plugins")
    await page.screenshot({ path: `${out}/panel-feast-equipment-1440.png` })

    for (const [name, width, label] of [["light", WIDE_VIEW, "1440"], ["dark", WIDE_VIEW, "1440"], ["light", PHONE_VIEW, "390"], ["dark", PHONE_VIEW, "390"]]) {
        await theme(name, width)
        await page.goto(`${CLIENT_URL}${offense}`)
        await page.getByRole("heading", { name: "Offense", level: 1 }).waitFor()
        assert(await overflowOf(page) <= 0, `no horizontal overflow on Offense at ${label} (${name})`)
        await shoot(`panel-tabs-${label}`, name)
        await axe(page, `tabs ${label} ${name}`)
        for (const [module, address, id] of [["Fortress", `${offense}/fortress`, "fortress"], ["Towers", `${offense}/towers`, "towers"], ["Feasts and equipment", `/a/${ironhold.id}/production/feast-equipment`, "feast-equipment"]]) {
            await page.goto(`${CLIENT_URL}${address}`)
            await dialog(module).waitFor()
            await page.waitForTimeout(500)
            assert(await overflowOf(page) <= 0, `no horizontal overflow on ${module} at ${label} (${name})`)
            await shoot(`panel-${id}-${label}`, name)
            if (name === "light") await axe(page, `${module} ${label}`)
        }
    }
    await page.evaluate(() => localStorage.removeItem("gge.theme"))

    await page.setViewportSize(WIDE_VIEW)
    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.goto(`${CLIENT_URL}${offense}/fortress`)
    await page.locator(".gge-panel-foot").waitFor()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the panel is right to left")
    assert(await overflowOf(page) <= 0, "no horizontal overflow in the Arabic panel at 1440")
    await axe(page, "panel Arabic 1440")
    await page.screenshot({ path: `${out}/panel-fortress-ar-1440.png` })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    await axe(page, "panel Arabic 390")
    await rpc(page, "account/setLocale", { locale: null })
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    assert(require("node:util").isDeepStrictEqual((await account()).plugins, before), "Ironhold's settings are back as they were")
}

/** The roster cards stay inside the screen at 320 and 390, and in Arabic, where the card's checkbox and menu swap sides. */
async function driveAccountCardsNarrow(page) {
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(CLIENT_URL)
    await page.getByRole("article").first().waitFor()
    for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 })
        await page.waitForTimeout(300)
        assert(await cardsFit(page), `the account cards stay inside the screen at ${width}`)
    }
    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.reload()
    await page.getByRole("article").first().waitFor({ timeout: 90_000 })
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl" && await cardsFit(page), "in Arabic the cards are right to left and still fit at 320")
    const first = page.getByRole("article").first()
    const [check, more] = await Promise.all([first.locator(".gge-account-card-select").boundingBox(), first.locator(".gge-account-card-more").boundingBox()])
    assert(check.x > more.x, `in Arabic the card's checkbox is on the right and its menu on the left (${check.x} > ${more.x})`)
    await axe(page, "account cards Arabic 320")
    await page.screenshot({ path: `${out}/ux-narrow-cards-ar-320.png`, fullPage: true })
    await rpc(page, "account/setLocale", { locale: null })
    await page.setViewportSize(WIDE_VIEW)
}

/** The Overview card at the top of Live view's Castles tab, as the seeded demo player: figures for Ironhold, a live change, and the empty state for an account that never ran. */
async function driveOverview(page) {
    const castles = [{ kingdom: 0, id: 1001, name: "Ironhold", x: 412, y: 288, type: 1 }, { kingdom: 0, id: 1002, name: "Ironhold Watch", x: 430, y: 301, type: 4 }, { kingdom: 2, id: 2001, name: "Frostgate", x: 120, y: 77, type: 12 }]
    const seededFigures = { castles, cash: 48_250_310, gold: 1_284, food: 3_912_450, mead: 126_800, aquamarin_name: 5_240, attackDailyCount: 37 }
    await insertResources({ accountName: "Ironhold", resources: seededFigures })
    await page.setViewportSize(WIDE_VIEW)
    await openAccount(page, "Ironhold")
    const drawer = page.locator(".gge-content")
    const tiles = drawer.locator(".gge-kpi")
    await tiles.first().waitFor()
    assert(new URL(page.url()).pathname.endsWith("/live"), "an account opens on Live view, whose Castles tab starts with the Overview")
    assert(await tiles.count() === 6, "the Overview has six tiles: cash, gold, food, mead, aquamarine and attacks today")
    const tile = label => tiles.filter({ hasText: label }).locator(".gge-kpi-value")
    assert(await tile("Coins").innerText() === (48_250_310).toLocaleString("en"), "the coins tile shows the figure with locale grouping")
    assert((await tile("Coins").evaluate(el => getComputedStyle(el).fontVariantNumeric)).includes("tabular-nums"), "tile figures use tabular numbers")
    assert(/^Updated .+\. Food, mead/.test(await drawer.locator(".gge-overview-note").first().innerText()), "the Overview says when its figures were last updated")
    await axe(page, "account overview")
    await atBothWidths(page, "overview", "the account Overview")
    assert(await drawer.locator(".gge-problems").count() === 1, "the Problems list sits under the figures")

    await page.setViewportSize(WIDE_VIEW)
    await insertResources({ accountName: "Ironhold", resources: { castles, cash: 49_000_001, gold: 1_300, food: 4_000_000, aquamarin_name: 5_300, attackDailyCount: 38 } })
    await drawer.locator(".gge-kpi-value", { hasText: (49_000_001).toLocaleString("en") }).waitFor({ timeout: 30_000 })
    assert(await tile("Mead").evaluate(el => el.hasAttribute("data-missing")) && /Not reported/.test(await tile("Mead").innerText()), "a new report reaches the open Overview, and a figure the game left out shows a dash with a spoken reason")

    await openAccount(page, "Brightwater")
    await drawer.getByText("No figures yet").waitFor()
    assert(await drawer.getByText(/doesn't cover this account/).isVisible() && await drawer.getByRole("button", { name: "Start the bot" }).count() === 0, "an account the plan doesn't cover says so and offers no Start button")

    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "stopped" })
    await insertResources({ accountName: "Ironhold", resources: null })
    await openAccount(page, "Ironhold")
    await drawer.getByText("No figures yet").waitFor()
    await drawer.getByRole("button", { name: "Start the bot" }).waitFor()
    assert(true, "a stopped account that never reported shows an empty state that says what to do, with a Start button")
    await axe(page, "account overview empty")
    await page.screenshot({ path: `${out}/overview-empty-1440.png` })
    await drawer.getByRole("button", { name: "Start the bot" }).click()
    await drawer.getByText("The bot is starting").waitFor()
    assert(true, "Start asks the runner, and the empty state says the bot is starting")
    await insertResources({ accountName: "Ironhold", resources: seededFigures })
}

/**
 * The Overview's Problems list: the game's refusals in plain words, each with the plugin that asked, how serious it is
 * in words and an icon, how often and when last, with 50 identical refusals as one row. Then the Logs page filters the
 * lines the game said "not now" to.
 */
async function driveProblems(page) {
    await storeProblems({
        accountName: "Ironhold", problems: [
            { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", count: 50, minutesAgo: 2 },
            { plugin: "ggeBot", command: "jca", error: "INVALID_PARAMETER_VALUE", count: 3, minutesAgo: 10 },
            { plugin: "feast", command: "bfs", error: "ALREADY_PURCHASED", count: 1, minutesAgo: 30 },
            { plugin: "attackNomads", command: "zzz", error: "SOMETHING_NEW", count: 2, minutesAgo: 90 },
        ],
    })
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const kept = await rpc(page, "accounts/problems", { id: ironhold.id })
    assert(kept.length === 4 && kept[0].count === 50, "the API returns the account's problems, the latest first, with 50 identical refusals as one")
    await page.setViewportSize(WIDE_VIEW)
    await openAccount(page, "Ironhold")
    const drawer = page.locator(".gge-content")
    const list = drawer.getByRole("list", { name: "Game refusals" }).locator(".gge-problem")
    await list.first().waitFor()
    assert(await list.count() === 4, "each kind of refusal is one row")
    const first = await list.first().innerText()
    assert(first.includes("An attack was refused because the commander was still away.") && first.includes("Attack Khan") && /50 times/.test(first) && /2 minutes ago/.test(first),
        `the latest refusal says in words what was asked and why, with its plugin, count and time (${first.replace(/\n/g, " | ")})`)
    const severe = list.filter({ hasText: "INVALID_PARAMETER_VALUE" })
    assert(/Severe/.test(await severe.innerText()) && await severe.getAttribute("data-class") === "severe", "a severe refusal says Severe, not only a colour")
    assert(/A request was refused because the game answered SOMETHING_NEW\./.test(await list.last().innerText()), "a command and error with no words of their own still read as a sentence that names the error")
    assert(await drawer.locator(".gge-problem-class svg").count() === 4, "every problem has an icon beside its class word")
    assert(/The last 100 kinds of refusal are kept/.test(await drawer.locator(".gge-problems").innerText()), "the list says how many it keeps")
    await atBothWidths(page, "problems", "the Overview with problems")
    await storeProblems({ accountName: "Ironhold", problems: [] })
    await openAccount(page, "Ironhold")
    await drawer.getByText("The game hasn't refused this bot anything lately.").waitFor()
    assert(true, "with no problems the Overview says so")
}

/** The Logs page filters the lines the game said "not now" to. */
async function driveErrorSplit(page) {
    const refusal = (level, code) => insertLogLine({ accountName: "Ironhold", level, plugin: "ggeBot", parts: ["cra", code] })
    for (let i = 0; i < 3; i++) await refusal(3, "COOLING_DOWN")
    await refusal(3, "NOT_ENOUGH_CURRENCY1")
    await refusal(2, "INVALID_PARAMETER_VALUE")
    await page.setViewportSize(WIDE_VIEW)
    await openAccount(page, "Ironhold")
    const drawer = page.locator(".gge-content")
    await drawer.getByRole("link", { name: "See the logs" }).click()
    await page.waitForURL(/\/a\/[^/]+\/logs/)
    const facets = await rpc(page, "logs/facets")
    const notNow = facets.levels.find(l => l.level === 3).count
    const level = page.locator(".gge-logs-filters .ant-segmented-item", { hasText: "Game said not now" })
    await level.filter({ hasText: String(notNow) }).waitFor()
    assert(true, `the level filter offers Game said not now with its count (${notNow})`)
    await level.click()
    await page.waitForFunction(() => new URL(location.href).searchParams.get("level") === "3")
    const log = page.getByRole("log", { name: "Bot log" })
    await page.locator(".gge-logs-count").filter({ hasText: new RegExp(`^${notNow.toLocaleString("en")} of `) }).waitFor()
    const rows = await termRows(log)
    assert(rows.length > 0 && rows.every(r => r.level === "3"), "the filter leaves only the lines the game said not now to, and level=3 is in the URL")
    assert(await log.locator(".gge-term-level").first().innerText() === "Game said not now", "each such line says Game said not now beside its icon")
    await axe(page, "logs filtered to not now")
    await page.screenshot({ path: `${out}/logs-not-now-1440.png` })
    await page.reload()
    await level.waitFor()
    assert(await page.locator(".gge-logs-filters .ant-segmented-item-selected").innerText().then(t => t.includes("Game said not now")), "the not-now filter survives a reload")
}

/** The dashboard's figures under the roster: real counts from the kept lines with their bound stated, a Top accounts table, and an empty state that says what to do. */
async function driveDashboardHome(page, browser) {
    const hit = (accountName, n) => Promise.all(Array.from({ length: n }, () => insertLogLine({ accountName, level: 0, plugin: "attackNomads", parts: ["hittingTargetAttack", "C", 1, " ", 412, ":", 288, " ", "00:42"] })))
    await hit("Ironhold", 3)
    await hit("Ravenmoor", 1)
    await insertLogLine({ accountName: "Ironhold", level: 2, plugin: "ggeBot", parts: ["closedReason", "timedOut"] })
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(CLIENT_URL)
    await figuresPill(page).waitFor()
    assert(await page.locator(".gge-kpi-card").count() === 0 && await page.getByText("Top accounts", { exact: true }).count() === 0, "the figures are not in the page body until the pill opens them")
    assert(/Running \d+ · Attacks today [\d,]+/.test(await figuresPill(page).innerText()), `the pill sums up the figures (${(await figuresPill(page).innerText()).replace(/\s+/g, " ")})`)
    const drawer = await openFigures(page)
    const card = title => drawer.locator(".gge-kpi-card").filter({ hasText: title })
    const value = title => card(title).first().locator(".ant-statistic-content").innerText()
    await card("Attacks").locator(".ant-statistic-content").waitFor()
    const activity = await rpc(page, "logs/activity")
    const attacks = activity.accounts.reduce((sum, a) => sum + a.attacks, 0)
    const errors = activity.accounts.reduce((sum, a) => sum + a.errors, 0)
    const shown = text => Number(text.replace(/[^\d]/g, ""))
    assert(shown(await value("Attacks")) === attacks && attacks >= 4, `the Attacks tile shows the API's count (${attacks}), including the lines just written`)
    assert(shown(await value("Errors")) === errors && errors >= 1, `the Errors tile shows the API's count (${errors})`)
    assert(await card("Attacks").innerText().then(t => /in the last 24 hours/.test(t)) && await card("Errors").innerText().then(t => /in the last 7 days/.test(t)), "each tile names its window")
    assert(/counted from the log lines kept for each account: the newest 500, and none older than 7 days/.test(await drawer.locator(".gge-kpi-footnote").innerText()), "the drawer states the bound the counts come from")
    assert(/^\d+\s*\/\s*1$/.test((await value("Accounts")).replace(/\s+/g, " ").trim()), "the Accounts tile keeps the limit that applies")
    const topRows = drawer.locator(".gge-top-accounts tbody tr")
    await topRows.first().waitFor()
    const ranked = activity.accounts.filter(a => a.attacks > 0).sort((a, b) => b.attacks - a.attacks)
    assert(await topRows.count() === Math.min(5, ranked.length) && (await topRows.first().innerText()).startsWith("Ironhold") && ranked[0].attacks === Math.max(...ranked.map(a => a.attacks)), `Top accounts lists the ${await topRows.count()} accounts that attacked most, Ironhold first`)
    const attacksColumn = await topRows.evaluateAll(rows => rows.map(r => Number(r.querySelector("td")?.textContent.replace(/[^\d]/g, ""))))
    assert(attacksColumn.every((n, i) => i === 0 || attacksColumn[i - 1] >= n), `the attacks column runs from most to fewest (${attacksColumn.join(", ")})`)
    assert(await page.getByText("Roster", { exact: true }).count() === 0, "the cards sit straight on the page, with no Roster frame")
    assert((await drawer.boundingBox()).width <= 481, "the drawer is 480 px wide on a desktop")
    await axe(page, "dashboard home figures drawer 1440")
    await page.screenshot({ path: `${out}/dashboard-home-drawer-1440.png` })
    await page.keyboard.press("Escape")
    await drawer.waitFor({ state: "hidden" })
    await page.waitForFunction(() => document.activeElement?.classList.contains("gge-figures-pill"))
    assert(true, "closing the drawer puts focus back on the pill")
    await page.setViewportSize(PHONE_VIEW)
    await openFigures(page)
    assert((await drawer.boundingBox()).width >= 389 && await overflowOf(page) <= 0, "on a phone the drawer takes the full width with no overflow")
    await axe(page, "dashboard home figures drawer 390")
    await page.screenshot({ path: `${out}/dashboard-home-drawer-390.png` })
    await page.keyboard.press("Escape")
    await drawer.waitFor({ state: "hidden" })
    await page.setViewportSize(WIDE_VIEW)
    await atBothWidths(page, "dashboard-home", "the dashboard home")
    await page.setViewportSize({ width: 320, height: 640 })
    await page.waitForTimeout(300)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the dashboard home at 320")
    await page.screenshot({ path: `${out}/dashboard-home-320.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await openFigures(page)
    await drawer.getByRole("button", { name: "Open Ironhold" }).click()
    await page.waitForURL(/\/a\/[^/]+$|\/a\/[^/]+\/live$/)
    assert(true, "a Top accounts row opens that account's Command Center")
    await page.goto(CLIENT_URL)

    const fresh = await verifiedPlayer("t")
    await setMaxBots(fresh.name, 2)
    const servers = (await clientCall("servers/list", {}, fresh.cookie)).json
    for (const accountName of [`TopA${fresh.name}`, `TopB${fresh.name}`])
        await clientCall("accounts/create", { name: accountName, serverId: servers[0].id, password: "pw", externalEvent: false, plugins: {} }, fresh.cookie)
    const empty = await (await browser.newContext({ viewport: WIDE_VIEW })).newPage()
    await empty.context().addCookies([asCookie(fresh.cookie, CLIENT_URL)])
    await empty.goto(CLIENT_URL)
    await openFigures(empty)
    await empty.getByText("No attacks logged yet").waitFor()
    assert(await empty.getByText(/Turn on an attack plugin/).isVisible() && !/\+/.test(await empty.locator(".gge-kpi-card").filter({ hasText: "Attacks" }).innerText()), "with nothing logged the Top accounts card says what to do, and the Attacks tile is an exact zero")
    await axe(empty, "dashboard home, nothing logged")
    await empty.screenshot({ path: `${out}/dashboard-home-empty-1440.png`, fullPage: true })
    await clientCall("account/deleteMe", { password: "a-strong-password", confirmUsername: fresh.name }, fresh.cookie)
    await empty.context().close()
}

/** The command palette: its shortcut for this platform only, labels a screen reader reads, arrows and Enter, a focus trap, focus coming back, and each kind of entry. */
async function drivePalette(page, browser) {
    await page.setViewportSize(WIDE_VIEW)
    await openAccount(page)
    const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
    const [right, wrong] = apple ? ["Meta+k", "Control+k"] : ["Control+k", "Meta+k"]
    const dialog = page.getByRole("dialog", { name: "Command palette" })
    const search = dialog.getByRole("combobox", { name: "Search pages, accounts, plugins and languages" })
    const options = dialog.getByRole("option")
    const opener = page.getByRole("button", { name: "Open the command palette" })
    const openFrom = async () => {
        await opener.focus()
        await page.keyboard.press(right)
        await search.waitFor()
    }
    const closed = () => dialog.waitFor({ state: "hidden" })

    await opener.focus()
    await page.keyboard.press(wrong)
    await page.waitForTimeout(400)
    assert(await dialog.count() === 0, `${wrong.replace("+k", "+K")} does not open the palette on ${apple ? "macOS" : "this platform"}, only ${right.replace("+k", "+K")} does`)
    await page.keyboard.press(right)
    await search.waitFor()
    assert(await search.evaluate(el => el === document.activeElement), `${right.replace("+k", "+K")} opens it with the search box focused`)
    const trigger = page.getByRole("button", { name: "Open the command palette" })
    assert(await trigger.getAttribute("aria-keyshortcuts") === (apple ? "Meta+K" : "Control+K") && await trigger.getAttribute("aria-haspopup") === "dialog", "the header button says which shortcut opens it, for screen readers too")
    const groups = await dialog.locator(".gge-cmdk-group").allInnerTexts()
    assert(groups.join(",").toLowerCase() === "pages,accounts,session", `with nothing typed it lists Pages, Accounts and Session (${groups.join(", ")})`)
    assert(await dialog.getByRole("listbox", { name: "Results" }).isVisible() && await search.getAttribute("aria-activedescendant") !== null && await options.first().getAttribute("aria-selected") === "true", "the first option is the active one, named by aria-activedescendant")
    assert(/^\d+ results?$/.test(await dialog.getByRole("status").innerText()), "a screen reader hears how many results there are")
    await axe(page, "command palette open")
    await page.screenshot({ path: `${out}/palette-1440.png` })

    for (let i = 0; i < 6; i++) await page.keyboard.press("Tab")
    assert(await dialog.evaluate(el => el.contains(document.activeElement)), "Tab six times and focus is still inside the palette")
    for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+Tab")
    assert(await dialog.evaluate(el => el.contains(document.activeElement)), "Shift+Tab six times and focus is still inside the palette")
    await search.focus()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("ArrowDown")
    assert(await options.nth(2).getAttribute("aria-selected") === "true" && await options.first().getAttribute("aria-selected") === "false", "the arrow keys move the active option")
    await page.keyboard.press("End")
    assert(await options.last().getAttribute("aria-selected") === "true", "End moves to the last option")
    await page.keyboard.press("ArrowDown")
    assert(await options.first().getAttribute("aria-selected") === "true", "ArrowDown from the last option wraps to the first")
    await page.keyboard.press("Escape")
    await closed()
    assert(await opener.evaluate(el => el === document.activeElement), "Escape closes the palette and focus goes back to the button it came from")

    await openFrom()
    await search.fill("dzienn")
    assert(await options.count() === 0 && /Nothing matches/.test(await dialog.innerText()), "a search with no match says so and suggests what to try")
    await search.fill("logs")
    await options.first().waitFor()
    assert((await options.first().innerText()).includes("Logs"), "typing 'logs' puts the Logs page first")
    await page.keyboard.press("Enter")
    await page.waitForURL(/\/a\/[^/]+\/logs$/)
    await closed()
    assert(true, "Enter on a page entry goes to that page of the current account and closes the palette")

    await page.keyboard.press(right)
    await search.fill("brightwater")
    await dialog.getByRole("option", { name: /Brightwater/ }).first().click()
    await page.waitForURL(/\/a\/[^/]+\/live$/)
    assert(true, "an account entry opens that account's Command Center")

    await page.keyboard.press(right)
    await search.fill("attack nomads ironhold")
    const plugin = dialog.getByRole("option", { name: /Attack Nomads/ }).first()
    await plugin.waitFor()
    assert((await plugin.innerText()).includes("Ironhold"), "a plugin entry names the account it belongs to")
    await page.keyboard.press("Enter")
    await page.waitForURL(/\/a\/[^/]+\/offense\/nom-sam-daimyo(\?.*)?$/)
    await page.getByRole("switch", { name: "Enable Attack Nomads" }).waitFor()
    assert(true, "a plugin entry opens its module's page for that account")
    await openAccount(page)
    await opener.focus()

    await page.keyboard.press(right)
    await search.fill("polski")
    await page.keyboard.press("Enter")
    await page.waitForFunction(() => document.documentElement.lang === "pl")
    assert(true, "a language entry switches the interface language (html lang is pl)")
    await page.keyboard.press(right)
    // The interface is Polish now, so the search box has its Polish name. "automat" also finds Auto feast ("Automatyczne
    // uczty"), so the Automatic language entry is picked by its Polish label, not by position.
    const automaticPl = JSON.parse(require("fs").readFileSync(path.join(__dirname, "../../../../packages/i18n/catalogs/pl/common.json"), "utf8"))["language.automatic"]
    await page.getByRole("dialog").getByRole("combobox").fill("automat")
    await page.getByRole("dialog").getByRole("option", { name: new RegExp(automaticPl) }).click()
    await page.waitForFunction(() => document.documentElement.lang === "en")
    assert(true, "the Automatic entry puts the language back")

    const promising = await browser.newContext({ viewport: WIDE_VIEW })
    await promising.addCookies(await page.context().cookies())
    await promising.addInitScript(() => {
        for (const [owner, name] of [[Element.prototype, "scrollIntoView"], [Element.prototype, "scrollTo"], [Element.prototype, "scrollBy"], [window, "scrollTo"], [window, "scrollBy"]]) {
            const scroll = owner[name]
            owner[name] = function (...args) { scroll.apply(this, args); return Promise.resolve() }
        }
    })
    const newer = await promising.newPage()
    const crashes = []
    newer.on("console", message => { if (message.text().includes("crashed")) crashes.push(message.text().split("\n")[0]) })
    newer.on("pageerror", error => crashes.push(error.message))
    await newer.goto(CLIENT_URL)
    assert(await newer.evaluate(() => document.body.scrollIntoView() instanceof Promise), "in this page scrollIntoView returns a Promise, as in Chrome 150 and later")
    await newer.getByRole("button", { name: "Open the command palette" }).focus()
    await newer.keyboard.press(right)
    const newerSearch = newer.getByRole("combobox", { name: "Search pages, accounts, plugins and languages" })
    await newerSearch.waitFor()
    const newerOptions = newer.getByRole("dialog", { name: "Command palette" }).getByRole("option")
    const unlessCrashedAway = step => step.catch(() => {})
    for (let i = 0; i < 6; i++) await unlessCrashedAway(newerOptions.nth(i).hover({ timeout: 2000 }))
    for (let i = 0; i < 4; i++) await newer.keyboard.press("ArrowDown")
    await unlessCrashedAway(newerSearch.pressSequentially("live map", { delay: 40, timeout: 4000 }))
    await newer.keyboard.press("Escape")
    await unlessCrashedAway(newer.getByRole("dialog", { name: "Command palette" }).waitFor({ state: "hidden", timeout: 4000 }))
    await newer.waitForTimeout(500)
    assert(crashes.length === 0 && await newer.locator(".gge-crash").count() === 0,
        `with Promise-returning scroll methods, hovering, arrowing, typing and closing the palette crash nothing${crashes.length ? ` (${crashes.join("; ")})` : ""}`)
    await promising.close()

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    assert(await trigger.count() === 0, "on a phone the header has no palette button, which would not fit at 320")
    await page.getByRole("button", { name: /Account menu for/ }).click()
    await page.getByRole("menuitem", { name: "Open the command palette" }).click()
    await search.waitFor()
    assert(true, "on a phone the account menu opens the palette")
    await search.fill("ironhold")
    await options.first().waitFor()
    assert(await overflowOf(page) <= 0, "no horizontal overflow with the palette open at 390")
    await page.waitForTimeout(500)
    const optionHeight = (await options.first().boundingBox()).height
    assert(optionHeight >= 44, `an option is at least 44px tall (${optionHeight})`)
    await axe(page, "command palette 390")
    await page.screenshot({ path: `${out}/palette-390.png` })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.waitForTimeout(300)
    assert(await overflowOf(page) <= 0, "no horizontal overflow with the palette open at 320")
    await page.keyboard.press("Escape")
    await closed()
    await page.setViewportSize(WIDE_VIEW)

    const who = await verifiedPlayer("p")
    const signedIn = await (await browser.newContext({ viewport: WIDE_VIEW })).newPage()
    await signedIn.context().addCookies([asCookie(who.cookie, CLIENT_URL)])
    await signedIn.goto(CLIENT_URL)
    await signedIn.getByText("No accounts yet").waitFor()
    await signedIn.keyboard.press(right)
    await signedIn.getByRole("combobox", { name: "Search pages, accounts, plugins and languages" }).fill("sign out")
    await signedIn.keyboard.press("Enter")
    await signedIn.waitForURL(/\/login/)
    assert(true, "the Sign out entry ends the session and goes to sign-in")
    await clientCall("auth/login", { login: who.name, password: "a-strong-password" }).then(async ({ cookies }) => {
        await clientCall("account/deleteMe", { password: "a-strong-password", confirmUsername: who.name }, cookies.find(c => c.startsWith("gge_session=")))
    })
    await signedIn.context().close()
}

/**
 * Search on Settings, where a player's video showed the whole app go black a moment after picking Live map: the header button and
 * the shortcut, typing, arrows, hovering, the first entry of each group and Live map picked with the mouse, in English and Italian,
 * with no page error and nothing blank. Then a crash forced in a page, in the palette and in the shell (each by a broken API answer)
 * shows the message with Reload, Go to Overview and the error under Details, keeping the sidebar where it can.
 */
async function driveSearchCrash(page) {
    const catalog = locale => JSON.parse(require("fs").readFileSync(path.join(__dirname, `../../../../packages/i18n/catalogs/${locale}/client.json`), "utf8"))
    const ui = JSON.parse(require("fs").readFileSync(path.join(__dirname, "../../../../packages/i18n/catalogs/en/ui.json"), "utf8"))
    const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
    const search = page.locator(".gge-cmdk [role=combobox]")
    const options = page.locator(".gge-cmdk [role=option]")
    const sidebar = page.locator("nav.gge-nav")
    const crash = page.locator("[role=alert].gge-crash")
    const errors = []
    const onError = error => errors.push(error.message)
    page.on("pageerror", onError)
    const alive = async what => {
        assert(errors.length === 0 && await sidebar.isVisible() && (await page.locator(".gge-content").innerText()).trim() !== "",
            `${what}: the page and its sidebar stay, with no page error${errors.length ? ` (${errors.join("; ")})` : ""}`)
    }
    const open = async how => {
        if (how === "button") await page.locator("button[aria-keyshortcuts]").click()
        else await page.keyboard.press(apple ? "Meta+k" : "Control+k")
        await search.waitFor()
    }
    const close = async () => {
        await page.keyboard.press("Escape")
        await page.locator(".gge-cmdk .ant-modal").waitFor({ state: "hidden" })
    }
    const settings = async () => {
        await page.goto(`${CLIENT_URL}/settings`)
        await sidebar.waitFor()
        await page.waitForTimeout(800)
    }
    try {
        for (const locale of ["en", "it"]) {
            await rpc(page, "account/setLocale", { locale })
            await settings()
            assert(await page.evaluate(() => document.documentElement.lang) === locale, `${locale}: Settings is in ${locale}`)
            for (const how of ["button", "shortcut"]) {
                await open(how)
                await page.waitForTimeout(1500)
                await alive(`${locale}: Search opened with the ${how} and left open`)
                const shown = Math.min(await options.count(), 12)
                for (let i = 0; i < shown; i++) await options.nth(i).hover()
                for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowDown")
                await page.keyboard.press("End")
                await page.keyboard.press("Home")
                for (const text of ["a", "liv", "città", "Łódź", "ironhold", "attack nomads", "zzzz", ""]) {
                    await search.fill(text)
                    await page.keyboard.press("ArrowDown")
                    await page.keyboard.press("ArrowUp")
                }
                await search.fill("zz")
                await alive(`${locale}: letters, a word, accents, an account, a module, no match and nothing typed, with the ${how}`)
                await close()
                await open(how)
                assert(await search.inputValue() === "", `${locale}: Search opens empty again after closing with text in it`)
                await close()
            }
            const liveMap = catalog(locale)["modules.live-map.name"]
            await open("button")
            await page.waitForTimeout(1500)
            const entry = options.filter({ has: page.locator(".gge-cmdk-label", { hasText: new RegExp(`^${liveMap}$`) }) })
            await entry.hover()
            await page.waitForTimeout(300)
            await entry.click()
            await page.waitForURL(/\/m\/live-map/)
            await page.waitForTimeout(1500)
            await alive(`${locale}: ${liveMap} picked with the mouse from Settings, as in the player's video`)
            const ownName = locale === "en" ? "English" : "Italiano"
            for (const [group, query, url] of [["page", "", /\/(\?.*)?$/], ["account", "ironhold", /\/\?account=/], ["plugin", "attack nomads ironhold", /\/m\/nom-sam-daimyo\?account=/], ["language", ownName, /\/settings$/]]) {
                await settings()
                await open("button")
                await search.fill(query)
                await options.first().waitFor()
                await page.keyboard.press("Enter")
                await page.waitForURL(url)
                await page.waitForTimeout(1200)
                await alive(`${locale}: Enter on the first ${group} entry`)
                if (group === "account") await page.keyboard.press("Escape")
            }
        }
        await rpc(page, "account/setLocale", { locale: "en" })
        page.off("pageerror", onError)

        const logged = []
        const onConsole = message => { if (message.type() === "error" && /crashed and shows a message instead/.test(message.text())) logged.push(message.text()) }
        page.on("console", onConsole)
        await page.route("**/rpc/accounts/list", async route => {
            const response = await route.fetch()
            const body = await response.json()
            for (const account of body.json) account.status = { ...account.status, readBack: { at: Date.now(), castles: [], movements: null, movementCount: 0 } }
            await route.fulfill({ response, json: body })
        })
        await page.goto(`${CLIENT_URL}/m/live-map`)
        await crash.waitFor()
        assert(await page.locator(".gge-content [role=alert].gge-crash").isVisible() && await sidebar.isVisible() && await page.locator("button[aria-keyshortcuts]").isVisible(),
            "a crash in a page shows the message in the page's place, with the sidebar and the header still there")
        assert(await crash.getByRole("button", { name: ui["crash.reload"] }).isVisible() && await crash.getByRole("link", { name: ui["crash.home"] }).getAttribute("href") === "/",
            "the message offers Reload and Go to Overview")
        await crash.locator("summary", { hasText: ui["crash.details"] }).click()
        const details = await crash.locator("pre").innerText()
        assert(/TypeError/.test(details), "the error's own words are under Details")
        assert(new RegExp(`${ui["crash.where"]}\\n\\s+at \\S+`).test(details), `Details also names the components it happened in, under "${ui["crash.where"]}"`)
        assert(logged.length > 0, "the crash is written to the console")
        await axe(page, "crash message in a page")
        await page.screenshot({ path: `${out}/p30-boundary-page-1440.png` })
        await page.unroute("**/rpc/accounts/list")
        // The broken answer stays in the query cache, so a reconnect after it went stale fetches a good one first.
        await page.waitForTimeout(staleTimeOf("client") + 1000)
        const refetched = page.waitForResponse(response => response.url().includes("/rpc/accounts/list") && response.ok())
        await page.context().setOffline(true)
        await page.waitForTimeout(300)
        await page.context().setOffline(false)
        await refetched
        assert(await crash.isVisible(), "the message stays while the accounts are fetched again")
        await sidebar.getByRole("link", { name: catalog("en")["modules.live-map.name"], exact: true }).click()
        await page.waitForTimeout(1500)
        assert(await crash.count() === 0 && new URL(page.url()).pathname === "/m/live-map" && (await page.locator(".gge-content").innerText()).trim() !== "",
            "picking the same page again from the sidebar shows it again, with the broken answer gone")
        await sidebar.getByRole("link", { name: catalog("en")["nav.logs"], exact: true }).click()
        await page.waitForURL(/\/logs/)
        await page.waitForTimeout(800)
        assert(await crash.count() === 0 && (await page.locator(".gge-content").innerText()).trim() !== "", "moving to another page from the sidebar shows that page again")

        await page.route("**/rpc/notifications/list", async route => {
            const response = await route.fetch()
            const body = await response.json()
            body.json.items = [null]
            await route.fulfill({ response, json: body })
        })
        await settings()
        const headerCrash = page.locator("header [role=alert].gge-crash-inline")
        await headerCrash.waitFor()
        assert(await crash.count() === 0 && await sidebar.isVisible() && (await page.locator(".gge-content").innerText()).trim() !== "",
            "a crash in the header's bell shows a warning button in its place, and the page and the sidebar stay")
        await headerCrash.getByRole("button", { name: ui["crash.details"] }).click()
        const popover = page.locator(".gge-crash-popover")
        await popover.waitFor()
        await popover.locator("summary").click()
        assert(await popover.getByRole("button", { name: ui["crash.reload"] }).isVisible() && /TypeError/.test(await popover.locator("pre").innerText()),
            "the warning button opens the message with Reload and the error under Details")
        await axe(page, "crash warning in the header")
        await page.evaluate(() => { window.scrollTo(0, 0) })
        await page.screenshot({ path: `${out}/p30-boundary-header-1440.png` })
        await page.keyboard.press("Escape")
        await page.unroute("**/rpc/notifications/list")

        await page.route("**/rpc/servers/list", async route => {
            const response = await route.fetch()
            const body = await response.json()
            for (const server of body.json) server.label = { broken: true }
            await route.fulfill({ response, json: body })
        })
        await settings()
        await page.locator("button[aria-keyshortcuts]").click()
        await page.locator(".gge-cmdk [role=alert].gge-crash").waitFor()
        assert(await page.locator(".gge-content").getByRole("alert").count() === 0 && await sidebar.isVisible(),
            "a crash inside Search shows the message in the dialog and leaves the page and the sidebar as they were")
        await axe(page, "crash message in Search")
        await page.screenshot({ path: `${out}/p30-boundary-search-1440.png` })
        await close()
        await page.unroute("**/rpc/servers/list")

        await page.route("**/rpc/plugins/catalog", async route => {
            const response = await route.fetch()
            await route.fulfill({ response, json: { json: {} } })
        })
        await page.goto(`${CLIENT_URL}/settings`)
        await crash.waitFor()
        assert(await sidebar.count() === 0 && await crash.getByRole("button", { name: ui["crash.reload"] }).isVisible(),
            "a crash in the shell itself shows the message with Reload instead of a black page")
        await axe(page, "crash message for the whole app")
        await page.screenshot({ path: `${out}/p30-boundary-root-1440.png` })
        await page.unroute("**/rpc/plugins/catalog")
        await crash.getByRole("button", { name: ui["crash.reload"] }).click()
        await sidebar.waitFor()
        assert(await crash.count() === 0, "Reload brings the app back")
        page.off("console", onConsole)
    } finally {
        page.off("pageerror", onError)
        await page.unrouteAll({ behavior: "ignoreErrors" })
        await rpc(page, "account/setLocale", { locale: null })
    }
}

/**
 * Towers auto-buy: the Armourer group on a kingdom (switch, minimum tools, coin limits), the old daily tool budget gone from the page
 * and from what is saved, the values saved and read back through the API and after a reload, and axe at 1440, 390 and in Arabic.
 * A config stored with toolBudgetPerDay opens without it. The runner is off, so nothing buys anything.
 */
async function driveUxAutobuy(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const plugin = "attackBarronsGreatEmpire"
    await rpc(page, "account/setLocale", { locale: null })
    await storePluginSettings({ accountName: "Ironhold", plugin, enabled: true, options: { tools: 2, toolBudgetPerDay: 900 } })
    const green = page.locator("section.gge-kingdom").first()
    const field = label => green.locator(".ant-form-item", { has: page.getByText(label, { exact: true }) })
    const open = async () => {
        await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`)
        await green.waitFor()
        await page.waitForTimeout(300)
    }

    await page.setViewportSize(WIDE_VIEW)
    await open()
    assert(await page.getByText("Tool budget a day").count() === 0, "a config stored with a daily tool budget opens without that option")
    assert(await green.getByText("Armourer", { exact: true }).isVisible(), "the kingdom has an Armourer group")
    const autoBuy = green.getByRole("checkbox", { name: "Auto-buy from the armourer" })
    assert(await autoBuy.isVisible() && !(await autoBuy.isChecked()), "Auto-buy from the armourer is there and off")
    assert(await green.getByText("Minimum tools", { exact: true }).isVisible() === false && await green.getByText("Coins to keep", { exact: true }).isVisible() === false, "the minimum and the coin limits stay hidden while Auto-buy is off")
    assert(await page.locator(DIRTY_FOOTER).count() === 0, "reading the old config changes nothing by itself")
    await autoBuy.check()
    await field("Minimum tools").waitFor()
    assert(await field("Minimum tools").getByRole("spinbutton").inputValue() === "1000", "ticking Auto-buy shows Minimum tools at 1000")
    assert(await green.getByText("Coins to keep", { exact: true }).isVisible() && await green.getByText("Most coins spent on them in one check", { exact: true }).isVisible(), "and the coin floor and the spend cap")
    assert(await green.getByText("buys the difference from the armourer with coins", { exact: false }).isVisible(), "the switch has its help text")
    await field("Minimum tools").getByRole("spinbutton").fill("2500")
    await field("Coins to keep").getByRole("spinbutton").fill("50000")
    await field("Minimum tools").getByRole("spinbutton").blur()
    await axe(page, "towers auto-buy 1440")
    await page.screenshot({ path: `${out}/81-ux-autobuy-1440.png`, fullPage: true })
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const saved = (await account()).plugins[plugin]
    assert(saved.enabled && saved.options.autoBuy === true && saved.options.autoBuyMin === 2500 && saved.options.armourerCoinFloor === 50000 && saved.options.tools === 2 && !("toolBudgetPerDay" in saved.options),
        `the API holds Auto-buy on, 2500 minimum and a 50000 floor, and no tool budget: ${JSON.stringify(saved.options)}`)
    await open()
    assert(await autoBuy.isChecked() && await field("Minimum tools").getByRole("spinbutton").inputValue() === "2500" && await field("Coins to keep").getByRole("spinbutton").inputValue() === "50000", "after a reload the switch, the minimum and the floor are as saved")

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Towers with Auto-buy at 390")
    await axe(page, "towers auto-buy 390")
    await page.screenshot({ path: `${out}/81-ux-autobuy-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "account/setLocale", { locale: "ar" })
    await open()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
    assert(await green.getByText("الشراء التلقائي من صانع الأسلحة", { exact: true }).isVisible() && await green.getByText("الحد الأدنى للأدوات", { exact: true }).isVisible(), "in Arabic the Auto-buy switch and Minimum tools are translated")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Towers with Auto-buy in Arabic")
    await axe(page, "towers auto-buy Arabic 1440")
    await page.screenshot({ path: `${out}/81-ux-autobuy-ar-1440.png`, fullPage: true })
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
}

/**
 * The Armourer page, a row for each castle: a kingdom row stored before castles opens as that kingdom's main castle, a
 * row picks a castle and a tool and the least to keep, the new rows save and read back through the API and after a
 * reload, and axe runs at 1440, 390 and in Arabic. The runner is off, so nothing buys anything.
 */
async function driveUxArmourer(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    await storePluginSettings({ accountName: "Ironhold", plugin: "buyTools", enabled: true, options: { targets: [{ kingdom: 0, tool: 614, stock: 5000 }] } })
    const form = page.getByRole("dialog").locator(".gge-panel")
    const openArmourer = async () => {
        await page.goto(`${CLIENT_URL}/m/armourer?account=${ironhold.id}`)
        await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/store/armourer`)
        assert(true, `the old /m/armourer address lands on the Store's Armourer (${page.url()})`)
        await page.locator(".gge-store-head .anticon-setting").click()
        await page.locator(".gge-panel-foot").waitFor()
        await page.waitForTimeout(300)
    }
    const shown = async label => (await form.getByLabel(label).locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).replace(/\s+/g, " ").trim()
    const pick = (label, text, type = false) => selectOption(page, form.getByLabel(label), label, text, { type })

    await page.setViewportSize(WIDE_VIEW)
    await openStoreSettings(page, "Armourer")
    await form.getByText("Keep at least", { exact: true }).first().waitFor()
    assert(await form.getByText("Keep at least", { exact: true }).first().isVisible() && await form.getByText("Castle", { exact: true }).first().isVisible(), "the rows have Castle and Keep at least columns")
    assert(await form.getByText("Kingdom", { exact: true }).count() === 0, "no Kingdom column is left")
    assert((await shown("Castle, row 1")).startsWith("Main castle · Ironhold (412:288) · Great Empire"), `a stored kingdom row shows that kingdom's main castle: ${await shown("Castle, row 1")}`)
    assert(/ladder/i.test(await shown("Tool, row 1")), `and its tool: ${await shown("Tool, row 1")}`)
    assert(await form.getByLabel("Keep at least, row 1").inputValue() === "5,000" || await form.getByLabel("Keep at least, row 1").inputValue() === "5000", "and its stock as the minimum")
    assert(await form.getByText("A minimum of 0 buys nothing", { exact: false }).isVisible(), "the help says what the minimum does and that 0 buys nothing")
    assert(await page.locator(DIRTY_FOOTER).count() === 0, "reading the old row changes nothing by itself")

    await form.getByRole("button", { name: "Add row" }).first().click()
    assert(await form.getByLabel("Keep at least, row 2").inputValue() === "0", "a new row starts at a minimum of 0")
    await pick("Castle, row 2", "Ironhold Watch")
    await pick("Tool, row 2", "Battering ram", true)
    await form.getByLabel("Keep at least, row 2").fill("1200")
    await form.getByRole("button", { name: "Add row" }).first().click()
    await pick("Castle, row 3", "Frostgate")
    await pick("Tool, row 3", "Mantlet", true)
    await form.getByLabel("Keep at least, row 3").click()
    assert(await page.getByText("whenever a castle holds fewer than the minimum you set", { exact: false }).first().isVisible(), "the page describes the minimum, not the old stock")
    await page.waitForTimeout(500)
    await axe(page, "armourer rows 1440")
    await page.screenshot({ path: `${out}/82-ux-armourer-1440.png`, fullPage: true })
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const rows = (await account()).plugins.buyTools.options.targets
    assert(rows.length === 3 && rows[0].castle.kingdom === 0 && rows[0].castle.id === -1 && rows[0].tool === 614 && rows[0].stock === 5000 && !("kingdom" in rows[0]),
        `the first row is saved as the main castle of kingdom 0: ${JSON.stringify(rows[0])}`)
    assert(rows[1].castle.id === 1002 && rows[1].tool === 611 && rows[1].stock === 1200 && rows[2].castle.id === 2001 && rows[2].stock === 0,
        `the new rows are saved by castle: ${JSON.stringify(rows.slice(1))}`)

    await openArmourer()
    assert((await shown("Castle, row 2")).includes("Ironhold Watch") && (await shown("Castle, row 3")).includes("Frostgate") && (await shown("Castle, row 1")).startsWith("Main castle · Ironhold ("),
        "after a reload each row shows its castle")
    assert(await form.getByLabel("Keep at least, row 2").inputValue() === "1,200" || await form.getByLabel("Keep at least, row 2").inputValue() === "1200", "and its minimum")

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Armourer page at 390")
    await axe(page, "armourer rows 390")
    await page.screenshot({ path: `${out}/82-ux-armourer-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "account/setLocale", { locale: "ar" })
    await openArmourer()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
    assert(await form.getByText("احتفظ بما لا يقل عن", { exact: true }).first().isVisible(), "in Arabic the minimum column is translated")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Armourer page in Arabic")
    await axe(page, "armourer rows Arabic 1440")
    await page.screenshot({ path: `${out}/82-ux-armourer-ar-1440.png`, fullPage: true })
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
}

/** The Live map on a busy account: the game's pictures, named targets, every kind of march told apart, more marches than a report carries, and a feed of attacks and the rest. */
async function driveLiveMap(page) {
    const now = Date.now()
    const castles = [
        { kingdom: 0, id: 1001, name: "Ironhold", x: 412, y: 288, type: 1 }, { kingdom: 0, id: 1002, name: "Ironhold Watch", x: 436, y: 301, type: 4 },
        { kingdom: 0, id: 1003, name: "High Seat", x: 395, y: 310, type: 3 }, { kingdom: 0, id: 1004, name: "Market Cross", x: 440, y: 268, type: 22 },
        ...[1, 2, 3, 4].map(kingdom => ({ kingdom, id: 2000 + kingdom, name: `Keep ${kingdom}`, x: 300, y: 300, type: 12 })),
    ]
    const at = ({ type, x, y, name }) => ({ type, x, y, name: name ?? null })
    const [keep, watch] = castles
    const spot = (i, reach = 26) => ({ x: Math.round(Math.cos(i * 2.4) * (6 + i % reach)), y: Math.round(Math.sin(i * 2.4) * (5 + i % reach)) })
    const march = (id, over) => ({ id, side: "own", kind: "attack", byGame: false, kingdom: 0, from: at(keep), to: { type: 2, x: 420, y: 295, name: null }, sender: null, troops: 1240, totalSeconds: 900, arrivesAt: now + 200_000 + id * 7000, stationedUntil: null, ...over })
    const raider = { type: 1, x: 380, y: 262, name: "Raider's Hold" }, friend = { type: 1, x: 455, y: 320, name: "Friend Hall" }
    const kinds = [
        march(1, { side: "incoming", from: raider, to: at(watch), sender: "Raider", troops: null }),
        march(2, { side: "incoming", byGame: true, from: { type: 35, x: 372, y: 300, name: null }, to: at(keep), troops: null }),
        march(3, { kind: "return", from: { type: 27, x: 404, y: 275, name: null }, to: at(keep) }),
        march(4, { kind: "market", from: at(keep), to: at(watch), troops: 0 }),
        march(5, { side: "other", kind: "spy", from: raider, to: at(keep), sender: "Raider", troops: null }),
        march(6, { side: "allyAttacked", from: raider, to: friend, sender: "Raider", troops: null }),
        march(7, { kind: "other", to: { type: 38, x: 428, y: 262, name: null } }),
        march(8, { side: "support", kind: "station", from: friend, to: at(keep), sender: "Friend" }),
        march(9, { to: { type: 29, x: 400, y: 322, name: null } }),
    ]
    const towers = Array.from({ length: 12 }, (_, i) => march(20 + i, { to: { type: 2, x: keep.x + spot(i).x, y: keep.y + spot(i).y, name: null } }))
    const away = [1, 2, 3, 4].flatMap(kingdom => [0, 1, 2].map(i => march(100 + kingdom * 10 + i, { kingdom, from: at(castles[3 + kingdom]), to: { type: kingdom === 4 ? 25 : i ? 2 : 11, x: 300 + spot(i + kingdom).x, y: 300 + spot(i + kingdom).y, name: null } })))
    const seen = [0, 1, 2, 3, 4].flatMap(kingdom => Array.from({ length: 24 }, (_, i) => {
        const home = kingdom ? { x: 300, y: 300 } : keep
        return { kingdom, type: [kingdom === 4 ? 25 : 2, kingdom === 4 ? 24 : 2, 1, kingdom ? 2 : 27][i % 4], x: home.x + spot(i + 30, 31).x, y: home.y + spot(i + 30, 31).y }
    }))
    const movements = [...kinds, ...towers, ...away]
    const readBack = { at: now, movementCount: 94, movements, seen, castles: [] }
    const ironhold = await withAccountActions(page, [
        ...Array.from({ length: 30 }, (_, i) => ({ kind: "attackSent", tag: "attackNomads", at: now - i * 60_000, dryRun: false, kingdom: 0, x: 400 + i, y: 300, troops: 1240, tools: 60, log: null })),
        { kind: "gatesBought", tag: "autoStation", at: now - 7_200_000, dryRun: false, castle: "Ironhold Watch", rubies: 1500, log: null },
    ], { castles, readBack })
    const failed = []
    page.on("response", response => { if (response.url().includes("/map-art/") && response.status() >= 400) failed.push(`${response.status()} ${response.url()}`) })
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/live/map`)
    const map = page.locator("svg.gge-map")
    await map.waitFor()
    const loaded = () => page.waitForFunction(async () => {
        const hrefs = [...new Set([...document.querySelectorAll("svg.gge-map image")].map(image => image.href.baseVal))]
        const ok = await Promise.all(hrefs.map(src => new Promise(done => { const image = new Image(); image.onload = () => done(image.naturalWidth > 0); image.onerror = () => done(false); image.src = src })))
        return hrefs.length > 1 && ok.every(Boolean)
    }, null, { timeout: 10_000 })
    await loaded()
    const styles = await map.locator(".gge-map-march").evaluateAll(groups => [...new Set(groups.map(g => g.dataset.style))].sort())
    assert(["allyAttacked", "attack", "incoming", "ownOther", "raid", "return", "spy", "support", "transfer"].every(style => styles.includes(style)), `every kind of march is told apart: ${styles.join(", ")}`)
    const pictures = await map.evaluate(svg => {
        const box = svg.getBoundingClientRect(), ground = svg.querySelector(".gge-map-ground").getBoundingClientRect()
        return { gap: Math.max(ground.left - box.left, box.right - ground.right), castle: svg.querySelector(".gge-map-castle image").getBoundingClientRect().width }
    })
    assert(pictures.gap <= 2 && pictures.castle >= 29, `the ground fills the map's box and a castle is at least 30 pixels wide: ${JSON.stringify(pictures)}`)
    assert(await map.locator(".gge-map-place title", { hasText: "Raider's Hold (380:262)" }).count() === 1, "a player's castle a march comes from has its name")
    const list = await page.locator(".gge-map-marches").innerText()
    assert(/Robber baron castle \(\d+:\d+\)/.test(list) && list.includes("Samurai camp (400:322)") && list.includes("Khan camp (372:300)"), "the march list names its targets")
    assert(list.includes("Soldiers: 1,240") && list.includes("Spies") && list.includes("Attack on an ally"), "the march list says how many soldiers march, and names spies and an attack on an ally")
    assert(await page.getByText(`Showing the first ${movements.length} of 94 marches.`, { exact: false }).isVisible(), "the page says when a report couldn't carry every march")
    assert(await page.locator(".gge-map-threat").count() === 1, "only the player's attack is on the list of attacks, not the Khan's")
    assert(await map.locator(".gge-map-place title", { hasText: "Nomad camp" }).count() > 0, "a target the bot has seen is on the map by name")
    await axe(page, "live map, 1440")
    await map.scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(out, "96-live-map-1440.png") })
    await map.screenshot({ path: path.join(out, "96-live-map-green.png") })
    for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Zoom in" }).click()
    await map.screenshot({ path: path.join(out, "96-live-map-green-zoomed.png") })
    for (const [name, file] of [["Burning Sands", "sands"], ["Everwinter Glacier", "ice"], ["Fire Peaks", "fire"], ["Storm Islands", "storm"]]) {
        await page.locator(".gge-map-kingdoms").getByText(name, { exact: true }).click()
        await loaded()
        await map.screenshot({ path: path.join(out, `96-live-map-${file}.png`) })
    }
    const feed = page.locator(".gge-map-feed")
    assert(await feed.locator("li").count() === 31, "the feed lists attacks and the rest together at first")
    await page.locator(".gge-map-feed-parts").getByText("Everything else", { exact: true }).click()
    assert(await feed.locator("li").count() === 1 && (await feed.innerText()).includes("Opened the gates of Ironhold Watch"), "Everything else leaves the attacks out")
    await page.locator(".gge-map-feed-parts").screenshot({ path: path.join(out, "96-live-map-feed.png") })
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark" })
    await page.locator(".gge-map-kingdoms").getByText("Great Empire", { exact: true }).click()
    await map.screenshot({ path: path.join(out, "96-live-map-dark.png") })
    await page.reload()
    await page.setViewportSize({ width: 390, height: 844 })
    await map.waitFor()
    await loaded()
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing overflows at 390")
    await axe(page, "live map, 390")
    await page.screenshot({ path: path.join(out, "96-live-map-390.png") })
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/live/marches`)
    const marches = page.locator(".gge-live-marches")
    await marches.waitFor()
    const words = await marches.innerText()
    assert(words.includes("Samurai camp (400:322)") && words.includes("Spies") && words.includes("On allies"), "the Marches tab names targets, spies and an attack on an ally too")
    assert(failed.length === 0, `every map picture is served${failed.length ? `: ${failed.join(", ")}` : ""}`)
    await page.setViewportSize(WIDE_VIEW)
}

/** Puts Ironhold's status in the table, running, with these latest actions, and returns the account as the API lists it. */
async function withAccountActions(page, actions, resources) {
    await insertResources({ accountName: "Ironhold", resources })
    const { id } = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    await withDatabase(db => db.query("update bot_status set actions = $2, actual_state = 'running' where account_id = $1", [id, JSON.stringify(actions)]))
    return (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
}

/**
 * The Live view of what the bot last read, as the seeded demo player. A snapshot written into Ironhold's last report
 * carries every kind of march, a stationed army, a castle's order and units, the defence's gate, locked and courtyard
 * slots and defenders by kind, and the Khan camp's figures and rage tools; the page must show each of them.
 */
async function driveLiveView(page) {
    const castles = [{ kingdom: 0, id: 1001, name: "Ironhold", x: 412, y: 288, type: 1 }, { kingdom: 0, id: 1002, name: "Ironhold Watch", x: 430, y: 301, type: 4 }]
    const now = Date.now()
    const keep = { type: 1, x: 412, y: 288, name: "Ironhold" }, watch = { type: 4, x: 430, y: 301, name: "Ironhold Watch" }, camp = { type: 35, x: 114, y: 320, name: null }
    const march = (id, side, kind, from, to, arrivesIn, over = {}) => ({ id, side, kind, kingdom: 0, from, to, sender: null, troops: 120, totalSeconds: 900, arrivesAt: now + arrivesIn, stationedUntil: null, ...over })
    const units = { defenders: [{ wodID: 222, amount: 7416 }, { wodID: 220, amount: 959 }], attackers: [{ wodID: 271, amount: 120 }], defenceTools: [{ wodID: 110, amount: 5000 }], attackTools: [{ wodID: 950, amount: 30 }] }
    const tool = (wodID, amount) => ({ wodID, amount })
    const readBack = {
        at: now, movementCount: 5,
        movements: [
            march(1, "incoming", "attack", camp, keep, 300_000, { sender: null, troops: null }),
            march(2, "own", "market", keep, watch, 400_000),
            march(3, "own", "transfer", watch, keep, 500_000),
            march(4, "own", "return", camp, keep, 600_000),
            march(5, "support", "station", { type: 1, x: 500, y: 500, name: "Friend Hall" }, keep, -60_000, { sender: "Friend", stationedUntil: now + 3_600_000 }),
        ],
        castles: [
            { kingdom: 0, id: 1001, readAt: now, stock: { wood: { amount: 120_000, max: 175_000, perHour: 1_600 } }, units, publicOrder: 2500, productivity: 200, guards: 640, population: 1210 },
            { kingdom: 0, id: 1002, readAt: now, stock: { food: { amount: 9_000, max: 50_000, perHour: -300 } }, units: { defenders: [], attackers: [], defenceTools: [], attackTools: [] }, publicOrder: -400, productivity: 71, guards: null, population: null },
        ],
        defence: {
            kingdom: 0, id: 1001, readAt: now,
            wall: {
                level: 8, defence: 315.7, troops: 5031, room: 5031, extraFlankSlot: false,
                sides: { left: { share: 30, slots: Array(4).fill(tool(110, 686)) }, front: { share: 40, slots: [tool(110, 699), tool(622, 303), tool(110, 699), tool(110, 699), null, tool(110, 699)] }, right: { share: 30, slots: Array(4).fill(tool(110, 686)) } },
            },
            gate: { level: 7, defence: 306.6 },
            moat: { level: 2, defence: 147, sides: { left: [tool(112, 686)], front: [tool(112, 699)], right: [tool(112, 686)] } },
            courtyard: { troops: 433_000, room: 433_000, allianceRoom: 252_500, slots: [tool(622, 40), null, null] },
            defenders: 8375, defenderUnits: units.defenders, tools: [tool(110, 50_497), tool(112, 41_263)],
        },
        khanRage: { rage: 1426, needed: 2460, campLevel: 113, lastGain: 1426, lastGainAt: now - 60_000, eventRunning: true, hold: null, baseRage: 230, critChance: 12, rageTools: [tool(106, 40), tool(563, 2)] },
    }
    await insertResources({ accountName: "Ironhold", resources: { castles, readBack } })
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    assert(ironhold.status?.readBack?.defence?.wall.extraFlankSlot === false && ironhold.status.readBack.khanRage.baseRage === 230, "the API reads the snapshot back with its new fields")
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/m/live-view?account=${ironhold.id}`)
    const marches = page.locator(".gge-live-marches")
    await marches.waitFor()

    const tags = await marches.locator(".ant-tag").allInnerTexts()
    assert(["Attack", "Market cart", "Transfer", "Returning", "Stationing"].every(kind => tags.includes(kind)), `each kind of march has its tag: ${tags.join(", ")}`)
    const stay = marches.locator(".gge-live-march", { hasText: "Friend Hall" })
    assert(/^Leaves in (59|1:00):\d\d/.test(await stay.locator(".gge-live-eta").innerText()), "a stationed army that has arrived shows when it leaves, not when it lands")

    const keepCastle = page.locator(".gge-live-castle", { has: page.locator(".gge-live-castle-name", { hasText: /^Ironhold$/ }) })
    const order = await keepCastle.locator(".gge-live-order").innerText()
    assert(/Public order\s+\+2,500/.test(order) && /Productivity\s+200%/.test(order) && /Guards\s+640/.test(order) && /Population\s+1,210/.test(order), `the castle shows its public order, productivity, guards and population: ${order.replace(/\s+/g, " ")}`)
    const watchOrder = await page.locator(".gge-live-castle", { hasText: "Ironhold Watch" }).locator(".gge-live-order").innerText()
    assert(/Public order\s+-400/.test(watchOrder.replace("−", "-")) && /71%/.test(watchOrder) && !/Guards/.test(watchOrder), "negative order shows with its sign, and a figure the game didn't send is left out")
    const defence = page.locator(".gge-live-stores", { has: page.getByRole("columnheader", { name: "Wall tools" }) })
    const front = defence.getByRole("row", { name: /^Front/ })
    assert(await front.locator(".gge-live-gate").count() === 2, "the front wall's two gate slots are labelled Gate")
    assert(/Gate\s*Empty slot/i.test(await front.locator("li").nth(4).innerText()), "an empty gate slot is still labelled as one")
    for (const side of ["Left flank", "Right flank"])
        assert(await defence.getByRole("article", { name: new RegExp(`^${side}`) }).locator("li[data-locked]").count() === 1, `the ${side.toLowerCase()} shows its fifth slot as locked`)
    assert(await page.getByText("Each flank's fifth tool slot opens with the legendary skill for it.").isVisible(), "the page says what opens the locked slot")
    const subheads = await page.locator(".gge-live-subhead").allInnerTexts()
    assert(["Courtyard tools", "Defenders by kind", "Defence tools in storage", "Rage tools in storage"].every(head => subheads.includes(head)), `the defence and rage cards have their new lists: ${subheads.join(", ")}`)

    const rageFacts = await page.locator(".gge-live-rage-figure").locator("xpath=..").innerText()
    assert(/230 rage a hit/.test(rageFacts) && /12% chance of a critical hit/.test(rageFacts), "the rage bar shows the camp's rage per hit and critical chance")
    assert(/: 40$/.test(await page.locator(".gge-live-subhead", { hasText: "Rage tools in storage" }).locator("xpath=following-sibling::ul[1]/li[1]").innerText()), "the rage tools in storage are listed with their amounts")

    await axe(page, "live view 1440")
    await page.screenshot({ path: `${out}/live-view-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Live view at 390")
    await axe(page, "live view 390")
    await page.screenshot({ path: `${out}/live-view-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await insertResources({ accountName: "Ironhold", resources: { castles } })
}

/** The Live view's troops and tools card: every castle added up, one castle chosen by click and by the list, and a place the bot hasn't read. */
async function driveCastleUnits(page) {
    const now = Date.now()
    const castles = [{ kingdom: 0, id: 1001, name: "Ironhold", x: 412, y: 288, type: 1 }, { kingdom: 0, id: 1002, name: "Ironhold Watch", x: 430, y: 301, type: 4 }, { kingdom: 4, id: 1003, name: "Storm Hold", x: 300, y: 310, type: 12 }]
    const list = (...pairs) => pairs.map(([wodID, amount]) => ({ wodID, amount }))
    const none = { defenders: [], attackers: [], defenceTools: [], attackTools: [] }
    const castle = (kingdom, id, over) => ({ kingdom, id, readAt: now - 180_000, stock: { wood: { amount: 120_000, max: 175_000, perHour: 1_600 } }, units: none, travelling: none, wounded: { defenders: [], attackers: [] }, ...over })
    const readBack = { at: now, movements: [], movementCount: 0, castles: [
        castle(0, 1001, {
            units: { defenders: list([222, 7416], [220, 959]), attackers: list([271, 4200], [272, 3100], [215, 1800], [216, 900], [10, 420], [11, 300], [12, 120], [13, 40]), defenceTools: list([110, 5000], [112, 1200]), attackTools: list([950, 30]) },
            travelling: { ...none, attackers: list([271, 2400], [272, 800]), attackTools: list([950, 320]) },
            wounded: { defenders: list([220, 64]), attackers: list([271, 310], [272, 45]) },
        }),
        castle(0, 1002, { units: { ...none, defenders: list([222, 1500]) } }),
        castle(4, 1003, { units: { ...none, attackers: list([271, 2000]) }, travelling: null, wounded: null }),
    ] }
    await insertResources({ accountName: "Ironhold", resources: { castles, readBack } })
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/live`)
    const card = page.locator(".ant-card", { has: page.locator(".gge-army") })
    await card.waitFor()
    const place = name => card.locator(`.gge-army-place[data-place=${name}]`)
    const soldiers = name => place(name).locator("dd").first().innerText()
    assert(await page.locator(".gge-live-castles .gge-item-chip").count() === 0, "the castle stores no longer list the units too")
    const stores = page.locator(".gge-live-castles > .gge-live-castle")
    const columnsOf = list => list.evaluateAll(items => new Set(items.map(item => Math.round(item.getBoundingClientRect().left))).size)
    const rowsOf = list => list.evaluateAll(items => new Set(items.map(item => Math.round(item.getBoundingClientRect().top))).size)
    assert(await stores.count() === 3 && await rowsOf(stores) === 1, "castles of two kingdoms share one row of the stores at 1440")
    assert((await stores.locator(".gge-live-kingdom-tag").allInnerTexts()).join() === "Great Empire,Great Empire,Storm Islands", "each castle's card names its kingdom")
    assert(await soldiers("home") === "22,755" && await soldiers("travelling") === "3,200" && await soldiers("wounded") === "419", "all castles are added up at home, on the road and in the hospital")
    assert(await card.locator(".gge-army-castle").count() === 3, "each castle has its row")
    assert(await place("wounded").locator("dd").count() === 1, "the wounded have no tools figure")
    const attackers = place("home").locator("div", { has: page.getByRole("heading", { name: /^Attackers/ }) }).last()
    assert(await attackers.locator("li").count() === 6, "a long group shows its six largest kinds")
    await attackers.getByRole("button", { name: "Show all 8" }).click()
    assert(await attackers.locator("li").count() === 8, "Show all lists the rest")
    await place("home").locator("img").first().scrollIntoViewIfNeeded()
    await page.waitForTimeout(800)
    await axe(page, "castle units 1440")
    await card.screenshot({ path: `${out}/castle-units-all-1440.png` })

    await card.getByRole("button", { name: /^Ironhold Watch/ }).click()
    assert(await soldiers("home") === "1,500" && await place("travelling").getByText("Nothing is on the road.").isVisible() && await place("wounded").getByText("No wounded soldiers.").isVisible(), "a click on a castle shows only that castle, with what it has none of said plainly")
    await card.getByRole("combobox", { name: "Castle" }).click()
    await page.locator(".ant-select-item-option", { hasText: "Storm Hold" }).click()
    assert(await place("wounded").getByText("The bot hasn't read this yet.").isVisible(), "a hospital the bot hasn't read is not shown as empty")
    await card.screenshot({ path: `${out}/castle-units-unread-1440.png` })
    await card.getByRole("combobox", { name: "Castle" }).click()
    await page.locator(".ant-select-item-option", { hasText: "All castles" }).click()
    await page.locator(".ant-select-dropdown:visible").waitFor({ state: "detached" })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(600)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the castle units at 390")
    await axe(page, "castle units 390")
    await card.screenshot({ path: `${out}/castle-units-390.png` })
    assert(await columnsOf(stores) === 1, "the castle stores are one column at 390")

    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/account/overseers`)
    const groups = page.locator(".gge-group[data-paired]")
    await groups.first().waitFor()
    assert(await groups.count() === 8 && await columnsOf(groups) === 2, "short option groups sit side by side at 1920")
    await groups.first().locator(".gge-collapse-toggle").click()
    const [closed, open] = [await groups.nth(0).boundingBox(), await groups.nth(1).boundingBox()]
    assert(closed.height < open.height / 2, "a closed group doesn't stretch to its neighbour's height")
    await axe(page, "overseers 1920")
    await page.screenshot({ path: `${out}/overseers-1920.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await page.waitForTimeout(300)
    assert(await columnsOf(groups) === 1, "the same groups are one column at 1440, where half a page is too narrow")

    await page.goto(`${CLIENT_URL}/settings`)
    const settingsColumns = page.locator(".gge-user-settings > div")
    await settingsColumns.first().waitFor()
    assert(await columnsOf(settingsColumns) === 2, "the player's settings are two columns at 1440")
    await axe(page, "settings 1440")
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    assert(await columnsOf(settingsColumns) === 1 && await overflowOf(page) <= 0, "the player's settings are one column with no overflow at 390")
    await page.setViewportSize(WIDE_VIEW)
    await insertResources({ accountName: "Ironhold", resources: { castles } })
}

/**
 * The Live view's session card, from a session written the way the runner keeps it: gains that only count rises, with
 * hourly rates, aquamarine, each event's points total named by its event, and the length; once the player stopped the
 * bot it reads as the last session, with when it ended.
 */
async function driveSessionGains(page) {
    const before = await withDatabase(async db => (await db.query(
        "select s.resources, s.session from bot_status s join game_accounts a on a.id = s.account_id where a.name = 'Ironhold' order by a.created_at limit 1")).rows[0])
    const now = Date.now()
    const readBack = { at: now, castles: [], movements: [], movementCount: 0 }
    await insertResources({ accountName: "Ironhold", resources: { ...before?.resources, readBack } })
    const gains = { startedAt: now - 2 * 3_600_000, endedAt: null, coins: 44_400, rubies: 12, aqua: 9_000, eventPoints: { "72": 3_500, "999": 10 } }
    await storeSession({ accountName: "Ironhold", session: { ...gains, last: { coins: 48_294_710 } } })
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    assert(JSON.stringify(ironhold.status.session) === JSON.stringify(gains), "the API returns the session's gains without the readings the runner counts from")

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/m/live-view?account=${ironhold.id}`)
    const card = page.locator(".ant-card", { has: page.getByRole("list", { name: "Session gains" }) })
    await card.waitFor()
    assert(await card.locator(".ant-card-head-title").innerText() === "This session", "an open session is This session")
    const tile = label => card.locator(".gge-kpi", { has: page.locator(".gge-kpi-label", { hasText: new RegExp(`^${label}$`) }) })
    const tileText = async label => (await tile(label).innerText()).replace(/\s+/g, " ")
    assert(/\+44,400 \+22,\d{3} an hour/.test(await tileText("Coins gained")), `coins gained count up with an hourly rate: ${await tileText("Coins gained")}`)
    assert(/\+12 \+6 an hour/.test(await tileText("Rubies gained")), "rubies gained count up with an hourly rate")
    assert(/\+9,000 \+4,\d{3} an hour/.test(await tileText("Aquamarine gained")), "aquamarine gained has its own tile")
    assert(/3,500 Points so far in the event/.test(await tileText("Nomad invasion points")), "an event's points show as a total, named by the event")
    assert(/^Event 999 points 10/.test(await tileText("Event 999 points")), "an event the app has no name for is named by its number")
    assert(/^Session length 2:00:\d\d/.test(await tileText("Session length")), "the session's length counts from when the player started the bot")
    assert(/Counted from when you started the bot, through reconnects and restarts\. Only rises count/.test(await card.innerText()), "the card says how the gains are counted")
    await atBothWidths(page, "session", "the Live view's session card")

    await storeSession({ accountName: "Ironhold", session: { ...gains, endedAt: now - 30 * 60_000, last: {} } })
    await page.reload()
    await card.waitFor()
    assert(await card.locator(".ant-card-head-title").innerText() === "Last session", "an ended session is the Last session")
    assert(/^Session length 1:30:00 Ended 30 minutes ago\./.test(await tileText("Session length")), "the last session lasts until the player stopped it, and says when that was")
    await axe(page, "the Live view's last session 1440")
    await page.screenshot({ path: `${out}/session-ended-1440.png`, fullPage: true })

    await storeSession({ accountName: "Ironhold", session: before?.session ?? null })
    await insertResources({ accountName: "Ironhold", resources: before?.resources ?? null })
}

/**
 * The Recruit, tools and heal page: a tab each for Recruit and tools and Heal troops, both live. On the Recruit and
 * tools tab: its two row tables, the pickers listing only what the plugin may order (checked against the game's units
 * file: nothing that costs rubies), greyed items with their reason and a search box that never points at a missing
 * option, rows saved and read back through the API and after a reload, and axe at 1440, 390 and in Arabic. The troop
 * list draws only the rows in view, a search that matches nothing opens no list, and in Arabic at 390 the tool list sits
 * on the screen. English and Ironhold's settings come back even when a check fails. The runner is off, so nothing is ordered.
 */
async function driveRecruitTools(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    try {
        await recruitToolsLane(page, ironhold, account)
        await rpc(page, "account/setLocale", { locale: null })
        await runningPluginsLane(page, ironhold, account)
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
}

/** The Running plugins page: every plugin that is on and none that is off or always runs, one save for several switches, and the options kept. */
async function runningPluginsLane(page, ironhold, account) {
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...(await account()).plugins, attackNomads: { enabled: true, options: {} }, taxCollector: { enabled: true, options: {} }, feast: { enabled: false, options: {} } } })
    const before = (await account()).plugins
    const on = Object.keys(before).filter(key => before[key].enabled)
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/a/${ironhold.id}/live`)
    await page.getByRole("link", { name: "Running plugins" }).first().click()
    await page.waitForURL(`**/a/${ironhold.id}/running`)
    const rows = page.locator(".gge-module-plugin-row[data-plugin]")
    await rows.first().waitFor()
    const listed = await rows.evaluateAll(els => els.map(el => el.dataset.plugin))
    const always = ["attack", "commander", "ggeTracker", "skips", "misc"]
    assert(listed.slice().sort().join() === on.filter(key => !always.includes(key)).sort().join(), `the sidebar opens a list of just the plugins that are on: ${listed.join(", ")}`)
    await axe(page, "running plugins 1440")
    await page.screenshot({ path: `${out}/84-running-plugins-1440.png`, fullPage: true })
    for (const key of ["attackNomads", "recruitTools"]) await rows.and(page.locator(`[data-plugin=${key}]`)).getByRole("switch").click()
    assert((await rows.count()) === listed.length, "a plugin switched off stays listed until the save, so it can be switched on again")
    await page.screenshot({ path: `${out}/84-running-plugins-two-off-1440.png`, fullPage: true })
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    await rows.and(page.locator("[data-plugin=recruitTools]")).waitFor({ state: "detached" })
    const after = (await account()).plugins
    assert(require("node:util").isDeepStrictEqual(after, { ...before, attackNomads: { ...before.attackNomads, enabled: false }, recruitTools: { ...before.recruitTools, enabled: false } }), "one save turns both off and keeps every option and every other plugin")
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Running plugins at 390")
    await axe(page, "running plugins 390")
    await page.screenshot({ path: `${out}/84-running-plugins-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
}

async function recruitToolsLane(page, ironhold, account) {
    await storePluginSettings({ accountName: "Ironhold", plugin: "recruitTools", enabled: true,
        options: { troopTargets: [{ castle: { kingdom: 0, id: 1002 }, troop: 308, stock: 500, batch: 50 }], coinFloor: 250000 } })
    // Heal troops has its own tab with its own coin floor, so a label is looked up in the open tab only.
    const form = page.locator(".gge-panel").getByRole("tabpanel")
    // By the option's key (antd ids a field `<form>_options_<key>`), so a table is found in every language.
    const table = key => form.locator(".ant-form-item").filter({ has: page.locator(`[id$="_options_${key}"]`) })
    const troopsNamed = () => table("troopTargets").getByText(/#308\b/).first().waitFor({ timeout: 60_000 })
    const open = async () => {
        await page.goto(`${CLIENT_URL}/m/recruit-tools-heal?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await troopsNamed()
    }
    const shown = async (scope, label) => (await scope.getByLabel(label).locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).replace(/\s+/g, " ").trim()
    const pick = (scope, label, text, type = false) => selectOption(page, scope.getByLabel(label), label, text, { type })

    await page.setViewportSize(WIDE_VIEW)
    await openModule(page, "Recruit, tools and heal")
    await troopsNamed()
    const troops = table("troopTargets"), tools = table("toolStockTargets")
    assert(await page.getByText("Ask for it", { exact: true }).count() === 0 && await page.getByRole("switch", { name: "Recruit and tools" }).isVisible() && await page.getByRole("switch", { name: "Heal troops" }).isVisible(), "the page is live: a switch each for Recruit and tools and Heal troops, and no ask link")
    const tabs = await page.locator(".gge-panel").getByRole("tab").allInnerTexts()
    assert(tabs.length === 2 && tabs[0].startsWith("Recruit and tools") && tabs[1].startsWith("Heal troops"), `a tab each for Recruit and tools and Heal troops: ${tabs.join(", ")}`)
    assert(await page.locator("li[data-soon]").count() === 0, "nothing on the page is listed as still to come")
    assert((await shown(troops, "Castle, row 1")).startsWith("Outpost · Ironhold Watch") && /halberdier/i.test(await shown(troops, "Troop, row 1")), `the stored troop row shows its castle and troop: ${await shown(troops, "Castle, row 1")} / ${await shown(troops, "Troop, row 1")}`)
    assert(await troops.getByLabel("Stock, row 1").count() === 0 && await troops.getByLabel("Per order, row 1").inputValue() === "50", "and its per-order amount, with no stock though it was saved with one")
    const max = row => troops.getByRole("checkbox", { name: `Max, row ${row}` })
    assert(!await max(1).isChecked() && await troops.getByLabel("Per order, row 1").isEnabled(), "Max starts clear, with the number free to type in")
    assert(await form.getByLabel("Keep at least this many coins").inputValue().then(v => v.replace(/\D/g, "")) === "250000", "the coin floor shows what was stored")

    const items = async kinds => rpc(page, "catalog/gameItems", { kinds, locale: "en" })
    const orderable = [...await items(["troop"]), ...await items(["tool", "banner", "supportTool"])].filter(item => item.blocked.make === null)
    const units = require(`${process.env.GGE_DATA_DIR ?? process.env.HOME + "/.cache/gge-bot-verify/seed"}/items/units.json`)
    const ruby = orderable.filter(item => Number(units.find(u => Number(u.wodID) === item.id)?.costC2) > 0)
    assert(orderable.length > 300 && ruby.length === 0, `${orderable.length} items can be picked and none costs rubies`)

    await tools.getByRole("button", { name: "Add row" }).click()
    assert(await tools.getByLabel("Per order, row 1").inputValue() === "80" && await tools.getByLabel("Stock, row 1").inputValue() === "1000", "a new tool row starts at 1000 in stock and 80 per order, the most one order holds")
    const openList = ".ant-select-dropdown:not(.ant-select-dropdown-hidden)"
    await tools.getByLabel("Tool, row 1").click()
    await page.locator(`${openList} .ant-select-item-option`).first().waitFor()
    await page.keyboard.type("glory tower")
    assert(await page.locator(`${openList} .ant-select-item-option:not(.ant-select-item-option-disabled)`).count() > 0, "the tool picker offers the glory tower, which is built from components")
    await page.keyboard.press("Escape")
    await tools.getByLabel("Tool, row 1").click()
    await page.keyboard.type("iron ram")
    const ironRam = page.locator(`${openList} .ant-select-item-option-disabled`).first()
    assert((await ironRam.innerText()).includes("Costs rubies"), "the iron ram is listed greyed out because it costs rubies")
    await page.keyboard.press("Escape")
    await tools.getByLabel("Tool, row 1").click()
    await page.keyboard.type("#641")
    await page.locator(`${openList} .ant-select-item-option-disabled`).first().waitFor()
    const pointsAt = await tools.getByLabel("Tool, row 1").evaluate(el => { const id = el.getAttribute("aria-activedescendant"); return id === null || document.getElementById(id) !== null })
    assert(pointsAt, "with only a greyed item matching, the search box points at no missing option")
    await axe(page, "recruit tool picker matching only a greyed item")
    await page.keyboard.press("Enter")
    assert(!(await shown(tools, "Tool, row 1")).includes("#641"), "Enter on the greyed iron ram picks nothing")
    await page.keyboard.press("Escape")
    await tools.getByLabel("Tool, row 1").click()
    await page.keyboard.type("zzqx")
    await page.waitForTimeout(400)
    assert(await page.locator(`${openList} [role=listbox]`).count() === 0, "a search that matches nothing opens no empty list")
    await axe(page, "recruit tool picker matching nothing")
    await page.keyboard.press("Escape")
    await pick(tools, "Castle, row 1", "Ironhold Watch")
    await pick(tools, "Tool, row 1", "Battering ram", true)
    await tools.getByLabel("Stock, row 1").fill("300")
    await troops.getByRole("button", { name: "Add row" }).click()
    await pick(troops, "Castle, row 2", "Frostgate")
    await troops.getByLabel("Troop, row 2").click()
    await page.locator(`${openList} .ant-select-item-option`).first().waitFor()
    const troopCount = (await items(["troop"])).length
    const drawn = await page.locator(`${openList} .ant-select-item-option`).count()
    assert(drawn > 0 && drawn < 40 && troopCount > 300, `the troop picker draws only the rows in view: ${drawn} of ${troopCount} troops`)
    await axe(page, "recruit troop picker open, every troop listed")
    await page.keyboard.type("halberdier")
    const levels = await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").allInnerTexts()
    assert(levels.length > 1 && new Set(levels).size === levels.length, `the levels of one troop have names that tell them apart: ${levels.slice(0, 3).join(", ")}`)
    await page.keyboard.press("Escape")
    await troops.getByLabel("Troop, row 2").click()
    await page.keyboard.type("Knight of the Elite Guard")
    const eliteGuard = page.locator(`${openList} .ant-select-item-option-disabled`).first()
    assert((await eliteGuard.innerText()).includes("Not made in the barracks or workshops"), "the Knight of the Elite Guard, which no barracks level offers, is greyed out with the reason")
    await page.screenshot({ path: `${out}/83-recruit-tools-elite-guard-greyed.png` })
    await page.keyboard.press("Escape")
    await page.getByText("Troops the barracks can't make without rubies are shown greyed out", { exact: false }).waitFor()
    const supply = form.getByRole("checkbox", { name: "Bring in what my tools need from my other castles" })
    const reserve = form.getByLabel("Keep at least this much of each in a sending castle")
    assert(!await supply.isChecked() && (await reserve.inputValue()).replace(/\D/g, "") === "20000", "supplying the tools from other castles starts off, with a reserve of 20,000")
    await supply.click()
    await reserve.fill("35000")
    await page.waitForTimeout(500)
    await axe(page, "recruit and tools rows 1440")
    await page.screenshot({ path: `${out}/83-recruit-tools-1440.png`, fullPage: true })
    assert(await form.getByText("Fill in every column", { exact: false }).count() > 0, "an unfinished troop row is refused under its field")
    await troops.getByRole("button", { name: "Remove row 2" }).click()
    await max(1).click()
    assert(await troops.getByLabel("Per order, row 1").isDisabled() && await troops.getByLabel("Per order, row 1").inputValue() === "50", "Max switches the number off and keeps it")
    await page.screenshot({ path: `${out}/83-recruit-tools-max-1440.png`, fullPage: true })
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const saved = (await account()).plugins.recruitTools.options
    assert(require("node:util").isDeepStrictEqual(saved.troopTargets, [{ castle: { kingdom: 0, id: 1002 }, troop: 308, batch: 50, maxBatch: true }]), `the troop row is read back: ${JSON.stringify(saved.troopTargets)}`)
    assert(require("node:util").isDeepStrictEqual(saved.toolStockTargets, [{ castle: { kingdom: 0, id: 1002 }, tool: 611, stock: 300, batch: 80 }]), `the tool row is read back: ${JSON.stringify(saved.toolStockTargets)}`)
    assert(saved.supplyTools === true && saved.feedKeep === 35000, `the supply switch and its reserve are read back: ${saved.supplyTools}, ${saved.feedKeep}`)

    await open()
    assert(await max(1).isChecked() && await troops.getByLabel("Per order, row 1").isDisabled(), "after a reload Max is still ticked")
    await max(1).click()
    assert(await troops.getByLabel("Per order, row 1").isEnabled() && await troops.getByLabel("Per order, row 1").inputValue() === "50", "clearing Max brings the number back")
    await max(1).click()
    assert((await shown(tools, "Castle, row 1")).includes("Ironhold Watch") && /ram/i.test(await shown(tools, "Tool, row 1")) && await tools.getByLabel("Stock, row 1").inputValue() === "300", "after a reload the tool row shows what was saved")
    assert(await supply.isChecked() && (await reserve.inputValue()).replace(/\D/g, "") === "35000", "and so do the supply switch and its reserve")

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Recruit and tools page at 390")
    await axe(page, "recruit and tools rows 390")
    await page.screenshot({ path: `${out}/83-recruit-tools-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "account/setLocale", { locale: "ar" })
    await open()
    const ar = require("../../../../packages/bot-core/locales/ar.json")
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
    assert(await form.getByText(ar.batch, { exact: true }).first().isVisible() && await form.getByText(ar.troopTargets, { exact: true }).first().isVisible(), "in Arabic the per-order column and the troop table are translated")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Recruit and tools page in Arabic")
    await axe(page, "recruit and tools rows Arabic 1440")
    await page.screenshot({ path: `${out}/83-recruit-tools-ar-1440.png`, fullPage: true })

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    // Row 1's comboboxes are its castle, then its tool; the labels are in Arabic now.
    const arTool = tools.getByRole("combobox").nth(1)
    const onScreen = async (search, what) => {
        await arTool.scrollIntoViewIfNeeded()
        await arTool.click()
        await page.keyboard.type(search)
        const option = page.locator(`${openList} .ant-select-item-option`).first()
        await option.waitFor()
        await page.waitForTimeout(400)
        const list = await page.locator(openList).first().boundingBox()
        const row = await option.evaluate(el => ({ sw: el.scrollWidth, cw: el.clientWidth, text: el.innerText.replace(/\s+/g, " ").trim() }))
        assert(list.x >= 0 && list.x + list.width <= PHONE_VIEW.width + 0.5 && list.width >= 300 && row.sw <= row.cw + 1 && row.text.includes(search),
            `in Arabic at 390 the list shows ${what} in full on the screen: ${Math.round(list.width)}px from x=${Math.round(list.x)}, "${row.text}"`)
        return row.text
    }
    await onScreen("#256", "the glory tower")
    assert(await page.locator(openList).first().evaluate(el => getComputedStyle(el).direction) === "rtl", "in Arabic the list reads right to left")
    await axe(page, "recruit tool picker Arabic 390")
    await page.screenshot({ path: `${out}/83-recruit-tools-ar-390-list.png` })
    await page.keyboard.press("Escape")
    const greyed = await onScreen("#641", "the greyed iron ram")
    const arClient = require("../../../../packages/i18n/catalogs/ar/client.json")
    assert(greyed.includes(arClient["plugins.item.blocked.rubies"]), `the greyed iron ram says why in Arabic: "${greyed}"`)
    await axe(page, "recruit tool picker Arabic 390, greyed item")
    await page.screenshot({ path: `${out}/83-recruit-tools-ar-390-greyed.png` })
    await page.keyboard.press("Escape")
    await page.setViewportSize(WIDE_VIEW)
}

/**
 * The Wheel spin page: live, not a coming-soon page. Both wheels are on by default and the keep and daily limit fields
 * start at 0, a change saves and reads back through the API and after a reload, and axe runs at 1440, 390 and in Arabic.
 * The runner is off, so nothing spins.
 */
/** The Winnings tab of the Wheel spin page, on wins written as the runner writes them. */
async function driveWheelWinnings(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const openTab = async () => {
        await page.goto(`${CLIENT_URL}/m/wheel-spin?account=${ironhold.id}`)
        await page.getByRole("tab", { name: "Winnings" }).click()
    }
    await storeWheelPrizes({ accountName: "Ironhold", prizes: [] })
    await page.setViewportSize(WIDE_VIEW)
    await openTab()
    await page.getByText("Nothing yet.", { exact: false }).waitFor()
    assert(await page.locator(".gge-panel-foot").count() === 0, "the Winnings tab has no Save bar")

    await storeWheelPrizes({ accountName: "Ironhold", prizes: [
        { prize: "relic:102-7", kind: "relic", name: "Divine bastion (Relic weapon)", wins: 1, amount: 1 },
        { prize: "relic:65-4", kind: "relic", name: "Battle-scarred immortal (Relic hero)", wins: 2, amount: 2 },
        { prize: "relicGem:31-7", kind: "relic", name: "Relic gem", wins: 1, amount: 1 },
        { prize: "equipment:2019", kind: "equipment", name: "Elephant idol", wins: 1, amount: 1 },
        { prize: "buildItem:717", kind: "buildItem", name: "Food storage build item (level 32)", wins: 4, amount: 4 },
        { prize: "buildItem:1008", kind: "buildItem", name: "Carnival mill (level 4)", wins: 2, amount: 2 },
        { prize: "box:21", kind: "box", name: "Common granite mystery box", wins: 9, amount: 22 },
        { prize: "box:24", kind: "box", name: "Legendary granite mystery box", wins: 1, amount: 1 },
        { prize: "amount:C2", kind: "currency", name: "Rubies", wins: 3, amount: 1250000 },
        { prize: "currency:STP", kind: "currency", name: "Sceat", wins: 12, amount: 640, daysAgo: 10 },
        { prize: "currency:LT", kind: "currency", name: "Construction token", wins: 7, amount: 900 },
        { prize: "building:3143", kind: "building", name: "Wrath of the nomads", wins: 1, amount: 1 },
        { prize: "building:3144", kind: "building", name: "Wrath of the nomads", wins: 1, amount: 1 },
        { prize: "other:ZZ", kind: "other", name: "ZZ", wins: 1, amount: 5 },
        { prize: "unit:216", kind: "unit", name: "Deathly horror", wins: 2, amount: 3000, wheel: "classic", tickets: 60 },
    ] })
    await openTab()
    const tile = name => page.locator(".gge-win", { hasText: name })
    await tile("Rubies").waitFor()
    assert((await tile("Rubies").textContent()).includes("×1,250,000"), "a prize shows its total")
    assert(await tile("Wrath of the nomads").count() === 1 && (await tile("Wrath of the nomads").textContent()).includes("×2"), "two ids of one decoration are one tile")
    await page.locator(".gge-win img").last().scrollIntoViewIfNeeded()
    await page.waitForFunction(() => [...document.querySelectorAll(".gge-win img")].every(img => img.complete))
    const drawn = await page.locator(".gge-win img").evaluateAll(all => all.filter(img => img.naturalWidth > 0 && /store-art|item-icons/.test(img.src)).length)
    assert(drawn === 13, `every known prize has the game's picture, and the unknown one a stand-in: ${drawn}`)
    await axe(page, "wheel winnings 1440")
    await page.screenshot({ path: `${out}/84-wheel-winnings-1440.png`, fullPage: true })

    await page.getByText("7 days", { exact: true }).click()
    await tile("Sceat").waitFor({ state: "detached" })
    assert(await tile("Rubies").count() === 1, "7 days leaves out a win of 10 days ago")
    await page.locator(".gge-win-filters").getByText("Wheel of Fortune", { exact: true }).click()
    await tile("Rubies").waitFor({ state: "detached" })
    assert(await page.locator(".gge-win").count() === 1 && (await page.locator(".gge-win-figures").textContent()).includes("60"), "one wheel shows its own prizes and tickets")

    await page.setViewportSize(PHONE_VIEW)
    await openTab()
    await tile("Rubies").waitFor()
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Winnings tab at 390")
    const fortune = await page.locator(".gge-win-filters .ant-segmented-item", { hasText: "Wheel of Fortune" }).boundingBox()
    assert(fortune.x >= 0 && fortune.x + fortune.width <= PHONE_VIEW.width - 16, "both wheels can be picked at 390 without scrolling sideways")
    await axe(page, "wheel winnings 390")
    await page.screenshot({ path: `${out}/84-wheel-winnings-390.png`, fullPage: true })
    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.goto(`${CLIENT_URL}/m/wheel-spin?account=${ironhold.id}&view=winnings`)
    await tile("Rubies").waitFor()
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Winnings tab in Arabic at 390")
    await page.screenshot({ path: `${out}/84-wheel-winnings-ar-390.png`, fullPage: true })
    await rpc(page, "account/setLocale", { locale: null })

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/m/wheel-spin?account=${ironhold.id}`)
    const keep = page.locator(".ant-form-item", { has: page.getByText("Tickets to keep", { exact: true }) }).getByRole("spinbutton")
    await keep.fill("7")
    await keep.blur()
    await page.getByRole("tab", { name: "Winnings" }).click()
    assert(await page.locator(DIRTY_FOOTER).count() === 1, "unsaved settings keep their Save bar on the Winnings tab")
    await page.getByRole("tab", { name: "Settings", exact: true }).last().click()
    assert(await keep.inputValue() === "7", "an unsaved setting is still there after a look at the winnings")
    await storeWheelPrizes({ accountName: "Ironhold", prizes: [] })
}

async function driveUxWheel(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    await storePluginSettings({ accountName: "Ironhold", plugin: "wheelSpin", enabled: true, options: {} })
    const form = page.locator(".gge-panel")
    const field = label => form.locator(".ant-form-item", { has: page.getByText(label, { exact: true }) })
    const open = async () => {
        await page.goto(`${CLIENT_URL}/m/wheel-spin?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await page.waitForTimeout(300)
    }

    await page.setViewportSize(WIDE_VIEW)
    await open()
    assert(await page.getByText("Coming soon", { exact: true }).count() === 0, "the Wheel spin page is live, not coming soon")
    assert(!(await form.getByRole("checkbox", { name: "Spin the Wheel of Fortune" }).isChecked()) && await form.getByRole("checkbox", { name: "Spin the Wheel of Unimaginable Affluence" }).isChecked(), "only the captured wheel is on by default; the classic wheel waits for a capture")
    assert(await field("Tickets to keep").getByRole("spinbutton").inputValue() === "0" && await field("Most spins a day (0 for no limit)").getByRole("spinbutton").inputValue() === "0", "keeping tickets and the daily limit start at 0")
    const useTickets = field("Tickets to use in each wheel event (0 for no limit)").getByRole("spinbutton")
    assert(await useTickets.inputValue() === "0", "the tickets to use in each event start at 0, no limit")
    assert(await form.getByText("never buys a jackpot", { exact: false }).first().isVisible(), "the help says the bot never buys a jackpot")
    assert(await page.locator(DIRTY_FOOTER).count() === 0, "opening the page changes nothing by itself")
    await form.getByRole("checkbox", { name: "Spin the Wheel of Fortune" }).check()
    await useTickets.fill("300")
    await field("Tickets to keep").getByRole("spinbutton").fill("5")
    await field("Most spins a day (0 for no limit)").getByRole("spinbutton").fill("40")
    await field("Most spins a day (0 for no limit)").getByRole("spinbutton").blur()
    await axe(page, "wheel spin 1440")
    await page.screenshot({ path: `${out}/83-ux-wheel-1440.png`, fullPage: true })
    await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
    await page.getByText("Ironhold saved").first().waitFor()
    const saved = (await account()).plugins.wheelSpin
    assert(saved.enabled && saved.options.wheelClassic === true && saved.options.wheelMaxTickets === 300 && saved.options.wheelKeepTickets === 5 && saved.options.wheelMaxPerDay === 40, `the API holds the classic wheel on, 300 to use, 5 kept and 40 a day: ${JSON.stringify(saved.options)}`)
    await open()
    assert(await form.getByRole("checkbox", { name: "Spin the Wheel of Fortune" }).isChecked() && await useTickets.inputValue() === "300" && await field("Tickets to keep").getByRole("spinbutton").inputValue() === "5", "after a reload the saved values show")

    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(400)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Wheel spin page at 390")
    await axe(page, "wheel spin 390")
    await page.screenshot({ path: `${out}/83-ux-wheel-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)

    await rpc(page, "account/setLocale", { locale: "ar" })
    await open()
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Wheel spin page in Arabic")
    await axe(page, "wheel spin Arabic 1440")
    await page.screenshot({ path: `${out}/83-ux-wheel-ar-1440.png`, fullPage: true })
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
}

/**
 * The narrowing and the words: no Setup checks and no Simple/Advanced toggle on a module panel, wolves instead of dogs, clicks
 * instead of tiles (Feather beyond and the search radius), the preset count and the disabled New button at the limit, and a
 * sidebar that keeps its scroll position across a group toggle, a module, and a move to another page.
 */
async function driveUxNarrow(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    const clearPresets = async () => { for (const preset of await rpc(page, "virtualPresets/list")) await rpc(page, "virtualPresets/remove", { id: preset.id }) }
    await clearPresets()
    await storePluginSettings({ accountName: "Ironhold", plugin: "attackBarronsGreatEmpire", enabled: true, options: { horse: 3 } })

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`)
    const green = page.locator("section.gge-kingdom").first()
    await green.waitFor()
    await openOptionCards(page)
    await page.waitForTimeout(300)
    assert(await page.getByText("Setup checks").count() === 0 && await page.getByRole("complementary", { name: "Setup checks" }).count() === 0, "a module page has no Setup checks panel")
    assert(await page.locator(".gge-panel-head .ant-segmented").count() === 0, "a module panel has no Simple and Advanced toggle")
    assert(await green.getByRole("checkbox", { name: "Send wolves only" }).isVisible(), "the Towers option says Send wolves only")
    assert(await green.getByText("Sends only wolves. Other troops stay home.").isVisible(), "its help says wolves too")
    assert(await page.getByText(/\bdogs?\b/i).count() === 0, "no dogs anywhere on the page")
    assert(await green.getByText("Feather beyond", { exact: true }).isVisible(), "By distance shows Feather beyond")
    assert(await green.getByText("clicks", { exact: true }).count() >= 2, "Feather beyond and the search radius count in clicks")
    assert(await green.getByText("in clicks.", { exact: false }).count() === 1, "the search radius help says clicks")
    assert(await page.getByText(/\btiles?\b/i).count() === 0, "no tiles anywhere on the page")
    await axe(page, "towers narrowed 1440")
    await page.screenshot({ path: `${out}/80-ux-narrow-towers-1440.png`, fullPage: true })
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    await axe(page, "towers narrowed 390")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Towers at 390")
    await page.screenshot({ path: `${out}/80-ux-narrow-towers-390.png`, fullPage: true })
    await page.setViewportSize(WIDE_VIEW)
    await rpc(page, "account/setLocale", { locale: "ar" })
    await page.reload()
    await green.waitFor()
    await page.waitForTimeout(300)
    assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the page is right to left")
    assert(await green.getByText("ذئاب", { exact: false }).count() >= 2 && await green.getByText("نقرات", { exact: false }).count() >= 2, "in Arabic the wolf and click words show")
    assert(await green.getByText(/كلاب|مربعات/).count() === 0, "in Arabic neither the dog nor the tile word is left")
    await axe(page, "towers narrowed Arabic 1440")
    await page.screenshot({ path: `${out}/80-ux-narrow-towers-ar-1440.png` })
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })

    await page.goto(`${CLIENT_URL}/m/virtual-presets?account=${ironhold.id}`)
    const count = page.getByTestId("preset-count")
    await count.waitFor()
    const newButton = page.getByRole("button", { name: "New preset" })
    assert(await count.innerText() === "0 of 30 presets" && await newButton.isEnabled(), "an empty account reads 0 of 30 presets with New enabled")
    const plan = { kind: "manual", waves: Array.from({ length: 4 }, () => ({ kind: "preset", preset: 0 })), ast: [null, null, null], rw: Array(8).fill(null) }
    for (let n = 1; n <= 30; n++) { const made = await rpc(page, "virtualPresets/create", { name: `Seed ${n}`, plan }); if (!made?.id) throw new Error("FAILED: seeding preset " + n + ": " + JSON.stringify(made)) }
    await page.reload()
    await count.waitFor()
    assert(await count.innerText() === "30 of 30 presets", `thirty presets read 30 of 30 presets (${await count.innerText()})`)
    assert(await newButton.isDisabled(), "New is disabled at the limit")
    const reason = page.getByText("You keep up to 30 virtual presets across all your accounts.")
    assert(await reason.isVisible() && await newButton.getAttribute("aria-describedby") === await reason.getAttribute("id"), "the reason shows beside New and is tied to the button")
    const refused = await rpc(page, "virtualPresets/create", { name: "One too many", plan })
    assert((refused?.data?.code ?? refused?.code) !== undefined && (await rpc(page, "virtualPresets/list")).length === 30, "the API refuses a thirty-first preset too")
    await axe(page, "virtual presets at the limit 1440")
    await page.screenshot({ path: `${out}/81-ux-narrow-presets-limit-1440.png` })
    const [last] = await rpc(page, "virtualPresets/list")
    await rpc(page, "virtualPresets/remove", { id: last.id })
    await page.reload()
    await count.waitFor()
    assert(await count.innerText() === "29 of 30 presets" && await newButton.isEnabled() && await reason.count() === 0, "removing one reads 29 of 30 presets, with New enabled and the reason gone")
    await page.setViewportSize(PHONE_VIEW)
    await page.waitForTimeout(300)
    await axe(page, "virtual presets count 390")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on Virtual presets at 390")
    await page.screenshot({ path: `${out}/81-ux-narrow-presets-390.png` })
    await page.setViewportSize(WIDE_VIEW)
    await clearPresets()

    await page.setViewportSize({ width: 1440, height: 520 })
    await page.goto(`${CLIENT_URL}/m/khan?account=${ironhold.id}`)
    await page.locator(".gge-panel-foot").waitFor()
    const nav = page.getByRole("navigation", { name: "Modules" })
    const box = nav.evaluate.bind(nav)
    const current = () => nav.locator("[aria-current=page]").innerText()
    const inView = () => box(el => { const link = el.querySelector("[aria-current=page]").getBoundingClientRect(), room = el.getBoundingClientRect(); return link.top >= room.top && link.bottom <= room.bottom })
    assert(await current() === "Offense" && await inView(), "on a module page its group's link is the current one and is in view at 520 px tall")
    await box(el => { el.dataset.kept = "yes" })
    const kept = () => box(el => el.dataset.kept === "yes")
    await nav.locator(`a[href="/a/${ironhold.id}/live"]`).evaluate(link => link.click())
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/live`)
    await page.waitForFunction(label => document.querySelector("nav[aria-label=Modules] [aria-current=page]")?.textContent.trim() === label, "Live view", { timeout: 20_000 })
    await page.waitForTimeout(400)
    assert(await kept() && await current() === "Live view" && await inView(), "moving to Live view keeps the same sidebar and marks Live view")
    await nav.locator(`a[href="/a/${ironhold.id}/logs"]`).evaluate(link => link.click())
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/logs`)
    await page.waitForFunction(label => document.querySelector("nav[aria-label=Modules] [aria-current=page]")?.textContent.trim() === label, "Logs", { timeout: 20_000 })
    await page.waitForTimeout(400)
    assert(await kept() && await current() === "Logs" && await inView(), "moving to the Logs page keeps the same sidebar, brings Logs into view and marks it")
    await page.screenshot({ path: `${out}/82-ux-narrow-sidebar-kept-1440.png` })
    await axe(page, "sidebar kept its place 1440")
    await page.setViewportSize(WIDE_VIEW)
}

/** Start and Stop on a module page: the button turns to Stop, the Overview row agrees after a reload, Stop works, and the cases with no button. */
async function driveUxStartStop(page, browser) {
    const find = async name => (await rpc(page, "accounts/list")).find(a => a.name === name)
    const ironhold = await find("Ironhold")
    await rpc(page, "account/setLocale", { locale: null })
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "stopped" })
    const start = page.getByRole("button", { name: "Start the bot" }), stop = page.getByRole("button", { name: "Stop the bot" })
    const row = page.getByRole("article", { name: "Ironhold", exact: true })

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`)
    await start.waitFor()
    assert(await stop.count() === 0 && await page.locator(".ant-card-extra .ant-tag").count() === 0, "a stopped account's page offers Start the bot, with no status tag")
    await page.screenshot({ path: `${out}/90-ux-startstop-stopped-1440.png` })
    await start.click()
    await stop.waitFor()
    assert((await find("Ironhold")).desiredState === "running", "Start the bot on a module page starts the account through the API")
    assert(await page.getByText("Starting", { exact: true }).count() === 0, "the seeded status says running, so the page shows Stop the bot and no Starting tag")
    await axe(page, "module page running 1440")
    await page.screenshot({ path: `${out}/90-ux-startstop-running-1440.png` })

    await page.reload()
    await stop.waitFor()
    assert(await stop.isVisible(), "after a reload the module page still offers Stop the bot")
    await page.goto(CLIENT_URL)
    await row.waitFor()
    assert(await row.getByRole("button", { name: /Stop$/ }).isVisible() && await row.getByRole("button", { name: "Start Ironhold" }).count() === 0, "the Overview row agrees: it offers Stop")
    await page.screenshot({ path: `${out}/91-ux-startstop-overview-running-1440.png` })

    await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`)
    await stop.click()
    await start.waitFor()
    assert((await find("Ironhold")).desiredState === "stopped" && await page.getByText("Starting", { exact: true }).count() === 0, "Stop the bot on a module page stops the account")
    await page.goto(CLIENT_URL)
    await row.getByRole("button", { name: "Start Ironhold" }).waitFor()
    assert(await row.getByRole("button", { name: /Stop$/ }).count() === 0, "the Overview row agrees: it offers Start and no Stop")

    await page.setViewportSize(PHONE_VIEW)
    await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`)
    await start.waitFor()
    await start.click()
    await stop.waitFor()
    await page.waitForTimeout(300)
    await axe(page, "module page running 390")
    assert(await overflowOf(page) <= 0, "no horizontal overflow on a module page with the button at 390")
    await page.screenshot({ path: `${out}/92-ux-startstop-running-390.png` })
    try {
        await rpc(page, "account/setLocale", { locale: "ar" })
        await page.setViewportSize(WIDE_VIEW)
        await page.reload()
        await page.getByRole("button", { name: "شغّل البوت" }).or(page.getByRole("button", { name: "أوقف البوت" })).waitFor()
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl" && await page.getByRole("button", { name: "أوقف البوت" }).isVisible(), "in Arabic the button reads أوقف البوت, right to left")
        await axe(page, "module page running Arabic 1440")
        await page.screenshot({ path: `${out}/93-ux-startstop-running-ar-1440.png` })
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
    }
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "stopped" })

    const brightwater = await find("Brightwater")
    await page.goto(`${CLIENT_URL}/m/towers?account=${brightwater.id}`)
    await page.getByText(/^Over your plan limit\./).waitFor()
    assert(await start.count() === 0 && await stop.count() === 0, "an account the plan doesn't cover shows the plan reason and no button")
    await page.screenshot({ path: `${out}/94-ux-startstop-over-plan-1440.png` })
    await axe(page, "module page over plan 1440")

    const fresh = await verifiedPlayer("startstop")
    const empty = await browser.newPage({ viewport: WIDE_VIEW })
    try {
        await empty.context().addCookies([asCookie(fresh.cookie, CLIENT_URL)])
        await empty.goto(`${CLIENT_URL}/m/towers`)
        await empty.getByText(/You have no accounts yet/).waitFor()
        assert(await empty.getByRole("button", { name: "Start the bot" }).isDisabled(), "with no account the Start button is disabled")
        await empty.getByRole("button", { name: "Start the bot" }).hover({ force: true })
        const why = await empty.getByText("Add an account to start its bot.").waitFor().then(() => true, () => false)
        assert(why, "and it says why: add an account to start its bot")
        await axe(empty, "module page with no account 1440")
        await empty.screenshot({ path: `${out}/95-ux-startstop-no-account-1440.png` })
    } finally {
        await empty.close()
        await clientCall("account/deleteMe", { password: "a-strong-password", confirmUsername: fresh.name }, fresh.cookie)
    }
}

/** Account settings moved out of the sidebar into a cog on each Overview row and a tab of the account's side panel. */
/**
 * The gge-tracker.com consent on the Account settings tab: two checkboxes, both off, the name box shown only under a
 * ticked first box, help text that names what is sent, and both saved through the API. Puts Ironhold's consent back.
 */
async function driveGgeTracker(page) {
    const find = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await find()
    const original = ironhold.plugins.ggeTracker ?? { enabled: true, options: {} }
    const drawer = page.getByRole("dialog")
    const row = page.getByRole("article", { name: "Ironhold", exact: true })
    const card = drawer.locator(".ant-card").filter({ has: page.locator(".ant-card-head-title", { hasText: "gge-tracker.com" }) })
    const timetables = card.getByRole("checkbox", { name: "Use gge-tracker.com timetables" })
    const playerName = card.getByRole("checkbox", { name: "Include my player name" })
    const saveBar = page.locator(".gge-savebar")
    const stored = async () => (await find()).plugins.ggeTracker?.options ?? {}
    const save = async () => {
        await saveBar.getByRole("button", { name: "Save" }).click()
        await saveBar.waitFor({ state: "detached" })
    }
    const open = async () => {
        await page.goto(CLIENT_URL)
        await row.getByRole("button", { name: "Account settings for Ironhold" }).click()
        await timetables.waitFor()
    }
    try {
        await storePluginSettings({ accountName: "Ironhold", plugin: "ggeTracker", enabled: true, options: {} })
        await page.setViewportSize(WIDE_VIEW)
        await open()
        assert(!await timetables.isChecked(), "Use gge-tracker.com timetables starts off")
        assert(!await playerName.isVisible(), "Include my player name is hidden while the first box is off")
        const help = await card.innerText()
        assert(help.includes("for example IN1") && help.includes("never sent"), `the help text names what is sent and says stats are never sent: ${help}`)
        await axe(page, "gge-tracker consent off 1440")
        await page.screenshot({ path: `${out}/99-gge-tracker-off-1440.png` })

        await timetables.check()
        await playerName.waitFor()
        assert(!await playerName.isChecked(), "Include my player name shows under the ticked first box, and is off")
        assert((await card.innerText()).includes("Also sends your player name"), "the second box's help says it sends the player name")
        await save()
        let options = await stored()
        assert(options.useTimetables === true && options.includePlayerName !== true, `ticking the first box saves it alone: ${JSON.stringify(options)}`)

        await playerName.check()
        await axe(page, "gge-tracker consent on 1440")
        await page.screenshot({ path: `${out}/99-gge-tracker-on-1440.png` })
        await save()
        options = await stored()
        assert(options.useTimetables === true && options.includePlayerName === true, `ticking the second box saves it: ${JSON.stringify(options)}`)

        await page.setViewportSize(PHONE_VIEW)
        await open()
        assert(await timetables.isChecked() && await playerName.isChecked(), "after a reload both boxes are still ticked")
        await card.scrollIntoViewIfNeeded()
        await axe(page, "gge-tracker consent 390")
        assert(await overflowOf(page) <= 0, "no horizontal overflow on the tab at 390")
        await page.screenshot({ path: `${out}/99-gge-tracker-390.png` })

        await timetables.uncheck()
        assert(!await playerName.isVisible(), "unticking the first box hides the second")
        await save()
        options = await stored()
        assert(options.useTimetables !== true, `unticking saves the consent off: ${JSON.stringify(options)}`)
    } finally {
        await page.setViewportSize(WIDE_VIEW)
        await storePluginSettings({ accountName: "Ironhold", plugin: "ggeTracker", enabled: original.enabled, options: original.options })
    }
}

async function driveUxAccountSettings(page) {
    const find = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await find()
    const original = Object.fromEntries(["attack", "skips", "shutoffTimer"].map(key => [key, ironhold.plugins[key] ?? { enabled: false, options: {} }]))
    const drawer = page.getByRole("dialog")
    const row = page.getByRole("article", { name: "Ironhold", exact: true })
    const tabName = () => drawer.getByRole("tab", { selected: true }).innerText()
    const cog = row.getByRole("button", { name: "Account settings for Ironhold" })
    const limit = () => drawer.getByLabel("Daily attack limit", { exact: true })
    const saveBar = page.locator(".gge-savebar")
    const stored = async key => (await find()).plugins[key]
    // A panel opened from the address can still count its first load as an edit, so the guard may ask once.
    const closePanel = async () => {
        await drawer.getByRole("button", { name: "Close", exact: true }).first().click()
        await page.locator(".ant-modal-confirm-title", { hasText: "Discard your changes?" }).waitFor({ timeout: 1500 }).then(() => page.getByRole("button", { name: "Discard" }).click(), () => {})
        await drawerClosed(page)
    }
    const reopen = async () => {
        await page.goto(CLIENT_URL)
        await cog.click()
        await limit().waitFor()
    }
    try {
        await rpc(page, "account/setLocale", { locale: null })
        await page.setViewportSize(WIDE_VIEW)
        await page.goto(CLIENT_URL)
        await row.waitFor()
        const nav = page.getByRole("navigation", { name: "Modules" })
        assert(await nav.getByRole("link", { name: /Account settings/ }).count() === 0, "the sidebar no longer has an Account settings module")
        assert(await page.goto(`${CLIENT_URL}/m/towers?account=${ironhold.id}`).then(() => true) && await page.getByRole("link", { name: "Change it in Account settings" }).getAttribute("href") === `/a/${ironhold.id}/settings`, "Towers' All kingdoms card links to the account's Account settings tab")
        await page.getByRole("link", { name: "Change it in Account settings" }).click()
        await limit().waitFor()
        assert(await tabName() === "Account settings" && new URL(page.url()).search === "", "that link opens the side panel on Account settings and takes the address parameters off")
        await page.keyboard.press("Escape")
        await drawerClosed(page)

        await page.goto(CLIENT_URL)
        await row.waitFor()
        await cog.click()
        await limit().waitFor()
        assert(await tabName() === "Account settings", "the cog on an Overview row opens the side panel on Account settings")
        assert(await page.locator("form form").count() === 0, "the tab's forms are not nested in the panel's form")
        const names = await drawer.locator(".gge-account-settings .ant-card-head-title").allInnerTexts()
        assert(["Attack", "Time skips", "Shutoff timer"].every((name, i) => names[i] === name), `it holds Attack, Time skips and Shutoff timer: ${names}`)
        await axe(page, "account settings tab 1440")
        await page.screenshot({ path: `${out}/96-ux-account-settings-1440.png` })

        const before = await limit().inputValue()
        const next = before === "3300" ? "3200" : "3300"
        await limit().fill(next)
        await drawer.getByLabel("Seconds between attacks", { exact: true }).fill("5")
        await saveBar.waitFor()
        await axe(page, "account settings tab unsaved 1440")
        await page.screenshot({ path: `${out}/96-ux-account-settings-unsaved-1440.png` })
        await page.getByRole("button", { name: "Close" }).first().click()
        await page.locator(".ant-modal-confirm-title", { hasText: "Discard your changes?" }).waitFor()
        await page.getByRole("button", { name: "Keep editing" }).click()
        assert(await limit().inputValue() === next, "closing the panel with an unsaved change asks first, and Keep editing keeps it")
        await saveBar.getByRole("button", { name: "Save" }).click()
        await saveBar.waitFor({ state: "detached" })
        const attack = await stored("attack")
        assert(attack.options.attackLimit === next && attack.options.attackDelaySeconds === "5", `Save stores the options through the API: ${JSON.stringify(attack.options)}`)

        await drawer.getByRole("tab", { name: "Settings", exact: true }).click()
        await drawer.getByRole("button", { name: "Save changes" }).click()
        await drawerClosed(page)
        assert((await stored("attack")).options.attackLimit === next, "saving the connection tab afterwards does not put the old Account settings back")

        await page.reload()
        await cog.click()
        await limit().waitFor()
        assert(await limit().inputValue() === next && await drawer.getByLabel("Seconds between attacks", { exact: true }).inputValue() === "5", "after a reload the saved values are in the tab")

        const shutoff = drawer.getByRole("switch", { name: "Enable Shutoff timer" })
        await shutoff.setChecked(!(await shutoff.isChecked()))
        const wasOn = await shutoff.isChecked()
        await drawer.getByLabel("Hours until the bot stops", { exact: true }).fill("3")
        await saveBar.getByRole("button", { name: "Save" }).click()
        await saveBar.waitFor({ state: "detached" })
        const timer = await stored("shutoffTimer")
        assert(timer.enabled === wasOn && timer.options.hours === "3", `the Shutoff timer's switch and hours save: ${JSON.stringify(timer)}`)

        await drawer.getByLabel("Daily attack limit", { exact: true }).fill("2900")
        await page.getByRole("button", { name: "Discard changes" }).click()
        assert(await limit().inputValue() === next, "Discard changes puts the saved value back")
        await page.keyboard.press("Escape")
        await drawerClosed(page)

        for (const link of [`/m/account-settings?account=${ironhold.id}`, `/?account=${ironhold.id}&plugin=attack`, `/?account=${ironhold.id}&plugin=skips`]) {
            await page.goto(CLIENT_URL + link)
            await limit().waitFor()
            assert(await tabName() === "Account settings" && new URL(page.url()).pathname === "/" && new URL(page.url()).search === "", `the old link ${link.replace(ironhold.id, "<id>")} lands on the panel's Account settings tab`)
            await closePanel()
        }
        await page.goto(`${CLIENT_URL}/?account=${ironhold.id}`)
        await drawer.getByRole("tab", { name: "Overview", selected: true }).waitFor()
        assert(true, "the Edit button's plain /?account= link still opens on Overview")
        await closePanel()

        await page.setViewportSize(PHONE_VIEW)
        await reopen()
        assert(await tabName() === "Account settings", "at 390 the cog opens the same tab")
        await limit().fill("2800")
        await saveBar.waitFor()
        await axe(page, "account settings tab 390")
        assert(await overflowOf(page) <= 0, "no horizontal overflow on the tab at 390")
        await page.screenshot({ path: `${out}/97-ux-account-settings-390.png` })
        await page.getByRole("button", { name: "Discard changes" }).click()

        await rpc(page, "account/setLocale", { locale: "ar" })
        await page.setViewportSize(WIDE_VIEW)
        await page.reload()
        await page.getByRole("button", { name: "إعدادات الحساب Ironhold" }).click()
        await drawer.getByRole("tab", { selected: true }).filter({ hasText: "إعدادات الحساب" }).waitFor()
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the tab reads إعدادات الحساب, right to left")
        await axe(page, "account settings tab Arabic 1440")
        await page.screenshot({ path: `${out}/98-ux-account-settings-ar-1440.png` })
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
        for (const [plugin, { enabled, options }] of Object.entries(original))
            await storePluginSettings({ accountName: "Ironhold", plugin, enabled, options })
    }
    const back = await find()
    assert(JSON.stringify(back.plugins.attack ?? null) === JSON.stringify(original.attack) || !ironhold.plugins.attack, "Ironhold's account settings are back as they were")
}

/**
 * The commander map on the Account settings tab: each commander goes to one plugin or one shared group, by range or by
 * its tile, with a clear-all. A module's own commander picker says when the map is read in its place.
 */
async function driveUxCommanderMap(page) {
    const find = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await find()
    const original = ironhold.plugins.commander ?? { enabled: true, options: {} }
    const storm = ironhold.plugins.attackStormForts ?? { enabled: false, options: {} }
    const drawer = page.getByRole("dialog")
    const map = drawer.locator("[data-commander-map]")
    const sendsNothing = key => ownerRow(key).getByText("On with no commanders, so it sends nothing").count()
    const saveBar = page.locator(".gge-savebar")
    const stored = async () => (await find()).plugins.commander?.options.commanderMap ?? []
    const tile = n => map.getByRole("button", { name: new RegExp(`^Commander ${n}:`) })
    const assigned = () => map.locator("[data-assigned]").innerText()
    const ownerRow = key => map.locator(`[data-owner="${key}"]`)
    const open = async () => {
        await page.goto(`${CLIENT_URL}/?account=${ironhold.id}&tab=account-settings`)
        await map.waitFor()
    }
    const give = async (owner, from, to) => {
        await selectOption(page, map.getByRole("combobox", { name: "Assign to", exact: true }), "Assign to", owner)
        await map.getByLabel("From", { exact: true }).fill(String(from))
        await map.getByLabel("To", { exact: true }).fill(String(to))
        await map.getByRole("button", { name: "Apply", exact: true }).click()
    }
    try {
        await storePluginSettings({ accountName: "Ironhold", plugin: "commander", enabled: true, options: {} })
        await storePluginSettings({ accountName: "Ironhold", plugin: "attackStormForts", enabled: true, options: storm.options })
        await storePluginSettings({ accountName: "Ironhold", plugin: "attackNomads", enabled: true, options: ironhold.plugins.attackNomads?.options ?? {} })
        await rpc(page, "account/setLocale", { locale: null })
        await page.setViewportSize(WIDE_VIEW)
        await open()
        const names = await drawer.locator(".gge-account-settings .ant-card-head-title").allInnerTexts()
        assert(names.includes("Commanders"), `the Account settings tab has a Commanders card: ${names}`)
        assert(await assigned() === "Assigned: 0 of 50" && await map.getByRole("button", { name: "Clear", exact: true }).isDisabled(), "with no map nothing is assigned and Clear is off")
        assert(await map.locator(".gge-commander-tile").count() === 50, "it has a tile for each of the 50 commanders")
        assert(await map.locator("img").count() === 0, "the card shows no pictures")
        assert(await sendsNothing("attackStormForts") === 0, "with no map no plugin is marked as sending nothing")

        await give("Attack Khan", 1, 4)
        assert(await assigned() === "Assigned: 4 of 50" && await tile(4).getAttribute("aria-label") === "Commander 4: Attack Khan" && await tile(5).getAttribute("aria-label") === "Commander 5: not assigned",
            "a range of 1 to 4 goes to Attack Khan")
        await give("Khan and Nomads (shared)", 4, 6)
        assert(await tile(4).getAttribute("aria-label") === "Commander 4: Khan and Nomads (shared)", "a second range takes commander 4 for the shared group, so it has one owner")
        await tile(19).click()
        assert(await tile(19).getAttribute("aria-label") === "Commander 19: Khan and Nomads (shared)" && await tile(19).getAttribute("aria-pressed") === "true", "a click on a tile gives that commander to the picked owner")
        await tile(19).focus()
        await page.keyboard.press("Space")
        assert(await tile(19).getAttribute("aria-label") === "Commander 19: not assigned", "Space on the tile takes it away again")
        await tile(19).click()
        assert(await tile(18).getAttribute("data-beyond") === null && await tile(19).getAttribute("data-beyond") === "" && await map.getByText("You have 18 commanders").count() === 1,
            "commanders past Ironhold's 18 are dimmed, with the line that the bot skips them")
        assert((await ownerRow("attackKhan").innerText()).replace(/\s+/g, " ").includes("1-3") && (await ownerRow("commanderBucketKhanNomads").innerText()).replace(/\s+/g, " ").includes("4-6, 19"),
            "the owners list shows each owner's commanders as ranges")
        assert(await sendsNothing("attackStormForts") === 1, "Attack Storm Fortresses is on with no commanders, and its row says it sends nothing")
        assert(await sendsNothing("attackNomads") === 0, "Attack Nomads is on with none of its own, but its shared group has some, so it is not marked")
        await saveBar.waitFor()
        await axe(page, "commander map 1440")
        await page.screenshot({ path: `${out}/99-ux-commander-map-1440.png`, fullPage: true })
        await map.scrollIntoViewIfNeeded()
        await page.screenshot({ path: `${out}/99-ux-commander-map-card-1440.png` })

        await saveBar.getByRole("button", { name: "Save" }).click()
        await saveBar.waitFor({ state: "detached" })
        const want = ["attackKhan", "attackKhan", "attackKhan", "commanderBucketKhanNomads", "commanderBucketKhanNomads", "commanderBucketKhanNomads", ...Array(12).fill(""), "commanderBucketKhanNomads"]
        assert(JSON.stringify(await stored()) === JSON.stringify(want), `Save stores the owner of each commander through the API: ${JSON.stringify(await stored())}`)

        await drawer.getByRole("tab", { name: "Settings", exact: true }).click()
        await drawer.getByRole("button", { name: "Save changes" }).click()
        await drawerClosed(page)
        assert(JSON.stringify(await stored()) === JSON.stringify(want), "saving the connection tab afterwards keeps the map")

        await page.goto(`${CLIENT_URL}/m/khan?account=${ironhold.id}`)
        const notice = page.locator("[data-commander-mapped]")
        await notice.waitFor()
        assert((await notice.innerText()).includes("This account has a commander map") && await notice.getByRole("link", { name: "Open the commander map" }).getAttribute("href") === `/a/${ironhold.id}/settings`,
            "Khan's own commander picker says the map is read in its place, with a link to it")
        await axe(page, "khan page with a commander map 1440")
        await page.screenshot({ path: `${out}/99-ux-commander-map-khan-notice-1440.png` })
        await notice.getByRole("link", { name: "Open the commander map" }).click()
        await map.waitFor()
        assert(await assigned() === "Assigned: 7 of 50" && await tile(2).getAttribute("aria-label") === "Commander 2: Attack Khan", "the link opens the map, which shows what was saved")

        await page.setViewportSize(PHONE_VIEW)
        await open()
        await map.scrollIntoViewIfNeeded()
        await axe(page, "commander map 390")
        assert(await overflowOf(page) <= 0, "no horizontal overflow on the map at 390")
        await page.screenshot({ path: `${out}/99-ux-commander-map-390.png` })

        await page.setViewportSize(WIDE_VIEW)
        assert(await map.getByRole("button", { name: "Select all", exact: true }).isDisabled(), "Select all is off while the owner is Nobody")
        await selectOption(page, map.getByRole("combobox", { name: "Assign to", exact: true }), "Assign to", "Attack Khan")
        await map.getByRole("button", { name: "Select all", exact: true }).click()
        assert(await assigned() === "Assigned: 50 of 50", "Select all gives every commander to the picked owner")
        await map.getByRole("button", { name: "Clear", exact: true }).click()
        assert(await assigned() === "Assigned: 0 of 50", "Clear takes every commander from its owner")
        await saveBar.getByRole("button", { name: "Save" }).click()
        await saveBar.waitFor({ state: "detached" })
        assert((await stored()).length === 0, "a cleared map is stored as no map")
        await page.goto(`${CLIENT_URL}/m/khan?account=${ironhold.id}`)
        await page.locator("[data-commander-picker]").waitFor()
        assert(await page.locator("[data-commander-mapped]").count() === 0, "with no map Khan's picker has no notice")

        await rpc(page, "account/setLocale", { locale: "ar" })
        await open()
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the tab is right to left")
        await map.scrollIntoViewIfNeeded()
        await axe(page, "commander map Arabic 1440")
        await page.screenshot({ path: `${out}/99-ux-commander-map-ar-1440.png` })
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
        await storePluginSettings({ accountName: "Ironhold", plugin: "commander", enabled: original.enabled, options: original.options })
        await storePluginSettings({ accountName: "Ironhold", plugin: "attackStormForts", enabled: storm.enabled, options: storm.options })
        await storePluginSettings({ accountName: "Ironhold", plugin: "attackNomads", enabled: Boolean(ironhold.plugins.attackNomads?.enabled), options: ironhold.plugins.attackNomads?.options ?? {} })
    }
}

/**
 * The commander picker: one card of tiles 1 to 50 per module, clicked in the order the bot sends commanders and saved to
 * every plugin of the module in that order. Old lists load as the tiles they meant; VIP and its cap are saved, coming soon.
 */
async function driveUxCommanders(page) {
    const TOWERS = ["attackBarronsGreatEmpire", "attackBarronsBurningSands", "attackBarronsEverWinterGlacier", "attackBarronsFirePeaks"]
    const FORTRESS = ["attackFortressesBurningSands", "attackFortressesEverWinterGlacier", "attackFortressesFirePeaks"]
    const find = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await find()
    const original = Object.fromEntries([...TOWERS, ...FORTRESS, "attackKhan"].map(plugin => [plugin, ironhold.plugins[plugin] ?? { enabled: false, options: {} }]))
    const picker = page.locator("[data-commander-picker]")
    const tile = position => picker.getByRole("button", { name: new RegExp(`^Commander ${position}(,|$)`) })
    const order = () => picker.locator("[data-order]").innerText()
    const pressed = async position => await tile(position).getAttribute("aria-pressed") === "true"
    const saveBar = page.locator(DIRTY_FOOTER)
    const open = async (module, settle = "[data-commander-picker]") => {
        await page.goto(`${CLIENT_URL}/m/${module}?account=${ironhold.id}`)
        await page.locator(settle).waitFor()
        await page.waitForTimeout(300)
    }
    try {
        await storePluginSettings({ accountName: "Ironhold", plugin: TOWERS[0], enabled: true, options: { commanderWhiteList: "1;2;3" } })
        await storePluginSettings({ accountName: "Ironhold", plugin: TOWERS[1], enabled: false, options: { commanderWhiteList: "4-6" } })
        for (const plugin of TOWERS.slice(2))
            await storePluginSettings({ accountName: "Ironhold", plugin, enabled: false, options: {} })

        await page.setViewportSize(WIDE_VIEW)
        await openAccount(page)
        await sidebar(page, "Towers")
        await picker.waitFor()
        await open("towers")
        assert(await picker.locator(".gge-commander-tile:not(.gge-commander-vip)").count() === 50, "Towers has one picker of 50 commander tiles")
        assert(await page.getByLabel("Commanders to use", { exact: true }).count() === 0, "the text field for commanders is gone from every kingdom")
        assert(await order() === "Order: 1, 2, 3", `the picker shows Green's stored 1;2;3 as tiles in that order: ${await order()}`)
        assert(await picker.getByText("The attacks on this page had different commander lists.", { exact: false }).isVisible(), "kingdoms stored with different lists say saving uses the shown one for all")
        assert(await picker.getByText("One list for every attack on this page.", { exact: false }).isVisible(), "the picker says its list is for every kingdom")
        assert(await picker.getByText("You have 18 commanders (positions 1–18).", { exact: false }).isVisible(), "the picker names the account's 18 commanders")
        assert(await picker.locator(".gge-commander-tile[data-beyond]").count() === 32 && await tile(19).getAttribute("data-beyond") === "" && await tile(18).getAttribute("data-beyond") === null,
            "tiles 19 to 50, past the account's commanders, are dimmed")
        assert(await saveBar.count() === 0, "loading different lists changes nothing until a save")

        await picker.getByRole("button", { name: "Clear" }).click()
        assert(await order() === "None picked: the bot sends any of your commanders, in the order that suits each attack.", `Clear empties the order and says what that means: ${await order()}`)
        for (const position of [36, 2, 5]) await tile(position).click()
        assert(await order() === "Order: 36, 2, 5", `tiles clicked 36, 2, 5 show that order: ${await order()}`)
        assert(await pressed(36) && await pressed(2) && await pressed(5) && !(await pressed(1)), "the picked tiles are pressed and the others are not")
        assert(await tile(36).locator(".gge-commander-order").innerText() === "1" && await tile(5).locator(".gge-commander-order").innerText() === "3", "each picked tile shows its place in the order")
        assert(await tile(36).getAttribute("aria-label") === "Commander 36, number 1 in the order", "a picked tile's name says its place, for a screen reader")
        await tile(7).focus()
        await page.keyboard.press("Space")
        assert(await order() === "Order: 36, 2, 5, 7", "Space on a focused tile picks it")
        await page.keyboard.press("Enter")
        assert(await order() === "Order: 36, 2, 5", "Enter on a picked tile takes it out again")

        const vip = picker.getByRole("button", { name: "VIP commanders, Coming soon" })
        assert(await vip.isVisible() && (await vip.innerText()).includes("Coming soon"), "the wide VIP tile is marked Coming soon")
        const vipBox = await vip.boundingBox(), tileBox = await tile(1).boundingBox()
        assert(vipBox.width > tileBox.width * 2.5, `the VIP tile spans three columns (${Math.round(vipBox.width)} px against ${Math.round(tileBox.width)} px)`)
        await vip.click()
        const cap = picker.getByLabel("Daily VIP cap")
        assert(await vip.getAttribute("aria-pressed") === "true" && await cap.inputValue() === "25", "picking the VIP tile sets the daily VIP cap to 25")
        await cap.fill("301")
        await cap.blur()
        assert(await cap.inputValue() === "300", "the daily VIP cap stops at 300, the level-10 allowance")
        await cap.fill("3")
        await cap.blur()
        await axe(page, "ux-commanders towers 1440")
        await picker.screenshot({ path: `${out}/99-ux-commanders-picker-1440.png` })
        await page.screenshot({ path: `${out}/99-ux-commanders-towers-1440.png`, fullPage: true })

        await saveBar.getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const saved = (await find()).plugins
        for (const plugin of TOWERS)
            assert(saved[plugin]?.options.commanderWhiteList === "36;2;5" && saved[plugin]?.options.vipCommanders === 3, `the API stores 36;2;5 and a VIP cap of 3 for ${plugin}`)
        assert(saved[TOWERS[0]].enabled && !saved[TOWERS[1]].enabled, "saving the commanders leaves each kingdom's switch as it was")

        await open("towers")
        assert(await order() === "Order: 36, 2, 5" && await picker.getByLabel("Daily VIP cap").inputValue() === "3" && await vip.getAttribute("aria-pressed") === "true", "the order and the VIP cap come back after a reload")
        assert(await picker.getByText("The attacks on this page had different commander lists.", { exact: false }).count() === 0, "once saved, the kingdoms share one list and the warning is gone")

        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        const columns = await picker.locator(".gge-commander-grid").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)
        assert(columns >= 5 && columns <= 14, `at 390 the grid has ${columns} columns`)
        assert(await overflowOf(page) <= 0, "no horizontal overflow with the picker at 390")
        await axe(page, "ux-commanders towers 390")
        await page.screenshot({ path: `${out}/99-ux-commanders-towers-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)
        await page.waitForTimeout(300)
        const wideColumns = await picker.locator(".gge-commander-grid").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)
        assert(wideColumns === 14, `at 1440 the grid has 14 columns: ${wideColumns}`)

        for (const plugin of FORTRESS)
            await storePluginSettings({ accountName: "Ironhold", plugin, enabled: false, options: { commanderWhiteList: "1-99" } })
        await open("fortress")
        assert(await order() === `Order: ${Array.from({ length: 50 }, (_, i) => i + 1).join(", ")}`, "an old 1-99 on Fortress loads as every tile, 1 to 50 in order")
        assert(await picker.locator(".gge-commander-tile:not(.gge-commander-vip)[aria-pressed=true]").count() === 50 && await saveBar.count() === 0, "all 50 tiles are pressed and nothing needs saving")
        assert(await picker.getByRole("button", { name: "Select all" }).isDisabled(), "Select all is off while every tile is already picked in order")

        await open("khan")
        assert(await picker.count() === 1 && await picker.getByText("One list for every attack on this page.", { exact: false }).count() === 0, "Khan, with one attack, has its own picker without the shared-list line")

        await rpc(page, "account/setLocale", { locale: "ar" })
        await open("towers")
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl", "in Arabic the picker page is right to left")
        assert((await order()).startsWith("الترتيب: 36"), `the order line reads in Arabic: ${await order()}`)
        assert(await overflowOf(page) <= 0, "no horizontal overflow with the picker in Arabic at 1440")
        await axe(page, "ux-commanders towers ar 1440")
        await page.screenshot({ path: `${out}/99-ux-commanders-ar-1440.png`, fullPage: true })
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow with the picker in Arabic at 390")
        await axe(page, "ux-commanders towers ar 390")
        await page.screenshot({ path: `${out}/99-ux-commanders-ar-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)
    } finally {
        await rpc(page, "account/setLocale", { locale: null })
        for (const [plugin, { enabled, options }] of Object.entries(original))
            await storePluginSettings({ accountName: "Ironhold", plugin, enabled, options })
    }
    assert(JSON.stringify((await find()).plugins[TOWERS[0]] ?? null) === JSON.stringify(ironhold.plugins[TOWERS[0]] ?? { enabled: false, options: {} }), "Ironhold's tower settings are back as they were")
}


/** A Blade Coast camp for the live view card: level 2, an attack out, troops and goods sailing. */
const bladeCoastFixture = now => ({
    map: 27, phase: "attackOut",
    camp: { space: 380, spaceTarget: 400, soldiers: 352, minSoldiers: 350, storehouses: 4, storehousesTarget: 4, wood: 12_400, stone: 9_800, food: 31_000, storage: 40_000 },
    morale: { value: 260, bonus: 151, target: 400 }, warship: { level: 3, max: 5 }, islands: { won: 7, total: 12, krakenWon: false },
    nextIsland: { id: 41, level: 9, kraken: false },
    trips: [
        { kind: "attack", island: 40, level: 8, kraken: false, sentAt: now - 10 * 60_000, endsAt: now + 30 * 60_000 },
        { kind: "troops", amount: 120, endsAt: now + 20 * 60_000 },
        { kind: "goods", endsAt: now + 10 * 60_000 },
    ],
})

/**
 * Troop transfer as `demo` on Ironhold: Berimond is a kingdom to fill with tools, and never a sender or a kingdom to fill
 * with troops. A tool rule into it saves and comes back after a reload. Ironhold's settings are put back.
 */
async function driveTroopTransfer(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const open = async () => {
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/production/troop-transfer`)
        await page.locator(".gge-panel-name", { hasText: "Troop transfer" }).waitFor()
    }
    const table = title => page.locator(".gge-panel .ant-form-item").filter({ has: page.locator("label", { hasText: title }) })
    const troops = table("Troops to keep stocked"), tools = table("Tools to keep stocked")
    const cell = (rules, label) => rules.getByLabel(`${label}, row 1`, { exact: true })
    const pick = (rules, label, text, type = false) => selectOption(page, cell(rules, label), label, text, { type })
    try {
        await page.setViewportSize(WIDE_VIEW)
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...ironhold.plugins, troopTransfer: { enabled: false, options: {} } } })
        await open()
        await troops.getByRole("button", { name: "Add row" }).click()
        await tools.getByRole("button", { name: "Add row" }).click()
        const offers = async (rules, label) => (await selectOptions(page, cell(rules, label), label)).includes("Berimond")
        assert(await offers(tools, "Kingdom to fill"), "a tool rule offers Berimond as the kingdom to fill")
        assert(!await offers(tools, "Sent from"), "a tool rule doesn't offer Berimond as the sender")
        assert(!await offers(troops, "Kingdom to fill") && !await offers(troops, "Sent from"), "a troop rule doesn't offer Berimond on either side")

        await open()
        await tools.getByRole("button", { name: "Add row" }).click()
        await pick(tools, "Kingdom to fill", "Berimond")
        await pick(tools, "Sent from", "Great Empire")
        await pick(tools, "Tool", "ladder", true)
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const rule = (await account()).plugins.troopTransfer?.options?.toolRules?.[0]
        assert(rule?.toKingdom === 10 && rule.fromKingdom === 0 && rule.tool > 0, `the rule is read back through the API: ${JSON.stringify(rule)}`)
        await open()
        await tools.getByText("Berimond", { exact: true }).first().waitFor()
        assert(true, "after a reload the rule still fills Berimond")
        await atBothWidths(page, "96-troop-transfer-berimond", "troop transfer")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: ironhold.plugins })
    }
}

async function driveRiftRaid(page) {
    const ironhold = (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const resourcesBefore = await withDatabase(async db => (await db.query("select resources from bot_status where account_id = $1", [ironhold.id])).rows[0]?.resources ?? null)
    const ladder = [[1, 5, 12_000, 0], [2, 15, 60_000, 0], [3, 40, 68_000, 100], [4, 80, 100_000, 630], [5, 110, 200_000, 1_750]]
        .map(([level, minPoints, troops, riftCoins]) => ({ level, minPoints, troops, riftCoins, lootBox: true }))
    const report = rift => insertResources({ accountName: "Ironhold", resources: { ...resourcesBefore, rift } })
    const card = page.locator(".ant-card", { hasText: "Rift raid boss" })
    try {
        await page.setViewportSize(WIDE_VIEW)
        await report(null)
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/offense/rift-raid`)
        await page.locator(".gge-panel-name", { hasText: "Rift raid" }).waitFor()
        assert(await page.locator(".gge-preview").count() === 0 && await page.getByRole("link", { name: "Ask for it" }).count() === 0, "Rift raid is a live module, not a Coming soon page")
        assert(await page.locator(".gge-panel-head").getByRole("switch").count() === 1, "the page has the plugin's on switch in its header")
        await card.getByText("The bot has not seen a boss yet.", { exact: false }).waitFor()
        assert(true, "before the bot has seen a boss the card says so")
        assert(await page.getByText("Stop at the points this boss level's rewards need", { exact: true }).count() === 1, "the level-rewards option is on the page")

        await report({ bossId: 2, active: true, level: 3, health: 61.5, points: 12, needed: 40, onlyLevelRewards: true, levels: ladder })
        await page.reload()
        await card.getByText("Fungal Swarm", { exact: true }).waitFor()
        assert(await card.getByText("Level 3", { exact: true }).count() === 1 && await card.getByText("12 of 40", { exact: true }).count() === 1, "the card names the boss, its level and the points against the level's minimum")
        assert(await card.getByText("Level rewards only", { exact: true }).count() === 1, "the card tags the level-rewards-only mode")
        const rows = card.locator("tbody tr")
        assert(await rows.count() === 5, `the ladder lists the boss's five levels (${await rows.count()})`)
        const you = async i => (await rows.nth(i).locator("td").last().innerText()).trim()
        assert(await you(0) === "—" && await you(1) === "—" && await you(2) === "This level" && await you(3) === "Not yet",
            `the You column leaves the levels below blank, as points count on the current level only, then reads This level and Not yet (${[await you(0), await you(1), await you(2), await you(3)].join(", ")})`)
        assert((await rows.nth(4).innerText()).includes("1,750"), "a level's Rift coins show in the row")
        await axe(page, "rift card 1440")
        await card.screenshot({ path: `${out}/95-rift-card-1440.png` })
        await page.screenshot({ path: `${out}/95-rift-page-1440.png`, fullPage: true })

        await report({ bossId: 2, active: false, level: 3, health: 0, points: 12, needed: 40, onlyLevelRewards: false, levels: ladder })
        await page.reload()
        await card.getByText("No boss is up right now.", { exact: false }).waitFor()
        assert(await card.getByText("Level rewards only", { exact: true }).count() === 0, "with the box off the card shows no level-rewards tag")
        assert(true, "with the boss down the card says the bot waits for the next one")

        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on the Rift raid page at 390")
        await axe(page, "rift card 390")
        await card.screenshot({ path: `${out}/95-rift-card-390.png` })
        await page.setViewportSize(WIDE_VIEW)
    } finally {
        await insertResources({ accountName: "Ironhold", resources: resourcesBefore })
    }
}

/**
 * The Blade Coast setup editor on the Settings preview module, and the Blade Coast card on Live view, as `demo` on
 * Ironhold. Ironhold's report gets a Berimond castle, a read-back snapshot and a Blade Coast camp for the run.
 */
async function driveBladeCoast(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const resourcesBefore = await withDatabase(async db => (await db.query("select resources from bot_status where account_id = $1", [ironhold.id])).rows[0]?.resources ?? null)
    await rpc(page, "account/setLocale", { locale: null })
    const report = (now = Date.now()) => insertResources({ accountName: "Ironhold", resources: {
        ...resourcesBefore,
        castles: [...(resourcesBefore?.castles ?? []), { kingdom: 10, id: 9001, name: "Berimond Keep", x: 50, y: 50, type: 15 }],
        readBack: { at: now, castles: [], movements: [], movementCount: 0, session: { startedAt: now - 3_600_000, coins: 44_400, rubies: null } },
        bladeCoast: bladeCoastFixture(now),
    } })
    await report()
    try {
        await page.setViewportSize(WIDE_VIEW)
        const openPreview = async () => {
            await page.goto(`${CLIENT_URL}/m/dev-preview?account=${ironhold.id}`)
            await page.locator(".gge-panel-foot").waitFor()
            await page.waitForTimeout(300)
        }
        await openPreview()
        const setup = page.locator(".ant-form-item", { has: page.getByText("Blade Coast setup", { exact: true }) })
        await setup.scrollIntoViewIfNeeded()
        const box = name => setup.getByRole("combobox", { name, exact: true })
        assert(await setup.getByRole("status").innerText() === "Still to choose: the castle, the troop, the wall tool, the gate tool, and the ranged-defence tool. The plugin waits until all are set.", "an empty setup lists everything still to choose")
        const castles = await selectOptions(page, box("Castle that supplies the camp"), "the supply castle")
        assert(castles.some(c => c.includes("Frostgate")) && !castles.some(c => c.includes("Berimond Keep")), `the supply castle picker leaves Berimond out: ${castles.join(" | ")}`)
        await selectOption(page, box("Castle that supplies the camp"), "the supply castle", "Frostgate")
        const troops = await selectOptions(page, box("Troop"), "the troop")
        assert(troops.length > 3 && troops.every(o => !/_name\b/.test(o)), `the troop list is named from the game's strings: ${troops.slice(0, 4).join(" | ")}`)
        const troop = await selectOption(page, box("Troop"), "the troop", "")
        const wall = await selectOption(page, box("Tool against the wall"), "the wall tool", "")
        await selectOption(page, box("Tool against the gate"), "the gate tool", "")
        const ranged = await selectOptions(page, box("Tool against ranged defence"), "the ranged-defence tool")
        assert(!ranged.includes(wall), `a tool picked for the wall isn't offered against ranged defence (${wall})`)
        assert(await setup.getByRole("status").innerText() === "Still to choose: the ranged-defence tool. The plugin waits until all are set.", "the setup says only the ranged-defence tool is missing")
        await axe(page, "blade coast setup 1440")
        await setup.screenshot({ path: `${out}/90-blade-setup-1440.png` })
        await selectOption(page, box("Tool against ranged defence"), "the ranged-defence tool", "")
        assert(await setup.getByRole("status").count() === 0, "a complete setup lists nothing missing")
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const saved = (await account()).plugins.devSettingsPreview.options.bladeSetup
        assert(saved && saved.castle.kingdom === 2 && saved.castle.id === 2001 && /#\d+$/.test(saved.troop) && ["wall", "gate", "ranged"].every(role => /#\d+$/.test(saved.tools[role] ?? "")),
            `the API holds the castle, the troop and three tools as type#level: ${JSON.stringify(saved)}`)
        assert(new Set(Object.values(saved.tools).map(choice => choice.split("#")[0])).size === 3, "the three tools are three different types")
        const refused = await page.evaluate(async ([id, plugins]) => (await (await fetch("/rpc/accounts/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: { id, plugins } }) })).json()),
            [ironhold.id, { ...(await account()).plugins, devSettingsPreview: { enabled: true, options: { ...(await account()).plugins.devSettingsPreview.options, bladeSetup: { ...saved, castle: { kingdom: 10, id: 9001 } } } } }])
        assert(JSON.stringify(refused).includes("PLUGIN_OPTION_CASTLE") || JSON.stringify(refused).includes("BAD_REQUEST"), `the API refuses a Berimond supply castle: ${JSON.stringify(refused).slice(0, 200)}`)
        await openPreview()
        await setup.scrollIntoViewIfNeeded()
        assert((await selectShown(box("Troop"))).includes(troop.replace(/\s+/g, " ")), "after a reload the troop shows")
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on the setup at 390")
        await axe(page, "blade coast setup 390")
        await setup.screenshot({ path: `${out}/90-blade-setup-390.png` })

        await page.setViewportSize(WIDE_VIEW)
        await report()
        await page.goto(`${CLIENT_URL}/m/live-view?account=${ironhold.id}`)
        const card = page.locator(".ant-card", { hasText: "Blade Coast · level 2 of 3 (Hard)" })
        await card.waitFor()
        assert(await card.getByText("Attack on its way", { exact: true }).isVisible(), "the card says what the plugin is doing")
        assert(await card.getByText("7 of 12 islands won", { exact: true }).isVisible() && await card.getByText("5 more before the Kraken").isVisible(), "the card counts the islands to the Kraken")
        assert(await card.getByText("Island, level 9", { exact: true }).isVisible() && await card.getByText("3 of 5", { exact: true }).isVisible(), "the card names the next island and the warship's level")
        assert(await card.getByText("+51% in battle · aiming for 400").isVisible(), "morale shows its battle bonus and target")
        const trips = await card.locator(".gge-live-march").allInnerTexts()
        assert(trips.length === 3 && /Goods/.test(trips[0]) && /On Island, level 8/.test(trips[2]) && /Lands in \d+:\d\d/.test(trips[2]), `the trips are listed apart from the marches, soonest first: ${trips.map(t => t.replace(/\s+/g, " ")).join(" | ")}`)
        await axe(page, "blade coast card 1440")
        await card.screenshot({ path: `${out}/91-blade-card-1440.png` })
        await page.screenshot({ path: `${out}/91-live-view-1440.png`, fullPage: true })
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Live view with the card at 390")
        await axe(page, "blade coast card 390")
        await card.screenshot({ path: `${out}/91-blade-card-390.png` })
        await page.setViewportSize(WIDE_VIEW)
    } finally {
        await insertResources({ accountName: "Ironhold", resources: resourcesBefore })
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
}

/**
 * The Blade Coast, Troop transfer, Alliance donations and Native village modules, as `demo` on Ironhold: each reached from
 * the sidebar, its settings drawn, a change saved and read back through the API and after a reload, and axe and
 * screenshots at 1440 and 390. Ironhold's settings are put back.
 */
async function driveNewModules(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    const form = page.locator(".gge-panel")
    const table = (scope, title) => scope.locator(".ant-form-item").filter({ has: page.locator("label", { hasText: title }) })
    const shown = async (scope, label) => (await scope.getByLabel(label, { exact: true }).locator("xpath=ancestor::div[contains(@class,'ant-select')][1]").innerText()).replace(/\s+/g, " ").trim()
    const pick = (scope, label, text, type = false) => selectOption(page, scope.getByLabel(label, { exact: true }), label, text, { type })
    const save = async () => {
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
    }
    const reopen = async id => {
        await page.goto(`${CLIENT_URL}/m/${id}?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await page.waitForTimeout(300)
    }
    const open = async (name, id, description) => {
        await openModule(page, name)
        assert(new URL(page.url()).pathname === `/m/${id}`, `Search for ${name} opens /m/${id}`)
        assert(await page.locator(".gge-panel-name", { hasText: name }).isVisible() && await page.locator(".gge-panel-text", { hasText: description }).isVisible(), `${name} shows its name and description`)
        assert(await page.getByRole("switch", { name: name === "Alliance donations" ? "Alliance donation" : name }).first().isVisible(), `${name} has its plugin switch on the Status card`)
    }
    try {
        await page.setViewportSize(WIDE_VIEW)
        await page.goto(`${CLIENT_URL}/m/khan`)
        await page.locator(".gge-panel-foot").waitFor()
        const nav = page.getByRole("navigation", { name: "Modules" })
        for (const id of ["blade-coast", "troop-transfer", "alliance-donations", "native-village", "send-resources"])
            assert(await nav.locator(`a[href^="/m/${id}"]`).count() === 0, `the sidebar does not link /m/${id}, its group page and Search reach it`)

        await open("Blade Coast", "blade-coast", "Plays the Blade Coast event for you")
        assert(await form.getByText("Runs only during its event", { exact: true }).isVisible(), "Blade Coast says it runs only during its event")
        const setup = form.locator(".ant-form-item", { has: page.getByText("Blade Coast setup", { exact: true }) })
        assert(await setup.getByRole("status").innerText() === "Still to choose: the castle, the troop, the wall tool, the gate tool, and the ranged-defence tool. The plugin waits until all are set.", "the setup editor lists every pick still to choose")
        for (const box of ["Castle that supplies the camp", "Troop", "Tool against the wall", "Tool against the gate", "Tool against ranged defence"])
            assert(await setup.getByRole("combobox", { name: box, exact: true }).isVisible(), `the setup editor has ${box}`)
        assert(await form.getByLabel("Use time skips on camp buildings and trips").isChecked() && !await form.getByLabel("Attack only the islands on the shortest way to the Kraken").isChecked(), "time skips are on and the shortest way is off by default")
        assert((await form.getByLabel("Keep at least this many coins").inputValue()).replace(/\D/g, "") === "100000", "the coin floor starts at 100,000")
        assert(!await form.getByLabel("Log only: write the attacks to the log instead of sending them").isChecked(), "Log only is off by default")
        await pick(setup, "Castle that supplies the camp", "Frostgate")
        await save()
        assert((await account()).plugins.bladeCoast?.options?.bladeSetup?.castle?.id === 2001, "the supply castle is read back through the API")
        await reopen("blade-coast")
        assert((await shown(setup, "Castle that supplies the camp")).includes("Frostgate"), "after a reload the setup shows Frostgate")
        await atBothWidths(page, "94-blade-coast", "blade coast")

        await open("Troop transfer", "troop-transfer", "Keeps troops and tools stocked in your kingdoms")
        const troops = table(form, "Troops to keep stocked"), tools = table(form, "Tools to keep stocked")
        assert(await troops.getByText("No rows yet.").isVisible() && await tools.getByText("No rows yet.").isVisible(), "both rule tables start empty")
        assert(!await form.getByLabel("Use time skips", { exact: true }).isChecked() && !await form.getByLabel("Log only: write the transfers to the log instead of sending them").isChecked(), "time skips and Log only are off by default")
        await troops.getByRole("button", { name: "Add row" }).click()
        assert(await troops.getByLabel("When fewer than, row 1").inputValue() === "100" && await troops.getByLabel("Fill up to, row 1").inputValue() === "500" && await troops.getByLabel("Sender keeps, row 1").inputValue() === "0", "a new rule starts at 100, 500 and 0")
        const kingdoms = await selectOptions(page, troops.getByLabel("Kingdom to fill, row 1"), "the kingdom to fill")
        console.log(`note: the kingdom lists offer ${kingdoms.join(", ")}`)
        await pick(troops, "Kingdom to fill, row 1", "Burning Sands")
        await pick(troops, "Sent from, row 1", "Great Empire")
        await pick(troops, "Troop, row 1", "halberdier", true)
        await troops.getByLabel("Fill up to, row 1").fill("800")
        await save()
        const rule = (await account()).plugins.troopTransfer?.options?.troopRules?.[0]
        assert(rule?.toKingdom === 1 && rule.fromKingdom === 0 && rule.troop > 0 && rule.below === 100 && rule.upTo === 800 && rule.senderKeep === 0, `the rule is read back through the API: ${JSON.stringify(rule)}`)
        await reopen("troop-transfer")
        assert(await shown(troops, "Kingdom to fill, row 1") === "Burning Sands" && await troops.getByLabel("Fill up to, row 1").inputValue() === "800", "after a reload the rule shows what was saved")
        await atBothWidths(page, "95-troop-transfer", "troop transfer")

        await open("Alliance donations", "alliance-donations", "Gives your alliance the resources and coins")
        const tab = name => form.getByRole("tab", { name })
        assert(await tab("Alliance donation").isVisible() && await tab("Colossus donation").isVisible(), "the page has a tab for each plugin")
        const pane = form.getByRole("tabpanel")
        assert(await table(pane, "Castles that give").getByText("No rows yet.").isVisible(), "the alliance tab's castle table starts empty")
        for (const resource of ["Give wood", "Give stone", "Give iron", "Give olive oil", "Give glass", "Give charcoal"])
            assert(await pane.getByLabel(resource, { exact: true }).isChecked(), `${resource} is on by default`)
        assert(!await pane.getByLabel("Give alliance coins", { exact: true }).isChecked() && await pane.getByLabel("Alliance coins to keep").inputValue() === "0", "giving alliance coins is off, with 0 to keep")
        await atBothWidths(page, "96-alliance-donation", "alliance donation")
        await tab("Colossus donation").click()
        await table(pane, "Castles that give").getByRole("button", { name: "Add row" }).click()
        assert(await pane.getByLabel("Give from (% of storage), row 1").inputValue() === "90" && await pane.getByLabel("Keep (% of storage), row 1").inputValue() === "50", "a Colossus row starts at 90 and 50")
        await pick(pane, "Castle, row 1", "Frostgate")
        await save()
        const giver = (await account()).plugins.colossusEventDonate?.options?.colossusCastles?.[0]
        assert(giver?.castle?.kingdom === 2 && giver.castle.id === 2001 && giver.donateAt === 90 && giver.storageKeep === 50, `the Colossus row is read back through the API: ${JSON.stringify(giver)}`)
        await atBothWidths(page, "96-colossus-donation", "colossus donation")

        await open("Native village", "native-village", "Spends the olive oil, charcoal and glass")
        // The dropdown draws only the rows in view, so its options are read at the top and again scrolled to the bottom.
        const allChoices = async label => {
            const dropdown = await openSelect(page, form.getByLabel(label, { exact: true }), label)
            const holder = dropdown.locator(".ant-select-dropdown-list-holder")
            const seen = new Set(await dropdown.locator(".ant-select-item-option").allInnerTexts())
            await holder.evaluate(el => { el.scrollTop = el.scrollHeight })
            await page.waitForTimeout(200)
            for (const text of await dropdown.locator(".ant-select-item-option").allInnerTexts()) seen.add(text)
            await page.keyboard.press("Escape")
            await isHidden(dropdown, 3000)
            return [...seen]
        }
        const packs = { "Burning Sands pack (paid in olive oil)": ["saber", "olive oil storage"], "Everwinter Glacier pack (paid in charcoal)": ["Norseman", "charcoal storage"], "Fire Peaks pack (paid in glass)": ["cultist", "glass storage"] }
        for (const [label, [troop, last]] of Object.entries(packs)) {
            assert(await shown(form, label) === "Nothing", `${label} starts on Nothing`)
            const choices = await allChoices(label)
            assert(choices.length === 9 && choices[0] === "Nothing" && choices[1] === "Level 1: coins" && choices.some(c => c.includes(troop)) && choices.at(-1).includes(last) && choices.slice(1).every(c => /^Level [1-4]: /.test(c)),
                `${label} offers Nothing and eight packs by name, never a locale key: ${choices.join(", ")}`)
        }
        await pick(form, "Burning Sands pack (paid in olive oil)", "Level 2: renegade saber warriors")
        await save()
        assert((await account()).plugins.nativeVillage?.options?.burningSandsPack === 3, "the saber warriors pack is stored as choice 3")
        await reopen("native-village")
        assert(await shown(form, "Burning Sands pack (paid in olive oil)") === "Level 2: renegade saber warriors", "after a reload the pick shows")
        await atBothWidths(page, "97-native-village", "native village")

        await open("Send resources by cart", "send-resources", "Sends wood, stone or food by market cart")
        const sends = table(form, "Sends")
        assert(await sends.getByText("No rows yet.").isVisible(), "the Sends table starts empty")
        assert(await form.getByLabel("Ride the fastest horse paid with coins").isChecked() && !await form.getByLabel("Log only: write the sends to the log instead of sending them").isChecked(), "the coin horse is on and Log only is off by default")
        await sends.getByRole("button", { name: "Add row" }).click()
        assert(await shown(sends, "Resource, row 1") === "Wood" && (await sends.getByLabel("Send in all, row 1").inputValue()).replace(/\D/g, "") === "100000" && await sends.getByLabel("Castle keeps, row 1").inputValue() === "0",
            "a new send starts on Wood, 100,000 in all and 0 kept")
        const resources = await selectOptions(page, sends.getByLabel("Resource, row 1"), "the resource")
        assert(resources.join(",") === "Wood,Stone,Food", `the resource list offers wood, stone and food by name: ${resources.join(", ")}`)
        await pick(sends, "Castle, row 1", "Frostgate")
        await sends.getByLabel("Target X, row 1").fill("300")
        await sends.getByLabel("Target Y, row 1").fill("312")
        await pick(sends, "Resource, row 1", "Stone")
        await sends.getByLabel("Send in all, row 1").fill("5000")
        await sends.getByLabel("Castle keeps, row 1").fill("1000")
        await save()
        const row = (await account()).plugins.sendResources?.options?.cartSends?.[0]
        assert(row?.castle?.kingdom === 2 && row.castle.id === 2001 && row.targetX === 300 && row.targetY === 312 && row.cartResource === 1 && row.cartTotal === 5000 && row.keep === 1000,
            `the send is read back through the API with stone as choice 1: ${JSON.stringify(row)}`)
        await reopen("send-resources")
        assert(await shown(sends, "Resource, row 1") === "Stone" && await sends.getByLabel("Target Y, row 1").inputValue() === "312", "after a reload the send shows Stone and its target")
        await atBothWidths(page, "98-send-resources", "send resources")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
    assert(require("node:util").isDeepStrictEqual((await account()).plugins, before), "Ironhold's settings are back as they were")
}

/** The advisor settings of Nomads and Samurai: off by default, the rest shown once on, saved and read back. Daimyo has none. */
async function driveCampAdvisors(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    await rpc(page, "account/setLocale", { locale: null })
    try {
        await page.setViewportSize(WIDE_VIEW)
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/offense/nom-sam-daimyo`)
        for (const [name, plugin] of [["Nomads", "attackNomads"], ["Samurai", "attackSamurai"]]) {
            await page.getByRole("tab", { name: new RegExp(`Attack ${name}`) }).click()
            const label = text => page.getByRole("tabpanel", { name: new RegExp(`Attack ${name}`) }).getByLabel(text, { exact: true }).filter({ visible: true })
            const on = label("Attack with the event's advisor")
            await on.waitFor()
            const seen = { checked: await on.isChecked(), length: await label("Attacks in each advisor run").count() }
            assert(!seen.checked && seen.length === 0, `${name}: the advisor is off, its settings hidden (${JSON.stringify(seen)})`)
            await on.check()
            assert(await label("Attacks in each advisor run").inputValue() === "25" && !await label("Activate the advisor with a token").isChecked(), `${name}: once on it shows 25 attacks and no token to spend`)
            const commanders = label("Commanders in advisor runs on each camp")
            assert(await commanders.inputValue() === "2", `${name}: two commanders may share a camp by default`)
            await label("Attacks in each advisor run").fill("2")
            await commanders.fill("5")
            for (const help of ["The advisor may spend your time skips", "Try a run of 2 first", "It never buys a token", "The game sends the repeats"])
                assert(await page.getByText(help).filter({ visible: true }).count() === 1, `${name}: the help says "${help}"`)
            await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
            for (let i = 0; i < 40 && (await account()).plugins[plugin]?.options.campAdvisorAttacks !== 2; i++) await page.waitForTimeout(250)
            assert((await account()).plugins[plugin].options.campAdvisor === true && (await account()).plugins[plugin].options.campAdvisorCommanders === 5, `${name}: the run of 2 with 5 commanders is stored`)
            await on.scrollIntoViewIfNeeded()
            await page.screenshot({ path: `${out}/camp-advisor-${plugin}.png` })
        }
        await axe(page, "camp advisors 1440")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: ironhold.plugins })
    }
}

/** Storms takes a minimum of attacks left and a second army for hard fortresses, and Nomads and Samurai can attack faster. */
async function driveStormArmies(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const options = async plugin => (await account()).plugins[plugin]?.options ?? {}
    const save = async (plugin, saved) => {
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        for (let i = 0; i < 40 && !saved(await options(plugin)); i++) await page.waitForTimeout(250)
        assert(saved(await options(plugin)), `${plugin} is stored`)
    }
    const field = text => page.getByLabel(text, { exact: true }).filter({ visible: true })
    const hardWaves = () => page.getByText("Waves for hard fortresses", { exact: true }).filter({ visible: true })
    await rpc(page, "account/setLocale", { locale: null })
    try {
        await page.setViewportSize(WIDE_VIEW)
        await openModule(page, "Storms")
        const least = field("Skip fortresses with fewer attacks left than"), apart = field("Separate army for hard fortresses")
        assert(await least.inputValue() === "1" && !await apart.isChecked() && await hardWaves().count() === 0, "Storms starts with every fortress attacked and one army")
        await least.fill("3")
        await apart.check()
        await hardWaves().first().waitFor()
        await save("attackStormForts", o => o.minHitsLeft === 3 && o.hardArmy === true)
        await openModule(page, "Storms")
        assert(await least.inputValue() === "3" && await apart.isChecked() && await hardWaves().count() > 0, "both come back after a reload, with the second wave editor")
        await apart.scrollIntoViewIfNeeded()
        await page.screenshot({ path: `${out}/storm-armies-1440.png`, fullPage: true })
        await axe(page, "storm armies 1440")
        await page.setViewportSize({ width: 390, height: 844 })
        assert(await overflowOf(page) <= 0, "no horizontal overflow on Storms at 390")
        await page.screenshot({ path: `${out}/storm-armies-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/offense/nom-sam-daimyo`)
        for (const [name, plugin] of [["Nomads", "attackNomads"], ["Samurai", "attackSamurai"]]) {
            await page.getByRole("tab", { name: new RegExp(`Attack ${name}`) }).click()
            const faster = page.getByRole("tabpanel", { name: new RegExp(`Attack ${name}`) }).getByLabel("Attack about 2 seconds faster", { exact: true })
            await faster.waitFor()
            assert(!await faster.isChecked(), `${name}: faster attacks are off by default`)
            await faster.check()
            await save(plugin, o => o.campFaster === true)
        }
        await page.screenshot({ path: `${out}/camp-faster-1440.png`, fullPage: true })
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: ironhold.plugins })
    }
}

/** The log scrolls inside its own box at any height, and Account settings saves the module settings to a file that loads into another account. */
async function driveLogScrollAndSettingsFile(page) {
    const accounts = await rpc(page, "accounts/list")
    const [ironhold, other] = ["Ironhold", "Ravenmoor"].map(name => accounts.find(a => a.name === name))
    await rpc(page, "account/setLocale", { locale: null })
    try {
        for (const [size, name] of [[WIDE_VIEW, "1440"], [{ width: 1440, height: 700 }, "short"], [{ width: 390, height: 844 }, "390"]]) {
            await page.setViewportSize(size)
            await page.goto(`${CLIENT_URL}/a/${ironhold.id}/logs`)
            await page.locator(".gge-term-scroll [data-level]").first().waitFor()
            const box = await page.evaluate(() => {
                const log = document.querySelector(".gge-term-scroll")
                log.scrollTop = 0
                return { page: document.documentElement.scrollHeight - innerHeight, inside: log.scrollHeight - log.clientHeight, height: log.clientHeight, top: log.scrollTop }
            })
            assert(box.inside > 0 && box.height >= 200, `the log scrolls inside its box at ${name} (${JSON.stringify(box)})`)
            if (name !== "390") assert(box.page <= 0, `the page itself doesn't scroll at ${name}`)
            if (name === "1440") assert(box.height > 450, "the log fills the height of the window")
            await page.screenshot({ path: `${out}/log-scroll-${name}.png` })
        }
        await page.setViewportSize(WIDE_VIEW)
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: { ...ironhold.plugins, feast: { enabled: true, options: {} }, berimondKingdom: { enabled: false, options: { berimondLane: 2, berimondFaster: true } } } })
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/settings`)
        const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save to a file" }).click()])
        const file = `${out}/${download.suggestedFilename()}`
        await download.saveAs(file)
        assert(JSON.parse(require("fs").readFileSync(file, "utf8")).plugins.berimondKingdom.options.berimondLane === 2, "the file holds the module settings")
        await axe(page, "settings file 1440")
        await page.screenshot({ path: `${out}/settings-file-1440.png`, fullPage: true })

        await page.goto(`${CLIENT_URL}/a/${other.id}/settings`)
        const input = page.locator("input[type=file]")
        await input.setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from("{}") })
        await page.getByText("That file holds no module settings.").waitFor()
        await input.setInputFiles(file)
        const dialog = page.getByRole("dialog")
        await dialog.locator(".ant-modal-confirm-title", { hasText: "Load these settings into Ravenmoor?" }).waitFor()
        await page.screenshot({ path: `${out}/settings-file-confirm-1440.png` })
        await dialog.getByRole("button", { name: "Load a file" }).click()
        await page.getByText("Settings loaded into Ravenmoor.").waitFor()
        const loaded = (await rpc(page, "accounts/list")).find(a => a.id === other.id).plugins
        assert(loaded.berimondKingdom.options.berimondLane === 2 && loaded.berimondKingdom.options.berimondFaster === true && loaded.feast.enabled, "the other account holds the file's settings")
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(`${CLIENT_URL}/a/${ironhold.id}/settings`)
        await page.getByRole("button", { name: "Load a file" }).waitFor()
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal overflow at 390")
        await axe(page, "settings file 390")
    } finally {
        for (const account of [ironhold, other])
            await rpc(page, "accounts/update", { id: account.id, plugins: account.plugins })
    }
}

/**
 * The Refinery and Toolsmith module as `demo` on Ironhold: its tab for each plugin, the components tab's defaults, a
 * crafting row saved and read back through the API and after a reload, and axe and screenshots at 1440 and 390.
 * Ironhold's settings are put back.
 */
async function driveRefinery(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    const form = page.locator(".gge-panel")
    try {
        await page.setViewportSize(WIDE_VIEW)
        await page.goto(`${CLIENT_URL}/m/khan`)
        await page.locator(".gge-panel-foot").waitFor()
        await openModule(page, "Refinery and Toolsmith")
        assert(new URL(page.url()).pathname === "/m/refinery-toolsmith", "the sidebar link Refinery and Toolsmith opens /m/refinery-toolsmith")
        assert(await page.locator(".gge-panel-text", { hasText: "keeps your Refinery and Toolsmith crafting the components you pick" }).isVisible(), "the module shows its new description")
        const tab = name => form.getByRole("tab", { name, exact: true })
        assert(await tab("Toolsmith").isVisible() && await tab("Refinery and Toolsmith components").isVisible(), "the page has a tab for each plugin")
        await tab("Refinery and Toolsmith components").click()
        const pane = form.getByRole("tabpanel")
        const rows = pane.locator(".ant-form-item").filter({ has: page.locator("label", { hasText: "What each Refinery and Toolsmith crafts" }) })
        assert(await rows.getByText("No rows yet.").isVisible(), "the crafting table starts empty")
        assert(await rows.getByText("Toolsmith: 5 screws").isVisible(), "the table's help lists the product numbers")
        assert((await pane.getByLabel("Most coins to spend on renting slots each round").inputValue()).replace(/\D/g, "") === "10000000", "the rent cap starts at 10,000,000")
        assert((await pane.getByLabel("Keep at least this many coins").inputValue()).replace(/\D/g, "") === "1000000", "the coin floor starts at 1,000,000")
        assert(!await pane.getByLabel("Log only: write the orders to the log instead of sending them").isChecked(), "Log only is off by default")
        await rows.getByRole("button", { name: "Add row" }).click()
        assert(await rows.getByLabel("Length (0 short, 1 long), row 1").inputValue() === "0" && await rows.getByLabel("Queue slots to rent (0 to 3), row 1").inputValue() === "0", "a new row starts short with nothing to rent")
        await selectOption(page, rows.getByLabel("Castle, row 1", { exact: true }), "Castle, row 1", "Frostgate")
        await rows.getByLabel("Product number, row 1").fill("5")
        await rows.getByLabel("Queue slots to rent (0 to 3), row 1").fill("1")
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const row = (await account()).plugins.refineryToolsmith?.options?.craftRows?.[0]
        assert(row?.castle?.id === 2001 && row.craftProduct === 5 && row.craftLength === 0 && row.rentQueueSlots === 1, `the row is read back through the API: ${JSON.stringify(row)}`)
        await page.goto(`${CLIENT_URL}/m/refinery-toolsmith?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await tab("Refinery and Toolsmith components").click()
        assert(await rows.getByLabel("Product number, row 1").inputValue() === "5", "after a reload the row shows product 5")
        await atBothWidths(page, "98-refinery-toolsmith", "refinery and toolsmith components")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
    assert(require("node:util").isDeepStrictEqual((await account()).plugins, before), "Ironhold's settings are back as they were")
}

/**
 * The Castle builder page: the plan editor adds a castle and its buildings by picking them, names buildings from the
 * game's strings with no art, offers a castle only its kingdom's buildings, and saves a plan that reads back through
 * the API and after a reload. The API refuses a building the catalog doesn't offer.
 */
async function driveBuild(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    await rpc(page, "account/setLocale", { locale: null })
    const form = page.locator(".gge-panel")
    /** Picks from a select that adds what is picked and then shows its placeholder again. */
    const add = async (box, name, text) => {
        const dropdown = await openSelect(page, box, name)
        await page.keyboard.type(text)
        await dropdown.locator(".ant-select-item-option").filter({ hasText: text }).first().click()
        assert(await isHidden(dropdown, 3000), `picked "${text}" in ${name}`)
    }
    /** The options a select lists once `text` is typed into it. The list draws only the rows in view, so a search finds the rest. */
    const found = async (box, name, text) => {
        const dropdown = await openSelect(page, box, name)
        await page.keyboard.type(text)
        await page.waitForTimeout(200)
        const texts = await dropdown.locator(".ant-select-item-option").allInnerTexts()
        await page.keyboard.press("Escape")
        assert(await isHidden(dropdown, 3000), `the dropdown of ${name} closed`)
        return texts
    }
    try {
        await page.setViewportSize(WIDE_VIEW)
        await openModule(page, "Castle builder")
        assert(/^\/a\/[^/]+\/[^/]+\/castle-builder/.test(new URL(page.url()).pathname), `the sidebar opens Castle builder at its own address (${new URL(page.url()).pathname})`)
        assert(await page.locator(".gge-panel-text", { hasText: "Builds and upgrades your castles to the plan you write" }).isVisible(), "the module shows its description")
        const plan = form.locator(".ant-form-item").filter({ has: page.locator("label", { hasText: "Build plan" }) }).first()
        assert(await plan.getByText("No castles in the plan yet.").isVisible(), "the plan starts empty")
        assert((await form.getByLabel("Keep at least this many coins").inputValue()).replace(/\D/g, "") === "100000", "the coin floor starts at 100,000")
        assert((await form.locator("#build_options_resourceFloor").inputValue()).replace(/\D/g, "") === "0", "the resource floor starts at 0")
        assert(!await form.getByLabel("Log only: write the builds to the log instead of sending them").isChecked(), "Log only is off by default")

        await add(plan.getByLabel("Add a castle", { exact: true }), "Add a castle", "Ironhold (")
        const home = plan.locator("[data-build-castle='0:1001']")
        assert(await home.getByText("No buildings yet.").isVisible(), "a castle picked from the list gets a card with no buildings yet")
        const addBuilding = card => card.getByRole("combobox", { name: /^Add a building to / })
        const offered = await selectOptions(page, addBuilding(home), "Add a building")
        console.log("note: the first buildings offered to the main castle:", offered.join(", "))
        assert(offered.includes("The Keep") && offered.includes("Tower") && (await found(addBuilding(home), "Add a building", "Farmhouse")).includes("Farmhouse"), "the main castle is offered buildings by the game's names")
        assert(offered.length > 0 && offered.every(name => name.trim() !== "") && (await found(addBuilding(home), "Add a building", "_name")).length === 0, "no building shows a locale key")
        assert((await found(addBuilding(home), "Add a building", "hunting lodge")).join() === "Imperial hunting lodge", "the main castle is offered the Imperial hunting lodge, not a kingdom castle's")
        assert(await plan.locator("img").count() === 0, "the editor shows no art")

        await add(addBuilding(home), "Add a building", "Farmhouse")
        const farm = home.locator("[data-build-row='Farm']")
        assert(await farm.getByLabel("Level of Farmhouse").inputValue() === "1" && await farm.getByLabel("Number of Farmhouse").inputValue() === "1", "a new building starts at level 1, one of it")
        await farm.getByLabel("Level of Farmhouse").fill("3")
        await farm.getByLabel("Number of Farmhouse").fill("4")
        await farm.getByLabel("Number of Farmhouse").blur()
        assert(await farm.getByText(/^Level 3 needs player level \d+\.$/).isVisible(), "the row says which player level its level needs")
        assert((await found(addBuilding(home), "Add a building", "Farmhouse")).length === 0, "a building in the plan isn't offered to that castle again")
        await add(addBuilding(home), "Add a building", "The Keep")
        const keep = home.locator("[data-build-row='Keep']")
        assert(await keep.getByLabel("Level of The Keep").inputValue() === "2" && await keep.getByText("One per castle").isVisible(), "the keep starts a level up and is one per castle")
        await add(addBuilding(home), "Add a building", "Tower")
        assert(await home.locator("[data-build-row='Towers']").getByText("All of them").isVisible(), "towers stand for all of them")
        await home.getByLabel("Finish builds with time skips").check()
        await home.getByLabel("Buy expansions with wood and stone").check()

        await add(plan.getByLabel("Add a castle", { exact: true }), "Add a castle", "Frostgate")
        const frost = plan.locator("[data-build-castle='2:2001']")
        assert((await found(addBuilding(frost), "Add a building to Frostgate", "hunting lodge")).join() === "Campaign hunting lodge", "a kingdom castle is offered its own hunting lodge, not the empire's")
        await add(addBuilding(frost), "Add a building to Frostgate", "Campaign hunting lodge")
        assert(!await home.getByLabel("Take down the marketplace").isVisible(), "only the Berimond camp offers to take down a marketplace")
        await plan.getByRole("button", { name: "Add my Berimond camp" }).click()
        const camp = plan.locator("[data-build-castle='10:-1']")
        assert(await camp.getByText("My Berimond camp, in every event").isVisible(), "the camp is added though Ironhold has none now")
        assert(await plan.getByRole("button", { name: "Add my Berimond camp" }).count() === 0, "the camp can be added once")
        const offeredCamp = await found(addBuilding(camp), "Add a building to the camp", "")
        console.log("note: the first buildings offered to the camp:", offeredCamp.join(", "))
        assert(offeredCamp.length > 0 && !offeredCamp.includes("Farmhouse"), "the camp is offered its own buildings")
        await add(addBuilding(camp), "Add a building to the camp", offeredCamp[0])
        await camp.getByLabel("Take down the marketplace").check()
        await plan.screenshot({ path: `${out}/99-build-plan-1440.png` })

        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const saved = (await account()).plugins.build?.options?.plan
        const expected = [
            { castle: { kingdom: 0, id: 1001 }, useSkips: true, buyExpansions: true, rows: [{ building: "Farm", level: 3, count: 4 }, { building: "Keep", level: 2, count: 1 }, { building: "Towers", level: 2, count: 1 }] },
            { castle: { kingdom: 2, id: 2001 }, useSkips: false, buyExpansions: false, rows: [{ building: "Kingdomhunter", level: 1, count: 1 }] },
            { castle: { kingdom: 10, id: -1 }, useSkips: false, buyExpansions: false, demolishMarket: true, rows: saved?.[2]?.rows },
        ]
        assert(saved?.[2]?.rows.length === 1 && saved[2].rows[0].building.startsWith("Faction"), `the camp's row is one of its own buildings: ${JSON.stringify(saved?.[2])}`)
        assert(require("node:util").isDeepStrictEqual(saved, expected), `the plan is read back through the API: ${JSON.stringify(saved)}`)

        const refuse = async (why, rows) => {
            const plugins = { ...(await account()).plugins, build: { enabled: false, options: { plan: [{ ...expected[0], rows }] } } }
            const refused = await page.evaluate(async ([id, plugins]) => (await (await fetch("/rpc/accounts/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: { id, plugins } }) })).json()), [ironhold.id, plugins])
            assert(/PLUGIN_OPTION_(ITEM|RANGE)|BAD_REQUEST/.test(JSON.stringify(refused)), `the API refuses ${why}: ${JSON.stringify(refused).slice(0, 160)}`)
        }
        await refuse("a building the catalog doesn't offer", [{ building: "Bakery", level: 1, count: 1 }])
        await refuse("a level past the building's last", [{ building: "Farm", level: 99, count: 1 }])
        await refuse("a kingdom castle's building in the main castle", [{ building: "Kingdomhunter", level: 1, count: 1 }])
        assert(require("node:util").isDeepStrictEqual((await account()).plugins.build.options.plan, expected), "a refused plan leaves the saved one as it was")

        await page.goto(`${CLIENT_URL}/m/castle-builder?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        assert(await farm.getByLabel("Level of Farmhouse").inputValue() === "3" && await farm.getByLabel("Number of Farmhouse").inputValue() === "4", "after a reload the farm row shows level 3, four of it")
        assert(await home.getByLabel("Finish builds with time skips").isChecked() && await home.getByLabel("Buy expansions with wood and stone").isChecked(), "after a reload both switches of the main castle are on")
        assert(await frost.locator("[data-build-row='Kingdomhunter']").isVisible(), "after a reload Frostgate's row shows")
        assert(await camp.getByLabel("Take down the marketplace").isChecked(), "after a reload the camp still takes down its marketplace")
        await atBothWidths(page, "99-castle-builder", "castle builder")

        await home.getByRole("button", { name: "Remove Farmhouse" }).click()
        assert(await farm.count() === 0, "a row is removed with its button")
        await frost.getByRole("button", { name: /^Remove .*Frostgate.* from the plan$/ }).click()
        assert(await frost.count() === 0, "a castle is removed from the plan with its button")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
    assert(require("node:util").isDeepStrictEqual((await account()).plugins, before), "Ironhold's settings are back as they were")
}

/**
 * The Berimond page: opening Berimond is off until a camp is picked, and the camp that costs rubies is not offered. A
 * sending castle, a tool row and the hourly cap save, read back through the API and come back after a reload.
 */
async function driveBerimond(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const form = page.locator(".gge-panel")
    const field = label => form.locator(".ant-form-item").filter({ has: page.locator("label", { hasText: label }) }).first()
    const open = async () => {
        await page.goto(`${CLIENT_URL}/m/berimond?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
    }
    const opening = "Open Berimond when the event starts"
    try {
        await page.setViewportSize(WIDE_VIEW)
        await open()
        assert(await field(opening).getByText("Never, I open it myself").isVisible(), "the bot doesn't open Berimond until the player says so")
        const camps = await selectOptions(page, form.getByLabel(opening), opening)
        assert(camps.length === 3 && !camps.join().match(/ruby|rubies|warlord/i), `the ruby camp is not offered: ${camps.join(" | ")}`)
        await selectOption(page, form.getByLabel(opening), opening, "With the veterans' camp (9,000 wood and stone)")
        const sources = field("Castles that send to the camp"), tools = field("Tools to keep stocked")
        await sources.getByRole("button", { name: "Add row" }).click()
        await selectOption(page, sources.getByLabel("Castle, row 1"), "Castle, row 1", "Frostgate", { type: false })
        await tools.getByRole("button", { name: "Add row" }).click()
        const toolList = await openSelect(page, tools.getByLabel("Tool, row 1"), "Tool, row 1")
        await page.keyboard.type("Mantlet")
        await toolList.locator(".ant-select-item-option").filter({ hasText: "Mantlet" }).first().click()
        await form.getByLabel("Most troops and tools to send in any hour").fill("2500")
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const saved = (await account()).plugins.berimondKingdom?.options ?? {}
        assert(saved.berimondOpen === 2 && saved.berimondHourlyCap === 2500 && saved.berimondSources?.[0]?.castle?.id === 2001
            && saved.toolRules?.[0]?.tool > 0 && saved.toolRules[0].below === 100 && saved.toolRules[0].upTo === 500, `the new settings are read back through the API: ${JSON.stringify(saved)}`)
        await open()
        await field(opening).getByText("With the veterans' camp").first().waitFor()
        await tools.getByText("Mantlet").first().waitFor()
        assert(true, "the camp and the tool row come back after a reload")
        await atBothWidths(page, "99-berimond", "berimond")
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
    assert(require("node:util").isDeepStrictEqual((await account()).plugins, before), "Ironhold's settings are back as they were")
}

/**
 * The Build supply tab of Castle builder: it opens on skips on, Log only off and no castles. A castle row with a keep
 * and Log only save, read back through the API, leave Build's saved settings alone and come back after a reload.
 */
async function driveBuildSupply(page) {
    const account = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold")
    const ironhold = await account()
    const before = ironhold.plugins
    const BUILD = { coinFloor: 250_000 }
    await storePluginSettings({ accountName: "Ironhold", plugin: "build", enabled: true, options: BUILD })
    await storePluginSettings({ accountName: "Ironhold", plugin: "buildSupply", enabled: false, options: {} })
    const form = page.locator(".gge-panel")
    const skips = () => page.getByRole("checkbox", { name: "Skip the transfer so the wood and stone land at once" })
    const logOnly = () => page.getByRole("checkbox", { name: "Log only: write the transfer to the log instead of sending it" })
    const supplyTab = async () => {
        await page.goto(`${CLIENT_URL}/m/castle-builder?account=${ironhold.id}`)
        await page.locator(".gge-panel-foot").waitFor()
        await page.getByRole("tab", { name: "Build supply" }).click()
        await page.getByText("Castles that send wood and stone", { exact: true }).first().waitFor()
    }
    try {
        await page.setViewportSize(WIDE_VIEW)
        await openModule(page, "Castle builder")
        assert(await page.getByRole("tab", { name: "Build", exact: true }).isVisible() && await page.getByRole("tab", { name: "Build supply" }).isVisible(), "Castle builder has a Build tab and a Build supply tab")
        assert(await page.locator(".gge-panel-text", { hasText: "sends wood and stone to your Storm Islands castle" }).isVisible(), "the module description names the wood and stone sent to Storm")
        await supplyTab()
        assert(await skips().isChecked() && !(await logOnly().isChecked()), "skips start on and Log only starts off")
        assert(await page.getByText("never rubies", { exact: false }).first().isVisible(), "the skip help says the bot never spends rubies")
        assert(await page.getByText("Storm Islands and Berimond castles never send", { exact: false }).first().isVisible(), "the list help says Storm and Berimond never send")

        await form.getByRole("button", { name: "Add row" }).first().click()
        await selectOption(page, form.getByLabel("Castle, row 1"), "Castle, row 1", "Frostgate", { type: false })
        await form.getByLabel("Keep at least, row 1").fill("50000")
        await logOnly().check()
        await page.locator(DIRTY_FOOTER).getByRole("button", { name: "Save" }).click()
        await page.getByText("Ironhold saved").first().waitFor()
        const saved = (await account()).plugins
        const supply = saved.buildSupply?.options ?? {}
        assert(require("node:util").isDeepStrictEqual(supply.buildSupplySources, [{ castle: { kingdom: 2, id: 2001 }, keep: 50000 }]) && supply.buildSupplyDryRun === true,
            `the tab saves the castle row and Log only: ${JSON.stringify(supply)}`)
        assert(saved.build?.options?.coinFloor === 250_000, `saving Build supply leaves Build's settings as they were: ${JSON.stringify(saved.build?.options)}`)

        await supplyTab()
        assert(await logOnly().isChecked() && (await form.getByLabel("Keep at least, row 1").inputValue()).replace(/\D/g, "") === "50000", "the row and Log only come back after a reload")
        await axe(page, "castle builder build supply 1440")
        await page.screenshot({ path: `${out}/99-build-supply-1440.png`, fullPage: true })
        await page.setViewportSize(PHONE_VIEW)
        await page.waitForTimeout(400)
        assert(await overflowOf(page) <= 0, "no horizontal overflow on the Build supply tab at 390")
        await axe(page, "castle builder build supply 390")
        await page.screenshot({ path: `${out}/99-build-supply-390.png`, fullPage: true })
        await page.setViewportSize(WIDE_VIEW)
    } finally {
        await rpc(page, "accounts/update", { id: ironhold.id, plugins: before })
    }
    assert(require("node:util").isDeepStrictEqual((await account()).plugins, before), "Ironhold's settings are back as they were")
}

/**
 * The runner's StoreDesk alone, listening on the dev database with no workers, so a stopped bot's Store read is
 * answered from the server's shared lists the way the runner answers it. With no worker it can't reach the game.
 * Resolves to the function that stops it.
 */
async function startStoreDesk(shopData) {
    const { CHANNELS, createDb } = await import("../../../../packages/db/src/index.ts")
    const { StoreDesk } = await import("../../../../apps/runner/src/store-desk.ts")
    const db = createDb(databaseUrl())
    const desk = new StoreDesk({ db, workerOf: () => undefined, shopData: () => shopData, logger: console })
    const listener = await db.$pool.connect()
    listener.on("notification", ({ channel, payload }) => { if (channel === CHANNELS.store) void desk.take(payload ?? "") })
    await listener.query(`listen ${CHANNELS.store}`)
    return async () => {
        listener.release(true)
        await desk.flush()
        await db.$pool.end()
    }
}

async function driveStore(page) {
    const { shopView } = require("../../../../packages/bot-core/shopView.js")
    const { SHOPS, tabOf, trusts } = require("../../../../packages/bot-core/shopTable.js")
    const capture = require("../../../../packages/bot-core/test/fixtures/protocol/sei-shops-20261219.json")
    const accounts = await rpc(page, "accounts/list")
    const ironhold = accounts.find(a => a.name === "Ironhold")
    const names = await rpc(page, "store/names", { locale: "en" })
    const currencyName = key => names.currencies.find(entry => entry.currency === key)?.name
    const blacksmithTabs = ["sceatToken", "goldToken", "silverToken", "imperialDucat", "offeringShard", "xmasLTPEToken", "dragonriderLTPEToken", "rubies"]
    assert(blacksmithTabs.every(currencyName) && names.packages.length > 0, `store/names names every currency of the Master Blacksmith from the seeded game data (${names.currencies.length} currencies, ${names.packages.length} packages)`)

    const balances = { coins: 48_250_310, rubies: 1_284, goldToken: 100_000, silverToken: 89_507, imperialDucat: 0, offeringShard: 12, xmasLTPEToken: 3_400, dragonriderLTPEToken: 200 }
    const resourcesBefore = await withDatabase(async db => (await db.query("select resources from bot_status where account_id = $1", [ironhold.id])).rows[0]?.resources ?? null)
    await insertResources({ accountName: "Ironhold", resources: { ...resourcesBefore, resources: balances } })
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "running" })
    await storeActualState({ accountName: "Ironhold", state: "running" })

    const packages = new Map(capture.packages.map(row => [Number(row.packageID), row]))
    const caps = { imperialDucat: 2_000 }
    const readOf = (id, extra = {}) => {
        const shop = SHOPS[id]
        const tabs = shopView(shop, {
            entry: capture.sei.find(entry => entry.EID == shop.event), eventRow: capture.events.find(row => Number(row.eventID) == shop.event), packages, level: 70, legendLevel: 50,
        })
        return { id, services: [], ...extra, tabs: tabs.map(({ currency, items }) => {
            const reason = trusts(tabOf(id, currency), "store") ? undefined : "unconfirmed"
            const balance = currency === "goldToken" ? balances.goldToken - 1 : balances[currency]
            return { id: currency, items, canBuy: !reason, ...(balance !== undefined && { balance }), ...(caps[currency] && { cap: caps[currency] }), ...(reason && { reason }) }
        }) }
    }
    const endsAt = Date.now() + (2 * 24 + 4) * 3600_000 + 120_000
    const blacksmith = readOf("blacksmith", { endsAt })
    assert(JSON.stringify(blacksmith.tabs.map(tab => tab.id)) === JSON.stringify(blacksmithTabs), `shopView reads the capture's Master Blacksmith as eight tabs (${blacksmith.tabs.map(tab => tab.id).join(", ")})`)
    const goldTab = blacksmith.tabs.find(tab => tab.id === "goldToken")
    const at = pid => goldTab.items.findIndex(item => item.pid === pid)
    const ONE_LEFT = 3572, SOLD_OUT = 3573, BOUGHT = 2529, STEPPED = 2197, UNKNOWN = 2528, TOO_DEAR = 2799
    goldTab.items = goldTab.items.map(item => item.pid === ONE_LEFT ? { ...item, left: 1 } : item.pid === SOLD_OUT ? { ...item, left: 0 } : item)
    const gold = goldTab.items
    const shops = {
        blacksmith,
        armourer: readOf("armourer"),
        nomadKhan: { id: "nomadKhan", tabs: [], services: [], reason: "closed" },
        samurai: { id: "samurai", tabs: [], services: [], reason: "closed" },
        kingsMarket: { id: "kingsMarket", tabs: [], services: [
            { service: "food", canBuy: false, reason: "priceUnknown", runningSeconds: 6_635_629 },
            { service: "marauder", price: 990, durationDays: 7, canBuy: true },
            { service: "taxCollector", price: 750, durationDays: 7, canBuy: true },
            { service: "drillInstructor", price: 347, durationDays: 7, canBuy: true, runningSeconds: 4 * 86_400 },
        ] },
    }

    const calls = { read: [], buy: [], hire: [] }
    const script = []
    const answer = (route, json) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ json }) })
    await page.route("**/rpc/store/read", route => {
        const input = JSON.parse(route.request().postData()).json
        calls.read.push(input)
        return answer(route, shops[input.shop])
    })
    const trade = kind => route => {
        const input = JSON.parse(route.request().postData()).json
        calls[kind].push(input)
        const next = script.shift()
        if (!next) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ json: { code: "INTERNAL_SERVER_ERROR", status: 500, message: `no scripted answer for store/${kind}` } }) })
        return next === "abort" ? route.abort("connectionreset") : answer(route, next)
    }
    await page.route("**/rpc/store/buy", trade("buy"))
    await page.route("**/rpc/store/hire", trade("hire"))
    const bought = balanceAfter => ({ status: "done", result: { ok: true, balanceAfter } })
    const refused = (reason, code) => ({ status: "done", result: { ok: false, reason, ...(code && { code }) } })

    const shot = async name => {
        for (const [width, height] of [[1440, 900], [390, 844]]) {
            for (const theme of ["light", "dark"]) {
                await page.setViewportSize({ width, height })
                await page.evaluate(t => t === "dark" ? localStorage.setItem("gge.theme", "dark") : localStorage.removeItem("gge.theme"), theme)
                await page.reload()
                await page.locator(".gge-store").waitFor()
                await page.locator(".gge-store-card, .gge-store-service, .ant-empty, .gge-store-banner").first().waitFor()
                await page.locator(".gge-store .ant-skeleton").first().waitFor({ state: "detached", timeout: 15_000 })
                await page.waitForTimeout(500)
                assert(await overflowOf(page) <= 0, `no horizontal overflow on the Store's ${name} at ${width}, ${theme}`)
                await page.screenshot({ path: `${out}/store-${name}-${theme}-${width}.png`, fullPage: false })
            }
        }
        await page.evaluate(() => localStorage.removeItem("gge.theme"))
        await page.setViewportSize(WIDE_VIEW)
    }
    const base = `${CLIENT_URL}/a/${ironhold.id}`
    const cards = () => page.locator(".gge-store-card")
    const dialog = () => page.getByRole("dialog")
    const costText = async () => (await dialog().locator(".gge-store-cost").innerText()).replace(/\s+/g, " ").trim()
    const press = label => dialog().getByRole("button", { name: label, exact: true })
    const act = label => dialog().locator(".gge-store-actions").getByRole("button", { name: label, exact: true })
    const openCard = async index => { await cards().nth(index).click(); await dialog().waitFor() }

    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${base}/live`)
    await page.getByRole("combobox", { name: "Switch account" }).waitFor()
    const labels = (await page.getByRole("navigation", { name: "Modules" }).locator("a[href]").allInnerTexts()).map(label => label.replace(/\nSoon$/, "").trim())
    assert(labels.indexOf("Store") === labels.indexOf("Event worlds") + 1, "Store is the sidebar link after Event worlds")
    await page.getByRole("navigation", { name: "Modules" }).getByRole("link", { name: "Store", exact: true }).click()
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/store`)
    const shopTabs = ["Master Blacksmith", "Armourer", "Nomad & Khan", "Samurai", "King’s Market"]
    await page.getByRole("tab", { name: "Master Blacksmith", exact: true }).waitFor()
    for (const tab of shopTabs) assert(await page.getByRole("tab", { name: tab, exact: true }).count() === 1, `the Store has a ${tab} tab`)
    assert(await page.getByRole("tab", { name: "Master Blacksmith", selected: true }).count() === 1, "the Store opens on the Master Blacksmith")

    await page.getByRole("tab", { name: currencyName("sceatToken"), selected: true }).waitFor()
    await cards().first().waitFor()
    const expectedInner = blacksmithTabs.map(currencyName)
    const innerLabels = (await page.locator(".gge-store-tabs [role=tab]").allInnerTexts()).map(label => label.trim())
    assert(JSON.stringify(innerLabels) === JSON.stringify(expectedInner), `the Master Blacksmith's eight inner tabs are named by the game's currencies, in the window's order (${innerLabels.join(", ")})`)
    assert(await page.getByText(/^Ends in 2d 4h$/).count() === 1, "the shop says when its event ends")
    const sceatFig = (await page.locator(".gge-store-fig").innerText()).replace(/\s+/g, " ")
    assert(sceatFig.includes("—"), `a currency the bot hasn't read shows a dash, not a made-up balance (${sceatFig})`)
    assert(await cards().count() === blacksmith.tabs[0].items.length, `the Sceat tab shows its ${blacksmith.tabs[0].items.length} cards`)
    const loadedPictures = selector => page.locator(selector).evaluateAll(images => images.filter(image => image.complete && image.naturalWidth > 0).map(image => new URL(image.src).pathname))
    await page.waitForFunction(() => [...document.querySelectorAll(".gge-store-art-picture img")].slice(0, 4).every(image => image.complete && image.naturalWidth > 0))
    const sceatPictures = await loadedPictures(".gge-store-art-picture img")
    assert(sceatPictures.length >= 4 && sceatPictures.every(path => path.startsWith("/store-art/")), `the Sceat tab's cards show the game's pictures from the app's own store-art folder (${sceatPictures.length} loaded, as ${sceatPictures[0]})`)
    assert((await loadedPictures(".gge-store-fig img")).includes("/store-art/Collectable_Currency_SceatToken.webp"), "the Sceat balance shows the game's Sceat picture")
    assert(await page.getByText(/^Package \d+$/).count() === 0, "no Sceat card is named Package N")
    await page.screenshot({ path: `${out}/store-blacksmith-tabs-1440.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    assert(await overflowOf(page) <= 0, "no horizontal overflow on the Master Blacksmith's eight tabs at 390")
    await page.screenshot({ path: `${out}/store-blacksmith-tabs-390.png` })
    await page.setViewportSize(WIDE_VIEW)

    const showTab = async currency => {
        await page.getByRole("tab", { name: currencyName(currency), exact: true }).click()
        await page.getByRole("tab", { name: currencyName(currency), selected: true }).waitFor()
        const count = blacksmith.tabs.find(tab => tab.id === currency).items.length
        await page.waitForFunction(count => document.querySelectorAll(".gge-store-card").length === count, count, { timeout: 15_000 })
    }
    for (const currency of blacksmithTabs.filter(currency => currency !== "goldToken")) {
        await showTab(currency)
        assert(await page.locator(".gge-store-banner").getByText("Not available to buy from the app yet").count() === 1, `the ${currencyName(currency)} tab says it can't be bought from yet`)
        assert(await page.getByText(/^Needs [\d,]+ more$/).count() === 0, `the ${currencyName(currency)} tab's cards give the reason, not a shortfall`)
    }
    await showTab("silverToken")
    await page.screenshot({ path: `${out}/store-blacksmith-read-only-1440.png` })
    await openCard(0)
    assert(await act("Buy").isDisabled(), "Buy is disabled on a tab that can't be bought from")
    assert(await dialog().getByText("Not available to buy from the app yet").count() === 1, "the dialog says why Buy is off")
    await act("Cancel").click()
    await showTab("imperialDucat")
    const ducatFig = (await page.locator(".gge-store-fig").innerText()).replace(/\s+/g, " ")
    assert(ducatFig.includes("0 / 2,000"), `a currency with a cap shows the balance as 0 / 2,000 (${ducatFig})`)

    await showTab("goldToken")
    assert(new URL(page.url()).searchParams.get("tab") === "goldToken", `the gold tab shows its ${gold.length} cards at ?tab=goldToken`)
    assert(await page.locator(".gge-store-banner").count() === 0, "the gold tab can be bought from and shows no reason")
    const head = (await page.locator(".gge-store-head").innerText()).replace(/\s+/g, " ")
    assert(head.includes("100,000"), `the head shows the live balance from the account status (${head})`)
    const artMap = require("../../../../apps/client/public/store-art/_map.json")
    const pictured = new Set(Object.values(artMap.packages).flat())
    const goldPictures = await page.locator(".gge-store-card .gge-store-art-picture img").count()
    assert(goldPictures === gold.filter(item => pictured.has(item.pid)).length && goldPictures > 0, `each gold card whose package the store-art map holds shows its picture, and the rest their glyph (${goldPictures} of ${gold.length})`)
    assert(await page.locator(".gge-store-card .gge-store-art:not(.gge-store-art-picture)").count() === gold.length - goldPictures, "a card with the game's picture drops the glyph's price frame, and one without keeps its glyph")
    const sources = await page.locator(".gge-store img").evaluateAll(images => images.map(image => image.src))
    assert(sources.every(src => new URL(src).origin === new URL(page.url()).origin || src.startsWith("data:")), `every picture on the Store comes from the app itself, none from another host (${[...new Set(sources.map(src => src.startsWith("data:") ? "data:" : new URL(src).pathname.split("/")[1]))].join(", ")})`)
    assert(await page.getByText(/^Package \d+$/).count() === 0, "no gold card is named Package N")
    const cardText = (await cards().first().innerText()).replace(/\s+/g, " ")
    assert(/^2×/.test(cardText) && /\b1\b/.test(cardText), `a card shows the amount in its corner and the price (${cardText})`)
    assert(await page.getByText("Only 1 left").count() === 1 && await page.getByText("Sold out").count() === 1, "a card with stock left says how many, and a sold-out one says so")
    assert(await page.getByText(/^Needs 25,000 more$/).count() === 1, "a card that costs more than the balance says how much is missing")
    assert(calls.read.length >= 1 && calls.read.every(input => input.shop === "blacksmith"), "the page read only the Master Blacksmith")
    await axe(page, "store blacksmith gold 1440")
    await shot("blacksmith")

    await page.goto(`${base}/store?tab=blacksmithTokens`)
    await cards().first().waitFor()
    assert(await page.getByRole("tab", { name: currencyName("sceatToken"), selected: true }).count() === 1, "an old ?tab=blacksmithTokens link opens the first tab")
    await page.goto(`${base}/store?tab=goldToken`)
    await page.getByRole("tab", { name: currencyName("goldToken"), selected: true }).waitFor()
    await cards().first().waitFor()

    await openCard(at(BOUGHT))
    assert((await dialog().getByRole("heading").or(dialog().locator(".ant-modal-title")).first().innerText()).trim() === "Buy", "the dialog is titled Buy")
    assert((await costText()).startsWith("Cost 45,000 /") && (await costText()).includes("100,000"), `the dialog shows the cost against the balance (${await costText()})`)
    assert(await press("Fewer").isDisabled(), "Fewer is off at 1")
    await axe(page, "store buy dialog 1440")
    await page.screenshot({ path: `${out}/store-buy-dialog-1440.png` })
    script.push(bought(55_000))
    await act("Buy").click()
    await dialog().getByText("Bought. New balance: 55,000").waitFor()
    assert(calls.buy.length === 1 && calls.buy[0].quantity === 1 && calls.buy[0].expectedPrice === 45_000 && calls.buy[0].pid === BOUGHT && calls.buy[0].shop === "blacksmith" && calls.buy[0].tab === "goldToken", `Buy sent one order at the price the player saw (${JSON.stringify(calls.buy[0])})`)
    assert(await act("Buy").count() === 0 && await act("Close").count() === 1, "after a purchase only Close is left")
    await act("Close").click()
    await dialog().waitFor({ state: "detached" })
    const firstId = calls.buy[0].requestId

    await openCard(at(STEPPED))
    await press("More").click()
    await press("More").click()
    assert((await costText()).startsWith("Cost 8,625 /"), `the stepper changes the cost (${await costText()})`)
    script.push("abort", refused("priceMoved"))
    await act("Buy").click()
    await act("Retry").waitFor()
    assert(await dialog().getByText(/same request/).count() === 1, "a request that couldn't be sent says a retry sends the same request")
    assert(await press("More").isDisabled(), "the quantity is locked once the request was pressed")
    await act("Retry").click()
    await dialog().getByText("The price changed. Refreshing the shop shows the new price.").waitFor()
    assert(calls.buy.length === 3 && calls.buy[1].requestId === calls.buy[2].requestId && calls.buy[1].requestId !== firstId, "the retry reused the request id, and a new dialog made a new one")
    await dialog().getByText("Nothing was bought.").waitFor()
    await act("Change the order").click()
    assert(await act("Buy").isEnabled() && !(await press("More").isDisabled()), "after a refusal the order can change")
    script.push(refused("refused", "ERR_NO_STOCK"))
    await act("Buy").click()
    await dialog().getByText("ERR_NO_STOCK").waitFor()
    assert(calls.buy[3].requestId !== calls.buy[2].requestId, "an order changed after a refusal gets a new request id")
    await act("Cancel").click()
    await dialog().waitFor({ state: "detached" })

    await openCard(at(UNKNOWN))
    script.push({ status: "unknown" })
    await act("Buy").click()
    await dialog().getByText("Outcome unknown. Check the balance before trying again.").waitFor()
    assert(await act("Buy").count() === 0 && await act("Retry").count() === 0 && await act("Change the order").count() === 0, "an unknown outcome offers no way to buy again")
    await page.waitForTimeout(1_500)
    assert(calls.buy.length === 5, `nothing retried an unknown outcome on its own (${calls.buy.length} buys)`)
    await axe(page, "store buy unknown 1440")
    await page.screenshot({ path: `${out}/store-buy-unknown-1440.png` })
    await act("Close").click()
    await dialog().waitFor({ state: "detached" })

    await openCard(at(TOO_DEAR))
    assert(await act("Buy").isDisabled() && await dialog().getByText("Not enough to pay for even one pack.").count() === 1, "a package that costs more than the balance opens its details with Buy off")
    await act("Cancel").click()
    await openCard(at(SOLD_OUT))
    assert(await act("Buy").isDisabled() && await dialog().getByText("Sold out").count() >= 1, "a sold-out package opens with Buy off")
    await act("Cancel").click()
    await dialog().waitFor({ state: "detached" })

    await page.getByRole("textbox", { name: "Search this shop" }).fill("zzzz-nothing")
    await page.getByText("Nothing here matches the search.").waitFor()
    await page.getByRole("textbox", { name: "Search this shop" }).fill("")
    await page.getByRole("switch").check().catch(async () => page.getByRole("switch").click())
    assert(await page.getByText(/^Needs [\d,]+ more$/).count() === 0, "Only affordable items hides the cards that cost more than the balance")
    await page.getByRole("switch").click()

    await rpc(page, "account/setLocale", { locale: "ar" })
    for (const [width, height] of [[1440, 900], [390, 844]]) {
        await page.setViewportSize({ width, height })
        await page.goto(`${base}/store`)
        await cards().first().waitFor()
        await page.waitForTimeout(500)
        assert(await page.evaluate(() => document.documentElement.dir) === "rtl", `the Store reads right to left in Arabic at ${width}`)
        assert(await overflowOf(page) <= 0, `no horizontal overflow on the Store in Arabic at ${width}`)
        await axe(page, `store arabic ${width}`)
        await page.screenshot({ path: `${out}/store-arabic-${width}.png` })
    }
    await rpc(page, "account/setLocale", { locale: null })
    await page.setViewportSize(WIDE_VIEW)
    await page.goto(`${base}/store`)
    await cards().first().waitFor()

    await page.getByRole("tab", { name: "Armourer", exact: true }).click()
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/store/armourer`)
    const [armourerCoins, armourerRubies] = shops.armourer.tabs
    await page.waitForFunction(count => document.querySelectorAll(".gge-store-card").length === count, armourerCoins.items.length, { timeout: 15_000 }).catch(() => {})
    assert(await cards().count() === armourerCoins.items.length && await page.locator(".gge-store-banner").count() === 0, `the Armourer's coins tab shows its ${armourerCoins.items.length} cards and can be bought from`)
    const armourerLabels = (await page.locator(".gge-store-tabs [role=tab]").allInnerTexts()).map(label => label.trim())
    assert(JSON.stringify(armourerLabels) === JSON.stringify([currencyName("coins"), currencyName("rubies")]), `the Armourer has a coin tab and a ruby tab (${armourerLabels.join(", ")})`)
    await page.getByRole("tab", { name: currencyName("rubies"), exact: true }).click()
    await page.waitForFunction(count => document.querySelectorAll(".gge-store-card").length === count, armourerRubies.items.length, { timeout: 15_000 }).catch(() => {})
    assert(await cards().count() === armourerRubies.items.length && await page.locator(".gge-store-banner").getByText("Not available to buy from the app yet").count() === 1, "the Armourer's ruby tab lists its packages and says it can't be bought from yet")
    for (const [shop, tab] of [["nomadKhan", "Nomad & Khan"], ["samurai", "Samurai"]]) {
        await page.getByRole("tab", { name: tab, exact: true }).click()
        await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/store/${shop}`)
        await page.getByText("Not running now").first().waitFor()
        assert(await cards().count() === 0 && await page.locator(".gge-store-tabs").count() === 0, `${tab} shows Not running now with no tabs and no cards while its event is off`)
        assert(await page.getByRole("textbox", { name: "Search this shop" }).count() === 0 && await page.locator(".gge-store-fig").count() === 0,
            `${tab} shows no balance, search or affordable switch while its event is off`)
        await page.screenshot({ path: `${out}/store-${shop}-closed-1440.png` })
    }
    const pluginsOf = async () => (await rpc(page, "accounts/list")).find(a => a.name === "Ironhold").plugins
    const { buyTools: _tools, eventShopBlacksmith: _smith, ...otherPlugins } = await pluginsOf()
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: otherPlugins })
    for (const [shop, tab] of [["blacksmith", "Master Blacksmith"], ["armourer", "Armourer"], ["nomadKhan", "Nomad & Khan"], ["samurai", "Samurai"]]) {
        await page.goto(`${base}/store${shop === "blacksmith" ? "" : `/${shop}`}`)
        await page.locator(".gge-store-head").waitFor()
        assert(await page.getByRole("link", { name: "Automate this shop" }).count() === 0, `${tab} has no link to an Automation page any more`)
        await page.getByRole("button", { name: "Buying settings" }).click()
        const drawer = page.getByRole("dialog", { name: "Buying settings" })
        await drawer.locator(".gge-panel-foot").waitFor()
        assert(await drawer.getByRole("switch").count() >= 1, `${tab}'s Buying settings opens its plugin's panel with its switch and save bar`)
        if (shop === "armourer") await page.screenshot({ path: `${out}/store-armourer-settings-1440.png` })
        await page.keyboard.press("Escape")
        await drawer.waitFor({ state: "detached" })
    }

    await page.goto(`${base}/store/armourer`)
    await cards().first().waitFor()
    const tool = armourerCoins.items[0]
    await openCard(0)
    const auto = () => dialog().getByRole("region", { name: "Buy automatically" })
    await auto().getByRole("button", { name: "Add a castle" }).click()
    assert(await auto().locator(".gge-store-auto-row").count() === 1 && await auto().getByText("Saving turns on automatic buying for this shop.").count() === 1,
        "an Armourer card adds a castle row to keep its tool in stock, and says saving turns the Armourer on")
    assert(await auto().getByRole("alert").count() === 0, "no Log only note on the Armourer, whose dry run is off, so nothing stops its buying")
    await auto().getByLabel("Keep").fill("1500")
    await axe(page, "store keep editor 1440")
    await dialog().screenshot({ path: `${out}/store-armourer-keep-1440.png` })
    await auto().getByRole("button", { name: "Save", exact: true }).click()
    await page.getByText("Saved.").waitFor()
    const keepSaved = (await pluginsOf()).buyTools
    assert(keepSaved?.enabled === true && isDeepStrictEqual(keepSaved.options.targets, [{ castle: { kingdom: 0, id: -1 }, tool: tool.unit, stock: 1500 }]),
        `the keep row is saved as the Armourer's own setting, which it turned on (${JSON.stringify(keepSaved)})`)
    await page.keyboard.press("Escape")
    await dialog().waitFor({ state: "detached" })
    await page.waitForFunction(() => document.querySelector(".gge-store-card .gge-store-card-auto")?.textContent === "Keeps 1,500", null, { timeout: 15_000 }).catch(() => {})
    assert((await cards().nth(0).innerText()).includes("Keeps 1,500"), "the Armourer card says the stock it keeps")

    const unitTab = blacksmith.tabs.find(tab => tab.items.some(item => item.unit !== undefined))
    const unitItem = unitTab?.items.find(item => item.unit !== undefined)
    const plainItem = gold.find(item => item.unit === undefined)
    assert(unitItem !== undefined, `the Master Blacksmith has a package with troops or tools inside (${unitTab?.id} ${unitItem?.pid})`)
    const unitAt = unitTab.items.indexOf(unitItem)
    await page.goto(`${base}/store?tab=${unitTab.id}`)
    await cards().first().waitFor()
    await openCard(unitAt)
    await auto().getByRole("checkbox", { name: "Refill when low" }).check()
    assert((await auto().getByRole("alert").innerText()).includes("Log only is on for this shop"), "a refill on a shop in Log only says Log only stops it")
    await dialog().screenshot({ path: `${out}/store-blacksmith-refill-logonly-1440.png` })
    await auto().getByRole("switch").click()
    assert((await auto().getByRole("alert").innerText()).includes("Log only turns off when you save"), "the switch beside it turns Log only off with the save, and says so")
    await auto().getByLabel("Buy when below").fill("2500")
    await auto().getByRole("button", { name: "Save", exact: true }).click()
    await page.getByText("Saved.").waitFor()
    const refillSaved = (await pluginsOf()).eventShopBlacksmith
    assert(refillSaved?.enabled === true && refillSaved.options.shopLogOnly === false
        && isDeepStrictEqual(refillSaved.options.shopRefills, [{ shopPackage: unitItem.pid, shopBelow: 2500, shopPacks: 1 }]),
        `the refill row and Log only off are saved in the Master Blacksmith's settings (${JSON.stringify(refillSaved)})`)
    await page.keyboard.press("Escape")
    await dialog().waitFor({ state: "detached" })
    await page.waitForFunction(pid => [...document.querySelectorAll(".gge-store-card-auto")].some(el => el.textContent === "Refills below 2,500"), unitItem.pid, { timeout: 15_000 }).catch(() => {})
    assert((await cards().nth(unitAt).innerText()).includes("Refills below 2,500"), "the card says when it refills")
    await openCard(unitAt)
    assert(await auto().getByRole("alert").count() === 0 && await auto().getByRole("switch").count() === 0, "with Log only off, the note and its switch are left out")
    await page.keyboard.press("Escape")
    await dialog().waitFor({ state: "detached" })
    if (plainItem) {
        await page.goto(`${base}/store?tab=goldToken`)
        await cards().first().waitFor()
        await openCard(at(plainItem.pid))
        assert(await auto().getByRole("checkbox", { name: "Refill when low" }).isDisabled() && await auto().getByText("This package holds no troops or tools to count").count() === 1,
            "a package with nothing to count can't be set to refill, and says why")
        await page.keyboard.press("Escape")
        await dialog().waitFor({ state: "detached" })
    }
    await rpc(page, "accounts/update", { id: ironhold.id, plugins: otherPlugins })

    await page.goto(`${base}/store/kingsMarket`)
    await page.locator(".gge-store-service").first().waitFor()
    assert(await page.locator(".gge-store-service").count() === 4, "the King's Market lists its services")
    const food = page.getByRole("article", { name: "Food overseer" })
    const foodText = (await food.innerText()).replace(/\s+/g, " ")
    assert(foodText.includes("Price not known yet") && foodText.includes("76d 19h left"), `the food overseer says its price isn't known yet and how long it has left (${foodText})`)
    assert((await page.getByRole("article", { name: /Drill instructor/ }).innerText()).includes("4d left"), "a running service shows its time left")
    assert((await page.locator(".gge-store-head").innerText()).includes("1,284"), "the head shows the ruby balance")
    await axe(page, "store kings market 1440")
    await shot("kings-market")
    await page.getByRole("article", { name: /Marauder/ }).getByRole("button").click()
    await dialog().waitFor()
    assert((await costText()).startsWith("Spends 990 rubies"), `the Hire dialog says what it spends (${await costText()})`)
    await act("Cancel").click()
    await dialog().waitFor({ state: "detached" })
    assert(calls.hire.length === 0, "cancelling the confirm hired nothing")
    await page.getByRole("article", { name: /Marauder/ }).getByRole("button").click()
    script.push(bought(1_284 - 990))
    await act("Hire").click()
    await dialog().getByText(/^Bought\. New balance: 294/).waitFor()
    assert(calls.hire.length === 1 && calls.hire[0].service === "marauder" && calls.hire[0].expectedPrice === 990, `Hire sent the service at the price the player saw (${JSON.stringify(calls.hire[0])})`)
    await act("Close").click()
    await page.getByRole("article", { name: "Food overseer" }).getByRole("button").click()
    assert(await act("Extend").isDisabled() && await dialog().getByText("Price not known yet").count() >= 1, "Hire is off for the food overseer, with the reason")
    await act("Cancel").click()
    await page.getByRole("link", { name: "Automate this shop" }).click()
    await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/account/overseers`)
    await page.locator(".gge-panel-foot").waitFor()
    assert(true, "the King's Market's Automate link opens the Overseers panel")

    await page.goto(`${base}/store?tab=goldToken`)
    await cards().first().waitFor()
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "stopped" })
    await storeActualState({ accountName: "Ironhold", state: "stopped" })
    await page.getByText("Bot is stopped · start it to see and buy").waitFor({ timeout: 20_000 })
    assert(await page.getByRole("button", { name: /Start the bot$/ }).count() >= 1, "the stopped banner has Start")
    assert(await cards().count() === gold.length && (await page.locator(".gge-store-head").innerText()).includes("100,000"), "a stopped bot still shows the balances and the last read's cards")
    assert(await page.getByRole("button", { name: "Refresh" }).isEnabled(), "Refresh stays on for an event shop while the bot is stopped, since the server's shared lists can be read")
    await openCard(at(BOUGHT))
    assert(await act("Buy").isDisabled() && await dialog().getByText("Bot is stopped").count() >= 1, "Buy is off with the reason while the bot is stopped")
    await axe(page, "store stopped 1440")
    await page.screenshot({ path: `${out}/store-stopped-1440.png` })
    await act("Cancel").click()
    assert(calls.buy.length === 5 && calls.hire.length === 1, "no buy or hire reached the API: every one was answered by the route")

    await page.unroute("**/rpc/store/read")
    await page.unroute("**/rpc/store/buy")
    await page.unroute("**/rpc/store/hire")

    const sharedEndsAt = Date.now() + (2 * 24 + 4) * 3600_000 + 120_000
    const blacksmithPids = String(capture.sei.find(entry => entry.EID == SHOPS.blacksmith.event).PIDS).split(",").map(Number)
    await storeShopList({ accountName: "Ironhold", eventId: SHOPS.blacksmith.event, entry: { PIDS: blacksmithPids }, endsAt: sharedEndsAt, seenAt: Date.now() - 2 * 3600_000 - 60_000 })
    await storeShopList({ accountName: "Ironhold", eventId: SHOPS.armourer.event, entry: null })
    await insertResources({ accountName: "Ironhold", resources: { ...resourcesBefore, playerLevel: 70, legendLevel: 50, resources: balances } })
    const stopDesk = await startStoreDesk({ packages, eventRows: new Map(capture.events.map(row => [Number(row.eventID), row])), caps: new Map(Object.entries(caps)) })
    try {
        const sharedLine = "Lists from 2 hours ago, read by a bot on this server. Start the bot to buy."
        const [sharedReply] = await Promise.all([page.waitForResponse(res => res.url().endsWith("/rpc/store/read"), { timeout: 30_000 }), page.goto(`${base}/store?tab=goldToken`)])
        assert(sharedReply.status() === 200, `the real store/read answers a stopped bot through the runner's StoreDesk (${sharedReply.status()})`)
        await page.getByText(sharedLine).waitFor()
        assert(await page.getByRole("button", { name: /Start the bot$/ }).count() >= 1, "the shared lists' banner says when a bot on the server read them, and has Start")
        await cards().first().waitFor()
        const sharedInner = (await page.locator(".gge-store-tabs [role=tab]").allInnerTexts()).map(label => label.trim())
        assert(JSON.stringify(sharedInner) === JSON.stringify(expectedInner), `the shared lists give the Master Blacksmith its eight tabs (${sharedInner.join(", ")})`)
        assert(await cards().count() === gold.length, `the gold tab shows the ${gold.length} packages for Ironhold's level 70 and legend level 50 (${await cards().count()})`)
        assert(await page.getByText(/^Ends in 2d 4h$/).count() === 1, "the shared list says when the event ends")
        assert((await page.locator(".gge-store-head").innerText()).includes("100,000"), "the balance is Ironhold's own, from its last report")
        assert(await page.getByRole("button", { name: "Refresh" }).isEnabled(), "Refresh reads the shared lists again")
        await openCard(at(BOUGHT))
        assert(await act("Buy").isDisabled() && await dialog().getByText("Bot is stopped").count() >= 1, "Buy is off with the stopped reason on a card from the shared lists")
        await axe(page, "store shared 1440")
        await page.screenshot({ path: `${out}/store-shared-read-only-1440.png` })
        await act("Cancel").click()
        await shot("shared")
        await page.goto(`${base}/store?tab=goldToken`)
        await page.getByText(sharedLine).waitFor()

        const [armourerReply] = await Promise.all([page.waitForResponse(res => res.url().endsWith("/rpc/store/read"), { timeout: 30_000 }), page.getByRole("tab", { name: "Armourer", exact: true }).click()])
        await page.waitForURL(url => url.pathname === `/a/${ironhold.id}/store/armourer`)
        await page.getByText("Start the bot to see what this shop sells.").waitFor()
        assert(armourerReply.status() === 409 && await page.getByText("Not running now").count() === 0 && await page.getByText(sharedLine).count() === 0,
            `a shop no bot on the server has listed reads as the bot stopped, not as closed (${armourerReply.status()})`)
        const kingsReads = []
        const onRequest = request => { if (request.url().endsWith("/rpc/store/read")) kingsReads.push(request.url()) }
        page.on("request", onRequest)
        await page.goto(`${base}/store/kingsMarket`)
        await page.getByText("Start the bot to see what this shop sells.").waitFor()
        page.off("request", onRequest)
        assert(kingsReads.length === 0, "the King's Market, which no event lists, asks nothing of the API while the bot is stopped")
    } finally {
        await stopDesk()
        await storeShopList({ accountName: "Ironhold", eventId: SHOPS.blacksmith.event, entry: null })
    }

    await page.goto(`${base}/store?tab=goldToken`)
    await page.getByText("Bot is stopped · start it to see and buy").waitFor()
    await page.locator(".gge-store .ant-empty").first().waitFor()
    assert(await cards().count() === 0 && await page.getByText("Start the bot to see what this shop sells.").count() === 1, "with no runner to answer and no read cached, a stopped bot shows the prompt to start it")
    await shot("stopped")
    await rpc(page, "accounts/setDesiredState", { ids: [ironhold.id], state: "running" })
    await storeActualState({ accountName: "Ironhold", state: "running" })
    const [reply] = await Promise.all([page.waitForResponse(res => res.url().endsWith("/rpc/store/read"), { timeout: 30_000 }), page.goto(`${base}/store`)])
    assert(reply.status() === 409, `the real store/read answers 409 for a bot the runner doesn't have (${reply.status()})`)
    await page.getByText("The bot is stopped. Start it and try again.").waitFor()
    assert(true, "the page says the bot is stopped in the API's own words")
    await insertResources({ accountName: "Ironhold", resources: resourcesBefore })
    await storeActualState({ accountName: "Ironhold", state: "running" })
}

;(async () => {
    const browser = await chromium.launch()
    if (["build", "repairs", "berimond"].includes(process.env.DRIVE_ONLY)) {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        if (process.env.DRIVE_ONLY === "build") {
            await driveBuild(demo)
            await driveBuildSupply(demo)
            await driveRepairs(demo)
        }
        if (process.env.DRIVE_ONLY === "repairs")
            await driveRepairs(demo)
        else
            await driveBerimond(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "troops-short") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveTroopsShort(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "camp-advisors") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveCampAdvisors(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "storm-armies") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveStormArmies(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "settings-file") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveLogScrollAndSettingsFile(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "refinery") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveRefinery(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "new-modules") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveNewModules(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "troop-transfer") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveTroopTransfer(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "rift-raid") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveRiftRaid(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "blade-coast") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveBladeCoast(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-narrow") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveAccountCardsNarrow(demo)
        await driveUxNarrow(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-armourer") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxArmourer(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "recruit-tools") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveRecruitTools(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "session") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveSessionGains(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "problems") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveProblems(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "castle-units") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveCastleUnits(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "live-view") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveLiveView(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "live-map") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveLiveMap(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "wheel-spin") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxWheel(demo)
        await driveWheelWinnings(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "game-presets") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveGamePresets(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-autobuy") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxAutobuy(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-startstop") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxStartStop(demo, browser)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-commanders") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxCommanders(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-commander-map") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxCommanderMap(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "gge-tracker") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveGgeTracker(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-account-settings") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxAccountSettings(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "towers") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveTowers(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "event-camps") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveEventCamps(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "storm-food") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveStormFood(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "phase-c") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await drivePhaseC(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "ux-waves") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveUxWaves(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "wave-targets") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveWaveTargets(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "armies") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveArmies(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "glory-settings") {
        const demo = await browser.newPage({ viewport: { width: 1280, height: 860 } })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveGlorySettings(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "billing") {
        await driveBilling(browser)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "phase4" || process.env.DRIVE_ONLY === "palette") {
        const demo = await browser.newPage({ viewport: { width: 1280, height: 860 } })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        if (process.env.DRIVE_ONLY === "palette") {
            await drivePalette(demo, browser)
            await browser.close()
            return console.log(`evidence: ${out}`)
        }
        await driveAccountCards(demo)
        await driveOverview(demo)
        await driveProblems(demo)
        await driveErrorSplit(demo)
        await driveDashboardHome(demo, browser)
        await drivePalette(demo, browser)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "search-crash") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveSearchCrash(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "command-center") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveCommandCenter(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "store") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveStore(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "sidebar") {
        const demo = await browser.newPage({ viewport: { width: 1440, height: 900 } })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveSidebar(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "station-settings") {
        const demo = await browser.newPage({ viewport: { width: 1280, height: 860 } })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveStationSettings(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "daily-chores") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveDailyChores(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "panel") {
        const demo = await browser.newPage({ viewport: WIDE_VIEW })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await drivePanel(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "group-pages") {
        const demo = await browser.newPage({ viewport: { width: 1280, height: 860 } })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await driveGroupPages(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    if (process.env.DRIVE_ONLY === "plugin-settings") {
        const demo = await browser.newPage({ viewport: { width: 1280, height: 860 } })
        await demo.goto(`${CLIENT_URL}/login`)
        await demo.getByLabel("Username or email").fill("demo")
        await demo.getByLabel("Password").fill("demo-password")
        await demo.getByRole("button", { name: "Sign in" }).click()
        await demo.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await drivePluginSettings(demo)
        await browser.close()
        return console.log(`evidence: ${out}`)
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    const name = "u" + Date.now().toString(36)
    await page.goto(`${CLIENT_URL}/signup`)
    await page.getByRole("heading", { name: "Join the campaign" }).waitFor()
    await axe(page, "signup")
    assert(await page.getByLabel("Invite code").count() === 0, "signup asks for no invite code")
    const top = label => page.getByLabel(label, { exact: true }).evaluate(el => Math.round(el.getBoundingClientRect().top))
    assert(await top("Password") === await top("Confirm password"), "password and confirm share a row on a wide screen")
    await page.screenshot({ path: `${out}/client-signup-1280.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    assert(await top("Password") < await top("Confirm password"), "password and confirm stack at 390 px")
    assert(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) === 0, "no horizontal overflow on signup at 390")
    await page.screenshot({ path: `${out}/client-signup-390.png`, fullPage: true })
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.getByLabel("Username").fill(name)
    await page.getByLabel("Email").fill(`${name}@example.test`)
    await page.getByLabel("Password", { exact: true }).fill("a-strong-password")
    await page.getByLabel("Confirm password").fill("a-different-password")
    await page.getByRole("button", { name: "Create account" }).click()
    await page.getByText("The passwords don't match").waitFor()
    assert(true, "mismatched passwords are caught before submitting")
    await page.getByLabel("Confirm password").fill("a-strong-password")
    await page.getByRole("button", { name: "Create account" }).click()
    await page.getByText("Tick the box to create your account").waitFor()
    assert(true, "signing up without accepting the terms is stopped, with the reason beside the box")
    await page.getByRole("checkbox", { name: /18 or older/ }).check()
    await page.getByRole("button", { name: "Create account" }).click()

    await page.getByText("Confirm your email", { exact: true }).waitFor()
    assert(await page.getByText("No accounts yet").count() === 0, "an unverified player sees the email gate, not the roster")
    await axe(page, "email gate")
    await page.screenshot({ path: `${out}/client-email-gate-1280.png` })
    const verifyPage = await browser.newPage()
    await verifyPage.goto(emailedLink(`${name}@example.test`))
    await verifyPage.getByText("Email verified").waitFor()
    await verifyPage.close()
    await page.reload()
    await page.getByText("No accounts yet").waitFor()
    assert(await page.getByText("Confirm your email", { exact: true }).count() === 0, "the roster opens once the emailed link is opened")
    await axe(page, "empty dashboard")

    const bell = page.getByRole("button", { name: "Notifications, 0 unread", exact: true })
    await bell.click()
    await page.getByText("Nothing yet. You'll hear here when a bot stops and needs you.").waitFor()
    assert(await page.getByRole("button", { name: "Mark all read" }).isDisabled(), "the bell opens an empty list for a new player, with nothing to mark read")
    await axe(page, "empty notifications")
    await page.keyboard.press("Escape")

    await sidebar(page, "Settings")
    await page.getByRole("heading", { name: "Change password" }).waitFor().catch(() => {})
    const emailWhen = what => page.getByRole("switch", { name: `Email me when ${what}` })
    const emailsOn = async () => Promise.all(["the game bans an account", "the game rejects an account's password", "a bot is stopped after repeated crashes", "the shutoff timer stops a bot"]
        .map(async what => await emailWhen(what).getAttribute("aria-checked") === "true"))
    await page.waitForFunction(() => document.querySelectorAll("[role=switch]:not([disabled])").length >= 4)
    assert((await emailsOn()).join() === "true,true,true,false", "email alerts default to on for bans, rejected passwords and crash loops, off for the shutoff timer")
    assert(await emailWhen("a player attacks one of my castles (Auto Station)").getAttribute("aria-checked") === "false"
        && await emailWhen("Auto Station moves troops out or opens the gates").getAttribute("aria-checked") === "false", "the two Auto Station emails start off")
    let saves = 0
    page.on("response", response => { if (response.url().includes("/rpc/account/notificationPrefs")) saves++ })
    await emailWhen("the game bans an account").click()
    await emailWhen("the shutoff timer stops a bot").click()
    for (let waited = 0; saves < 2 && waited < 10_000; waited += 100) await page.waitForTimeout(100)
    await page.reload()
    await page.waitForFunction(() => document.querySelectorAll("[role=switch]:not([disabled])").length >= 4)
    assert((await emailsOn()).join() === "false,true,true,true", "the email switches keep their positions across a reload")
    await page.getByLabel("Current password").fill("a-strong-password")
    await page.getByLabel("New password", { exact: true }).fill("another-strong-password")
    await page.getByLabel("Confirm new password").fill("another-strong-password")
    await page.getByRole("button", { name: "Change password" }).click()
    await page.getByText("Password changed").waitFor()
    await axe(page, "settings")
    assert(true, "Settings changes the password")
    await sidebar(page, "Overview")

    const resetPage = await browser.newPage()
    await resetPage.goto(`${CLIENT_URL}/forgot-password`)
    await resetPage.getByLabel("Email").fill(`${name}@example.test`)
    await resetPage.getByRole("button", { name: "Send reset link" }).click()
    await resetPage.getByText("a reset link is on its way").waitFor()
    await resetPage.goto(emailedLink(`${name}@example.test`))
    await resetPage.getByLabel("New password", { exact: true }).fill("third-strong-password")
    await resetPage.getByLabel("Confirm new password").fill("third-strong-password")
    await resetPage.getByRole("button", { name: "Change password" }).click()
    await resetPage.getByText("Password changed").first().waitFor()
    await resetPage.goto(`${CLIENT_URL}/login`)
    await resetPage.getByLabel("Username or email").fill(`${name}@example.test`)
    await resetPage.getByLabel("Password").fill("third-strong-password")
    await resetPage.getByRole("button", { name: "Sign in" }).click()
    await resetPage.getByText("No accounts yet").waitFor()
    assert(true, "forgot password, reset link, then sign in by email with the new password")
    await resetPage.close()
    await page.reload()
    await page.getByRole("heading", { name: "Sign in" }).waitFor()
    assert(true, "the reset signed the first browser out")
    await page.goto(`${CLIENT_URL}/login`)
    await page.getByLabel("Username or email").fill(name)
    await page.getByLabel("Password").fill("third-strong-password")
    await page.getByRole("button", { name: "Sign in" }).click()
    await page.getByText("No accounts yet").waitFor()

    await page.getByRole("button", { name: "Add your first account" }).click()
    await page.getByLabel("Game account name").fill(`Storm${name}`)
    await page.getByLabel("Server").click()
    await page.keyboard.type("Germany")
    await page.locator(".ant-select-item-option", { hasText: "Germany 1" }).click()
    await page.getByLabel("Game password").fill("hunter2")
    await openGroup(page, "Production & upkeep")
    for (const plugin of ["Daily login bonus", "Tax collector"]) {
        const toggle = page.getByRole("switch", { name: `Enable ${plugin}` })
        assert(await toggle.count() === 1 && !(await toggle.isChecked()), `the ${plugin} plugin is listed and off for a new account`)
        const pluginRow = toggle.locator("xpath=ancestor::div[2]")
        assert(await pluginRow.getByRole("button", { name: "Settings" }).count() === 0, `the ${plugin} plugin has no options to set`)
    }
    await page.getByRole("switch", { name: "Enable Daily login bonus" }).click()
    await page.getByRole("switch", { name: "Enable Tax collector" }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${out}/10-add-account-chore-plugins.png` })
    await page.screenshot({ path: `${out}/10-add-account.png` })
    await axe(page, "add-account drawer")
    await page.getByRole("button", { name: "Add account", exact: true }).last().click()
    await page.waitForTimeout(1500)
    const alerts = await page.getByRole("alert").allTextContents()
    const fieldErrors = await page.locator(".ant-form-item-explain-error").allTextContents()
    if (alerts.length || fieldErrors.length) console.log("form errors:", alerts, fieldErrors)
    await page.getByText(`Storm${name} added`).first().waitFor()
    await drawerClosed(page)
    const row = page.getByRole("article", { name: new RegExp(`Storm${name}`) })
    await row.waitFor()
    assert(await row.getByText("Stopped").isVisible(), "new account shows as stopped")
    assert(await page.getByRole("button", { name: "Add account", exact: true }).first().isDisabled(), "Add account is disabled at the one-bot limit")
    assert(await page.getByText("Your plan allows 1 bot. Remove one to add another.").first().isVisible(), "the limit is explained on the page")
    await page.screenshot({ path: `${out}/10b-at-bot-limit.png` })
    const refused = await page.evaluate(async serverId => {
        const res = await fetch("/rpc/accounts/create", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json: { name: "OneTooMany", serverId, password: "x" } }) })
        const body = (await res.json()).json
        return { status: res.status, code: body?.code, data: body?.data, message: body?.message }
    }, 27)
    assert(refused.status === 403 && refused.code === "FORBIDDEN", "calling the API directly for a second bot is refused (FORBIDDEN)")
    assert(refused.data?.code === "PLAN_LIMIT" && refused.data.params?.context === "add" && refused.data.params.count === 1, `the refusal carries its code and params (${JSON.stringify(refused.data)})`)
    assert(refused.message === "Your plan allows 1 bot. Remove one to add another.", "and the English text, written from the errors catalog")

    await row.getByRole("button", { name: "Start" }).click()
    await row.getByRole("button", { name: "Stop" }).waitFor()
    assert(true, "Start flips to Stop at once (optimistic)")
    await page.reload()
    await page.getByRole("article", { name: new RegExp(`Storm${name}`) }).getByRole("button", { name: "Stop" }).waitFor()
    assert(true, "desired state persisted across reload")
    const liveStatus = await page.evaluate(async () => (await fetch("/rpc/realtime/connectionToken", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status)
    if (liveStatus === 200) {
        // browser.newPage() owns its context, so the second tab is a context that shares the first one's session cookie.
        const tab = await (await browser.newContext({ storageState: await page.context().storageState() })).newPage()
        const events = []
        tab.on("websocket", ws => ws.on("framereceived", frame => events.push(String(frame.payload))))
        await tab.goto(CLIENT_URL)
        const tabRow = tab.getByRole("article", { name: new RegExp(`Storm${name}`) })
        await tabRow.getByRole("button", { name: "Stop" }).waitFor()
        await tab.waitForTimeout(1000)
        await row.getByRole("button", { name: "Stop" }).click()
        await tabRow.getByRole("button", { name: "Start" }).waitFor({ timeout: 5000 })
        assert(events.some(frame => /"kind": ?"account"/.test(frame) && /"desiredState": ?"stopped"/.test(frame)), "a second tab shows the stop live, from a websocket event")
        assert(await tab.getByRole("status").locator(".ant-tag").count() === 0, "no Reconnecting badge while live")
        await tab.close()
    } else {
        assert(liveStatus === 501, "Centrifugo isn't running, so the API says live updates are off (the second-tab check is skipped)")
        await row.getByRole("button", { name: "Stop" }).click()
    }
    await row.getByRole("button", { name: "Start" }).waitFor()

    await editAccount(page, `Storm${name}`)
    await page.getByRole("tab").nth(1).click()
    await openGroup(page, "Production & upkeep")
    assert(await page.getByRole("switch", { name: "Enable Daily login bonus" }).isChecked(), "the Daily login bonus plugin turned on at creation is still on when the account is reopened")
    assert(!(await page.getByRole("switch", { name: "Enable Tax collector" }).isChecked()), "the Tax collector plugin left off is still off")
    await page.getByLabel("Game account name").fill(`Storm${name} Keep`)
    await page.getByRole("button", { name: "Cancel" }).click()
    await page.getByRole("dialog", { name: "Discard your changes?" }).waitFor()
    assert(true, "closing with unsaved edits asks first")
    await page.getByRole("button", { name: "Keep editing" }).click()
    await page.getByRole("button", { name: "Save changes" }).click()
    await page.getByText(`Storm${name} Keep saved`).waitFor()
    await page.getByRole("article", { name: new RegExp(`Storm${name} Keep`) }).waitFor()
    assert(true, "rename saved and shown")

    await page.getByRole("article", { name: new RegExp(`Storm${name} Keep`) }).getByRole("checkbox").check()
    await page.getByRole("button", { name: "Remove" }).click()
    await page.getByText("Remove 1 account?").first().waitFor()
    await page.screenshot({ path: `${out}/11-remove-confirm.png` })
    await page.getByRole("button", { name: "Remove", exact: true }).last().click()
    await page.getByText("No accounts yet").waitFor()
    assert(true, "remove asks to confirm, then the roster is empty again")

    const gale = `Gale${name}`
    await page.getByRole("button", { name: "Add your first account" }).click()
    await addAccount(page, gale)
    assert(await page.getByRole("button", { name: "Add account", exact: true }).first().isDisabled(), "Add account is disabled again at the limit")
    await openMenu(page, gale)
    await page.getByRole("menuitem", { name: `Add event twin for ${gale}` }).click()
    await page.getByText(`Add event twin for ${gale}`, { exact: true }).waitFor()
    assert(await page.getByLabel("Game account name").inputValue() === gale, "the twin drawer is prefilled with the main's name")
    assert(await page.getByRole("switch", { name: "External event account" }).isChecked(), "the twin drawer has External event on")
    assert(await page.locator('.ant-select-content[title="Germany 1"]').count() > 0, "the twin drawer is prefilled with the main's server")
    await axe(page, "add-twin drawer")
    await page.getByLabel("Game password").fill("hunter2")
    await page.getByRole("button", { name: "Add account", exact: true }).last().click()
    await page.getByText(`${gale} added`).first().waitFor()
    await drawerClosed(page)
    const galeRows = page.getByRole("article", { name: new RegExp(gale) })
    await galeRows.nth(1).waitFor()
    assert(await galeRows.count() === 2, "the event twin was added at the limit")
    const accountsStat = await page.locator(".gge-kpi-card").filter({ hasText: /^\s*Accounts\s*\d/ }).textContent()
    assert(/Accounts\s*1\s*\/\s*1/.test(accountsStat), `the counter counts the main only (${accountsStat})`)
    const twinRow = page.getByRole("article").filter({ hasText: "event" })
    assert(await twinRow.getByRole("button", { name: `Start ${gale}` }).isEnabled(), "the twin can be started")
    await openMenu(page, gale)
    assert(await page.getByRole("menuitem", { name: `Add event twin for ${gale}` }).count() === 0 && await page.getByRole("menuitem", { name: `Edit ${gale}` }).count() === 1, "a main that has its twin offers no second one")
    await page.keyboard.press("Escape")
    await page.screenshot({ path: `${out}/12-event-twin-at-limit.png` })

    const WIDE = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 }
    const overflowOf = target => target.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    // A resize is laid out after a moment, longer on a loaded machine, so the page gets 3 s to fit before this counts as overflow.
    const noOverflow = async (target, what) => {
        for (let waited = 0; waited < 3000 && await overflowOf(target) !== 0; waited += 200) await target.waitForTimeout(200)
        assert(await overflowOf(target) === 0, `no horizontal overflow on ${what} at 390`)
    }
    /** A screenshot at 1440 and at 390, with the overflow check at 390. Leaves the page wide. */
    const bothWidths = async (target, file, what) => {
        await target.setViewportSize(WIDE)
        await target.screenshot({ path: `${out}/${file}-1440.png`, fullPage: true })
        await target.setViewportSize(PHONE)
        await target.waitForTimeout(300)
        await noOverflow(target, what)
        await target.screenshot({ path: `${out}/${file}-390.png`, fullPage: true })
        await target.setViewportSize(WIDE)
    }

    const mainRow = galeRows.first()
    await mainRow.getByRole("button", { name: `Start ${gale}` }).click()
    await mainRow.getByRole("button", { name: "Stop" }).waitFor()
    const drawer = page.getByRole("dialog")
    const scheduleSwitch = drawer.getByRole("switch", { name: "Run on a schedule" })
    // Sorted by plugin, because the API lists them in the database's row order, which an update can change.
    const pluginsOf = async () => { const plugins = (await rpc(page, "accounts/list")).find(a => a.name === gale).plugins; return JSON.stringify(Object.fromEntries(Object.entries(plugins).sort(([a], [b]) => a.localeCompare(b)))) }
    let pluginsBefore
    const openSchedule = async () => {
        pluginsBefore ??= await pluginsOf()
        await editAccount(page, gale)
        await drawer.getByRole("tab", { name: "Schedule" }).click()
        await scheduleSwitch.waitFor()
    }
    const windowBox = n => drawer.getByRole("group", { name: `Window ${n}`, exact: true })
    const setTime = async (n, label, value) => {
        const input = windowBox(n).getByLabel(label, { exact: true })
        await input.click()
        await input.fill(value)
        await input.press("Enter")
    }
    const nextStart = async () => (await drawer.getByText(/^Next start: /).innerText()).match(/^Next start: (\w{3} \d\d:\d\d) \(your time\)$/)[1]
    await openSchedule()
    assert(!(await scheduleSwitch.isChecked()) && await drawer.getByText("Without a schedule the bot runs whenever it is started.").isVisible(), "an account starts with no schedule")
    await scheduleSwitch.click()
    const { zone, hour } = await page.evaluate(() => ({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, hour: new Date().getHours() }))
    assert(await drawer.locator(`.ant-select-content[title="${zone}"]`).count() === 1, `the time zone defaults to the browser's (${zone})`)
    // Two to three hours from now, so the account is outside its window whatever the time of day.
    const clock = hours => `${String((hour + hours) % 24).padStart(2, "0")}:15`
    await setTime(1, "From", clock(2))
    await setTime(1, "to", clock(3))
    await drawer.getByRole("slider").focus()
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight")
    assert(await drawer.getByText("Vary start and stop times by up to 15 minutes each day").isVisible(), "the jitter slider says how far times vary")
    await drawer.getByRole("button", { name: "Add window" }).click()
    await setTime(2, "From", "23:00")
    await setTime(2, "to", "01:00")
    assert(await windowBox(2).getByText("ends next day").isVisible(), "a window that ends at or before its start says it ends next day")
    await axe(page, "schedule tab")
    await bothWidths(page, "15-schedule-tab", "the Schedule tab")
    await setTime(2, "to", "23:00")
    assert(await windowBox(2).getByRole("alert").innerText() === "A window can't start and end at the same time", "a window that starts and ends at the same time is flagged")
    assert(await drawer.getByText(/^Next start: /).count() === 0, "an invalid schedule shows no preview")
    await drawer.getByRole("button", { name: "Save changes" }).click()
    await drawer.getByText("Fix the schedule before saving").waitFor()
    assert(await drawer.isVisible(), "an invalid schedule isn't saved")
    await drawer.getByRole("button", { name: "Remove window 2" }).click()
    assert(await windowBox(2).count() === 0, "a window can be removed")
    const when = await nextStart()
    assert(true, `the preview reads "Next start: ${when} (your time)"`)
    await drawer.getByRole("button", { name: "Save changes" }).click()
    await page.getByText(`${gale} saved`).waitFor()
    await drawerClosed(page)
    {
        const afterPlugins = await pluginsOf()
        if (afterPlugins !== pluginsBefore) {
            const a = JSON.parse(pluginsBefore), b = JSON.parse(afterPlugins)
            console.log("plugin settings differ:", Object.keys({ ...a, ...b }).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(k => `${k}: ${JSON.stringify(a[k])} -> ${JSON.stringify(b[k])}`))
        }
    }
    assert(await pluginsOf() === pluginsBefore, "saving from the Schedule tab, without opening Settings, leaves the account's plugin settings as they were")
    const sleeping = mainRow.getByText(`Sleeping until ${when}`)
    await sleeping.waitFor()
    assert(true, `the started account's row shows "Sleeping until ${when}", the time the preview gave`)
    // The tag fades from the colour of the state it replaced, so the colour is read once the fade is over.
    const tagColour = () => sleeping.evaluate(el => getComputedStyle(el.closest(".ant-tag")).color)
    for (let i = 0; i < 20 && await tagColour() !== "rgb(94, 80, 184)"; i++) await page.waitForTimeout(100)
    assert(await tagColour() === "rgb(94, 80, 184)", "sleeping has its own calm colour, not the error one")
    assert(await twinRow.getByText("Sleeping").count() === 0, "the event twin doesn't follow its main's schedule")
    await bothWidths(page, "16-sleeping-row", "the roster with a sleeping account")
    await page.reload()
    await mainRow.getByText(`Sleeping until ${when}`).waitFor()
    await openSchedule()
    assert(await drawer.getByText(`Sleeping until ${when}`).isVisible(), "the drawer shows the same sleeping status")
    assert(await scheduleSwitch.isChecked()
        && await windowBox(1).getByLabel("From", { exact: true }).inputValue() === clock(2) && await windowBox(1).getByLabel("to", { exact: true }).inputValue() === clock(3)
        && await drawer.getByText("up to 15 minutes each day").isVisible() && await nextStart() === when, "the schedule survives a reload, and its preview still matches")
    await bothWidths(page, "17-sleeping-drawer", "the drawer of a sleeping account")
    await scheduleSwitch.click()
    await drawer.getByRole("button", { name: "Save changes" }).click()
    await page.getByText(`${gale} saved`).last().waitFor()
    await drawerClosed(page)
    await mainRow.getByText("Stopped").waitFor()
    assert(await mainRow.getByText("Sleeping").count() === 0, "turning the schedule off clears the sleeping state")
    await mainRow.getByRole("button", { name: "Stop" }).click()
    await mainRow.getByRole("button", { name: `Start ${gale}` }).waitFor()
    await page.setViewportSize({ width: 1280, height: 860 })

    await setMaxBots(name, 2)
    await page.reload()
    await page.getByRole("button", { name: "Add account", exact: true }).first().click()
    const hail = `Hail${name}`
    let hailStart
    await addAccount(page, hail, async () => {
        assert(await drawer.getByRole("tab").count() === 0 && !(await scheduleSwitch.isChecked()), "the add-account drawer offers a schedule as a section, off to begin with")
        await scheduleSwitch.click()
        await setTime(1, "From", clock(2))
        await setTime(1, "to", clock(3))
        const approximate = await drawer.getByText(/^Next start: /).innerText()
        assert(new RegExp(`^Next start: about \\w{3} ${clock(2)} \\(your time\\)\\. It varies by up to 10 minutes; the exact time shows once the account is added\\.$`).test(approximate),
            `before the account exists the preview gives the set time and says it varies ("${approximate}")`)
        await axe(page, "add-account drawer with a schedule")
        await bothWidths(page, "18-new-account-schedule", "the add-account drawer with a schedule")
        await page.setViewportSize({ width: 1280, height: 860 })
        await drawer.getByRole("slider").focus()
        for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft")
        await drawer.getByText("Vary start and stop times by up to 0 minutes each day").waitFor()
        hailStart = await nextStart()
        assert(hailStart.endsWith(clock(2)), `with no variation the preview is exact: "Next start: ${hailStart} (your time)"`)
    })
    const newRow = page.getByRole("article", { name: new RegExp(hail) })
    await newRow.getByRole("button", { name: `Start ${hail}` }).click()
    await newRow.getByText(`Sleeping until ${hailStart}`).waitFor()
    assert(true, `an account added with a schedule and then started shows "Sleeping until ${hailStart}" on its row`)
    assert(/Need attention\s*0/.test(await page.locator(".gge-kpi-card").filter({ hasText: "Need attention" }).textContent()), "a sleeping account isn't counted under Need attention")
    await page.screenshot({ path: `${out}/19-new-account-sleeping.png` })
    await newRow.getByRole("button", { name: "Stop" }).click()
    await newRow.getByRole("button", { name: `Start ${hail}` }).waitFor()
    await setMaxBots(name, 1)
    await page.reload()
    const hailRow = page.getByRole("article", { name: new RegExp(hail) })
    await hailRow.getByText("Over plan limit").waitFor()
    assert(await hailRow.getByRole("button", { name: `Start ${hail}` }).isDisabled(), "after the admin lowers the limit the newest account shows Over plan limit with Start disabled")
    assert(await galeRows.first().getByRole("button", { name: `Start ${gale}` }).isEnabled(), "the oldest account can still start")
    await page.locator(".gge-alert", { hasText: "1 account is stopped: your plan allows 1." }).waitFor()
    assert(true, "a banner under the header explains the over-limit account")
    await hailRow.getByText("Over plan limit").hover()
    await page.getByRole("tooltip").filter({ hasText: "Your plan runs your oldest bot" }).waitFor()
    assert(true, "the over-limit state explains itself in a tooltip")
    await page.screenshot({ path: `${out}/13-over-plan-limit-1280.png` })
    await axe(page, "dashboard over limit")
    const startRefused = await page.evaluate(async accountName => {
        const post = (p, json) => fetch(`/rpc/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ json }) }).then(async r => ({ status: r.status, body: (await r.json()).json }))
        const list = (await post("accounts/list", {})).body
        return post("accounts/setDesiredState", { ids: [list.find(a => a.name === accountName).id], state: "running" })
    }, hail)
    assert(startRefused.status === 403 && startRefused.body.code === "FORBIDDEN", "calling the API to start the over-limit account is refused (FORBIDDEN)")
    // An open tooltip keeps its wide-screen position through a resize and would read as overflow.
    await page.mouse.move(0, 0)
    await page.getByRole("tooltip").filter({ hasText: "Your plan runs your oldest bot" }).waitFor({ state: "hidden" })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    assert(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) === 0, "no horizontal overflow on the over-limit dashboard at 390")
    await page.screenshot({ path: `${out}/13b-over-plan-limit-390.png`, fullPage: true })
    await axe(page, "dashboard over limit 390")
    const seeded = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage()
    await seeded.goto(`${CLIENT_URL}/login`)
    await seeded.getByLabel("Username or email").fill("demo")
    await seeded.getByLabel("Password").fill("demo-password")
    await seeded.getByRole("button", { name: "Sign in" }).click()
    await seeded.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
    await driveLogs(seeded)
    await driveOverview(seeded)
    await driveProblems(seeded)
    await driveErrorSplit(seeded)
    await driveDashboardHome(seeded, browser)
    await drivePalette(seeded, browser)
    await driveSearchCrash(seeded)
    await driveSidebar(seeded)
    await driveUxNarrow(seeded)
    await driveUxStartStop(seeded, browser)
    await driveUxAutobuy(seeded)
    await driveUxWaves(seeded)
    await driveUxArmourer(seeded)
    await driveGroupPages(seeded)
    await driveStore(seeded)
    await driveUxWheel(seeded)
    await driveRecruitTools(seeded)
    await driveUxCommanders(seeded)
    await drivePluginSettings(seeded)
    await driveDailyChores(seeded)
    await seeded.goto(CLIENT_URL)
    await editAccount(seeded, "Ironhold")
    await seeded.getByRole("tab", { name: "Run history" }).click()
    await seeded.getByRole("dialog").getByText("Server restart").first().waitFor()
    assert(true, "the Run history tab lists the account's runs")

    const pl = JSON.parse(require("fs").readFileSync(path.join(__dirname, "../../../../packages/bot-core/locales/pl.json"), "utf8"))
    const plClient = JSON.parse(require("fs").readFileSync(path.join(__dirname, "../../../../packages/i18n/catalogs/pl/client.json"), "utf8"))
    const editIronholdPl = plClient["dashboard.edit"].replace("{{name}}", "Ironhold")
    const picker = seeded.locator('header button[aria-haspopup="dialog"]:has(.anticon-global)')
    const htmlAttr = attr => seeded.evaluate(a => document.documentElement.getAttribute(a), attr)
    await seeded.goto(`${CLIENT_URL}/settings`)
    await picker.click()
    await seeded.getByRole("option").first().waitFor()
    await axe(seeded, "language picker open")
    await seeded.keyboard.press("Escape")
    await seeded.locator(".ant-popover").waitFor({ state: "hidden" })
    await axe(seeded, "settings with the inline language list")
    await seeded.goto(CLIENT_URL)
    await seeded.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
    assert(await htmlAttr("lang") === "en" && await htmlAttr("dir") === "ltr", "the demo player starts in English, left to right")
    await picker.click()
    const options = seeded.getByRole("option")
    await options.first().waitFor()
    assert(await options.count() === 29, "the header picker lists Automatic and 28 languages")
    assert((await options.first().innerText()).startsWith("Automatic"), "Automatic comes first")
    await seeded.screenshot({ path: `${out}/26-language-picker-open.png` })
    await seeded.waitForFunction(() => { const popover = document.querySelector(".ant-popover"); return popover && getComputedStyle(popover).opacity === "1" })
    await seeded.screenshot({ path: `${out}/language-picker-open-settled.png` })
    await seeded.keyboard.press("Escape")
    await seeded.getByRole("listbox").waitFor({ state: "hidden" })
    assert(await picker.evaluate(el => el === document.activeElement), "Escape closes the picker and returns focus to its button")
    await picker.click()
    await seeded.getByRole("combobox", { name: "Search languages" }).fill("pol")
    assert(await options.count() === 1, "searching 'pol' leaves one language")
    await options.getByText("Polski").click()
    await seeded.waitForFunction(() => document.documentElement.lang === "pl")
    assert(await htmlAttr("lang") === "pl", "picking Polski sets <html lang=pl>")
    await seeded.getByRole("button", { name: editIronholdPl }).click()
    await seeded.getByRole("tab").nth(1).click()
    await openGroup(seeded, plClient["automation.group.shops"])
    const polishPlugin = seeded.getByRole("switch", { name: plClient["plugins.enable"].replace("{{label}}", pl.feast) })
    await polishPlugin.waitFor()
    assert(pl.feast !== "Feast", `a plugin name in the account drawer is Polish (${pl.feast})`)
    await seeded.screenshot({ path: `${out}/27-language-polish-drawer.png` })
    await seeded.reload()
    await seeded.getByRole("button", { name: editIronholdPl }).waitFor()
    assert(await htmlAttr("lang") === "pl" && await seeded.evaluate(() => localStorage.getItem("gge.locale")) === "pl", "the Polish choice survives a reload")

    await picker.click()
    await seeded.getByRole("combobox").fill("العر")
    await options.getByText("العربية").click()
    await seeded.waitForFunction(() => document.documentElement.dir === "rtl")
    assert(await htmlAttr("lang") === "ar" && await htmlAttr("dir") === "rtl", "picking العربية sets lang=ar and dir=rtl")
    await seeded.setViewportSize(PHONE)
    await seeded.waitForTimeout(400)
    await noOverflow(seeded, "the right-to-left dashboard")
    await seeded.screenshot({ path: `${out}/28-language-arabic-390.png`, fullPage: true })
    await seeded.setViewportSize({ width: 1280, height: 860 })

    await picker.click()
    await options.first().click()
    await seeded.waitForFunction(() => document.documentElement.dir === "ltr")
    assert(await seeded.evaluate(() => localStorage.getItem("gge.locale")) === "auto" && await htmlAttr("lang") === "en", "switching back to Automatic follows the browser (English) again")
    await seeded.close()

    if (!process.env.GEOIP_URL)
        console.log("skip: IP language detection (GEOIP_URL is not set; run stub-atlas.cjs and start pnpm dev with GEOIP_URL=http://127.0.0.1:8089)")
    else {
        // The stub maps every 93.x.x.x address to Italy. The dev proxy passes this header through to the API.
        const italian = () => browser.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { "X-Forwarded-For": "93.58.1.10" } })
        const htmlLang = target => target.evaluate(() => document.documentElement.lang)
        const savedLocale = target => target.waitForResponse(response => response.url().includes("/rpc/account/setLocale") && response.ok())
        const signInDemo = async target => {
            await target.getByLabel("Username or email").fill("demo")
            await target.getByLabel("Password").fill("demo-password")
            await target.getByRole("button", { name: "Sign in" }).click()
        }

        const first = await italian()
        const phone1 = await first.newPage()
        await phone1.goto(`${CLIENT_URL}/login`)
        await phone1.waitForFunction(() => document.documentElement.lang === "it")
        assert(await htmlLang(phone1) === "it", "a fresh browser with an Italian IP opens the sign-in page in Italian")
        const loginPicker = phone1.locator('button[aria-haspopup="dialog"]')
        await loginPicker.click()
        const rows = phone1.getByRole("option")
        await rows.first().waitFor()
        const automatic = await rows.first().innerText()
        assert(automatic.startsWith("Automatic") && automatic.includes("Italiano"), `the picker's Automatic row says Italiano is detected (${automatic.replace(/\n/g, " ")})`)
        await phone1.waitForFunction(() => { const popover = document.querySelector(".ant-popover"); return popover && getComputedStyle(popover).opacity === "1" })
        await phone1.screenshot({ path: `${out}/29-geoip-login-italian-picker.png` })
        await axe(phone1, "sign-in page in detected Italian, picker open")
        await phone1.keyboard.press("Escape")
        await phone1.locator(".ant-popover").waitFor({ state: "hidden" })

        await signInDemo(phone1)
        await phone1.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        assert(await htmlLang(phone1) === "it", "signing in as demo, who has no saved language, keeps the detected Italian")
        const header = phone1.locator('header button[aria-haspopup="dialog"]:has(.anticon-global)')
        await header.click()
        await phone1.getByRole("combobox", { name: "Search languages" }).fill("pol")
        const saved = savedLocale(phone1)
        await phone1.getByRole("option").getByText("Polski").click()
        await saved
        await phone1.waitForFunction(() => document.documentElement.lang === "pl")
        assert(await htmlLang(phone1) === "pl", "picking Polski switches the page and saves it to the account")
        await phone1.screenshot({ path: `${out}/30-geoip-polish-saved.png` })

        const second = await italian()
        const phone2 = await second.newPage()
        await phone2.goto(`${CLIENT_URL}/login`)
        await phone2.waitForFunction(() => document.documentElement.lang === "it")
        assert(await phone2.evaluate(() => localStorage.getItem("gge.locale")) === "auto", "a second fresh browser starts on Automatic, in Italian")
        await signInDemo(phone2)
        await phone2.waitForFunction(() => document.documentElement.lang === "pl")
        assert(await htmlLang(phone2) === "pl" && await phone2.evaluate(() => localStorage.getItem("gge.locale")) === "pl", "after sign-in the second device switches to the Polish saved to the account")
        await phone2.getByRole("link", { name: "Open Ironhold", exact: true }).first().waitFor()
        await phone2.screenshot({ path: `${out}/31-geoip-second-device-polish.png` })

        const reset = savedLocale(phone2)
        await phone2.locator('header button[aria-haspopup="dialog"]:has(.anticon-global)').click()
        await phone2.getByRole("option").first().click()
        await reset
        await phone2.waitForFunction(() => document.documentElement.lang === "it")
        assert(await phone2.evaluate(() => localStorage.getItem("gge.locale")) === "auto" && await htmlLang(phone2) === "it", "Automatic is saved back to the account and follows the IP again")
        await first.close()
        await second.close()
    }

    const signIn = async (target, login) => {
        await target.goto(`${CLIENT_URL}/login`)
        await target.getByLabel("Username or email").fill(login)
        await target.getByLabel("Password").fill("third-strong-password")
        await target.getByRole("button", { name: "Sign in" }).click()
    }
    const email = `${name}@example.test`, newEmail = `${name}-new@example.test`
    await page.setViewportSize(WIDE)
    await page.goto(`${CLIENT_URL}/settings`)
    await page.getByText("Delete account", { exact: true }).first().waitFor()
    assert(await page.getByText(`Your email is ${email}`).isVisible(), "Settings shows the current email on the Change email card")
    await axe(page, "settings self-service cards")
    await bothWidths(page, "20-settings-self-service", "Settings with the self-service cards")

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download my data" }).click()])
    const today = new Date().toISOString().slice(0, 10)
    assert(download.suggestedFilename() === `gge-bot-export-${name}-${today}.json`, `the export is saved as ${download.suggestedFilename()}`)
    const exportPath = `${out}/${download.suggestedFilename()}`
    await download.saveAs(exportPath)
    const exportText = require("fs").readFileSync(exportPath, "utf8")
    const exported = JSON.parse(exportText)
    assert(["profile", "accounts", "pluginSettings", "runs", "logs", "notifications", "audit"].every(section => section in exported), "the export parses and has every section")
    assert(exported.profile.username === name && exported.accounts.some(a => a.name === gale), "the export holds this player's profile and game accounts")
    const keysOf = value => value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => [...(Array.isArray(value) ? [] : [k]), ...keysOf(v)]) : []
    assert(keysOf(exported).every(key => !/password|sealed|hash/i.test(key)), "no field in the export is a password, a sealed value or a hash")
    assert(!exportText.includes("hunter2") && !exportText.includes("third-strong-password"), "neither the game password nor the panel password is in the export")
    await page.getByRole("button", { name: "Download my data" }).click()
    await page.getByText("You can download your data once every 10 minutes").waitFor()
    assert(true, "a second download straight away shows the API's rate-limit message")
    await page.screenshot({ path: `${out}/21-export-rate-limited-1440.png`, fullPage: true })

    await page.getByLabel("New email").fill(newEmail)
    await page.getByLabel("Confirm with your password").fill("not-the-password")
    await page.getByRole("button", { name: "Send confirmation link" }).click()
    await page.getByText("Your current password is wrong").waitFor()
    assert(true, "changing the email with a wrong password is refused")
    await page.getByLabel("Confirm with your password").fill("third-strong-password")
    await page.getByRole("button", { name: "Send confirmation link" }).click()
    await page.getByText("Check your new inbox").waitFor()
    assert(await page.getByText(`Your email is ${email}`).isVisible(), "the email stays the old one until the link is opened")
    await axe(page, "settings change email sent")
    await bothWidths(page, "22-change-email-sent", "Settings after asking to change the email")
    const confirmLink = emailedLink(newEmail)
    assert(new URL(confirmLink).pathname === "/confirm-email-change", "the confirm link went to the new address")

    // A browser with no session, as when the link opens on another device.
    const confirmPage = await (await browser.newContext({ viewport: WIDE })).newPage()
    await confirmPage.goto(confirmLink)
    await confirmPage.getByText("Email changed").waitFor()
    assert(await confirmPage.getByText("You were signed out on every device. Sign in with your new email.").isVisible(), "the confirm page says every device was signed out")
    await axe(confirmPage, "confirm email change")
    await bothWidths(confirmPage, "23-email-changed", "the confirm page")
    await confirmPage.goto(confirmLink)
    await confirmPage.getByText("This link is invalid or has expired").waitFor()
    assert(true, "the confirm link works once")
    await confirmPage.close()
    await page.reload()
    await page.getByRole("heading", { name: "Sign in" }).waitFor()
    assert(true, "confirming signed the browser that asked for the change out")
    await signIn(page, email)
    await page.getByText("Wrong username or password").waitFor()
    assert(true, "the old email no longer signs in")
    await signIn(page, newEmail)
    // The reload above left "come back to Settings" in the history state, so the sign-in lands there.
    await page.getByText(`Your email is ${newEmail}`).waitFor()
    assert(true, "the new email signs in, and Settings shows it")

    await page.getByRole("button", { name: "Delete account" }).click()
    const dialog = page.getByRole("dialog", { name: "Delete your account?" })
    await dialog.waitFor()
    await dialog.getByLabel("Password").fill("third-strong-password")
    await dialog.getByLabel("Your username").fill("someone-else")
    await dialog.getByRole("button", { name: "Delete account" }).click()
    await dialog.getByText(`Type ${name} to confirm`).waitFor()
    assert(true, "a username that doesn't match is caught in the delete dialog")
    await axe(page, "delete account dialog")
    await bothWidths(page, "24-delete-account-dialog", "the delete dialog")
    await dialog.getByLabel("Your username").fill(name)
    await dialog.getByRole("button", { name: "Delete account" }).click()
    await page.getByText("Your account was deleted").waitFor()
    assert(await page.getByRole("heading", { name: "Sign in" }).isVisible(), "deleting lands on the sign-in page with a message")
    await axe(page, "sign-in after delete")
    await bothWidths(page, "25-account-deleted", "the sign-in page after a delete")
    for (const login of [name, newEmail]) {
        await signIn(page, login)
        await page.getByText("Wrong username or password").waitFor()
    }
    assert(true, "the deleted account's username and email no longer sign in")
    await driveErrors(browser)
    await driveBilling(browser)
    await browser.close()
    console.log("ALL OK")
})().catch(e => { console.error(e.message); console.error((e.stack || "").split("\n").filter(l => l.includes("drive-client.cjs")).slice(0, 2).join("\n")); process.exit(1) })
