import { createClient } from "@supabase/supabase-js";
import { createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// This client uses Supabase's server-only service key. Every use below is
// preceded by either Supabase Auth verification or a verified BigCommerce JWT.
export function adminDb() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server configuration is missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function publicAuthClient() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || process.env.SUPABASE_PUBLISHABLE_KEY
    || process.env.SUPABASE_ANON_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Supabase Auth configuration is missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function json(body, status = 200, origin = null) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return Response.json(body, { status, headers });
}

function trustedAppOrigins() {
  const origins = new Set();
  for (const candidate of [
    process.env.APP_BASE_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : null,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
  ]) {
    if (!candidate) continue;
    try { origins.add(new URL(candidate).origin); } catch {}
  }
  if (process.env.NODE_ENV !== "production") {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
  }
  return origins;
}

// Browser preflight requests do not carry the customer's JWT. We only allow
// origins already registered by a merchant, and echo the exact origin back.
export async function preflight(request, methods = "GET, OPTIONS") {
  const origin = request.headers.get("origin");
  if (!origin) return new Response(null, { status: 204 });
  // The iframe makes API calls from the app domain; storefront calls remain
  // limited to the exact origin registered for the signed store tenant.
  if (trustedAppOrigins().has(origin)) {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": methods,
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      },
    });
  }
  try {
    const db = adminDb();
    const canonicalHash = origin.match(/^https:\/\/store-([a-z0-9-]+)\.mybigcommerce\.com$/i)?.[1]?.toLowerCase() ?? null;
    const query = canonicalHash
      ? db.from("merchant_stores").select("id").or(`storefront_origin.eq.${origin},store_hash.eq.${canonicalHash}`).limit(1)
      : db.from("merchant_stores").select("id").eq("storefront_origin", origin).limit(1);
    const { data } = await query;
    if (!data?.length) return new Response(null, { status: 403 });
  } catch {
    return new Response(null, { status: 503 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": methods,
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    },
  });
}

export async function requireMerchant(request) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || token.length > 8192) return { error: json({ error: "Sign in is required" }, 401) };
  try {
    // Ask Supabase Auth to verify the access token; do not trust decoded JWT claims.
    const { data, error } = await publicAuthClient().auth.getUser(token);
    if (error || !data?.user) return { error: json({ error: "Your session is invalid or expired" }, 401) };
    return { user: data.user, db: adminDb() };
  } catch (error) {
    console.error("Merchant authentication failed:", error.message);
    return { error: json({ error: "Authentication service is unavailable" }, 503) };
  }
}

function encryptionKey() {
  const value = process.env.CREDENTIALS_ENCRYPTION_KEY;
  if (!value) throw new Error("CREDENTIALS_ENCRYPTION_KEY is missing");
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) throw new Error("CREDENTIALS_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  return key;
}

// Credentials are encrypted before they reach Postgres. The random nonce and
// authentication tag are stored with the ciphertext for AES-256-GCM.
export function encryptCredentials(credentials) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(credentials), "utf8"),
    cipher.final(),
  ]);
  return [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64")).join(".");
}

