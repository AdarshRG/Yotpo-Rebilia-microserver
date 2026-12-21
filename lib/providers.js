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

function dollarsToCentsSafe(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.round(num * 100)) : 0;
}

/** Read a Rebillia customer's store credit balance and movement ledger (`GET /store-credit` + `/store-credit/entries`). */
export async function getRebilliaStoreCredit(apiKey, customerId, fallbackCurrency = { currencyCode: "AUD", currencySymbol: "$" }) {
  const encodedId = encodeURIComponent(customerId);
  const [balanceRes, entriesRes] = await Promise.all([
    rebilliaRequest(apiKey, `/v1/customers/${encodedId}/store-credit`),
    rebilliaRequest(apiKey, `/v1/customers/${encodedId}/store-credit/entries`),
  ]);
  if (!balanceRes.response.ok || balanceRes.parseError) {
    return {
      ok: false,
      status: balanceRes.response.status,
      balanceCents: 0,
      totalCents: 0,
      count: 0,
      entries: [],
      credits: [],
    };
  }

  const symbol = fallbackCurrency.currencySymbol || "$";
  const code = String(fallbackCurrency.currencyCode || "AUD").toUpperCase();
  const balanceCents = dollarsToCentsSafe(balanceRes.data?.storeCredit ?? 0);
  const autoUse = Boolean(balanceRes.data?.storeCreditAutoUse);

  const rawEntries = entriesRes.response.ok && !entriesRes.parseError
    ? (Array.isArray(entriesRes.data) ? entriesRes.data : (Array.isArray(entriesRes.data?.data) ? entriesRes.data.data : []))
    : [];
  const totalItems = entriesRes.response.ok && !entriesRes.parseError && typeof entriesRes.data?.totalItems === "number"
    ? entriesRes.data.totalItems
    : rawEntries.length;

  const entries = rawEntries
    .filter((item) => item && typeof item === "object")
    .map((item) => {
      const direction = String(item.direction || "credit").toLowerCase() === "debit" ? "debit" : "credit";
      const amountCents = dollarsToCentsSafe(item.amount ?? 0);
      const balanceAfterCents = item.balanceAfter != null ? dollarsToCentsSafe(item.balanceAfter) : null;
      return {
        id: item.id ?? null,
        direction,
        amountCents,
        amountFormatted: formatCents(amountCents, symbol),
        balanceAfterCents,
        balanceAfterFormatted: balanceAfterCents != null ? formatCents(balanceAfterCents, symbol) : null,
        currencyCode: code,
        reason: item.reason || (direction === "debit" ? "Store credit applied" : "Store credit added"),
        description: item.reason || (direction === "debit" ? "Store credit applied" : "Store credit added"),
        source: item.source || null,
        invoiceId: item.invoiceId ?? null,
        createdAt: item.createdAt || null,
      };
    });

  return {
    ok: true,
    balanceCents,
    totalCents: balanceCents,
    amountFormatted: formatCents(balanceCents, symbol),
    autoUse,
    currencyCode: code,
    currencySymbol: symbol,
    count: totalItems,
    entries,
    credits: entries,
  };
}

/** Add credit (in dollars, up to 4 decimals) to a Rebillia customer via POST /v1/customers/:id/store-credit/entries. */
export async function addRebilliaStoreCredit(apiKey, customerId, { amountCents, reason, idempotencyKey }) {
  const amountDollars = Number((Math.max(0, Math.round(Number(amountCents || 0))) / 100).toFixed(2));
  return rebilliaRequest(apiKey, `/v1/customers/${encodeURIComponent(customerId)}/store-credit/entries`, {
    method: "POST",
    body: JSON.stringify({
      amount: amountDollars,
      direction: "credit",
      reason: String(reason || "Yotpo loyalty points credit").slice(0, 200),
      ...(idempotencyKey ? { idempotencyKey: String(idempotencyKey).slice(0, 128) } : {}),
    }),
  });
}
