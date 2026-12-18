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
    headers: {
      Accept: "application/json",
      "X-Auth-Token": accessToken,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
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
