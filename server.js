import crypto from "node:crypto";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const port = Number(process.env.PORT) || 3000;
const host = "0.0.0.0";

const memoryRateLimits = new Map();
const GENERIC_RESET_MSG = "If the number is registered, a code will be sent.";
const GENERIC_RECOVERY_MSG =
  "If the details match an account, your username recovery request is queued for review. Approval may take up to 20 minutes.";
const GENERIC_FAILURE_MSG =
  "We couldn’t complete that request. Check your details or try again later.";
const UPLOAD_FOLDER_NAME = "SMT Wallet Uploads";
const ALLOWED_UPLOAD_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const GOOGLE_ID_PATTERN = /^[a-zA-Z0-9_-]{5,128}$/;
const EPHEMERAL_OTP_SECRET = crypto.randomBytes(32).toString("hex");
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const consumedOtpNonces = new Map();
const otpAttemptCounts = new Map();

app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use("/api/workspace/uploads", express.json({ limit: "25mb" }));
app.use("/api/applications/submit", express.json({ limit: "25mb" }));
app.use(express.json({ limit: "32kb" }));

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function isValidPhone(value) {
  return typeof value === "string" && /^\+[1-9]\d{7,14}$/.test(value);
}

function isValidEmail(value) {
  return typeof value === "string" && value.length <= 254 && /^\S+@\S+\.\S+$/.test(value);
}

function isValidUsername(value) {
  return typeof value === "string" && /^[a-z0-9._-]{3,48}$/.test(value);
}

function isValidGoogleId(value) {
  return typeof value === "string" && GOOGLE_ID_PATTERN.test(value.trim());
}

function normalizeName(value) {
  return typeof value === "string" ? value.trim().normalize("NFKC").toLowerCase() : "";
}

function sanitizeSafeHttpsUrl(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function sanitizeFilename(name, fallback) {
  const cleaned = String(name || "")
    .replace(/[\r\n"\\/]/g, "_")
    .replace(/[^\w.\- ()]/g, "_")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function cleanEnvValue(value) {
  return typeof value === "string" ? value.trim().replace(/^['"]|['"]$/g, "").trim() : "";
}

function getSafeSupabaseUrl(rawUrl) {
  let cleaned = cleanEnvValue(rawUrl);
  if (!cleaned) return { url: "", reason: "missing_url" };
  if (/^postgres(ql)?:\/\//i.test(cleaned)) {
    return { url: "", reason: "postgres_url" };
  }
  if (!/^https?:\/\//i.test(cleaned) && /^[a-z0-9-]+\.supabase\.co\/?$/i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "https:") return { url: "", reason: "invalid_url" };
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "169.254.169.254" ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    ) {
      return { url: "", reason: "invalid_url" };
    }
    return { url: parsed.origin + parsed.pathname.replace(/\/+$/, ""), reason: "" };
  } catch {
    return { url: "", reason: "invalid_url" };
  }
}

function getSupabaseConfig() {
  const rawUrl =
    process.env.SUPABASE_URL ||
    process.env.SUPABASE_PROJECT_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    "";
  const { url, reason: urlReason } = getSafeSupabaseUrl(rawUrl);
  const apiKey = cleanEnvValue(
    process.env.SUPABASE_ANON_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      ""
  );
  const serviceRoleKey = cleanEnvValue(
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || ""
  );

  let error = "";
  if (!url) {
    if (urlReason === "postgres_url") {
      error =
        "SUPABASE_URL must be your HTTPS Project URL (https://your-project.supabase.co), not a Postgres database URL.";
    } else if (urlReason === "invalid_url") {
      error = "SUPABASE_URL must be a valid https:// Supabase Project URL (from Project Settings → API).";
    } else {
      error = "SUPABASE_URL is missing in Secrets (use https://your-project.supabase.co from Project Settings → API).";
    }
  } else if (!apiKey) {
    error = "SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY) is missing in Secrets.";
  }

  return {
    url,
    apiKey,
    serviceRoleKey,
    ready: Boolean(url && apiKey),
    error
  };
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || "unknown";
}

function checkMemoryRateLimit(bucket, limit, windowSeconds) {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  if (memoryRateLimits.size > 5000) {
    for (const [key, entry] of memoryRateLimits.entries()) {
      if (now - entry.startedAt > windowMs) memoryRateLimits.delete(key);
    }
  }
  const existing = memoryRateLimits.get(bucket);
  if (!existing || now - existing.startedAt >= windowMs) {
    memoryRateLimits.set(bucket, { startedAt: now, attempts: 1 });
    return true;
  }
  existing.attempts += 1;
  return existing.attempts <= limit;
}

async function serviceRequest(config, apiPath, init = {}) {
  return await fetch(`${config.url}${apiPath}`, {
    ...init,
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": "application/json",
      ...init.headers
    }
  });
}

async function withinRateLimit(config, req, purpose, limit, windowSeconds, identity = "") {
  const bucket = sha256(`${purpose}:${clientIp(req)}:${identity}`);
  if (!checkMemoryRateLimit(bucket, limit, windowSeconds)) return false;
  if (!config.serviceRoleKey) return true;
  try {
    const result = await serviceRequest(config, "/rest/v1/rpc/consume_rate_limit", {
      method: "POST",
      body: JSON.stringify({ p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds })
    });
    if (!result.ok) return true;
    return Boolean(await result.json());
  } catch {
    return true;
  }
}

async function callEdgeFunction(config, fnName, payload, bearerToken) {
  const headers = {
    apikey: config.apiKey,
    "Content-Type": "application/json"
  };
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  return await fetch(`${config.url}/functions/v1/${fnName}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
}

function extractBearer(req) {
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return "";
  const token = header.slice(7).trim();
  return token && token.length <= 4096 ? token : "";
}

async function authenticateUser(config, token) {
  if (!token) return null;
  try {
    const result = await fetch(`${config.url}/auth/v1/user`, {
      headers: {
        apikey: config.apiKey,
        Authorization: `Bearer ${token}`
      }
    });
    if (!result.ok) return null;
    const user = await result.json();
    return user?.id ? user : null;
  } catch {
    return null;
  }
}

function requireConfig(res) {
  const config = getSupabaseConfig();
  if (!config.ready) {
    res.status(503).json({ error: config.error || "Account services are not configured yet." });
    return null;
  }
  return config;
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function findOrCreateUploadFolder(googleToken) {
  const q = encodeURIComponent(
    `name = '${UPLOAD_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink)&pageSize=1`,
    { headers: { Authorization: `Bearer ${googleToken}` } }
  );
  if (!searchRes.ok) {
    const status = searchRes.status;
    throw Object.assign(new Error("Could not access Google Drive folder."), { status });
  }
  const searchData = await safeJson(searchRes);
  if (Array.isArray(searchData?.files) && searchData.files[0]?.id) {
    return searchData.files[0];
  }

  const createRes = await fetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${googleToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        name: UPLOAD_FOLDER_NAME,
        mimeType: "application/vnd.google-apps.folder"
      })
    }
  );
  if (!createRes.ok) {
    const status = createRes.status;
    throw Object.assign(new Error("Could not create Google Drive uploads folder."), { status });
  }
  return await safeJson(createRes);
}

async function uploadMultipartToDrive(googleToken, { name, mimeType, buffer, parentId }) {
  const boundary = `smt_${crypto.randomBytes(12).toString("hex")}`;
  const metadata = JSON.stringify({
    name: sanitizeFilename(name, "upload.bin"),
    parents: parentId ? [parentId] : undefined
  });

  const prefix = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${metadata}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    "utf8"
  );
  const suffix = Buffer.from(`\r\n--${boundary}--`, "utf8");
  const body = Buffer.concat([prefix, buffer, suffix]);

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,createdTime,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${googleToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`
      },
      body
    }
  );
  if (!res.ok) {
    const status = res.status;
    throw Object.assign(new Error("Could not upload file to Google Drive."), { status });
  }
  return await safeJson(res);
}

function requireGoogleToken(req, res) {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json({ error: "Sign in with Google to continue." });
    return "";
  }
  return token;
}

function forwardGoogleStatus(res, status, fallbackMessage) {
  if (status === 401 || status === 403) {
    return res.status(status).json({
      error:
        status === 401
          ? "Your Google session expired. Sign in with Google again."
          : "Permission denied by Google. Make sure you granted Drive and Forms access."
    });
  }
  return res.status(status >= 400 && status < 600 ? status : 502).json({
    error: fallbackMessage
  });
}

const ALLOWED_CORS_ORIGINS = new Set([
  "https://visualerra.site",
  "https://www.visualerra.site"
]);

app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  const expectedHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();

  if (origin) {
    let originUrl;
    try {
      originUrl = new URL(origin);
    } catch {
      return res.status(403).json({ error: "Invalid request origin." });
    }
    const isSameOrigin = Boolean(expectedHost && originUrl.host === expectedHost);
    const isAllowlisted = originUrl.protocol === "https:" && ALLOWED_CORS_ORIGINS.has(originUrl.origin);

    if (isAllowlisted) {
      res.setHeader("Access-Control-Allow-Origin", originUrl.origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    }

    if (req.method === "OPTIONS") {
      return isSameOrigin || isAllowlisted ? res.status(204).end() : res.status(403).end();
    }

    if (req.method !== "GET" && req.method !== "HEAD" && !isSameOrigin && !isAllowlisted) {
      return res.status(403).json({ error: "Cross-origin request blocked." });
    }
  } else if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  next();
});

// Public Firebase Web Config for client-side Google Workspace OAuth
app.get("/api/google/config", (_req, res) => {
  try {
    const configPath = path.join(__dirname, "firebase-applet-config.json");
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    res.json({
      apiKey: raw.apiKey || "",
      authDomain: raw.authDomain || "",
      projectId: raw.projectId || "",
      appId: raw.appId || "",
      storageBucket: raw.storageBucket || "",
      messagingSenderId: raw.messagingSenderId || ""
    });
  } catch {
    res.status(503).json({ error: "Google sign-in is not configured yet." });
  }
});

// List Google Forms from the signed-in user's Google Drive
app.get("/api/workspace/forms", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  try {
    const q = encodeURIComponent("mimeType = 'application/vnd.google-apps.form' and trashed = false");
    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime%20desc&pageSize=30&fields=files(id,name,modifiedTime,webViewLink)`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!driveRes.ok) {
      return forwardGoogleStatus(res, driveRes.status, "Could not load Google Forms from Drive.");
    }
    const data = await safeJson(driveRes);
    const files = Array.isArray(data?.files)
      ? data.files
          .filter((file) => isValidGoogleId(file?.id))
          .map((file) => ({
            id: file.id,
            name: String(file.name || "Untitled Form"),
            modifiedTime: String(file.modifiedTime || ""),
            webViewLink: sanitizeSafeHttpsUrl(file.webViewLink)
          }))
      : [];
    return res.json({ forms: files });
  } catch {
    return res.status(502).json({ error: "Could not load Google Forms from Drive." });
  }
});

