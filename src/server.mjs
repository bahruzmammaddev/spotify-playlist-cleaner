import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  API,
  DEFAULT_BACKUP_PATH,
  DEFAULT_MUSICBRAINZ_USER_AGENT,
  chunkUris,
  classifyEntry,
  createCache,
  extractPlaylistId,
  formatSpotifyError,
  fetchItunes,
  fetchMusicBrainz,
  isTrackUri,
  mergeEnrichment,
  normalizeMetadataQuery,
  parsePastedTracks,
  safeBackupPath,
  spotifyFetch,
  suggestPlaylistMetadata,
} from "./lib.mjs";

// Why load .env here too:
// `npm run ui` / `npx ... ui` may use --env-file=.env, while direct
// `node src/server.mjs` still gets zero-dependency cwd .env support.
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    // Missing .env is fine: process.env / --env-file may supply values.
  }
}

// Why split asset and output roots:
// - Package assets (public/) resolve from import.meta.url so `npx` runs from
//   an empty folder or npm cache and still finds the bundled UI.
// - User-facing outputs (backups/) resolve from process.cwd() so backups land
//   next to the caller's .env, not inside the npm cache.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");

// Why enrichment stays opt-in and free:
// MusicBrainz + iTunes are read-only, require no paid/premium tier, and never
// edit a playlist. Auto mode only adds a suggestion to the scan response.
const MB_USER_AGENT = process.env.MUSICBRAINZ_USER_AGENT || DEFAULT_MUSICBRAINZ_USER_AGENT;
const AUTO_ENRICH = process.env.ENABLE_AUTO_ENRICH === "true";
const enrichCache = createCache();

