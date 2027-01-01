import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";

const SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/forms.body",
  "https://www.googleapis.com/auth/forms.body.readonly",
  "https://www.googleapis.com/auth/forms.responses.readonly"
];

const $ = (id) => document.getElementById(id);

let auth = null;
let provider = null;
let initPromise = null;
let isSigningIn = false;
let isCheckingAuth = true;
let needsAuth = true;
let cachedAccessToken = null;
let currentUser = null;
let activeForms = [];
let selectedFormId = "";
let activeResponderUri = "";
let activeFolderUrl = "";
let pendingConfirmAction = null;

function syncGoogleContext() {
  window.smtGoogleContext = {
    formId: selectedFormId || "",
    folderUrl: safeExternalUrl(activeFolderUrl) || ""
  };
}

function safeExternalUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

function setFormsMessage(error = "", status = "") {
  const errEl = $("forms-error");
  const statusEl = $("forms-status");
  if (errEl) errEl.textContent = error;
  if (statusEl) statusEl.textContent = status;
  if (error && errEl) errEl.focus();
}

function setStepGoogleStatus(error = "", status = "") {
  const errEl = $("step-google-error");
  const statusEl = $("step-google-status");
  if (errEl) errEl.textContent = error;
  if (statusEl) statusEl.textContent = status;
}

function renderAuthViews() {
  const checkingView = $("forms-checking");
  const signedOutView = $("forms-signed-out");
  const signedInView = $("forms-signed-in");

  if (checkingView) checkingView.hidden = !isCheckingAuth;
  if (signedOutView) signedOutView.hidden = isCheckingAuth || !needsAuth;
  if (signedInView) signedInView.hidden = isCheckingAuth || needsAuth;

  const userEmailEl = $("google-user-email");
  if (userEmailEl) {
    userEmailEl.textContent = currentUser?.email || currentUser?.displayName || "";
  }

  const stepSignedOut = $("step-google-signed-out");
  const stepSignedIn = $("step-google-signed-in");
  if (stepSignedOut) stepSignedOut.hidden = !needsAuth;
  if (stepSignedIn) stepSignedIn.hidden = needsAuth;

  const stepFormLink = $("step-active-form-link");
  if (stepFormLink) {
    const safeUrl = safeExternalUrl(activeResponderUri);
    stepFormLink.hidden = !safeUrl;
    if (safeUrl) stepFormLink.href = safeUrl;
  }
}

function hideConfirmBar() {
  pendingConfirmAction = null;
  const bar = $("forms-confirm-bar");
  if (bar) bar.hidden = true;
}

function showConfirmBar(message, confirmLabel, onConfirm) {
  const bar = $("forms-confirm-bar");
  const text = $("forms-confirm-text");
  const proceed = $("forms-confirm-proceed");
  if (!bar || !text || !proceed) return;
  text.textContent = message;
  proceed.textContent = confirmLabel;
  pendingConfirmAction = onConfirm;
  bar.hidden = false;
  proceed.focus();
}

async function ensureFirebaseAuth() {
  if (auth && provider) return true;
  if (initPromise) return await initPromise;

  initPromise = (async () => {
    try {
      const res = await fetch("/api/google/config");
      if (!res.ok) throw new Error("Google sign-in is not configured.");
      const config = await res.json();
      const app = initializeApp(config);
      auth = getAuth(app);
      provider = new GoogleAuthProvider();
      SCOPES.forEach((scope) => provider.addScope(scope));

      onAuthStateChanged(auth, (user) => {
        if (user) {
          currentUser = user;
          if (cachedAccessToken) {
            isCheckingAuth = false;
            needsAuth = false;
            renderAuthViews();
          } else if (!isSigningIn) {
            cachedAccessToken = null;
            isCheckingAuth = false;
            needsAuth = true;
            renderAuthViews();
          }
        } else {
          currentUser = null;
          cachedAccessToken = null;
          activeForms = [];
          selectedFormId = "";
          activeResponderUri = "";
          isCheckingAuth = false;
          needsAuth = true;
          renderAuthViews();
        }
      });
      return true;
    } catch {
      isCheckingAuth = false;
      needsAuth = true;
      renderAuthViews();
      return false;
    }
  })();

  return await initPromise;
}

async function googleSignIn() {
  const ready = await ensureFirebaseAuth();
  if (!ready || !auth || !provider) {
    throw new Error("Google sign-in is not configured on this server yet.");
  }
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error("Could not retrieve a Google access token. Please try again.");
    }
    currentUser = result.user;
    cachedAccessToken = credential.accessToken;
    isCheckingAuth = false;
    needsAuth = false;
    renderAuthViews();
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

