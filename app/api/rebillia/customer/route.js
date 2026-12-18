import { json, preflight, requireStoreCustomer } from "@/lib/server";
import {
  collectRebilliaCustomers,
  findRebilliaCustomer,
  listRebilliaCredits,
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
  const apiKey = auth.credentials.rebilliaApiKey;
  if (!apiKey) return json({ error: "Rebillia is not configured for this store" }, 503, auth.origin);
  try {
    const { response, customer } = await findRebilliaCustomer(apiKey, auth.email);
    if (!response.ok) return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
    if (!customer) return json({ error: "Rebillia customer not found" }, 404, auth.origin);

    const currency = await resolveRebilliaCurrency(apiKey).catch(() => ({
      ok: false,
      currencyCode: "AUD",
      currencySymbol: "$",
    }));
    const credits = await listRebilliaCredits(
      apiKey,
      customer.id,
      currency.ok ? currency : { currencyCode: "AUD", currencySymbol: "$" },
    ).catch(() => ({ ok: false }));

    return json({
      customer: publicCustomer(customer),
      storeCredit: credits.ok
        ? {
            totalCents: credits.totalCents,
            amountFormatted: credits.amountFormatted,
            currencyCode: credits.currencyCode,
            currencySymbol: credits.currencySymbol,
            count: credits.count,
            credits: credits.credits,
          }
        : null,
    }, 200, auth.origin);
  } catch (error) {
    console.error("Rebillia customer lookup failed:", error.message);
    return json({ error: "Unable to retrieve Rebillia customer" }, 502, auth.origin);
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
  const updates = Object.fromEntries(EDITABLE_FIELDS.filter((field) => Object.hasOwn(input, field)).map((field) => [field, input[field]]));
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