// Create a new SMT Wallet Account Opening Google Form
app.post("/api/workspace/forms", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  const rawTitle = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const title = (rawTitle || "SMT Wallet — Account Opening Application").slice(0, 120);

  try {
    const createRes = await fetch("https://forms.googleapis.com/v1/forms", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        info: {
          title,
          documentTitle: title
        }
      })
    });
    if (!createRes.ok) {
      return forwardGoogleStatus(res, createRes.status, "Could not create the Google Form.");
    }
    const created = await safeJson(createRes);
    const formId = created?.formId;
    if (!isValidGoogleId(formId)) {
      return res.status(502).json({ error: "Google Forms did not return a valid form ID." });
    }

    const safeFormId = encodeURIComponent(formId);
    const questions = [
      { title: "Full name (as on your ID)", required: true, textQuestion: { paragraph: false } },
      { title: "KRA PIN", required: true, textQuestion: { paragraph: false } },
      { title: "National ID number", required: true, textQuestion: { paragraph: false } },
      { title: "ID certificate (serial) number", required: true, textQuestion: { paragraph: false } },
      { title: "Phone number registered with your ID", required: true, textQuestion: { paragraph: false } },
      {
        title: "Gender",
        required: true,
        choiceQuestion: {
          type: "RADIO",
          options: [{ value: "Female" }, { value: "Male" }, { value: "Other" }]
        }
      },
      { title: "Home location (County and town)", required: true, textQuestion: { paragraph: false } },
      { title: "Email address", required: true, textQuestion: { paragraph: false } },
      { title: "Front of ID upload link (or add a File Upload question in Google Forms)", required: false, textQuestion: { paragraph: false } },
      { title: "Back of ID upload link (or add a File Upload question in Google Forms)", required: false, textQuestion: { paragraph: false } },
      { title: "Selfie photo upload link (or add a File Upload question in Google Forms)", required: false, textQuestion: { paragraph: false } }
    ];

    const requests = [
      {
        updateFormInfo: {
          info: {
            description:
              "Open an SMT Wallet account. Submit your details below and upload your ID front, ID back, and selfie in Google Drive or via File Upload questions."
          },
          updateMask: "description"
        }
      },
      ...questions.map((question, index) => ({
        createItem: {
          item: {
            title: question.title,
            questionItem: {
              question: {
                required: question.required,
                ...(question.textQuestion ? { textQuestion: question.textQuestion } : {}),
                ...(question.choiceQuestion ? { choiceQuestion: question.choiceQuestion } : {})
              }
            }
          },
          location: { index }
        }
      }))
    ];

    const batchRes = await fetch(`https://forms.googleapis.com/v1/forms/${safeFormId}:batchUpdate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ requests })
    });
    if (!batchRes.ok) {
      return forwardGoogleStatus(res, batchRes.status, "Created the form, but could not add its questions.");
    }

    return res.status(201).json({
      form: {
        id: formId,
        name: title,
        responderUri: sanitizeSafeHttpsUrl(created.responderUri),
        editUrl: sanitizeSafeHttpsUrl(`https://docs.google.com/forms/d/${safeFormId}/edit`)
      }
    });
  } catch {
    return res.status(502).json({ error: "Could not create the Google Form." });
  }
});

