#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Why loadEnvFile(".env") instead of a dotenv package:
// Node >=22 supports .env natively, and --env-file=.env (used by npm scripts)
// is compatible because loadEnvFile does not overwrite already-set variables.
// Ignored errors keep CI / npx-from-any-cwd runs working without a local .env.
if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(".env");
  } catch {
    // No .env in the current working directory; env vars or --env-file may supply values.
  }
}

// Why resolve from import.meta.url:
// when executed through `npx` (or `npx github:<user>/spotify-playlist-cleaner`),
// process.cwd() is the caller's directory, while src/ and public/ live beside bin/.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_SCRIPT = path.join(ROOT, "src", "clean-playlist.mjs");
const SERVER_SCRIPT = path.join(ROOT, "src", "server.mjs");

const HELP = `spotify-playlist-cleaner

Usage:
  npx spotify-playlist-cleaner [command] [options]
  npx github:<user>/spotify-playlist-cleaner [command] [options]

Commands:
  check    Audit a playlist, write a backup (default dry-run; no deletion)
  delete   Audit, write a backup, then delete flagged tracks (chunked, 100 URIs)
  ui       Start the local web UI (default command) with OAuth login

Options:
  --include-local   Also flag local files (is_local: true)
  --help, -h        Show this help

Environment (.env in cwd, --env-file=.env, or process.env):
  SPOTIFY_CLIENT_ID     OAuth client ID (required for web UI login)
  SPOTIFY_REDIRECT_URI  Default: http://127.0.0.1:8787/callback
  PORT                  Default: 8787
  SPOTIFY_PLAYLIST_ID   Playlist ID for CLI check/delete
  SPOTIFY_TOKEN         Manual OAuth token override
  SPOTIFY_MARKET        Default: AZ
  BACKUP_PATH           Default: backups/unplayable-backup.json

Examples:
  npx spotify-playlist-cleaner check
  npx spotify-playlist-cleaner delete --include-local
  npx spotify-playlist-cleaner ui
  node --env-file=.env src/clean-playlist.mjs --delete
`;

function spawnScript(script, args) {
  // Forward stdio so interactive output (console.table) and exit codes behave
  // identically to running the script directly via npm scripts.
  const child = spawn(process.execPath, [script, ...args], {
    stdio: "inherit",
    env: process.env,
  });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const [first, ...rest] = argv;

  if (first === "--help" || first === "-h" || first === "help") {
    console.log(HELP);
    return;
  }

  if (first === "ui" || !first) {
    // Importing by file URL guarantees the resolved src/server.mjs is used,
    // independent of cwd or npx cache layout. startServer() is exported so
    // importing never binds a port implicitly (safe for --help and tests).
    const { startServer } = await import(pathToFileURL(SERVER_SCRIPT).href);
    startServer();
    return;
  }

  if (first === "check" || first === "delete") {
    const extra = rest.includes("--include-local") ? ["--include-local"] : [];
    spawnScript(CLI_SCRIPT, first === "delete" ? ["--delete", ...extra] : extra);
    return;
  }

  // Allows `npx spotify-playlist-cleaner --delete` / `--include-local`
  // to pass straight through to the CLI as a dry-run by default.
  spawnScript(CLI_SCRIPT, argv);
}

await main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
