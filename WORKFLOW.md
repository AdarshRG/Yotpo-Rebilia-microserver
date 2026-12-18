# Workflow and code study guide

This file describes how the study app works from first setup through a storefront API request.

## 1. Accounts and tenant setup

1. A store owner opens the Next.js home page and signs up or signs in. Supabase Auth handles password hashing, account records, and access-token creation.
2. In the merchant console, the owner enters a display name, BigCommerce store hash, exact storefront origin, Yotpo GUID/API key, and Rebillia API key.
3. `POST /api/merchant/stores` verifies the Supabase bearer token with Supabase Auth. The request derives `owner_id` from that verified user, rather than accepting an owner ID from the browser.
4. The owner installs the draft BigCommerce app from the store control panel. BigCommerce invokes `/api/bigcommerce/auth`; the server exchanges the OAuth code for a store-specific Admin API token and encrypts it with that store's provider credentials.
5. The OAuth callback creates or updates a small BigCommerce storefront loader through the Scripts API. The loader is set to auto-uninstall with the app; it only creates the app-hosted iframe on `/account.php`.
6. `lib/server.js` encrypts provider keys and the BigCommerce access token with AES-256-GCM using `CREDENTIALS_ENCRYPTION_KEY`. Only the encrypted blob is written to `merchant_stores.credentials_ciphertext`.
7. The merchant API returns safe store metadata. It never returns the encrypted blob or provider keys. `DELETE /api/merchant/stores?id=...` removes the installed script before deleting the store connection; updates use the same route with `PUT` and an `id`.

### Database access boundary

`supabase/schema.sql` creates `merchant_stores`, enables Row Level Security, and defines no policies for browser roles. The browser uses Supabase Auth only. API routes use the server-only service-role key after authenticating the merchant, then scope list/update/delete operations to the verified `owner_id`. The unique `store_hash` prevents two merchant accounts from claiming one store.

## 2. Automatic customer rewards experience

The OAuth install writes a small BigCommerce Script Manager loader (`public/rewards-widget.js`) that checks whether the customer is on `/account.php`, obtains a fresh Current Customer JWT from BigCommerce, and passes it to an app-hosted iframe (`/rewards/embed`) using origin-checked `postMessage`. The iframe renders the Yotpo points balance, Rebillia unassigned store credit balance (`$`), eligible `custom_reward` and `fixed_amount` reward cards, active **Redeem** buttons, and recent activity. The loader contains no rewards UI, and merchants do not write Stencil theme code.

When a customer clicks **Redeem**, `POST /api/rewards/options`:
1. Verifies the BigCommerce Current Customer JWT and `Idempotency-Key` header, checking `reward_transfers` in Postgres to prevent duplicate point spends.
2. Pre-flights the eligible Yotpo reward (`custom_reward` via `discount_value_cents`, or `fixed_amount` via `discount_amount_cents`), the customer's Yotpo points balance, the Rebillia company currency (`GET /v1/currencies/default` with `/v1/currencies` fallback), and the matching Rebillia customer (`GET /v1/customers`, auto-creating via `POST /v1/customers` if absent).
3. Records a `processing` row in `reward_transfers`, redeems the points in Yotpo (`POST /api/v2/redemptions`), and marks `yotpo_redeemed`.
4. Creates an unassigned dollar credit in Rebillia via `POST /v1/customers/:customer_id/charges_credits` (`type: "credit"`, `category: "digital"`, `amount` in cents), then marks `complete` and returns the updated credit summary.

## 3. BigCommerce storefront request

1. A logged-in customer visits `/account.php`. The automatically installed rewards script requests a fresh **Current Customer JWT** from BigCommerce using the shared app client ID.
2. The loader passes the fresh JWT to the app iframe using origin-checked `postMessage`; the iframe calls `GET /api/rewards/customer` with `Authorization: Bearer <fresh JWT>`.
3. `requireStoreCustomer` in `lib/server.js` verifies the JWT signature with the server-only BigCommerce app secret. It checks the issuer, operation, audience, time claims, customer email, and store hash.
4. The verified `store_hash` is used to find the tenant row. The API does not accept a store ID or email from the request body/query to choose credentials.
5. The iframe page checks that its parent origin matches the connected store's configured storefront origin. API requests originate from the app domain and still require the signed customer JWT; `OPTIONS` only allows the configured app domain or a registered storefront origin, never a wildcard.
6. The server decrypts only that tenant's Yotpo/Rebillia credentials, then calls the upstream provider from the server. Provider keys never reach the iframe or storefront.

## 4. Available routes

