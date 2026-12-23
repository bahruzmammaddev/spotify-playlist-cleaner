# Release runbook: `spotify-playlist-cleaner`

Three workflows in one place: (1) local + OAuth PKCE testing, (2) clean GitHub push, (3) npm registry publishing. Every guardrail explains **why** it exists.

Prerequisites: Node.js >= 22 (`node -v`), git, npm account, and a **Personal-tier Spotify app** with your own email added in **User Management** (Spotify requires this before OAuth login works for the developer account).

---

## 1. Local + OAuth PKCE testing

### 1.1 Configure `.env` (never commit it)

```bash
cp .env.example .env
cat > .env << 'ENV'
SPOTIFY_CLIENT_ID=f3ae2257a27c4850b8759d2b46dce7de
SPOTIFY_REDIRECT_URI=http://127.0.0.1:8787/callback
PORT=8787

SPOTIFY_PLAYLIST_ID=your_playlist_id_here
SPOTIFY_TOKEN=
SPOTIFY_MARKET=AZ
BACKUP_PATH=backups/unplayable-backup.json
ENV
chmod 600 .env
```

**Why `SPOTIFY_TOKEN=` empty:** the default path must prove the PKCE login works end-to-end, not silently rely on a manually pasted token. **Why `chmod 600`:** `.env` is gitignored, but filesystem permissions are an extra layer in case a token is added later. `SPOTIFY_CLIENT_ID` is a public OAuth identifier, not a secret, but the file as a whole must stay local because it may later hold tokens or a client secret.

### 1.2 Spotify Developer Dashboard

1. Open your app → **Settings** → **Redirect URIs** → add `http://127.0.0.1:8787/callback` exactly (no trailing slash).
2. Open **User Management** → add your own Spotify account email.
3. Confirm app type is **Personal** (not Business/Enterprise).

**Why:** Spotify rejects PKCE token exchange with `invalid_grant` if the redirect URI does not match byte-for-byte or if the authenticating user is not in User Management. Verifying against a real Personal-tier app catches these before anyone else downloads the tool.

### 1.3 Automated suite (zero dependencies)

```bash
npm test          # node --test
npm pack --dry-run
```

**Why:** `test/lib.test.mjs` covers playlist URL/ID parsing, backup path sanitization, track classification, 100-URI chunking, and HTTP 429 `Retry-After` (using a local HTTP server). `test/smoke.test.mjs` verifies `bin/cli.mjs --help` and that `bin/cli.mjs ui` serves bundled assets and `/api/config` from an outside cwd. Catching path/chunk/classification regressions here avoids destructive bugs against real playlists.

### 1.4 Manual UI checklist (`npm run ui` → `http://127.0.0.1:8787`)

| # | Action | Expected result | Why it matters |
|---|--------|-----------------|----------------|
| 1 | `GET /api/config` | `hasClientId: true`, `authenticated: false`, `redirectUri: http://127.0.0.1:8787/callback` | Confirms `.env` loaded from cwd and redirect matches Dashboard |
| 2 | Click **login with spotify (pkce)** | Redirects to `accounts.spotify.com/authorize` with `code_challenge_method=S256` and `state`; after approval returns `/?auth=ok`, status shows your display name | Verifies PKCE verifier/challenge and state check |
| 3 | `GET /api/playlists` | Dropdown lists your playlists; `ownerId` equals your `me.id` | Verifies read scope and owner identity for Advanced Mode |
| 4 | Pick a playlist URL or ID → **scan tracks & backup** (`/api/tracks`) | Track table renders; flagged rows show `null_track`, `not_playable`, `restricted:*`, `invalid_uri`, or `local_file` (with checkbox); `backups/unplayable-backup.json` created in **your cwd** | Verifies dry-run is the default and backup is written before any delete |
| 5 | Check `include local files` and rescan | Local rows appear with `local_file` | Verifies opt-in behavior |
| 6 | `select all bad` → **delete selected** (`/api/remove`) | Confirm prompt; backup written first; `removedCount` matches selection; rescan shows fewer rows | Verifies 100-URI chunking and reversible backup-before-delete |
| 7 | **refresh token** (`/api/refresh`) → **logout** (`/api/logout`) | Token renews in server memory; logout clears status; no token in DevTools → Application → Local Storage | Verifies memory-only OAuth |
| 8 | **account dry-run** then **account auto-clean** (`/api/advanced-clean`) | Only playlists with `owner.id === me.id` are listed; followed/collaborative lists are skipped; per-playlist backups written | Prevents account-wide clean from touching other people's lists |

### 1.5 Manual CLI checklist

```bash
# Replace placeholder with a real playlist ID in .env first
npm run check                                   # dry-run + backup only
node --env-file=.env src/clean-playlist.mjs --include-local
npm run delete                                  # backup + chunked delete
node bin/cli.mjs check                          # same logic via bin router
node bin/cli.mjs --help
```

**Why both paths:** `npm run` and `npx`/`bin` must produce identical behavior — this is the dual-distribution no-drift guarantee.

---

## 2. Clean GitHub push

### 2.1 Verify hygiene before staging

```bash
chmod +x bin/cli.mjs
test -x bin/cli.mjs && echo "bin executable: ok"
grep -nE '^\.env$|^backups/$|^node_modules/$|^\*\.log$' .gitignore
find . -name '.env' -o -path './backups/*' | sort

# Scan tracked/staged content for accidental secrets or exports
git status --short --ignored | head -40
git check-ignore -v .env backups/unplayable-backup.json
```

