import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { TestProject } from "vitest/node"

declare module "vitest" {
    export interface ProvidedContext { dist: string }
}

/** Builds the site once, as production does, for the tests to read. */
export default function setup(project: TestProject) {
    const dist = mkdtempSync(join(tmpdir(), "gge-site-"))
    execFileSync("npx", ["astro", "build", "--outDir", dist], {
        cwd: resolve(import.meta.dirname, ".."), stdio: "pipe",
        env: { ...process.env, PUBLIC_SITE_URL: "https://site.test", PUBLIC_CLIENT_URL: "https://app.site.test", PUBLIC_DOCS_URL: "https://docs.site.test" },
    })
    project.provide("dist", dist)
    return () => rmSync(dist, { recursive: true, force: true })
}
