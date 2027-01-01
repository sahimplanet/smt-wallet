import { clientIp, response, sha256 } from "./http.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const apiKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || "";

export function hasSupabaseConfig() {
  return Boolean(supabaseUrl && serviceRoleKey && apiKey);
}

export async function serviceRequest(path: string, init: RequestInit = {}) {
  return await fetch(`${supabaseUrl}${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      ...init.headers
    }
  });
}

export async function authenticate(request: Request) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const result = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: apiKey, Authorization: authorization }
  });
  if (!result.ok) return null;
  return await result.json();
}

export async function withinRateLimit(request: Request, purpose: string, limit: number, seconds: number, identity = "") {
  const bucket = await sha256(`${purpose}:${clientIp(request)}:${identity}`);
  const result = await serviceRequest("/rest/v1/rpc/consume_rate_limit", {
    method: "POST",
    body: JSON.stringify({ p_bucket: bucket, p_limit: limit, p_window_seconds: seconds })
  });
  if (!result.ok) return false;
  return await result.json();
}

export function unavailable() {
  return response(503, { error: "Account services are not configured yet." });
}

export function genericFailure(status = 400) {
  return response(status, { error: "We couldn’t complete that request. Check your details or try again later." });
}

export function supabaseApiKey() {
  return apiKey;
}

export function projectUrl() {
  return supabaseUrl;
}
