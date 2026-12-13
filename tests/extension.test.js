import assert from "node:assert/strict";
import { downloadSettings, parseLinks, validId, videoId } from "../extension/video.js";

const id = "YE7VzlLtp-4";

Deno.test("new installs and saved legacy defaults use the highest quality", () => {
  const defaults = downloadSettings();
  assert.equal(defaults.mp3, "320");
  assert.equal(defaults.mp4, "best");
  const upgraded = downloadSettings({ format: "mp4", mp3: "192", mp4: "1080" });
  assert.deepEqual(upgraded, { ...defaults, format: "mp4" });
});

Deno.test("custom quality choices survive upgrades and reopening the popup", () => {
  const settings = downloadSettings({ format: "mp3", mp3: "128", mp4: "720" });
  assert.equal(settings.mp3, "128");
  assert.equal(settings.mp4, "720");
  settings.mp3 = "192";
  settings.mp4 = "1080";
  assert.deepEqual(downloadSettings(settings), settings);
});

Deno.test("extracts a single video and discards playlist, timestamp and tracking parameters", () => {
  for (const link of [
    "https://www.youtube.com/watch?list=PLdemo&v=" + id + "&index=4",
    "https://m.youtube.com/watch?v=" + id,
    "https://music.youtube.com/watch?v=" + id,
    "https://youtube.com/shorts/" + id + "?feature=share",
    "https://youtu.be/" + id + "?t=34",
    "https://www.youtube-nocookie.com/embed/" + id,
    "https://www.youtube.com/live/" + id + "/",
  ]) assert.equal(videoId(link), id, link);
});

Deno.test("rejects lookalike domains, non-video pages and invalid IDs", () => {
  for (const link of [
    undefined, "", "https://youtube.com/", "https://youtube.com/playlist?list=" + id,
    "https://youtube.com.evil.example/watch?v=" + id,
    "https://example.com@youtube.com/watch?v=" + id,
    "https://youtu.be/" + id + "/extra",
    "https://youtube.com/watch?v=01234%2F67890",
    "https://youtube.com/watch?v=short",
    "ftp://youtube.com/watch?v=" + id,
  ]) assert.equal(videoId(link), null, link);
  assert.equal(validId([id]), false);
  assert.equal(validId("0123456789_"), true);
});

Deno.test("pasted batches preserve order, normalize equivalent links and reject malformed input", () => {
  const links = "https://youtu.be/" + id + "\nhttps://youtube.com/watch?v=" + id
    + "  https://youtube.com/shorts/second_id_2";
  assert.deepEqual(parseLinks(links), [id, "second_id_2"]);
  assert.deepEqual(parseLinks("  \n"), []);
  assert.equal(parseLinks(links + "\nhttps://other.example/"), null);
});

const request = { action: "download", id, format: "mp3", quality: "192" };
const second = "second_id_2";
const third = "third_vid_3";

async function withWorker(test, session = {}) {
  const ports = [];
  let handler;
  const popup = "chrome-extension://test/popup.html";
  function connectNative() {
    const port = {
      messages: [],
      onMessage: { addListener: (fn) => port.receive = fn },
      onDisconnect: { addListener: (fn) => port.drop = fn },
      postMessage: (data) => port.messages.push(data),
      disconnect() { port.closed = true; },
    };
    ports.push(port);
    return port;
  }
  globalThis.chrome = {
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    storage: { session: {
      get: () => Promise.resolve(structuredClone(session)),
      set: (data) => Object.assign(session, structuredClone(data)),
    } },
    runtime: {
      connectNative,
      getURL: () => popup,
      onMessage: { addListener: (fn) => handler = fn },
    },
  };
  function send(data) {
    return new Promise((resolve) => handler(data, { url: popup }, resolve));
  }
  try {
    await import("../extension/background.js?test=" + crypto.randomUUID());
    await test({ send, session, ports });
  } finally {
    delete globalThis.chrome;
  }
}

