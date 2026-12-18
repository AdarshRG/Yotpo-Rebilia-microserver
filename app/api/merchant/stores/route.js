import { decryptCredentials, encryptCredentials, json, requireMerchant, resolveCreditTarget, safeStore } from "@/lib/server";
import { removeRewardsWidget } from "@/lib/bigcommerce";

function normalizeCreditTarget(value, hasBcToken, hasRebilliaKey) {
  if (value === "bigcommerce" || value === "rebillia") return value;
  if (hasBcToken && !hasRebilliaKey) return "bigcommerce";
  return "rebillia";
}

function normalizeStoreHashInput(value) {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/^store-/, "") : "";
}

function validate(input) {
  const storeName = typeof input.storeName === "string" ? input.storeName.trim() : "";
  const storeHash = normalizeStoreHashInput(input.storeHash);
  const storefrontOrigin = typeof input.storefrontOrigin === "string" ? input.storefrontOrigin.trim().replace(/\/$/, "") : "";
  if (storeName.length < 2 || storeName.length > 100) return "Store name must be between 2 and 100 characters";
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(storeHash)) return "Enter the BigCommerce store hash (letters, numbers, and hyphens)";
  try {
    const url = new URL(storefrontOrigin);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (!local && url.protocol !== "https:") return "Storefront origin must use HTTPS";
    if (process.env.NODE_ENV === "production" && local) return "Production storefront origin must be a public HTTPS domain";
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return "Enter only the storefront origin, without a path or credentials";
  } catch {
    return "Enter a valid storefront origin, such as https://shop.example.com";
  }
  if (typeof input.yotpoGuid !== "string" || !input.yotpoGuid.trim() || input.yotpoGuid.trim().length > 200) return "Valid Yotpo GUID is required";
  if (typeof input.yotpoApiKey !== "string" || !input.yotpoApiKey.trim() || input.yotpoApiKey.trim().length > 300) return "Valid Yotpo API key is required";
  if (typeof input.rebilliaApiKey !== "string" || input.rebilliaApiKey.trim().length > 300) return "Rebillia API key must be valid text (max 300 characters)";
  if (input.bigCommerceAccessToken != null && (typeof input.bigCommerceAccessToken !== "string" || input.bigCommerceAccessToken.trim().length > 500)) {
    return "BigCommerce API token must be valid text (max 500 characters)";
  }
  const target = normalizeCreditTarget(
    input.creditTarget,
    Boolean(input.bigCommerceAccessToken?.trim()),
    Boolean(input.rebilliaApiKey.trim()),
  );
  if (target === "bigcommerce" && !input.bigCommerceAccessToken?.trim()) {
    return "BigCommerce Store API Access Token (with Customers: Modify) is required when BigCommerce Store Credit is selected";
  }
  if (target === "rebillia" && !input.rebilliaApiKey.trim()) {
    return "Rebillia API key is required when Rebillia Store Credit is selected";
  }
  return null;
}

export async function GET(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;

  const migrationIssues = [];
  let storesResult = await auth.db.from("merchant_stores")
    .select("id,store_name,store_hash,storefront_origin,credentials_ciphertext,bigcommerce_connected,rewards_widget_installed,created_at,updated_at")
    .eq("owner_id", auth.user.id).order("created_at", { ascending: false });

  if (storesResult.error?.code === "42703") {
    migrationIssues.push("003_bigcommerce_widget.sql");
    storesResult = await auth.db.from("merchant_stores")
      .select("id,store_name,store_hash,storefront_origin,credentials_ciphertext,created_at,updated_at")
      .eq("owner_id", auth.user.id).order("created_at", { ascending: false });
  }

  if (storesResult.error) {
    console.error("Could not list merchant stores:", storesResult.error.message);
    return json({ error: "Could not load connected stores" }, 503);
  }

  const transfersCheck = await auth.db.from("reward_transfers").select("id").limit(1);
  if (transfersCheck.error && (transfersCheck.error.code === "42P01" || transfersCheck.error.code === "PGRST205" || /reward_transfers/i.test(transfersCheck.error.message))) {
    migrationIssues.push("002_reward_transfers.sql");
  }

  const widgetClientId = (process.env.BC_CLIENT_ID_Reward || process.env.BC_CLIENT_ID || "").trim();
  return json({
    stores: (storesResult.data ?? []).map(safeStore),
    missingMigrations: migrationIssues,
    widgetClientId,
  });
}

