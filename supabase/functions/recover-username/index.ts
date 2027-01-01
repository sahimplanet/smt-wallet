import { preflight, readJson, response } from "../_shared/http.ts";
import { hasSupabaseConfig, serviceRequest, withinRateLimit } from "../_shared/supabase.ts";

const genericMessage = "If the details match an account, your username recovery request is queued for review. Approval may take up to 20 minutes.";
const normalize = (value: unknown) => typeof value === "string" ? value.trim().normalize("NFKC").toLowerCase() : "";

Deno.serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });
  if (!hasSupabaseConfig()) return response(503, { error: "Account services are not configured yet." });

  try {
    const body = await readJson(request);
    const allowed = await withinRateLimit(request, "username-recovery", 3, 3600);
    if (!allowed) return response(429, { error: "Too many attempts. Please wait and try again." });

    const accountNumber = typeof body.accountNumber === "string" ? body.accountNumber.trim() : "";
    const governmentId = typeof body.governmentId === "string" ? body.governmentId.trim() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const fullName = normalize(body.fullName);
    const dateOfBirth = typeof body.dateOfBirth === "string" ? body.dateOfBirth : "";
    if (!accountNumber || !governmentId || !phone || !fullName || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
      return response(200, { message: genericMessage });
    }

    const params = new URLSearchParams({
      select: "auth_user_id",
      account_number: `eq.${accountNumber}`,
      government_id: `eq.${governmentId}`,
      phone: `eq.${phone}`,
      date_of_birth: `eq.${dateOfBirth}`,
      limit: "1"
    });
    const result = await serviceRequest(`/rest/v1/profiles?${params}`);
    const profiles = result.ok ? await result.json() : [];
    if (profiles.length) {
      const profile = await serviceRequest("/rest/v1/profiles?select=full_name&auth_user_id=eq." + encodeURIComponent(profiles[0].auth_user_id));
      const names = profile.ok ? await profile.json() : [];
      if (names[0] && normalize(names[0].full_name) === fullName) {
        await serviceRequest("/rest/v1/username_recovery_requests", {
          method: "POST",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ profile_id: profiles[0].auth_user_id })
        });
      }
    }
    return response(200, { message: genericMessage });
  } catch {
    return response(200, { message: genericMessage });
  }
});
