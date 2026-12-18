import { adminDb, decryptCredentials, json, requireMerchant } from "@/lib/server";
import { installRewardsWidget } from "@/lib/bigcommerce";

export async function POST(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  let input;
  try { input = await request.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
  if (!input?.storeId) return json({ error: "storeId is required" }, 400);
  const { data: store, error: lookupError } = await auth.db.from("merchant_stores").select("*")
    .eq("owner_id", auth.user.id).eq("id", input.storeId).maybeSingle();
  if (lookupError) return json({ error: "Could not load this store" }, 503);
  if (!store) return json({ error: "Store not found" }, 404);
  try {
    const credentials = decryptCredentials(store.credentials_ciphertext);
    if (!credentials.bigCommerceAccessToken) return json({ error: "Install the BigCommerce app first so the server can manage storefront scripts." }, 409);
    const scriptId = await installRewardsWidget(store.store_hash, credentials.bigCommerceAccessToken);
    const { error } = await adminDb().from("merchant_stores").update({
      rewards_widget_installed: true,
      rewards_widget_script_id: scriptId,
    }).eq("id", store.id).eq("owner_id", auth.user.id);
    if (error) throw error;
    return json({ success: true, scriptId });
  } catch (error) {
    console.error("Could not repair rewards widget:", error.message);
    return json({ error: "Could not install the storefront widget. Check the app's Content modify scope and deployment URL." }, 502);
  }
}
