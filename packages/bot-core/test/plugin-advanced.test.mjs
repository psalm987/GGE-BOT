import { createRequire } from "node:module"
import { execSync } from "node:child_process"
import { describe, expect, test } from "vitest"
import { PluginOptionDef } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, repo } = require("./harness/load.cjs")

const files = execSync("git ls-files plugins", { cwd: repo })
    .toString().trim().split("\n")
    .filter(file => !file.endsWith("plugins/index.js"))

const catalog = files.flatMap(file => {
    const options = loadModule(file, { mainThread: true }).mod.pluginOptions ?? []
    return options.length ? [[file, options]] : []
})

describe("the Simple / Advanced marks of each plugin's options", () => {
    test.each(catalog)("%s keeps at least one option that Simple shows", (_, options) => {
        const shown = options.filter(def => def.type !== "" && def.type !== "Label" && !def.advanced)
        expect(shown.length).toBeGreaterThan(0)
    })

    test.each(catalog)("%s marks only options that have a key, and only with true", (_, options) => {
        for (const def of options) {
            expect(PluginOptionDef.safeParse(def).success).toBe(true)
            if (def.advanced !== undefined) {
                expect(def.advanced).toBe(true)
                expect(def.key).toBeTypeOf("string")
                expect(def.type).not.toBe("")
            }
        }
    })

    test("some options are advanced, so Simple has something to hide", () => {
        expect(catalog.flatMap(([, options]) => options).filter(def => def.advanced).length).toBeGreaterThan(100)
    })
})
