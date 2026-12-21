# Rewards Connector — Simple Workflow Guide

This app lets logged-in BigCommerce customers convert **Yotpo Loyalty points** into **dollar (`$`) store credit** inside an automatic iframe on `/account.php` — with no Stencil theme edits needed.

```mermaid
flowchart LR
  C["BigCommerce /account.php\n(rewards-widget.js)"] -->|Signed Customer JWT| I["App Iframe\n(/rewards/embed)"]
  I -->|Bearer JWT| S["Next.js Server\n(/api/rewards/*)"]
  S -->|1. Deduct Points| Y["Yotpo Loyalty API"]
  S -->|2a. Add Store Credit| BC["BigCommerce Customers v3\n(Real Checkout Credit)"]
  S -->|2b. Or Add Credit| R["Rebillia Store Credit\n(/store-credit/entries)"]
```

---

## 1. Two Store Credit Modes

Choose **Credit destination** per store in the dashboard (`https://toby-yotpo-api.vercel.app`):

| Mode | Where the `$` goes | What keys you need | Best for |
| --- | --- | --- | --- |
| **BigCommerce Store Credit** | Customer’s real BigCommerce **Store Credit** balance (`PUT /v3/customers`) | Yotpo GUID/key + **BigCommerce Store API Token** (`Customers: Modify`) | Spendable directly at normal BigCommerce checkout and visible in BigCommerce Admin → Customers |
| **Rebillia Store Credit** | Customer’s dedicated Rebillia store credit wallet (`POST /v1/customers/:id/store-credit/entries`) | Yotpo GUID/key + **Rebillia API key** | Rebillia store credit ledger (`storeCreditAutoUse`) & movement history (`/store-credit/entries`) |

> **Important BigCommerce note:** Adding real Store Credit in BigCommerce (`PUT /v3/customers`) always requires a store API token with **Customers: Modify** (`Settings → API → Store-level API accounts`), whereas Rebillia mode works with just your Rebillia API key.

---

## 2. How to Connect a Store (Works on Any Store, No Partner Needed)

### Step A — Register the store in Rewards Connector
1. Open the Rewards Connector dashboard and sign in (via Supabase Auth).
2. Under **Connect a BigCommerce store** (or **Edit** on an existing store), enter:
   - **Store display name**
   - **BigCommerce store hash** (e.g. `utidwpqng1`, from `cdn11.bigcommerce.com/s-<hash>/...` or `stores/<hash>`)
   - **Storefront origin** (exact HTTPS origin, e.g. `https://shop.example.com`)
   - **Yotpo GUID** and **Yotpo API key**
   - **Credit destination** + the required token/key (**BigCommerce Store API Access Token** and/or **Rebillia API key**)
3. Click **Encrypt and connect store** (or **Encrypt and save changes**), then click **Test connections**.

### Step B — Add the storefront script (Script Manager)
Right on that store’s card under **Your connected stores**, click **Copy Script URL** to get its personalized script URL (no manual editing needed), then add it in **BigCommerce Admin → Storefront → Script Manager → Create a Script** (Footer, Storefront pages, Script type: URL):

```text
https://toby-yotpo-api.vercel.app/rewards-widget.js?client_id=<APP_CLIENT_ID>&store_hash=<STORE_HASH>
```

- **Why Script Manager works without BigCommerce Partner / Marketplace publishing:** BigCommerce's `/customer/current.jwt?app_client_id=...` signs logged-in customer tokens for any app-level `client_id` without needing the app published or OAuth-installed.
- **Optional 1-click OAuth install:** If using a BigCommerce Draft App (requires Store Owner email = Developer Portal email and `Content: modify` scope), installing via BigCommerce Admin calls `/api/bigcommerce/auth` and installs the script automatically.

---

## 3. What Happens When a Customer Redeems Points