**Why `chmod +x`:** `npx github:<user>/spotify-playlist-cleaner` checks out the repo and executes `bin/cli.mjs` directly; without the executable bit npm/GitHub install fails with `EACCES`. **Why `git check-ignore`:** proves `.env` and `backups/*.json` are ignored *before* `git add`, keeping tokens and user playlist exports out of git history forever (removing them later requires history rewriting).

### 2.2 Stage, commit, remote, push + release tag

```bash
git init -b main                  # skip if already a repo
git add .env.example .gitignore AGENTS.md RELEASE.md README.md package.json bin/ src/ public/ test/
git status --short                # confirm NO .env, NO backups/, NO *.log
git diff --cached --stat

git commit -m "feat: single-point CLI + PKCE web UI with tests and release runbook"
git remote add origin https://github.com/<user>/spotify-playlist-cleaner.git
git push -u origin main

git tag -a v1.0.0 -m "v1.0.0: npx-ready CLI + web UI"
git push origin v1.0.0
```

**Why explicit `git add` paths:** avoids `git add -A` accidentally sweeping a local `.env` or backup into the index. **Why a tag:** `npx github:<user>/spotify-playlist-cleaner@v1.0.0` pins a reproducible release; `main` serves the default branch.

---

## 3. npm registry publishing (`npx` ready)

### 3.0 Token & metadata management

```bash
# Granular token (Bypass 2FA for this package) stored OUTSIDE the repo:
npm config set //registry.npmjs.org/:_authToken=<token>
npm whoami

# Keep GitHub + npm metadata in sync via package.json (repository, homepage, bugs, keywords, description, publishConfig)
gh repo edit bahruzmammaddev/spotify-playlist-cleaner \
  --description "Audit and remove unplayable tracks from a Spotify playlist with a CLI, web UI, OAuth PKCE, backup, dry-run, free AZ auto-fix and read-only catalog enrichment." \
  --homepage "https://www.npmjs.com/package/spotify-playlist-cleaner" \
  --add-topic spotify --add-topic playlist-cleaner --add-topic cli --add-topic oauth-pkce
```

**Why `~/.npmrc` only:** npm config writes to your home directory, never to the repository. A token in `.env`, `package.json`, git history, or chat/logs is a credential leak; revoke and rotate it immediately in npmjs.com → Access Tokens. See `SECURITY.md` for the credential policy and private vulnerability reporting. Prefer Trusted Publishing (OIDC, issue `#8`) for CI so no long-lived token exists.

### 3.1 Pre-publish checks

```bash
node -v                           # must be >= 22
chmod +x bin/cli.mjs
npm test                          # prepublishOnly also runs this
npm pack --dry-run                # must contain ONLY: .env.example, AGENTS.md, README.md, bin/cli.mjs, package.json, public/app.js, public/index.html, src/clean-playlist.mjs, src/lib.mjs, src/server.mjs
npm view spotify-playlist-cleaner version 2>/dev/null || echo "name available"
```

**Why `npm pack --dry-run`:** `"files"` in `package.json` is the allow-list for the tarball; verifying it catches stray `.env`, `backups/`, or test fixtures before publication. **Why the name check:** `spotify-playlist-cleaner` must not conflict with an existing/reserved package name; if taken, choose a scoped name (`@<user>/spotify-playlist-cleaner`) and update docs. **Why `prepublishOnly`:** npm runs `npm test` automatically on publish, so a broken build cannot ship.

### 3.2 Authenticate and publish

```bash
npm login
# or CI with a granular access token (publish scope on this package):
# echo "//registry.npmjs.org/:_authToken=${NPM_TOKEN}" > ~/.npmrc

npm publish --access public
```

**Why `--access public`:** scoped packages default to restricted; explicit public avoids an accidental 402/private publish.

### 3.3 If npm stages the first release (`0.0.0-stage` + E409)

In 2026 npm introduced **staged publishing** for 2FA-protected new packages. The first `npm publish` may create a public placeholder `0.0.0-stage` (which becomes `dist-tags.latest`) and hold the real version in staging. Symptoms:

- `npm view spotify-playlist-cleaner version` → `0.0.0-stage`
- `npm publish --access public` → `E409 Cannot publish over previously staged version "1.3.0"`
- `npx spotify-playlist-cleaner --help` → `could not determine executable to run`

**Why:** the placeholder has no `bin`, so `npx` cannot install the tool until the real version is approved.

**Fix (one time, with 2FA):**

```bash
npm stage list spotify-playlist-cleaner        # find the stage-id, if CLI lists it
npm stage approve <stage-id> --otp=<6-digit>   # or approve on npmjs.com → Staged Packages tab
npm view spotify-playlist-cleaner version      # → 1.3.0
npm dist-tag add spotify-playlist-cleaner@1.3.0 latest   # only if latest still points to 0.0.0-stage
```

**Why not just republish:** staging reserves the version number; `409` means the version is already queued, not that the command failed. Republishing the same version keeps hitting `409`.

### 3.4 Post-publish verification from an outside directory

```bash
cd /tmp/opencode
npx -y spotify-playlist-cleaner --help
npx -y spotify-playlist-cleaner ui     # open http://127.0.0.1:8787, verify UI loads
npx -y github:<user>/spotify-playlist-cleaner --help
```

**Why outside the repo:** verifies path independence — `import.meta.url` finds `public/` and `src/` inside the npx cache while `process.cwd()` supplies `.env` and `backups/` in the caller's directory. If either path resolution regressed, this step catches it immediately.
