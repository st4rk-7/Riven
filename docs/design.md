# Software design document (SDD)

**Riven** · Version 1.0 · 4 November 2026 · Status: approved by the client, 4 Nov 2026

| Version | Date | Change |
| --- | --- | --- |
| 1.0 | 4 Nov 2026 | First SDD. Collects the design from the core manual, `api.md`, `database.md` and the code on `main` at `05d6100`, and adds the 4 Nov collection decisions. Approved by the client at the 4 Nov demo. |

## 1. Purpose and scope

This document describes how Riven is built. What Riven must do is in the [SRS](requirements.md); requirement IDs (FR, NFR) refer to it. Endpoint details are in [api.md](api.md) and database setup in [database.md](database.md).

Each part is marked **Built** (in code on `main`) or **Planned** (decided, not yet built).

## 2. Architecture

Riven is one application: a web app, an API server with its collection code, one PostgreSQL database, and a browser extension.

```mermaid
flowchart LR
  subgraph Browser
    W[Web app<br/>React + Vite]
    E[Riven extension<br/>Chrome]
  end
  subgraph Server[Server: Node.js + Fastify]
    A[API routes<br/>auth, products, observations, attempts]
    D[Discovery]
    C[Crawler]
    P[Parsers<br/>server/sources]
    M[Matching]
    S[Save path]
  end
  DB[(PostgreSQL)]
  SITE[Competitor sites]

  W -- HTTPS JSON --> A
  E -- offer / attempt --> A
  A --> D --> SITE
  C --> SITE
  D --> P
  C --> P
  A --> S
  C --> S
  D --> M
  S --> M
  S --> DB
  A --> DB
```

| Component | Responsibility | Code |
| --- | --- | --- |
| Web app | Screens; calls the API; never fetches competitor sites | `web/` (app), `web/landing/` (public page) |
| API | Validates requests, derives the retailer from the session, reads and writes the database | `server/app.ts`, `products.ts`, `observations.ts`, `auth.ts` |
| Discovery | Searches a platform for candidate offers for a product (up to 5) | `server/discovery.ts` |
| Crawler | Re-checks known offers on sites that allow server requests | `server/crawler.ts`, `scripts/run-crawler.ts` |
| Parsers | Turn one site's page into an offer; no database or UI code | `server/sources/` |
| Matching | Decides `confirmed`, `unverified` or `mismatch` | `server/matching.ts` |
| Save path | The one place offers are written, for every fetcher | `server/save-observation.ts` |
| Extension | Reads the Amazon page the retailer is viewing and sends the offer | `extension/` |
| Database | Accounts, products, observations, attempts | `server/data/migrations/` |

## 3. Collection pipeline

### 3.1 Current (Built)

Two fetchers feed one save path.

| Fetcher | Trigger | Fetch | Parse |
| --- | --- | --- | --- |
| Server crawler | The extension checks Amazon and eBay. Set a positive `CRAWLER_INTERVAL_MS` to enable the Amazon server fallback. It is off by default and on at riven.sbs (`deploy/compose.yaml`, every 5 minutes, so each product is re-checked when its 6, 12 or 24 hours are due). The manual server fallback is `POST /api/v1/crawl`. | Plain `fetch`, 15-second timeout | Server, `server/sources/amazon.ts` |
| Extension | The retailer opens the extension on an Amazon product page | The retailer's own browser | Extension, using the same `amazon.ts` parser |

Every check writes an attempt (`ok`, `blocked` or `failed`) in the same transaction as any observation. An observation is written only when the offer validates. Earlier observations are never changed by a failure.

### 3.2 Target (Planned, decided 4 Nov 2026)

```text
Fetch (two ways in)                One pipeline (everything else)
─────────────────────              ─────────────────────────────────────────────
Server crawler: fetches URL  ─┐
                              ├─→ site rules → validate → match → save → alert
Extension: sends page HTML  ──┘   (one parser, one attempts table, one save path)
```

1. **Site rules instead of one parser per site.** Each platform is described as data: an ordered list of rules per field (JSON-LD first, then CSS selectors, then a text pattern). One shared extractor reads any page with any site's rules and records which rule matched (NFR-10).
2. **The extension sends the product part of the page, not the parsed offer.** It sends the page's JSON-LD blocks, the product section chosen by the site rule's capture selector, and the page URL; never the header or account area, which hold the viewer's personal data. All parsing, validation, matching, saving and alerts happen on the server, so both fetchers behave the same. The server parses what it receives, then discards it; raw pages are never stored (NFR-12).
3. **Check interval per product.** A default schedule, which each product can override or pause (FR-05). Runs as background jobs outside web requests. Due checks for sites that allow server requests go to the server workers; due checks for sites that block servers (Amazon, eBay) go to any signed-in extension, whichever retailer's Chrome is open; it receives listing URLs only, never who tracks them.
4. **Fetch escalation.** Plain HTTP first; a headless browser only for pages that need JavaScript.
5. **Validation guards.** Suspect prices are recorded as failed attempts (NFR-05); unchanged values within 6 hours are not stored again (FR-06); a large price gap blocks automatic confirmation (FR-04).
6. **Failed pages become fixtures.** A page that could not be parsed is saved, with personal data removed, as a test fixture (NFR-11).

