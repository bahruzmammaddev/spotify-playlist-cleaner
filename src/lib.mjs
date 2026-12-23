import path from "node:path";

// Why a shared pure-logic module:
// CLI and web UI must classify tracks, sanitize backups, and chunk deletes
// identically. Keeping these functions pure makes them unit-testable with
// `node --test` without binding a port or calling Spotify.
export const API = "https://api.spotify.com/v1";
export const DEFAULT_BACKUP_PATH = "backups/unplayable-backup.json";
export const DELETE_CHUNK_SIZE = 100;

export function extractPlaylistId(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const match = raw.match(/(?:spotify:playlist:|open\.spotify\.com\/playlist\/|\/playlist\/)([A-Za-z0-9]+)/);
  const candidate = match ? match[1] : raw;
  return /^[A-Za-z0-9]{10,50}$/.test(candidate) ? candidate : null;
}

export function isTrackUri(uri) {
  return typeof uri === "string" && uri.startsWith("spotify:track:");
}

// Why constrain backups under process.cwd()/backups/:
// BACKUP_PATH comes from .env or the UI. Only a .json filename inside backups/
// is honored; absolute paths and `../` traversal are rejected.
export function safeBackupPath(input, backupsDir = path.resolve(process.cwd(), "backups")) {
  const raw = String(input || process.env.BACKUP_PATH || DEFAULT_BACKUP_PATH).trim();
  const normalized = raw.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.includes("../")) {
    throw new Error("BACKUP_PATH must be a filename inside backups/");
  }
  const base = path.basename(normalized);
  if (!base || base === "." || base === ".." || !base.endsWith(".json")) {
    throw new Error("BACKUP_PATH must be a .json filename inside backups/");
  }
  const root = path.resolve(backupsDir);
  const resolved = path.resolve(root, base);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("BACKUP_PATH must be inside backups/");
  }
  return { resolved, display: `backups/${base}` };
}

// Why flag these cases:
// null/hidden tracks, local files (opt-in), invalid/missing URIs,
// is_playable === false, and restrictions.reason are all shown for audit.
// Non-spotify:track: URIs are never sent to DELETE.
export function getReason(entry, includeLocal = false) {
  const track = entry?.track;
  if (!track) return "null_track";
  if (entry.is_local || track.is_local) return includeLocal ? "local_file" : null;
  if (!isTrackUri(track.uri)) return "invalid_uri";
  if (track.is_playable === false) return "not_playable";
  if (track.restrictions?.reason) return `restricted:${track.restrictions.reason}`;
  return null;
}

export function classifyEntry(entry, includeLocal = false) {
  const reason = getReason(entry, includeLocal);
  const uri = entry?.track?.uri ?? null;
  return {
    uri,
    name: entry?.track?.name ?? "unknown",
    artists: (entry?.track?.artists || []).map((a) => a.name).join(", "),
    reason,
    deletable: Boolean(reason && isTrackUri(uri)),
  };
}

// Why dedupe + chunk by 100:
// Spotify DELETE /v1/playlists/{id}/tracks accepts at most 100 URIs per call,
// and duplicate URIs waste rate-limit budget.
export function chunkUris(uris, size = DELETE_CHUNK_SIZE) {
  const clean = [...new Set((Array.isArray(uris) ? uris : []).filter(isTrackUri))];
  const chunks = [];
  for (let i = 0; i < clean.length; i += size) {
    chunks.push(clean.slice(i, i + size));
  }
  return chunks;
}

// Why retry 429 with Retry-After:
// long paginated scans and account-wide audits hit Spotify rate limits;
// honoring Retry-After avoids aborting halfway through.
export async function spotifyFetch(token, url, options = {}, retries = 0, sleep = defaultSleep) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });

  if (res.status === 429 && retries < 5) {
    const retryAfter = Number(res.headers.get("retry-after") || "2");
    await sleep((Number.isFinite(retryAfter) ? retryAfter : 2) * 1000);
    return spotifyFetch(token, url, options, retries + 1, sleep);
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Spotify API ${res.status}: ${text}`);
  }

  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