// Fetch form metadata + all responses (including fileUploadAnswers)
app.get("/api/workspace/forms/:formId/responses", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  const formId = String(req.params.formId || "").trim();
  if (!isValidGoogleId(formId)) {
    return res.status(400).json({ error: "Invalid Google Form ID." });
  }
  const safeFormId = encodeURIComponent(formId);

  try {
    const [formRes, responsesRes] = await Promise.all([
      fetch(`https://forms.googleapis.com/v1/forms/${safeFormId}`, {
        headers: { Authorization: `Bearer ${token}` }
      }),
      fetch(`https://forms.googleapis.com/v1/forms/${safeFormId}/responses?pageSize=100`, {
        headers: { Authorization: `Bearer ${token}` }
      })
    ]);

    if (!formRes.ok) {
      return forwardGoogleStatus(res, formRes.status, "Could not load form details from Google Forms.");
    }
    if (!responsesRes.ok) {
      return forwardGoogleStatus(res, responsesRes.status, "Could not load responses from Google Forms.");
    }

    const formData = await safeJson(formRes);
    const responsesData = await safeJson(responsesRes);

    const questionMap = new Map();
    if (Array.isArray(formData?.items)) {
      for (const item of formData.items) {
        const questionId = item?.questionItem?.question?.questionId;
        if (questionId) {
          questionMap.set(questionId, String(item.title || "Untitled question"));
        }
        if (Array.isArray(item?.questionGroupItem?.questions)) {
          for (const subQ of item.questionGroupItem.questions) {
            if (subQ?.questionId) {
              questionMap.set(subQ.questionId, String(item.title || "Untitled question"));
            }
          }
        }
      }
    }

    const rawResponses = Array.isArray(responsesData?.responses) ? responsesData.responses : [];
    const responses = rawResponses.map((entry) => {
      const answers = [];
      const answerMap = entry?.answers && typeof entry.answers === "object" ? entry.answers : {};
      for (const [questionId, ans] of Object.entries(answerMap)) {
        const label = questionMap.get(questionId) || questionId;
        const textValues = Array.isArray(ans?.textAnswers?.answers)
          ? ans.textAnswers.answers.map((a) => String(a?.value || "")).filter(Boolean)
          : [];
        const fileUploads = Array.isArray(ans?.fileUploadAnswers?.answers)
          ? ans.fileUploadAnswers.answers
              .filter((f) => isValidGoogleId(f?.fileId))
              .map((f) => ({
                fileId: f.fileId,
                fileName: String(f.fileName || "Uploaded file"),
                mimeType: String(f.mimeType || "")
              }))
          : [];
        answers.push({
          label,
          values: textValues,
          files: fileUploads
        });
      }
      return {
        responseId: String(entry?.responseId || ""),
        submittedAt: String(entry?.lastSubmittedTime || entry?.createTime || ""),
        respondentEmail: String(entry?.respondentEmail || ""),
        answers
      };
    });

    return res.json({
      form: {
        id: formId,
        title: String(formData?.info?.title || "Untitled Form"),
        description: String(formData?.info?.description || ""),
        responderUri: sanitizeSafeHttpsUrl(formData?.responderUri),
        editUrl: sanitizeSafeHttpsUrl(`https://docs.google.com/forms/d/${safeFormId}/edit`)
      },
      responses
    });
  } catch {
    return res.status(502).json({ error: "Could not load responses from Google Forms." });
  }
});

// List real files in the user's SMT Wallet Uploads Drive folder
app.get("/api/workspace/uploads", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  try {
    const q = encodeURIComponent(
      `name = '${UPLOAD_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
    );
    const folderRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink)&pageSize=1`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!folderRes.ok) {
      return forwardGoogleStatus(res, folderRes.status, "Could not load uploads from Google Drive.");
    }
    const folderData = await safeJson(folderRes);
    const folder = Array.isArray(folderData?.files) ? folderData.files[0] : null;
    if (!folder?.id || !isValidGoogleId(folder.id)) {
      return res.json({ folder: null, files: [] });
    }

    const fileQuery = encodeURIComponent(`'${folder.id}' in parents and trashed = false`);
    const filesRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${fileQuery}&orderBy=createdTime%20desc&pageSize=100&fields=files(id,name,mimeType,size,createdTime,webViewLink)`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!filesRes.ok) {
      return forwardGoogleStatus(res, filesRes.status, "Could not list files inside the uploads folder.");
    }
    const filesData = await safeJson(filesRes);
    const files = Array.isArray(filesData?.files)
      ? filesData.files
          .filter((file) => isValidGoogleId(file?.id))
          .map((file) => ({
            id: file.id,
            name: String(file.name || "File"),
            mimeType: String(file.mimeType || ""),
            size: Number(file.size || 0),
            createdTime: String(file.createdTime || ""),
            webViewLink: sanitizeSafeHttpsUrl(file.webViewLink)
          }))
      : [];

    return res.json({
      folder: {
        id: folder.id,
        name: String(folder.name || UPLOAD_FOLDER_NAME),
        webViewLink: sanitizeSafeHttpsUrl(folder.webViewLink)
      },
      files
    });
  } catch {
    return res.status(502).json({ error: "Could not load uploads from Google Drive." });
  }
});

// Upload ID front, ID back, selfie, and application summary JSON to Google Drive
app.post("/api/workspace/uploads", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  const filesInput = Array.isArray(req.body?.files) ? req.body.files : [];
  if (filesInput.length > 5) {
    return res.status(400).json({ error: "Too many files in one upload." });
  }

  const details = {
    fullName: String(req.body?.fullName || "").trim().slice(0, 120),
    kraPin: String(req.body?.kraPin || "").trim().toUpperCase().slice(0, 20),
    idNumber: String(req.body?.idNumber || "").trim().slice(0, 20),
    certificateNumber: String(req.body?.certificateNumber || "").trim().slice(0, 30),
    phoneNumber: String(req.body?.phoneNumber || "").trim().slice(0, 25),
    gender: String(req.body?.gender || "").trim().slice(0, 20),
    homeLocation: String(req.body?.homeLocation || "").trim().slice(0, 120),
    emailAddress: String(req.body?.emailAddress || "").trim().slice(0, 254),
    submittedAt: new Date().toISOString()
  };

  const validatedFiles = [];
  for (const item of filesInput) {
    const mimeType = String(item?.mimeType || "").trim().toLowerCase();
    const dataBase64 = typeof item?.dataBase64 === "string" ? item.dataBase64.trim() : "";
    const label = sanitizeFilename(item?.label || "upload", "upload");
    const rawName = sanitizeFilename(item?.name || `${label}.jpg`, `${label}.jpg`);
    if (!ALLOWED_UPLOAD_MIMES.has(mimeType)) {
      return res.status(400).json({ error: "Only JPG, PNG, WebP, or GIF images can be uploaded." });
    }
    if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      return res.status(400).json({ error: "One of the uploaded files is invalid." });
    }
    const buffer = Buffer.from(dataBase64, "base64");
    if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: "Each image must be smaller than 5 MB." });
    }
    validatedFiles.push({ label, name: rawName, mimeType, buffer });
  }

  try {
    const folder = await findOrCreateUploadFolder(token);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const applicantSlug = sanitizeFilename(details.fullName || "applicant", "applicant").replace(/\s+/g, "_");
    const uploaded = [];

    for (const file of validatedFiles) {
      const saved = await uploadMultipartToDrive(token, {
        name: `${stamp}_${applicantSlug}_${file.label}_${file.name}`,
        mimeType: file.mimeType,
        buffer: file.buffer,
        parentId: folder.id
      });
      uploaded.push({
        label: file.label,
        id: saved.id,
        name: String(saved.name || file.name),
        webViewLink: sanitizeSafeHttpsUrl(saved.webViewLink)
      });
    }

    const summaryPayload = JSON.stringify(
      {
        ...details,
        uploads: uploaded.map((u) => ({ label: u.label, name: u.name, id: u.id, webViewLink: u.webViewLink }))
      },
      null,
      2
    );
    const summaryFile = await uploadMultipartToDrive(token, {
      name: `${stamp}_${applicantSlug}_application.json`,
      mimeType: "application/json",
      buffer: Buffer.from(summaryPayload, "utf8"),
      parentId: folder.id
    });

    return res.status(201).json({
      folder: {
        id: folder.id,
        name: String(folder.name || UPLOAD_FOLDER_NAME),
        webViewLink: sanitizeSafeHttpsUrl(folder.webViewLink)
      },
      uploaded,
      summaryFile: {
        id: summaryFile.id,
        name: String(summaryFile.name || "application.json"),
        webViewLink: sanitizeSafeHttpsUrl(summaryFile.webViewLink)
      }
    });
  } catch (err) {
    return forwardGoogleStatus(res, err?.status || 502, "Could not upload files to Google Drive.");
  }
});

// Download an uploaded file safely from Google Drive
app.get("/api/workspace/drive/files/:fileId/download", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  const fileId = String(req.params.fileId || "").trim();
  if (!isValidGoogleId(fileId)) {
    return res.status(400).json({ error: "Invalid Drive file ID." });
  }
  const safeFileId = encodeURIComponent(fileId);

  try {
    const metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${safeFileId}?fields=name,mimeType`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!metaRes.ok) {
      return forwardGoogleStatus(res, metaRes.status, "Could not access that Google Drive file.");
    }
    const meta = await safeJson(metaRes);
    const mediaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${safeFileId}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!mediaRes.ok) {
      return forwardGoogleStatus(res, mediaRes.status, "Could not download that Google Drive file.");
    }
    const arrayBuffer = await mediaRes.arrayBuffer();
    const safeName = sanitizeFilename(meta?.name || "download", "download");
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    res.send(Buffer.from(arrayBuffer));
  } catch {
    return res.status(502).json({ error: "Could not download that Google Drive file." });
  }
});

