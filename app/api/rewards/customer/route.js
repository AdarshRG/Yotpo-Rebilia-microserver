import { json, preflight, requireStoreCustomer } from "@/lib/server";
import { yotpoRequest } from "@/lib/providers";

export async function OPTIONS(request) {
  return preflight(request);
}

function toRewardsResponse(data) {
  const customer = data?.customer ?? data;
  const referral = customer?.referral_code ?? {};
  const history = Array.isArray(customer?.history_items) ? customer.history_items : [];
  const knownStatuses = new Set(["approved", "redeemed", "pending", "rejected"]);
  const name = [customer?.first_name, customer?.last_name].filter(Boolean).join(" ");
  return {
    customer: {
      id: customer?.yotpo_customer_id ?? null,
      bigCommerceId: customer?.third_party_id ?? customer?.thirty_party_id ?? null,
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
    tier: customer?.vip_tier_name ? {
      name: customer.vip_tier_name,
      entryDate: customer.vip_tier_entry_date ?? null,
      expiresAt: customer.vip_tier_expiration ?? null,
    } : null,
    referral: referral?.code ? {
      code: referral.code,
      shares: referral.shares ?? 0,
      clicks: referral.total_clicks ?? 0,
      completedReferrals: referral.orders ?? 0,
    } : null,
    history: history.slice(-20).reverse().map((item) => {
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

export async function GET(request) {
  const auth = await requireStoreCustomer(request);
  if (auth.error) return auth.error;
  const { yotpoGuid, yotpoApiKey } = auth.credentials;
  if (!yotpoGuid || !yotpoApiKey) return json({ error: "Yotpo is not configured for this store" }, 503, auth.origin);
  const params = new URLSearchParams({ customer_email: auth.email, with_history: "true", with_referral_code: "true" });
  try {
    const { response, data, parseError } = await yotpoRequest(
      yotpoGuid,
      yotpoApiKey,
      `/api/v2/customers?${params}`,
    );
    if (parseError) return json({ error: "Yotpo returned an unexpected response" }, 502, auth.origin);
    if (!response.ok) {
      const upstreamStatus = response.status === 401 || response.status === 403 ? 502 : response.status;
      const msg = response.status === 401 || response.status === 403
        ? "Yotpo credentials were rejected for this store. Update Yotpo GUID and API key in the dashboard."
        : "Unable to retrieve customer rewards";
      return json({ error: msg }, upstreamStatus, auth.origin);
    }
    return json(toRewardsResponse(data), 200, auth.origin);
  } catch (error) {
    console.error("Yotpo customer request failed:", error.message);
    return json({ error: "Unable to retrieve customer rewards" }, 502, auth.origin);
  }
}
