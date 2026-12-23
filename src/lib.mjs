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
// Why `item ?? track`:
// Spotify's Feb 2026 Web API migration renamed playlist entry `track` to
// `item`. Supporting both keeps the classifier safe with older cached fixtures.
export function getReason(entry, includeLocal = false) {
  const track = entry?.item ?? entry?.track;
  if (!track) return "null_track";
  if (entry.is_local || track.is_local) return includeLocal ? "local_file" : null;
  if (!isTrackUri(track.uri)) return "invalid_uri";
  if (track.is_playable === false) return "not_playable";
  if (track.restrictions?.reason) return `restricted:${track.restrictions.reason}`;
  return null;
}

export function classifyEntry(entry, includeLocal = false) {
  const reason = getReason(entry, includeLocal);
  const track = entry?.item ?? entry?.track;
  const uri = track?.uri ?? null;
  return {
    uri,
    name: track?.name ?? "unknown",
    artists: (track?.artists || []).map((a) => a.name).join(", "),
    reason,
    deletable: Boolean(reason && isTrackUri(uri)),
  };
}

// Why parse pasted tracks:
// Personal-tier Spotify Web API requires an active Premium subscription on the
// APP OWNER account. When a user cannot call Spotify yet, they can still paste
// "Artist - Title" lines (or track links/URIs) from the Spotify client and get
// 100% free, read-only MusicBrainz/iTunes enrichment + a local backup.
export function parsePastedTracks(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 500)
    .map((line) => {
      const uri = line.match(/spotify:track:([A-Za-z0-9]+)/)?.[0]
        || line.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/)?.[0]
        ?.replace("open.spotify.com/track/", "spotify:track:")
        || null;
      const clean = line.replace(/https?:\/\/open\.spotify\.com\/track\/[A-Za-z0-9]+/g, "").replace(/spotify:track:[A-Za-z0-9]+/g, "").replace(/^[\s\-–—|•\d.)]+/, "").trim();
      const parts = clean.split(/\s+[-–—]\s+/);
      const artists = parts.length > 1 ? parts[0] : "";
      const name = parts.length > 1 ? parts.slice(1).join(" - ") : clean;
      return {
        uri,
        name: name || "unknown",
        artists,
        reason: "pasted_entry",
        deletable: false,
      };
    });
}

// Why dedupe + chunk by 100:
// Spotify DELETE /v1/playlists/{id}/items accepts at most 100 URIs per call,
// and duplicate URIs waste rate-limit budget.
export function chunkUris(uris, size = DELETE_CHUNK_SIZE) {
  const clean = [...new Set((Array.isArray(uris) ? uris : []).filter(isTrackUri))];
  const chunks = [];
  for (let i = 0; i < clean.length; i += size) {
    chunks.push(clean.slice(i, i + size));
  }
  return chunks;
}

// Why this special-case 403:
// Spotify's Personal tier enforces an active Premium subscription on the APP
// OWNER account server-side. No free third-party API can edit a Spotify
// playlist, so the honest fix is an actionable message (and legitimate free
// routes: Premium-owned app + allowlist, or an eligible trial), not a bypass.
export function formatSpotifyError(status, text) {
  if (status === 403 && /active premium subscription required/i.test(text)) {
    const err = new Error(
      "Spotify Personal tier requires an active Premium subscription on the APP OWNER account " +
      "(status changes can take a few hours to propagate). No free 3rd-party API can edit a Spotify " +
      "playlist: MusicBrainz/iTunes are read-only metadata sources. Legitimate options: " +
      "(1) activate Premium on the app owner account, " +
      "(2) use a Client ID owned by someone with Premium and add your email in User Management, " +
      "(3) try an eligible Spotify Premium free trial, " +
      "(4) use the free pasted-track mode in 06 / catalog metadata (no Spotify API call). " +
      "Docs: https://developer.spotify.com/personal/documentation/web-api/concepts/access-tiers",
    );
    err.status = 403;
    err.code = "PREMIUM_REQUIRED";
    return err;
  }
  if (status === 403 && /user management|not registered|allowlist/i.test(text)) {
    const err = new Error(
      "Spotify Personal app allowlist: add your account email in Developer Dashboard → User Management " +
      "(app owner + up to 5 users). Docs: https://developer.spotify.com/personal/documentation/web-api/concepts/user-management",
    );
    err.status = 403;
    err.code = "USER_NOT_ALLOWLISTED";
    return err;
  }
  const err = new Error(`Spotify API ${status}: ${text}`);
  err.status = status;
  return err;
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
    throw formatSpotifyError(res.status, text);
  }

  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// Free, read-only catalog metadata enrichment (MusicBrainz + iTunes Search).