## 4. Data design

```mermaid
erDiagram
  retailers ||--o{ user : has
  user ||--o{ session : has
  user ||--o{ account : has
  retailers ||--o{ products : owns
  retailers ||--o{ observations : owns
  retailers ||--o{ attempts : owns
  products ||--o{ observations : "linked offers"
  products ||--o{ attempts : "checks"
```

| Table | Holds | Key rules |
| --- | --- | --- |
| `retailers` | One workspace (tenant) | No passwords stored here |
| `user`, `session`, `account`, `verification` | Better Auth sign-in data | Generated by Better Auth; `user.retailerId` links a user to a workspace |
| `pending_signups` | Email verification requests before a workspace exists | Token stored only as a SHA-256 hash; password encrypted with the server secret; 24-hour expiry; consumed in the same transaction as workspace/user creation |
| `registration_mail_outbox` | Durable sign-up email queue | Encrypted verification token; worker sends after the API responds, retries failures and discards superseded or expired links |
| `products` | What the retailer tracks: name, brand, optional marketplace item ID (`item_id`) | `retailer_id` required |
| `observations` | One collected offer value: price, currency, availability, seller, optional shipping cost/currency and condition, source, match status, time, fetcher (`extension` or `crawler`) | Price and shipping cost are decimal text or NULL; each cost needs its currency; unknown shipping is NULL, never zero; only `unverified` without a product |
| `attempts` | One collection try: source, status, reason, time | Status is `ok`, `blocked` or `failed` |

- **An offer is not a separate table.** An offer is the series of observations with the same product, source and `item_id`; its latest row gives the current value and match status. Product IDs do not yet record a marketplace, so only a ten-character ASIN from Amazon can confirm or reject a product match by ID. eBay IDs and other generic IDs use title matching and stay unverified for retailer review.
- **Auction and ended eBay pages.** An auction bid is not a fixed offer price, and an ended listing's last price is not current. Collection records their price and currency as unknown and does not claim stock is available; seller, shipping and condition may still be recorded when the page supplies them.
- **eBay variants.** When an eBay page URL has a numeric `var` value, the saved item key is `item ID:var`; offers for two selected variants keep separate histories. The plain item ID remains the key when no variation is selected.
- **Crawler scope.** The server crawler uses Amazon item URLs only. A product's generic item ID enters that crawler only when it has the ten-character ASIN shape; eBay item IDs stay on the extension route.
- **Tenant safety.** Every table has `retailer_id`; composite foreign keys stop linking one retailer's rows to another's product. Queries always filter by the session's retailer (NFR-01).
- **Removing a product** deletes its observations and attempts in one transaction, so its history goes with it.

## 5. API design

All routes are under `/api/v1`, return JSON and need a signed-in session unless marked public. Errors use `{ "code": "...", "message": "..." }`. Full request and response details: [api.md](api.md).

| Area | Method and path | Purpose |
| --- | --- | --- |
| Auth | `POST /auth/sign-up`, `POST /auth/verify-sign-up`, `POST /auth/sign-in`, `POST /auth/sign-out`, `GET /auth/me` | Email-gated workspace creation and session handling (Better Auth) |
| Products | `GET /products`, `POST /products`, `DELETE /products/:id` | List, add, remove a product |
| Discovery | `POST /products/:id/discover` | Find competitor offers for a product |
| Observations | `GET /observations`, `POST /observations` | Read offers; save an offer from the extension |
| Matching | `PATCH /observations/:id` | Retailer confirms or rejects an offer |
| Offers | `DELETE /observations/:id/listing` | Remove a competitor offer from a product |
| Attempts | `GET /attempts`, `POST /attempts` | Read attempts; record an extension attempt |
| Collection | `POST /crawl` | Run the crawler now |
| Legacy (public) | `GET /demo-observation`, `GET /practice-observation` | Sprint 1 checkpoint routes; candidates for removal |

## 6. UI design

| Screen | Purpose | Code |
| --- | --- | --- |
| Landing page | Public product page at `/` | `web/landing/` |
| Sign-in | Retailer signs in | `web/screens/SignIn.tsx` |
| Sign-up | Retailer creates an empty workspace | `web/screens/SignIn.tsx` |
| Search | List and search the retailer's tracked products | `web/screens/Search.tsx` |
| Add product | Create a product | `web/screens/AddProduct.tsx` |
| Competitors | Offers for a product with match status; confirm, reject, remove | `web/screens/Competitors.tsx` |
| Detail | One product: offers and price history | `web/screens/Detail.tsx` |

