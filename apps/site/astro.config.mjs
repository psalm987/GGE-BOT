import { defineConfig } from "astro/config"
import sitemap from "@astrojs/sitemap"

const LOCAL = { PUBLIC_SITE_URL: "http://localhost:4322", PUBLIC_CLIENT_URL: "http://localhost:5173", PUBLIC_DOCS_URL: "http://localhost:4321" }

// A build with an address missing would publish links to nowhere, so only the dev server gets a stand-in.
const building = process.argv.includes("build")
const missing = Object.keys(LOCAL).filter(name => !process.env[name])
if (building && missing.length)
    throw new Error(`Set ${missing.join(", ")} to build the site, for example PUBLIC_SITE_URL=https://example.com`)
for (const name of missing)
    process.env[name] = LOCAL[name]

export default defineConfig({
    site: process.env.PUBLIC_SITE_URL,
    trailingSlash: "always",
    integrations: [sitemap()],
    // The scenes and the styles are used once per page, so nothing is gained by a request for them.
    build: { inlineStylesheets: "always" },
})
