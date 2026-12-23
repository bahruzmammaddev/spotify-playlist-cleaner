import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import {
  chunkUris,
  classifyEntry,
  extractPlaylistId,
  getReason,
  safeBackupPath,
  spotifyFetch,
} from "../src/lib.mjs";

const PLAYLIST_ID = "37i9dQZF1DXcBWIGoYBM5M";

test("extractPlaylistId: url, uri, and raw ID", () => {
  assert.equal(extractPlaylistId(`https://open.spotify.com/playlist/${PLAYLIST_ID}?si=abc123`), PLAYLIST_ID);
  assert.equal(extractPlaylistId(`spotify:playlist:${PLAYLIST_ID}`), PLAYLIST_ID);
  assert.equal(extractPlaylistId(`https://open.spotify.com/playlist/${PLAYLIST_ID}#frag`), PLAYLIST_ID);
  assert.equal(extractPlaylistId(PLAYLIST_ID), PLAYLIST_ID);
  assert.equal(extractPlaylistId("  "), null);
  assert.equal(extractPlaylistId("short"), null);
  assert.equal(extractPlaylistId("not-a-playlist/???bad"), null);
});

test("safeBackupPath: allows .json filenames inside backups/ only", () => {
  const backupsDir = "/tmp/opencode/test-backups";
  assert.equal(safeBackupPath(undefined, backupsDir).display, "backups/unplayable-backup.json");
  assert.equal(safeBackupPath("backups/custom.json", backupsDir).display, "backups/custom.json");
  assert.equal(safeBackupPath("my-audit.json", backupsDir).display, "backups/my-audit.json");
  assert.equal(safeBackupPath("sub/dir.json", backupsDir).resolved, path.join(backupsDir, "dir.json"));

  assert.throws(() => safeBackupPath("../escape.json", backupsDir), /inside backups/);
  assert.throws(() => safeBackupPath("..\\escape.json", backupsDir), /inside backups/);
  assert.throws(() => safeBackupPath("/etc/passwd.json", backupsDir), /inside backups/);
  assert.throws(() => safeBackupPath("backups/notes.txt", backupsDir), /\.json/);
  assert.throws(() => safeBackupPath("backups/..", backupsDir), /\.json/);
});

test("getReason / classifyEntry: null, local, invalid URI, playable, restrictions", () => {
  const playable = { track: { uri: `spotify:track:${"a".repeat(22)}`, name: "Good", artists: [{ name: "Artist" }], is_playable: true } };
  assert.equal(getReason(playable), null);
  assert.equal(classifyEntry(playable).deletable, false);

  assert.equal(getReason({ track: null }), "null_track");
  assert.equal(classifyEntry({ track: null }).deletable, false);

  const local = { is_local: true, track: { uri: "spotify:local:track", name: "Local", artists: [] } };
  assert.equal(getReason(local), null);
  assert.equal(getReason(local, true), "local_file");
  assert.equal(classifyEntry(local, true).deletable, false);

  const missingUri = { track: { name: "Hidden", artists: [] } };
  assert.equal(getReason(missingUri), "invalid_uri");
  assert.equal(classifyEntry(missingUri).deletable, false);

  const unplayable = { track: { ...playable.track, is_playable: false } };
  assert.equal(getReason(unplayable), "not_playable");
  assert.equal(classifyEntry(unplayable).deletable, true);

  const restricted = { track: { ...playable.track, restrictions: { reason: "market" } } };
  assert.equal(getReason(restricted), "restricted:market");
  assert.equal(classifyEntry(restricted).deletable, true);
});

test("classifyEntry: returns display metadata for backups and table", () => {
  const uri = `spotify:track:${"b".repeat(22)}`;
  const item = classifyEntry({
    track: { uri, name: "Greyed Out", artists: [{ name: "A" }, { name: "B" }], is_playable: false },
  });
  assert.deepEqual(item, {
    uri,
    name: "Greyed Out",
    artists: "A, B",
    reason: "not_playable",
    deletable: true,
  });
});

test("chunkUris: filters, dedupes, and respects Spotify's 100-URI limit", () => {
  const uris = Array.from({ length: 250 }, (_, i) => `spotify:track:${String(i).padStart(22, "0")}`);
  const input = [...uris, uris[0], "spotify:local:file", "spotify:playlist:abc", null];
  const chunks = chunkUris(input);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks.map((c) => c.length), [100, 100, 50]);
  assert.equal(new Set(chunks.flat()).size, 250);
  assert.ok(chunks.flat().every((u) => u.startsWith("spotify:track:")));
  assert.deepEqual(chunkUris([]), []);
});

test("spotifyFetch: retries HTTP 429 using Retry-After", async () => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(429, { "Retry-After": "0", "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { status: 429, message: "rate limited" } }));
      return;
    }
    assert.equal(req.headers.authorization, "Bearer test-token");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, hits }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const data = await spotifyFetch("test-token", `http://127.0.0.1:${port}/`);
    assert.deepEqual(data, { ok: true, hits: 2 });
    assert.equal(hits, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
