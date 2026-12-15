# Toby Rewards and Rebillia API Reference

Production base URL: `https://toby-yotpo-api.vercel.app`

## Yotpo customer rewards

- **URL:** `/api/rewards/customer`
- **Method:** `GET`
- **Purpose:** Returns rewards details for the logged-in BigCommerce customer: profile summary, points, tier, referral details, and points history.
- **Auth:** `Authorization: Bearer <fresh BigCommerce Current Customer token>`
- **Use:** BigCommerce Stencil customer account/rewards page.

## Rebillia customer profile

- **URL:** `/api/rebillia/customer`
- **Read:** `GET`
- **Update:** `PUT` with a JSON body containing one or more supported fields.
- **Purpose:** Reads or updates the profile belonging to the logged-in BigCommerce customer, matched by the verified customer email.
- **Auth:** `Authorization: Bearer <fresh BigCommerce Current Customer token>`
- **Supported update fields:** `firstName`, `lastName`, `businessName`, `locale`, `phoneNum`, `phoneExt`, `preferredCurrency`, `taxExempt`.
- **Use:** Customer self-service only. The email is not editable through this route.

Example update body:

```json
{
  "firstName": "Adarsh",
  "lastName": "Sharma"
}
```

## Rebillia subscriptions (admin only)

- **URL:** `/api/rebillia/subscriptions`
- **Method:** `GET`
- **Purpose:** Proxies Rebillia's subscription list endpoint. Results are paginated by Rebillia; use `pageNo` and `itemPerPage` to request pages.
- **Auth:** `Authorization: Bearer <Rebillia API key>`
- **Use:** Admin Postman/API integrations only. Never call this from Stencil or expose the Rebillia key to a storefront customer.
- **Optional query parameters:** `query`, `status`, `customerId`, `companyGatewayId`, `dateFrom`, `dateTo`, `itemPerPage`, `pageNo`, `orderBy`, `sortBy`, `filterId`, `include`.

Example Postman request:

```text
GET https://toby-yotpo-api.vercel.app/api/rebillia/subscriptions?pageNo=1&itemPerPage=100
Authorization: Bearer <Rebillia API key>
```

Rebillia authenticates upstream requests with its `X-AUTH-TOKEN` header. This proxy keeps that header server-side. See the [Rebillia API guide](https://apiguide.rebillia.com/) for supported filters and subscription fields.
