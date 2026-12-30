# NeiseBot Site and Consent Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `neisesolutions.com` serves the home and legal pages, and every player has accepted a known version of the terms.

**Architecture:** `LEGAL_VERSION` in `@gge/contracts` ties the published text, the API and the app together. A `legal_acceptances` table records who accepted what. `apps/site` is a static Astro app served by the same Caddy container as the docs.

**Tech Stack:** Drizzle and Postgres, oRPC, React and antd, i18next, Astro 7, Caddy, Vitest, Playwright.

**Spec:** [landing and legal design](../specs/2026-12-30-neisebot-landing-and-legal-design.md). **Text:** [legal copy](../specs/2026-12-30-neisebot-legal-copy.md). **Look:** [mockup](../mockups/neisebot-home/page.html).

Each task: write its test, see it fail, build it, see it pass, commit. Run one heavy command at a time.

---

### Task 1: Record acceptance

**Files:** `packages/contracts/src/legal.ts` (new), the `PublicUser` and router contracts, `packages/db/src/schema.ts`, migration `0051_legal_acceptances.sql`, `apps/api/src/routers/{auth,account}.ts`, `apps/api/src/services/data-export.ts`, the error catalogs, the dev seed, the API test helper.

- [ ] Tests: sign-up without a version and with an old one is refused with `TERMS_VERSION_OLD` and creates no user; with the current one it stores a row and returns `termsAccepted: true`; `acceptTerms` refuses an old version, and twice keeps one row; deleting the account deletes the rows; the export contains them.
- [ ] Table, contract, handlers, export. The seed accepts for the demo players.

### Task 2: Make the privacy policy true

**Files:** `apps/runner/src/maintenance.ts`, `apps/client/src/instrument.ts`, `infra/docker-compose*.yml`, `docs/deployment/security.md`.

- [ ] Test: a `login_holds` row more than a day past goes with the hourly prunes, and a later one stays.
- [ ] `replaysSessionSampleRate: 0`. Log caps on `web`, `api` and `centrifugo`.

### Task 3: Ask in the app

**Files:** `apps/client/src/links.ts`, `pages/Signup.tsx`, `pages/Login.tsx`, `components/EmailGate.tsx`, `components/TermsGate.tsx` (new), the account center footer, 28 catalogs, docs footer, `drive-client.cjs`.

- [ ] Tests: the checkbox blocks submit; the card shows only when needed, before the email check; Settings opens without it; a shared code waits for it; `TERMS_VERSION_OLD` reloads.
- [ ] Checkbox, card, links, translations.

### Task 4: The site

**Files:** `apps/site/**`, `tools/site-art/**`.

- [ ] Tests on the built site: internal links resolve; legal versions equal `LEGAL_VERSION`; 5 clip paths or fewer; no other host requested; the build stops without a `PUBLIC_` address.
- [ ] Tokens, theme script, layouts, home page from the mockup, legal pages from the copy without its notes, 404, sitemap, robots, JSON-LD, share images.

### Task 5: Serve it

**Files:** `infra/Dockerfile`, `infra/Caddyfile`, `infra/Caddyfile.dokploy`, `infra/docker-compose*.yml`, `docs/deployment/*`.

- [ ] Bare domain, `www` redirect that keeps the path, 404 status, caching, HSTS without `includeSubDomains`. Check with a local Caddy.

### Task 6: Prove it

- [ ] Lint, types, every test, both builds, i18n checks.
- [ ] Site at 390, 820, 1440 and 1920 px in both themes: overflow, axe, reload, reduced motion. WebKit and Firefox as well.
- [ ] App: sign-up, the card for an existing player, Settings, a shared code.
- [ ] Draft pull request. The owner merges after a lawyer reads the text and the domain is connected.
