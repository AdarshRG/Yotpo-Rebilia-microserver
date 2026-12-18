import { adminDb, json, preflight, requireStoreCustomer } from "@/lib/server";
import {
  createRebilliaCredit,
  ensureRebilliaCustomer,
  extractYotpoOptions,
  formatCents,
  redeemYotpoPoints,
  resolveRebilliaCurrency,
  yotpoRequest,
} from "@/lib/providers";

export async function OPTIONS(request) {
  return preflight(request, "GET, POST, OPTIONS");
}

// The tenant and customer email are both derived from the signed BigCommerce
// Current Customer token. A browser cannot select another store by changing a query parameter.
export async function GET(request) {
  const auth = await requireStoreCustomer(request);
  if (auth.error) return auth.error;
  const { yotpoGuid, yotpoApiKey } = auth.credentials;
  if (!yotpoGuid || !yotpoApiKey) return json({ error: "Yotpo is not configured for this store" }, 503, auth.origin);
  const params = new URLSearchParams({ customer_email: auth.email });
  try {
    const { response, data, parseError } = await yotpoRequest(yotpoGuid, yotpoApiKey, `/api/v2/redemption_options?${params}`);
    if (parseError) return json({ error: "Yotpo returned an unexpected response" }, 502, auth.origin);
    if (!response.ok) return json({ error: "Unable to retrieve eligible Yotpo rewards" }, response.status, auth.origin);
    return json(data, 200, auth.origin);
  } catch (error) {
    console.error("Yotpo redemption options request failed:", error.message);
    return json({ error: "Unable to retrieve eligible Yotpo rewards" }, 502, auth.origin);
  }
}

function errorMessageFromPayload(data, fallback) {
  if (!data || typeof data !== "object") return fallback;
  return data.error?.message || data.error || data.message || fallback;
}

