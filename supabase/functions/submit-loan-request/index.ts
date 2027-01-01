import { preflight, readJson, response } from "../_shared/http.ts";
import { authenticate, hasSupabaseConfig, serviceRequest } from "../_shared/supabase.ts";

Deno.serve(async (request) => {
  const options = preflight(request);
  if (options) return options;
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });
  if (!hasSupabaseConfig()) return response(503, { error: "Account services are not configured yet." });

  try {
    const user = await authenticate(request);
    if (!user?.id) return response(401, { error: "Please sign in again to continue." });
    const body = await readJson(request);
    const amount = Number(body.amount);
    const purpose = typeof body.purpose === "string" ? body.purpose.trim() : "";
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000 ||
      purpose.length < 5 || purpose.length > 500) {
      return response(400, { error: "Enter a valid amount and a purpose between 5 and 500 characters." });
    }

    const profileResult = await serviceRequest(`/rest/v1/profiles?select=member_since&auth_user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
    const profiles = profileResult.ok ? await profileResult.json() : [];
    const memberSince = profiles[0]?.member_since;
    if (!memberSince || new Date(`${memberSince}T00:00:00Z`) > new Date(Date.now() - 183 * 24 * 60 * 60 * 1000)) {
      return response(403, { error: "Loan requests are available after 6 months of membership." });
    }

    const result = await serviceRequest("/rest/v1/loan_requests?select=id", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ profile_id: user.id, requested_amount: amount, purpose })
    });
    if (!result.ok) return response(500, { error: "We couldn’t submit the request. Please try again." });
    const rows = await result.json();
    return response(201, { requestId: rows[0]?.id });
  } catch {
    return response(400, { error: "We couldn’t submit the request. Please try again." });
  }
});