async function googleLogout() {
  cachedAccessToken = null;
  currentUser = null;
  activeForms = [];
  selectedFormId = "";
  activeResponderUri = "";
  activeFolderUrl = "";
  syncGoogleContext();
  needsAuth = true;
  hideConfirmBar();
  const stats = $("forms-submission-stats");
  if (stats) {
    stats.replaceChildren();
    stats.hidden = true;
  }
  if (auth) {
    try {
      await signOut(auth);
    } catch {
      // Token is already cleared in memory.
    }
  }
  renderAuthViews();
}

async function workspaceFetch(url, options = {}) {
  if (!cachedAccessToken) {
    needsAuth = true;
    renderAuthViews();
    const err = new Error("Sign in with Google to continue.");
    err.status = 401;
    throw err;
  }

  const headers = {
    Authorization: `Bearer ${cachedAccessToken}`,
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {})
  };

  const response = await fetch(url, { ...options, headers });
  if (response.status === 401) {
    cachedAccessToken = null;
    needsAuth = true;
    renderAuthViews();
    const err = new Error("Your Google session expired. Sign in with Google again.");
    err.status = 401;
    throw err;
  }

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(typeof data.error === "string" ? data.error : "Google Workspace request failed.");
    err.status = response.status;
    throw err;
  }
  return data;
}

async function downloadDriveFile(fileId, suggestedName) {
  if (!cachedAccessToken) {
    needsAuth = true;
    renderAuthViews();
    setFormsMessage("Sign in with Google to download files.");
    return;
  }
  setFormsMessage("", `Downloading ${suggestedName}…`);
  try {
    const response = await fetch(`/api/workspace/drive/files/${encodeURIComponent(fileId)}/download`, {
      headers: { Authorization: `Bearer ${cachedAccessToken}` }
    });
    if (response.status === 401) {
      cachedAccessToken = null;
      needsAuth = true;
      renderAuthViews();
      setFormsMessage("Your Google session expired. Sign in with Google again.");
      return;
    }
    if (!response.ok) {
      throw new Error("Could not download that file from Google Drive.");
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = suggestedName || "download";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    setFormsMessage("", "");
  } catch (err) {
    setFormsMessage(err.message);
  }
}

function createSafeLink(href, text, className = "quiet inline-action") {
  const safe = safeExternalUrl(href);
  if (!safe) return null;
  const link = document.createElement("a");
  link.href = safe;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = className;
  link.textContent = text;
  return link;
}

function renderFormsSelect() {
  const select = $("forms-select");
  if (!select) return;
  select.replaceChildren();
  if (!activeForms.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No Google Forms found";
    select.append(opt);
    selectedFormId = "";
    activeResponderUri = "";
    renderAuthViews();
    return;
  }
  activeForms.forEach((form) => {
    const opt = document.createElement("option");
    opt.value = form.id;
    opt.textContent = form.name;
    select.append(opt);
  });
  if (!selectedFormId || !activeForms.some((f) => f.id === selectedFormId)) {
    selectedFormId = activeForms[0].id;
  }
  select.value = selectedFormId;
}

function updateActiveFormLinks(formInfo) {
  const linksWrap = $("active-form-links");
  if (!linksWrap) return;
  linksWrap.replaceChildren();

  const responderUrl = safeExternalUrl(formInfo?.responderUri || "");
  activeResponderUri = responderUrl;
  const editUrl = safeExternalUrl(formInfo?.editUrl || "");

  const openLink = createSafeLink(responderUrl, "Open live Google Form ↗", "button-link");
  if (openLink) linksWrap.append(openLink);

  const editLink = createSafeLink(editUrl, "Edit in Google Forms", "quiet button-link");
  if (editLink) linksWrap.append(editLink);

  renderAuthViews();
}

function renderSubmissionStats(responses) {
  const stats = $("forms-submission-stats");
  if (!stats) return;
  stats.replaceChildren();
  if (!selectedFormId) {
    stats.hidden = true;
    return;
  }
  const totalCount = Array.isArray(responses) ? responses.length : 0;
  const userEmail = String(currentUser?.email || "").trim().toLowerCase();
  const items = [["Total submissions", String(totalCount)]];
  if (userEmail) {
    const mineCount = responses.filter(
      (entry) => String(entry?.respondentEmail || "").trim().toLowerCase() === userEmail
    ).length;
    items.push(["Your submissions", String(mineCount)]);
  }
  items.forEach(([label, value]) => {
    const card = document.createElement("div");
    card.className = "stat-card";
    const labelEl = document.createElement("span");
    labelEl.className = "stat-label";
    labelEl.textContent = label;
    const valEl = document.createElement("span");
    valEl.className = "stat-value";
    valEl.textContent = value;
    card.append(labelEl, valEl);
    stats.append(card);
  });
  stats.hidden = false;
}

function renderResponses(responses) {
  const container = $("forms-responses-list");
  if (!container) return;
  container.replaceChildren();
  renderSubmissionStats(responses);

  if (!selectedFormId) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Select or create a Google Form to view responses.";
    container.append(empty);
    return;
  }

  if (!responses.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No responses submitted to this form yet.";
    container.append(empty);
    return;
  }

  responses.forEach((entry, idx) => {
    const card = document.createElement("article");
    card.className = "response-card";

    const header = document.createElement("div");
    header.className = "response-header";
    const title = document.createElement("strong");
    title.textContent = `Response #${responses.length - idx}`;
    const time = document.createElement("span");
    time.className = "response-meta";
    time.textContent = formatDate(entry.submittedAt);
    header.append(title, time);
    card.append(header);

    if (entry.respondentEmail) {
      const emailRow = document.createElement("p");
      emailRow.className = "response-row";
      const label = document.createElement("strong");
      label.textContent = "Email: ";
      emailRow.append(label, document.createTextNode(entry.respondentEmail));
      card.append(emailRow);
    }

    entry.answers.forEach((ans) => {
      const row = document.createElement("p");
      row.className = "response-row";
      const label = document.createElement("strong");
      label.textContent = `${ans.label}: `;
      row.append(label);

      if (ans.values?.length) {
        row.append(document.createTextNode(ans.values.join(", ")));
      }
      if (ans.files?.length) {
        ans.files.forEach((file) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "quiet inline-action";
          btn.textContent = `Download ${file.fileName}`;
          btn.addEventListener("click", () => downloadDriveFile(file.fileId, file.fileName));
          row.append(document.createTextNode(" "), btn);
        });
      }
      card.append(row);
    });

    container.append(card);
  });
}

