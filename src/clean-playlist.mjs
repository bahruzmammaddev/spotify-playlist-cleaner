#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import {
  API,
  DEFAULT_BACKUP_PATH,
  chunkUris,
  classifyEntry,
  safeBackupPath,
  spotifyFetch,
} from "./lib.mjs";

// Why loadEnvFile(".env"):
// Node >=22 handles .env natively; --env-file=.env works too and takes
// precedence because loadEnvFile does not overwrite existing process.env keys.
// Lookup respects process.cwd() so `npx` uses the caller's .env.
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    // Ignore missing .env (CI / npx from another directory).
  }
}

const args = new Set(process.argv.slice(2));
const SHOULD_DELETE = args.has("--delete");
const INCLUDE_LOCAL = args.has("--include-local");

const PLAYLIST_ID = process.env.SPOTIFY_PLAYLIST_ID;
const TOKEN = process.env.SPOTIFY_TOKEN;
const MARKET = process.env.SPOTIFY_MARKET || "AZ";
const BACKUP_PATH = process.env.BACKUP_PATH || DEFAULT_BACKUP_PATH;

if (!PLAYLIST_ID || !TOKEN) {
  console.error("Missing SPOTIFY_PLAYLIST_ID or SPOTIFY_TOKEN in environment / .env");
  process.exit(1);
}

async function collectUnplayable() {
  // Why `/items` + `items(item(...))`: Spotify's Feb 2026 migration removed
  // GET /playlists/{id}/tracks and renamed the entry field `track` -> `item`.
  let url = `${API}/playlists/${encodeURIComponent(PLAYLIST_ID)}/items?market=${encodeURIComponent(MARKET)}&limit=100&fields=items(item(uri,name,artists(name),is_playable,restrictions),is_local),next`;
  const items = [];

  while (url) {
    const data = await spotifyFetch(TOKEN, url);
    for (const entry of data.items || []) {
      const item = classifyEntry(entry, INCLUDE_LOCAL);
      if (item.reason) items.push(item);
    }
    url = data.next;
  }

  return items;
}

async function deleteUris(uris) {
  const chunks = chunkUris(uris);
  for (const chunk of chunks) {
    await spotifyFetch(TOKEN, `${API}/playlists/${encodeURIComponent(PLAYLIST_ID)}/items`, {
      method: "DELETE",
      body: JSON.stringify({ items: chunk.map((uri) => ({ uri })) }),
    });
  }
  return chunks.reduce((sum, chunk) => sum + chunk.length, 0);
}

const unplayable = await collectUnplayable();
const backup = safeBackupPath(BACKUP_PATH);
await fs.mkdir(path.dirname(backup.resolved), { recursive: true });
await fs.writeFile(backup.resolved, JSON.stringify(unplayable, null, 2));

console.log(`Found ${unplayable.length} unplayable/flagged tracks. Saved to ${backup.display}`);
if (unplayable.length > 0) {
  console.table(unplayable.slice(0, 25).map(({ uri, name, artists, reason }) => ({ uri, name, artists, reason })));
}

if (!SHOULD_DELETE) {
  console.log("Dry-run complete. Run with --delete to remove flagged tracks.");
  process.exit(0);
}

const removedCount = await deleteUris(unplayable.map((x) => x.uri));
console.log(`Removed ${removedCount} tracks from playlist ${PLAYLIST_ID}.`);
