# NeiseBot landing page, legal pages and sign-up consent

Status: draft for review. The text to publish is in [the legal copy](2026-12-30-neisebot-legal-copy.md). The approved mockup is [mockup.html](../mockups/neisebot-home/mockup.html).

![Day theme](../mockups/neisebot-home/day.jpg)
![Night theme](../mockups/neisebot-home/night.jpg)

## Goal

A visitor to `neisesolutions.com` learns what NeiseBot does and what it risks, can read the terms, and can sign up. Every player has accepted a known version of the terms.

Done when:

- `https://neisesolutions.com` serves the home page, `/terms/`, `/refunds/` and `/privacy/`, and `www` redirects to it.
- The public name is NeiseBot in the app, the admin app, the docs and emails, in all 28 languages.
- Nobody can create an account without accepting the terms, and existing players are asked once.
- The app and the docs link to all three legal pages.

Not included:

- **Automatic monthly renewal at US$8.49.** A separate project with its own spec. The Basic package is 28 days today, so that project also moves it to calendar months. It has to come before paid plans open, because the terms describe it. It also makes checkout refuse a buyer who hasn't accepted the current terms.
- Translating the site or the legal text. English only.
- Analytics, a blog, a newsletter or a contact form. The site links to the docs contact page.
- Restyling the player app. It keeps its own theme and fonts.

## Order of work

Two pull requests into `refactor/monorepo`, in this order. Merging deploys to production and restarts every running bot, so the owner approves each merge.

1. **Rename.** Visitors must not go from a NeiseBot page to a GGE Command app.
2. **Site and consent.** They ship together: the terms say that players accept them at sign-up, and the sign-up form links to the terms. The owner connects the domain in Dokploy before this merge, so the links work from the first minute.

The uncommitted work on `feat/account-help` edits the same catalogs. It lands before the rename, or the rename is rebased onto it.

## 1. Rename

Replace the public product name "GGE Command" with "NeiseBot": app catalogs, docs content, page titles, `AuthShell`, `Shell`, `AccountCenterShell`, `AdminPage`, the docs config and JSON-LD, the contact email subject, the README and the deployment docs, and the tests that check them.

- A script does the plain replacement. About 60 mentions carry a grammar ending or suffix, such as `GGE Commandin` and `GGE Command'u`. The script lists them and they are fixed by hand for the vowels and case of "NeiseBot".
- "Neise Solutions" becomes "Neise Solution" where it names the business. The domain and email address keep their spelling.
- The docs disclaimer says the product uses no game art. The owner dropped that rule on 18 December 2026, so the section is corrected to what the app does now.
- These stay: "Command Center" (a feature), `@gge/*` package names, the `gge.*` browser storage keys, `GGE-XXXX-XXXX-XXXX` codes, doc anchors and term ids, and every web address.
- Outside the code, the owner changes the sender name in `EMAIL_FROM`.

Check: no "GGE Command" is left outside `docs/superpowers`, `pnpm i18n:check` passes for every locale, and the docs build passes.

## 2. Site

### App

A new workspace app, `apps/site` (`@gge/site`): Astro, static output, no Starlight and no UI framework. It is separate from `apps/docs`, whose Starlight layout and 28-language routing don't suit it.

| Unit | Does | Depends on |
|---|---|---|
| `src/pages/index.astro` | The home page, as a list of sections | section components |
| `src/pages/[legal].astro` | One page per legal document | `content/legal`, `Legal` layout |
| `src/pages/404.astro` | "This road leads nowhere", with a link home | `Base` layout |
| `src/layouts/Base.astro` | Head, wood menu bar, theme toggle, footer | tokens, `theme.ts` |
| `src/layouts/Legal.astro` | Title, date, contents list, readable text column | `Base` |
| `src/styles/tokens.css` | Every colour, as a day and a night value | none |
| `src/scripts/theme.ts` | Reads, applies and saves the theme, and runs the change | tokens |
| `src/art/*.svg` | Generated scenes and characters | `tools/site-art` |
| `src/content/legal/*.md` | Terms, refunds and privacy, with `title`, `description` and `version` | none |