export function decryptCredentials(value) {
  const [nonceText, tagText, encryptedText] = (value || "").split(".");
  if (!nonceText || !tagText || !encryptedText) throw new Error("Stored credentials are malformed");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(nonceText, "base64"));
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  const clear = Buffer.concat([
    decipher.update(Buffer.from(encryptedText, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(clear);
}

export function resolveCreditTarget(credentials = {}) {
  if (credentials?.creditTarget === "bigcommerce") return "bigcommerce";
  if (credentials?.creditTarget === "rebillia") return "rebillia";
  if (credentials?.bigCommerceAccessToken && !credentials?.rebilliaApiKey) return "bigcommerce";
  return "rebillia";
}

export function safeStore(store) {
  let creditTarget = "rebillia";
  let hasRebilliaCredentials = false;
  let hasBigCommerceToken = Boolean(store.bigcommerce_connected);
  if (store.credentials_ciphertext) {
    try {
      const creds = decryptCredentials(store.credentials_ciphertext);
      hasRebilliaCredentials = Boolean(creds.rebilliaApiKey);
      hasBigCommerceToken = Boolean(creds.bigCommerceAccessToken) || hasBigCommerceToken;
      creditTarget = resolveCreditTarget(creds);
    } catch {
      // Leave defaults if credentials cannot be decrypted during listing.
    }
  }
  return {
    id: store.id,
    storeName: store.store_name,
    storeHash: store.store_hash,
    storefrontOrigin: store.storefront_origin,
    hasYotpoCredentials: Boolean(store.credentials_ciphertext),
    hasRebilliaCredentials,
    hasBigCommerceToken,
    creditTarget,
    bigCommerceConnected: Boolean(store.bigcommerce_connected),
    rewardsWidgetInstalled: Boolean(store.rewards_widget_installed),
    createdAt: store.created_at,
    updatedAt: store.updated_at,
  };
}

function configuredBigCommerceApps() {
  const apps = [];
  const pairs = [
    [process.env.BC_CLIENT_ID, process.env.BC_CLIENT_SECRET],
    [process.env.BC_CLIENT_ID_Reward, process.env.BC_CLIENT_SECRET_Reward],
  ];
  for (const [rawId, rawSecret] of pairs) {
    const clientId = typeof rawId === "string" ? rawId.trim() : "";
    const clientSecret = typeof rawSecret === "string" ? rawSecret.trim() : "";
    if (clientId && clientSecret) apps.push({ clientId, clientSecret });
  }
  return apps;
}

function customerEmailFromToken(token) {
  const apps = configuredBigCommerceApps();
  if (!apps.length) throw new Error("BigCommerce app credentials are not configured");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("token_format_invalid");
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new Error("token_format_invalid");
  }
  const digest = { HS256: "sha256", HS384: "sha384", HS512: "sha512" }[header?.alg];
  if (!digest) throw new Error("token_algorithm_unsupported");
  if (payload?.iss !== "bc/apps" || payload?.operation !== "current_customer") throw new Error("token_type_mismatch");
  const matchingApps = apps.filter((app) =>
    Array.isArray(payload?.aud) ? payload.aud.includes(app.clientId) : payload?.aud === app.clientId
  );
  if (!matchingApps.length) throw new Error("client_id_mismatch");
  const actual = Buffer.from(parts[2], "base64url");
  const signatureValid = matchingApps.some((app) => {
    const expected = createHmac(digest, app.clientSecret).update(`${parts[0]}.${parts[1]}`).digest();
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
  if (!signatureValid) throw new Error("signature_mismatch");
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload?.store_hash !== "string" || !payload.store_hash) throw new Error("store_hash_missing");
  if (typeof payload?.iat !== "number" || typeof payload?.exp !== "number" || payload.iat > now + 60 || payload.exp <= now || payload.exp <= payload.iat || payload.exp - payload.iat > 16 * 60) {
    throw new Error("token_expired_or_time_invalid");
  }
  const email = payload?.customer?.email;
  if (typeof email !== "string" || !email.includes("@")) throw new Error("customer_email_missing");
  const rawCustomerId = Number(payload?.customer?.id);
  const customerId = Number.isSafeInteger(rawCustomerId) && rawCustomerId > 0 ? rawCustomerId : null;
  return { email: email.trim(), customerId, storeHash: payload.store_hash };
}

// Resolve the tenant from the signed token's store_hash, never from a URL or
// request body supplied by a storefront visitor.
export async function requireStoreCustomer(request) {
  const origin = request.headers.get("origin");
  const appOrigins = trustedAppOrigins();
  const earlyCorsOrigin = origin && appOrigins.has(origin) ? origin : null;
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || token.length > 8192) return { error: json({ error: "A valid BigCommerce customer token is required" }, 401, earlyCorsOrigin) };
  let identity;
  try {
    identity = customerEmailFromToken(token);
  } catch (error) {
    if (error.message === "BigCommerce app credentials are not configured") {
      return { error: json({ error: error.message }, 500, earlyCorsOrigin) };
    }
    return { error: json({ error: "BigCommerce customer token verification failed", code: error.message }, 401, earlyCorsOrigin) };
  }
  try {
    const db = adminDb();
    const normalizedStoreHash = identity.storeHash.trim().toLowerCase().replace(/^store-/, "");
    const { data: store, error } = await db.from("merchant_stores").select("*")
      .eq("store_hash", normalizedStoreHash).maybeSingle();
    if (error) throw error;
    if (!store) return { error: json({ error: `This BigCommerce store (${normalizedStoreHash}) is not connected`, code: "store_not_connected", storeHash: normalizedStoreHash }, 404, earlyCorsOrigin) };
    const canonicalStoreOrigin = `https://store-${store.store_hash}.mybigcommerce.com`;
    if (origin && origin !== store.storefront_origin && origin !== canonicalStoreOrigin && !appOrigins.has(origin)) {
      return { error: json({ error: "Origin is not allowed for this store" }, 403) };
    }
    let credentials;
    try {
      credentials = decryptCredentials(store.credentials_ciphertext);
    } catch (decryptError) {
      console.error("Store credentials could not be decrypted:", decryptError.message);
      return { error: json({ error: "Store integration credentials are unavailable" }, 503, origin) };
    }
    return { email: identity.email, customerId: identity.customerId, store, credentials, origin };
  } catch (error) {
    console.error("BigCommerce tenant lookup failed:", error.message);
    return { error: json({ error: "Tenant database is unavailable" }, 503) };
  }
}

export async function ownedStore(db, ownerId, storeId) {
  const { data, error } = await db.from("merchant_stores").select("*")
    .eq("owner_id", ownerId).eq("id", storeId).maybeSingle();
  if (error) throw error;
  return data;
}
