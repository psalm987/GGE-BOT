const path = require("node:path")
const fs = require("node:fs")
const { chromium } = require(path.join(process.env.HOME, ".cache/gge-bot-verify/pw/node_modules/playwright"))

const OUT = process.argv[2] ?? path.join(__dirname, "out")
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true })
const frames = fs.createWriteStream(path.join(OUT, "frames.jsonl"), { flags: "a" })
const mask = text => text
    .replace(/("PW"\s*:\s*")[^"]*(")/g, "$1***$2")
    .replace(/("(?:password|pass|token|TOKEN|LT|RCT)"\s*:\s*")[^"]*(")/gi, "$1***$2")
const t0 = Date.now()
const log = (dir, url, payload) => {
    const text = typeof payload === "string" ? payload : Buffer.from(payload).toString("utf8")
    const cmd = /^%xt%[^%]*%([a-zA-Z0-9]+)%/.exec(text)?.[1] ?? null
    frames.write(JSON.stringify({ t: Date.now() - t0, at: new Date().toISOString(), dir, cmd, url, text: mask(text) }) + "\n")
}

;(async () => {
    const ctx = await chromium.launchPersistentContext(path.join(process.env.HOME, ".cache/gge-bot-shopcap", process.env.PROFILE ?? "profile"), { headless: false, viewport: null, args: ["--start-maximized"] })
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
    let n = 0
    const shot = setInterval(() => page.screenshot({ path: path.join(OUT, "shots", `${String(++n).padStart(4, "0")}.jpg`), type: "jpeg", quality: 50 }).catch(() => {}), 4000)
    ctx.on("close", () => { clearInterval(shot); frames.end(); process.exit(0) })
    console.log(`capturing to ${OUT}; close the browser window to stop`)
})()
