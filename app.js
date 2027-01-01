const views = ["home", "login", "dashboard"];
const authPanels = ["login-panel", "password-panel", "username-panel"];
const toast = document.querySelector("#toast");
const config = window.MORROW_CONFIG;
let session = readSession();
let toastTimer;

function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem("morrow-session") || "null");
  } catch {
    sessionStorage.removeItem("morrow-session");
    return null;
  }
}

function saveSession(value) {
  session = value;
  sessionStorage.setItem("morrow-session", JSON.stringify(value));
}

function clearSession() {
  session = null;
  sessionStorage.removeItem("morrow-session");
}

function showView(name) {
  views.forEach((view) => {
    document.querySelector(`#${view}-view`).classList.toggle("hidden", view !== name);
  });
  if (name === "login") showPanel("login-panel");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showPanel(panelId) {
  authPanels.forEach((id) => {
    document.querySelector(`#${id}`).classList.toggle("hidden", id !== panelId);
  });
  document.querySelector("#otp-step").classList.add("hidden");
  document.querySelector("#auth-message").classList.add("hidden");
}

function showAuthMessage(message, isError = false) {
  const element = document.querySelector("#auth-message");
  element.textContent = message;
  element.classList.remove("hidden", "error-message");
  if (isError) element.classList.add("error-message");
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 4500);
}

function assertConfig() {
  if (!config?.supabaseUrl || !config?.supabasePublishableKey) {
    throw new Error("Supabase isn’t configured. Add the project URL and publishable key to config.js.");
  }
}

async function refreshSessionIfNeeded() {
  if (!session?.refresh_token) return;
  if ((session.expires_at || 0) > Math.floor(Date.now() / 1000) + 60) return;
  const response = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: config.supabasePublishableKey, "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: session.refresh_token })
  });
  if (!response.ok) {
    clearSession();
    throw new Error("Your session expired. Please sign in again.");
  }
  saveSession(await response.json());
}

