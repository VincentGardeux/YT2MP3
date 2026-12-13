export const choices = {
  mp3: { "128": "128 kbps", "192": "192 kbps", "320": "320 kbps" },
  mp4: { "720": "Up to 720p", "1080": "Up to 1080p", best: "Best available" },
};

export function downloadSettings({ format = "mp3", mp3 = "320", mp4 = "best", version } = {}) {
  // The original popup saved both defaults even when only the format changed.
  if (!version) {
    if (mp3 === "192") mp3 = "320";
    if (mp4 === "1080") mp4 = "best";
  }
  return { version: 2, format, mp3, mp4 };
}

export function videoId(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
    return null;
  }

  const { hostname, pathname } = url;
  let id;
  if (hostname === "youtu.be") {
    id = pathname.match(/^\/([^/]+)\/?$/)?.[1];
  } else if (["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"].includes(hostname)) {
    id = pathname === "/watch"
      ? url.searchParams.get("v")
      : pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)\/?$/)?.[1];
  } else if (["www.youtube-nocookie.com", "youtube-nocookie.com"].includes(hostname)) {
    id = pathname.match(/^\/embed\/([^/]+)\/?$/)?.[1];
  }
  return validId(id) ? id : null;
}

export function validId(id) {
  return typeof id === "string" && /^[\w-]{11}$/.test(id);
}

export function parseLinks(text) {
  if (!text.trim()) return [];
  const ids = text.trim().split(/\s+/).map(videoId);
  return ids.includes(null) ? null : [...new Set(ids)];
}

export function newVideoIds(ids, format, quality, jobs) {
  const pending = new Set(jobs
    .filter((job) => job.format === format && job.quality === quality)
    .map((job) => job.id));
  return [...new Set(ids)].filter((id) => !pending.has(id));
}
