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
    if (!["account_help", "account_closure"].includes(body.requestType)) {
      return response(400, { error: "Choose a valid support request." });
    }
    const result = await serviceRequest("/rest/v1/support_requests?select=id", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ profile_id: user.id, request_type: body.requestType })
    });
    if (!result.ok) return response(500, { error: "We couldn’t create a support request. Please try again." });
    const rows = await result.json();
    return response(201, { ticketId: rows[0]?.id });
  } catch {
    return response(400, { error: "We couldn’t create a support request. Please try again." });
  }
});
