# API reference

Local base URL: `http://localhost:3000`  
Production base URL: `https://toby-yotpo-api.vercel.app` (update if your Vercel domain changes).

## Merchant portal APIs

These require `Authorization: Bearer <Supabase access token>` from the signed-in merchant. The server verifies it with Supabase Auth and scopes records to that user.

### Store connections

- **URL:** `/api/merchant/stores`
- **GET:** list safe metadata for stores owned by the signed-in merchant.
- **POST:** add a store. Example:

  ```json
  {
    "storeName": "Example Store",
    "storeHash": "abc123xyz",
    "storefrontOrigin": "https://shop.example.com",
    "yotpoGuid": "YOUR_GUID",
    "yotpoApiKey": "YOUR_YOTPO_KEY",
    "rebilliaApiKey": "YOUR_REBILLIA_KEY"
  }
  ```

- **PUT:** update a store; include its `id` and fields to change. Re-enter both Yotpo credentials when editing; an omitted/blank Rebillia key keeps the saved one. Omitted name/hash/origin retain their stored values.
- **DELETE:** `/api/merchant/stores?id=<store-id>` disconnects the owned store and deletes its encrypted credentials.

The store hash is unique across accounts. Responses never include provider key values.

### Rebillia subscriptions

- **URL:** `/api/rebillia/subscriptions?storeId=<store-id>&pageNo=1&itemPerPage=100`
- **Method:** `GET`
- **Purpose:** Rebillia's paginated subscription data for a store owned by the authenticated merchant.
- **Auth:** Supabase merchant access token, not a Rebillia key.

### Store operations

- `POST /api/merchant/stores/check` with `{ "storeId": "..." }` checks Yotpo/Rebillia credentials, default Rebillia currency, and AUD currency availability.
- `GET /api/merchant/stores/transfers?storeId=...` returns up to 25 recent transfer states for the merchant's store.
- `POST /api/merchant/stores/widget` with `{ "storeId": "..." }` creates or repairs the BigCommerce customer rewards script. BigCommerce OAuth installation and the Content modify scope are required first.

## Storefront APIs

These require `Authorization: Bearer <fresh BigCommerce Current Customer JWT>`. The server verifies the JWT signature and derives both customer email and tenant store hash from its signed claims. Do not send an email, store ID, Yotpo key, or Rebillia key in the request.

### Yotpo customer rewards

- **URL:** `/api/rewards/customer`
- **Method:** `GET`
- **Returns:** customer identity, points totals, tier, referral details, and up to 20 recent history records.

### Yotpo reward options

- **URL:** `/api/rewards/options`
- **GET:** eligible reward cards for the authenticated customer.
- **POST:** redeems an eligible Yotpo `custom_reward` or `fixed_amount` option and adds its dollar value directly to the configured destination: **Rebillia Store Credit** (`POST /v1/customers/:customer_id/store-credit/entries`, `direction: "credit"`, dollar amount + `idempotencyKey`) or **BigCommerce Store Credit** (`PUT /v3/customers` `store_credit_amounts`). Requires `Idempotency-Key` header.
- **Request shape:** `{ "redemptionOptionId": 1139805 }`.
- **Response:** returns `{ success, transferId, reward, credit }` with the credit ID, formatted dollar amount, new balance, currency code, and status.
- **Widget:** the OAuth callback installs a small `public/rewards-widget.js` loader through BigCommerce Scripts API. On `/account.php`, it opens `/rewards/embed`; that app-hosted iframe renders Yotpo points, Rebillia store credit (`$`), eligible cards, active Redeem buttons, and history. The loader contains no rewards UI.
- **Recovery:** if the response reports `YOTPO_REDEEMED_REBILLIA_CREDIT_FAILED` or `YOTPO_REDEEMED_REBILLIA_OUTCOME_UNKNOWN`, Yotpo has already deducted points while Rebillia confirmation failed or timed out; inspect `reward_transfers` / Merchant Console Transfer History before retrying.

### Customer store credit & Rebillia profile

- **URL:** `/api/rebillia/customer`
- **GET:** read the active `creditTarget` (`"rebillia"` or `"bigcommerce"`), Rebillia customer profile + store credit balance and ledger movement (`GET /v1/customers/:id/store-credit` and `GET /v1/customers/:id/store-credit/entries`), and/or BigCommerce customer `store_credit_amounts`.
- **PUT:** update one or more supported fields: `firstName`, `lastName`, `businessName`, `locale`, `phoneNum`, `phoneExt`, `preferredCurrency`, `taxExempt`.

Example PUT body:

```json
{
  "firstName": "Adarsh",
  "lastName": "Sharma"
}
```

## Storefront integration

The installed loader requests a fresh Current Customer JWT and passes it to the app-hosted iframe using origin-checked `postMessage`. The iframe calls this API. Each merchant installs the same BigCommerce app registration and registers the exact storefront origin in the merchant console. The app client secret, store OAuth tokens, and provider keys stay on the server.

BigCommerce callback URLs are `/api/bigcommerce/auth`, `/api/bigcommerce/load`, and `/api/bigcommerce/uninstall`. The app requires the Content modify scope (`store_v2_content`) to manage the storefront script.

For setup and the request sequence, see [WORKFLOW.md](./WORKFLOW.md).