async function callFunction(name, body, authenticated = false) {
  assertConfig();
  if (authenticated) {
    if (!session?.access_token) throw new Error("Please sign in again to continue.");
    await refreshSessionIfNeeded();
  }
  const headers = {
    apikey: config.supabasePublishableKey,
    "Content-Type": "application/json"
  };
  if (authenticated) headers.Authorization = `Bearer ${session.access_token}`;
  const response = await fetch(`${config.supabaseUrl}/functions/v1/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result;
}

async function loadProfile() {
  const response = await fetch(`${config.supabaseUrl}/rest/v1/account_profile?select=full_name,member_since`, {
    headers: {
      apikey: config.supabasePublishableKey,
      Authorization: `Bearer ${session.access_token}`
    }
  });
  if (!response.ok) throw new Error("Couldn’t load your profile. Please sign in again.");
  const profiles = await response.json();
  if (!profiles[0]) throw new Error("No account profile is set up for this login.");

  const profile = profiles[0];
  document.querySelector("#member-first-name").textContent = `${profile.full_name.trim().split(/\s+/)[0]}.`;
  const since = new Date(`${profile.member_since}T00:00:00Z`);
  document.querySelector("#membership-start").textContent = since.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  });
  const eligible = isAtLeastSixMonths(since);
  const loanButton = document.querySelector("#loan-button");
  loanButton.disabled = !eligible;
  loanButton.textContent = eligible ? "Request a loan review ↗" : "Available after 6 months";
  loanButton.title = eligible ? "" : "Loan requests become available after 6 months of membership.";
}

function isAtLeastSixMonths(memberSince) {
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 6, 1));
  const day = Math.min(now.getUTCDate(), new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate());
  cutoff.setUTCDate(day);
  return memberSince.getTime() <= cutoff.getTime();
}

function showFormError(targetId, error) {
  const element = document.querySelector(targetId);
  element.textContent = error.message || "The request could not be completed.";
  element.classList.remove("hidden");
  element.classList.add("error-message");
}

document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.view));
});

document.querySelectorAll("[data-panel]").forEach((button) => {
  button.addEventListener("click", () => showPanel(button.dataset.panel));
});

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const result = await callFunction("username-login", {
      username: form.get("username"),
      password: form.get("password")
    });
    saveSession(result);
    await loadProfile();
    showView("dashboard");
  } catch (error) {
    clearSession();
    showAuthMessage(error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#phone-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const phone = new FormData(event.currentTarget).get("phone");
    const result = await callFunction("request-password-reset-otp", { phone });
    document.querySelector("#otp-step").classList.remove("hidden");
    document.querySelector("#otp").focus();
    showAuthMessage(result.message || "If the number is registered, a code will be sent.");
  } catch (error) {
    showAuthMessage(error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#otp-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const result = await callFunction("complete-password-reset", {
      phone: new FormData(document.querySelector("#phone-form")).get("phone"),
      code: form.get("otp"),
      password: form.get("new-password")
    });
    event.currentTarget.reset();
    document.querySelector("#phone-form").reset();
    showPanel("login-panel");
    showAuthMessage(result.message || "Password updated. You can now sign in.");
  } catch (error) {
    showAuthMessage(error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#username-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  const resultElement = document.querySelector("#username-result");
  submit.disabled = true;
  resultElement.classList.add("hidden");
  try {
    const form = new FormData(event.currentTarget);
    const result = await callFunction("recover-username", {
      governmentId: form.get("account-id"),
      accountNumber: form.get("account-number"),
      phone: form.get("recovery-phone"),
      fullName: form.get("full-name"),
      dateOfBirth: form.get("dob")
    });
    resultElement.textContent = result.message;
    resultElement.classList.remove("hidden", "error-message");
  } catch (error) {
    showFormError("#username-result", error);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#loan-button").addEventListener("click", () => {
  if (document.querySelector("#loan-button").disabled) return;
  document.querySelector("#loan-result").classList.add("hidden");
  document.querySelector("#loan-dialog").classList.remove("hidden");
  document.querySelector("#loan-amount").focus();
});

document.querySelector("#close-loan-dialog").addEventListener("click", () => {
  document.querySelector("#loan-dialog").classList.add("hidden");
});

document.querySelector("#loan-dialog").addEventListener("click", (event) => {
  if (event.target.id === "loan-dialog") event.currentTarget.classList.add("hidden");
});

document.querySelector("#loan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const result = await callFunction("submit-loan-request", {
      amount: form.get("loan-amount"),
      purpose: form.get("loan-purpose")
    }, true);
    document.querySelector("#loan-result").textContent = `Request submitted for review. Reference: ${result.requestId}. This is not a loan approval.`;
    document.querySelector("#loan-result").classList.remove("hidden", "error-message");
  } catch (error) {
    showFormError("#loan-result", error);
  } finally {
    submit.disabled = false;
  }
});

async function createSupportRequest(requestType, resultElement) {
  resultElement.classList.remove("hidden", "error-message");
  resultElement.textContent = "Submitting your request…";
  try {
    const result = await callFunction("create-support-request", { requestType }, true);
    const ticket = result.ticketId ? result.ticketId.slice(0, 8).toUpperCase() : "created";
    resultElement.textContent = requestType === "account_closure"
      ? `Call request submitted · Ticket ${ticket}. Support will contact your verified phone to discuss account closure; this does not immediately delete your account.`
      : `Call request submitted · Ticket ${ticket}. Support will contact your verified phone.`;
  } catch (error) {
    resultElement.textContent = error.message;
    resultElement.classList.add("error-message");
  }
}

document.querySelector("#support-button").addEventListener("click", () => {
  createSupportRequest("account_help", document.querySelector("#support-result"));
});

document.querySelector('[data-action="account-delete"]').addEventListener("click", (event) => {
  event.preventDefault();
  createSupportRequest("account_closure", document.querySelector("#support-result"));
});

document.querySelector('[data-action="show-transactions"]').addEventListener("click", () => {
  showToast("These are sample transactions, not live account activity.");
});

document.querySelector('[data-action="logout"]').addEventListener("click", async () => {
  try {
    if (session?.access_token) {
      await fetch(`${config.supabaseUrl}/auth/v1/logout`, {
        method: "POST",
        headers: {
          apikey: config.supabasePublishableKey,
          Authorization: `Bearer ${session.access_token}`
        }
      });
    }
  } catch {
    showToast("Signed out on this device. The server could not confirm token revocation.");
  } finally {
    clearSession();
    showView("home");
  }
});

document.querySelector(".avatar-button").addEventListener("click", () => {
  showToast("Profile settings are not included in this prototype.");
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") document.querySelector("#loan-dialog").classList.add("hidden");
});

if (session?.access_token) {
  refreshSessionIfNeeded()
    .then(loadProfile)
    .then(() => showView("dashboard"))
    .catch((error) => {
      clearSession();
      showView("login");
      showAuthMessage(error.message, true);
    });
}