// Delete a Drive upload (only called after explicit user confirmation in the UI)
app.delete("/api/workspace/drive/files/:fileId", async (req, res) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;

  const fileId = String(req.params.fileId || "").trim();
  if (!isValidGoogleId(fileId)) {
    return res.status(400).json({ error: "Invalid Drive file ID." });
  }
  const safeFileId = encodeURIComponent(fileId);

  try {
    const delRes = await fetch(`https://www.googleapis.com/drive/v3/files/${safeFileId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!delRes.ok && delRes.status !== 204) {
      return forwardGoogleStatus(res, delRes.status, "Could not delete that Google Drive file.");
    }
    return res.json({ deleted: true });
  } catch {
    return res.status(502).json({ error: "Could not delete that Google Drive file." });
  }
});

function getOtpSecret() {
  const explicit = (process.env.OTP_SECRET || "").trim();
  if (explicit) return explicit;
  const smsToken = (process.env.MOBILESASA_API_TOKEN || "").trim();
  if (smsToken) return sha256(`smt-wallet-otp-v1:${smsToken}`);
  return EPHEMERAL_OTP_SECRET;
}

function getMobileSasaConfig() {
  const apiToken = (process.env.MOBILESASA_API_TOKEN || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  const senderID = (process.env.MOBILESASA_SENDER_ID || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .trim();
  return {
    apiToken,
    senderID,
    ready: Boolean(apiToken && senderID)
  };
}

function normalizeSmsPhone(rawPhone) {
  if (typeof rawPhone !== "string") return "";
  const compact = rawPhone.replace(/[\s\-()]/g, "");
  if (/^0[17]\d{8}$/.test(compact)) return `254${compact.slice(1)}`;
  if (/^\+254[17]\d{8}$/.test(compact)) return compact.slice(1);
  if (/^254[17]\d{8}$/.test(compact)) return compact;
  if (/^\+[1-9]\d{8,14}$/.test(compact)) return compact.slice(1);
  return "";
}

function hmacHex(secret, value) {
  return crypto.createHmac("sha256", secret).update(String(value)).digest("hex");
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

function pruneOtpMaps() {
  const now = Date.now();
  if (consumedOtpNonces.size > 5000) {
    for (const [nonce, expiresAt] of consumedOtpNonces.entries()) {
      if (now > expiresAt) consumedOtpNonces.delete(nonce);
    }
  }
  if (otpAttemptCounts.size > 5000) {
    for (const [nonce, entry] of otpAttemptCounts.entries()) {
      if (now > entry.expiresAt) otpAttemptCounts.delete(nonce);
    }
  }
}

function createOtpChallenge(phone, code) {
  const secret = getOtpSecret();
  const nonce = crypto.randomBytes(16).toString("hex");
  const expiresAt = Date.now() + OTP_TTL_MS;
  const codeHash = hmacHex(secret, `${nonce}:${phone}:${code}`);
  const payload = Buffer.from(JSON.stringify({ n: nonce, p: phone, e: expiresAt, h: codeHash }), "utf8").toString(
    "base64url"
  );
  const signature = hmacHex(secret, payload);
  return `${payload}.${signature}`;
}

async function sendMobileSasaSms(config, { phone, message }) {
  const response = await fetch("https://api.mobilesasa.com/v1/send/message", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      senderID: config.senderID,
      phone,
      message
    })
  });
  const payload = await safeJson(response);
  if (!response.ok || payload?.status === false) {
    const code = String(payload?.responseCode || "").trim();
    const rawDetail = typeof payload?.message === "string" ? payload.message.trim().slice(0, 140) : "";
    console.warn(`[MobileSasa] Send failed: http=${response.status} code=${code || "none"} detail=${rawDetail || "none"}`);

    if (response.status === 401 || code === "0401") {
      throw Object.assign(
        new Error("MobileSasa rejected the API token (401). Check MOBILESASA_API_TOKEN in Secrets (must be your active mbs_ token)."),
        { status: 502 }
      );
    }
    if (response.status === 402 || code === "0402") {
      throw Object.assign(
        new Error("MobileSasa SMS balance is insufficient (402). Top up your MobileSasa account and try again."),
        { status: 402 }
      );
    }
    if (response.status === 403 || code === "0403") {
      throw Object.assign(
        new Error("MobileSasa denied access (403). Make sure your API token has the Send Messages permission and your Sender ID is approved."),
        { status: 502 }
      );
    }
    if (response.status === 409 || code === "0409") {
      throw Object.assign(
        new Error("MobileSasa blocked a duplicate SMS sent earlier today. Try again shortly."),
        { status: 409 }
      );
    }
    if (response.status === 422 || code === "0422") {
      throw Object.assign(
        new Error(rawDetail || "MobileSasa rejected the phone number or Sender ID (check MOBILESASA_SENDER_ID case sensitivity)."),
        { status: 400 }
      );
    }
    const status = response.status >= 400 && response.status < 600 ? response.status : 502;
    const messageText = rawDetail
      ? `MobileSasa error (${code || response.status}): ${rawDetail}`
      : `Could not send the SMS verification code right now (status ${code || response.status}).`;
    throw Object.assign(new Error(messageText), { status });
  }
  return {
    messageId: typeof payload?.messageId === "string" ? payload.messageId : ""
  };
}

app.post("/api/sms/send-otp", async (req, res) => {
  const smsConfig = getMobileSasaConfig();
  if (!smsConfig.ready) {
    return res.status(503).json({
      error: "SMS verification is not configured yet. Add MOBILESASA_API_TOKEN and MOBILESASA_SENDER_ID in Secrets."
    });
  }

  const phone = normalizeSmsPhone(req.body?.phone);
  if (!phone) {
    return res.status(400).json({ error: "Enter a valid phone number (e.g. 0712345678 or +254712345678)." });
  }

  const supaConfig = getSupabaseConfig();
  const allowed = await withinRateLimit(supaConfig, req, "sms-send-otp", 3, 900, sha256(phone));
  if (!allowed) {
    return res.status(429).json({ error: "Too many SMS code requests. Please wait a few minutes and try again." });
  }

  try {
    const code = crypto.randomInt(100000, 1000000).toString();
    const challengeToken = createOtpChallenge(phone, code);
    const result = await sendMobileSasaSms(smsConfig, {
      phone,
      message: `Your SMT Wallet verification code is ${code}. Valid for 10 minutes. Do not share this code.`
    });

    return res.json({
      challengeToken,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      messageId: result.messageId,
      message: "Verification code sent by SMS."
    });
  } catch (err) {
    const status = err?.status >= 400 && err?.status < 600 ? err.status : 502;
    return res.status(status).json({
      error: typeof err?.message === "string" ? err.message : "Could not send the SMS verification code."
    });
  }
});

app.post("/api/sms/verify-otp", async (req, res) => {
  const phone = normalizeSmsPhone(req.body?.phone);
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  const challengeToken = typeof req.body?.challengeToken === "string" ? req.body.challengeToken.trim() : "";

  if (!phone || !/^\d{6}$/.test(code) || !challengeToken || !challengeToken.includes(".")) {
    return res.status(400).json({ error: "Enter the six-digit code sent to your phone." });
  }

  const supaConfig = getSupabaseConfig();
  const allowed = await withinRateLimit(supaConfig, req, "sms-verify-otp", 10, 900, sha256(phone));
  if (!allowed) {
    return res.status(429).json({ error: "Too many verification attempts. Please request a new code." });
  }

  pruneOtpMaps();
  const dotIndex = challengeToken.indexOf(".");
  const payloadPart = challengeToken.slice(0, dotIndex);
  const sigPart = challengeToken.slice(dotIndex + 1);
  if (!payloadPart || !sigPart || challengeToken.indexOf(".", dotIndex + 1) !== -1) {
    return res.status(400).json({ error: "Invalid verification session. Request a new code." });
  }

  const secret = getOtpSecret();
  const expectedSig = hmacHex(secret, payloadPart);
  if (!timingSafeHexEqual(sigPart, expectedSig)) {
    return res.status(400).json({ error: "Invalid or expired verification session. Request a new code." });
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Invalid verification session. Request a new code." });
  }

  const nonce = typeof payload?.n === "string" ? payload.n : "";
  const expiresAt = Number(payload?.e || 0);
  if (!nonce || payload?.p !== phone || typeof payload?.h !== "string") {
    return res.status(400).json({ error: "Verification code does not match this phone number." });
  }
  if (Date.now() > expiresAt) {
    return res.status(400).json({ error: "This verification code has expired. Request a new code." });
  }
  if (consumedOtpNonces.has(nonce)) {
    return res.status(400).json({ error: "This verification code has already been used. Request a new code." });
  }

  const attemptsEntry = otpAttemptCounts.get(nonce) || { count: 0, expiresAt };
  if (attemptsEntry.count >= OTP_MAX_ATTEMPTS) {
    return res.status(429).json({ error: "Too many incorrect attempts. Request a new verification code." });
  }

  const expectedHash = hmacHex(secret, `${nonce}:${phone}:${code}`);
  if (!timingSafeHexEqual(payload.h, expectedHash)) {
    attemptsEntry.count += 1;
    otpAttemptCounts.set(nonce, attemptsEntry);
    return res.status(400).json({ error: "Incorrect verification code. Please check the SMS and try again." });
  }

  consumedOtpNonces.set(nonce, expiresAt);
  otpAttemptCounts.delete(nonce);
  return res.json({ verified: true, message: "Phone number verified." });
});

app.post("/api/email/send-otp", async (req, res) => {
  const config = getSupabaseConfig();
  if (!config.ready) {
    return res.status(503).json({
      error: config.error || "Email verification is not configured yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in Secrets."
    });
  }

  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  const allowed = await withinRateLimit(config, req, "email-send-otp", 3, 900, sha256(email));
  if (!allowed) {
    return res.status(429).json({ error: "Too many email code requests. Please wait a few minutes and try again." });
  }

  try {
    const otpRes = await fetch(`${config.url}/auth/v1/otp`, {
      method: "POST",
      headers: {
        apikey: config.apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ email, create_user: true })
    });
    if (!otpRes.ok) {
      const payload = await safeJson(otpRes);
      const detail = typeof payload?.msg === "string" ? payload.msg.trim().slice(0, 140) : "";
      if (otpRes.status === 429) {
        return res.status(429).json({ error: "Please wait a moment before requesting another email code." });
      }
      return res.status(otpRes.status >= 400 && otpRes.status < 600 ? otpRes.status : 502).json({
        error: detail || "Could not send the verification email. Check your Supabase email settings and try again."
      });
    }
    return res.json({ message: "Verification code sent to your email." });
  } catch {
    return res.status(502).json({ error: "Could not send the verification email right now. Please try again." });
  }
});

app.post("/api/email/verify-otp", async (req, res) => {
  const config = getSupabaseConfig();
  if (!config.ready) {
    return res.status(503).json({
      error: config.error || "Email verification is not configured yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in Secrets."
    });
  }

  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: "Enter a valid email address and the six-digit code sent to your inbox." });
  }

  const allowed = await withinRateLimit(config, req, "email-verify-otp", 10, 900, sha256(email));
  if (!allowed) {
    return res.status(429).json({ error: "Too many verification attempts. Please request a new code." });
  }

  try {
    let verified = false;
    for (const type of ["email", "signup"]) {
      const verifyRes = await fetch(`${config.url}/auth/v1/verify`, {
        method: "POST",
        headers: {
          apikey: config.apiKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email, token: code, type })
      });
      if (verifyRes.ok) {
        verified = true;
        break;
      }
    }
    if (!verified) {
      return res.status(400).json({ error: "Invalid or expired verification code. Check your email and try again." });
    }
    return res.json({ verified: true, message: "Email address verified." });
  } catch {
    return res.status(502).json({ error: "Could not verify the email code right now. Please try again." });
  }
});

async function uploadToSupabaseStorage(config, objectPath, buffer, mimeType) {
  const encodedPath = objectPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const res = await fetch(`${config.url}/storage/v1/object/identity-documents/${encodedPath}`, {
    method: "POST",
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": mimeType,
      "x-upsert": "false"
    },
    body: buffer
  });
  return res.ok;
}

function getAdminNotificationEmail() {
  const raw = cleanEnvValue(process.env.ADMIN_NOTIFICATION_EMAIL || "sahimplanet@gmail.com");
  return isValidEmail(raw) ? raw : "sahimplanet@gmail.com";
}

function buildMailtoFallback(toEmail, details, uploadedLabels) {
  const subject = `SMT Wallet Application — ${details.fullName || details.phoneNumber}`;
  const lines = [
    "New SMT Wallet Account Application",
    "",
    `Full name: ${details.fullName}`,
    `KRA PIN: ${details.kraPin}`,
    `ID number: ${details.idNumber}`,
    `Certificate number: ${details.certificateNumber}`,
    `Phone number: ${details.phoneNumber}`,
    `Gender: ${details.gender}`,
    `Home location: ${details.homeLocation}`,
    `Email address: ${details.emailAddress}`,
    `Uploaded documents: ${uploadedLabels.length ? uploadedLabels.join(", ") : "None attached"}`,
    `Submitted at: ${details.submittedAt}`
  ];
  return `mailto:${encodeURIComponent(toEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    lines.join("\n")
  )}`;
}

async function forwardApplicationEmail(toEmail, details, validatedFiles, meta) {
  const resendKey = cleanEnvValue(process.env.RESEND_API_KEY || "");
  if (!resendKey) return { sent: false, reason: "missing_resend_key" };

  const fromEmail = cleanEnvValue(process.env.RESEND_FROM_EMAIL || "SMT Wallet <onboarding@resend.dev>");
  const textBody = [
    "New SMT Wallet account-opening application received.",
    "",
    `Application ID: ${meta.applicationId || "Not saved to database"}`,
    `Registration attempt #: ${meta.registrationAttempt}`,
    `Full name: ${details.fullName}`,
    `KRA PIN: ${details.kraPin}`,
    `ID number: ${details.idNumber}`,
    `Certificate number: ${details.certificateNumber}`,
    `Phone number: ${details.phoneNumber}`,
    `Gender: ${details.gender}`,
    `Home location: ${details.homeLocation}`,
    `Email address: ${details.emailAddress}`,
    `Submitted at: ${details.submittedAt}`,
    `Documents saved in Supabase Storage: ${meta.documentsSaved}`
  ].join("\n");

  const attachments = validatedFiles.map((file) => ({
    filename: sanitizeFilename(`${file.label}_${file.name}`, `${file.label}.jpg`),
    content: file.buffer.toString("base64")
  }));

  try {
    const emailRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        reply_to: isValidEmail(details.emailAddress) ? details.emailAddress : undefined,
        subject: `New SMT Wallet Application: ${details.fullName}`,
        text: textBody,
        attachments
      })
    });
    if (!emailRes.ok) {
      return { sent: false, reason: `provider_${emailRes.status}` };
    }
    return { sent: true, reason: "" };
  } catch {
    return { sent: false, reason: "network_error" };
  }
}

