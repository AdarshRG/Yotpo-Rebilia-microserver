import { adminDb, decryptCredentials, encryptCredentials } from "@/lib/server";
import { appBaseUrl, installRewardsWidget } from "@/lib/bigcommerce";

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function callbackPage(title, message, link) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeLink = escapeHtml(link);
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${safeTitle}</title><style>body{font:16px Arial,sans-serif;background:#f5f7fb;color:#19263b;margin:0;padding:48px}main{max-width:620px;margin:auto;background:white;border:1px solid #dce4ef;border-radius:12px;padding:28px}a{color:#315ee8}p{line-height:1.6}</style></head><body><main><h1>${safeTitle}</h1><p>${safeMessage}</p><p><a href="${safeLink}" target="_blank" rel="noopener">Open merchant console</a></p></main></body></html>`, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const context = url.searchParams.get("context");
  const scope = url.searchParams.get("scope") ?? "";
  const storeHash = context?.match(/^stores\/([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (!code || !storeHash) return new Response("BigCommerce sent an invalid OAuth callback.", { status: 400 });
  const scopes = new Set(scope.split(/\s+/).filter(Boolean));
  if (!scopes.has("store_v2_content")) {
    return new Response("This app needs the BigCommerce Content modify scope to install the rewards widget.", { status: 403 });
  }

  let db;
  try {
    db = adminDb();
    const { data: store, error: lookupError } = await db.from("merchant_stores").select("*")
      .eq("store_hash", storeHash).maybeSingle();
    if (lookupError) throw lookupError;
    if (!store) return callbackPage("Connect this store first", "Sign in to the Rewards Connector merchant console and add this store’s Yotpo/Rebillia configuration, then install the BigCommerce app again.", appBaseUrl());

    // Exchange the short-lived install code for this store's private Admin API token.
    const tokenResponse = await fetch("https://login.bigcommerce.com/oauth2/token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: process.env.BC_CLIENT_ID,
        client_secret: process.env.BC_CLIENT_SECRET,
        code,
        context,
        scope,
        grant_type: "authorization_code",
        redirect_uri: `${appBaseUrl()}/api/bigcommerce/auth`,
      }),
      cache: "no-store",
    });
    const tokenText = await tokenResponse.text();
    let tokenData;
    try { tokenData = tokenText ? JSON.parse(tokenText) : null; } catch { tokenData = null; }
    if (!tokenResponse.ok || !tokenData?.access_token) {
      console.error("BigCommerce OAuth token exchange failed with status", tokenResponse.status);
      return new Response("BigCommerce could not authorize the app. Check its client credentials and callback URL.", { status: 502 });
    }
    if (tokenData.context !== context) return new Response("BigCommerce authorized a different store than the OAuth callback.", { status: 403 });

    const credentials = decryptCredentials(store.credentials_ciphertext);
    credentials.bigCommerceAccessToken = tokenData.access_token;
    credentials.bigCommerceScopes = tokenData.scope ?? scope;
    const { error: saveError } = await db.from("merchant_stores").update({
      credentials_ciphertext: encryptCredentials(credentials),
      bigcommerce_connected: true,
      rewards_widget_installed: false,
    }).eq("id", store.id);
    if (saveError) throw saveError;

    try {
      const scriptId = await installRewardsWidget(storeHash, tokenData.access_token);
      const { error: scriptSaveError } = await db.from("merchant_stores").update({
        rewards_widget_installed: true,
        rewards_widget_script_id: scriptId,
      }).eq("id", store.id);
      if (scriptSaveError) throw scriptSaveError;
      return callbackPage("Rewards Connector installed", "The app is connected to this BigCommerce store and the rewards widget was added to its storefront. It appears on the customer account page after BigCommerce refreshes storefront scripts.", appBaseUrl());
    } catch (error) {
      console.error("BigCommerce rewards widget installation failed:", error.message);
      return callbackPage("Store connected; widget needs a retry", "BigCommerce authorized the app, but it could not add the storefront rewards script. Open the merchant console and use Repair widget to retry.", appBaseUrl());
    }
  } catch (error) {
    console.error("BigCommerce auth callback failed:", error.message);
    return new Response("Could not finish BigCommerce app installation. Check the app logs and environment settings.", { status: 503 });
  }
}
