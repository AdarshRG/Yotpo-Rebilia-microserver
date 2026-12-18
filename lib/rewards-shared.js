const SUPPORTED_DISCOUNT_TYPES = new Set(["custom_reward", "fixed_amount"]);

function positiveInt(value) {
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function dollarsToCents(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  const cents = Math.round(num * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

/** Normalize a Yotpo reward option (`custom_reward` or `fixed_amount`) into points cost and dollar cents. */
export function normalizeYotpoOption(option) {
  if (!option || typeof option !== "object") return null;
  const id = positiveInt(option.id ?? option.redemption_option_id);
  const discountType = String(option.discount_type ?? option.discountType ?? "").toLowerCase();
  if (!id || !SUPPORTED_DISCOUNT_TYPES.has(discountType)) return null;

  // Yotpo stores `discount_value_cents` for `custom_reward` (while `discount_amount_cents` is 0),
  // and `discount_amount_cents` for `fixed_amount` (while `discount_value_cents` is null).
  const amountCents = positiveInt(option.discount_value_cents)
    ?? positiveInt(option.discount_amount_cents)
    ?? positiveInt(option.discount_rate_cents)
    ?? dollarsToCents(option.discount_amount);

  if (!amountCents) return null;

  const pointsRaw = Number(option.amount ?? option.points ?? option.points_cost ?? 0);
  const pointsCost = Number.isFinite(pointsRaw) && pointsRaw > 0 ? Math.round(pointsRaw) : 0;

  return {
    id,
    discountType,
    name: option.name || option.unrendered_name || option.title || "Yotpo reward",
    description: option.description || option.unrendered_description || "",
    costText: option.cost_text || "",
    pointsCost,
    amountCents,
    raw: option,
  };
}

/** Walk a Yotpo redemption options payload and return normalized unique reward cards sorted by points. */
export function extractYotpoOptions(payload) {
  const byId = new Map();
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    const normalized = normalizeYotpoOption(value);
    if (normalized && !byId.has(normalized.id)) {
      byId.set(normalized.id, normalized);
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(payload);
  return [...byId.values()].sort((a, b) => a.pointsCost - b.pointsCost || a.amountCents - b.amountCents);
}

/** Format an integer amount in cents with a currency symbol. */
export function formatCents(amountCents, currencySymbol = "$") {
  const safe = Number.isFinite(Number(amountCents)) ? Number(amountCents) : 0;
  return `${currencySymbol}${(safe / 100).toFixed(2)}`;
}