app.post("/api/applications/submit", async (req, res) => {
  const details = {
    fullName: String(req.body?.fullName || "").trim().slice(0, 120),
    kraPin: String(req.body?.kraPin || "").trim().toUpperCase().slice(0, 20),
    idNumber: String(req.body?.idNumber || "").trim().slice(0, 20),
    certificateNumber: String(req.body?.certificateNumber || "").trim().slice(0, 30),
    phoneNumber: String(req.body?.phoneNumber || "").trim().slice(0, 25),
    gender: String(req.body?.gender || "").trim().slice(0, 20),
    homeLocation: String(req.body?.homeLocation || "").trim().slice(0, 120),
    emailAddress: String(req.body?.emailAddress || "").trim().toLowerCase().slice(0, 254),
    googleFormId: isValidGoogleId(req.body?.googleFormId) ? String(req.body.googleFormId).trim() : "",
    googleDriveFolderUrl: sanitizeSafeHttpsUrl(req.body?.googleDriveFolderUrl),
    submittedAt: new Date().toISOString()
  };

  if (
    details.fullName.split(/\s+/).filter(Boolean).length < 2 ||
    !/^[A-Z]\d{9}[A-Z]$/.test(details.kraPin) ||
    !/^\d{6,9}$/.test(details.idNumber) ||
    !/^\d{1,15}$/.test(details.certificateNumber) ||
    !normalizeSmsPhone(details.phoneNumber) ||
    !["Female", "Male", "Other"].includes(details.gender) ||
    !details.homeLocation ||
    !isValidEmail(details.emailAddress)
  ) {
    return res.status(400).json({ error: "Please complete all required application fields with valid details." });
  }

  const supaConfig = getSupabaseConfig();
  const allowed = await withinRateLimit(
    supaConfig,
    req,
    "application-submit",
    5,
    3600,
    sha256(details.phoneNumber)
  );
  if (!allowed) {
    return res.status(429).json({ error: "Too many submissions. Please wait and try again later." });
  }

  const filesInput = Array.isArray(req.body?.files) ? req.body.files : [];
  if (filesInput.length > 5) {
    return res.status(400).json({ error: "Too many files attached." });
  }

  const allowedLabels = new Set(["id_front", "id_back", "selfie", "other"]);
  const validatedFiles = [];
  for (const item of filesInput) {
    const mimeType = String(item?.mimeType || "").trim().toLowerCase();
    const dataBase64 = typeof item?.dataBase64 === "string" ? item.dataBase64.trim() : "";
    const label = allowedLabels.has(item?.label) ? item.label : "other";
    const name = sanitizeFilename(item?.name || `${label}.jpg`, `${label}.jpg`);
    if (!ALLOWED_UPLOAD_MIMES.has(mimeType)) {
      return res.status(400).json({ error: "Only JPG, PNG, WebP, or GIF images can be uploaded." });
    }
    if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      return res.status(400).json({ error: "One of the uploaded images is invalid." });
    }
    const buffer = Buffer.from(dataBase64, "base64");
    if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: "Each image must be smaller than 5 MB." });
    }
    validatedFiles.push({ label, name, mimeType, buffer });
  }

  const forwardedTo = getAdminNotificationEmail();
  let applicationId = "";
  let registrationAttempt = 1;
  let savedToSupabase = false;
  let documentsSaved = 0;
  const storedPaths = { id_front: null, id_back: null, selfie: null };

  if (supaConfig.url && supaConfig.serviceRoleKey) {
    try {
      const normalizedPhone = normalizeSmsPhone(details.phoneNumber) || details.phoneNumber;
      const attemptRes = await serviceRequest(supaConfig, "/rest/v1/rpc/record_registration_attempt", {
        method: "POST",
        body: JSON.stringify({ p_phone: normalizedPhone, p_email: details.emailAddress })
      });
      if (attemptRes.ok) {
        const count = Number(await safeJson(attemptRes));
        if (Number.isFinite(count) && count >= 1) registrationAttempt = count;
      }

      const folderKey = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}`;
      const uploadedDocs = [];
      for (const file of validatedFiles) {
        const objectPath = `${folderKey}/${file.label}_${file.name}`;
        const ok = await uploadToSupabaseStorage(supaConfig, objectPath, file.buffer, file.mimeType);
        if (ok) {
          documentsSaved += 1;
          if (file.label in storedPaths) storedPaths[file.label] = objectPath;
          uploadedDocs.push({
            document_type: file.label,
            storage_bucket: "identity-documents",
            storage_path: objectPath,
            file_name: file.name,
            mime_type: file.mimeType,
            size_bytes: file.buffer.length
          });
        }
      }

      const insertRes = await serviceRequest(supaConfig, "/rest/v1/applications?select=id", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          full_name: details.fullName,
          kra_pin: details.kraPin,
          id_number: details.idNumber,
          certificate_number: details.certificateNumber,
          phone: normalizedPhone,
          gender: details.gender,
          home_location: details.homeLocation,
          email: details.emailAddress,
          id_front_path: storedPaths.id_front,
          id_back_path: storedPaths.id_back,
          selfie_path: storedPaths.selfie,
          google_form_id: details.googleFormId || null,
          google_drive_folder_url: details.googleDriveFolderUrl || null,
          forwarded_to_email: forwardedTo,
          email_forwarded: false,
          registration_attempt: registrationAttempt,
          status: "pending"
        })
      });

      if (insertRes.ok) {
        const rows = await safeJson(insertRes);
        applicationId = Array.isArray(rows) ? String(rows[0]?.id || "") : "";
        savedToSupabase = Boolean(applicationId);
        if (applicationId && uploadedDocs.length) {
          await serviceRequest(supaConfig, "/rest/v1/application_documents", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify(uploadedDocs.map((doc) => ({ ...doc, application_id: applicationId })))
          });
        }
        if (applicationId) {
          await serviceRequest(supaConfig, "/rest/v1/form_submissions", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({
              application_id: applicationId,
              form_id: details.googleFormId || null,
              respondent_email: details.emailAddress,
              submission_source: "app"
            })
          });
        }
      }
    } catch {
      // Keep submission resilient and report accurate persistence status below.
    }
  }

  const emailResult = await forwardApplicationEmail(forwardedTo, details, validatedFiles, {
    applicationId,
    registrationAttempt,
    documentsSaved
  });

  if (savedToSupabase && applicationId && emailResult.sent && supaConfig.serviceRoleKey) {
    try {
      await serviceRequest(supaConfig, `/rest/v1/applications?id=eq.${encodeURIComponent(applicationId)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ email_forwarded: true, updated_at: new Date().toISOString() })
      });
    } catch {
      // Non-fatal metadata update.
    }
  }

  return res.status(201).json({
    ok: true,
    applicationId,
    registrationAttempt,
    savedToSupabase,
    documentsSaved,
    emailForwarded: emailResult.sent,
    forwardedTo,
    mailtoUrl: buildMailtoFallback(
      forwardedTo,
      details,
      validatedFiles.map((f) => f.label)
    )
  });
});

