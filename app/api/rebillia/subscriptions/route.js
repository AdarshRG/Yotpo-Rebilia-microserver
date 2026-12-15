import { timingSafeEqual } from "node:crypto";

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function authorized(request, apiKey) {
  const supplied = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!supplied) return false;

  const expectedBuffer = Buffer.from(apiKey);
  const suppliedBuffer = Buffer.from(supplied);
  return (
    expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer)
  );
}

export async function GET(request) {
  const apiKey = process.env.REBILLIA_API_KEY;
  const baseUrl = process.env.REBILLIA_BASE_URL?.replace(/\/$/, "");
  if (!apiKey || !baseUrl) {
    console.error("Rebillia environment variables are not fully configured.");
    return json({ error: "Rebillia integration is not configured" }, 500);
  }

  if (!authorized(request, apiKey)) {
    return json({ error: "A valid admin bearer token is required" }, 401);
  }

  const incoming = new URL(request.url).searchParams;
  const allowedParams = [
    "query",
    "status",
    "customerId",
    "companyGatewayId",
    "dateFrom",
    "dateTo",
    "itemPerPage",
    "pageNo",
    "orderBy",
    "sortBy",
    "filterId",
    "include",
  ];
  const params = new URLSearchParams();
  for (const name of allowedParams) {
    const value = incoming.get(name);
    if (value) params.set(name, value);
  }

  try {
    const response = await fetch(`${baseUrl}/v1/subscriptions?${params}`, {
      method: "GET",
      headers: {
        "X-AUTH-TOKEN": apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      console.error("Rebillia subscriptions endpoint returned non-JSON data.");
      return json({ error: "Rebillia returned an unexpected response" }, 502);
    }

    if (!response.ok) {
      console.error("Rebillia subscriptions request failed with status", response.status);
      return json({ error: "Unable to retrieve Rebillia subscriptions" }, response.status);
    }

    return json(data);
  } catch (error) {
    console.error("Rebillia subscriptions request failed:", error);
    return json({ error: "Unable to retrieve Rebillia subscriptions" }, 502);
  }
}