1. **Identity check:** On `/account.php` (or `/account`), `public/rewards-widget.js` fetches `/customer/current.jwt?app_client_id=...` from BigCommerce and sends it via `postMessage` to `/rewards/embed`.
2. **Iframe & tenant verification:** `app/rewards/embed/page.jsx` checks that the store hash exists and matches the storefront origin (or `https://store-<hash>.mybigcommerce.com`). `lib/server.js` verifies the JWT signature and resolves the tenant strictly from the signed token's `store_hash`.
3. **Pre-flight checks (before spending points):** `POST /api/rewards/options` confirms the Yotpo reward (`custom_reward` or `fixed_amount`), checks the customer's points balance, verifies the BigCommerce/Rebillia customer record, and locks the `Idempotency-Key` in Supabase (`reward_transfers`). The widget keeps that key in session storage for the same reward across retries and page refreshes.
4. **Spend Yotpo points:** Calls Yotpo `POST /api/v2/redemptions` and marks the transfer `yotpo_redeemed`.
5. **Apply dollar credit:**
   - **BigCommerce mode:** Reads current `store_credit_amounts` (`GET /v3/customers?include=storecredit`), adds the redeemed dollar amount, updates via `PUT /v3/customers`, and marks `complete`.
   - **Rebillia mode:** Posts `amount` (in dollars) to `POST /v1/customers/:id/store-credit/entries` (`direction: "credit"`, `reason`, `idempotencyKey`) and marks `complete`.

If Yotpo times out, returns a malformed response, or returns a server error, the transfer is marked `recovery_required`: the outcome is unknown, so the same key cannot trigger another points deduction. Transfer rows are retained as the audit/idempotency record; no TTL cleanup is configured.

---

## 4. Key Files & Routes

| Area | Files / Routes |
| --- | --- |
| **Merchant Dashboard** | `app/merchant-console.jsx`, `/api/merchant/stores`, `/api/merchant/stores/check`, `/api/merchant/stores/transfers` |
| **Storefront Widget & Iframe** | `public/rewards-widget.js`, `app/rewards/embed/page.jsx`, `app/rewards/embed/rewards-embed.jsx` |
| **Customer Rewards & Redemption** | `/api/rewards/customer`, `/api/rewards/options` (`GET` cards, `POST` redeem), `/api/rebillia/customer` |
| **Core Helpers** | `lib/server.js` (Auth, JWT, AES-256-GCM encryption), `lib/providers.js` (Yotpo & Rebillia), `lib/bigcommerce.js` (Scripts API & Store Credit), `lib/rewards-shared.js` |
| **Optional BigCommerce OAuth** | `/api/bigcommerce/auth`, `/api/bigcommerce/load`, `/api/bigcommerce/uninstall`, `/api/merchant/stores/widget` |
| **Database Schema & Migrations** | `supabase/schema.sql`, `supabase/migrations/002_reward_transfers.sql`, `supabase/migrations/003_bigcommerce_widget.sql` |

---

## 5. Environment Variables (Server & Hosting)

| Variable | Visibility | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser + Server | Merchant sign-in via Supabase Auth |
| `SUPABASE_SECRET_KEY` | Server only | Reads/writes `merchant_stores` & `reward_transfers` (RLS bypass on server) |
| `CREDENTIALS_ENCRYPTION_KEY` | Server only | 32-byte base64 key encrypting all per-store Yotpo/Rebillia/BigCommerce tokens |
| `APP_BASE_URL` | Server only | HTTPS origin of the deployed app (e.g. `https://toby-yotpo-api.vercel.app`) |
| `BC_CLIENT_ID` / `BC_CLIENT_SECRET` *(and optional `BC_CLIENT_ID_Reward` / `BC_CLIENT_SECRET_Reward`)* | Server only (`Secret` unused in browser) | Verifies BigCommerce customer JWT signatures and OAuth callbacks |

---

## 6. Key Technical Terms Used in This Project

If you open this repo later, here is what every core term means and where it lives:

| Term | Plain-English Meaning | Where Used Here |
| --- | --- | --- |
| **Multi-Tenant** | One hosted app serves many independent stores while isolating every store's data and API keys. | `merchant_stores` table + `owner_id` & `store_hash` isolation in `lib/server.js` |
| **Store Hash (`store_hash`)** | BigCommerce's unique short ID for one store (for example `utidwpqng1`). | Lookups in `app/rewards/embed/page.jsx`, `lib/server.js`, and BigCommerce API paths |
| **AES-256-GCM** | Authenticated symmetric encryption using a 32-byte key + random 12-byte nonce + auth tag (prevents tampering). | `encryptCredentials` / `decryptCredentials` in `lib/server.js` using `CREDENTIALS_ENCRYPTION_KEY` |
| **Row Level Security (RLS)** | Postgres database rule blocking direct browser reads/writes; only verified server routes using `SUPABASE_SECRET_KEY` read encrypted rows. | `supabase/schema.sql` (`merchant_stores`) and `supabase/migrations/002_reward_transfers.sql` |
| **JWT (Current Customer Token)** | Short-lived signed JSON Web Token issued by BigCommerce (`/customer/current.jwt`) proving which shopper is logged in. | `public/rewards-widget.js` + HMAC verification in `customerEmailFromToken` (`lib/server.js`) |
| **HMAC + `timingSafeEqual`** | Cryptographic signature check (`HS256`/`HS384`/`HS512`) compared in constant time to prevent timing attacks. | `lib/server.js` and `verifyBigCommerceSignedPayload` (`lib/bigcommerce.js`) |
| **Iframe + `postMessage`** | Embedded isolated window hosted on this Vercel domain that receives the customer JWT strictly from the allowed storefront parent origin. | `public/rewards-widget.js` <-> `app/rewards/embed/rewards-embed.jsx` + `ResizeObserver` |
| **CORS & `OPTIONS` Preflight** | Browser cross-origin security headers allowing API calls only from the app origin or registered store origins (never `*` wildcard). | `preflight` and `json` helpers in `lib/server.js` |
| **CSP (`frame-ancestors`), `XFO`, `HSTS`** | HTTP security headers blocking clickjacking (`DENY` on dashboard `/` while allowing HTTPS framing on `/rewards/embed`), enforcing HTTPS, and preventing MIME sniffing. | `headers()` in `next.config.ts` |
| **Idempotency (`Idempotency-Key`)** | Unique UUID sent on each **Redeem** click so retries/double-clicks never deduct Yotpo points twice. | `reward_transfers` unique `(store_hash, customer_email, idempotency_key)` in `app/api/rewards/options/route.js` |
| **Pre-flight Validation** | Checking reward eligibility, points balance, and target customer existence *before* spending Yotpo points. | `POST /api/rewards/options` (`app/api/rewards/options/route.js`) |
| **Two-Phase Audit State (`recovery_required`)** | Database state machine (`processing` -> `yotpo_redeemed` -> `complete` / `failed` / `recovery_required`) so partial failures between Yotpo and BigCommerce/Rebillia are logged cleanly. | `reward_transfers` updates in `app/api/rewards/options/route.js` + **Transfer history** in dashboard |
| **BigCommerce `store_credit_amounts`** | Customer's native BigCommerce Store Credit balance (spendable at normal checkout). `PUT /v3/customers` overwrites the total, so we read first and add `amountCents`. | `getBigCommerceCustomerCredit` & `addBigCommerceCustomerCredit` in `lib/bigcommerce.js` |
| **Rebillia Store Credit API** | Customer store credit wallet (`GET /store-credit`, `GET /store-credit/entries`, and `POST /store-credit/entries` accepting dollar amounts, `direction: "credit"`, `reason`, and `idempotencyKey`). | `getRebilliaStoreCredit` & `addRebilliaStoreCredit` in `lib/providers.js` |
| **`AbortSignal.timeout(15000)`** | Cancels hung upstream HTTP calls after 15 seconds so serverless requests don't stall in `processing`. | `lib/providers.js`, `lib/bigcommerce.js`, `app/api/rebillia/subscriptions/route.js` |

---

## 7. Interview Questions & Strong Answers (About This Project)

