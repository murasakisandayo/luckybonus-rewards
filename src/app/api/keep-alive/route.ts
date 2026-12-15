import { timingSafeEqual } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(status: number) {
  return Response.json({ ok: status === 200 }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return reply(503);

  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return reply(401);
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return reply(503);

  try {
    const endpoint = new URL("/rest/v1/rpc/get_public_user_page", url);
    if (endpoint.protocol !== "https:") return reply(503);
    const result = await fetch(endpoint, {
      method: "POST",
      headers: {
        apikey: key,
        "Content-Type": "application/json",
        ...(!key.startsWith("sb_publishable_") ? { Authorization: `Bearer ${key}` } : {}),
      },
      // A null ID cannot match a member; the existing RPC only performs SELECTs.
      body: JSON.stringify({ p_user_id: null }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    return reply(result.ok && await result.json() === null ? 200 : 502);
  } catch {
    return reply(502);
  }
}
