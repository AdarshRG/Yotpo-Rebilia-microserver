import { decryptCredentials, json, requireMerchant, resolveCreditTarget } from "@/lib/server";
import { testBigCommerceCustomersAccess } from "@/lib/bigcommerce";
import { rebilliaRequest, resolveRebilliaCurrency, yotpoRequest } from "@/lib/providers";

export async function POST(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  let input;
  try { input = await request.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
  if (!input?.storeId) return json({ error: "storeId is required" }, 400);
  const { data: store, error } = await auth.db.from("merchant_stores").select("*")
    .eq("owner_id", auth.user.id).eq("id", input.storeId).maybeSingle();
  if (error) return json({ error: "Could not load this store" }, 503);
  if (!store) return json({ error: "Store not found" }, 404);
  let credentials;
  try { credentials = decryptCredentials(store.credentials_ciphertext); }
  catch { return json({ error: "Store credentials could not be decrypted" }, 503); }

  const result = {
    creditTarget: resolveCreditTarget(credentials),
    yotpo: { configured: Boolean(credentials.yotpoGuid && credentials.yotpoApiKey), connected: false },
    rebillia: {
      configured: Boolean(credentials.rebilliaApiKey),
      connected: false,
      audAvailable: false,
      defaultCurrencyCode: null,
      defaultCompanyCurrencyId: null,
    },
    bigcommerce: {
      connected: Boolean(store.bigcommerce_connected),
      widgetInstalled: Boolean(store.rewards_widget_installed),
      tokenConfigured: Boolean(credentials.bigCommerceAccessToken),
      customersApiConnected: false,
      customersApiStatus: null,
    },
  };
  const checks = [];
  if (result.yotpo.configured) checks.push((async () => {
    try {
      const { response } = await yotpoRequest(credentials.yotpoGuid, credentials.yotpoApiKey, "/api/v2/redemption_options");
      result.yotpo.connected = response.ok;
      result.yotpo.status = response.status;
    } catch { result.yotpo.status = "network_error"; }
  })());
  if (result.rebillia.configured) checks.push((async () => {
    try {
      const { response, data, parseError } = await rebilliaRequest(credentials.rebilliaApiKey, "/v1/currencies");
      result.rebillia.connected = response.ok;
      result.rebillia.status = response.status;
      if (response.ok && !parseError) {
        const nodes = [];
        const walk = (value) => {
          if (Array.isArray(value)) value.forEach(walk);
          else if (value && typeof value === "object") {
            nodes.push(value);
            Object.values(value).forEach(walk);
          }
        };
        walk(data);
        result.rebillia.audAvailable = nodes.some((item) => {
          const currency = item.currency ?? item;
          const code = currency.iso3 ?? currency.code ?? currency.currencyCode ?? currency.isoCode;
          return item.id != null && typeof code === "string" && code.toUpperCase() === "AUD";
        });
        const resolved = await resolveRebilliaCurrency(credentials.rebilliaApiKey);
        if (resolved.ok) {
          result.rebillia.defaultCurrencyCode = resolved.currencyCode;
          result.rebillia.defaultCompanyCurrencyId = resolved.companyCurrencyId;
        }
      }
    } catch { result.rebillia.status = "network_error"; }
  })());
  if (credentials.bigCommerceAccessToken) checks.push((async () => {
    const bcCheck = await testBigCommerceCustomersAccess(store.store_hash, credentials.bigCommerceAccessToken);
    result.bigcommerce.customersApiConnected = bcCheck.ok;
    result.bigcommerce.customersApiStatus = bcCheck.status;
  })());
  await Promise.all(checks);
  return json({ connections: result });
}
