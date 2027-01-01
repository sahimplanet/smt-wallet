import { isValidPhone, preflight, readJson, response, sha256 } from "../_shared/http.ts";
import { hasSupabaseConfig, projectUrl, serviceRequest, supabaseApiKey, withinRateLimit } from "../_shared/supabase.ts";

Deno.serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });
  if (!hasSupabaseConfig()) return response(503, { error: "Account services are not configured yet." });

  try {
    const body = await readJson(request);
    const phone = body.phone;
    if (!isValidPhone(phone)) return response(200, { message: "If the number is registered, a code will be sent." });
    const allowed = await withinRateLimit(request, "password-reset", 3, 3600, await sha256(phone));
    if (!allowed) return response(429, { error: "Too many attempts. Please wait and try again." });

    const profileResult = await serviceRequest(`/rest/v1/profiles?select=auth_user_id&phone=eq.${encodeURIComponent(phone)}&limit=1`);
    const profiles = profileResult.ok ? await profileResult.json() : [];
    if (profiles.length) {
      await fetch(`${projectUrl()}/auth/v1/otp`, {
        method: "POST",
        headers: { apikey: supabaseApiKey(), "Content-Type": "application/json" },
        body: JSON.stringify({ phone, create_user: false })
      });
    }
    return response(200, { message: "If the number is registered, a code will be sent." });
  } catch {
    return response(200, { message: "If the number is registered, a code will be sent." });
  }
});