// Why in-memory auth state:
// Access and refresh tokens never touch browser localStorage or disk. A local
// single-user tool needs no database; restarting the server clears the session.
const authState = {
  verifier: null,
  state: null,
  token: process.env.SPOTIFY_TOKEN || null,
  refreshToken: null,
  expiresAt: 0,
  user: null,
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function base64Url(buf) {
  return Buffer.from(buf).toString("base64url");
}

async function serveFile(res, filePath, contentType) {
  const data = await fs.readFile(filePath);
  res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
  res.end(data);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

// Why automatic token refresh:
// PKCE access tokens expire in ~1 hour. Renewing once on 401 (or shortly before
// expiry) using the in-memory refresh token keeps long / automatic sessions
// running without asking other users to re-login or storing tokens anywhere.
async function refreshAccessToken() {
  if (!authState.refreshToken || !CLIENT_ID) return null;
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: authState.refreshToken,
      client_id: CLIENT_ID,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) return null;
  authState.token = data.access_token;
  authState.refreshToken = data.refresh_token || authState.refreshToken;
  authState.expiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  authState.user = null;
  return authState.token;
}

async function spotifyRequest(token, url, options = {}) {
  if (token === authState.token && authState.refreshToken && authState.expiresAt && Date.now() > authState.expiresAt - 60_000) {
    await refreshAccessToken();
  }
  const activeToken = token === authState.token ? authState.token : token;
  try {
    return await spotifyFetch(activeToken, url, options);
  } catch (err) {
    if (err?.status === 401 && token === authState.token && authState.refreshToken) {
      const renewed = await refreshAccessToken();
      if (renewed) return spotifyFetch(renewed, url, options);
    }
    throw err;
  }
}

async function getMe(token) {
  if (!authState.user || authState.token !== token) {
    authState.user = await spotifyRequest(token, `${API}/me`);
  }
  return authState.user;
}

async function getPlaylists(token) {
  const playlists = [];
  // Why `items(total)`: Feb 2026 renamed playlist `tracks` -> `items`.
  let url = `${API}/me/playlists?limit=50&fields=items(id,name,owner(id),items(total)),next`;
  while (url) {
    const data = await spotifyRequest(token, url);
    for (const p of data.items || []) {
      playlists.push({
        id: p.id,
        name: p.name,
        ownerId: p.owner?.id || null,
        total: p.items?.total ?? p.tracks?.total ?? 0,
      });
    }
    url = data.next;
  }
  return playlists;
}

async function collectTracks(token, playlistId, market, includeLocal) {
  // Why `/items` instead of `/tracks`:
  // Spotify's Feb 2026 migration removed GET /playlists/{id}/tracks and renamed
  // the entry field `track` -> `item` (classifyEntry accepts both).
  let url = `${API}/playlists/${encodeURIComponent(playlistId)}/items?market=${encodeURIComponent(market)}&limit=100&fields=items(item(uri,name,artists(name),is_playable,restrictions),is_local),next`;
  const items = [];
  while (url) {
    const data = await spotifyRequest(token, url);
    for (const entry of data.items || []) {
      items.push(classifyEntry(entry, includeLocal));
    }
    url = data.next;
  }
  return items;
}

// Why cap and cache enrichment:
// free APIs have rate limits (MusicBrainz 1 req/s). A capped, cached, sequential
// pass enriches metadata without slowing the scan or tripping 429s. Failures
// fall back to Spotify-only data instead of breaking the audit.
async function enrichCollected(items, { maxItems = 40, genre = "hiphop" } = {}) {
  const sources = { musicbrainz: 0, itunes: 0, spotifyOnly: 0 };
  const enriched = [];
  const seen = new Set();

  for (const item of items || []) {
    if (enriched.length >= maxItems) break;
    const key = normalizeMetadataQuery(item.name, item.artists).toLowerCase();
    if (!key || seen.has(key)) {
      enriched.push(mergeEnrichment(item));
      sources.spotifyOnly++;
      continue;
    }
    seen.add(key);

    const cacheKey = `pair:${key}`;
    let pair = enrichCache.get(cacheKey);
    if (pair === undefined) {
      const mb = await fetchMusicBrainz(key, { userAgent: MB_USER_AGENT, cache: enrichCache });
      const itunes = await fetchItunes(key, { cache: enrichCache });
      pair = { mb, itunes };
      enrichCache.set(cacheKey, pair);
    }

    const merged = mergeEnrichment(item, pair.mb, pair.itunes);
    enriched.push(merged);
    if (merged.enriched.source === "musicbrainz") sources.musicbrainz++;
    else if (merged.enriched.source === "itunes") sources.itunes++;
    else sources.spotifyOnly++;
  }

  return {
    items: enriched,
    sources,
    suggested: suggestPlaylistMetadata(enriched, { genre }),
  };
}

async function deleteUris(token, playlistId, uris) {
  const chunks = chunkUris(uris);
  for (const chunk of chunks) {
    // Why `/items` + `{ items }`: Feb 2026 replaced DELETE /playlists/{id}/tracks
    // (body `tracks`) with DELETE /playlists/{id}/items (body `items`).
    await spotifyRequest(token, `${API}/playlists/${encodeURIComponent(playlistId)}/items`, {
      method: "DELETE",
      body: JSON.stringify({ items: chunk.map((uri) => ({ uri })) }),
    });
  }
  return chunks.reduce((sum, chunk) => sum + chunk.length, 0);
}

async function writeBackup(items, input) {
  const backup = safeBackupPath(input);
  await fs.mkdir(path.dirname(backup.resolved), { recursive: true });
  await fs.writeFile(
    backup.resolved,
    JSON.stringify({ createdAt: new Date().toISOString(), items }, null, 2),
  );
  return backup.display;
}

export function startServer() {
  const PORT = Number(process.env.PORT || 8787);
  const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || "";
  const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI || `http://127.0.0.1:${PORT}/callback`;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);

    try {
      // Static UI assets come only from the package's public/ folder.
      if (req.method === "GET" && reqUrl.pathname === "/") {
        await serveFile(res, path.join(PUBLIC_DIR, "index.html"), "text/html; charset=utf-8");
        return;
      }
      if (req.method === "GET" && reqUrl.pathname === "/app.js") {
        await serveFile(res, path.join(PUBLIC_DIR, "app.js"), "application/javascript; charset=utf-8");
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/config") {
        if (authState.token && !authState.user) {
          try {
            authState.user = await spotifyRequest(authState.token, `${API}/me`);
          } catch {
            // Manual token may lack /me scope; authenticated still reflects the token.
          }
        }
        return sendJson(res, 200, {
          hasClientId: Boolean(CLIENT_ID),
          redirectUri: REDIRECT_URI,
          authenticated: Boolean(authState.token),
          canRefresh: Boolean(authState.refreshToken),
          freeCatalogMode: true,
          sharing:
            "Personal tier: app owner needs active Premium and up to 5 users in User Management. " +
            "For wider/public use, apply for Spotify Business tier. " +
            "Free pasted-track metadata mode works without Spotify login.",
          user: authState.user ? { id: authState.user.id, display_name: authState.user.display_name } : null,
          env: {
            SPOTIFY_PLAYLIST_ID: process.env.SPOTIFY_PLAYLIST_ID || "",
            SPOTIFY_TOKEN: process.env.SPOTIFY_TOKEN ? "•••• (from .env)" : "",
            SPOTIFY_MARKET: process.env.SPOTIFY_MARKET || "AZ",
            BACKUP_PATH: process.env.BACKUP_PATH || DEFAULT_BACKUP_PATH,
          },
        });
      }

      if (req.method === "GET" && reqUrl.pathname === "/auth/login") {
        if (!CLIENT_ID) {
          return sendJson(res, 400, { error: "SPOTIFY_CLIENT_ID is not set in .env" });
        }
        const verifier = base64Url(crypto.randomBytes(32));
        const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
        const state = crypto.randomBytes(16).toString("hex");
        authState.verifier = verifier;
        authState.state = state;

        const params = new URLSearchParams({
          response_type: "code",
          client_id: CLIENT_ID,
          scope: "playlist-read-private playlist-modify-private playlist-modify-public",
          redirect_uri: REDIRECT_URI,
          state,
          code_challenge_method: "S256",
          code_challenge: challenge,
        });
        res.writeHead(302, { Location: `https://accounts.spotify.com/authorize?${params}` });
        res.end();
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/callback") {
        const code = reqUrl.searchParams.get("code");
        const state = reqUrl.searchParams.get("state");
        const error = reqUrl.searchParams.get("error");
        if (error) return sendJson(res, 400, { error });
        if (!code || !state || state !== authState.state || !authState.verifier) {
          return sendJson(res, 400, { error: "Invalid OAuth state or code" });
        }

        const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT_URI,
            client_id: CLIENT_ID,
            code_verifier: authState.verifier,
          }),
        });
        const tokenData = await tokenRes.json();
        if (!tokenRes.ok) {
          const detail = tokenData.error_description || tokenData.error || "Token exchange failed";
          const friendly = formatSpotifyError(tokenRes.status, detail);
          return sendJson(res, friendly.code ? 403 : 400, { error: friendly.message });
        }

        authState.token = tokenData.access_token;
        authState.refreshToken = tokenData.refresh_token || null;
        authState.expiresAt = Date.now() + (tokenData.expires_in || 3600) * 1000;
        authState.verifier = null;
        authState.state = null;
        authState.user = await spotifyRequest(authState.token, `${API}/me`);

        res.writeHead(302, { Location: "/?auth=ok" });
        res.end();
        return;
      }

      // Why /api/refresh:
      // PKCE access tokens expire in ~1 hour; refresh tokens stay in server
      // memory only, so users renew without re-running OAuth or using localStorage.
      if (req.method === "POST" && reqUrl.pathname === "/api/refresh") {
        if (!authState.refreshToken) {
          return sendJson(res, 400, { error: "No refresh token in memory; log in with Spotify first" });
        }
        const renewed = await refreshAccessToken();
        if (!renewed) return sendJson(res, 400, { error: "Refresh failed; log in with Spotify again" });
        return sendJson(res, 200, { ok: true, expiresAt: authState.expiresAt });
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/logout") {
        authState.token = process.env.SPOTIFY_TOKEN || null;
        authState.refreshToken = null;
        authState.user = null;
        authState.expiresAt = 0;
        authState.verifier = null;
        authState.state = null;
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/playlists") {
        const token = reqUrl.searchParams.get("token") || authState.token;
        if (!token) return sendJson(res, 401, { error: "Login with Spotify or provide SPOTIFY_TOKEN" });
        const playlists = await getPlaylists(token);
        return sendJson(res, 200, { playlists, ownerId: (await getMe(token)).id });
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/tracks") {
        const body = await readBody(req);
        const token = String(body.SPOTIFY_TOKEN || "").trim() || authState.token;
        const playlistId = extractPlaylistId(body.playlist || body.SPOTIFY_PLAYLIST_ID);
        const market = String(body.SPOTIFY_MARKET || "AZ").trim() || "AZ";
        const includeLocal = Boolean(body.includeLocal);

        if (!token) return sendJson(res, 401, { error: "Login with Spotify or provide SPOTIFY_TOKEN" });
        if (!playlistId) return sendJson(res, 400, { error: "Valid playlist URL or ID is required" });
        const backup = safeBackupPath(body.BACKUP_PATH);

        const items = await collectTracks(token, playlistId, market, includeLocal);
        const backupPath = await writeBackup(items, backup.display);
        const flagged = items.filter((x) => x.reason);
        const auto = AUTO_ENRICH || Boolean(body.autoEnrich);
        const enriched = auto
          ? await enrichCollected(items, { maxItems: 20, genre: body.genre || "hiphop" })
          : null;
        return sendJson(res, 200, {
          playlistId,
          total: items.length,
          flaggedCount: flagged.length,
          flaggedUris: flagged.filter((x) => x.deletable).map((x) => x.uri),
          backupPath,
          items,
          ...(enriched ? { enrichment: { sources: enriched.sources }, suggested: enriched.suggested, enrichedItems: enriched.items } : {}),
        });
      }

      // Why /api/enrich is separate and strictly read-only:
      // free MusicBrainz/iTunes APIs enrich metadata but cannot edit playlists.
      // WORKS WITHOUT SPOTIFY when `tracks` (pasted "Artist - Title" lines) is
      // supplied — a genuinely free path if the app owner lacks Premium.
      if (req.method === "POST" && reqUrl.pathname === "/api/enrich") {
        const body = await readBody(req);
        const token = String(body.SPOTIFY_TOKEN || "").trim() || authState.token;
        const playlistId = extractPlaylistId(body.playlist || body.SPOTIFY_PLAYLIST_ID);
        const market = String(body.SPOTIFY_MARKET || "AZ").trim() || "AZ";
        const includeLocal = Boolean(body.includeLocal);
        const genre = String(body.genre || "").trim() || "hiphop";
        const pasted = typeof body.tracks === "string" ? parsePastedTracks(body.tracks) : [];

        let items;
        let backupPath = null;
        if (pasted.length > 0) {
          items = pasted;
          backupPath = await writeBackup(items, body.BACKUP_PATH || "backups/pasted-catalog.json");
        } else {
          if (!token) {
            return sendJson(res, 401, {
              error: "Login with Spotify, provide SPOTIFY_TOKEN, or paste track lines in the metadata box",
            });
          }
          if (!playlistId) return sendJson(res, 400, { error: "Valid playlist URL or ID is required" });
          items = await collectTracks(token, playlistId, market, includeLocal);
        }

        const enriched = await enrichCollected(items, { genre });
        return sendJson(res, 200, {
          playlistId,
          total: items.length,
          enrichedCount: enriched.items.length,
          sources: enriched.sources,
          suggested: enriched.suggested,
          items: enriched.items,
          backupPath,
          mode: pasted.length > 0 ? "pasted-free" : "spotify",
          readOnly: true,
        });
      }

      // Why /api/auto-fix is the free one-click heal:
      // Spotify's own `market=AZ` flag already reports location-restricted and
      // broken tracks for free (is_playable === false / restrictions.reason /
      // null / invalid URI). This endpoint combines scan -> backup -> chunked
      // delete -> rescan in one action. No paid/premium API and no third-party
      // write calls are involved.
      if (req.method === "POST" && reqUrl.pathname === "/api/auto-fix") {
        const body = await readBody(req);
        const token = String(body.SPOTIFY_TOKEN || "").trim() || authState.token;
        const playlistId = extractPlaylistId(body.playlist || body.SPOTIFY_PLAYLIST_ID);
        const market = String(body.SPOTIFY_MARKET || "AZ").trim() || "AZ";
        const includeLocal = Boolean(body.includeLocal);

        if (!token) return sendJson(res, 401, { error: "Login with Spotify or provide SPOTIFY_TOKEN" });
        if (!playlistId) return sendJson(res, 400, { error: "Valid playlist URL or ID is required" });
        const backup = safeBackupPath(body.BACKUP_PATH);

        const before = await collectTracks(token, playlistId, market, includeLocal);
        const broken = before.filter((x) => x.deletable);
        const backupPath = await writeBackup(before.filter((x) => x.reason), backup.display);
        const removed = await deleteUris(token, playlistId, broken.map((x) => x.uri));
        const after = await collectTracks(token, playlistId, market, includeLocal);

        return sendJson(res, 200, {
          playlistId,
          market,
          found: broken.length,
          removed,
          remainingFlagged: after.filter((x) => x.reason).length,
          remainingItems: after,
          backupPath,
        });
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/remove") {
        const body = await readBody(req);
        const token = String(body.SPOTIFY_TOKEN || "").trim() || authState.token;
        const playlistId = extractPlaylistId(body.playlist || body.SPOTIFY_PLAYLIST_ID);
        const uris = Array.isArray(body.uris) ? body.uris : [];

        if (!token) return sendJson(res, 401, { error: "Login with Spotify or provide SPOTIFY_TOKEN" });
        if (!playlistId) return sendJson(res, 400, { error: "Valid playlist URL or ID is required" });
        if (uris.length === 0 || chunkUris(uris).length === 0) {
          return sendJson(res, 400, { error: "No deletable spotify:track: URIs selected" });
        }
        const backup = safeBackupPath(body.BACKUP_PATH);

        // Why backup before delete:
        // persist the selected URIs before any destructive Spotify API call.
        const backupPath = await writeBackup(
          uris.filter(isTrackUri).map((uri) => ({ uri, reason: "selected_for_removal" })),
          backup.display,
        );
        const removedCount = await deleteUris(token, playlistId, uris);
        return sendJson(res, 200, { playlistId, removedCount, backupPath });
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/advanced-clean") {
        const body = await readBody(req);
        const token = String(body.SPOTIFY_TOKEN || "").trim() || authState.token;
        const market = String(body.SPOTIFY_MARKET || "AZ").trim() || "AZ";
        const includeLocal = Boolean(body.includeLocal);
        const shouldDelete = Boolean(body.delete);

        if (!token) return sendJson(res, 401, { error: "Login with Spotify or provide SPOTIFY_TOKEN" });
        const manifestBackup = safeBackupPath(body.BACKUP_PATH || "backups/advanced-clean-manifest.json");

        // Why owner-only Advanced Mode:
        // whole-account auto-clean must never touch followed/collaborative
        // playlists owned by someone else. Verify owner.id === me.id server-side.
        const me = await getMe(token);
        const playlists = (await getPlaylists(token)).filter((p) => p.ownerId === me.id);
        const backupPath = await writeBackup(
          { ownerId: me.id, scannedPlaylists: playlists.length },
          manifestBackup.display,
        );

        const results = [];
        let flaggedTotal = 0;
        let removedTotal = 0;

        for (const p of playlists) {
          const items = await collectTracks(token, p.id, market, includeLocal);
          const flaggedUris = items.filter((x) => x.deletable).map((x) => x.uri);
          flaggedTotal += flaggedUris.length;

          const perPlaylistBackup = await writeBackup(
            items.filter((x) => x.reason),
            `backups/advanced-${p.id}.json`,
          );
          const removedCount = shouldDelete ? await deleteUris(token, p.id, flaggedUris) : 0;
          removedTotal += removedCount;
          results.push({
            id: p.id,
            name: p.name,
            flaggedCount: flaggedUris.length,
            removedCount,
            backupPath: perPlaylistBackup,
          });
        }

        return sendJson(res, 200, {
          ownerId: me.id,
          scannedPlaylists: playlists.length,
          flaggedTotal,
          removedTotal,
          dryRun: !shouldDelete,
          backupPath,
          playlists: results,
        });
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    } catch (err) {
      const status = err?.status || (/BACKUP_PATH|invalid|required|no deletable/i.test(err?.message || "") ? 400 : 500);
      sendJson(res, status, { error: err?.message || "Internal error", ...(err?.code ? { code: err.code } : {}) });
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`UI running at http://127.0.0.1:${PORT}`);
  });
  return server;
}

// Why direct-run guard:
// `node src/server.mjs` starts the UI, while `bin/cli.mjs` can import
// startServer() without accidentally binding a port during `--help` or tests.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer();
}
