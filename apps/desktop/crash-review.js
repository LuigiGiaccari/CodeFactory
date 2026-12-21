"use strict";

const api = window.crashReview;
const element = id => document.getElementById(id);
document.documentElement.dataset.theme = api.theme;
let previewId;

function show(step) {
  const sections = {
    local: ["later", "keep", "preview"],
    issue: ["back", "publish"],
    success: ["done"],
  };
  for (const [section, buttons] of Object.entries(sections)) {
    element(section).hidden = section !== step;
    for (const button of buttons) element(button).hidden = section !== step;
  }
  element(step).querySelector("h1").focus();
}

async function run(action) {
  const controls = document.querySelectorAll("button, textarea");
  for (const control of controls) control.disabled = true;
  element("status").textContent = "";
  try {
    await action();
  } catch (error) {
    element("status").textContent = String(error.message || error).replace(/^Error invoking remote method 'crash-review': (?:Error: )?/, "");
    element("status").scrollIntoView({ block: "nearest" });
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

element("preview").addEventListener("click", () => run(async () => {
  const issue = await api.preview(element("description").value);
  element("repository").textContent = "github.com/" + issue.repository;
  element("issue-title").textContent = issue.title;
  element("issue-body").textContent = issue.body;
  previewId = issue.previewId;
  show("issue");
}));
element("back").addEventListener("click", () => {
  previewId = undefined;
  element("status").textContent = "";
  show("local");
});
element("keep").addEventListener("click", () => run(() => api.keep(element("description").value)));
element("later").addEventListener("click", () => run(() => api.close()));
element("done").addEventListener("click", () => run(() => api.close()));
element("publish").addEventListener("click", () => run(async () => {
  const result = await api.publish(previewId);
  element("issue-url").textContent = result.url;
  show("success");
}));

run(async () => {
  const { report, file } = await api.load();
  const renderer = report.processType === "renderer";
  element("heading").textContent = renderer ? "A chat window stopped working" : "CodeFactory closed unexpectedly";
  element("explanation").textContent = report.reason === "unexpected-shutdown"
    ? "The previous Desktop run ended without a clean shutdown. The cause is unknown. A report was saved on this device."
    : "A diagnostic report was saved on this device. You can review it and choose what to share.";
  element("diagnostics").textContent = JSON.stringify(report, null, 2);
  element("description").value = report.description || "";
  if (file) {
    element("file").hidden = false;
    element("file").textContent = "Saved in " + file;
  }
  show("local");
});