Deno.test("folder selection and downloads are mutually exclusive, with validated native requests", () =>
  withWorker(async ({ send, session, ports }) => {
    assert.ok((await send({ ...request, quality: "192 --exec" })).error);
    assert.ok((await send({ ...request, format: "mp4" })).error);
    assert.ok((await send({ ...request, ids: [second, "invalid"] })).error);
    assert.equal(ports.length, 0);

    await send({ action: "chooseDestination", path: "untrusted" });
    assert.deepEqual(ports[0].messages, [{ action: "chooseDestination" }]);
    assert.equal(session.choosingFolder, true);
    assert.ok((await send(request)).error);
    assert.ok((await send({ action: "resetDestination" })).error);
    const destination = { state: "destination", path: "E:\\Music", custom: true };
    ports[0].receive(destination);
    assert.equal(session.choosingFolder, false);
    assert.deepEqual(session.destination, destination);
    await send({ action: "chooseDestination" });
    ports[1].drop();
    assert.equal(session.choosingFolder, false);
    assert.ok(session.folderError);
    assert.deepEqual(session.destination, destination);

    await send({ ...request, title: "title", url: "untrusted", path: "untrusted" });
    assert.deepEqual(ports[2].messages, [request]);
    assert.ok((await send({ action: "chooseDestination" })).error);
    ports[2].receive({ state: "done", file: "output.mp3", directory: destination.path });
    await send({ action: "resetDestination" });
    assert.deepEqual(ports[3].messages, [{ action: "resetDestination" }]);
    ports[3].receive({ state: "destination", path: "C:\\Downloads\\YT2MP3", custom: false });
    assert.equal(session.destination.custom, false);
    assert.equal(session.job.directory, destination.path);
    await send({ action: "dismiss" });
    assert.equal(session.job, null);
  }));

Deno.test("only one download runs, and mixed formats and batches start in order", () =>
  withWorker(async ({ send, session, ports }) => {
    await send({ ...request, title: "First" });
    ports[0].receive({ state: "downloading", percent: 45 });
    await send({ ...request, ids: [second, id, third, second] });
    assert.ok((await send(request)).error);
    const mp4 = { ...request, format: "mp4", quality: "best" };
    await send(mp4);
    await send({ ...request, quality: "320" });
    assert.equal(ports.length, 1);
    assert.equal(session.job.percent, 45);
    assert.deepEqual(session.queue.map((item) => item.id), [second, third, id, id]);
    assert.equal(new Set(session.queue.map((item) => item.uid)).size, 4);

    ports[0].receive({ state: "done", file: "1.mp3" });
    assert.ok(ports[0].closed);
    assert.deepEqual(ports[1].messages, [{ ...request, id: second }]);
    ports[0].drop();
    ports[0].receive({ state: "done" });
    assert.equal(ports.length, 2);
    ports[1].receive({ state: "error", error: "Unavailable" });
    assert.deepEqual(ports[2].messages, [{ ...request, id: third }]);
    ports[2].drop();
    assert.deepEqual(ports[3].messages, [mp4]);
    ports[3].receive({ state: "done", file: "4.mp4" });
    assert.deepEqual(ports[4].messages, [{ ...request, quality: "320" }]);
    ports[4].receive({ state: "done", file: "5.mp3" });
    assert.equal(session.job.file, "5.mp3");
    assert.deepEqual(session.queue, []);
    assert.deepEqual(session.recent.map((item) => item.state), ["done", "done", "error", "error", "done"]);
    assert.equal(session.recent[3].error, "Unavailable");
    await send({ action: "clearRecent" });
    assert.deepEqual(session.recent, []);
    assert.equal(session.job, null);
  }));

Deno.test("removing a waiting item or cancelling the current one cannot cancel its successor", () =>
  withWorker(async ({ send, session, ports }) => {
    await send({ ...request, ids: [id, second, third] });
    const first = session.job.uid;
    const last = session.queue[1].uid;
    await send({ action: "remove", uid: session.queue[0].uid });
    assert.deepEqual(session.queue.map((item) => item.id), [third]);
    assert.deepEqual(ports[0].messages, [request]);
    await send({ action: "cancel", uid: first });
    assert.deepEqual(ports[0].messages[1], { action: "cancel" });
    ports[0].receive({ state: "processing" });
    assert.equal(session.job.state, "cancelling");
    assert.equal(ports.length, 1);
    ports[0].receive({ state: "cancelled" });
    assert.equal(session.job.uid, last);
    await send({ action: "cancel", uid: first });
    await send({ action: "remove", uid: last });
    assert.deepEqual(ports[1].messages, [{ ...request, id: third }]);
    assert.deepEqual(session.recent, []);
    await send({ action: "cancel", uid: last });
    ports[1].receive({ state: "cancelled" });
    assert.equal(session.job, null);
  }));

Deno.test("a restarted worker reports the interrupted job and continues waiting items", () =>
  withWorker(({ session, ports }) => {
    assert.equal(session.recent[0].state, "error");
    assert.equal(session.recent[0].id, id);
    assert.deepEqual(ports[0].messages, [{ ...request, id: second }]);
    assert.deepEqual(session.queue, []);
  }, {
    job: { ...request, state: "downloading", uid: "old" },
    queue: [{ ...request, id: second, uid: "next" }],
  }));
