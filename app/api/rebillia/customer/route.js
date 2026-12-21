import { json, preflight, requireStoreCustomer, resolveCreditTarget } from "@/lib/server";
import { getBigCommerceCustomerCredit, getBigCommerceStoreCurrency } from "@/lib/bigcommerce";
import {
  collectRebilliaCustomers,
  findRebilliaCustomer,
  formatCents,
  getRebilliaStoreCredit,
  rebilliaRequest,
  resolveRebilliaCurrency,
} from "@/lib/providers";

const EDITABLE_FIELDS = ["firstName", "lastName", "businessName", "locale", "phoneNum", "phoneExt", "preferredCurrency", "taxExempt"];

export async function OPTIONS(request) {
  return preflight(request, "GET, PUT, OPTIONS");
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

export async function GET(request) {
  const auth = await requireStoreCustomer(request);
  if (auth.error) return auth.error;
  const { rebilliaApiKey, bigCommerceAccessToken } = auth.credentials;
  const creditTarget = resolveCreditTarget(auth.credentials);
  if (!rebilliaApiKey && !bigCommerceAccessToken) {
    return json({ error: "Store credit provider is not configured for this store" }, 503, auth.origin);
  }
  try {
    let currency = { currencyCode: "AUD", currencySymbol: "$" };
    if (bigCommerceAccessToken) {
      const bcCurrency = await getBigCommerceStoreCurrency(auth.store.store_hash, bigCommerceAccessToken);
      if (bcCurrency) currency = bcCurrency;
    }

    let rebilliaCurrency = null;
    if (rebilliaApiKey) {
      const resolved = await resolveRebilliaCurrency(rebilliaApiKey).catch(() => ({ ok: false }));
      if (resolved?.ok) {
        rebilliaCurrency = resolved;
        if (currency.currencyCode === "AUD" && currency.currencySymbol === "$" && resolved.currencySymbol) {
          currency = { currencyCode: resolved.currencyCode, currencySymbol: resolved.currencySymbol };
        }
      }
    }

    let bigCommerceCredit = null;
    let bigCommerceError = null;
    if (bigCommerceAccessToken) {
      const bc = await getBigCommerceCustomerCredit(auth.store.store_hash, bigCommerceAccessToken, {
        customerId: auth.customerId,
        email: auth.email,
      }).catch(() => ({ ok: false, status: 502, error: "Could not read BigCommerce store credit" }));
      if (bc.ok) {
        bigCommerceCredit = {
          customerId: bc.customer.id,
          balanceCents: bc.balanceCents,
          amountFormatted: formatCents(bc.balanceCents, currency.currencySymbol),
          currencyCode: currency.currencyCode,
          currencySymbol: currency.currencySymbol,
        };
      } else {
        bigCommerceError = bc.error || "Unable to read BigCommerce store credit";
      }
    }

    let customer = null;
    let storeCredit = null;
    if (rebilliaApiKey) {
      const rebilliaLookup = await findRebilliaCustomer(rebilliaApiKey, auth.email).catch(() => ({
        response: { ok: false },
        customer: null,
      }));
      if (rebilliaLookup.response?.ok && rebilliaLookup.customer) {
        customer = rebilliaLookup.customer;
        const credits = await getRebilliaStoreCredit(
          rebilliaApiKey,
          customer.id,
          rebilliaCurrency ?? currency,
        ).catch(() => ({ ok: false }));
        if (credits.ok) {
          storeCredit = {
            totalCents: credits.totalCents,
            balanceCents: credits.balanceCents,
            amountFormatted: credits.amountFormatted,
            autoUse: credits.autoUse,
            currencyCode: credits.currencyCode,
            currencySymbol: credits.currencySymbol,
            count: credits.count,
            entries: credits.entries,
            credits: credits.credits,
          };
        }
      } else if (creditTarget === "rebillia") {
        if (!rebilliaLookup.response?.ok) return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
        return json({ error: "Rebillia customer not found" }, 404, auth.origin);
      }
    }

    if (creditTarget === "bigcommerce" && !bigCommerceCredit) {
      return json({ error: bigCommerceError || "Unable to read BigCommerce store credit" }, 502, auth.origin);
    }

    return json({
      creditTarget,
      bigCommerceCredit,
      customer: customer ? publicCustomer(customer) : null,
      storeCredit,
    }, 200, auth.origin);
  } catch (error) {
    console.error("Customer store credit lookup failed:", error.message);
    return json({ error: "Unable to retrieve customer store credit" }, 502, auth.origin);
  }
}

export async function PUT(request) {
  const auth = await requireStoreCustomer(request);
  if (auth.error) return auth.error;
  const apiKey = auth.credentials.rebilliaApiKey;
  if (!apiKey) return json({ error: "Rebillia is not configured for this store" }, 503, auth.origin);
  let input;
  try { input = await request.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400, auth.origin); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Request body must be a JSON object" }, 400, auth.origin);
  const updates = {};
  for (const field of EDITABLE_FIELDS) {
    if (!Object.hasOwn(input, field)) continue;
    const raw = input[field];
    if (field === "taxExempt") {
      if (typeof raw !== "boolean") return json({ error: "taxExempt must be true or false" }, 400, auth.origin);
      updates[field] = raw;
    } else {
      if (typeof raw !== "string" || raw.trim().length > 100) {
        return json({ error: `${field} must be text (max 100 characters)` }, 400, auth.origin);
      }
      updates[field] = raw.trim();
    }
  }
  if (!Object.keys(updates).length) return json({ error: `Provide at least one field: ${EDITABLE_FIELDS.join(", ")}` }, 400, auth.origin);
  try {
    const { response: lookupResponse, customer } = await findRebilliaCustomer(apiKey, auth.email);
    if (!lookupResponse.ok) return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
    if (!customer) return json({ error: "Rebillia customer not found" }, 404, auth.origin);
    const id = customer.id ?? customer.customerId;
    if (id == null) return json({ error: "Rebillia customer record has no ID" }, 502, auth.origin);
    const { response, data } = await rebilliaRequest(apiKey, `/v1/customers/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(updates) });
    if (!response.ok) return json({ error: "Unable to update Rebillia customer" }, 502, auth.origin);
    const updated = collectRebilliaCustomers(data)[0] ?? customer;
    return json({ customer: publicCustomer({ ...customer, ...updated, ...updates }) }, 200, auth.origin);
  } catch (error) {
    console.error("Rebillia customer update failed:", error.message);
    return json({ error: "Unable to update Rebillia customer" }, 502, auth.origin);
  }
}