// Why these APIs only:
// Both are free and need no paid/premium tier, and both are read-only. They can
// verify/enrich track & artist metadata, but they CANNOT edit Spotify playlists.
// All playlist writes stay in the existing Spotify OAuth code; no paid API path
// is introduced anywhere.
// ---------------------------------------------------------------------------

export const DEFAULT_MUSICBRAINZ_USER_AGENT = "spotify-playlist-cleaner/1.0.0 (local tool)";
export const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2";
export const ITUNES_BASE = "https://itunes.apple.com";

const AZ_TRANSLIT = {
  ə: "e", Ə: "E", ş: "s", Ş: "S", ğ: "g", Ğ: "G",
  ı: "i", İ: "I", ö: "o", Ö: "O", ü: "u", Ü: "U",
  ç: "c", Ç: "C",
};

function cleanText(value) {
  return String(value ?? "")
    .replace(/[əƏşŞğĞıİöÖüÜçÇ]/g, (ch) => AZ_TRANSLIT[ch])
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9 &'-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMetadataQuery(name, artists = []) {
  const artistPart = Array.isArray(artists)
    ? artists.map(cleanText).filter(Boolean).join(" ")
    : cleanText(artists);
  const title = cleanText(name);
  return [artistPart, title].filter(Boolean).join(" ").slice(0, 200);
}

