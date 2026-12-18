import { adminDb } from "@/lib/server";
import RewardsEmbed from "./rewards-embed";

// Tenant/origin validation must run for every iframe request, not at build time.
export const instant = false;

function normalizeStoreHash(value) {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/^store-/, "") : "";
}

function normalizeOrigin(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\/$/, "");
  if (!trimmed) return "";
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.toLowerCase();
  }
}

export default async function RewardsEmbedPage({ searchParams }) {
  const params = await searchParams;
  const storeHash = normalizeStoreHash(params?.store_hash);
  const parentOrigin = normalizeOrigin(params?.parent_origin);
  let allowed = false;
  let errorMessage = "This rewards panel is not configured for this storefront.";

  if (!storeHash || !parentOrigin) {
    errorMessage = "This rewards panel is missing a valid store_hash or parent_origin parameter.";
  } else {
    try {
      // This page only displays for the storefront origin registered to this store
      // or BigCommerce's canonical store-<hash>.mybigcommerce.com origin.
      const db = adminDb();
      const { data: store } = await db.from("merchant_stores")
        .select("store_hash,storefront_origin")
        .eq("store_hash", storeHash)
        .maybeSingle();
      if (!store) {
        errorMessage = `No store is configured for store_hash "${storeHash}". Verify the store_hash in your Script Manager snippet matches your connected store.`;
      } else {
        const canonicalOrigin = `https://store-${store.store_hash}.mybigcommerce.com`;
        const registeredOrigin = normalizeOrigin(store.storefront_origin);
        allowed = parentOrigin === registeredOrigin || parentOrigin === canonicalOrigin;
        if (!allowed) {
          errorMessage = `Storefront origin "${parentOrigin}" is not authorized for store "${storeHash}". Update the Storefront origin in the Rewards Connector dashboard to match this storefront URL.`;
        }
      }
    } catch (error) {
      console.error("Rewards iframe tenant validation failed:", error.message);
      errorMessage = "This rewards panel could not verify the storefront configuration right now.";
    }
  }

  if (!allowed) {
    return <main className="rewards-embed-error">{errorMessage}</main>;
  }
  return <RewardsEmbed storeHash={storeHash} parentOrigin={parentOrigin} />;
}
