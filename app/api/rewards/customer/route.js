import { createHmac, timingSafeEqual } from "node:crypto";

const json = (body, status = 200, origin) => {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return Response.json(body, { status, headers });
};

function allowedOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return { allowed: true, origin: null };

  const allowedOrigins = (process.env.BC_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  return {
    allowed: allowedOrigins.includes(origin),
    origin: allowedOrigins.includes(origin) ? origin : null,
  };
}

function verifyCurrentCustomerToken(token) {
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

  const digestAlgorithms = {
    HS256: "sha256",
    HS384: "sha384",
    HS512: "sha512",
  };
  const digestAlgorithm = digestAlgorithms[header?.alg];
  if (!digestAlgorithm) throw new Error("token_algorithm_unsupported");

  const expectedSignature = createHmac(digestAlgorithm, clientSecret)
    .update(`${parts[0]}.${parts[1]}`)
    .digest();
  const actualSignature = Buffer.from(parts[2], "base64url");
  if (
    actualSignature.length !== expectedSignature.length ||
    !timingSafeEqual(actualSignature, expectedSignature)
  ) {
    throw new Error("signature_mismatch");
  }

  const now = Math.floor(Date.now() / 1000);
  if (payload?.iss !== "bc/apps" || payload?.operation !== "current_customer") {
    throw new Error("token_type_mismatch");
  }
  const audienceMatches = Array.isArray(payload?.aud)
    ? payload.aud.includes(clientId)
    : payload?.aud === clientId;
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

function toRewardsResponse(data) {
  const customer = data?.customer ?? data;
  const referral = customer?.referral_code ?? {};
  const history = Array.isArray(customer?.history_items)
    ? customer.history_items
    : [];
  const knownStatuses = new Set(["approved", "redeemed", "pending", "rejected"]);
  const name = [customer?.first_name, customer?.last_name]
    .filter(Boolean)
    .join(" ");

  return {
    customer: {
      id: customer?.yotpo_customer_id ?? null,
      bigCommerceId:
        customer?.third_party_id ?? customer?.thirty_party_id ?? null,
      firstName: customer?.first_name ?? null,
      lastName: customer?.last_name ?? null,
      name: name || null,
      email: customer?.email ?? null,
      totalPurchases: customer?.total_purchases ?? 0,
      totalSpendCents: customer?.total_spend_cents ?? 0,
      perksRedeemed: customer?.perks_redeemed ?? 0,
    },
    points: {
      balance: customer?.points_balance ?? 0,
      earned: customer?.points_earned ?? 0,
      nextExpiry: customer?.next_points_expire_on ?? null,
      nextExpiryAmount: customer?.next_points_expire_amount ?? 0,
    },
    tier: customer?.vip_tier_name
      ? {
          name: customer.vip_tier_name,
          entryDate: customer.vip_tier_entry_date ?? null,
          expiresAt: customer.vip_tier_expiration ?? null,
        }
      : null,
    referral: referral?.code
      ? {
          code: referral.code,
          shares: referral.shares ?? 0,
          clicks: referral.total_clicks ?? 0,
          completedReferrals: referral.orders ?? 0,
        }
      : null,
    history: history
      .slice(-20)
      .reverse()
      .map((item) => {
        const status = typeof item?.status === "string" ? item.status : "";
        return {
          date: item?.completed_at || item?.created_at || item?.date || null,
          description: item?.action ?? "Rewards activity",
          actionName: item?.action_name ?? null,
          points: typeof item?.points === "number" ? item.points : 0,
          status: knownStatuses.has(status.toLowerCase()) ? status : null,
          redemptionOptionId: item?.redemption_option_id ?? null,
        };
      }),
  };
}

export async function OPTIONS(request) {
  const { allowed, origin } = allowedOrigin(request);
  if (!allowed) return new Response(null, { status: 403 });

  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, OPTIONS",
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
  const { allowed, origin } = allowedOrigin(request);
  if (!allowed) return json({ error: "Origin is not allowed" }, 403);

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || token.length > 8192) {
    return json({ error: "A valid BigCommerce customer token is required" }, 401, origin);
  }

  let email;
  try {
    email = verifyCurrentCustomerToken(token);
  } catch (error) {
    if (error.message === "BigCommerce authentication is not configured") {
      console.error(error.message);
      return json({ error: "BigCommerce authentication is not configured" }, 500, origin);
    }
    console.warn("BigCommerce customer token verification failed:", error.message);
    return json(
      {
        error: "BigCommerce customer token verification failed",
        code: error.message,
      },
      401,
      origin,
    );
  }

  const baseUrl = process.env.YOTPO_BASE_URL?.replace(/\/$/, "");
  const guid = process.env.YOTPO_GUID;
  const apiKey = process.env.YOTPO_API_KEY;

  if (!baseUrl || !guid || !apiKey) {
    console.error("Yotpo environment variables are not fully configured.");
    return json({ error: "Yotpo integration is not configured" }, 500, origin);
  }

  const params = new URLSearchParams({
    customer_email: email,
    with_history: "true",
    with_referral_code: "true",
  });

  try {
    const response = await fetch(
      `${baseUrl}/api/v2/customers?${params.toString()}`,
      {
        method: "GET",
        headers: {
          "X-GUID": guid,
          "X-API-KEY": apiKey,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        cache: "no-store",
      },
    );

    const body = await response.text();
    try {
      const data = JSON.parse(body);
      return json(
        response.ok ? toRewardsResponse(data) : data,
        response.status,
        origin,
      );
    } catch {
      console.error("Yotpo returned a non-JSON response.");
      return json(
        { error: "Yotpo returned an unexpected response" },
        response.ok ? 502 : response.status,
        origin,
      );
    }
  } catch (error) {
    console.error("Yotpo API request failed:", error);
    return json({ error: "Unable to retrieve customer rewards" }, 502, origin);
  }
}
