import { isValidPhone, preflight, readJson, response } from "../_shared/http.ts";
import { hasSupabaseConfig, projectUrl, serviceRequest, supabaseApiKey, withinRateLimit } from "../_shared/supabase.ts";

Deno.serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });
  if (!hasSupabaseConfig()) return response(503, { error: "Account services are not configured yet." });

  try {
    const body = await readJson(request);
    const { phone, code, password } = body;
    if (!isValidPhone(phone) || typeof code !== "string" || !/^\d{6}$/.test(code) ||
      typeof password !== "string" || password.length < 12 || password.length > 128) {
      return response(400, { error: "Enter your phone, six-digit code, and a password of at least 12 characters." });
    }
    if (!await withinRateLimit(request, "password-reset-verify", 5, 3600, phone)) {
      return response(429, { error: "Too many attempts. Please wait and try again." });
    }

    const verified = await fetch(`${projectUrl()}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: supabaseApiKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ phone, token: code, type: "sms" })
    });
    if (!verified.ok) return response(400, { error: "The code could not be verified. Request a new code and try again." });
    const session = await verified.json();
    const profile = await serviceRequest(`/rest/v1/profiles?select=auth_user_id&auth_user_id=eq.${encodeURIComponent(session.user?.id || "")}&phone=eq.${encodeURIComponent(phone)}&limit=1`);
    const profiles = profile.ok ? await profile.json() : [];
    if (!profiles.length || !session.access_token) return response(400, { error: "The code could not be verified. Request a new code and try again." });

    const updated = await fetch(`${projectUrl()}/auth/v1/user`, {
      method: "PUT",
      headers: { apikey: supabaseApiKey(), Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ password })
    });
    if (!updated.ok) return response(400, { error: "We couldn’t update the password. Please try again." });
    return response(200, { message: "Password updated. You can now sign in." });
  } catch {
    return response(400, { error: "We couldn’t complete the password reset. Please try again." });
  }
});
