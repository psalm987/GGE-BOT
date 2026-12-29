import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ClientBuild } from "../src/client-build.ts"
import { fetchClientBuild } from "../src/game-data.ts"

const BASE = "https://empire-html5.goodgamestudios.com/default"
const page = `<script src="vendor.bundle.f8b9303b.js"></script><script src="CacheBreaker.bundle.169900da63523e1b443c.js"></script><script src="Game.bundle.efded7cc2ea1e1d30527.js"></script>`
const cacheBreaker = (version: string) => `868:function(e){e.exports={name:"TranspilationEmpire",version:"${version}",description:"Transpiled version of the Flash game"}}`

const cdn = (files: Record<string, string>) => (async (url: string) => {
    const body = files[url]
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body)
}) as typeof fetch

test("reads the build number the live client sends, padded the way the client pads it", async () => {
    const files = { [`${BASE}/index.html`]: page, [`${BASE}/CacheBreaker.bundle.169900da63523e1b443c.js`]: cacheBreaker("1.173.9") }
    expect(await fetchClientBuild({ fetch: cdn(files) })).toBe(1173009)
    files[`${BASE}/CacheBreaker.bundle.169900da63523e1b443c.js`] = cacheBreaker("1.172.14")
    expect(await fetchClientBuild({ fetch: cdn(files) })).toBe(1172014)
})

test("gives up quietly when the page no longer has the bundle or the version", async () => {
    expect(await fetchClientBuild({ fetch: cdn({ [`${BASE}/index.html`]: "<html></html>" }) })).toBeUndefined()
    expect(await fetchClientBuild({ fetch: cdn({ [`${BASE}/index.html`]: page, [`${BASE}/CacheBreaker.bundle.169900da63523e1b443c.js`]: "nothing" }) })).toBeUndefined()
    expect(await fetchClientBuild({ fetch: (async () => { throw new Error("offline") }) as typeof fetch })).toBeUndefined()
})

describe("following the live build", () => {
    let dir: string, file: string
    const running: ClientBuild[] = []
    beforeEach(async () => {
        dir = await mkdtemp(path.join(tmpdir(), "client-build-"))
        file = path.join(dir, "client-build")
    })
    afterEach(async () => {
        running.splice(0).forEach(build => build.stop())
        vi.useRealTimers()
        await rm(dir, { recursive: true, maxRetries: 3 })
    })

    /** `answers` are the lookups' results in order; the last one repeats. */
    function follow(answers: (number | undefined)[]) {
        const config: { gameClientBuild?: number } = {}
        const lookUp = vi.fn(async () => answers.length > 1 ? answers.shift() : answers[0])
        const build = new ClientBuild({ config, file, lookUp, log: { log() {}, warn() {} } })
        running.push(build)
        return { build, config, lookUp }
    }

    test("a start while the CDN can't be reached uses the last build it read", async () => {
        const first = follow([1174026])
        await first.build.start()
        expect(await readFile(file, "utf8")).toBe("1174026")

        const second = follow([undefined])
        await second.build.start()
        expect(second.config.gameClientBuild).toBe(1174026)
    })

    test("a saved file that holds no build is ignored", async () => {
        await writeFile(file, "")
        const { build, config } = follow([undefined])
        await build.start()
        expect(config.gameClientBuild).toBeUndefined()
    })

    test("a failed lookup is tried again within seconds, and less often while it keeps failing", async () => {
        // Already saved, so no real file write is under way when the fake clock moves.
        await writeFile(file, "1174026")
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
        const { build, lookUp } = follow([undefined, undefined, 1174026])
        await build.start()
        await vi.advanceTimersByTimeAsync(15_000)
        expect(lookUp).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(15_000)
        expect(lookUp).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(15_000)
        expect(lookUp).toHaveBeenCalledTimes(3)
        await vi.advanceTimersByTimeAsync(9 * 60_000)
        expect(lookUp).toHaveBeenCalledTimes(3)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(lookUp).toHaveBeenCalledTimes(4)
    })

    test("many bots refused at once cause one lookup", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
        const { build, config, lookUp } = follow([1173009, 1174026])
        await build.start()
        await vi.advanceTimersByTimeAsync(60_000)
        for (let i = 0; i < 11; i++)
            build.refused()
        await vi.advanceTimersByTimeAsync(0)
        expect(lookUp).toHaveBeenCalledTimes(2)
        expect(config.gameClientBuild).toBe(1174026)
    })
})