export async function POST(request) {
  const auth = await requireStoreCustomer(request);
  if (auth.error) return auth.error;

  const { yotpoGuid, yotpoApiKey, rebilliaApiKey } = auth.credentials;
  if (!yotpoGuid || !yotpoApiKey) {
    return json({ error: "Yotpo is not configured for this store" }, 503, auth.origin);
  }
  if (!rebilliaApiKey) {
    return json({ error: "Rebillia is not configured for this store" }, 503, auth.origin);
  }

  const idempotencyKey = request.headers.get("idempotency-key")?.trim() || "";
  if (!idempotencyKey || idempotencyKey.length > 128) {
    return json({ error: "A valid Idempotency-Key header is required", code: "IDEMPOTENCY_KEY_REQUIRED" }, 400, auth.origin);
  }

  let input;
  try { input = await request.json(); } catch { return json({ error: "Request body must be valid JSON" }, 400, auth.origin); }
  const redemptionOptionId = Number(input?.redemptionOptionId);
  if (!Number.isSafeInteger(redemptionOptionId) || redemptionOptionId <= 0) {
    return json({ error: "A valid positive redemptionOptionId is required" }, 400, auth.origin);
  }

  const db = adminDb();
  const storeHash = auth.store.store_hash;
  const customerEmail = auth.email.trim().toLowerCase();

  const { data: existingTransfer, error: lookupError } = await db
    .from("reward_transfers")
    .select("*")
    .eq("store_hash", storeHash)
    .eq("customer_email", customerEmail)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (lookupError) {
    console.error("Reward transfer lookup failed:", lookupError.message);
    return json({
      error: "Transfer audit storage is unavailable. Run the reward_transfers SQL migration before redeeming points.",
      code: "TRANSFER_STORAGE_UNAVAILABLE",
    }, 503, auth.origin);
  }

  if (existingTransfer) {
    if (existingTransfer.status === "complete" && existingTransfer.result_json) {
      return json(existingTransfer.result_json, 200, auth.origin);
    }
    if (existingTransfer.status === "processing") {
      return json({
        error: "This redemption request is already being processed.",
        code: "REDEMPTION_IN_PROGRESS",
      }, 409, auth.origin);
    }
    if (existingTransfer.status === "yotpo_redeemed" || existingTransfer.status === "recovery_required") {
      return json({
        error: "Yotpo points were already spent for this attempt, but Rebillia credit confirmation needs manual review.",
        code: "YOTPO_REDEEMED_RECOVERY_REQUIRED",
        transferId: existingTransfer.id,
        yotpoRedemptionId: existingTransfer.yotpo_redemption_id,
      }, 409, auth.origin);
    }
    return json({
      error: existingTransfer.error_message || "The previous redemption attempt failed before spending points. Retry with a new request.",
      code: "PREVIOUS_ATTEMPT_FAILED",
    }, 409, auth.origin);
  }

  // Pre-flight all Yotpo and Rebillia prerequisites before deducting points.
  let optionsRes;
  let yotpoCustomerRes;
  let currency;
  try {
    const emailParams = new URLSearchParams({ customer_email: auth.email });
    [optionsRes, yotpoCustomerRes, currency] = await Promise.all([
      yotpoRequest(yotpoGuid, yotpoApiKey, `/api/v2/redemption_options?${emailParams}`),
      yotpoRequest(yotpoGuid, yotpoApiKey, `/api/v2/customers?${emailParams}`),
      resolveRebilliaCurrency(rebilliaApiKey),
    ]);
  } catch (error) {
    console.error("Pre-flight provider check failed:", error.message);
    return json({ error: "Could not verify reward eligibility with Yotpo and Rebillia. No points were spent." }, 502, auth.origin);
  }

  if (optionsRes.parseError || !optionsRes.response.ok) {
    return json({ error: "Unable to verify eligible Yotpo rewards. No points were spent." }, 502, auth.origin);
  }
  const eligibleOptions = extractYotpoOptions(optionsRes.data);
  const option = eligibleOptions.find((item) => item.id === redemptionOptionId);
  if (!option) {
    return json({ error: "This reward option is not eligible for Rebillia store credit redemption." }, 400, auth.origin);
  }

  const yotpoCustomer = yotpoCustomerRes.response.ok && !yotpoCustomerRes.parseError
    ? (yotpoCustomerRes.data?.customer ?? yotpoCustomerRes.data)
    : null;
  const pointsBalance = typeof yotpoCustomer?.points_balance === "number" ? yotpoCustomer.points_balance : null;
  if (pointsBalance !== null && option.pointsCost > 0 && pointsBalance < option.pointsCost) {
    return json({
      error: `You need ${option.pointsCost.toLocaleString()} points for this reward (available: ${pointsBalance.toLocaleString()}).`,
      code: "INSUFFICIENT_POINTS",
    }, 422, auth.origin);
  }

  if (!currency?.ok || !currency.companyCurrencyId) {
    return json({ error: currency?.error || "Rebillia store currency is not configured. No points were spent." }, 502, auth.origin);
  }

  let rebilliaLookup;
  try {
    rebilliaLookup = await ensureRebilliaCustomer(rebilliaApiKey, auth.email, {
      firstName: yotpoCustomer?.first_name,
      lastName: yotpoCustomer?.last_name,
    });
  } catch (error) {
    console.error("Rebillia customer pre-flight failed:", error.message);
    return json({ error: "Unable to verify your Rebillia customer profile. No points were spent." }, 502, auth.origin);
  }
  if (!rebilliaLookup.customer?.id) {
    return json({
      error: "No matching Rebillia customer profile could be found or created for this email. No points were spent.",
      code: "REBILLIA_CUSTOMER_UNAVAILABLE",
    }, 502, auth.origin);
  }

  const rebilliaCustomerId = String(rebilliaLookup.customer.id);

  // Record an in-flight audit/idempotency row before spending Yotpo points.
  const { data: transfer, error: insertError } = await db
    .from("reward_transfers")
    .insert({
      store_hash: storeHash,
      customer_email: customerEmail,
      idempotency_key: idempotencyKey,
      redemption_option_id: redemptionOptionId,
      status: "processing",
      amount_cents: option.amountCents,
      rebillia_customer_id: rebilliaCustomerId,
    })
    .select("*")
    .single();

  if (insertError) {
    if (insertError.code === "23505") {
      return json({ error: "This redemption request is already being processed.", code: "REDEMPTION_IN_PROGRESS" }, 409, auth.origin);
    }
    console.error("Could not create reward transfer record:", insertError.message);
    return json({ error: "Could not initialize reward transfer. No points were spent." }, 503, auth.origin);
  }

  // Step 1: Spend points in Yotpo.
  let yotpoRedeem;
  try {
    yotpoRedeem = await redeemYotpoPoints(yotpoGuid, yotpoApiKey, {
      customerEmail: auth.email,
      redemptionOptionId,
    });
  } catch (error) {
    console.error("Yotpo redemption network error:", error.message);
    await db.from("reward_transfers").update({
      status: "failed",
      error_message: "Network failure while redeeming Yotpo points",
    }).eq("id", transfer.id);
    return json({ error: "Could not reach Yotpo to redeem points. No points were spent.", code: "YOTPO_REDEMPTION_FAILED" }, 502, auth.origin);
  }

  if (yotpoRedeem.parseError || !yotpoRedeem.response.ok) {
    const upstreamMsg = errorMessageFromPayload(yotpoRedeem.data, "Yotpo rejected the redemption request.");
    const status = yotpoRedeem.response.status === 422 || yotpoRedeem.response.status === 400
      ? yotpoRedeem.response.status
      : 502;
    await db.from("reward_transfers").update({
      status: "failed",
      error_message: upstreamMsg.slice(0, 500),
    }).eq("id", transfer.id);
    return json({ error: `${upstreamMsg} No points were spent.`, code: "YOTPO_REDEMPTION_FAILED" }, status, auth.origin);
  }

  // Persist that Yotpo points have now been spent before calling Rebillia.
  await db.from("reward_transfers").update({
    status: "yotpo_redeemed",
    yotpo_redemption_id: yotpoRedeem.redemptionId,
  }).eq("id", transfer.id);

  // Step 2: Credit the dollar amount (in cents) to Rebillia via charges_credits.
  const creditDescription = `Yotpo reward: ${option.name} (${option.pointsCost} pts${yotpoRedeem.redemptionId ? `, Yotpo #${yotpoRedeem.redemptionId}` : ""})`;
  let creditRes;
  try {
    creditRes = await createRebilliaCredit(rebilliaApiKey, rebilliaCustomerId, {
      amountCents: option.amountCents,
      companyCurrencyId: currency.companyCurrencyId,
      description: creditDescription,
    });
  } catch (error) {
    console.error("Rebillia credit creation network failure:", error.message);
    await db.from("reward_transfers").update({
      status: "recovery_required",
      error_message: `Rebillia credit outcome unknown after Yotpo deduction: ${error.message}`.slice(0, 500),
    }).eq("id", transfer.id);
    return json({
      error: "Your Yotpo points were redeemed, but Rebillia did not confirm the store credit. Please contact support with your transfer ID.",
      code: "YOTPO_REDEEMED_REBILLIA_OUTCOME_UNKNOWN",
      transferId: transfer.id,
      yotpoRedemptionId: yotpoRedeem.redemptionId,
    }, 502, auth.origin);
  }

  if (creditRes.parseError || !creditRes.response.ok) {
    const reason = errorMessageFromPayload(creditRes.data, `Rebillia returned status ${creditRes.response.status}`);
    const code = creditRes.parseError ? "YOTPO_REDEEMED_REBILLIA_OUTCOME_UNKNOWN" : "YOTPO_REDEEMED_REBILLIA_CREDIT_FAILED";
    await db.from("reward_transfers").update({
      status: "recovery_required",
      error_message: `Rebillia credit failed (${creditRes.response.status}): ${reason}`.slice(0, 500),
    }).eq("id", transfer.id);
    return json({
      error: "Your Yotpo points were redeemed, but applying the store credit in Rebillia failed. Please contact the store to complete the credit.",
      code,
      transferId: transfer.id,
      yotpoRedemptionId: yotpoRedeem.redemptionId,
    }, 502, auth.origin);
  }

  const rebilliaCreditId = creditRes.data?.id != null ? String(creditRes.data.id) : null;
  const amountFormatted = formatCents(option.amountCents, currency.currencySymbol);
  const resultPayload = {
    success: true,
    transferId: transfer.id,
    reward: {
      redemptionOptionId,
      name: option.name,
      discountType: option.discountType,
      pointsSpent: option.pointsCost,
      yotpoRedemptionId: yotpoRedeem.redemptionId,
    },
    credit: {
      id: rebilliaCreditId,
      rebilliaCustomerId,
      amountCents: option.amountCents,
      amountDollars: (option.amountCents / 100).toFixed(2),
      amountAud: currency.currencyCode === "AUD" ? (option.amountCents / 100).toFixed(2) : null,
      amountFormatted,
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
      status: creditRes.data?.status ?? "unassigned",
    },
  };

  await db.from("reward_transfers").update({
    status: "complete",
    rebillia_credit_id: rebilliaCreditId,
    result_json: resultPayload,
  }).eq("id", transfer.id);

  return json(resultPayload, 200, auth.origin);
}
