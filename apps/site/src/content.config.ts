import { defineCollection } from "astro:content"
import { glob } from "astro/loaders"
import { z } from "astro/zod"

/** `version` is LEGAL_VERSION in @gge/contracts, the date the text took effect. */
const legal = defineCollection({
    loader: glob({ base: "./src/content/legal", pattern: "*.md" }),
    schema: z.object({ title: z.string(), description: z.string().max(160), version: z.iso.date() }),
})

export const collections = { legal }
