import { json, requireMerchant } from "@/lib/server";

export async function GET(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  const storeId = new URL(request.url).searchParams.get("storeId");
  if (!storeId) return json({ error: "storeId is required" }, 400);
  const { data: store, error: storeError } = await auth.db.from("merchant_stores")
    .select("store_hash").eq("owner_id", auth.user.id).eq("id", storeId).maybeSingle();
  if (storeError) return json({ error: "Could not load this store" }, 503);
  if (!store) return json({ error: "Store not found" }, 404);
  const { data, error } = await auth.db.from("reward_transfers")
    .select("id,redemption_option_id,status,amount_cents,yotpo_redemption_id,rebillia_credit_id,error_message,created_at")
    .eq("store_hash", store.store_hash).order("created_at", { ascending: false }).limit(25);
  if (error) return json({ error: "Could not load recent reward transfers. Apply the reward transfer SQL migration if this table is missing." }, 503);
  return json({ transfers: data ?? [] });
}