**Q1. How do you ensure a shopper can't forge another customer's email or steal points from a different store?**  
> The API never trusts `email` or `store_hash` from URL params or request bodies. On `/account.php`, BigCommerce signs a short-lived Current Customer JWT using the app's `Client Secret`. On every request, `requireStoreCustomer` (`lib/server.js`) verifies the HMAC signature with `timingSafeEqual`, checks `iss` (`bc/apps`), `operation` (`current_customer`), `aud` (configured `BC_CLIENT_ID`), `iat`/`exp` time bounds, and extracts `email`, `customer.id`, and `store_hash` directly from the verified payload to look up the tenant.

**Q2. Why are API keys encrypted with AES-256-GCM instead of stored as plain text or hashed?**  
> You can't hash (`bcrypt`/`SHA-256`) third-party API tokens because the backend needs the plaintext key later to call Yotpo, Rebillia, and BigCommerce on the merchant's behalf. AES-256-GCM encrypts credentials with a random 12-byte nonce (`iv`) and produces an authentication tag (`authTag`) using server-only `CREDENTIALS_ENCRYPTION_KEY`, protecting keys at rest in Postgres and detecting any ciphertext tampering.

**Q3. How do you prevent double-spending points if the user clicks "Redeem" twice or the network drops halfway between Yotpo and BigCommerce/Rebillia?**  
> Every redemption sends a client-generated UUID in `Idempotency-Key`, enforced by a unique DB constraint on `(store_hash, customer_email, idempotency_key)` in `reward_transfers`. First, the server runs pre-flight checks (eligible Yotpo option, points balance, destination customer lookup) *before* spending any points. Then it writes `status: "processing"`, deducts Yotpo points (retrying once on HTTP `423` lock), records `yotpo_redeemed`, and credits BigCommerce or Rebillia. If the second step fails or times out after points are spent, it logs `recovery_required` with the `yotpo_redemption_id` so support/admins can reconcile it without letting the user double-redeem.

**Q4. Why use an iframe + `postMessage` via Script Manager instead of building directly inside the BigCommerce theme?**  
> Editing Stencil themes forces merchants to touch store code and makes multi-store updates hard. A Script Manager script injects an app-hosted iframe (`/rewards/embed`), keeping all UI and API calls on this Vercel origin while passing only the short-lived customer JWT over `postMessage` to an explicitly verified `parent_origin` (and enforcing `CSP frame-ancestors` + `X-Frame-Options: DENY` on the dashboard `/` against clickjacking).

**Q5. What tricky real-world API bugs or platform constraints did you solve here?**  
> Three concrete ones:  
> 1. **Unit mismatch in Rebillia:** Rebillia `POST /v1/customers/:id/charges_credits` expects `amount` in **cents** (`500`), whereas `GET /charges_credits` returns `total`/`amount` as decimal **dollar** strings (`"5.0000"`). Multiplying by `100` on read fixed `A$5.00` displaying as `A$0.05`.  
> 2. **BigCommerce & Rebillia Store Credit endpoints:** Both targets now use dedicated store-credit APIs: BigCommerce `PUT /v3/customers` (`store_credit_amounts` read-then-increment in cents) and Rebillia `POST /v1/customers/:id/store-credit/entries` (dollar entries with `direction: "credit"` and native `idempotencyKey`), replacing Rebillia's legacy unassigned `charges_credits` workaround.  
> 3. **BigCommerce Draft App & Dual Origins:** Sandboxes can load from either a custom domain or `store-<hash>.mybigcommerce.com`, and Script Manager works with `/customer/current.jwt` even without Marketplace Partner publishing—so normalizing `store_hash` and allowing both origins eliminated storefront mismatch failures.

**Q6. What would it take to expand this app to Shopify or WordPress/WooCommerce?**  
> Because Yotpo, Rebillia, encryption, and idempotent transfer storage are already platform-agnostic, adding Shopify or WordPress only requires swapping the **customer authentication adapter** (Shopify App Proxy/Customer Account Extension HMAC or a WordPress JWT endpoint) and adding the **destination store-credit adapter** (Shopify GraphQL `storeCreditAccountCredit`, or Rebillia/WooCommerce plugin API for WordPress) behind a per-store `platform` flag without touching BigCommerce stores.
