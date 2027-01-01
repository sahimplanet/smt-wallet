const $ = (id) => document.getElementById(id);
const dialog = $("application");
const loader = $("loading");
const steps = [...document.querySelectorAll(".step")];
const form = $("application-form");
const errorMessage = $("form-error");

let currentStep = 0;
let humanCheckPassed = false;
let emailCodeSent = false;
let emailVerifiedAddress = "";
let emailCooldownTimer = null;
let smsCodeSent = false;
let smsChallengeToken = "";
let smsVerifiedPhone = "";
let smsCooldownTimer = null;
let facePreviewUrl = "";
let cameraStream;
const previewUrls = new Map();

function stopSmsCooldown(resetLabel = true) {
  if (smsCooldownTimer) {
    window.clearInterval(smsCooldownTimer);
    smsCooldownTimer = null;
  }
  const btn = $("send-sms-code");
  if (btn && resetLabel) {
    btn.disabled = false;
    btn.textContent = smsCodeSent ? "Resend code" : "Send code";
  }
}

function startSmsCooldown(seconds = 30) {
  stopSmsCooldown(false);
  const btn = $("send-sms-code");
  if (!btn) return;
  let remaining = seconds;
  btn.disabled = true;
  btn.textContent = `Resend code in ${remaining}s`;
  smsCooldownTimer = window.setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      stopSmsCooldown(true);
      return;
    }
    btn.textContent = `Resend code in ${remaining}s`;
  }, 1000);
}

function stopEmailCooldown(resetLabel = true) {
  if (emailCooldownTimer) {
    window.clearInterval(emailCooldownTimer);
    emailCooldownTimer = null;
  }
  const btn = $("send-email-code");
  if (btn && resetLabel) {
    btn.disabled = false;
    btn.textContent = emailCodeSent ? "Resend code" : "Send code";
  }
}

function startEmailCooldown(seconds = 30) {
  stopEmailCooldown(false);
  const btn = $("send-email-code");
  if (!btn) return;
  let remaining = seconds;
  btn.disabled = true;
  btn.textContent = `Resend code in ${remaining}s`;
  emailCooldownTimer = window.setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      stopEmailCooldown(true);
      return;
    }
    btn.textContent = `Resend code in ${remaining}s`;
  }, 1000);
}

function showStep() {
  steps.forEach((step, index) => {
    step.hidden = index !== currentStep;
  });
  errorMessage.textContent = "";
  $("progress").value = Math.min(currentStep + 1, 6);
  $("step-count").textContent = currentStep < 6 ? `Step ${currentStep + 1} of 6` : "Application complete";
  $("step-navigation").hidden = currentStep > 5;
  $("previous").disabled = currentStep === 0;
  $("next").textContent = currentStep === 5 ? "Finish" : "Next";

  if (currentStep === 2) {
    $("phone-code-copy").textContent = `Enter the six-digit code for ${value("phone-number")}.`;
  }
  if (currentStep === 5) renderSummary();

  const heading = steps[currentStep].querySelector("h2");
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  dialog.scrollTop = 0;
}

function value(id) {
  return $(id).value.trim();
}

function showError(message) {
  errorMessage.textContent = message;
  errorMessage.focus();
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = undefined;
  }
  $("camera").srcObject = null;
  $("camera").hidden = true;
  $("take-photo").hidden = true;
}

function revokePreview(id) {
  const url = previewUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  previewUrls.delete(id);
}

function setImagePreview(file, imageId) {
  const image = $(imageId);
  revokePreview(imageId);
  if (!file) {
    image.removeAttribute("src");
    image.hidden = true;
    return;
  }
  if (!file.type.startsWith("image/")) {
    showError("Choose an image file for the local preview.");
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showError("Choose an image smaller than 5 MB.");
    return;
  }
  const url = URL.createObjectURL(file);
  previewUrls.set(imageId, url);
  image.src = url;
  image.hidden = false;
}