function renderUploads(folder, files) {
  const container = $("forms-uploads-list");
  if (!container) return;
  container.replaceChildren();

  activeFolderUrl = safeExternalUrl(folder?.webViewLink || "");
  syncGoogleContext();
  if (folder?.webViewLink) {
    const folderBar = document.createElement("div");
    folderBar.className = "folder-bar";
    const folderLabel = document.createElement("span");
    folderLabel.textContent = `Folder: ${folder.name}`;
    const folderLink = createSafeLink(folder.webViewLink, "Open in Drive ↗", "quiet inline-action");
    folderBar.append(folderLabel);
    if (folderLink) folderBar.append(folderLink);
    container.append(folderBar);
  }

  if (!files.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No files uploaded to Google Drive yet. Complete the 6-step application to upload ID photos and a selfie.";
    container.append(empty);
    return;
  }

  files.forEach((file) => {
    const card = document.createElement("article");
    card.className = "upload-card";

    const info = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = file.name;
    const meta = document.createElement("span");
    meta.className = "response-meta";
    meta.textContent = `${formatBytes(file.size)} · ${formatDate(file.createdTime)}`;
    info.append(name, document.createElement("br"), meta);

    const actions = document.createElement("div");
    actions.className = "upload-actions";

    const viewLink = createSafeLink(file.webViewLink, "View", "quiet inline-action");
    if (viewLink) actions.append(viewLink);

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "quiet inline-action";
    dlBtn.textContent = "Download";
    dlBtn.addEventListener("click", () => downloadDriveFile(file.id, file.name));
    actions.append(dlBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "quiet inline-action danger-text";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => {
      showConfirmBar(
        `Delete “${file.name}” from Google Drive? This action cannot be undone.`,
        "Delete file",
        async () => {
          hideConfirmBar();
          setFormsMessage("", "Deleting file…");
          try {
            await workspaceFetch(`/api/workspace/drive/files/${encodeURIComponent(file.id)}`, {
              method: "DELETE"
            });
            setFormsMessage("", "File deleted from Google Drive.");
            await loadUploads();
          } catch (err) {
            setFormsMessage(err.message);
          }
        }
      );
    });
    actions.append(delBtn);

    card.append(info, actions);
    container.append(card);
  });
}

