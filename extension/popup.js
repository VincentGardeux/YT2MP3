import { choices, downloadSettings, newVideoIds, parseLinks, videoId } from "./video.js";

const $ = (selector) => document.querySelector(selector);
const form = $("#form");
const link = $("#link");
const quality = $("#quality");
const hint = $("#hint").textContent;
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const tabId = videoId(tab?.url);
const tabTitle = tab?.title?.replace(/^\(\d+\)\s*|\s+- YouTube(?: Music)?$/g, "");
const settings = downloadSettings((await chrome.storage.local.get("settings")).settings);
let manual = !tabId;
let job;
let queue = [];
let recent = [];
let showingQueue = false;
let submitting = false;
let destination;
let choosingFolder = false;

function showError(message) {
  $("#error").textContent = message;
  $("#error").hidden = false;
}

async function request(action, data = {}) {
  $("#error").hidden = true;
  try {
    const result = await chrome.runtime.sendMessage({ action, ...data });
    if (result?.error) throw new Error(result.error);
    return result;
  } catch (error) {
    showError(error.message);
  }
}

function folderLabel(path) {
  if (!path || (path === destination?.path && !destination.custom)) return "Downloads / YT2MP3";
  return path.length > 26 ? "…\\" + path.split("\\").pop() : path;
}

function renderFolder(running) {
  const path = destination?.path;
  $("#folder span").textContent = choosingFolder ? "Choosing folder…" : folderLabel(path);
  $("#folder").title = path ? "Open " + path : "Open the download folder";
  $("#folder").disabled = choosingFolder;
  $("#reset-folder").hidden = !destination?.custom;
  $("#reset-folder").disabled = choosingFolder || running;
  $("#change-folder").disabled = choosingFolder || running;
}

function chooseFormat(format) {
  settings.format = format;
  form.elements.format.value = format;
  quality.replaceChildren(...Object.entries(choices[format]).map(([value, name]) => new Option(name, value)));
  quality.value = settings[format];
}

function running() {
  return !!job && !["done", "error"].includes(job.state);
}

function selectedIds() {
  return manual ? parseLinks(link.value) : [tabId];
}

function validate() {
  const ids = selectedIds();
  const pending = running() ? [job, ...queue] : queue;
  const count = newVideoIds(ids ?? [], settings.format, quality.value, pending).length;
  const duplicate = ids?.length && !count;
  link.setAttribute("aria-invalid", !ids);
  $("#hint").textContent = !ids ? "Check each link. Only YouTube videos and Shorts are supported."
    : count > 1 ? count + " new videos · Each will use the options below." : hint;
  $("#download").disabled = !count || choosingFolder || submitting;
  $("#download span").textContent = duplicate ? "Already in queue"
    : count > 1 ? "Add " + count + " to queue"
    : running() ? "Add to queue" : "Download " + settings.format.toUpperCase();
}

function thumbnail(image, id) {
  if (image.dataset.id === id) return;
  image.dataset.id = id;
  image.src = "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg";
}

function describe(item, row) {
  const label = item.file || item.title || "youtu.be/" + item.id;
  const heading = row.querySelector("strong");
  heading.textContent = label;
  heading.title = label;
  thumbnail(row.querySelector("img"), item.id);
  return item.format.toUpperCase() + " · " + choices[item.format][item.quality];
}

function renderProgress() {
  const stages = {
    starting: "Starting…",
    downloading: "Downloading",
    processing: "Processing…",
    cancelling: "Cancelling…",
  };
  $("#stage").textContent = stages[job.state];
  const known = job.state === "downloading" && Number.isFinite(job.percent);
  $("#percent").textContent = known ? job.percent + "%" : "";
  if (known) $("progress").value = job.percent;
  else $("progress").removeAttribute("value");
  $("#cancel").disabled = job.state === "cancelling";
}

function listRow(item) {
  const row = $("#row").content.firstElementChild.cloneNode(true);
  const metadata = row.querySelector(".metadata");
  metadata.textContent = describe(item, row);
  const remove = row.querySelector("button");
  if (item.state === "done") {
    metadata.textContent += " · Saved to " + folderLabel(item.directory);
    metadata.title = item.directory;
    remove.remove();
  } else if (item.state === "error") {
    const error = row.querySelector("p");
    error.textContent = item.error;
    error.hidden = false;
    remove.remove();
  } else {
    remove.setAttribute("aria-label", "Remove " + (item.title || item.id) + " from queue");
    remove.onclick = () => request("remove", { uid: item.uid });
  }
  return row;
}