function clearApplication() {
  stopCamera();
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls.clear();
  facePreviewUrl = "";
  humanCheckPassed = false;
  emailCodeSent = false;
  emailVerifiedAddress = "";
  smsCodeSent = false;
  smsChallengeToken = "";
  smsVerifiedPhone = "";
  stopSmsCooldown(false);
  stopEmailCooldown(false);
  currentStep = 0;
  form.reset();

  ["front-preview", "back-preview", "selfie-preview"].forEach((id) => {
    $(id).removeAttribute("src");
    $(id).hidden = true;
  });
  $("sms-code").disabled = true;
  $("send-sms-code").disabled = false;
  $("send-sms-code").textContent = "Send code";
  if ($("sms-status")) $("sms-status").textContent = "";
  $("email-code").disabled = true;
  $("send-email-code").disabled = false;
  $("send-email-code").textContent = "Send code";
  if ($("email-status")) $("email-status").textContent = "";
  $("verify-captcha").disabled = false;
  $("verify-captcha").textContent = "Verify check";
  $("start-camera").textContent = "Start camera";
  $("selfie-fallback").hidden = true;
  if ($("step-upload-results")) {
    $("step-upload-results").replaceChildren();
    $("step-upload-results").hidden = true;
  }
  if ($("step-google-error")) $("step-google-error").textContent = "";
  if ($("step-google-status")) $("step-google-status").textContent = "";
  errorMessage.textContent = "";
}

function validateStep() {
  if (currentStep === 0) {
    const kra = value("kra-pin").toUpperCase();
    const phone = value("phone-number").replace(/\s/g, "");
    if (value("full-name").split(/\s+/).filter(Boolean).length < 2) {
      return "Enter your first and last name.";
    }
    if (kra.startsWith("P")) {
      return "A PIN starting with P is treated as a business PIN. Please use an individual PIN.";
    }
    if (!/^[A-Z]\d{9}[A-Z]$/.test(kra)) {
      return "Enter a valid KRA PIN in the format A123456789B.";
    }
    if (!/^\d{6,9}$/.test(value("id-number"))) {
      return "Enter a valid ID number with 6 to 9 digits.";
    }
    if (!/^\d{1,15}$/.test(value("certificate-number"))) {
      return "Enter a valid certificate number using digits only.";
    }
    if (!/^0[17]\d{8}$/.test(phone)) {
      return "Enter a valid 10-digit phone number starting with 07 or 01.";
    }
    if (!value("gender") || !value("home-location")) {
      return "Choose a gender and enter your home location.";
    }
  }
  if (currentStep === 1 && (!previewUrls.has("front-preview") || !previewUrls.has("back-preview"))) {
    return "Add photos of both sides of your ID to continue.";
  }
  if (currentStep === 2) {
    const currentPhone = value("phone-number").replace(/\s/g, "");
    if (smsVerifiedPhone === currentPhone) return "";
    if (!smsCodeSent || !smsChallengeToken) {
      return "Select “Send code” to receive an SMS verification code.";
    }
    if (!/^\d{6}$/.test(value("sms-code"))) {
      return "Enter the six-digit verification code sent to your phone.";
    }
  }
  if (currentStep === 3) {
    const currentEmail = value("email-address").toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(currentEmail)) {
      return "Enter a valid email address.";
    }
    if (emailVerifiedAddress === currentEmail) return "";
    if (!emailCodeSent) {
      return "Select “Send code” to receive an email verification code.";
    }
    if (!/^\d{6}$/.test(value("email-code"))) {
      return "Enter the six-digit verification code sent to your email.";
    }
  }
  if (currentStep === 4 && !facePreviewUrl) {
    return "Take a selfie or choose a photo to continue.";
  }
  if (currentStep === 5 && !humanCheckPassed) {
    return "Complete the verification check before continuing.";
  }
  return "";
}

function renderSummary() {
  const summary = $("application-summary");
  summary.replaceChildren();
  const entries = [
    ["Name", value("full-name")],
    ["KRA PIN", value("kra-pin").toUpperCase()],
    ["ID number", value("id-number")],
    ["Certificate number", value("certificate-number")],
    ["Phone", value("phone-number")],
    ["Gender", value("gender")],
    ["Home", value("home-location")],
    ["Email", value("email-address")],
    ["ID images", "2 local previews"],
    ["Selfie", "1 local preview"]
  ];
  entries.forEach(([label, text]) => {
    const row = document.createElement("p");
    const title = document.createElement("strong");
    title.textContent = `${label}: `;
    row.append(title, document.createTextNode(text));
    summary.append(row);
  });
}