app.post("/api/auth/login", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const rawIdentifier = typeof req.body?.identifier === "string" ? req.body.identifier.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const isEmail = rawIdentifier.includes("@");

  if (
    (!isEmail && !isValidUsername(rawIdentifier)) ||
    (isEmail && !isValidEmail(rawIdentifier)) ||
    password.length < 1 ||
    password.length > 256
  ) {
    return res.status(400).json({ error: "Enter a valid username or email and password." });
  }

  const allowed = await withinRateLimit(config, req, "login", 10, 600, sha256(rawIdentifier));
  if (!allowed) {
    return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
  }

  try {
    if (isEmail) {
      const authResult = await fetch(`${config.url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: config.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email: rawIdentifier, password })
      });
      if (!authResult.ok) {
        return res.status(401).json({ error: "Username, email, or password is incorrect." });
      }
      const session = await safeJson(authResult);
      if (!session?.access_token) {
        return res.status(401).json({ error: "Username, email, or password is incorrect." });
      }
      return res.json({
        accessToken: session.access_token,
        user: { id: session.user?.id || "", email: session.user?.email || rawIdentifier }
      });
    }

    const edgeRes = await callEdgeFunction(config, "username-login", { username: rawIdentifier, password });
    if (edgeRes.status !== 404) {
      const payload = await safeJson(edgeRes);
      if (!edgeRes.ok || !payload?.access_token) {
        return res.status(edgeRes.status >= 400 && edgeRes.status < 600 ? edgeRes.status : 401).json({
          error: typeof payload?.error === "string" ? payload.error : "Username or password is incorrect."
        });
      }
      return res.json({
        accessToken: payload.access_token,
        user: { id: payload.user?.id || "", email: payload.user?.email || "" }
      });
    }

    if (!config.serviceRoleKey) {
      return res.status(400).json({ error: "Sign in with your email address, or deploy the username-login function." });
    }

    const lookup = await serviceRequest(
      config,
      `/rest/v1/profiles?select=email&username=eq.${encodeURIComponent(rawIdentifier)}&limit=1`
    );
    const profiles = lookup.ok ? await safeJson(lookup) : [];
    const email = Array.isArray(profiles) && profiles[0]?.email ? profiles[0].email : `${sha256(rawIdentifier)}@invalid.local`;
    const authResult = await fetch(`${config.url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: config.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    if (!authResult.ok) {
      return res.status(401).json({ error: "Username or password is incorrect." });
    }
    const session = await safeJson(authResult);
    if (!session?.access_token) {
      return res.status(401).json({ error: "Username or password is incorrect." });
    }
    return res.json({
      accessToken: session.access_token,
      user: { id: session.user?.id || "", email: session.user?.email || "" }
    });
  } catch {
    return res.status(502).json({ error: GENERIC_FAILURE_MSG });
  }
});

app.post("/api/auth/logout", async (req, res) => {
  const config = getSupabaseConfig();
  const token = extractBearer(req);
  if (config.ready && token) {
    try {
      await fetch(`${config.url}/auth/v1/logout`, {
        method: "POST",
        headers: { apikey: config.apiKey, Authorization: `Bearer ${token}` }
      });
    } catch {
      // Clear client session regardless of upstream logout status.
    }
  }
  res.json({ ok: true });
});

app.post("/api/auth/password-reset/request", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  if (!isValidPhone(phone)) {
    return res.json({ message: GENERIC_RESET_MSG });
  }
  const allowed = await withinRateLimit(config, req, "password-reset", 3, 3600, sha256(phone));
  if (!allowed) {
    return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
  }

  try {
    const edgeRes = await callEdgeFunction(config, "request-password-reset-otp", { phone });
    if (edgeRes.status !== 404) {
      if (edgeRes.status === 429) {
        return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
      }
      return res.json({ message: GENERIC_RESET_MSG });
    }
    if (config.serviceRoleKey) {
      const profileResult = await serviceRequest(
        config,
        `/rest/v1/profiles?select=auth_user_id&phone=eq.${encodeURIComponent(phone)}&limit=1`
      );
      const profiles = profileResult.ok ? await safeJson(profileResult) : [];
      if (Array.isArray(profiles) && profiles.length) {
        await fetch(`${config.url}/auth/v1/otp`, {
          method: "POST",
          headers: { apikey: config.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({ phone, create_user: false })
        });
      }
    }
    return res.json({ message: GENERIC_RESET_MSG });
  } catch {
    return res.json({ message: GENERIC_RESET_MSG });
  }
});

app.post("/api/auth/password-reset/complete", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  if (!isValidPhone(phone) || !/^\d{6}$/.test(code) || password.length < 12 || password.length > 128) {
    return res.status(400).json({
      error: "Enter your phone (+country code), six-digit code, and a password of at least 12 characters."
    });
  }
  const allowed = await withinRateLimit(config, req, "password-reset-verify", 5, 3600, sha256(phone));
  if (!allowed) {
    return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
  }

  try {
    const edgeRes = await callEdgeFunction(config, "complete-password-reset", { phone, code, password });
    if (edgeRes.status !== 404) {
      const payload = await safeJson(edgeRes);
      if (!edgeRes.ok) {
        return res.status(edgeRes.status >= 400 && edgeRes.status < 600 ? edgeRes.status : 400).json({
          error: typeof payload?.error === "string" ? payload.error : "The code could not be verified. Request a new code and try again."
        });
      }
      return res.json({ message: "Password updated. You can now sign in." });
    }

    if (!config.serviceRoleKey) {
      return res.status(503).json({ error: "Password reset service is not configured yet." });
    }
    const verified = await fetch(`${config.url}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: config.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, token: code, type: "sms" })
    });
    if (!verified.ok) {
      return res.status(400).json({ error: "The code could not be verified. Request a new code and try again." });
    }
    const session = await safeJson(verified);
    const profileRes = await serviceRequest(
      config,
      `/rest/v1/profiles?select=auth_user_id&auth_user_id=eq.${encodeURIComponent(session?.user?.id || "")}&phone=eq.${encodeURIComponent(phone)}&limit=1`
    );
    const profiles = profileRes.ok ? await safeJson(profileRes) : [];
    if (!Array.isArray(profiles) || !profiles.length || !session?.access_token) {
      return res.status(400).json({ error: "The code could not be verified. Request a new code and try again." });
    }
    const updated = await fetch(`${config.url}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: config.apiKey,
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ password })
    });
    if (!updated.ok) {
      return res.status(400).json({ error: "We couldn’t update the password. Please try again." });
    }
    return res.json({ message: "Password updated. You can now sign in." });
  } catch {
    return res.status(400).json({ error: "We couldn’t complete the password reset. Please try again." });
  }
});

