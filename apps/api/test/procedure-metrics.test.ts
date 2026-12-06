import { afterAll, beforeAll, expect, test } from "vitest"
import { startApi, type Api } from "./harness.ts"

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())

const metrics = async () => (await (await fetch(`${api.baseUrl}/metrics`)).text()).split("\n")
const count = (lines: string[], labels: string) => {
    const line = lines.find(l => l.startsWith(`api_procedure_duration_seconds_count{${labels}}`))
    return line ? Number(line.split(" ").at(-1)) : 0
}
const calls = (lines: string[], app: string, procedure: string, outcome: string) => count(lines, `app="${app}",procedure="${procedure}",outcome="${outcome}"`)

test("each procedure call is timed under its own name and outcome, and an unmatched path adds no label", async () => {
    const before = await metrics()
    const player = await api.player()
    await player.api.logs.feed({})
    await expect(api.client().api.logs.feed({})).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(api.admin().api.users.list({})).rejects.toBeDefined()
    const stray = await fetch(`${api.baseUrl}/rpc/no/such/thing`, { method: "POST", headers: { origin: "https://app.test" } })
    expect(stray.status).toBe(404)

    const after = await metrics()
    for (const [app, procedure, outcome] of [["client", "logs.feed", "ok"], ["client", "logs.feed", "error"], ["admin", "users.list", "error"]])
        expect(calls(after, app!, procedure!, outcome!), `${app} ${procedure} ${outcome}`).toBe(calls(before, app!, procedure!, outcome!) + 1)
    expect(after.filter(l => l.startsWith("api_procedure_duration_seconds_count") && /no.such/.test(l))).toEqual([])
})