function waitBriefly(callback, milliseconds = 450) {
  loader.showModal();
  window.setTimeout(() => {
    loader.close();
    callback();
  }, milliseconds);
}

function openApplication() {
  clearApplication();
  showStep();
  dialog.showModal();
}

document.querySelectorAll("[data-open]").forEach((button) => {
  button.addEventListener("click", openApplication);
});

$("close").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", clearApplication);
$("loading").addEventListener("cancel", (event) => event.preventDefault());
form.addEventListener("submit", (event) => event.preventDefault());

$("next").addEventListener("click", async () => {
  const message = validateStep();
  if (message) {
    showError(message);
    return;
  }

  if (currentStep === 2) {
    const phone = value("phone-number").replace(/\s/g, "");
    if (smsVerifiedPhone !== phone) {
      errorMessage.textContent = "";
      $("next").disabled = true;
      try {
        const res = await fetch("/api/sms/verify-otp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phone,
            code: value("sms-code"),
            challengeToken: smsChallengeToken
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.verified) {
          showError(typeof data.error === "string" ? data.error : "Could not verify the SMS code.");
          return;
        }
        smsVerifiedPhone = phone;
        if ($("sms-status")) $("sms-status").textContent = "Phone number verified.";
      } catch {
        showError("Could not reach the verification service. Please try again.");
        return;
      } finally {
        $("next").disabled = false;
      }
    }
  }

  if (currentStep === 3) {
    const email = value("email-address").toLowerCase();
    if (emailVerifiedAddress !== email) {
      errorMessage.textContent = "";
      $("next").disabled = true;
      try {
        const res = await fetch("/api/email/verify-otp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            code: value("email-code")
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.verified) {
          showError(typeof data.error === "string" ? data.error : "Could not verify the email code.");
          return;
        }
        emailVerifiedAddress = email;
        stopEmailCooldown(true);
        if ($("email-status")) $("email-status").textContent = "Email address verified.";
      } catch {
        showError("Could not reach the email verification service. Please try again.");
        return;
      } finally {
        $("next").disabled = false;
      }
    }
  }

  waitBriefly(() => {
    currentStep += 1;
    showStep();
  });
});

$("previous").addEventListener("click", () => {
  if (currentStep > 0) {
    currentStep -= 1;
    showStep();
  }
});

$("restart").addEventListener("click", () => {
  clearApplication();
  showStep();
});

$("more").addEventListener("click", () => {
  $("features").scrollIntoView({ behavior: "smooth" });
});

const accountDialog = $("account-dialog");
const accountError = $("account-error");
const accountStatus = $("account-status");
let sessionToken = "";

function setAccountMessage(error = "", status = "") {
  accountError.textContent = error;
  accountStatus.textContent = status;
  if (error) accountError.focus();
}

function showAccountView(viewName) {
  const views = {
    login: { id: "view-login", overline: "MEMBER ACCESS" },
    reset: { id: "view-reset", overline: "PASSWORD RESET" },
    recover: { id: "view-recover", overline: "USERNAME RECOVERY" },
    dashboard: { id: "view-dashboard", overline: "MEMBER ACCOUNT" }
  };
  const active = views[viewName] || views.login;
  Object.values(views).forEach((entry) => {
    $(entry.id).hidden = entry.id !== active.id;
  });
  $("account-overline").textContent = active.overline;
  setAccountMessage("", "");
  accountDialog.scrollTop = 0;
}

function showMemberTab(tabName) {
  const tabs = ["support", "loan", "activity"];
  tabs.forEach((name) => {
    $(`panel-${name}`).hidden = name !== tabName;
  });
  document.querySelectorAll("[data-member-tab]").forEach((button) => {
    const selected = button.dataset.memberTab === tabName;
    button.classList.toggle("is-active", selected);
    button.setAttribute("aria-selected", String(selected));
  });
  setAccountMessage("", "");
}

