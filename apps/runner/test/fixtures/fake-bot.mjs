// Stands in for ggeBot.js. What it does depends on the account name's prefix.
import { parentPort, workerData } from "node:worker_threads"

const post = message => parentPort.postMessage(message)
const later = (ms, fn) => setTimeout(fn, ms)
const prefix = workerData.name.split("-")[0]
// Kicked on the main server only: its event twin and that twin's probe, which has no plugins, run.
const mode = prefix === "mainkicked" ? workerData.externalEvent || !Object.keys(workerData.plugins).length ? "ok" : "kicked" : prefix
const SLOW_LOGIN_MS = 300

post([5, 0, ["spawned", " ", workerData.gameURL, " ", workerData.gameServer, " plugins=", Object.keys(workerData.plugins).sort().join(",")]])
post([5, 0, [workerData.pass === `pw-${workerData.name}` ? "password ok" : "password WRONG"]])
post([21, { counters: [["bot_messages_total", { direction: "out", command: "lli" }, 1]], observations: [] }])

parentPort.on("message", ([type, payload]) => {
    if (type === 17)
        post([5, 0, ["options ", JSON.stringify(payload.plugins)]])
    if (type === 16)
        post([16, { sei: { E: [] }, glt: { TSIP: "event-host.test", TSZ: "EmpireEx_99" } }])
})

const beat = phase => setInterval(() => post([22, { phase }]), 50)