**Links out** come from `PUBLIC_CLIENT_URL` and `PUBLIC_DOCS_URL`: `/signup`, `/login`, the docs home and the docs contact page. The site's own origin, for canonical links and the sitemap, comes from `PUBLIC_SITE_URL`. The build fails when any of the three is missing. The player app gets the site's address as `VITE_SITE_URL` and the docs as `PUBLIC_SITE_URL`, both set in the compose files, for their legal links.

### Home page

Sections, in the mockup's order: hero, war map with four posts, three steps, questions, closing call to action, footer. The mockup's text is the text to ship. Rules for it:

- The ban warning is visible in the hero, next to the button. The first question answers it in full.
- Every job named is one the bot does today.
- It says NeiseBot is free while paid plans aren't on sale, with one bot per player. No price appears until people can buy.
- No reviews, player counts or claims of safety, and nothing about avoiding detection.
- No artwork, logos or screenshots from the game. The characters and scenes are original.

### Themes

Day and night are one page with two sets of tokens and the same layout. Only the hero title, the lead text, the map title, its example times and the closing title differ.

- **Fonts:** Grenze Gotisch for headings, Alegreya Sans for everything else, including the logo in its boldest weight. Both are self-hosted with `@fontsource`, so no visitor's address goes to Google.
- **First visit:** follows the device setting. After that, the visitor's choice, stored in `localStorage` under `neisebot.theme`. A small inline script sets the theme before the first paint.
- **The change:** a View Transition. The new theme spreads from the toggle as a soft circle over a still of the old one, with background motion paused. A browser without View Transitions animates the colour tokens instead. With reduced motion, the change is instant and nothing on the page moves.
- **The toggle** is a `button` with `role="switch"`, the label "Night theme" and a visible focus ring.
- **Swapped text:** the hidden version is `visibility: hidden`, so a screen reader reads only one.
- **Scenes off screen** are paused.

### Artwork

The mockup's Python generator moves to `tools/site-art`. It is run by hand and its output is committed, so the image build needs no Python. It cuts the shading into plain paths. An earlier version used about 600 clip paths and froze Chrome for almost 6 seconds, so a test fails when the built page holds more than 5.

### Legal pages

The text comes from the legal copy file, without its notes. A plain parchment column keeps it easy to read: body text at 19 px, lines of 70 characters or fewer, no animation, and a print style with no scenery. On phones, tables scroll inside their own box.

The Sentry replay setting in the player app changes to match the policy: `replaysSessionSampleRate` goes from 0.1 to 0, so a replay is kept only when an error happens.

Three more changes make the policy true:

- The runner deletes `login_holds` rows a day past their time with its hourly prunes, not only at start.
- Both compose files cap the container logs of every service that logs an IP address, with Docker's `max-size` and `max-file`.
- `docs/deployment/security.md` points to the published policy, and says that a change to what is stored must update it.

### Search and sharing

Each page has its own title, description, canonical link and share image. The site has a sitemap and `robots.txt`. The home page has `Organization` and `WebSite` JSON-LD. The 404 page is `noindex`.

### Serving

- `infra/Dockerfile` builds `@gge/site` with the docs and copies it to `/srv/site`.
- Both Caddyfiles get a `{$DOMAIN}` block modelled on the docs block, and a `www.{$DOMAIN}` block that redirects permanently and keeps the path. The bare domain sends `Strict-Transport-Security` without `includeSubDomains`, so it sets no rule for other subdomains.
- `infra/Dockerfile` also copies `apps/site/package.json` before the install step, as it does for the other apps.
- Both compose files pass the site's `PUBLIC_` values to the build. `docs/deployment` covers the new addresses.
- The owner adds `neisesolutions.com` and `www.neisesolutions.com` to the `web` service in Dokploy, and fixes the `www` DNS record. This happens before the merge, so the pages are reachable as soon as it deploys.

