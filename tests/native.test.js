import assert from "node:assert/strict";
import { join, resolve } from "node:path";

const bin = ".local/bin/";

Deno.test("the native manifest allows only the extension ID derived from its public key", async () => {
  const extension = JSON.parse(await Deno.readTextFile("extension/manifest.json"));
  const helper = JSON.parse(await Deno.readTextFile(bin + "dev.yt2mp3.host.json"));
  const key = Uint8Array.from(atob(extension.key), (char) => char.charCodeAt(0));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", key));
  const id = Array.from(hash.slice(0, 16), (byte) =>
    String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join("");
  assert.deepEqual(helper.allowed_origins, ["chrome-extension://" + id + "/"]);
  assert.equal(helper.name, "dev.yt2mp3.host");
});

async function exchange(message, { length, localData } = {}) {
  const data = new TextEncoder().encode(JSON.stringify(message));
  const frame = new Uint8Array(data.length + 4);
  new DataView(frame.buffer).setUint32(0, length ?? data.length, true);
  frame.set(data, 4);
  const child = new Deno.Command(bin + "YT2MP3.exe", {
    stdin: "piped", stdout: "piped", windowsHide: true,
    env: localData ? { LOCALAPPDATA: localData } : {},
  }).spawn();
  const writer = child.stdin.getWriter();
  await writer.write(frame);
  await writer.close();
  const { stdout, code } = await child.output();
  assert.equal(code, 0);
  assert.equal(new DataView(stdout.buffer, stdout.byteOffset).getUint32(0, true), stdout.length - 4);
  return JSON.parse(new TextDecoder().decode(stdout.subarray(4)));
}

Deno.test("the compiled helper rejects unsafe requests before starting yt-dlp", async () => {
  const valid = { action: "download", id: "YE7VzlLtp-4", format: "mp3", quality: "192" };
  for (const change of [
    { id: valid.id + "\n" }, { id: "example.com" }, { action: "execute" },
    { quality: "192 --exec" }, { format: "mp4" }, { format: "other" },
  ]) {
    const reply = await exchange({ ...valid, ...change });
    assert.equal(reply.state, "error");
    assert.match(reply.error, /Invalid YouTube video ID|Unsupported format or quality/);
  }
  assert.equal((await exchange({}, { length: 4097 })).error, "Invalid message size.");
});

Deno.test("the helper remembers the destination across processes and resets without moving files", async () => {
  const localData = await Deno.makeTempDir({ dir: resolve(".local"), prefix: "destination-test-" });
  const send = (action, data) => exchange({ action, ...data }, { localData });
  const settings = join(localData, "YT2MP3");
  const folder = join(localData, "Música & vídeo");
  try {
    const original = await send("getDestination");
    assert.equal(original.custom, false);
    await Deno.mkdir(settings);
    await Deno.writeTextFile(join(settings, "destination.txt"), folder);
    const saved = await send("getDestination", { path: "untrusted" });
    assert.equal(saved.path, folder);
    assert.equal(saved.custom, true);

    const failed = await send("download", { id: "YE7VzlLtp-4", format: "mp3", quality: "320" });
    assert.match(failed.error, /saved folder is unavailable/);
    assert.deepEqual(await send("getDestination"), saved);

    await Deno.mkdir(folder);
    const existing = join(folder, "existing.mp3");
    await Deno.writeTextFile(existing, "keep");
    assert.deepEqual(await send("resetDestination"), original);
    assert.deepEqual(await send("getDestination"), original);
    assert.equal(await Deno.readTextFile(existing), "keep");
  } finally {
    assert.ok(localData.startsWith(resolve(".local", "destination-test-")));
    await Deno.remove(localData, { recursive: true });
  }
});
