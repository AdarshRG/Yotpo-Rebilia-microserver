# Multi-store BigCommerce Rewards Connector (study app)

A Next.js app with merchant sign-up, per-store provider setup, encrypted provider credentials, and BigCommerce customer-token authenticated APIs. Supabase supplies the free study database and merchant login.

Read [WORKFLOW.md](./WORKFLOW.md) for the setup and request flow. API inputs and responses are listed in [API_REFERENCE.md](./API_REFERENCE.md).

## Local setup

1. Create a free Supabase project. The Free plan currently includes Postgres and Supabase Auth; it may pause a project after a week without activity, so this is appropriate for learning rather than a production uptime guarantee. See [Supabase pricing](https://supabase.com/pricing).
2. In Supabase, open **SQL Editor**, run [`supabase/schema.sql`](./supabase/schema.sql), and copy the project URL, publishable key, and secret key from the project API settings.
   If you already created the database using an earlier schema, also run migrations `002_reward_transfers.sql` and `003_bigcommerce_widget.sql` in order.
3. Copy `.env.example` to `.env.local` and fill in the Supabase values, BigCommerce app client ID and secret, and public `APP_BASE_URL`. Generate the encryption key using the command in `.env.example`. Never commit `.env.local`.
4. Install packages and start Next.js:

   ```bash
   npm install
   npm run dev
   ```

5. Open `http://localhost:3000`, create a merchant login, then connect a store with its BigCommerce store hash, exact storefront origin, Yotpo GUID/API key, and optional Rebillia API key.

Email confirmation is controlled by the Supabase Auth project settings. For a study environment, either confirm the sign-up email or configure Auth confirmation/SMTP to match your testing setup.

## BigCommerce app credentials and automatic widget

Create a BigCommerce draft app in the Developer Portal and register these callback URLs with your deployed HTTPS domain:

```text
Auth:      https://YOUR_APP_DOMAIN/api/bigcommerce/auth
Load:      https://YOUR_APP_DOMAIN/api/bigcommerce/load
Uninstall: https://YOUR_APP_DOMAIN/api/bigcommerce/uninstall
```

Grant **Content: modify** (`store_v2_content`) so the app can install the customer account script. Set the app client ID and app client secret as `BC_CLIENT_ID` and `BC_CLIENT_SECRET`. Use the same app registration for connected stores. Keep the secret on the server.

Connect a store in the merchant console with its provider credentials and store hash, then install the draft app from that store's **Apps → Develop** page. The OAuth callback saves a store-specific BigCommerce API token and adds a small loader through the Scripts API. The loader obtains the customer token and opens an app-hosted iframe; the iframe renders the entire rewards UI. Customers and merchants do not write Stencil theme code. This works with Stencil storefronts whose theme renders `{{footer.scripts}}`; see [BigCommerce Scripts API requirements](https://docs.bigcommerce.com/developer/docs/integrations/scripts).

Configure each connected storefront's exact origin in the merchant console, such as `https://shop.example.com`. This origin is checked for cross-origin requests. Local development origins can use HTTP on `localhost`.

## Deployment

Deploy the Next.js app to Vercel and add every variable from `.env.example` to the project environment. Set Supabase Auth's allowed site URL and redirect URLs to the deployed app. The credentials encryption key must remain unchanged across deployments. Run the SQL schema in Supabase once; Vercel does not run it automatically.

Provider credentials are submitted through the merchant console over HTTPS and encrypted with AES-256-GCM before storage. The Supabase service-role key and encryption key must be server-only. The schema has Row Level Security enabled and no browser table policies; API routes verify the signed-in merchant and filter every store operation by owner ID.

## Current scope

- Merchant sign-up/sign-in through Supabase Auth.
- Connect, list, edit via API, and disconnect store configurations.
- Test Yotpo/Rebillia connectivity, default currency, and AUD availability from the merchant console.
- Encrypted per-store Yotpo GUID/API key and Rebillia API key.
- BigCommerce OAuth install, script install/repair, and uninstall cleanup.
- App-hosted customer account iframe (`/account.php`) showing Yotpo points, Rebillia or BigCommerce store credit (`$`), eligible `custom_reward` & `fixed_amount` reward cards, active redeem buttons, and paginated history.
- Resolve the correct store from a verified BigCommerce customer token.
- Idempotently redeem Yotpo rewards (`POST /api/v2/redemptions`) and credit the dollar value via Rebillia Store Credit (`POST /v1/customers/:id/store-credit/entries`, `direction: "credit"`) or BigCommerce Store Credit (`PUT /v3/customers`), tracked in `reward_transfers`.
- Read/update the matching Rebillia customer profile, store credit balance (`GET /v1/customers/:id/store-credit`), and store credit movement (`GET /v1/customers/:id/store-credit/entries`).
- Merchant-authenticated Rebillia subscription lookup scoped to the merchant's selected store.

This project is a study implementation. Before serving real merchants, complete BigCommerce Marketplace review, add password reset/account recovery UX, operational monitoring, abuse/rate limiting, backups, privacy/retention controls, and a security review.
