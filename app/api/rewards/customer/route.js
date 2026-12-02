const json = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const email = searchParams.get("email")?.trim();

  if (!email) {
    return json({ error: "Customer email is required" }, 400);
  }

  const baseUrl = process.env.YOTPO_BASE_URL?.replace(/\/$/, "");
  const guid = process.env.YOTPO_GUID;
  const apiKey = process.env.YOTPO_API_KEY;

  if (!baseUrl || !guid || !apiKey) {
    console.error("Yotpo environment variables are not fully configured.");
    return json({ error: "Yotpo integration is not configured" }, 500);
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
      return json(JSON.parse(body), response.status);
    } catch {
      console.error("Yotpo returned a non-JSON response.");
      return json(
        { error: "Yotpo returned an unexpected response" },
        response.ok ? 502 : response.status,
      );
    }
  } catch (error) {
    console.error("Yotpo API request failed:", error);
    return json({ error: "Unable to retrieve customer rewards" }, 502);
  }
}
