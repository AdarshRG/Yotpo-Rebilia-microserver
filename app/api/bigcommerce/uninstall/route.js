import { adminDb, decryptCredentials, encryptCredentials } from "@/lib/server";
import { verifyBigCommerceSignedPayload } from "@/lib/bigcommerce";

export async function GET(request) {
  const token = new URL(request.url).searchParams.get("signed_payload_jwt");
  if (!token) return Response.json({ error: "Missing signed payload" }, { status: 400 });
  try {
    const { storeHash } = verifyBigCommerceSignedPayload(token);
    const db = adminDb();
    const { data: store, error: lookupError } = await db.from("merchant_stores").select("*")
      .eq("store_hash", storeHash).maybeSingle();
    if (lookupError) throw lookupError;
    if (!store) return Response.json({ success: true });
    const credentials = decryptCredentials(store.credentials_ciphertext);
    delete credentials.bigCommerceAccessToken;
    delete credentials.bigCommerceScopes;
    const { error } = await db.from("merchant_stores").update({
      credentials_ciphertext: encryptCredentials(credentials),
      bigcommerce_connected: false,
      rewards_widget_installed: false,
      rewards_widget_script_id: null,
    }).eq("id", store.id);
    if (error) throw error;
    // BigCommerce removes scripts marked auto_uninstall when its app is removed.
    return Response.json({ success: true });
  } catch (error) {
    console.error("BigCommerce uninstall callback failed:", error.message);
    return Response.json({ error: "Could not process uninstall" }, { status: 503 });
  }
}
