import { preflight, readJson, response, sha256 } from "../_shared/http.ts";
import { hasSupabaseConfig, serviceRequest, supabaseApiKey, projectUrl, withinRateLimit } from "../_shared/supabase.ts";

Deno.serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });
  if (!hasSupabaseConfig()) return response(503, { error: "Account services are not configured yet." });

  try {
    const body = await readJson(request);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!/^[a-z0-9._-]{3,48}$/.test(username) || password.length < 1 || password.length > 256) {
      return response(400, { error: "Enter a valid username and password." });
    }

    const allowed = await withinRateLimit(request, "username-login", 10, 600, await sha256(username));
    if (!allowed) return response(429, { error: "Too many attempts. Please wait and try again." });

    const lookup = await serviceRequest(`/rest/v1/profiles?select=email&username=eq.${encodeURIComponent(username)}&limit=1`);
    const profiles = lookup.ok ? await lookup.json() : [];
    const fallbackEmail = `${await sha256(username)}@invalid.local`;
    const email = profiles[0]?.email || fallbackEmail;
    const authResult = await fetch(`${projectUrl()}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: supabaseApiKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    if (!authResult.ok) return response(401, { error: "Username or password is incorrect." });
    return new Response(await authResult.text(), {
      status: 200,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Content-Type": "application/json"
      }
    });
  } catch {
    return response(400, { error: "We couldn’t complete sign in. Please try again." });
  }
});