async function apiRequest(url, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  const response = await fetch(url, { ...options, headers });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(typeof data.error === "string" ? data.error : "We couldn’t complete that request.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function appendSummaryRow(container, label, text) {
  const row = document.createElement("p");
  const title = document.createElement("strong");
  title.textContent = `${label}: `;
  row.append(title, document.createTextNode(text));
  container.append(row);
}

function renderAccountData(data) {
  const profile = data.profile;
  const displayName = profile?.full_name || profile?.username || data.user?.email || "Member";
  $("member-greeting").textContent = `Hello, ${displayName}.`;

  const details = $("member-details");
  details.replaceChildren();
  if (profile?.username) appendSummaryRow(details, "Username", profile.username);
  if (data.user?.email) appendSummaryRow(details, "Email", data.user.email);
  if (profile?.member_since) appendSummaryRow(details, "Member since", profile.member_since);

  const activity = $("activity-list");
  activity.replaceChildren();
  const loans = Array.isArray(data.loanRequests) ? data.loanRequests : [];
  const tickets = Array.isArray(data.supportRequests) ? data.supportRequests : [];

  if (!loans.length && !tickets.length) {
    const empty = document.createElement("p");
    empty.textContent = "No loan or support requests yet.";
    activity.append(empty);
    return;
  }

  if (loans.length) {
    const heading = document.createElement("div");
    heading.className = "activity-heading";
    heading.textContent = "Loan requests";
    activity.append(heading);
    loans.forEach((loan) => {
      appendSummaryRow(activity, loan.status || "pending", `KES ${loan.requested_amount} — ${loan.purpose}`);
    });
  }

  if (tickets.length) {
    const heading = document.createElement("div");
    heading.className = "activity-heading";
    heading.textContent = "Support requests";
    activity.append(heading);
    tickets.forEach((ticket) => {
      const label = ticket.request_type === "account_closure" ? "Account closure" : "Account help";
      appendSummaryRow(activity, ticket.status || "open", label);
    });
  }
}

async function refreshAccount() {
  try {
    const data = await apiRequest("/api/account/me", { method: "GET" });
    renderAccountData(data);
    $("login").textContent = "Account";
    return true;
  } catch (err) {
    if (err.status === 401) {
      sessionToken = "";
      $("login").textContent = "Log in";
      showAccountView("login");
      setAccountMessage("Please sign in again to continue.");
    } else {
      setAccountMessage(err.message);
    }
    return false;
  }
}

$("login").addEventListener("click", async () => {
  if (sessionToken) {
    showAccountView("dashboard");
    showMemberTab("support");
    accountDialog.showModal();
    await refreshAccount();
  } else {
    showAccountView("login");
    accountDialog.showModal();
  }
});

$("account-close").addEventListener("click", () => accountDialog.close());
accountDialog.addEventListener("close", () => {
  $("login-password").value = "";
  $("reset-new-password").value = "";
  setAccountMessage("", "");
});

document.querySelectorAll("[data-account-view]").forEach((button) => {
  button.addEventListener("click", () => showAccountView(button.dataset.accountView));
});

document.querySelectorAll("[data-member-tab]").forEach((button) => {
  button.addEventListener("click", async () => {
    const tab = button.dataset.memberTab;
    showMemberTab(tab);
    if (tab === "activity" && sessionToken) {
      await refreshAccount();
    }
  });
});

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const identifier = value("login-identifier").toLowerCase();
  const password = $("login-password").value;
  if (!identifier || !password) {
    setAccountMessage("Enter your username or email and password.");
    return;
  }
  setAccountMessage("", "Signing in…");
  try {
    const data = await apiRequest("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password })
    });
    sessionToken = data.accessToken || "";
    $("login-password").value = "";
    $("login").textContent = "Account";
    showAccountView("dashboard");
    showMemberTab("support");
    const ok = await refreshAccount();
    if (ok) setAccountMessage("", "");
  } catch (err) {
    setAccountMessage(err.message);
  }
});

$("reset-request-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const phone = value("reset-phone");
  setAccountMessage("", "Sending request…");
  try {
    const data = await apiRequest("/api/auth/password-reset/request", {
      method: "POST",
      body: JSON.stringify({ phone })
    });
    setAccountMessage("", data.message || "If the number is registered, a code will be sent.");
  } catch (err) {
    setAccountMessage(err.message);
  }
});

