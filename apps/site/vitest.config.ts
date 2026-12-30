import { defineConfig } from "vitest/config"

export default defineConfig({ test: { globalSetup: "./test/build.ts", hookTimeout: 120_000 } })