## 3. Consent

### Data

```sql
CREATE TABLE legal_acceptances (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version text NOT NULL,
    accepted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, version)
);
```

A table rather than a column on `users`, so accepting a new version doesn't erase the proof of an earlier one. No IP address is stored. The rows are part of "Download my data".

`LEGAL_VERSION` in `@gge/contracts` is the date of the current text, such as `2027-01-15`. The three documents share one version. A test fails when a document's `version` differs from it. Fixing a typo keeps the version. A change of meaning moves it, which asks every player again.

### API

- `auth.signup` takes `termsVersion`, the version the form showed. The field is optional in the schema and checked in the handler, so a missing or old one gets `TERMS_VERSION_OLD` with a plain English message, which an app opened before the deploy can still show. It writes the acceptance in the same transaction as the user.
- `PublicUser` gains `termsAccepted`: whether the user has a row for `LEGAL_VERSION`.
- `account.acceptTerms` takes the `version` the player saw. A version other than the current one gets `TERMS_VERSION_OLD`, and the app reloads. Accepting twice changes nothing.
- The other procedures don't check consent. The gate is in the app, so running bots, schedules and saved settings carry on. An app that was open during the deploy can't sign up until it reloads, and the error says so.

### App

- **Sign-up** gets a required checkbox, off by default: "I'm 18 or older, and I agree to the Terms and the Privacy Policy." The links open in a new tab. Submitting without it shows an error next to the box.
- **Existing players** see one card with the same words, links and an Accept button, the next time they open the app. It says their bots are still running. It appears after sign-in and before the email check, in the two places that already hold back an unconfirmed player: `RequireVerified` (`/`, `/plan`, `/plan/return` and `/redeem`) shows the card, and `SendUnverifiedToCenter` (`/a/:accountId`) sends the player to `/`, where the card is. A shared code link redeems only after the player accepts; the code is already kept in the browser until then.
- **Settings stays reachable** without accepting, so a player who disagrees can download their data or delete their account.
- **Links** to Terms, Refunds and Privacy appear under the sign-in and sign-up forms, in the account center and in the docs footer.
- New text goes into the English catalog and the other 27 languages through the existing i18n tools. The card and checkbox say that the documents are in English.

## Errors

| Case | Result |
|---|---|
| Site build without one of its three `PUBLIC_` addresses | The build stops and names the missing value |
| Unknown address on the site | The 404 page, with status 404 |
| Scripts blocked | The page works in the day theme. The toggle is hidden. Questions still open. |
| Accepting fails | The card stays, shows the error and lets the player try again |
| Terms changed while the card was open | The app reloads and shows the new version |

## Tests

- **Rename:** a test that no catalog or docs page contains "GGE Command".
- **Site:** every internal link resolves; each legal page's version matches `LEGAL_VERSION`; clip path count; no request to another host on load.
- **Site in a browser**, in both themes at 390, 820, 1440 and 1920 px: no sideways scroll, no axe violations, the theme survives a reload, and nothing moves with reduced motion. Checked by hand in Safari and Firefox, because the mockup was only tested in Chromium.
- **Runner:** a hold more than a day past is pruned, and a current one stays.
- **API:** sign-up without a version, or with an old one, is refused and creates no user; sign-up with it stores the version; accepting an old version is refused; accepting twice keeps one row; deleting the account deletes the rows; the export contains them.
- **App:** the checkbox blocks submit; the card shows only when needed; Settings opens without accepting; a shared code is redeemed only after accepting.
- **End to end:** the project's `verify` drivers cover sign-up with the checkbox and the card for an existing player.

## Before going live

1. The owner confirms the points at the end of the legal copy file, including the hosting provider's name.
2. A lawyer reads the terms, refunds and privacy text. The pages should not go live before that, and paid plans must not open before it.
