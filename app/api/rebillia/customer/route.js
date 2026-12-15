import { createHmac, timingSafeEqual } from "node:crypto";

const EDITABLE_FIELDS = [
  "firstName",
  "lastName",
  "businessName",
  "locale",
  "phoneNum",
  "phoneExt",
  "preferredCurrency",
  "taxExempt",
];

function json(body, status = 200, origin) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return Response.json(body, { status, headers });
}

function allowedOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return { allowed: true, origin: null };

  const origins = (process.env.BC_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const allowed = origins.includes(origin);
  return { allowed, origin: allowed ? origin : null };
}

function getCustomerEmail(token) {
  const clientId = process.env.BC_CLIENT_ID;
  const clientSecret = process.env.BC_CLIENT_SECRET;
  const storeHash = process.env.BC_STORE_HASH;
  if (!clientId || !clientSecret || !storeHash) {
    throw new Error("BigCommerce authentication is not configured");
  }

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

  const algorithms = { HS256: "sha256", HS384: "sha384", HS512: "sha512" };
  const digest = algorithms[header?.alg];
  if (!digest) throw new Error("token_algorithm_unsupported");
  const expected = createHmac(digest, clientSecret)
    .update(`${parts[0]}.${parts[1]}`)
    .digest();
  const actual = Buffer.from(parts[2], "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error("signature_mismatch");
  }

  const now = Math.floor(Date.now() / 1000);
  const audienceMatches = Array.isArray(payload?.aud)
    ? payload.aud.includes(clientId)
    : payload?.aud === clientId;
  if (payload?.iss !== "bc/apps" || payload?.operation !== "current_customer") {
    throw new Error("token_type_mismatch");
  }
  if (!audienceMatches) throw new Error("client_id_mismatch");
  if (payload?.store_hash !== storeHash) throw new Error("store_hash_mismatch");
  if (
    typeof payload?.iat !== "number" ||
    typeof payload?.exp !== "number" ||
    payload.iat > now + 60 ||
    payload.exp <= now ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > 16 * 60
  ) {
    throw new Error("token_expired_or_time_invalid");
  }

  const email = payload?.customer?.email;
  if (typeof email !== "string" || !email.includes("@")) {
    throw new Error("customer_email_missing");
  }
  return email.trim();
}

function collectCustomers(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectCustomers(item, found);
  } else if (value && typeof value === "object") {
    if (typeof value.email === "string" && (value.id != null || value.customerId != null)) {
      found.push(value);
    } else {
      for (const child of Object.values(value)) collectCustomers(child, found);
    }
  }
  return found;
}

function publicCustomer(customer) {
  return {
    id: customer.id ?? null,
    customerId: customer.customerId ?? null,
    email: customer.email ?? null,
    firstName: customer.firstName ?? null,
    lastName: customer.lastName ?? null,
    businessName: customer.businessName ?? null,
    locale: customer.locale ?? null,
    phoneNum: customer.phoneNum ?? null,
    phoneExt: customer.phoneExt ?? null,
    preferredCurrency: customer.preferredCurrency ?? null,
    status: customer.status ?? null,
    taxExempt: customer.taxExempt ?? false,
    createdAt: customer.createdAt ?? null,
    updatedAt: customer.updatedAt ?? null,
  };
}

async function rebilliaRequest(path, options = {}) {
  const baseUrl = process.env.REBILLIA_BASE_URL?.replace(/\/$/, "");
  const apiKey = process.env.REBILLIA_API_KEY;
  if (!baseUrl || !apiKey) throw new Error("Rebillia integration is not configured");

  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "X-AUTH-TOKEN": apiKey,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: "Rebillia returned an unexpected response" };
  }
  return { response, data };
}

async function findCustomer(email) {
  const params = new URLSearchParams({ query: email });
  const { response, data } = await rebilliaRequest(`/v1/customers?${params}`);
  if (!response.ok) return { response, data };

  const customer = collectCustomers(data).find(
    (entry) => entry.email.trim().toLowerCase() === email.toLowerCase(),
  );
  return { response, data, customer };
}

function authorize(request) {
  const { allowed, origin } = allowedOrigin(request);
  if (!allowed) return { error: json({ error: "Origin is not allowed" }, 403) };

  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || token.length > 8192) {
    return { error: json({ error: "A valid BigCommerce customer token is required" }, 401, origin) };
  }
  try {
    return { email: getCustomerEmail(token), origin };
  } catch (error) {
    if (error.message === "BigCommerce authentication is not configured") {
      console.error(error.message);
      return { error: json({ error: error.message }, 500, origin) };
    }
    console.warn("BigCommerce customer token verification failed:", error.message);
    return {
      error: json({ error: "BigCommerce customer token verification failed", code: error.message }, 401, origin),
    };
  }
}

export async function OPTIONS(request) {
  const { allowed, origin } = allowedOrigin(request);
  if (!allowed) return new Response(null, { status: 403 });
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
  });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return new Response(null, { status: 204, headers });
}

export async function GET(request) {
  const auth = authorize(request);
  if (auth.error) return auth.error;

  try {
    const { response, customer } = await findCustomer(auth.email);
    if (!response.ok) {
      console.error("Rebillia customer lookup failed with status", response.status);
      return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
    }
    if (!customer) return json({ error: "Rebillia customer not found" }, 404, auth.origin);
    return json({ customer: publicCustomer(customer) }, 200, auth.origin);
  } catch (error) {
    console.error("Rebillia customer lookup failed:", error);
    return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
  }
}

export async function PUT(request) {
  const auth = authorize(request);
  if (auth.error) return auth.error;

  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Request body must be valid JSON" }, 400, auth.origin);
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return json({ error: "Request body must be a JSON object" }, 400, auth.origin);
  }

  const updates = Object.fromEntries(
    EDITABLE_FIELDS.filter((field) => Object.hasOwn(input, field)).map((field) => [field, input[field]]),
  );
  if (Object.keys(updates).length === 0) {
    return json({ error: `Provide at least one editable field: ${EDITABLE_FIELDS.join(", ")}` }, 400, auth.origin);
  }

  try {
    const { response: lookupResponse, customer } = await findCustomer(auth.email);
    if (!lookupResponse.ok) {
      console.error("Rebillia customer lookup failed with status", lookupResponse.status);
      return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
    }
    if (!customer) return json({ error: "Rebillia customer not found" }, 404, auth.origin);
    const id = customer.id ?? customer.customerId;
    if (id == null) return json({ error: "Rebillia customer record has no ID" }, 502, auth.origin);

    const { response, data } = await rebilliaRequest(
      `/v1/customers/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(updates) },
    );
    if (!response.ok) {
      console.error("Rebillia customer update failed with status", response.status);
      return json({ error: "Unable to update Rebillia customer" }, 502, auth.origin);
    }
    const updated = collectCustomers(data)[0] ?? customer;
    return json({ customer: publicCustomer({ ...customer, ...updated, ...updates }) }, 200, auth.origin);
  } catch (error) {
    console.error("Rebillia customer update failed:", error);
    return json({ error: "Unable to update Rebillia customer" }, 502, auth.origin);
  }
}
