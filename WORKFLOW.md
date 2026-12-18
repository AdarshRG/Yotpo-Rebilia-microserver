# Rewards Connector — Simple Workflow Guide

This app lets logged-in BigCommerce customers convert **Yotpo Loyalty points** into **dollar (`$`) store credit** inside an automatic iframe on `/account.php` — with no Stencil theme edits needed.

```mermaid
flowchart LR
  C["BigCommerce /account.php\n(rewards-widget.js)"] -->|Signed Customer JWT| I["App Iframe\n(/rewards/embed)"]
  I -->|Bearer JWT| S["Next.js Server\n(/api/rewards/*)"]
  S -->|1. Deduct Points| Y["Yotpo Loyalty API"]
  S -->|2a. Add Store Credit| BC["BigCommerce Customers v3\n(Real Checkout Credit)"]
  S -->|2b. Or Add Credit| R["Rebillia charges_credits\n(Unassigned Subscription Credit)"]
```

---

## 1. Two Store Credit Modes

Choose **Credit destination** per store in the dashboard (`https://toby-yotpo-api.vercel.app`):

| Mode | Where the `$` goes | What keys you need | Best for |
| --- | --- | --- | --- |
| **BigCommerce Store Credit** | Customer’s real BigCommerce **Store Credit** balance (`PUT /v3/customers`) | Yotpo GUID/key + **BigCommerce Store API Token** (`Customers: Modify`) | Spendable directly at normal BigCommerce checkout and visible in BigCommerce Admin → Customers |
| **Rebillia Unassigned Credit** | Customer’s Rebillia ledger (`POST /v1/customers/:id/charges_credits`) | Yotpo GUID/key + **Rebillia API key** | Future Rebillia subscription renewals / invoices *(Rebillia keeps credits as `unassigned` until billed)* |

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
3. **Pre-flight checks (before spending points):** `POST /api/rewards/options` confirms the Yotpo reward (`custom_reward` or `fixed_amount`), checks the customer's points balance, verifies the BigCommerce/Rebillia customer record, and locks the `Idempotency-Key` in Supabase (`reward_transfers`).
4. **Spend Yotpo points:** Calls Yotpo `POST /api/v2/redemptions` and marks the transfer `yotpo_redeemed`.
5. **Apply dollar credit:**
   - **BigCommerce mode:** Reads current `store_credit_amounts` (`GET /v3/customers?include=storecredit`), adds the redeemed dollar amount, updates via `PUT /v3/customers`, and marks `complete`.
   - **Rebillia mode:** Posts `amount` (in cents) to `POST /v1/customers/:id/charges_credits` (`type: "credit"`) and marks `complete`.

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