| Route | Caller | Purpose |
| --- | --- | --- |
| `GET /api/rewards/customer` | BigCommerce customer JWT | Yotpo customer totals, points, tier, referral, and recent history |
| `GET /api/rewards/options` | BigCommerce customer JWT | Eligible Yotpo reward options for that customer |
| `POST /api/rewards/options` | BigCommerce customer JWT + `Idempotency-Key` | Idempotently redeems a Yotpo `custom_reward` or `fixed_amount` option and records an unassigned `$` credit in Rebillia (`charges_credits`) |
| `GET /api/rebillia/customer` | BigCommerce customer JWT | Read the corresponding Rebillia customer profile and unassigned store credit total/items by verified email |
| `PUT /api/rebillia/customer` | BigCommerce customer JWT | Update supported editable Rebillia profile fields |
| `GET /api/rebillia/subscriptions?storeId=...` | Signed-in merchant Supabase token | Read subscription data for a store owned by that merchant |
| `/api/merchant/stores` | Signed-in merchant Supabase token | List/create/update/disconnect the merchant's store connections |
| `/api/merchant/stores/check` | Signed-in merchant Supabase token | Check Yotpo/Rebillia credentials and AUD availability |
| `/api/merchant/stores/transfers?storeId=...` | Signed-in merchant Supabase token | Show recent transfer outcomes for an owned store |
| `/api/merchant/stores/widget` | Signed-in merchant Supabase token | Repair/install the BigCommerce rewards script for an installed store |
| `/api/bigcommerce/auth` | BigCommerce OAuth callback | Save the store OAuth token and install the customer rewards script |
| `/api/bigcommerce/load` | BigCommerce signed app payload | Verify the app-control-panel load request |
| `/api/bigcommerce/uninstall` | BigCommerce signed app payload | Mark the connection inactive; BigCommerce removes the auto-uninstall script |

## 5. Connect a second store

Create another merchant account (or sign in to the intended account), choose **Connect a BigCommerce store**, and provide the second store's unique store hash and origin plus its Yotpo/Rebillia credentials. Both stores use the same installed BigCommerce app registration, but each has a separate encrypted provider credential record. When either storefront sends a valid token, the token's store hash selects that store's credentials.

For a Postman check of a customer endpoint, first obtain a fresh Current Customer token while logged into that store, then send that token as a Bearer token. Calling the same API with a token from another connected store should select the other store's integration automatically.

## 6. Important secrets

- `BC_CLIENT_SECRET`: verifies customer JWTs. Server only.
- `SUPABASE_SECRET_KEY`: database administration. Server only; never prefix with `NEXT_PUBLIC_`.
- `APP_BASE_URL`: public HTTPS app origin used for BigCommerce callbacks, the installed loader, and iframe.
- `CREDENTIALS_ENCRYPTION_KEY`: decrypts every provider key in the tenant table. Back it up securely; changing it without re-encrypting data makes stored credentials unusable.
- Store-specific Yotpo and Rebillia keys: encrypted in the database and not returned by the API.
- Supabase anon key and project URL: expected to be visible in the browser and protected by Auth plus database RLS.

## 7. Learning map

- Merchant sign-in UI and store setup form: `app/merchant-console.jsx`.
- Merchant CRUD/auth and tenant resolution helpers: `lib/server.js` and `app/api/merchant/stores/route.js`.
- BigCommerce token checks, CORS, Supabase verification, AES-GCM encryption, and store ownership helpers: `lib/server.js`.
- Customer reward transforms and provider calls: `app/api/rewards/customer/route.js` and `app/api/rewards/options/route.js`.
- BigCommerce OAuth, signed callbacks, Scripts API loader and app-hosted rewards iframe: `app/api/bigcommerce/*`, `lib/bigcommerce.js`, `public/rewards-widget.js`, and `app/rewards/embed/*`.
- Rebillia profile/subscription calls: `app/api/rebillia/customer/route.js` and `app/api/rebillia/subscriptions/route.js`.
- Table, owner relationship, unique store hash, RLS, and update timestamp: `supabase/schema.sql`.

## 8. Current limitations

Rebillia’s Public API (`https://api.rebillia.com/v1`), Storefront API (`/storefrontapi`), and official MCP server (`@rebilliaai/mcp-server`) do not expose a separate Profile Store Credit balance field on `Customer`; `POST /v1/customers/:customer_id/charges_credits` (`type: "credit"`) is the only supported API for adding customer credits (`status: "unassigned"`) in Rebillia.

The automatic storefront script requires BigCommerce's Content modify OAuth scope and a Stencil theme that renders `{{footer.scripts}}`. BigCommerce documents that Blueprint themes do not render Scripts API scripts. A public marketplace release also requires BigCommerce review; until then this is installed as a draft app for development stores.

The Supabase Free plan may pause inactive projects. It is suitable for a study app, not a production service with uptime guarantees. The current sign-in UI also leaves email confirmation/password recovery to Supabase's built-in project settings and email configuration.
