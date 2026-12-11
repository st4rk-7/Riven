# Riven API

Status: implemented backend routes in this checkout. Real-browser extension
integration checks remain pending.

Authentication uses Better Auth 1.7.11 and PostgreSQL. Public sign-up requests
email verification; the workspace and first user are created when the link is used.

Base path: /api/v1
Request and response bodies use JSON unless stated otherwise.
All examples contain illustrative data.

## Authentication and ownership

- Authentication uses a server-verified session in an HttpOnly cookie.
- Production cookies require Secure and an appropriate SameSite policy.
- The backend derives retailer identity from the verified session.
- Clients cannot choose a retailer identity through request fields.
- Every product, observation and attempt belongs to a retailer.
- Observations and attempts retain retailer ownership even when productId
  is null.
- Product matching considers only the signed-in retailer's products.
- Missing, invalid or expired sessions return 401 on protected endpoints.
- Cookie, origin and CSRF handling for both the web app and extension
  is restricted to the configured WEB_ORIGIN, API origin and optional exact
  RIVEN_EXTENSION_ORIGIN. Browser writes must include a trusted Origin.
  Non-browser writes without Origin require X-Riven-Client: riven.
  Cross-origin browser requests must use credentials: include.
- Sessions expire after 24 hours without automatic refresh. Every protected
  request verifies the database session; there is no client-side session cache.
- Authenticated responses use Cache-Control: no-store.

## Errors

Errors use this shape:

