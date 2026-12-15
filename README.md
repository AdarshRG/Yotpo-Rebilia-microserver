This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Yotpo rewards API (local)

Copy `.env.example` to `.env.local` and set the Yotpo and BigCommerce values. Keep `.env.local` private; it is ignored by Git. The BigCommerce client secret and Yotpo credentials must only be set on the server.

Run the development server:

```bash
npm run dev
```

The authenticated endpoint accepts a BigCommerce Current Customer JWT as a bearer token:

```text
GET http://localhost:3000/api/rewards/customer
Authorization: Bearer <current-customer-jwt>
```

The backend verifies the JWT signature and store claims, then uses the verified customer email for the Yotpo lookup. Success returns customer identity and account totals, points, tier, referral information, and up to 20 recent history items.

## BigCommerce Stencil connection

Create an app-level API account in BigCommerce so the Current Customer endpoint can sign customer identity tokens. Configure `BC_CLIENT_ID`, `BC_CLIENT_SECRET`, and `BC_STORE_HASH` in the backend environment. The client ID is public and used by Stencil; keep the client secret on the server. Set `BC_ALLOWED_ORIGINS` to the exact storefront origin (or comma-separated origins).

From a Stencil page or script that runs for a logged-in customer, request a short-lived JWT from BigCommerce and pass it to this API:

```js
async function getCustomerRewards() {
  const clientId = "YOUR_BIGCOMMERCE_APP_CLIENT_ID";
  const apiUrl = "https://YOUR_VERCEL_DOMAIN/api/rewards/customer";

  const tokenResponse = await fetch(
    `/customer/current.jwt?app_client_id=${encodeURIComponent(clientId)}`,
    { headers: { Accept: "application/json" }, credentials: "same-origin" },
  );
  if (!tokenResponse.ok) throw new Error("Please sign in to view rewards.");

  const customerToken = (await tokenResponse.text()).trim();
  const rewardsResponse = await fetch(apiUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  if (!rewardsResponse.ok) throw new Error("Unable to load rewards.");

  return rewardsResponse.json();
}
```

The response's `customer` object contains customer IDs, name, email, purchase totals, and redeemed-perk totals. The `history` array includes `date`, `description`, `actionName`, `points`, `status`, and `redemptionOptionId` for each recent activity.

## Vercel deployment

Link this project to Vercel, add all `.env.example` variables to the Vercel project’s Production environment, and deploy a Preview first. Verify the rewards endpoint from the storefront, then promote the deployment to Production. Vercel environment variables are applied to new deployments, so redeploy after changing them.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
