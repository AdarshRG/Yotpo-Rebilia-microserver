import { extractYotpoOptions, formatCents, normalizeYotpoOption } from "./rewards-shared.js";

export { extractYotpoOptions, formatCents, normalizeYotpoOption };

function yotpoBaseUrl() {
  return (process.env.YOTPO_BASE_URL || "https://loyalty.yotpo.com").replace(/\/$/, "");
}

function rebilliaBaseUrl() {
  const raw = (process.env.REBILLIA_BASE_URL || "https://api.rebillia.com").replace(/\/$/, "");
  return raw.endsWith("/v1") ? raw.slice(0, -3) : raw;
}

/** Perform an authenticated Yotpo Loyalty v2 API request and parse JSON safely. */
export async function yotpoRequest(yotpoGuid, yotpoApiKey, path, options = {}) {
  const response = await fetch(`${yotpoBaseUrl()}${path}`, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(15000),
    headers: {
      "X-GUID": yotpoGuid,
      "X-API-KEY": yotpoApiKey,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
  const text = await response.text();
  let data = null;
  let parseError = false;
  if (text) {
    try { data = JSON.parse(text); } catch { parseError = true; }
  }
  return { response, data, parseError, text };
}

/** Perform an authenticated Rebillia Public API request and parse JSON safely. */
export async function rebilliaRequest(apiKey, path, options = {}) {
  const response = await fetch(`${rebilliaBaseUrl()}${path}`, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(15000),
    headers: {
      "X-AUTH-TOKEN": apiKey,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    cache: "no-store",
  });
  const text = await response.text();
  let data = null;
  let parseError = false;
  if (text) {
    try { data = JSON.parse(text); } catch { parseError = true; }
  }
  return { response, data, parseError, text };
}

/** Redeem a Yotpo option for a customer, retrying once on HTTP 423 customer lock. */
export async function redeemYotpoPoints(yotpoGuid, yotpoApiKey, { customerEmail, redemptionOptionId }) {
  const payload = JSON.stringify({
    customer_email: customerEmail,
    redemption_option_id: redemptionOptionId,
  });
  let result = await yotpoRequest(yotpoGuid, yotpoApiKey, "/api/v2/redemptions", {
    method: "POST",
    body: payload,
  });
  if (result.response.status === 423) {
    await new Promise((resolve) => setTimeout(resolve, 650));
    result = await yotpoRequest(yotpoGuid, yotpoApiKey, "/api/v2/redemptions", {
      method: "POST",
      body: payload,
    });
  }
  const redemption = result.data?.redemption ?? result.data;
  const redemptionId = redemption?.id
    ?? redemption?.redemption_id
    ?? redemption?.point_redemption_id
    ?? result.data?.redemption_id
    ?? null;
  return {
    ...result,
    redemptionId: redemptionId != null ? String(redemptionId) : null,
  };
}

/** Recursively extract Rebillia customer records from list or single responses. */
export function collectRebilliaCustomers(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectRebilliaCustomers(item, found);
  } else if (value && typeof value === "object") {
    if (typeof value.email === "string" && (value.id != null || value.customerId != null)) {
      found.push(value);
    } else {
      for (const child of Object.values(value)) collectRebilliaCustomers(child, found);
    }
  }
  return found;
}

/** Find an existing Rebillia customer record matching an exact verified email. */
export async function findRebilliaCustomer(apiKey, email) {
  const params = new URLSearchParams({ query: email });
  const { response, data, parseError } = await rebilliaRequest(apiKey, `/v1/customers?${params}`);
  if (!response.ok || parseError) return { response, data, parseError, customer: null };
  const targetEmail = email.trim().toLowerCase();
  const customer = collectRebilliaCustomers(data).find(
    (entry) => entry.email.trim().toLowerCase() === targetEmail && entry.id != null,
  ) ?? null;
  return { response, data, parseError, customer };
}

/** Ensure a Rebillia customer exists for the verified email, creating one if absent. */
export async function ensureRebilliaCustomer(apiKey, email, nameHints = {}) {
  const lookup = await findRebilliaCustomer(apiKey, email);
  if (!lookup.response.ok || lookup.parseError) return { ...lookup, created: false };
  if (lookup.customer) return { ...lookup, created: false };

  const localPart = email.split("@")[0]?.replace(/[._-]+/g, " ").trim() || "Store";
  const firstName = String(nameHints.firstName || localPart.split(/\s+/)[0] || "Store").trim().slice(0, 45);
  const lastName = String(nameHints.lastName || localPart.split(/\s+/).slice(1).join(" ") || "Customer").trim().slice(0, 45);
  const created = await rebilliaRequest(apiKey, "/v1/customers", {
    method: "POST",
    body: JSON.stringify({ firstName, lastName, email }),
  });
  if (!created.response.ok || created.parseError || created.data?.id == null) {
    return { response: created.response, data: created.data, parseError: created.parseError, customer: null, created: false };
  }
  return { response: created.response, data: created.data, parseError: false, customer: created.data, created: true };
}

/** Resolve the active company currency for Rebillia charges/credits (default currency, falling back to AUD or first). */
export async function resolveRebilliaCurrency(apiKey) {
  const defaultRes = await rebilliaRequest(apiKey, "/v1/currencies/default");
  if (defaultRes.response.ok && !defaultRes.parseError && defaultRes.data?.id != null) {
    const cur = defaultRes.data.currency ?? defaultRes.data;
    return {
      ok: true,
      companyCurrencyId: Number(defaultRes.data.id),
      currencyCode: String(cur?.iso3 || cur?.code || cur?.currencyCode || "USD").toUpperCase(),
      currencySymbol: typeof cur?.symbol === "string" && cur.symbol ? cur.symbol : "$",
    };
  }

  const listRes = await rebilliaRequest(apiKey, "/v1/currencies");
  if (!listRes.response.ok || listRes.parseError) {
    return { ok: false, status: listRes.response.status, error: "Unable to read Rebillia currencies" };
  }
  const nodes = [];
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      if (value.id != null && (value.currency || value.iso3 || value.code)) nodes.push(value);
      for (const child of Object.values(value)) walk(child);
    }
  };
  walk(listRes.data);
  const preferred = nodes.find((item) => item.isDefault)
    || nodes.find((item) => String((item.currency ?? item).iso3 ?? (item.currency ?? item).code ?? "").toUpperCase() === "AUD")
    || nodes[0];
  if (!preferred) {
    return { ok: false, status: 502, error: "No company currency is configured in Rebillia" };
  }
  const cur = preferred.currency ?? preferred;
  return {
    ok: true,
    companyCurrencyId: Number(preferred.id),
    currencyCode: String(cur?.iso3 || cur?.code || cur?.currencyCode || "USD").toUpperCase(),
    currencySymbol: typeof cur?.symbol === "string" && cur.symbol ? cur.symbol : "$",
  };
}