app.post("/api/auth/recover-username", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const allowed = await withinRateLimit(config, req, "username-recovery", 3, 3600);
  if (!allowed) {
    return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
  }

  const accountNumber = typeof req.body?.accountNumber === "string" ? req.body.accountNumber.trim() : "";
  const governmentId = typeof req.body?.governmentId === "string" ? req.body.governmentId.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const fullName = normalizeName(req.body?.fullName);
  const dateOfBirth = typeof req.body?.dateOfBirth === "string" ? req.body.dateOfBirth.trim() : "";

  if (!accountNumber || !governmentId || !phone || !fullName || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
    return res.json({ message: GENERIC_RECOVERY_MSG });
  }

  try {
    const edgeRes = await callEdgeFunction(config, "recover-username", {
      accountNumber,
      governmentId,
      phone,
      fullName,
      dateOfBirth
    });
    if (edgeRes.status !== 404) {
      if (edgeRes.status === 429) {
        return res.status(429).json({ error: "Too many attempts. Please wait and try again." });
      }
      return res.json({ message: GENERIC_RECOVERY_MSG });
    }

    if (config.serviceRoleKey) {
      const params = new URLSearchParams({
        select: "auth_user_id",
        account_number: `eq.${accountNumber}`,
        government_id: `eq.${governmentId}`,
        phone: `eq.${phone}`,
        date_of_birth: `eq.${dateOfBirth}`,
        limit: "1"
      });
      const result = await serviceRequest(config, `/rest/v1/profiles?${params}`);
      const profiles = result.ok ? await safeJson(result) : [];
      if (Array.isArray(profiles) && profiles.length) {
        const profileResult = await serviceRequest(
          config,
          `/rest/v1/profiles?select=full_name&auth_user_id=eq.${encodeURIComponent(profiles[0].auth_user_id)}&limit=1`
        );
        const names = profileResult.ok ? await safeJson(profileResult) : [];
        if (Array.isArray(names) && names[0] && normalizeName(names[0].full_name) === fullName) {
          await serviceRequest(config, "/rest/v1/username_recovery_requests", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ profile_id: profiles[0].auth_user_id })
          });
        }
      }
    }
    return res.json({ message: GENERIC_RECOVERY_MSG });
  } catch {
    return res.json({ message: GENERIC_RECOVERY_MSG });
  }
});