Visual direction (colours, type, components) is in [PRODUCT.md](../PRODUCT.md#brand-commitments).

## 7. Design rules

1. The retailer always comes from the verified session, never from the request body (NFR-01).
2. Every collection try writes an attempt; an observation only when it validates (FR-06).
3. Money is a decimal string plus a currency; never a floating-point number. Missing price is NULL, not zero (NFR-05). Discovery records stock as unknown because search-card prices do not establish availability.
4. Matching order: identifier, then conflicting details, then title. A title alone never confirms (FR-04).
5. Parsers only parse. They do not write the database or know about the UI (NFR-07).
6. The web app reads the database through the API and never contacts a competitor site.

## 8. Deployment

- **Live:** https://riven.sbs on a VPS (Ubuntu 24.04) with Docker Compose; Caddy serves HTTPS and proxies to the app. Files: `deploy/compose.yaml`, `deploy/Caddyfile`. Steps: [setup](setup.md#live-deployment).
- **One process** serves the built web app and the API from the same address.
- **CI:** GitHub Actions installs dependencies, typechecks and runs the tests on each pull request (`.github/workflows/ci.yml`).

## 9. Decision log

Format: date · decision · why · trade-off.

| Date | Decision | Why | Trade-off |
| --- | --- | --- | --- |
| 30 Sep 2026 | TypeScript, React + Vite, Fastify, PostgreSQL, Better Auth | One language end to end; small, well-documented tools | Fewer built-in features than a full framework |
| 10 Oct 2026 | Riven lists competitors automatically; the retailer confirms or rejects | Client decision; retailers should not need to know every competitor | Discovery can find wrong products, so matching must stay cautious |
| 10 Oct 2026 | Matching order: identifier, conflict check, title as `unverified`, retailer decides | Titles alone are unreliable | More offers wait for the retailer |
| 12 Oct 2026 | Amazon pages come through a Riven browser extension | Amazon refused server requests in the live check | Amazon updates only when the retailer views a page |
| 24 Oct 2026 | Plain `fetch` for Amazon instead of Crawlee | Crawlee's browser-like headers got non-HTML replies | No built-in queue or retries; handled in Riven's own code |
| 24 Oct 2026 | One save path for both fetchers | Offers behave the same whichever way they arrive | — |
| 24 Oct 2026 | Live site on a VPS behind Caddy | Low cost; automatic HTTPS | Team maintains the server |
| 4 Nov 2026 | One pipeline, two fetchers; extension sends the page, server parses (section 3.2) | Simplest design that still works on sites that block servers | Pages must be handled carefully for privacy |
| 4 Nov 2026 | Site rules as data, fetch escalation, per-product schedule, validation guards | A common pattern in price trackers; adding a site needs no code change | More upfront work than one parser per site |
| 4 Nov 2026 | Collection code is written by the team; no third-party tracker code is copied | Keeps Riven free of other projects' licence terms | Riven writes its own implementation |
| 4 Nov 2026 | AI-assisted page reading and regional proxies are optional, off by default | Useful for awkward pages and regional prices | Paid services need client agreement |
| 4 Nov 2026 | Client approved SRS v1.0 at the demo, including per-product check intervals and the MoSCoW priorities | Client review of the live app and documents | Default interval value still to set |
| 11 Nov 2026 | Scheduled checks are claimed from PostgreSQL by a few background workers (`FOR UPDATE SKIP LOCKED`), not by one fixed interval | Per-product intervals without adding a queue service | Workers and retries are Riven's own code |
| 11 Nov 2026 | Offers use a generic item ID instead of the Amazon-only `asin` | eBay item IDs do not fit the ASIN format | One migration across observations and products |
| 11 Nov 2026 | Team set the open values: 6 h default interval and 12 h stale threshold (client changed them from 24 h and 48 h on 12 Nov), alert conditions, tiers; eBay as second platform ([Sprint 2 record](sprints/sprint-2.md)) | Unblocks Sprint 2 | eBay collection method still open |
| 13 Nov 2026 | The extension is the collector for sites that block servers: on request, and on schedule in the background while Chrome is open; the server crawler stays as a per-site fallback (RIV-43) | A plain server fetch got HTTP 403 on every eBay item page tested; Amazon refused server requests on 12 Oct | Checks run only while some retailer has Chrome open; checks use the retailer's own connection, so the pace stays slow |
| 13 Nov 2026 | The extension sends only the product part of a page (JSON-LD blocks, the product section chosen by the site rule, the URL); the server does all parsing | Keeps one pipeline on the server and keeps the viewer's name, address and orders off the server | Each site rule needs a capture selector |
| 13 Nov 2026 | Any signed-in extension checks any due shared listing, not only its own retailer's | Every open browser helps, so offers rarely go stale as retailers sign up | A retailer's browser and connection collect for others; disclosed at install, can be turned off; extensions never learn who tracks a listing |
| 13 Nov 2026 | Public listing readings are stored once per listing and shared by every retailer tracking it; tracking, decisions and own prices stay per retailer (RIV-44) | One retailer's reading keeps the listing fresh for all, which matters for extension-only sites like eBay | One more table and migration; reads must never reveal who else tracks a listing |

A decision is revisited when a test, the client or a site's behaviour shows it no longer works.
