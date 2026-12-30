import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, test } from "vitest"

const root = resolve(import.meta.dirname, "..", "..", "..")
/** Names nobody should meet any more, in parts so this file doesn't match itself. */
const OLD_NAMES = [["GGE", "Command"].join(" "), ["Neise", "Solutions"].join(" ")]
/** Design history keeps the names it was written with. */
const HISTORY = "docs/superpowers/"

test("the product is NeiseBot and the business Neise Solution in every tracked file", () => {
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
        .split("\0").filter(file => /\.(astro|cjs|css|html|js|json|md|mdoc|mjs|ts|tsx|txt|ya?ml)$|^README$/.test(file) && !file.startsWith(HISTORY))
    const found = files.filter(file => {
        const text = readFileSync(join(root, file), "utf8")
        return OLD_NAMES.some(name => text.includes(name))
    })
    expect(found).toEqual([])
})
