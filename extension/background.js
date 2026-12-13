import { choices, newVideoIds, validId } from "./video.js";

const host = "dev.yt2mp3.host";
const setupError = "Chrome couldn’t reach the Windows helper. Run install.cmd in the YT2MP3 folder, then try again.";
let active;
let folderPort;
let queue = [];
let recent = [];

// The popup can close as soon as the Windows picker receives focus.
function changeDestination(action) {
  if (active) return "Wait for the queue to finish before changing the folder.";
  if (folderPort) return "A folder selection is already in progress.";
  const port = chrome.runtime.connectNative(host);
  folderPort = port;
  chrome.storage.session.set({ choosingFolder: true, folderError: null });
  function finish(result) {
    if (folderPort !== port) return;
    folderPort = null;
    const update = { choosingFolder: false, folderError: result.error ?? null };
    if (result.path) update.destination = result;
    chrome.storage.session.set(update);
    port.disconnect();
  }
  port.onMessage.addListener(finish);
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    finish({ error: error ? setupError : "The folder picker closed unexpectedly." });
  });
  port.postMessage({ action });
}

function publish(job) {
  // Write list changes together so the popup never shows the same item twice.
  chrome.storage.session.set({ job, queue, recent });
  const count = active ? queue.length + 1 : 0;
  const text = count ? String(count) : ({ done: "✓", error: "!" }[job?.state] ?? "");
  chrome.action.setBadgeBackgroundColor({ color: job?.state === "error" ? "#bc3645" : "#6242bd" });
  chrome.action.setBadgeText({ text });
}

function enqueue({ id, ids = [id], title, format, quality }) {
  if (folderPort) return "Finish choosing a folder before starting a download.";
  if (!Array.isArray(ids) || !ids.length || !ids.every(validId)
      || typeof format !== "string" || !Object.hasOwn(choices, format)
      || typeof quality !== "string" || !Object.hasOwn(choices[format], quality)) {
    return "Choose a YouTube video and a supported format.";
  }

  const pending = active ? [active.job, ...queue] : queue;
  const additions = newVideoIds(ids, format, quality, pending);
  if (!additions.length) return "Already downloading or queued at this quality.";
  for (const video of additions) {
    queue.push({
      uid: crypto.randomUUID(), id: video, format, quality,
      title: ids.length === 1 && typeof title === "string" ? title : "",
    });
  }
  if (active) publish(active.job);
  else advance();
}

function remember(result) {
  recent.unshift(result);
  recent.length = Math.min(recent.length, 20);
}

// A native port belongs to one item. Only its terminal event can start the next.
function advance(last = null) {
  while (queue.length) {
    const job = { ...queue.shift(), state: "starting" };
    let port;
    try {
      port = chrome.runtime.connectNative(host);
      active = { port, job };
      listen(port, job);
      port.postMessage({ action: "download", id: job.id, format: job.format, quality: job.quality });
      publish(job);
      return;
    } catch {
      active = null;
      port?.disconnect();
      last = { ...job, state: "error", error: setupError };
      remember(last);
    }
  }
  publish(last);
}

function listen(port, job) {
  function finish(result) {
    if (active?.port !== port) return;
    active = null;
    port.disconnect();
    const completed = result && { ...job, ...result };
    if (completed) remember(completed);
    advance(completed);
  }

  port.onMessage.addListener((message) => {
    if (active?.port !== port) return;
    switch (message.state) {
      case "downloading":
      case "processing":
        if (job.state === "cancelling") return;
        job.state = message.state;
        job.percent = message.percent;
        chrome.storage.session.set({ job });
        break;
      case "cancelled":
        finish(null);
        break;
      case "done":
      case "error":
        finish(message);
        break;
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    finish({ state: "error", error: error?.includes("host") ? setupError : "The helper stopped unexpectedly. Please try again." });
  });
}

// A restarted worker cannot reconnect to an old native process. Keep the waiting
// items, and report the interruption instead of downloading the first item twice.
const ready = chrome.storage.session.get(["job", "queue", "recent"]).then((saved) => {
  queue = saved.queue ?? [];
  recent = saved.recent ?? [];
  const job = saved.job;
  if (job && !["done", "error"].includes(job.state)) {
    const interrupted = { ...job, state: "error", error: "Download interrupted. Please try again." };
    remember(interrupted);
    advance(interrupted);
  } else if (queue.length) {
    advance();
  }
});

function handle(request) {
  switch (request.action) {
    case "download":
      return { error: enqueue(request) };
    case "cancel":
      if (active && active.job.uid === request.uid && active.job.state !== "cancelling") {
        active.job.state = "cancelling";
        publish(active.job);
        active.port.postMessage({ action: "cancel" });
      }
      break;
    case "remove":
      if (active) {
        queue = queue.filter((item) => item.uid !== request.uid);
        publish(active.job);
      }
      break;
    case "clearRecent":
      recent = [];
      publish(active?.job ?? null);
      break;
    case "dismiss":
      if (!active) publish(null);
      break;
    case "chooseDestination":
    case "resetDestination":
      return { error: changeDestination(request.action) };
    case "getDestination":
    case "folder":
      return chrome.runtime.sendNativeMessage(host, { action: request.action })
        .catch(() => ({ error: setupError }));
  }
  return {};
}

chrome.runtime.onMessage.addListener((request, sender, reply) => {
  if (sender.url !== chrome.runtime.getURL("popup.html")) return;
  ready.then(() => handle(request)).then(reply, (error) => reply({ error: error.message }));
  return true;
});
