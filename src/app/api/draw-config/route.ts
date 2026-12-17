import { Buffer } from "node:buffer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const headers = { "Cache-Control": "no-store" };
  const unavailable = () => Response.json({ ok: false }, { status: 503, headers });
  if (!url || !key) return unavailable();
  try {
    const origin = new URL(url);
    if (origin.protocol !== "https:" || origin.hostname !== "resephxarnzibtxwhoqm.supabase.co" || origin.username || origin.password) return unavailable();
    // Never return a service-role or other privileged key.
    if (!key.startsWith("sb_publishable_")) {
      const parts = key.split(".");
      if (parts.length !== 3 || JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role !== "anon") return unavailable();
    }
    return Response.json({ url: origin.origin, key }, { headers });
  } catch {
    return unavailable();
  }
}
