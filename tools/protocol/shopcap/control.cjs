const path = require("node:path")
const fs = require("node:fs")
const http = require("node:http")
const { chromium } = require(path.join(process.env.HOME, ".cache/gge-bot-verify/pw/node_modules/playwright"))

const OUT = process.argv[2]
fs.mkdirSync(path.join(OUT, "steps"), { recursive: true })
const frames = fs.createWriteStream(path.join(OUT, "frames.jsonl"), { flags: "a" })
const mask = text => text
    .replace(/("PW"\s*:\s*")[^"]*(")/g, "$1***$2")
    .replace(/("(?:password|pass|token|TOKEN|LT|RCT)"\s*:\s*")[^"]*(")/gi, "$1***$2")
let mark = null
const log = (dir, url, payload) => {
    const text = typeof payload === "string" ? payload : Buffer.from(payload).toString("utf8")
    const m = /^%xt%([^%]*)%([^%]*)%/.exec(text)
    const cmd = m ? (dir === "out" ? m[2] : m[1]) : null
    frames.write(JSON.stringify({ at: new Date().toISOString(), mark, dir, cmd, url, text: mask(text) }) + "\n")
}

;(async () => {
    const ctx = await chromium.launchPersistentContext(path.join(process.env.HOME, ".cache/gge-bot-shopcap", process.env.PROFILE ?? "profile"), { headless: false, viewport: { width: 1440, height: 860 } })
    const watch = page => page.on("websocket", ws => {
        log("open", ws.url(), "")
        ws.on("framesent", f => log("out", ws.url(), f.payload))
        ws.on("framereceived", f => log("in", ws.url(), f.payload))
        ws.on("close", () => log("close", ws.url(), ""))
    })
    ctx.pages().forEach(watch)
    ctx.on("page", watch)
    const page = ctx.pages()[0] ?? await ctx.newPage()
    await page.goto("https://empire.goodgamestudios.com/")
    ctx.on("close", () => { frames.end(); process.exit(0) })
    let n = 0
    http.createServer(async (req, res) => {
        const u = new URL(req.url, "http://x")
        const q = k => u.searchParams.get(k)
        try {
            if (q("mark")) mark = q("mark")
            if (u.pathname === "/click") await page.mouse.click(+q("x"), +q("y"), { delay: 60 + Math.random() * 80 })
            if (u.pathname === "/move") await page.mouse.move(+q("x"), +q("y"), { steps: 8 })
            if (u.pathname === "/wheel") { await page.mouse.move(+q("x"), +q("y")); await page.mouse.wheel(0, +q("dy")) }
            if (u.pathname === "/key") await page.keyboard.press(q("k"))
            if (u.pathname === "/typecred") {
                const acct = JSON.parse(fs.readFileSync(process.env.CREDS, "utf8"))[+q("i")]
                await page.keyboard.type(q("field") === "password" ? acct.password : acct.id, { delay: 90 })
            }
            if (u.pathname === "/type") await page.keyboard.type(q("text"), { delay: 90 })
            await page.waitForTimeout(+(q("wait") ?? 1200))
            const file = path.join(OUT, "steps", `${String(++n).padStart(3, "0")}-${(q("name") ?? u.pathname.slice(1)).replace(/[^a-z0-9-]/gi, "")}.jpg`)
            await page.screenshot({ path: file, type: "jpeg", quality: 70 })
            res.end(file + "\n")
        } catch (e) { res.statusCode = 500; res.end(String(e) + "\n") }
    }).listen(7788, "127.0.0.1", () => console.log("control on 127.0.0.1:7788"))
})()
