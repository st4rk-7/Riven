# Test plan

**Riven** · Version 1.0 · 4 November 2026 · Status: approved by the client, 4 Nov 2026

| Version | Date | Change |
| --- | --- | --- |
| 1.0 | 4 Nov 2026 | First test plan, written from the tests and CI on `main` at `05d6100`. Approved by the client at the 4 Nov demo. |

## 1. Purpose and scope

This plan says how Riven is checked: which test levels exist, what each requirement in the [SRS](requirements.md) is checked by, and what is still untested. It covers the server, database, web app and extension. Design terms are explained in the [SDD](design.md).

## 2. Test levels

| Level | What it checks | Tool | Where | Status |
| --- | --- | --- | --- | --- |
| Static | Types in server, web app and extension | TypeScript (`tsc`) | `npm run typecheck` | Built; runs in CI |
| Unit | Parsers, matching, input checks, seed rules. No database, no network | Vitest | `server/**/*.test.ts`, `scripts/**/*.test.ts` | Built; runs in CI |
| Integration | API, sign-in, tenant isolation, save path, crawler and discovery against a real PostgreSQL | Vitest + PostgreSQL | Tests marked with `TEST_DATABASE_URL` | Built; runs in CI |
| Schema | The live database matches the migrations and auth configuration | `scripts/check-database.ts` | `npm run db:check` | Built; runs in CI |
| Manual | Screens, the extension in real Chrome, the live site | Checklist (section 6) | Recorded in the pull request | Built as a practice; no fixed checklist until now |
| UI automated | Screens in a browser | — | — | Not built |
| Performance, restore | NFR-03, NFR-08, NFR-09 | — | — | Not built |

## 3. Environment and test data

- **Automated tests never contact live sites.** Pages come from saved HTML fixtures in `server/sources/fixtures/` or from a local test server inside the test.
- **Database:** integration tests need `TEST_DATABASE_URL`, a separate test database. CI starts PostgreSQL 18 for this. Setup: [setup](setup.md).
- **Accounts:** tests create throwaway retailers and remove them. Seed data is clearly synthetic.
- **Fixtures:** saved Amazon pages cover a normal product, a price in a different layout and a page with no offer.

## 4. How to run

```bash
npm run typecheck
```

```bash
npm test
```

```bash
npm run test:integration
```

`npm test` runs every test; integration tests skip themselves when `TEST_DATABASE_URL` is not set. `npm run test:integration` runs only the integration tests and fails if the database is not set.

## 5. Entry and exit criteria

- **Before merging a pull request:** CI passes (typecheck, `db:check`, all tests), and the pull request says which checks were run and their results.
- **A change to screens or the extension** also needs the matching manual checks from section 6, recorded in the pull request.
- **A new rule or bug fix** comes with a test that fails without it.
- A check that was not run is never reported as passed.

## 6. Manual checklist

