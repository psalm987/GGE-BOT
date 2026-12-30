/** Public URL of the docs site, for links that leave the player app. */
const DOCS_URL = (import.meta.env.VITE_DOCS_URL as string | undefined) ?? "http://localhost:4321"

export const DOCS_CONTACT_URL = `${DOCS_URL}/contact/`

/** The docs page of a module: what it does and each of its settings. */
export const docsModuleUrl = (module: string) => `${DOCS_URL}/modules/${module}/`

/** Public URL of the website, which holds the terms and policies. */
const SITE_URL = (import.meta.env.VITE_SITE_URL as string | undefined) ?? "http://localhost:4322"

export const legalUrl = (page: "terms" | "refunds" | "privacy") => `${SITE_URL}/${page}/`
