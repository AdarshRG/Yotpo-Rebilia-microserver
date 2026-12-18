import { createHmac, timingSafeEqual } from "node:crypto";

const API_ROOT = "https://api.bigcommerce.com/stores";

export function appBaseUrl() {
  const value = process.env.APP_BASE_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "")
    || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
  if (!value) throw new Error("APP_BASE_URL is missing");
  const url = new URL(value);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("APP_BASE_URL must use HTTPS");
  }
  return url.origin;
}

async function apiRequest(storeHash, accessToken, path, options = {}) {
  return fetch(`${API_ROOT}/${encodeURIComponent(storeHash)}${path}`, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(15000),
    headers: {
      Accept: "application/json",
      "X-Auth-Token": accessToken,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
}

async function parseJsonResponse(response) {
  const text = await response.text();
  let data = null;
  let parseError = false;
  if (text) {
    try { data = JSON.parse(text); } catch { parseError = true; }
  }
  return { response, data, parseError, text };
}

function sumBigCommerceCreditCents(customer) {
  const list = Array.isArray(customer?.store_credit_amounts) ? customer.store_credit_amounts : [];
  const totalDollars = list.reduce((sum, entry) => {
    const amt = Number(entry?.amount ?? 0);
    return Number.isFinite(amt) ? sum + amt : sum;
  }, 0);
  return Math.max(0, Math.round(totalDollars * 100));
}

/** Read a BigCommerce store's default currency when Store Information scope is available. */
export async function getBigCommerceStoreCurrency(storeHash, accessToken) {
  try {
    const { response, data, parseError } = await parseJsonResponse(
      await apiRequest(storeHash, accessToken, "/v2/store"),
    );
    if (response.ok && !parseError && data?.currency) {
      return {
        currencyCode: String(data.currency).toUpperCase(),
        currencySymbol: typeof data.currency_symbol === "string" && data.currency_symbol ? data.currency_symbol : "$",
      };
    }
  } catch {
    // Store information scope is optional; fall back to caller defaults.
  }
  return null;
}

/** Fetch a BigCommerce customer and their current store_credit_amounts balance via Customers v3. */
export async function getBigCommerceCustomerCredit(storeHash, accessToken, { customerId = null, email = "" } = {}) {
  const query = new URLSearchParams({ include: "storecredit", limit: "1" });
  if (Number.isSafeInteger(Number(customerId)) && Number(customerId) > 0) {
    query.set("id:in", String(customerId));
  } else if (email) {
    query.set("email:in", email.trim());
  } else {
    return { ok: false, status: 400, customer: null, balanceCents: 0, error: "Customer identifier missing" };
  }

  let res = await parseJsonResponse(await apiRequest(storeHash, accessToken, `/v3/customers?${query}`));
  let list = Array.isArray(res.data?.data) ? res.data.data : [];
  if (res.response.ok && !res.parseError && !list.length && customerId && email) {
    const byEmail = new URLSearchParams({ include: "storecredit", limit: "1", "email:in": email.trim() });
    res = await parseJsonResponse(await apiRequest(storeHash, accessToken, `/v3/customers?${byEmail}`));
    list = Array.isArray(res.data?.data) ? res.data.data : [];
  }

  if (!res.response.ok || res.parseError) {
    return {
      ok: false,
      status: res.response.status,
      customer: null,
      balanceCents: 0,
      error: res.data?.title || res.data?.detail || `BigCommerce returned ${res.response.status}`,
    };
  }
  const customer = list[0] ?? null;
  if (!customer?.id) {
    return { ok: false, status: 404, customer: null, balanceCents: 0, error: "Customer not found in BigCommerce" };
  }
  return {
    ok: true,
    status: 200,
    customer,
    balanceCents: sumBigCommerceCreditCents(customer),
  };
}

/** Add store credit (in cents) to a BigCommerce customer's existing store_credit_amounts balance. */
export async function addBigCommerceCustomerCredit(storeHash, accessToken, { customerId = null, email = "", amountCents }) {
  const current = await getBigCommerceCustomerCredit(storeHash, accessToken, { customerId, email });
  if (!current.ok || !current.customer?.id) {
    return { ok: false, status: current.status || 502, error: current.error || "Customer not found in BigCommerce" };
  }
  const newBalanceCents = current.balanceCents + Math.max(0, Math.round(Number(amountCents || 0)));
  const newBalanceDollars = Number((newBalanceCents / 100).toFixed(2));
  const updateRes = await parseJsonResponse(
    await apiRequest(storeHash, accessToken, "/v3/customers", {
      method: "PUT",
      body: JSON.stringify([
        {
          id: Number(current.customer.id),
          store_credit_amounts: [{ amount: newBalanceDollars }],
        },
      ]),
    }),
  );
  if (!updateRes.response.ok || updateRes.parseError) {
    return {
      ok: false,
      status: updateRes.response.status,
      parseError: updateRes.parseError,
      error: updateRes.data?.title || updateRes.data?.detail || `BigCommerce returned ${updateRes.response.status}`,
    };
  }
  const updatedCustomer = Array.isArray(updateRes.data?.data) ? updateRes.data.data[0] : null;
  const confirmedCents = updatedCustomer?.store_credit_amounts
    ? sumBigCommerceCreditCents(updatedCustomer)
    : newBalanceCents;
  return {
    ok: true,
    status: 200,
    customerId: Number(current.customer.id),
    previousBalanceCents: current.balanceCents,
    newBalanceCents: confirmedCents,
  };
}

/** Verify a BigCommerce store API token can read Customers v3 store credit data. */
export async function testBigCommerceCustomersAccess(storeHash, accessToken) {
  try {
    const res = await parseJsonResponse(
      await apiRequest(storeHash, accessToken, "/v3/customers?include=storecredit&limit=1"),
    );
    return { ok: res.response.ok && !res.parseError, status: res.response.status };
  } catch {
    return { ok: false, status: "network_error" };
  }
}

// The auth callback calls this after OAuth. BigCommerce injects this script
// through Script Manager, so merchants do not edit their Stencil theme.
export async function installRewardsWidget(storeHash, accessToken) {
  const clientId = process.env.BC_CLIENT_ID;
  if (!clientId) throw new Error("BC_CLIENT_ID is missing");
  const source = new URL("/rewards-widget.js", appBaseUrl());
  source.searchParams.set("client_id", clientId);
  source.searchParams.set("store_hash", storeHash);
  const payload = {
    name: "Rewards Connector customer rewards",
    description: "Displays Yotpo points and reward redemption in the customer account.",
    src: source.toString(),
    auto_uninstall: true,
    load_method: "default",
    location: "footer",
    visibility: "storefront",
    kind: "src",
    api_client_id: clientId,
    consent_category: "functional",
    enabled: true,
  };

  // Reopening/re-authorizing the app updates its existing script rather than
  // leaving duplicate reward panels on the storefront.
  const listResponse = await apiRequest(storeHash, accessToken, "/v3/content/scripts");
  const listText = await listResponse.text();
  let list;
  try { list = listText ? JSON.parse(listText) : null; } catch { list = null; }
  if (!listResponse.ok) throw new Error(`Could not inspect storefront scripts (${listResponse.status})`);
  const scripts = Array.isArray(list?.data) ? list.data : [];
  const existing = scripts.find((script) => script.name === payload.name && script.api_client_id === clientId);
  const response = existing?.uuid
    ? await apiRequest(storeHash, accessToken, `/v3/content/scripts/${encodeURIComponent(existing.uuid)}`, {
        method: "PUT", body: JSON.stringify(payload),
      })
    : await apiRequest(storeHash, accessToken, "/v3/content/scripts", {
        method: "POST", body: JSON.stringify(payload),
      });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) throw new Error(`Could not install the storefront rewards script (${response.status})`);
  const script = data?.data ?? data;
  if (!script?.uuid) throw new Error("BigCommerce did not return a script identifier");
  return script.uuid;
}

export async function removeRewardsWidget(storeHash, accessToken, scriptId) {
  if (!scriptId) return;
  const response = await apiRequest(storeHash, accessToken, `/v3/content/scripts/${encodeURIComponent(scriptId)}`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Could not remove storefront rewards script (${response.status})`);
  }
}

export function verifyBigCommerceSignedPayload(token) {
  const clientId = process.env.BC_CLIENT_ID;
  const secret = process.env.BC_CLIENT_SECRET;
  if (!clientId || !secret) throw new Error("BigCommerce app credentials are not configured");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("signed_payload_invalid");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (header?.alg !== "HS256") throw new Error("signed_payload_algorithm_invalid");
  const expected = createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
  const actual = Buffer.from(parts[2], "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("signed_payload_signature_invalid");
  const now = Math.floor(Date.now() / 1000);
  if (payload?.iss !== "bc" || payload?.aud !== clientId || typeof payload?.exp !== "number" || payload.exp <= now) {
    throw new Error("signed_payload_claims_invalid");
  }
  const storeHash = typeof payload?.sub === "string" ? payload.sub.match(/^stores\/([a-z0-9]+)$/i)?.[1] : null;
  if (!storeHash) throw new Error("signed_payload_store_invalid");
  return { payload, storeHash: storeHash.toLowerCase() };
}
