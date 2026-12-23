import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  classifyEntry,
  createCache,
  fetchItunes,
  fetchMusicBrainz,
  formatSpotifyError,
  mergeEnrichment,
  normalizeMetadataQuery,
  parsePastedTracks,
  suggestPlaylistMetadata,
} from "../src/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("normalizeMetadataQuery: strips accents and keeps artist + title", () => {
  assert.equal(normalizeMetadataQuery("Şəhər Gecəsi", ["Kənan", "DJ X"]), "Kenan DJ X Seher Gecesi");
  assert.equal(normalizeMetadataQuery("", []), "");
});

test("createCache: caches values and expires them", async () => {
  const cache = createCache(10, 2);
  cache.set("a", 1);
  assert.equal(cache.get("a"), 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cache.get("a"), undefined);
});

test("free APIs work against local HTTP mocks with User-Agent and fallback", async () => {
  let mbHits = 0;
  let itunesHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/ws/2/recording")) {
      mbHits++;
      assert.match(req.headers["user-agent"] || "", /spotify-playlist-cleaner/);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ recordings: [{ title: "Crate Track", "artist-credit": [{ name: "Raw MC" }], releases: [{ title: "LP" }], id: "mb-1" }] }));
      return;
    }
    if (req.url.startsWith("/search")) {
      itunesHits++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ results: [{ trackName: "Crate Track", artistName: "Raw MC", collectionName: "LP", releaseDate: "1994-01-01", primaryGenreName: "Hip-Hop/Rap", trackId: 42 }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const cache = createCache();

  try {
    const q = "raw mc crate track";
    const mb = await fetchMusicBrainz(q, { base: `http://127.0.0.1:${port}/ws/2`, minIntervalMs: 0, cache, userAgent: "spotify-playlist-cleaner/test" });
    const itunes = await fetchItunes(q, { base: `http://127.0.0.1:${port}`, cache });
    assert.equal(mb.source, "musicbrainz");
    assert.equal(mb.artists, "Raw MC");
    assert.equal(itunes.genre, "Hip-Hop/Rap");
    assert.equal(itunes.year, "1994");

    // Cache prevents repeat network calls.
    await fetchMusicBrainz(q, { base: `http://127.0.0.1:${port}/ws/2`, minIntervalMs: 0, cache });
    await fetchItunes(q, { base: `http://127.0.0.1:${port}`, cache });
    assert.equal(mbHits, 1);
    assert.equal(itunesHits, 1);

    const merged = mergeEnrichment({ uri: "spotify:track:abc", name: "Crate Track", artists: "Raw MC", reason: "not_playable", deletable: true }, mb, itunes);
    assert.equal(merged.enriched.source, "musicbrainz");
    assert.equal(merged.enriched.album, "LP");
    assert.equal(merged.enriched.year, "1994");
    assert.equal(merged.reason, "not_playable");

    const fallback = mergeEnrichment({ uri: "spotify:track:abc", name: "Only Spotify", artists: "A", reason: null, deletable: false });
    assert.equal(fallback.enriched.source, "spotify-only");
    assert.equal(fallback.enriched.album, null);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("suggestPlaylistMetadata: lowercase-only name and ~270-300 char description", () => {
  const suggested = suggestPlaylistMetadata(
    [{ enriched: { genre: "Hip-Hop/Rap", year: "1994" } }, { enriched: { genre: "Boom Bap", year: "1997" } }],
    { genre: "Boom Bap" },
  );
  assert.equal(suggested.name, "for boom bap.");
  assert.match(suggested.description, /^[a-z0-9 .,:;'/-]+$/);
  assert.ok(suggested.description.length >= 270 && suggested.description.length <= 300, `len=${suggested.description.length}`);
});

test("Feb 2026 /items entry shape and actionable Premium 403", () => {
  const entry = {
    is_local: false,
    item: {
      uri: "spotify:track:abc1234567",
      name: "Greyed Out",
      artists: [{ name: "Local MC" }],
      is_playable: false,
      restrictions: { reason: "market" },
    },
  };
  assert.deepEqual(classifyEntry(entry, false), {
    uri: "spotify:track:abc1234567",
    name: "Greyed Out",
    artists: "Local MC",
    reason: "not_playable",
    deletable: true,
  });

  const err = formatSpotifyError(403, "Active premium subscription required for the owner of the app.");
  assert.equal(err.status, 403);
  assert.equal(err.code, "PREMIUM_REQUIRED");
  assert.match(err.message, /app owner account/i);
  assert.match(err.message, /pasted-track mode/i);
  const allow = formatSpotifyError(403, "User not registered in the Developer Dashboard");
  assert.equal(allow.code, "USER_NOT_ALLOWLISTED");
  assert.match(allow.message, /User Management/i);
});

test("parsePastedTracks: free no-token catalog input", () => {
  const parsed = parsePastedTracks(
    "DJ Shadow - Midnight in a Perfect World\nhttps://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh\n",
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].artists, "DJ Shadow");
  assert.equal(parsed[0].name, "Midnight in a Perfect World");
  assert.equal(parsed[1].uri, "spotify:track:4iV5W9uYEdYUVa79Axb7Rh");
});

test("/api/enrich and /api/auto-fix reject unauthenticated requests", async () => {
  const { spawn } = await import("node:child_process");
  const tmp = await import("node:fs/promises").then((fs) => fs.mkdtemp(path.join(os.tmpdir(), "spc-enrich-")));
  const port = 19000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [path.join(ROOT, "bin", "cli.mjs"), "ui"], {
    cwd: tmp,
    env: { ...process.env, PORT: String(port) },
    stdio: "pipe",
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(`${base}/api/config`)).ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, "UI did not start");

    for (const endpoint of ["/api/enrich", "/api/auto-fix"]) {
      const res = await fetch(`${base}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playlist: "37i9dQZF1DXcBWIGoYBM5M" }),
      });
      assert.equal(res.status, 401, endpoint);
    }
  } finally {
    child.kill();
    await new Promise((r) => child.once("exit", r));
    await import("node:fs/promises").then((fs) => fs.rm(tmp, { recursive: true, force: true }));
  }
});