export async function POST(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  let input;
  try { input = await request.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Request body must be a JSON object" }, 400);
  const problem = validate(input);
  if (problem) return json({ error: problem }, 400);
  const bcToken = typeof input.bigCommerceAccessToken === "string" ? input.bigCommerceAccessToken.trim() : "";
  const rebilliaKey = input.rebilliaApiKey.trim();
  const creditTarget = normalizeCreditTarget(input.creditTarget, Boolean(bcToken), Boolean(rebilliaKey));
  try {
    const credentialsCiphertext = encryptCredentials({
      yotpoGuid: input.yotpoGuid.trim(),
      yotpoApiKey: input.yotpoApiKey.trim(),
      rebilliaApiKey: rebilliaKey,
      ...(bcToken ? { bigCommerceAccessToken: bcToken } : {}),
      creditTarget,
    });
    const { data, error } = await auth.db.from("merchant_stores").insert({
      owner_id: auth.user.id,
      store_name: input.storeName.trim(),
      store_hash: normalizeStoreHashInput(input.storeHash),
      storefront_origin: new URL(input.storefrontOrigin.trim()).origin,
      credentials_ciphertext: credentialsCiphertext,
    }).select("id,store_name,store_hash,storefront_origin,credentials_ciphertext,created_at,updated_at").single();
    if (error) {
      if (error.code === "23505") return json({ error: "That BigCommerce store is already connected to an account" }, 409);
      console.error("Could not save merchant store:", error.message);
      return json({ error: "Could not save the store configuration" }, 503);
    }
    return json({ store: safeStore(data) }, 201);
  } catch (error) {
    console.error("Could not encrypt store credentials:", error.message);
    return json({ error: "Server encryption is not configured correctly" }, 503);
  }
}

export async function PUT(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  let input;
  try { input = await request.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400); }
  if (!input?.id) return json({ error: "Store id is required" }, 400);
  const { data: oldStore, error: lookupError } = await auth.db.from("merchant_stores").select("*")
    .eq("owner_id", auth.user.id).eq("id", input.id).maybeSingle();
  if (lookupError) return json({ error: "Could not load the store configuration" }, 503);
  if (!oldStore) return json({ error: "Store not found" }, 404);
  const merged = {
    storeName: input.storeName ?? oldStore.store_name,
    storeHash: input.storeHash ?? oldStore.store_hash,
    storefrontOrigin: input.storefrontOrigin ?? oldStore.storefront_origin,
    yotpoGuid: input.yotpoGuid,
    yotpoApiKey: input.yotpoApiKey,
    rebilliaApiKey: input.rebilliaApiKey,
    bigCommerceAccessToken: input.bigCommerceAccessToken,
    creditTarget: input.creditTarget,
  };
  let oldCredentials;
  try {
    oldCredentials = decryptCredentials(oldStore.credentials_ciphertext);
  } catch {
    return json({ error: "Could not read stored credentials. Re-enter the Yotpo credentials to replace them." }, 503);
  }
  merged.yotpoGuid ??= oldCredentials.yotpoGuid;
  merged.yotpoApiKey ??= oldCredentials.yotpoApiKey;
  if (!merged.rebilliaApiKey?.trim()) merged.rebilliaApiKey = oldCredentials.rebilliaApiKey ?? "";
  if (!merged.bigCommerceAccessToken?.trim()) merged.bigCommerceAccessToken = oldCredentials.bigCommerceAccessToken ?? "";
  merged.creditTarget ??= resolveCreditTarget(oldCredentials);
  const problem = validate(merged);
  if (problem) return json({ error: problem }, 400);
  try {
    const bcToken = merged.bigCommerceAccessToken.trim();
    const rebilliaKey = merged.rebilliaApiKey.trim();
    const creditTarget = normalizeCreditTarget(merged.creditTarget, Boolean(bcToken), Boolean(rebilliaKey));
    const credentialsCiphertext = encryptCredentials({
      ...oldCredentials,
      yotpoGuid: merged.yotpoGuid.trim(),
      yotpoApiKey: merged.yotpoApiKey.trim(),
      rebilliaApiKey: rebilliaKey,
      ...(bcToken ? { bigCommerceAccessToken: bcToken } : {}),
      creditTarget,
    });
    let updateResult = await auth.db.from("merchant_stores").update({
      store_name: merged.storeName.trim(), store_hash: normalizeStoreHashInput(merged.storeHash),
      storefront_origin: new URL(merged.storefrontOrigin.trim()).origin,
      credentials_ciphertext: credentialsCiphertext,
    }).eq("owner_id", auth.user.id).eq("id", input.id)
      .select("id,store_name,store_hash,storefront_origin,credentials_ciphertext,bigcommerce_connected,rewards_widget_installed,created_at,updated_at").single();
    if (updateResult.error?.code === "42703") {
      updateResult = await auth.db.from("merchant_stores").update({
        store_name: merged.storeName.trim(), store_hash: normalizeStoreHashInput(merged.storeHash),
        storefront_origin: new URL(merged.storefrontOrigin.trim()).origin,
        credentials_ciphertext: credentialsCiphertext,
      }).eq("owner_id", auth.user.id).eq("id", input.id)
        .select("id,store_name,store_hash,storefront_origin,credentials_ciphertext,created_at,updated_at").single();
    }
    const { data, error } = updateResult;
    if (error?.code === "23505") return json({ error: "That BigCommerce store is already connected to another account" }, 409);
    if (error) throw error;
    return json({ store: safeStore(data) });
  } catch (error) {
    console.error("Could not update merchant store:", error.message);
    return json({ error: "Could not update the store configuration" }, 503);
  }
}

export async function DELETE(request) {
  const auth = await requireMerchant(request);
  if (auth.error) return auth.error;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return json({ error: "Store id is required" }, 400);
  const { data: store, error: lookupError } = await auth.db.from("merchant_stores").select("*")
    .eq("owner_id", auth.user.id).eq("id", id).maybeSingle();
  if (lookupError) return json({ error: "Could not load the store configuration" }, 503);
  if (!store) return json({ error: "Store not found" }, 404);
  if (store.bigcommerce_connected && store.rewards_widget_script_id) {
    try {
      const credentials = decryptCredentials(store.credentials_ciphertext);
      if (credentials.bigCommerceAccessToken) {
        await removeRewardsWidget(store.store_hash, credentials.bigCommerceAccessToken, store.rewards_widget_script_id);
      }
    } catch (error) {
      console.error("Could not remove BigCommerce rewards widget:", error.message);
      return json({ error: "Could not remove the storefront widget. Try again before disconnecting this store." }, 502);
    }
  }
  const { data, error } = await auth.db.from("merchant_stores").delete()
    .eq("owner_id", auth.user.id).eq("id", id).select("id").maybeSingle();
  if (error) {
    console.error("Could not disconnect merchant store:", error.message);
    return json({ error: "Could not disconnect the store" }, 503);
  }
  if (!data) return json({ error: "Store not found" }, 404);
  return json({ success: true });
}