// Why a tiny in-memory cache:
// repeated scans of the same playlist must not re-hit free APIs or trip
// MusicBrainz's 1 req/s rule. No database or disk persistence needed.
export function createCache(ttlMs = 10 * 60_000, maxEntries = 500) {
  const store = new Map();
  return {
    get(key) {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (Date.now() > hit.expires) {
        store.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      if (store.size >= maxEntries) store.delete(store.keys().next().value);
      store.set(key, { value, expires: Date.now() + ttlMs });
    },
    get size() {
      return store.size;
    },
  };
}

async function freeFetchJson(url, { fetchImpl = fetch, headers = {}, timeoutMs = 8000, retries = 0, sleep = defaultSleep } = {}) {
  const res = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 429 && retries < 3) {
    const retryAfter = Number(res.headers.get("retry-after") || "1");
    await sleep((Number.isFinite(retryAfter) ? retryAfter : 1) * 1000);
    return freeFetchJson(url, { fetchImpl, headers, timeoutMs, retries: retries + 1, sleep });
  }
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

export async function fetchMusicBrainz(query, options = {}) {
  const {
    userAgent = DEFAULT_MUSICBRAINZ_USER_AGENT,
    base = MUSICBRAINZ_BASE,
    fetchImpl = fetch,
    cache,
    minIntervalMs = 1000,
    sleep = defaultSleep,
  } = options;
  const q = normalizeMetadataQuery(query);
  if (!q) return null;
  const key = `mb:${q.toLowerCase()}`;
  if (cache?.get(key) !== undefined) return cache.get(key);

  if (minIntervalMs > 0) await sleep(minIntervalMs);
  const url = `${base}/recording?query=${encodeURIComponent(q)}&fmt=json&limit=1`;
  const data = await freeFetchJson(url, {
    fetchImpl,
    headers: { "User-Agent": userAgent, Accept: "application/json" },
    sleep,
  }).catch(() => null);

  const rec = data?.recordings?.[0] ?? null;
  const result = rec
    ? {
        source: "musicbrainz",
        title: rec.title || null,
        artists: (rec["artist-credit"] || []).map((c) => c.name || c.artist?.name).filter(Boolean).join(", ") || null,
        album: rec.releases?.[0]?.title || null,
        id: rec.id || null,
      }
    : null;
  if (cache) cache.set(key, result);
  return result;
}

export async function fetchItunes(query, options = {}) {
  const { base = ITUNES_BASE, fetchImpl = fetch, cache, sleep = defaultSleep } = options;
  const q = normalizeMetadataQuery(query);
  if (!q) return null;
  const key = `itunes:${q.toLowerCase()}`;
  if (cache?.get(key) !== undefined) return cache.get(key);

  const url = `${base}/search?term=${encodeURIComponent(q)}&entity=song&limit=1`;
  const data = await freeFetchJson(url, { fetchImpl, sleep }).catch(() => null);
  const hit = data?.results?.[0] ?? null;
  const result = hit
    ? {
        source: "itunes",
        title: hit.trackName || null,
        artists: hit.artistName || null,
        album: hit.collectionName || null,
        year: hit.releaseDate ? String(hit.releaseDate).slice(0, 4) : null,
        genre: hit.primaryGenreName || null,
        id: hit.trackId ?? null,
      }
    : null;
  if (cache) cache.set(key, result);
  return result;
}

// Why merge in this order:
// MusicBrainz is strongest for recording/artist identity, iTunes adds album,
// year and genre, and Spotify always remains the fallback so no field is
// ever `undefined` in backups or UI output.
export function mergeEnrichment(track, mb = null, itunes = null) {
  const artistsFromSpotify = (track?.artists || "").toString();
  return {
    uri: track?.uri ?? null,
    name: track?.name ?? "unknown",
    artists: artistsFromSpotify || "unknown",
    reason: track?.reason ?? null,
    deletable: Boolean(track?.deletable),
    enriched: {
      title: mb?.title || itunes?.title || track?.name || "unknown",
      artists: mb?.artists || itunes?.artists || artistsFromSpotify || "unknown",
      album: mb?.album || itunes?.album || null,
      year: itunes?.year || null,
      genre: itunes?.genre || null,
      source: mb ? "musicbrainz" : itunes ? "itunes" : "spotify-only",
    },
  };
}

const DESCRIPTION_FILLERS = [
  " curated for naming consistency and regularly audited for broken links, hidden tracks, and regional licensing grey-outs.",
  " backups are written before every cleanup so temporary licensing dips never cause permanent losses.",
  " descriptions stay documentation-only while the cleaner flags unavailable, restricted, local, and missing-uri tracks before any deletion.",
  " kept tidy by auditing unplayable and restricted items so the sequence stays unbroken across markets and devices.",
];

function clampDescription(text, min = 270, max = 300) {
  let out = text.toLowerCase().replace(/\s+/g, " ").trim();
  for (const filler of DESCRIPTION_FILLERS) {
    if (out.length >= min) break;
    out += filler;
  }
  if (out.length > max) {
    const cut = out.slice(0, max + 1);
    const lastSpace = cut.lastIndexOf(" ");
    out = (lastSpace > min ? cut.slice(0, lastSpace) : cut.slice(0, max)).replace(/[ ,.;:-]+$/, "");
    if (!out.endsWith(".")) out += ".";
  }
  return out;
}

// Why suggestion-only:
// the documented `for [genre].` + ~270–300 char standard guides curation, but
// runtime code never renames or edits a Spotify playlist automatically.
export function suggestPlaylistMetadata(items = [], { genre = "hiphop" } = {}) {
  const cleanGenre = cleanText(genre).toLowerCase().replace(/[^a-z0-9 ]+/g, "").trim().replace(/\s+/g, " ") || "hiphop";
  const genres = [...new Set((items || []).map((x) => x?.enriched?.genre).filter(Boolean))].slice(0, 3);
  const years = (items || []).map((x) => x?.enriched?.year).filter(Boolean).sort();
  const span = years.length >= 2 ? `${years[0]}-${years.at(-1)}` : years[0] || null;
  const genreWord = genres.length ? genres.join(", ") : `${cleanGenre} cuts`;

  const base =
    `for ${cleanGenre}. a lowercase-only crate of ${genreWord} gathered from free catalog metadata` +
    `${span ? ` spanning ${span}` : ""} for patient listening, deep digs, and uninterrupted sessions.`;
  return {
    name: `for ${cleanGenre}.`,
    description: clampDescription(base),
  };
}
