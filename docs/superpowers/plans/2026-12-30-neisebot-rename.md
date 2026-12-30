# NeiseBot Rename Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The public product name is NeiseBot everywhere a player or admin sees one, in all 28 languages.

**Architecture:** A one-off replacement over tracked files, hand fixes for the mentions that carry a grammar ending, and one lasting test that stops the old name coming back. No behaviour changes.

**Tech Stack:** pnpm workspace, i18next JSON catalogs, Astro docs, Vitest.

**Spec:** [the landing and legal design](../specs/2026-12-30-neisebot-landing-and-legal-design.md), section 1.

---

## Stays as it is

"Command Center", `@gge/*` packages, `gge.*` storage keys, `GGE-XXXX-XXXX-XXXX` codes, the `gge-command-account` term id and its anchors, web addresses, and `docs/superpowers`.

### Task 1: A test that fails on the old name

**Files:** Create a test in `packages/i18n/test/`, beside the catalog tests.

- [ ] **Step 1:** Write a test that reads every tracked file (`git ls-files`), skips `docs/superpowers` and binary files, and expects no "GGE Command" and no "Neise Solutions" in it. The names are built from parts, so the test doesn't find itself.
- [ ] **Step 2:** Run it. Expected: FAIL, listing the files.
- [ ] **Step 3:** Commit.

### Task 2: Replace the name

**Files:** 56 catalogs in `packages/i18n/catalogs`, 38 docs files, and the app, API, admin, UI, tool and doc files that `git grep -l "GGE Command"` lists.

- [ ] **Step 1:** Print the 19 mentions with an ending glued to the name (`GGE Command['’a-z]`), with file, key and full sentence.
- [ ] **Step 2:** Replace "GGE Command" with "NeiseBot" and "Neise Solutions" with "Neise Solution" in every tracked text file outside `docs/superpowers`.
- [ ] **Step 3:** Fix the endings by hand:

| Language | Rule for "NeiseBot" |
|---|---|
| Finnish | stem `NeiseBoti-`: NeiseBotin, NeiseBotiin, NeiseBotille |
| Estonian | genitive NeiseBoti |
| Hungarian | back vowel: NeiseBothoz, NeiseBoton |
| Turkish | last vowel "o": NeiseBot'u, NeiseBot'a |
| Polish, Croatian, Slovenian | masculine: genitive NeiseBota |

- [ ] **Step 4:** Read the sentences where the article depends on the name's gender (German, Dutch, French, Italian, Spanish, Portuguese) and correct any that changed.
- [ ] **Step 5:** Rewrite the docs disclaimer's "no game art" section, and the same claim on the credits pages, to match what the app shows.
- [ ] **Step 6:** Run Task 1's test, `pnpm i18n:check` for the 27 locales, and `pnpm i18n:literals`. Expected: PASS.
- [ ] **Step 7:** Commit.

### Task 3: Prove it

- [ ] **Step 1:** Run typecheck, lint, every package's tests and the docs build. Expected: PASS.
- [ ] **Step 2:** Start the dev stack. Screenshot sign-in, the account center, the admin app and the docs home, in English and one other language. Expected: "NeiseBot" everywhere, with nothing cut off.
- [ ] **Step 3:** Push and open a pull request into `refactor/monorepo`. The owner approves the merge, because it restarts every running bot, and changes the sender name in `EMAIL_FROM`.