```json
{
  "code": "UNAUTHENTICATED",
  "message": "Please sign in."
}
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | INVALID_REQUEST | Invalid authentication request |
| 400 | INVALID_PRODUCT | Invalid product details or unreadable product page |
| 400 | INVALID_STATUS | Unsupported or missing match status |
| 400 | INVALID_OFFER | Invalid observation request |
| 400 | INVALID_ATTEMPT | Invalid attempt request |
| 400 | INVALID_PAGE | Captured-page request is missing a valid URL or HTML |
| 400 | INVALID_SCHEDULE | Unsupported product check interval |
| 400 | UNSUPPORTED_SOURCE | Source is not supported |
| 401 | INVALID_CREDENTIALS | Email or password is incorrect |
| 401 | UNAUTHENTICATED | Missing, invalid or expired session |
| 400 | INVALID_TOKEN | Sign-up verification link is invalid, expired or already used |
| 403 | FORBIDDEN_ORIGIN | Request origin is not allowed |
| 404 | NOT_FOUND | Requested product or observation is missing or not owned by the retailer |
| 422 | UNREADABLE_PAGE | A supported captured page did not contain a valid offer |
| 429 | RATE_LIMITED | Too many sign-in attempts; see Retry-After |
| 503 | SIGNUP_UNAVAILABLE | Mail sender is not configured |
| 500 | INTERNAL_ERROR | Unexpected server failure |
| 502 | — | Practice endpoint returns `{ "error": "Could not collect from the practice site." }` rather than the common error shape |

Messages must not expose passwords, session tokens, database details
or internal stack traces.

## Public observation examples

These two demonstration endpoints require no session, accept no request body,
and do not write observations or collection attempts.

### GET /api/v1/demo-observation

Success: 200. The values are a fixed synthetic fixture, not a live marketplace price.

```json
{
  "mode": "synthetic",
  "productName": "Sample wired mouse",
  "price": "19.99",
  "currency": "GBP",
  "availability": "in_stock",
  "source": "Synthetic fixture (not Amazon)",
  "observedAt": "2026-09-30T00:00:00Z",
  "matchStatus": "unverified"
}
```

There is no route-specific input error. An unexpected server failure uses
`500 INTERNAL_ERROR`, in the common error shape above.

### GET /api/v1/practice-observation

Success: 200. The server fetches one fixed page from `books.toscrape.com`;
its price, stock and observation time depend on that response. This is a
practice-site reading, not an Amazon offer.

```json
{
  "mode": "practice",
  "productName": "A Light in the Attic",
  "price": "51.77",
  "currency": "GBP",
  "availability": "in_stock",
  "source": "books.toscrape.com (practice site)",
  "observedAt": "2026-10-19T09:00:00Z",
  "matchStatus": "unverified"
}
```

If the practice page cannot be fetched or read, success is not implied:
the route returns 502 with its existing error shape:

```json
{ "error": "Could not collect from the practice site." }
```

## Sign in

### POST /api/v1/auth/sign-in

Request:

```json
{
  "email": "retailer@example.com",
  "password": "<password>"
}
```

Success: 200. The server sets the session cookie.

```json
{
  "user": {
    "id": "user-1",
    "name": "Demo User"
  },
  "retailer": {
    "id": "retailer-1",
    "name": "Demo Store"
  }
}
```

Errors:
- 400 INVALID_REQUEST for malformed input.
- 401 INVALID_CREDENTIALS for an incorrect email or password.

Use the same credentials error whether or not the email exists.
Passwords and session tokens are never returned in the JSON response.
Sign-in permits up to five attempts per client IP in a 60-second window.
The limiter is process-local; multiple server processes require shared storage.
Login accepts only email and password.

## Public sign-up

### POST /api/v1/auth/sign-up

Request:

```json
{
  "retailerName": "Example Store",
  "email": "owner@example.com",
  "password": "<at least 12 characters>"
}
```

Success: 202 for both a new and an existing email. No session, retailer or user
is created yet. The response body is always:

```json
{ "message": "Check your inbox to finish creating your account." }
```

A new email is queued for a single-use verification link that expires after 24 hours.
An existing email is queued for a notice to sign in or request a password reset.
The response waits at least one second to reduce account-enumeration timing
differences. A separate worker sends and retries queued mail; provider latency does
not hold up the API response. Network and database latency can still vary. The browser never
submits a retailer ID. The sign-up limiter allows five attempts per client IP
per minute in one server process.

Errors: 400 `INVALID_REQUEST` for invalid fields, 429 `RATE_LIMITED` with
`Retry-After`, 403 `FORBIDDEN_ORIGIN` for an untrusted browser origin, and 503
`SIGNUP_UNAVAILABLE` when the sender is not configured. Delivery failures are
retried without exposing the address in the public response.

### POST /api/v1/auth/verify-sign-up

Request:

```json
{ "token": "<single-use token from the email link>" }
```

Success: 200. Atomically consumes the unexpired token and creates the retailer,
verified first user and credential account. Sets an HttpOnly session cookie and
returns the same `user` and `retailer` shape as sign-in. A second use or expired
token returns 400 `INVALID_TOKEN`. An untrusted origin returns 403.

## Current session

### GET /api/v1/auth/me

Requires a valid session.

Success: 200. Returns the same user and retailer shape as sign-in.

Missing, invalid or expired sessions return 401 UNAUTHENTICATED.

## Sign out

### POST /api/v1/auth/sign-out

Invalidates the current session and clears its cookie.

Success: 204 with no response body.
If the session is already absent or expired, still clear the cookie
and return 204.

A previously valid session must no longer authorize requests after
sign-out.

## Products

### GET /api/v1/products

Requires a valid session.
Returns only the signed-in retailer's products.

Success: 200.

```json
{
  "products": [
    {
      "id": "product-1",
      "name": "Wireless Mouse",
      "brand": "Logitech",
      "itemId": null,
      "ownPrice": null,
      "ownCurrency": null
    }
  ]
}
```

Returns {"products": []} when the retailer has no products.
itemId may be null. ownPrice is a decimal string or null; ownCurrency is a
three-letter code or null.

Missing, invalid or expired sessions return 401 UNAUTHENTICATED.

### POST /api/v1/products

Requires a valid session. Adds a product the signed-in retailer sells.

Send either an Amazon product link, whose page Riven reads for the name and
ASIN (Amazon UK, US and SG hosts only):

```json
{ "url": "https://www.amazon.co.uk/dp/B00552K0GM" }
```

or the details typed by hand (brand and itemId are optional):

```json
{ "name": "Wireless Mouse", "brand": "Logitech", "itemId": "B00552K0GM" }
```

Success: 201 with the product, in the same shape as GET /api/v1/products.
Earlier offers not linked to any product are linked to it when they match.

Returns 400 INVALID_PRODUCT for a blank name, unknown fields, or a link
Riven cannot read (another site, or Amazon blocked the request).

### PATCH /api/v1/products/:id

Requires a valid session and a trusted write origin. `id` is a product ID.

Request:

```json
{ "name": "Wireless Mouse", "brand": "Logitech", "ownPrice": "24.99", "ownCurrency": "GBP" }
```

`name` is required (1–500 characters after trimming). Omitting `brand`
clears it. Omit `ownPrice`, or send null or an empty string, to clear the
price and currency. A supplied price needs a three-letter currency code.
The item ID cannot be changed here.

Success: 200 with the updated product in the same shape as an item in the
GET products response:

```json
{ "id": "product-1", "name": "Wireless Mouse", "brand": "Logitech", "itemId": "B00552K0GM", "ownPrice": "24.99", "ownCurrency": "GBP" }
```

For invalid input, the response is 400, for example:

```json
{ "code": "INVALID_PRODUCT", "message": "Enter a product name, and a price like 1049.00 with a currency." }
```

A missing or other retailer's product returns 404 NOT_FOUND.

### PATCH /api/v1/products/:id/schedule

Requires a valid session and a trusted write origin. Only the product owner
can update its schedule.

Request: send `{ "checkEveryHours": 12 }` with an interval of `6`, `12`, or `24`.
Send `{ "checkEveryHours": null }` to pause checks.

Success: 200 with `checkEveryHours` and `nextCheckAt`; for a paused product:

```json
{ "checkEveryHours": null, "nextCheckAt": null }
```

Invalid intervals return 400, for example:

```json
{ "code": "INVALID_SCHEDULE", "message": "checkEveryHours must be 6, 12, 24, or null." }
```

Other errors: 401 UNAUTHENTICATED, 403 FORBIDDEN_ORIGIN, or 404 NOT_FOUND.

### POST /api/v1/products/:id/discover

Requires a valid session and a trusted write origin (see Authentication and
ownership). `id` is a product ID. No request body is required.

Searches Amazon using the signed-in retailer's product name and brand. Saves
eligible new candidates as crawler observations and records successful
collection attempts. Discovery stops adding candidates once the product has
five distinct Amazon listings.

Success: 200.

```json
{ "discovered": 2 }
```

`discovered` counts newly saved candidates. A missing product, a product
owned by another retailer, or no new candidates returns
`200 { "discovered": 0 }`. A non-success response from Amazon also produces
zero. A thrown search or database error returns 500, for example:

```json
{ "code": "INTERNAL_ERROR", "message": "The request could not be completed." }
```

### POST /api/v1/products/:id/discover/ebay

Requires a valid session and a trusted write origin. eBay blocks searches from
Riven's server, so the website asks the Riven extension to search eBay in a
background tab of the retailer's browser and sends the result cards here.

```json
{ "candidates": [
  { "itemId": "317159518381", "productName": "Sony WH-1000XM6 Headphones | Black", "price": "360.00", "currency": "USD" }
] }
```

`itemId` is the 12-digit eBay item number. `price` is a single US dollar price
with two decimals, or `null` with `currency: null` for a range or a converted
price. At most 60 candidates. Matching cards are saved like Amazon discovery
results: source `eBay US`, unverified, at most five eBay listings per product.

Success: `200 { "discovered": 3 }`. Invalid fields return
`400 INVALID_CANDIDATES`; a product of another retailer returns 404.

### DELETE /api/v1/products/:id

Requires a valid session and a trusted write origin. `id` is a product ID.
No request body is required.

Deletes the signed-in retailer's product, its linked observation history, and
its linked collection attempts in one transaction. Other retailers' records
and unlinked records are unaffected.

Success: 204 with no response body. A missing or other retailer's product
returns 404, for example:

```json
{ "code": "NOT_FOUND", "message": "Product not found." }
```

## Observations

### GET /api/v1/listings/due

Requires a valid session. Claims up to six distinct public Amazon or eBay listing
URLs due in the signed-in retailer's workspace. Includes confirmed observations
and a product's own item ID before its first observation. For an ID with no recorded
marketplace, Amazon uses the configured Amazon host and eBay uses the US marketplace.
Two extensions in the same workspace share a five-minute reservation.
A successful extension submission in that workspace releases the
reservation and defers the next check according to each tracking product's interval.
An incomplete check becomes eligible again when the reservation expires.

Success: 200 with `{ "listings": [{ "url": "https://www.ebay.co.uk/itm/389832446625" }] }`.
If no listings are due, `listings` is empty. The response includes no retailer
or product identifiers. Sharing the collected readings between retailers is tracked
separately in RIV-44.

### GET /api/v1/observations

Requires a valid session. Returns the signed-in retailer's observations and public
readings for the listings they track, newest first. For a shared reading,
`productId` and `matchStatus` belong to the signed-in retailer. Its optional
`trackingId` is the retailer's observation ID for match and removal requests.
Other retailers' tracking records, identifiers, and decisions stay private.
Shared history includes eligible readings collected before the retailer began
tracking. Discovery previews remain private, carry `discoveryPreview: true`,
and are secondary to collected readings in the dashboard.
When freshness is requested, an eligible shared reading counts as a successful
check for the tracked listing. The failure streak counts only that retailer's
failed or blocked attempts after the latest success.

Success: 200.

```json
[
  {
    "id": "observation-1",
    "productId": null,
    "itemId": "B000000001",
    "productName": "Example wireless mouse",
    "price": "19.99",
    "currency": "GBP",
    "availability": "in_stock",
    "seller": null,
    "shippingCost": null,
    "shippingCurrency": null,
    "condition": null,
    "source": "Amazon UK",
    "observedAt": "2026-10-19T09:00:00Z",
    "matchStatus": "unverified",
    "collectedVia": "extension"
  }
]
```

Returns [] when the retailer has no observations.

Pass `?includeFreshness=true` to include a `freshness` object on each observation.
It describes the current state of the listing within the signed-in retailer's
workspace, so historical observations for the same listing share this summary.

- `lastCheckedAt` is the latest attempt time, or null if no per-listing attempt is known.
- `lastSuccessfulAt` is the latest successful attempt time, or null if none is known.
- `consecutiveFailures` counts failed and blocked attempts since the latest success.
- `checkStatus` is `unknown` when no listing-level check is known, `healthy`
  after a successful check, `retrying` after one consecutive failure, or
  `failing` after two or more. Both failed and blocked attempts count. A
  successful check resets the streak, including when the reading is unchanged.
- `staleAt` is the UTC timestamp 12 hours after the last successful check. For
  older listings without a recorded per-listing success, it uses their latest
  observation time. That fallback leaves `lastSuccessfulAt` null. The deadline
  is null if neither time is known.
- `isStale` is true when the server response is generated at or after `staleAt`.

Field meanings:
- productId: linked retailer product ID, or null when unmatched.
- price: decimal string with two decimal places, or null.
- currency: three uppercase letters, or null.
- A non-null price requires a currency.
- seller: seller name, or null when unavailable.
- shippingCost: decimal string with two places, or null when unavailable; explicit free shipping is `"0.00"`.
- shippingCurrency: three uppercase letters or null; required when shippingCost is present.
- condition: the marketplace's condition text (for example `"New"`, `"Used"` or `"Open box"`), or null when unavailable.
- availability: in_stock, out_of_stock or unknown.
- matchStatus: confirmed, unverified or mismatch.
- collectedVia: extension or crawler.
- observedAt: server-generated ISO 8601 UTC timestamp.

Missing values must not be replaced with zero or guessed values.
An unmatched observation still belongs to the signed-in retailer.

Missing, invalid or expired sessions return 401 UNAUTHENTICATED.

### POST /api/v1/observations

Requires a valid session.
Accepts one offer collected by the browser extension.

Request:

```json
{
  "pageUrl": "https://www.amazon.co.uk/dp/B000000001",
  "itemId": "B000000001",
  "productName": "Example wireless mouse",
  "price": "19.99",
  "currency": "GBP",
  "availability": "in_stock",
  "seller": null,
  "shippingCost": null,
  "shippingCurrency": null,
  "condition": null
}
```

Validation:
- pageUrl must be a valid URL from a supported source.
- Accepted hostnames are amazon.co.uk, amazon.com, amazon.sg, ebay.com and
  ebay.co.uk, including their www variants.
- itemId must contain 1–64 letters, digits, colons, underscores or hyphens.
- productName must contain 1–500 characters after trimming.
- price must be a decimal string with two decimal places, or null.
- currency must contain three uppercase letters, or be null.
- A non-null price requires a currency.
- availability must be in_stock, out_of_stock or unknown.
- seller must contain at most 200 characters after trimming, or be null.
- shippingCost, shippingCurrency and condition are optional; missing values become null.
- A non-null shippingCost needs a three-letter shippingCurrency. Condition is at most 80 characters.

Success: 201.
Returns one observation object using the GET observation shape.
Also records a successful attempt for the same retailer.

The backend generates the ID, timestamp, source and match status.
The request cannot select retailer ownership or confirm its own match.
An unmatched observation has productId: null and remains unverified.
A failed write must not leave a partially recorded successful collection.

Errors:
- 400 INVALID_OFFER for invalid fields.
- 400 UNSUPPORTED_SOURCE for an unsupported source.
- 401 UNAUTHENTICATED for a missing, invalid or expired session.

Invalid offers from a supported source record a failed attempt after
authentication. An invalid offer does not create an observation.
Unsupported sources are rejected.

### POST /api/v1/pages

Requires a valid session and a trusted write origin. The extension sends only
the product part of a supported marketplace page, plus its URL. The server
parses the HTML using the site rules, saves the observation and a successful
attempt in one transaction, and discards the HTML. It does not store the page.

Request (the `html` value is one JSON string):

```json
{
  "pageUrl": "https://www.amazon.co.uk/dp/B000000001",
  "html": "<html><body><div id=\"centerCol\"><h1 id=\"productTitle\">Example wireless mouse</h1><input name=\"ASIN\" value=\"B000000001\"></div><div id=\"rightCol\"><div id=\"buybox\"><span class=\"priceToPay\"><span class=\"a-offscreen\">£19.99</span></span></div><div id=\"availability\">In Stock</div></div></body></html>"
}
```

`pageUrl` must be a URL from a supported host; `html` must be nonempty and at
most 2,000,000 characters. The request body limit is 3 MiB. The response has
the same observation shape as GET /api/v1/observations. For example:

```json
{
  "id": "observation-2",
  "productId": null,
  "itemId": "B000000001",
  "productName": "Example wireless mouse",
  "price": "19.99",
  "currency": "GBP",
  "availability": "in_stock",
  "seller": null,
  "shippingCost": null,
  "shippingCurrency": null,
  "condition": null,
  "source": "Amazon UK",
  "observedAt": "2026-10-19T09:00:00Z",
  "matchStatus": "unverified",
  "collectedVia": "extension"
}
```

Success: 201. The server derives retailer ownership from the session and
records which site rules matched in the database. An unreadable page records
a failed attempt and returns 422, without a new observation:

```json
{ "code": "UNREADABLE_PAGE", "message": "Not an Amazon product page: no product title found." }
```

A detected marketplace challenge records a blocked attempt and returns
422 BLOCKED_PAGE without a new observation. Other errors include 400
INVALID_PAGE for missing or invalid URL/HTML, 400 UNSUPPORTED_SOURCE for
an unsupported host, and 401 UNAUTHENTICATED for a missing or expired
session. See [Extension collection and retries](#extension-collection-and-retries)
for the optional attempt UUID and retry responses.

### PATCH /api/v1/observations/:id

Requires a valid session and a trusted write origin. `id` is an observation ID.

Request:

```json
{ "matchStatus": "confirmed" }
```

Use `confirmed` to accept the match or `mismatch` to reject it.
This changes the selected observation's match status only.

Success: 200 with the updated observation in the GET observation shape:

```json
{
  "id": "observation-1", "productId": "product-1", "itemId": "B000000001",
  "productName": "Example wireless mouse", "price": "19.99", "currency": "GBP",
  "availability": "in_stock", "seller": null, "shippingCost": null,
  "shippingCurrency": null, "condition": null, "source": "Amazon UK",
  "observedAt": "2026-10-19T09:00:00Z", "matchStatus": "confirmed",
  "collectedVia": "extension"
}
```

Any other or missing status returns 400, for example:

```json
{ "code": "INVALID_STATUS", "message": "matchStatus must be 'confirmed' or 'mismatch'." }
```

A missing or other retailer's observation returns 404 NOT_FOUND.

### DELETE /api/v1/observations/:id/listing

Requires a valid session and a trusted write origin. `id` identifies an
observation of the listing. No request body is required.

Deletes the signed-in retailer's observation history for the same product,
source and item ID as the selected observation. If the selected observation is
unlinked, only matching unlinked observations are removed. The product and
collection attempts are retained.

Success: 204 with no response body. A missing or other retailer's observation
returns 404, for example:

```json
{ "code": "NOT_FOUND", "message": "Offer not found." }
```

## Attempts

### Extension collection and retries

`POST /api/v1/pages`, `POST /api/v1/observations` and `POST /api/v1/attempts`
accept an optional `clientAttemptId` UUID. The current extension reuses the
same UUID for the initial page submission and any fallback report. The first
committed terminal attempt wins within the signed-in retailer. Replaying a
report returns 200 with `{"duplicate":true}`. Submitting an observation for
an already recorded action returns 409 `ATTEMPT_ALREADY_RECORDED` and rolls
back the extra observation. Older extension versions can omit the UUID.

The extension confirms its workspace through `GET /api/v1/auth/me` before
collecting. `X-Riven-Workspace` is an optional guard against a workspace
change. A mismatch returns 409 `WORKSPACE_CHANGED` before the operation runs.
The verified session always determines ownership.

After a missing or ambiguous page response, or an already-recorded reply,
the extension checks `GET /api/v1/attempts/:clientAttemptId` with the same UUID
and workspace. The endpoint returns 200 with `{"status":"ok"}`, `failed` or
`blocked` for a terminal attempt in that retailer. A 404 means there is no
completed result visible yet. The extension shows an unconfirmed result
when it cannot determine the outcome. A check that reaches the server can
still complete after the client times out.

Before capturing a page, the extension reserves an attempt UUID and start
time in `chrome.storage.local` under the authenticated workspace,
marketplace and canonical listing ID. Overlapping popup and background
captures share that UUID. A capture that reaches submission after the
attempt is confirmed reads its recorded result. A local capture failure
can report a terminal result once all overlapping captures have failed
and no page submission is pending or confirmed.

After a popup or worker restart, retries reuse any unresolved submission
ID. Confirmed metadata is removed when the overlapping actions finish.
Idle unresolved metadata expires after 24 hours. Page submission requires
a direct marketplace listing link. Captured HTML stays in memory and is
captured again for each retry.

Known capture failures can be queued through the existing startup and alarm
handlers. The queue stores the UUID, canonical marketplace URL, status and
safe reason, with workspace and attempt time in the local queue key. Up to
50 reports are retained for less than 24 hours and retried only in their
original workspace.
Update the server before releasing the extension version with this protocol.

### GET /api/v1/attempts

Requires a valid session.
Returns only the signed-in retailer's attempts, newest first. Checks with the
same event time are ordered newest-recorded first.

Success: 200.

```json
[
  {
    "id": "attempt-1",
    "productId": null,
    "itemId": "B000000001",
    "source": "Amazon UK",
    "status": "failed",
    "reason": "Could not read an offer from the page.",
    "attemptedAt": "2026-10-19T09:00:00Z"
  }
]
```

Returns [] when the retailer has no attempts.

Field meanings:
- productId: linked retailer product ID, or null.
- itemId: verified marketplace listing ID, or null when it is unknown.
- status: ok, blocked or failed.
- reason: safe explanation, or null.
- attemptedAt: ISO 8601 UTC time of the attempt. A valid delayed report
  keeps its original time, with minor future clock skew normalized to the
  server's current time.

An attempt with productId: null still belongs to a retailer.
A failed attempt must not erase a previous valid observation.

Missing, invalid or expired sessions return 401 UNAUTHENTICATED.

### POST /api/v1/attempts

Requires a valid session.
Records a failed or blocked collection reported by the extension.

Request:

```json
{
  "pageUrl": "https://www.amazon.co.uk/dp/B000000001",
  "status": "blocked",
  "reason": "The page could not be accessed."
}
```

Validation:
- pageUrl must be a valid URL from a supported source.
- Accepted hosts include Amazon UK, US and SG and eBay UK and US.
- status must be failed or blocked.
- clientAttemptId and attemptedAt are optional. When supplied, attemptedAt
  must be an ISO 8601 UTC timestamp paired with a UUID. The report must be
  less than 24 hours old. Up to five minutes of future clock skew is
  normalized to the current server time. A timestamp outside this window
  returns 400 INVALID_ATTEMPT_TIME without adding an attempt.
- reason must contain 1–300 characters after trimming.
- reason must not contain credentials or private page content.

Success: 201.
Returns one attempt object using the GET attempt shape.

The backend generates the attempt ID and resolves the source and item ID
from the page URL. It assigns retailer ownership from the session and sets
productId to null.
This endpoint does not create an observation.
Clients cannot report status: ok through this endpoint.

Errors:
- 400 INVALID_ATTEMPT for invalid fields.
- 400 UNSUPPORTED_SOURCE for an unsupported source.
- 401 UNAUTHENTICATED for a missing, invalid or expired session.

## Collection

### POST /api/v1/crawl

Requires a valid session and a trusted write origin. No request body is
required.

Starts a background collection run scoped to the signed-in retailer. It
checks eligible tracked Amazon listings and products with a ten-character ASIN, records collection
attempts, and stores observations from successful checks.

Success: 202.

```json
{ "message": "Collection started." }
```

202 acknowledges the start of background work; it does not report collection
success or return a job ID. Read the observations and attempts endpoints for
recorded results.

A missing session returns 401, for example:

```json
{ "code": "UNAUTHENTICATED", "message": "Please sign in." }
```

## Public price comparison

No sign-in. These power the public pages at `/prices` (products and their
lowest price), `/prices/product/:id` (every offer for one product) and
`/prices/changes` (recent price changes).

The catalogue is the products of trusted shops
(`RIVEN_SHARED_READING_RETAILER_IDS`), which opted in, with their **confirmed**
offers only. Each offer shows its latest **public** reading (RIV-44), so a
forged page cannot appear. Nothing from other shops, no match decisions, own
prices or alerts are returned. `rates` are the ECB daily rates used to convert
and sort prices, or `null`.

### GET /api/v1/public/products?q=

`q` is optional (up to 120 characters); every word must appear in the product
name or brand, and `%` or `_` are matched literally. Returns up to 48 products.

```json
{ "products": [
  { "id": "p1", "name": "WH-1000XM6 Wireless Noise Cancelling Headphones", "brand": "Sony", "offers": [
    { "source": "eBay US", "itemId": "317159518381", "url": "https://www.ebay.com/itm/317159518381",
      "productName": "Sony WH-1000XM6 Headphones", "price": "360.00", "currency": "USD",
      "availability": "in_stock", "seller": "gadgetworld", "condition": null,
      "checkedAt": "2026-12-10T14:00:00.000Z" } ] }
], "rates": { "date": "2026-12-10", "perEuro": { "EUR": 1, "GBP": 0.8342, "USD": 1.0855 } } }
```

A `q` longer than 120 characters returns `400 INVALID_QUERY`.

### GET /api/v1/public/products/:id

`{ "product": {...}, "changes": [...], "history": [...], "rates": {...} }`
for one catalogue product, or `404 NOT_FOUND`. `history` holds every public
priced reading of its confirmed offers in the last 90 days, oldest first
(`source`, `itemId`, `seller`, `price`, `currency`, `checkedAt`), used for the
price history chart, the lowest price in 90 days and each offer's last change.

### GET /api/v1/public/price-changes

Up to 50 recent changes, newest first: consecutive public readings of a
catalogue offer whose price changed in the same currency.

```json
{ "changes": [
  { "productId": "p1", "productName": "WH-1000XM6 Wireless Noise Cancelling Headphones", "source": "eBay US",
    "url": "https://www.ebay.com/itm/317159518381", "seller": "gadgetworld", "price": "360.00",
    "previousPrice": "380.00", "currency": "USD", "availability": "in_stock", "changedAt": "2026-12-10T14:00:00.000Z" }
], "rates": null }
```

## Exchange rates

### GET /api/v1/rates

Requires a valid session. Returns the European Central Bank daily reference
rates as units of each currency per euro. The server keeps them for 12 hours.
Marketplaces show prices in the visitor's local currency, so the website uses
these rates to compare offers in different currencies; converted values are
shown with "≈".

Success: 200.

```json
{ "date": "2026-12-09", "perEuro": { "EUR": 1, "GBP": 0.8339, "SGD": 1.4064, "USD": 1.088 } }
```

If the rates cannot be fetched and none are kept, it returns 503 with
`RATES_UNAVAILABLE`; the website then compares offers in one currency only.

## Implementation checks

- A retailer can sign in, check their session and sign out.
- Incorrect credentials do not create a session.
- Signed-out requests to protected endpoints return 401.
- Signing out invalidates the previous session.
- Retailer A cannot read retailer B's products, observations or attempts.
- Unmatched observations and attempts remain isolated by retailer.
- Client-supplied retailer identity cannot change ownership.
- Observation and successful-attempt writes succeed or fail together.
- Failed collection preserves earlier valid observations.
- Existing extension request and response shapes remain compatible.

## Remaining integration work

- RIV-18 provisions two retailer accounts using the agreed user/account tables.
- Connect Dilsan's sign-in screen and real catalogue requests to these endpoints.
- Verify cookies and sign-out in a real browser and the configured Chrome extension.
- Announce the API and database changes on RIV-15 before merging, following manual section 10.
- Agree any additional product operations before implementing them.