$("reset-complete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const phone = value("reset-phone");
  const code = value("reset-code");
  const password = $("reset-new-password").value;
  setAccountMessage("", "Updating password…");
  try {
    const data = await apiRequest("/api/auth/password-reset/complete", {
      method: "POST",
      body: JSON.stringify({ phone, code, password })
    });
    $("reset-complete-form").reset();
    showAccountView("login");
    setAccountMessage("", data.message || "Password updated. You can now sign in.");
  } catch (err) {
    setAccountMessage(err.message);
  }
});

$("recover-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setAccountMessage("", "Submitting request…");
  try {
    const data = await apiRequest("/api/auth/recover-username", {
      method: "POST",
      body: JSON.stringify({
        accountNumber: value("recover-account"),
        governmentId: value("recover-id"),
        phone: value("recover-phone"),
        fullName: value("recover-name"),
        dateOfBirth: value("recover-dob")
      })
    });
    $("recover-form").reset();
    setAccountMessage("", data.message || "Your request has been received.");
  } catch (err) {
    setAccountMessage(err.message);
  }
});

$("support-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setAccountMessage("", "Creating support request…");
  try {
    const data = await apiRequest("/api/support-requests", {
      method: "POST",
      body: JSON.stringify({ requestType: $("support-type").value })
    });
    setAccountMessage("", data.ticketId ? `Support request created (ref: ${data.ticketId}).` : "Support request created.");
    await refreshAccount();
  } catch (err) {
    setAccountMessage(err.message);
  }
});

$("loan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const amount = Number(value("loan-amount"));
  const purpose = value("loan-purpose");
  setAccountMessage("", "Submitting loan request…");
  try {
    const data = await apiRequest("/api/loan-requests", {
      method: "POST",
      body: JSON.stringify({ amount, purpose })
    });
    $("loan-form").reset();
    setAccountMessage("", data.requestId ? `Loan request submitted (ref: ${data.requestId}).` : "Loan request submitted.");
    await refreshAccount();
  } catch (err) {
    setAccountMessage(err.message);
  }
});

$("logout-button").addEventListener("click", async () => {
  try {
    await apiRequest("/api/auth/logout", { method: "POST" });
  } catch {
    // Ignore upstream logout errors and clear local session.
  }
  sessionToken = "";
  $("login").textContent = "Log in";
  showAccountView("login");
  setAccountMessage("", "Signed out.");
});

$("id-front").addEventListener("change", (event) => setImagePreview(event.target.files[0], "front-preview"));
$("id-back").addEventListener("change", (event) => setImagePreview(event.target.files[0], "back-preview"));

$("phone-number").addEventListener("input", () => {
  smsCodeSent = false;
  smsChallengeToken = "";
  smsVerifiedPhone = "";
  stopSmsCooldown(false);
  $("sms-code").value = "";
  $("sms-code").disabled = true;
  $("send-sms-code").disabled = false;
  $("send-sms-code").textContent = "Send code";
  if ($("sms-status")) $("sms-status").textContent = "";
});

$("send-sms-code").addEventListener("click", async () => {
  if (smsCooldownTimer) return;
  const phone = value("phone-number").replace(/\s/g, "");
  if (!/^0[17]\d{8}$/.test(phone) && !/^\+?254[17]\d{8}$/.test(phone)) {
    showError("Enter a valid phone number in Step 1 first (e.g. 0712345678).");
    return;
  }
  errorMessage.textContent = "";
  $("send-sms-code").disabled = true;
  $("send-sms-code").textContent = "Sending…";
  if ($("sms-status")) $("sms-status").textContent = "";
  let sentOk = false;
  try {
    const res = await fetch("/api/sms/send-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.challengeToken) {
      $("send-sms-code").textContent = smsCodeSent ? "Resend code" : "Send code";
      showError(typeof data.error === "string" ? data.error : "Could not send the SMS code.");
      return;
    }
    sentOk = true;
    smsCodeSent = true;
    smsChallengeToken = data.challengeToken;
    smsVerifiedPhone = "";
    $("sms-code").disabled = false;
    $("sms-code").value = "";
    if ($("sms-status")) $("sms-status").textContent = data.message || "Verification code sent by SMS.";
    startSmsCooldown(30);
    $("sms-code").focus();
  } catch {
    $("send-sms-code").textContent = smsCodeSent ? "Resend code" : "Send code";
    showError("Could not reach the SMS service. Please try again.");
  } finally {
    if (!sentOk) $("send-sms-code").disabled = false;
  }
});

