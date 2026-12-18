import { appBaseUrl, verifyBigCommerceSignedPayload } from "@/lib/bigcommerce";

export async function GET(request) {
  const token = new URL(request.url).searchParams.get("signed_payload_jwt");
  if (!token) return new Response("Missing BigCommerce signed payload.", { status: 400 });
  try {
    const { storeHash } = verifyBigCommerceSignedPayload(token);
    const dashboardUrl = new URL("/", appBaseUrl());
    dashboardUrl.searchParams.set("store_hash", storeHash);
    return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Rewards Connector</title><style>body{font:16px Arial,sans-serif;background:#f5f7fb;color:#19263b;margin:0;padding:36px}main{max-width:640px;margin:auto;background:white;border:1px solid #dce4ef;border-radius:12px;padding:28px}a{color:#315ee8}p{line-height:1.6}</style></head><body><main><h1>Rewards Connector</h1><p>Your BigCommerce app session is valid for store <strong>${storeHash}</strong>.</p><p>Manage provider credentials in the merchant console. After you save Yotpo and Rebillia settings, the rewards widget can be repaired from that console.</p><p><a href="${dashboardUrl.toString()}" target="_blank" rel="noopener">Open merchant console</a></p></main></body></html>`, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.warn("BigCommerce load callback rejected:", error.message);
    return new Response("BigCommerce app session verification failed.", { status: 401 });
  }
}
