import { decryptCredentials, json, ownedStore, requireMerchant } from "@/lib/server";

// This management endpoint requires a signed-in merchant and a store owned by
// that merchant. Storefront customers never receive this administrative data.
export async function GET(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  const incoming = new URL(request.url).searchParams;
  const storeId = incoming.get("storeId");
  if (!storeId) return json({ error: "storeId is required" }, 400);
  let store;
  try { store = await ownedStore(auth.db, auth.user.id, storeId); }
  catch (error) {
    console.error("Subscription tenant lookup failed:", error.message);
    return json({ error: "Could not load the store configuration" }, 503);
  }
  if (!store) return json({ error: "Store not found" }, 404);
  let credentials;
  try { credentials = decryptCredentials(store.credentials_ciphertext); }
  catch { return json({ error: "Store integration credentials are unavailable" }, 503); }
  if (!credentials.rebilliaApiKey) return json({ error: "Rebillia is not configured for this store" }, 503);
  const allowedParams = ["query", "status", "customerId", "companyGatewayId", "dateFrom", "dateTo", "itemPerPage", "pageNo", "orderBy", "sortBy", "filterId", "include"];
  const params = new URLSearchParams();
  for (const name of allowedParams) {
    const value = incoming.get(name);
    if (value) params.set(name, value);
  }
  try {
    const response = await fetch(`https://api.rebillia.com/v1/subscriptions?${params}`, {
      signal: AbortSignal.timeout(15000),
      headers: { "X-AUTH-TOKEN": credentials.rebilliaApiKey, Accept: "application/json" },
      cache: "no-store",
    });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : null; }
    catch { return json({ error: "Rebillia returned an unexpected response" }, 502); }
    if (!response.ok) return json({ error: "Unable to retrieve Rebillia subscriptions" }, response.status);
    return json(data);
  } catch (error) {
    console.error("Rebillia subscriptions request failed:", error.message);
    return json({ error: "Unable to retrieve Rebillia subscriptions" }, 502);
  }
}