async function loadResponsesForSelectedForm() {
  syncGoogleContext();
  if (!selectedFormId) {
    renderResponses([]);
    updateActiveFormLinks(null);
    return;
  }
  const container = $("forms-responses-list");
  if (container) {
    container.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "empty-state";
    loading.textContent = "Loading form responses…";
    container.append(loading);
  }
  try {
    const data = await workspaceFetch(`/api/workspace/forms/${encodeURIComponent(selectedFormId)}/responses`);
    updateActiveFormLinks(data.form);
    renderResponses(Array.isArray(data.responses) ? data.responses : []);
  } catch (err) {
    setFormsMessage(err.message);
    renderResponses([]);
  }
}

async function loadUploads() {
  const container = $("forms-uploads-list");
  if (container) {
    container.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "empty-state";
    loading.textContent = "Loading Drive uploads…";
    container.append(loading);
  }
  try {
    const data = await workspaceFetch("/api/workspace/uploads");
    renderUploads(data.folder, Array.isArray(data.files) ? data.files : []);
  } catch (err) {
    setFormsMessage(err.message);
    renderUploads(null, []);
  }
}

async function loadFormsAndData() {
  setFormsMessage("", "Loading Google Forms…");
  try {
    const data = await workspaceFetch("/api/workspace/forms");
    activeForms = Array.isArray(data.forms) ? data.forms : [];
    renderFormsSelect();
    await Promise.all([loadResponsesForSelectedForm(), loadUploads()]);
    setFormsMessage("", "");
  } catch (err) {
    setFormsMessage(err.message);
  }
}

async function fileToBase64(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error("Could not read one of the selected image files."));
    reader.readAsDataURL(blob);
  });
}

async function collectApplicationUploads() {
  const files = [];
  const frontFile = $("id-front")?.files?.[0];
  if (frontFile) {
    files.push({
      label: "id_front",
      name: frontFile.name || "id-front.jpg",
      mimeType: frontFile.type || "image/jpeg",
      dataBase64: await fileToBase64(frontFile)
    });
  }
  const backFile = $("id-back")?.files?.[0];
  if (backFile) {
    files.push({
      label: "id_back",
      name: backFile.name || "id-back.jpg",
      mimeType: backFile.type || "image/jpeg",
      dataBase64: await fileToBase64(backFile)
    });
  }
  const selfieFile = $("selfie-file")?.files?.[0];
  if (selfieFile) {
    files.push({
      label: "selfie",
      name: selfieFile.name || "selfie.jpg",
      mimeType: selfieFile.type || "image/jpeg",
      dataBase64: await fileToBase64(selfieFile)
    });
  } else {
    const selfiePreview = $("selfie-preview");
    if (selfiePreview?.src && selfiePreview.src.startsWith("blob:")) {
      const blob = await fetch(selfiePreview.src).then((r) => r.blob());
      files.push({
        label: "selfie",
        name: "selfie.jpg",
        mimeType: blob.type || "image/jpeg",
        dataBase64: await fileToBase64(blob)
      });
    }
  }
  return files;
}

async function handleGoogleSignInClick(source) {
  if (source === "step") {
    setStepGoogleStatus("", "Opening Google sign-in…");
  } else {
    setFormsMessage("", "Opening Google sign-in…");
  }
  try {
    await googleSignIn();
    await loadFormsAndData();
    if (source === "step") {
      setStepGoogleStatus("", "Signed in to Google. Ready to upload your files and open the form.");
    }
  } catch (err) {
    const message =
      err?.code === "auth/popup-closed-by-user" || err?.code === "auth/cancelled-popup-request"
        ? "Sign-in was cancelled. Allow pop-ups and try again."
        : err?.message || "Google sign-in failed. Please try again.";
    if (source === "step") {
      setStepGoogleStatus(message, "");
    } else {
      setFormsMessage(message, "");
    }
  }
}