function render() {
  const busy = running();
  const count = queue.length + Number(busy);
  const failed = recent.filter((item) => item.state === "error").length;
  renderFolder(busy);
  form.hidden = showingQueue;
  $("#queue-toggle").setAttribute("aria-expanded", showingQueue);
  $("#queue-toggle").classList.toggle("has-errors", !showingQueue && failed > 0);
  $("#queue-toggle").title = showingQueue ? "Return to download options"
    : failed ? "View queue · " + failed + " failed" : "View queue and recent downloads";
  $("#queue-toggle span").textContent = showingQueue ? "Add videos" : "Queue";
  $("#count").hidden = !count || showingQueue;
  $("#count").textContent = count;
  $("#edit").hidden = !tabId || showingQueue;
  $("#edit span").textContent = manual ? "Use tab" : "Use link";
  $("#manual").hidden = !manual;
  link.disabled = !manual;
  $("#preview").hidden = manual || showingQueue;
  $("#running").hidden = !busy;
  $("#notice").hidden = !job || busy || showingQueue;
  $("#queue-panel").hidden = !showingQueue || (busy && !queue.length && !recent.length);

  if (busy) {
    $("#encoding").textContent = describe(job, $("#running"));
    renderProgress();
  } else if (job) {
    const isError = job.state === "error";
    $("#notice").classList.toggle("failure", isError);
    $("#notice strong").textContent = isError ? "Download failed" : "Saved to " + folderLabel(job.directory);
    $("#notice strong").title = job.directory ?? "";
    $("#notice p").textContent = isError ? job.error : job.file;
  }
  if (showingQueue) {
    $("#empty").hidden = !!(count || recent.length);
    $("#waiting").hidden = !queue.length;
    $("#waiting h3 span").textContent = "(" + queue.length + ")";
    $("#waiting ol").replaceChildren(...queue.map(listRow));
    $("#recent").hidden = !recent.length;
    $("#recent ol").replaceChildren(...recent.map(listRow));
  }
  validate();
}

$("#queue-toggle").onclick = () => {
  showingQueue = !showingQueue;
  render();
};
$("#edit").onclick = () => {
  manual = !manual;
  render();
  if (manual) link.focus();
};
link.oninput = validate;
form.onchange = (event) => {
  if (event.target.name === "format") chooseFormat(event.target.value);
  if (event.target === quality) settings[settings.format] = quality.value;
  chrome.storage.local.set({ settings });
  validate();
};
form.onsubmit = async (event) => {
  event.preventDefault();
  if ($("#download").disabled) return;
  submitting = true;
  validate();
  const result = await request("download", {
    ids: selectedIds(),
    title: manual ? "" : tabTitle,
    format: settings.format,
    quality: quality.value,
  });
  if (result && manual) {
    link.value = "";
    link.focus();
  }
  submitting = false;
  validate();
};
$("#cancel").onclick = () => request("cancel", { uid: job.uid });
$("#clear-recent").onclick = () => request("clearRecent");
$("#dismiss").onclick = () => request("dismiss");
$("#folder").onclick = () => request("folder");
$("#change-folder").onclick = () => request("chooseDestination");
$("#reset-folder").onclick = () => request("resetDestination");

if (tabId) {
  $("#title").textContent = tabTitle || "YouTube video · " + tabId;
  $("#thumbnail").onload = () => { $("#thumbnail").hidden = false; };
  thumbnail($("#thumbnail"), tabId);
}
chooseFormat(settings.format);
chrome.storage.session.onChanged.addListener((changes) => {
  const previous = job?.uid;
  if (changes.job) job = changes.job.newValue;
  // Progress events should not replace list buttons or interrupt link entry.
  if (changes.job && Object.keys(changes).length === 1 && running() && previous === job.uid) {
    renderProgress();
    return;
  }
  if (changes.queue) queue = changes.queue.newValue;
  if (changes.recent) recent = changes.recent.newValue;
  if (changes.destination) destination = changes.destination.newValue;
  if (changes.choosingFolder) choosingFolder = changes.choosingFolder.newValue;
  if (changes.folderError?.newValue) showError(changes.folderError.newValue);
  render();
});
const session = await chrome.storage.session.get(["job", "queue", "recent", "destination", "choosingFolder", "folderError"]);
job = session.job;
queue = session.queue ?? [];
recent = session.recent ?? [];
destination = session.destination;
choosingFolder = session.choosingFolder;
render();
if (!choosingFolder) {
  const current = await request("getDestination");
  if (current?.path && !choosingFolder) {
    destination = current;
    render();
  }
}
if (session.folderError) showError(session.folderError);