/** List unassigned Rebillia store credits (`charges_credits` with `type=credit` and `status=unassigned`). */
export async function listRebilliaCredits(apiKey, customerId, fallbackCurrency = { currencyCode: "AUD", currencySymbol: "$" }) {
  const params = new URLSearchParams({
    status: "unassigned",
    type: "credit",
    itemPerPage: "100",
  });
  const { response, data, parseError } = await rebilliaRequest(
    apiKey,
    `/v1/customers/${encodeURIComponent(customerId)}/charges_credits?${params}`,
  );
  if (!response.ok || parseError) {
    return { ok: false, status: response.status, totalCents: 0, count: 0, credits: [] };
  }
  const rawList = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : []);
  const unassigned = rawList.filter((item) => {
    if (!item || typeof item !== "object") return false;
    if (item.type && String(item.type).toLowerCase() !== "credit") return false;
    if (item.status && String(item.status).toLowerCase() !== "unassigned") return false;
    return true;
  });

  let totalCents = 0;
  const credits = unassigned.map((item) => {
    // Rebillia POST /charges_credits takes cents, whereas GET /charges_credits returns decimal dollar strings (e.g. "5.0000").
    const rawDollars = Number(item.total ?? item.amount ?? 0);
    const amountCents = Number.isFinite(rawDollars) ? Math.max(0, Math.round(rawDollars * 100)) : 0;
    totalCents += amountCents;
    const itemCur = item.companyCurrency?.currency ?? {};
    const code = String(itemCur.iso3 || itemCur.code || fallbackCurrency.currencyCode || "AUD").toUpperCase();
    const symbol = typeof itemCur.symbol === "string" && itemCur.symbol
      ? itemCur.symbol
      : (fallbackCurrency.currencySymbol || "$");
    return {
      id: item.id ?? null,
      amountCents,
      amountFormatted: formatCents(amountCents, symbol),
      currencyCode: code,
      description: item.description || "Store credit",
      createdAt: item.createdAt || null,
    };
  });

  const firstSymbol = unassigned[0]?.companyCurrency?.currency?.symbol || fallbackCurrency.currencySymbol || "$";
  const firstCode = String(unassigned[0]?.companyCurrency?.currency?.iso3 || fallbackCurrency.currencyCode || "AUD").toUpperCase();
  return {
    ok: true,
    totalCents,
    amountFormatted: formatCents(totalCents, firstSymbol),
    currencyCode: firstCode,
    currencySymbol: firstSymbol,
    count: credits.length,
    credits,
  };
}

/** Create an unassigned credit on a Rebillia customer via POST /v1/customers/:id/charges_credits. */
export async function createRebilliaCredit(apiKey, customerId, { amountCents, companyCurrencyId, description }) {
  return rebilliaRequest(apiKey, `/v1/customers/${encodeURIComponent(customerId)}/charges_credits`, {
    method: "POST",
    body: JSON.stringify({
      amount: amountCents,
      description: String(description || "Yotpo loyalty points credit").slice(0, 200),
      type: "credit",
      companyCurrencyId,
      category: "digital",
      qty: 1,
      isFreeShipping: false,
      taxable: false,
    }),
  });
}