switch (mode) {
    case "silent":
        later(10, () => post([14]))
        break
    case "hang":
        later(10, () => {
            post([14])
            for (;;) { /* a blocked event loop */ }
        })
        break
    case "sysfail":
        later(10, () => post([20, { state: "error", reason: "CLIENT_VERSION_REJECTED" }]))
        later(20, () => process.exit(0))
        break
    case "netfail":
        later(10, () => post([20, { state: "error", reason: "SOCKET_ERROR:1006" }]))
        later(20, () => process.exit(0))
        break
    case "login":
        beat("login")
        break
    case "cooldown":
        beat("login")
        post([30, { waitS: 1959 }])
        post([30, { waitS: -1 }])
        break
    case "coolprobe":
        later(SLOW_LOGIN_MS, () => post([30, { waitS: 1 }]))
        break
    case "slowfail":
        later(SLOW_LOGIN_MS, () => post([20, { state: "error", reason: "SOCKET_ERROR:1006" }]))
        break
    case "slowevent":
        later(SLOW_LOGIN_MS, () => post([14]))
        beat("running")
        break
    case "proxyfail":
        // Fails only through a proxy; connected directly it runs.
        if (workerData.proxyUrl) {
            later(10, () => post([20, { state: "error", reason: "PROXY_ECONNREFUSED" }]))
            later(20, () => process.exit(0))
            break
        }
    // falls through
    case "discord":
        post([23, { id: 1, op: "channelSend", args: { channelId: "1", payload: { content: `hello from ${workerData.name}` } } }])
        parentPort.on("message", ([type, payload]) => {
            if (type === 23)
                post([5, 0, [`discord reply ${payload.ok} `, payload.result?.content ?? payload.error?.message]])
        })
    // falls through
    case "pstatus":
        if (mode === "pstatus") {
            post([24, { plugin: "attack", state: "running", reasonKey: "statusAttacksToday", params: { used: 3, limit: 10 } }])
            post([24, { plugin: "", state: "bogus", reasonKey: 5, params: null }])
        }
    // falls through
    case "wheel":
        if (mode === "wheel") {
            const prizes = [{ id: "currency:SLWT", kind: "currency", name: "Affluence tickets", wins: 1, amount: 2 }]
            post([35, { wheel: "affluence", tickets: 1, at: 1_800_000_000_000, prizes }])
            post([35, { wheel: "roulette", tickets: 1, at: 1_800_000_000_000, prizes }])
        }
    // falls through
    case "memory":
        if (mode === "memory") {
            post([26, { plugin: "attack", key: "runs", value: (workerData.pluginMemory?.attack?.runs ?? 0) + 1 }])
            post([26, { plugin: "notLoaded", key: "runs", value: 1 }])
            post([26, { plugin: "attack", key: "", value: 1 }])
        }
    // falls through
    case "finish":
        if (mode === "finish") {
            post([27, { plugin: "blade", reason: "eventOver" }])
            post([27, { plugin: "blade", reason: "eventOver" }])
            post([27, { plugin: "feast" }])
        }
    // falls through
    case "notify":
        if (mode === "notify") {
            const notice = { kind: "incoming_attack", key: "0:1001:42", data: { attacker: "Raider", castle: "Keep", arrival: "2031-02-03T04:05:06.000Z" } }
            post([25, notice])
            post([25, notice])
            post([25, { kind: "banned", key: "k", data: { bannedUntil: null } }])
        }
    // falls through
    case "tracker":
        if (mode === "tracker") {
            parentPort.on("message", ([type, reply]) => {
                if (type === 29)
                    post([5, 0, [`tracker reply ${reply.id} `, reply.ok ? `${reply.kind} ${reply.server}` : reply.error]])
            })
            post([29, { id: 1, kind: "fortresses", kingdom: 1 }])
            post([29, { id: 2, kind: "stormForts" }])
        }
    // falls through
    case "actions":
        if (mode === "actions") {
            post([32, { kind: "recalled", tag: "autoStation", at: Date.now(), dryRun: false, castle: "Keep" }])
            post([5, 0, ["[12:00] ", "[", "attackKhan", "] ", "waiting"]])
            post([5, 0, ["[12:00] ", "[", "autoStation", "] ", "stationRecalled", "Keep"]])
            post([5, 1, ["[12:00] ", "[", "ggeBot", "] ", "cra", "LORD_IS_USED"]])
            post([28, { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", at: Date.now() }])
            post([32, { kind: "recalled", tag: "autoStation" }])
        }
    // falls through
    case "refusal":
        if (mode === "refusal") {
            post([28, { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", at: Date.now() }])
            post([28, { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", at: Date.now() }])
            post([28, { plugin: "attackKhan", command: "", error: 5 }])
        }
    // falls through
    case "evstart":
        if (mode === "evstart") {
            post([31, { eventId: 72, endsAt: 1_900_000_000_000, atLogin: true }])
            post([31, { eventId: "72" }])
        }
    case "ok":
    case "event":
        later(10, () => post([14]))
        beat("running")
        break
    case "gains":
    case "gainscrash":
        later(10, () => post([14]))
        beat("running")
        // The wheel spins ride in every report and come back to the next worker, which tells it the first one crashed already.
        later(20, () => post([7, { cash: 1_000, wheelSpins: { crashed: true } }]))
        later(30, () => post([7, { cash: 1_500, eventPoints: { 72: 300 }, wheelSpins: { crashed: true } }]))
        if (mode === "gainscrash" && !workerData.wheelSpins)
            later(60, () => process.exit(1))
        break
    case "crash":
        later(10, () => post([14]))
        later(40, () => process.exit(1))
        break
    case "fatal":
        later(10, () => post([20, { state: "error", reason: "tooManyImportantErrors" }]))
        later(20, () => process.exit(0))
        break
    case "kickedslow":
        // Says it was kicked, and closes its socket a while before it exits.
        later(10, () => post([20, { state: "error", reason: "KICKED" }]))
        later(400, () => process.exit(0))
        break
    case "kicked":
        later(10, () => post([14]))
        later(20, () => post([20, { state: "error", reason: "KICKED" }]))
        later(30, () => process.exit(0))
        break
    case "authfail":
        later(10, () => post([20, { state: "auth_failed", reason: "INVALID_PASSWORD" }]))
        later(20, () => post([19]))
        break
    case "banned":
        later(10, () => post([20, { state: "banned", reason: "IS_BANNED", bannedUntil: Date.parse("2030-01-01T00:00:00Z") }]))
        break
    case "oom": {
        const hoard = []
        later(10, () => { for (;;) hoard.push(new Array(1e5).fill(Math.random())) })
        break
    }
    case "shutoff":
        later(10, () => post([14]))
        later(40, () => post([19]))
        break
}

setInterval(() => {}, 1 << 30)