app.get("/api/account/me", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const token = extractBearer(req);
  const user = await authenticateUser(config, token);
  if (!user) {
    return res.status(401).json({ error: "Please sign in again to continue." });
  }

  const userHeaders = {
    apikey: config.apiKey,
    Authorization: `Bearer ${token}`
  };

  try {
    if (config.serviceRoleKey) {
      serviceRequest(config, `/rest/v1/profiles?auth_user_id=eq.${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ last_seen_at: new Date().toISOString() })
      }).catch(() => {});
    }

    let profileRes = await fetch(
      `${config.url}/rest/v1/account_profile?select=username,full_name,member_since,balance,debt,last_seen_at,registration_count,must_change_credentials&limit=1`,
      { headers: userHeaders }
    );
    if (!profileRes.ok) {
      profileRes = await fetch(
        `${config.url}/rest/v1/account_profile?select=username,full_name,member_since&limit=1`,
        { headers: userHeaders }
      );
    }

    const [loansRes, supportRes, subsRes] = await Promise.all([
      fetch(`${config.url}/rest/v1/loan_requests?select=id,requested_amount,purpose,status,created_at&order=created_at.desc&limit=10`, { headers: userHeaders }),
      fetch(`${config.url}/rest/v1/support_requests?select=id,request_type,status,created_at&order=created_at.desc&limit=10`, { headers: userHeaders }),
      fetch(`${config.url}/rest/v1/form_submissions?select=id&limit=100`, { headers: userHeaders })
    ]);

    const profiles = profileRes.ok ? await safeJson(profileRes) : [];
    const loanRequests = loansRes.ok ? await safeJson(loansRes) : [];
    const supportRequests = supportRes.ok ? await safeJson(supportRes) : [];
    const submissions = subsRes.ok ? await safeJson(subsRes) : [];

    return res.json({
      user: { id: user.id, email: user.email || "" },
      profile: Array.isArray(profiles) ? profiles[0] || null : null,
      loanRequests: Array.isArray(loanRequests) ? loanRequests : [],
      supportRequests: Array.isArray(supportRequests) ? supportRequests : [],
      submissionCount: Array.isArray(submissions) ? submissions.length : 0
    });
  } catch {
    return res.status(502).json({ error: GENERIC_FAILURE_MSG });
  }
});

app.post("/api/account/change-password", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const token = extractBearer(req);
  const user = await authenticateUser(config, token);
  if (!user) {
    return res.status(401).json({ error: "Please sign in again to continue." });
  }

  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (newPassword.length < 12 || newPassword.length > 128) {
    return res.status(400).json({ error: "Choose a new password between 12 and 128 characters." });
  }

  try {
    const updateRes = await fetch(`${config.url}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: config.apiKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ password: newPassword })
    });
    if (!updateRes.ok) {
      return res.status(400).json({ error: "Could not update your password. Please try again." });
    }
    if (config.serviceRoleKey) {
      serviceRequest(config, `/rest/v1/profiles?auth_user_id=eq.${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ must_change_credentials: false, last_seen_at: new Date().toISOString() })
      }).catch(() => {});
    }
    return res.json({ message: "Your password has been updated." });
  } catch {
    return res.status(502).json({ error: "Could not update your password right now. Please try again." });
  }
});

app.post("/api/support-requests", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const token = extractBearer(req);
  const user = await authenticateUser(config, token);
  if (!user) {
    return res.status(401).json({ error: "Please sign in again to continue." });
  }

  const requestType = typeof req.body?.requestType === "string" ? req.body.requestType : "";
  if (!["account_help", "account_closure"].includes(requestType)) {
    return res.status(400).json({ error: "Choose a valid support request." });
  }

  try {
    const edgeRes = await callEdgeFunction(config, "create-support-request", { requestType }, token);
    if (edgeRes.status !== 404) {
      const payload = await safeJson(edgeRes);
      if (!edgeRes.ok) {
        return res.status(edgeRes.status >= 400 && edgeRes.status < 600 ? edgeRes.status : 500).json({
          error: typeof payload?.error === "string" ? payload.error : "We couldn’t create a support request. Please try again."
        });
      }
      return res.status(201).json({ ticketId: payload?.ticketId || "" });
    }

    if (!config.serviceRoleKey) {
      return res.status(503).json({ error: "Support request service is not configured yet." });
    }

    const result = await serviceRequest(config, "/rest/v1/support_requests?select=id", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ profile_id: user.id, request_type: requestType })
    });
    if (!result.ok) {
      return res.status(500).json({ error: "We couldn’t create a support request. Please try again." });
    }
    const rows = await safeJson(result);
    return res.status(201).json({ ticketId: Array.isArray(rows) ? rows[0]?.id || "" : "" });
  } catch {
    return res.status(502).json({ error: "We couldn’t create a support request. Please try again." });
  }
});

app.post("/api/loan-requests", async (req, res) => {
  const config = requireConfig(res);
  if (!config) return;

  const token = extractBearer(req);
  const user = await authenticateUser(config, token);
  if (!user) {
    return res.status(401).json({ error: "Please sign in again to continue." });
  }

  const amount = Number(req.body?.amount);
  const purpose = typeof req.body?.purpose === "string" ? req.body.purpose.trim() : "";
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000 || purpose.length < 5 || purpose.length > 500) {
    return res.status(400).json({ error: "Enter a valid amount and a purpose between 5 and 500 characters." });
  }

  try {
    const edgeRes = await callEdgeFunction(config, "submit-loan-request", { amount, purpose }, token);
    if (edgeRes.status !== 404) {
      const payload = await safeJson(edgeRes);
      if (!edgeRes.ok) {
        return res.status(edgeRes.status >= 400 && edgeRes.status < 600 ? edgeRes.status : 500).json({
          error: typeof payload?.error === "string" ? payload.error : "We couldn’t submit the request. Please try again."
        });
      }
      return res.status(201).json({ requestId: payload?.requestId || "" });
    }

    if (!config.serviceRoleKey) {
      return res.status(503).json({ error: "Loan request service is not configured yet." });
    }

    const profileResult = await serviceRequest(
      config,
      `/rest/v1/profiles?select=member_since&auth_user_id=eq.${encodeURIComponent(user.id)}&limit=1`
    );
    const profiles = profileResult.ok ? await safeJson(profileResult) : [];
    const memberSince = Array.isArray(profiles) ? profiles[0]?.member_since : "";
    if (!memberSince || new Date(`${memberSince}T00:00:00Z`) > new Date(Date.now() - 183 * 24 * 60 * 60 * 1000)) {
      return res.status(403).json({ error: "Loan requests are available after 6 months of membership." });
    }

    const result = await serviceRequest(config, "/rest/v1/loan_requests?select=id", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ profile_id: user.id, requested_amount: amount, purpose })
    });
    if (!result.ok) {
      return res.status(500).json({ error: "We couldn’t submit the request. Please try again." });
    }
    const rows = await safeJson(result);
    return res.status(201).json({ requestId: Array.isArray(rows) ? rows[0]?.id || "" : "" });
  } catch {
    return res.status(502).json({ error: "We couldn’t submit the request. Please try again." });
  }
});

app.get("/styles.css", (_req, res) => {
  res.sendFile(path.join(__dirname, "styles.css"));
});

app.get("/app.js", (_req, res) => {
  res.sendFile(path.join(__dirname, "app.js"));
});

app.get("/google-workspace.js", (_req, res) => {
  res.sendFile(path.join(__dirname, "google-workspace.js"));
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((req, res) => {
  if (req.method === "GET" && req.accepts("html") && !path.extname(req.path)) {
    return res.sendFile(path.join(__dirname, "index.html"));
  }
  res.status(404).end();
});

if (!process.env.VERCEL) {
  app.listen(port, host, () => {
    console.log(`SMT Wallet running at http://${host}:${port}`);
  });
}

export default app;
