const $ = (id) => document.getElementById(id);
const dialog = $("application");
const loader = $("loading");
const steps = [...document.querySelectorAll(".step")];
const form = $("application-form");
const errorMessage = $("form-error");

let currentStep = 0;
let humanCheckPassed = false;
let emailCodeSent = false;
let facePreviewUrl = "";
let cameraStream;
const previewUrls = new Map();

function showStep() {
  steps.forEach((step, index) => {
    step.hidden = index !== currentStep;
  });
  errorMessage.textContent = "";
  $("progress").value = Math.min(currentStep + 1, 6);
  $("step-count").textContent = currentStep < 6 ? `Step ${currentStep + 1} of 6` : "Demo complete";
  $("step-navigation").hidden = currentStep > 5;
  $("previous").disabled = currentStep === 0;
  $("next").textContent = currentStep === 5 ? "Finish demo" : "Next";

  if (currentStep === 2) {
    $("phone-code-copy").textContent = `Enter the demo code for ${value("phone-number")}. No message will be sent.`;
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
    showError("For this demo, choose an image smaller than 5 MB.");
    return;
  }
  const url = URL.createObjectURL(file);
  previewUrls.set(imageId, url);
  image.src = url;
  image.hidden = false;
}

function clearDemo() {
  stopCamera();
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls.clear();
  facePreviewUrl = "";
  humanCheckPassed = false;
  emailCodeSent = false;
  currentStep = 0;
  form.reset();

  ["front-preview", "back-preview", "selfie-preview"].forEach((id) => {
    $(id).removeAttribute("src");
    $(id).hidden = true;
  });
  $("email-code").disabled = true;
  $("send-email-code").textContent = "Send demo code";
  $("verify-captcha").disabled = false;
  $("verify-captcha").textContent = "Run demo check";
  $("start-camera").textContent = "Start camera";
  $("selfie-fallback").hidden = true;
  errorMessage.textContent = "";
}

function validateStep() {
  if (currentStep === 0) {
    const kra = value("kra-pin").toUpperCase();
    const phone = value("phone-number").replace(/\s/g, "");
    if (value("full-name").split(/\s+/).filter(Boolean).length < 2) {
      return "Enter a fictional first and last name.";
    }
    if (kra.startsWith("P")) {
      return "This demo treats a PIN starting with P as a business PIN. Please use an individual sample PIN.";
    }
    if (!/^[A-Z]\d{9}[A-Z]$/.test(kra)) {
      return "Enter a sample KRA PIN in the format A123456789B.";
    }
    if (!/^\d{6,9}$/.test(value("id-number"))) {
      return "Enter a sample ID number with 6 to 9 digits.";
    }
    if (!/^\d{1,15}$/.test(value("certificate-number"))) {
      return "Enter a sample certificate number using digits only.";
    }
    if (!/^0[17]\d{8}$/.test(phone)) {
      return "Enter a sample 10-digit phone number starting with 07 or 01.";
    }
    if (!value("gender") || !value("home-location")) {
      return "Choose a gender and enter a sample home location.";
    }
  }
  if (currentStep === 1 && (!previewUrls.has("front-preview") || !previewUrls.has("back-preview"))) {
    return "Add local sample images of both sides of an ID to continue.";
  }
  if (currentStep === 2 && value("sms-code") !== "123456") {
    return "Enter the demo code 123456.";
  }
  if (currentStep === 3 && (!emailCodeSent || !/^\S+@\S+\.\S+$/.test(value("email-address")) || value("email-code") !== "123456")) {
    return "Enter a sample email, select “Send demo code,” then enter 123456.";
  }
  if (currentStep === 4 && !facePreviewUrl) {
    return "Take a local sample selfie or choose a sample image to continue.";
  }
  if (currentStep === 5 && !humanCheckPassed) {
    return "Run the demo check before finishing this walkthrough.";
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

function waitForDemo(callback, milliseconds = 450) {
  loader.showModal();
  window.setTimeout(() => {
    loader.close();
    callback();
  }, milliseconds);
}

function openApplication() {
  clearDemo();
  showStep();
  dialog.showModal();
}

document.querySelectorAll("[data-open]").forEach((button) => {
  button.addEventListener("click", openApplication);
});

$("close").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", clearDemo);
$("loading").addEventListener("cancel", (event) => event.preventDefault());
form.addEventListener("submit", (event) => event.preventDefault());

$("next").addEventListener("click", () => {
  const message = validateStep();
  if (message) {
    showError(message);
    return;
  }
  waitForDemo(() => {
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
  clearDemo();
  showStep();
});

$("more").addEventListener("click", () => {
  $("features").scrollIntoView({ behavior: "smooth" });
});

$("login").addEventListener("click", () => {
  $("login-notice").hidden = false;
});

$("id-front").addEventListener("change", (event) => setImagePreview(event.target.files[0], "front-preview"));
$("id-back").addEventListener("change", (event) => setImagePreview(event.target.files[0], "back-preview"));

$("email-address").addEventListener("input", () => {
  emailCodeSent = false;
  $("email-code").value = "";
  $("email-code").disabled = true;
  $("send-email-code").textContent = "Send demo code";
});

$("send-email-code").addEventListener("click", () => {
  if (!/^\S+@\S+\.\S+$/.test(value("email-address"))) {
    showError("Enter a sample email address first.");
    return;
  }
  errorMessage.textContent = "";
  waitForDemo(() => {
    emailCodeSent = true;
    $("email-code").disabled = false;
    $("send-email-code").textContent = "Demo code ready";
    $("email-code").focus();
  }, 300);
});

$("verify-captcha").addEventListener("click", () => {
  waitForDemo(() => {
    humanCheckPassed = true;
    $("verify-captcha").disabled = true;
    $("verify-captcha").textContent = "Demo check complete";
    errorMessage.textContent = "";
  }, 300);
});

$("start-camera").addEventListener("click", async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    showError("Camera access is not available here. Choose a sample selfie image instead.");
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
    showError("The camera could not open. You can choose a local sample selfie image instead.");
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
