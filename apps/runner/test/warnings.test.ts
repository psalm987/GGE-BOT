import { randomUUID } from "node:crypto"
import { asc, like } from "drizzle-orm"
import { afterAll, beforeAll, expect, inject, test, vi } from "vitest"
import { createDb, runnerWarnings, type Db } from "@gge/db"
import { keepWarnings, warningText } from "../src/warnings.ts"

let db: Db
beforeAll(() => { db = createDb(inject("databaseUrl")) })
afterAll(() => db.$pool.end())

test("warnings and errors are printed and saved, equal ones as one row with a count", async () => {
    const tag = randomUUID(), print = { warn: vi.fn(), error: vi.fn() }
    const target = { ...print }
    const warnings = keepWarnings(db, { target, flushMs: 60_000 })
    target.warn(`${tag} dropped`, 3)
    target.warn(`${tag} dropped`, 3)
    target.error(`${tag} failed`, new Error("no room", { cause: new Error("disk full") }))
    await warnings.flush()

    const rows = await db.select().from(runnerWarnings).where(like(runnerWarnings.message, `${tag}%`)).orderBy(asc(runnerWarnings.id))
    expect(rows).toMatchObject([{ level: "warn", message: `${tag} dropped 3`, count: 2 }, { level: "error", message: `${tag} failed no room (disk full)`, count: 1 }])
    expect(print.warn).toHaveBeenCalledTimes(2)
    await warnings.flush()
    expect(await db.$count(runnerWarnings, like(runnerWarnings.message, `${tag}%`)), "a second flush saves nothing again").toBe(2)
})

test("a write that fails is printed once and not saved over and over", async () => {
    const error = vi.fn(), target = { warn: vi.fn(), error }
    const broken = { insert: () => ({ values: () => Promise.reject(new Error("down")) }) } as unknown as Db
    const warnings = keepWarnings(broken, { target, flushMs: 60_000 })
    target.warn("x")
    await warnings.flush()
    await warnings.flush()
    expect(error).toHaveBeenCalledTimes(1)
})

test("a query's values and an address's password are left out", () => {
    const failed = new Error("Failed query: insert into users values ($1)\nparams: bram,hunter2", { cause: new Error("duplicate key") })
    expect(warningText(["saving", failed])).toBe("saving Failed query: insert into users values ($1) (duplicate key)")
    expect(warningText(["proxy", "socks5://bram:hunter2@10.0.0.1:1080 refused"])).toBe("proxy socks5://***@10.0.0.1:1080 refused")
})