$("email-address").addEventListener("input", () => {
  emailCodeSent = false;
  emailVerifiedAddress = "";
  stopEmailCooldown(false);
  $("email-code").value = "";
  $("email-code").disabled = true;
  $("send-email-code").disabled = false;
  $("send-email-code").textContent = "Send code";
  if ($("email-status")) $("email-status").textContent = "";
});

$("send-email-code").addEventListener("click", async () => {
  if (emailCooldownTimer) return;
  const email = value("email-address").toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    showError("Enter a valid email address first.");
    return;
  }
  errorMessage.textContent = "";
  $("send-email-code").disabled = true;
  $("send-email-code").textContent = "Sending…";
  if ($("email-status")) $("email-status").textContent = "";
  let sentOk = false;
  try {
    const res = await fetch("/api/email/send-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      $("send-email-code").textContent = emailCodeSent ? "Resend code" : "Send code";
      showError(typeof data.error === "string" ? data.error : "Could not send the email verification code.");
      return;
    }
    sentOk = true;
    emailCodeSent = true;
    emailVerifiedAddress = "";
    $("email-code").disabled = false;
    $("email-code").value = "";
    if ($("email-status")) $("email-status").textContent = data.message || "Verification code sent to your email.";
    startEmailCooldown(30);
    $("email-code").focus();
  } catch {
    $("send-email-code").textContent = emailCodeSent ? "Resend code" : "Send code";
    showError("Could not reach the email verification service. Please try again.");
  } finally {
    if (!sentOk) $("send-email-code").disabled = false;
  }
});

$("verify-captcha").addEventListener("click", () => {
  waitBriefly(() => {
    humanCheckPassed = true;
    $("verify-captcha").disabled = true;
    $("verify-captcha").textContent = "Verification complete";
    errorMessage.textContent = "";
  }, 300);
});

$("start-camera").addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    showError("Camera access is not available here. Choose a selfie photo instead.");
    $("selfie-fallback").hidden = false;
    return;
  }
  try {
    stopCamera();
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
    $("camera").srcObject = cameraStream;
    $("camera").hidden = false;
    $("take-photo").hidden = false;
    $("selfie-preview").hidden = true;
    $("selfie-fallback").hidden = true;
    facePreviewUrl = "";
    $("start-camera").textContent = "Restart camera";
    errorMessage.textContent = "";
  } catch {
    showError("The camera could not open. You can choose a selfie photo instead.");
    $("selfie-fallback").hidden = false;
  }
});

$("take-photo").addEventListener("click", () => {
  const video = $("camera");
  if (!video.videoWidth || !video.videoHeight) {
    showError("The camera is still starting. Try again in a moment.");
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) {
      showError("The local camera preview could not be created. Please try again.");
      return;
    }
    revokePreview("selfie-preview");
    facePreviewUrl = URL.createObjectURL(blob);
    previewUrls.set("selfie-preview", facePreviewUrl);
    $("selfie-preview").src = facePreviewUrl;
    $("selfie-preview").hidden = false;
    stopCamera();
    $("start-camera").textContent = "Retake photo";
  }, "image/jpeg", 0.85);
});

$("selfie-file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (!file) return;
  setImagePreview(file, "selfie-preview");
  const url = previewUrls.get("selfie-preview");
  facePreviewUrl = url || "";
});

$("theme-toggle").addEventListener("click", () => {
  const root = document.documentElement;
  const isDark = root.dataset.theme === "dark" ||
    (!root.dataset.theme && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const nextTheme = isDark ? "light" : "dark";
  root.dataset.theme = nextTheme;
  $("theme-toggle").textContent = nextTheme === "dark" ? "Light mode" : "Dark mode";
  $("theme-toggle").setAttribute("aria-label", `Switch to ${nextTheme === "dark" ? "light" : "dark"} theme`);
  $("theme-toggle").setAttribute("aria-pressed", String(nextTheme === "dark"));
});

window.addEventListener("beforeunload", () => {
  stopCamera();
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
});