Run on the live site (https://riven.sbs/app) or locally before a demo or release.

| # | Check | Requirement |
| --- | --- | --- |
| M1 | Sign in, refresh the page, sign out; signed-out pages show no data | FR-01 |
| M2 | Add a product by name, and by Amazon link | FR-02 |
| M3 | Run discovery; at most 5 offers appear; running it again adds no duplicates | FR-03 |
| M4 | Confirm, reject and remove an offer; the change survives a refresh | FR-04 |
| M5 | On an Amazon product page, send it with the extension; the offer appears with source and time | FR-05 |
| M6 | Product detail shows price history; a failed check does not remove earlier values | FR-06, FR-07 |
| M7 | On the competitor list and offer detail, verify that missing price, unknown stock, unverified match, repeated failures and stale data look distinct. Verify that stale offers leave current lowest price, average and in-stock counts. Earlier valid history stays visible, the latest stale point is omitted, and each currency has its own chart. Leave the page open across the 12-hour deadline and check that the badge and chart update without a reload. A successful refresh clears the failure state and restores current comparisons. | FR-11, NFR-04 |
| M8 | Main tasks work with the keyboard only and on a narrow screen | NFR-06 |
| M9 | A second retailer account sees none of the first account's data | NFR-01 |
| M10 | Send a page with the extension. On capture or submit failure, the popup shows a safe status and allows retry. A lost response shows an unconfirmed result while the page can still save. When connected again, queued capture-failure reports stay in their original workspace and each action settles once. | FR-06, NFR-01, NFR-02 |

### RIV-48 workspace navigation and sign-out

Use the local Playwright environment and a throwaway retailer. These checks apply to FR-01, NFR-01, and NFR-06.

| Check | Expected result |
| --- | --- |
| Responsive workspace shell | Check 320, 360, 375, 390, 430, 544, 630, 639, 640, 641, 767, 768, 769, 1023, 1024, 1025, 1280, 1440, and 1920 CSS px with long workspace, product, and offer names. The existing logo and Riven wordmark stay left and are vertically centered in the 64 px header. The account menu (workspace name and Sign out) sits beside the logo in the desktop sidebar and on the right of the navigation bar below 1024 px, after Products in keyboard order. The workspace name stays in the authenticated session and is absent from the header. The 224 px desktop sidebar holds the logo, Products and Sign out; there is no top bar on desktop. One keyboard-reachable Products link keeps its icon and uses `aria-current="page"` on its list. Shell controls have at least 44 × 44 CSS px targets. Titles and actions fit without horizontal overflow on short mobile viewports, and wide content stays within the shared maximum width. |
| Keyboard navigation, motion, and history | Focus is visible, Sign out has distinct resting, hover, and pressed states, and shared navigation transitions stop under reduced motion. The skip link focuses main content without adding a history entry. Offer detail refresh, Back, Forward, and the Back to offers fallback work. |
| Confirm or dismiss sign-out | The same Sign out button opens the named alert dialog on all layouts. Cancel has initial focus. Tab and Shift+Tab stay in the dialog. Cancel and Escape send zero POSTs and return focus to the original trigger, including when the open dialog is resized between 1023 and 1024 CSS px in both directions at a 500 px viewport height. Confirmation sends one request and shows pending feedback. |
| Request failure and timeout | Abort a request before it reaches the server and hold another until the client timer expires. A fresh session check resolves the result when available. If the check fails, the dialog explains the uncertainty and offers another check or a retry. |
| Successful retry or lost response after server success | Verify a normal sign-out and separately withhold the response after the real server revokes the session. A fresh check returning 401 returns the user to sign-in. Protected Products returns 401, and Email receives focus only on the return from sign-out. |

Run `npm run typecheck` and `npm run test:e2e`. The E2E command builds the production web app before launching Chromium. Record the commands and actual results in the pull request.

On 2026-12-11, the shared-header build passed TypeScript and all eight Chromium tests. The automated checks used long names, verified keyboard navigation and focus restoration in both resize directions, and retained the existing sign-out recovery coverage. A separate Chromium walkthrough resized Products, Add Product, Competitor Offers, and offer detail through all 19 widths without refreshing or finding page-level horizontal overflow. The offer detail at 320 px placed its title above the Back to offers action.

On 2026-12-11, the final header cleanup passed TypeScript, the production build, and all eight Chromium tests. AT-004 verified the subtitle was absent, the same retailer name and ID were returned by the session API, the logo and controls were centered at all 19 widths, and the 176 px desktop sidebar aligned with the main content. AT-003 still passed its two-account isolation checks. A local browser walkthrough checked Products and offer detail at the same widths. The configured font CDN was blocked in that browser, so the walkthrough used fallback fonts.

Physical-device testing remains outstanding. The production build still emits Vite's existing bundle-size warning.

## 7. Requirement coverage

| Requirement | Automated tests | Manual | Gap |
| --- | --- | --- | --- |
| FR-01 Accounts | `auth.integration`: sign-up leaves no account before verification, uses one response for new/existing emails, queues mail separately, retries delivery failure, consumes a link once, rejects expired links, creates an isolated workspace, and preserves malformed/cross-site/rate-limit checks; sign-out and session isolation | M1 | Administrator role not built; production mail delivery needs a live check |
| FR-02 Products | `products.test`: name, link and invalid input; `auth.integration`: remove only own product | M2 | Edit not built |
| FR-03 Discovery | `discovery.test`: one candidate per ASIN, no invented seller or price, stops at 5, no match adds nothing | M3 | — |
| FR-04 Matching | `matching.test`: same ASIN, different ASIN, model number, pack size, a dimension such as `1920 x 1080` is not a pack size, title stays unverified; `features/matching.feature` (`npm run test:bdd`): ASIN confirms, title alone never confirms; `crawler.test`: a direct database update stores the retailer's decision (the API route is not called) | M4 | Price-gap guard not built; no automated test of the match-decision API route (`PATCH /api/v1/observations/:id`) |
| FR-05 Collection | `amazon-collector.test`: parse, 503 and non-HTML and CAPTCHA pages recorded as blocked, no retry, allowed hosts only; `crawler.test`: crawl, blocked, one retailer only, both fetchers update one offer | M5 | Per-product schedule, extension sending pages, site rules not built |
| FR-06 History | `auth.integration`: failed attempts keep observations, rollback when the attempt write fails; `crawler.test`: blocked does not erase | M6 | Skip-unchanged rule not built |
| FR-07 Comparison | — | M6 | Own price not built; no automated UI test |
| FR-08 to FR-10 | — | — | Not built |
| FR-11 Honest states | `auth.integration`: listing and retailer isolation, repeated failures and recovery; `attempts.test`: 12-hour boundary; `offer-history.test`: stale latest point omitted | M7 | |
| NFR-01 Security | `auth.integration`: product isolation, ignores a client-supplied retailer, cross-site writes refused, remove only own data; `seed.integration`: each retailer sees only its data | M9 | — |
| NFR-02 Reliability | `amazon-collector.test`: no retry after blocked | — | 10-second spacing, 3 tries not built |
| NFR-05 Accuracy | `amazon.test`: price parsing, never guesses; `auth.integration`: missing currency refused | — | Suspect-price rule not built |
| NFR-06 Usability | — | M8 | No automated check |
| NFR-03, 08, 09 | — | — | Not built |
| NFR-10 to 12 | — | — | Not built (site rules, failed-page fixtures, privacy) |

eBay fixture coverage on this branch: `server/sources/extract.test.ts` reads privacy-scrubbed excerpts of saved signed-out Buy It Now, variation and auction pages without network. The auction case checks that a bid is not shown as a fixed offer price; the variation case checks that a numeric `var` URL value makes a separate item key. `server/offer-url.test.ts` checks that the app opens the selected variant. The ended page remains explicitly synthetic; it tests stale-price handling, not live ended-listing markup. `server/auth.integration.test.ts` checks that a saved Buy It Now page reaches the database with seller, shipping cost, currency and condition, and that two eBay variants have separate histories. Obtain and review a real ended page through the approved extension route before claiming that live layout works.

`seed.integration` needs `RIVEN_SEED_PASSWORD` and is skipped in CI; it runs locally.

## 8. Planned tests

Each planned rule in the SRS gets its test in the same pull request that builds it.

| Rule | Test to add |
| --- | --- |
| Site rules (NFR-10) | The same fixtures pass through the shared extractor with the existing expected values |
| Extension sends the page (FR-05, NFR-12) | The server parses a sent page; the page is not stored |
| Suspect price (NFR-05) | A price of 0 or under 10% of the last good price saves a failed attempt, not an observation |
| Skip unchanged (FR-06) | An identical value within 6 hours saves an attempt only |
| Price-gap guard (FR-04) | An offer more than 40% away from confirmed offers stays `unverified` |
| Per-product schedule (FR-05) | A paused product is not checked; a due product is |
| Freshness (FR-11, NFR-04) | At exactly 12 hours without a successful check, mark the offer stale. One failed or blocked attempt shows a warning. Two in a row mark checks failing. A success clears the failure streak and refreshes freshness even when the price is unchanged. With the detail page left open across its deadline, the badge and chart update without reloading the page. |

## 9. Results

Results live with the change they check: the CI run and the pull request. This plan records no results of its own.