function showWorkspaceTab(tabName) {
  $("forms-panel-responses").hidden = tabName !== "responses";
  $("forms-panel-uploads").hidden = tabName !== "uploads";
  document.querySelectorAll("[data-forms-tab]").forEach((btn) => {
    const active = btn.dataset.formsTab === tabName;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
}

function wireEvents() {
  const dialog = $("forms-dialog");
  $("open-forms")?.addEventListener("click", async () => {
    hideConfirmBar();
    dialog.showModal();
    await ensureFirebaseAuth();
    renderAuthViews();
    if (cachedAccessToken) {
      await loadFormsAndData();
    }
  });

  $("forms-close")?.addEventListener("click", () => {
    hideConfirmBar();
    dialog.close();
  });

  $("google-signin-btn")?.addEventListener("click", () => handleGoogleSignInClick("modal"));
  $("step-google-signin-btn")?.addEventListener("click", () => handleGoogleSignInClick("step"));
  $("google-signout-btn")?.addEventListener("click", googleLogout);

  $("forms-refresh")?.addEventListener("click", loadFormsAndData);
  $("forms-select")?.addEventListener("change", async (event) => {
    selectedFormId = event.target.value;
    await loadResponsesForSelectedForm();
  });

  $("forms-create-btn")?.addEventListener("click", () => {
    showConfirmBar(
      "Create a new Google Form titled “SMT Wallet — Account Opening Application” in your Google Drive?",
      "Create form",
      async () => {
        hideConfirmBar();
        setFormsMessage("", "Creating Google Form…");
        try {
          const data = await workspaceFetch("/api/workspace/forms", {
            method: "POST",
            body: JSON.stringify({ title: "SMT Wallet — Account Opening Application" })
          });
          if (data.form?.id) {
            selectedFormId = data.form.id;
            activeResponderUri = data.form.responderUri || "";
          }
          await loadFormsAndData();
          setFormsMessage("", "Google Form created with all account-opening fields.");
        } catch (err) {
          setFormsMessage(err.message);
        }
      }
    );
  });

  $("forms-confirm-cancel")?.addEventListener("click", hideConfirmBar);
  $("forms-confirm-proceed")?.addEventListener("click", async () => {
    const action = pendingConfirmAction;
    if (action) await action();
  });

  document.querySelectorAll("[data-forms-tab]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tab = btn.dataset.formsTab;
      showWorkspaceTab(tab);
      if (cachedAccessToken) {
        if (tab === "responses") await loadResponsesForSelectedForm();
        if (tab === "uploads") await loadUploads();
      }
    });
  });

  $("step-upload-drive-btn")?.addEventListener("click", async () => {
    const button = $("step-upload-drive-btn");
    const resultBox = $("step-upload-results");
    if (resultBox) {
      resultBox.replaceChildren();
      resultBox.hidden = true;
    }
    setStepGoogleStatus("", "Uploading files to Google Drive…");
    button.disabled = true;

    try {
      const files = await collectApplicationUploads();
      const payload = {
        fullName: $("full-name")?.value?.trim() || "",
        kraPin: $("kra-pin")?.value?.trim().toUpperCase() || "",
        idNumber: $("id-number")?.value?.trim() || "",
        certificateNumber: $("certificate-number")?.value?.trim() || "",
        phoneNumber: $("phone-number")?.value?.trim() || "",
        gender: $("gender")?.value?.trim() || "",
        homeLocation: $("home-location")?.value?.trim() || "",
        emailAddress: $("email-address")?.value?.trim() || "",
        files
      };

      const data = await workspaceFetch("/api/workspace/uploads", {
        method: "POST",
        body: JSON.stringify(payload)
      });

      setStepGoogleStatus("", "All uploads and application summary saved to Google Drive.");
      if (resultBox) {
        resultBox.hidden = false;
        const heading = document.createElement("strong");
        heading.textContent = "Saved to Google Drive";
        resultBox.append(heading);

        const list = document.createElement("div");
        list.className = "upload-result-links";
        (data.uploaded || []).forEach((item) => {
          const link = createSafeLink(item.webViewLink, `${item.label} ↗`, "quiet inline-action");
          if (link) list.append(link);
        });
        if (data.summaryFile?.webViewLink) {
          const sumLink = createSafeLink(data.summaryFile.webViewLink, "Application summary JSON ↗", "quiet inline-action");
          if (sumLink) list.append(sumLink);
        }
        if (data.folder?.webViewLink) {
          activeFolderUrl = safeExternalUrl(data.folder.webViewLink);
          syncGoogleContext();
          const folderLink = createSafeLink(data.folder.webViewLink, "Open uploads folder ↗", "quiet inline-action");
          if (folderLink) list.append(folderLink);
        }
        resultBox.append(list);
      }
      if (activeResponderUri) {
        const stepFormLink = $("step-active-form-link");
        if (stepFormLink) {
          stepFormLink.href = activeResponderUri;
          stepFormLink.hidden = false;
        }
      }
    } catch (err) {
      setStepGoogleStatus(err.message, "");
    } finally {
      button.disabled = false;
    }
  });
}

wireEvents();
ensureFirebaseAuth();
