import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("CLI --help routes through bin/cli.mjs from any cwd", () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, "bin", "cli.mjs"), "--help"], {
    cwd: os.tmpdir(),
    encoding: "utf8",
  });
  assert.match(out, /npx spotify-playlist-cleaner/);
  assert.match(out, /check/);
  assert.match(out, /delete/);
  assert.match(out, /ui/);
});

test("UI serves bundled static assets and /api/config without binding on import", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "spc-smoke-"));
  const port = 18000 + Math.floor(Math.random() * 1000);
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [path.join(ROOT, "bin", "cli.mjs"), "ui"], {
    cwd: tmp,
    env: { ...process.env, PORT: String(port), SPOTIFY_CLIENT_ID: "test-client-id" },
    stdio: "pipe",
  });

  const base = `http://127.0.0.1:${port}`;
  const waitForConfig = async () => {
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(`${base}/api/config`);
        if (res.ok) return await res.json();
      } catch {
        // server still booting
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("UI did not start");
  };

  try {
    const cfg = await waitForConfig();
    assert.equal(cfg.hasClientId, true);
    assert.equal(cfg.authenticated, false);
    assert.equal(cfg.redirectUri, `http://127.0.0.1:${port}/callback`);
    assert.equal(cfg.freeCatalogMode, true);
    assert.match(cfg.sharing, /User Management/i);
    assert.match(cfg.sharing, /Business tier/i);

    const html = await fetch(`${base}/`);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /spotify-playlist-cleaner/);
    const js = await fetch(`${base}/app.js`);
    assert.equal(js.status, 200);

    // OAuth PKCE redirect must include S256 challenge and state.
    const login = await fetch(`${base}/auth/login`, { redirect: "manual" });
    assert.equal(login.status, 302);
    const location = login.headers.get("location") || "";
    assert.match(location, /^https:\/\/accounts\.spotify\.com\/authorize\?/);
    assert.match(location, /code_challenge_method=S256/);
    assert.match(location, /state=/);

    // Invalid callback state and unauthenticated API calls are rejected.
    assert.equal((await fetch(`${base}/callback?code=x&state=wrong`)).status, 400);
    assert.equal((await fetch(`${base}/api/playlists`)).status, 401);
    const tracks = await fetch(`${base}/api/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playlist: "37i9dQZF1DXcBWIGoYBM5M" }),
    });
    assert.equal(tracks.status, 401);

    // Backup path traversal is rejected even with a manual token.
    const badBackup = await fetch(`${base}/api/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        playlist: "37i9dQZF1DXcBWIGoYBM5M",
        SPOTIFY_TOKEN: "fake",
        BACKUP_PATH: "../escape.json",
      }),
    });
    assert.equal(badBackup.status, 400);
    assert.match((await badBackup.json()).error, /BACKUP_PATH/);
  } finally {
    child.kill();
    await new Promise((r) => child.once("exit", r));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
