# spotify-playlist-cleaner

Audit and remove unplayable, restricted, local, or broken tracks from a Spotify playlist. Zero external runtime dependencies, Node.js >= 22, one codebase serving as a CLI, a local web UI, and an `npx` executable.

## Why / design decisions

- **Why a single-point architecture** — one codebase powers `npm run check|delete|ui` and `npx` subcommands (`check`, `delete`, `ui` as default, `--help`). `bin/cli.mjs` routes every entry point to the same `src/` modules, so local development and the published package can never drift into separate implementations.
- **Why `npx` packaging (`bin/cli.mjs`)** — a single executable with `"bin"` + `"files"` in `package.json` lets users run `npx spotify-playlist-cleaner`, `npx github:<user>/spotify-playlist-cleaner`, or the published npm package without cloning or installing anything. Subcommands behave identically to `npm run`.
- **Why mixed path resolution (`import.meta.url` vs `process.cwd()`)** — `npx` can execute from an empty folder or the npm cache, so package assets (`src/`, `public/`) MUST resolve from `import.meta.url` (package root). User-facing outputs (`backups/`) and `.env` lookup MUST respect the caller's working directory (`process.cwd()`), so backups land next to the user's project and `.env`, not inside the npm cache.
- **Why Node >= 22 + zero dependencies** — native `process.loadEnvFile(".env")`, `fetch`, and `node:http` remove dotenv/axios/express from the dependency graph. `--env-file=.env` scripts remain compatible, and `loadEnvFile` does not overwrite variables already set in `process.env`. No supply-chain bloat, deterministic AI edits.
- **Why dry-run + backup + chunked delete** — tracks can grey out temporarily due to licensing shifts, so every run defaults to dry-run and writes a path-sanitized JSON backup under `process.cwd()/backups/` before any `DELETE /v1/playlists/{id}/items`. Deletions are chunked into 100-URI batches to respect Spotify's API limit; HTTP 429 is retried using `Retry-After`.
- **Why `/items` instead of `/tracks`** — Spotify's February 2026 Web API migration removed `GET/DELETE /playlists/{id}/tracks` and renamed the playlist entry `track` to `item` and the DELETE body `tracks` to `items`. Both CLI and UI use the current routes (`GET/DELETE /v1/playlists/{id}/items`) and the classifier accepts both entry shapes.
- **Why memory-only OAuth PKCE** — `/auth/login`, `/callback`, `/api/refresh`, and `/api/logout` keep access and refresh tokens in server memory only, never in browser `localStorage` or on disk. A manual `SPOTIFY_TOKEN` override is accepted per request for CLI-style workflows without persisting it.
- **Why owner-only Advanced Mode** — whole-account auto-clean checks `owner.id === me.id` server-side, so followed or collaborative playlists owned by others are never modified.
- **Why flag these specific cases** — `null`/hidden tracks, local files (`includeLocal`), `is_playable === false`, `restrictions.reason`, and missing `spotify:track:` URIs are reported for audit; non-URI items are excluded from deletion to avoid invalid API calls.
- **Why flat monochrome UI** — documentation-style layout with `color-scheme: light dark` and `currentColor` automatically follows `prefers-color-scheme` with no theme switcher, gradients, or external CSS.
- **Why the free AZ / broken-track fix works without an extended-quota API** — Spotify's own `/playlists/{id}/items?market=AZ` already marks location-restricted and greyed-out tracks (`is_playable === false`, `restrictions.reason`, `null`/invalid entries). `POST /api/auto-fix` and the UI's **auto-fix broken (market)** button run scan → backup → 100-URI chunked delete → rescan in one action. No extended-quota or paid API is used. **Important:** Spotify's Personal tier still requires an active Premium subscription on the **app owner account** (see below).
- **Why 3rd-party APIs are enrichment-only (MusicBrainz + iTunes Search)** — both are free and read-only for track/artist metadata lookup, but they **cannot edit playlists** and require no paid account. `POST /api/enrich` (or `auto-enrich on scan`) only suggests lowercase `for [genre].` catalog metadata and enrichment counts; every playlist write stays in Spotify OAuth code.
- **Why playlist naming & SEO standard is docs-only** — lowercase-only `for [genre].` names and ~270–300 character descriptions give curation consistency across hip-hop, boom bap, trap, drill, and regional underground playlists. Runtime code only audits and cleans; it never renames playlists or edits descriptions.

## Setup

1. Node.js >= 22 is required.
2. Copy `.env.example` to `.env` in your working directory:
   ```bash
   cp .env.example .env
   ```
3. For OAuth login: create a Spotify app in the Developer Dashboard, add `http://127.0.0.1:8787/callback` as a Redirect URI, add your email in **User Management**, and set `SPOTIFY_CLIENT_ID` in `.env`. Alternatively, set a manual `SPOTIFY_TOKEN` (with playlist read/modify scopes). **Personal-tier requirement:** the app owner needs an active Spotify Premium subscription; subscription changes can take a few hours to propagate. Without it, Spotify returns `403: Active premium subscription required for the owner of the app` — no free 3rd-party API can work around this, because MusicBrainz/iTunes are read-only and cannot edit playlists. Legitimate options: Premium on the app owner account, an eligible Premium free trial, or a Client ID owned by someone with Premium who adds your email in User Management. You can still use the **free pasted-track mode** in `06 / catalog metadata` without any Spotify API call.
4. Optionally set `SPOTIFY_PLAYLIST_ID`, `SPOTIFY_MARKET` (default `AZ`), and `BACKUP_PATH` (default `backups/unplayable-backup.json`).

`.env` is loaded from `process.cwd()`; `--env-file=.env` and `process.env` also work. Backups are always written under `process.cwd()/backups/` and are gitignored.

### Letting other people use it (access tiers & automatic fallback)

- **Personal tier** (default): the app owner must have active Premium, and Spotify allows only the owner + **up to 5 emails** in Developer Dashboard → **User Management**. Each person logs in with their own Spotify account via PKCE; tokens stay in server memory only.
- **Wider / public distribution**: apply for **Spotify Business tier** (business verification + integration review) — Personal apps return 403 for users outside User Management.
- **Automatic session renewal**: expired access tokens refresh silently in server memory on 401, so long or unattended runs do not interrupt users or touch `localStorage`/disk.
- **Automatic 403 fallback**: when Spotify access is blocked, the UI explains the exact tier/allowlist fix and switches to the **free pasted-track catalog mode** (MusicBrainz + iTunes, no Spotify login), running it automatically if lines are already pasted.
- **UI auto-update**: playlist dropdown and counts refresh automatically after deletes, auto-fix, and account auto-clean.

No Spotify client secret is ever required (PKCE); `.env` stays local and gitignored.

## Run via npx

```bash
# Web UI (default command):
npx spotify-playlist-cleaner
npx spotify-playlist-cleaner ui
npx github:<user>/spotify-playlist-cleaner ui

# CLI dry-run & backup (no deletion):
npx spotify-playlist-cleaner check
npx github:<user>/spotify-playlist-cleaner check

# CLI delete flagged tracks (backup always written first):
npx spotify-playlist-cleaner delete
npx github:<user>/spotify-playlist-cleaner delete --include-local

# Help:
npx spotify-playlist-cleaner --help
```

## Local repo scripts / npm publish

```bash
npm run check     # node --env-file=.env src/clean-playlist.mjs
npm run delete    # node --env-file=.env src/clean-playlist.mjs --delete
npm run ui        # node --env-file=.env src/server.mjs
node bin/cli.mjs --help

# Verify packed file set before publishing:
npm pack --dry-run
# Publish (public package):
npm publish --access public
```

`package.json` `"files"` includes only `bin/`, `src/`, `public/`, `README.md`, `AGENTS.md`, `.env.example` (plus `package.json` automatically). `.env` and `backups/` are never packed.

## Web UI

`npm run ui` (or `npx spotify-playlist-cleaner ui`) serves `http://127.0.0.1:8787`:

1. **Auth** — PKCE `login with spotify`, `refresh token`, `logout`, or an optional `SPOTIFY_TOKEN` override.
2. **Playlist** — dropdown of your playlists plus URL/ID input; `scan tracks & backup` calls `/api/tracks`.
3. **Env overrides** — `SPOTIFY_TOKEN`, `SPOTIFY_MARKET`, `BACKUP_PATH`, and `include local files`.
4. **Tracks** — checkbox table with `select all`, `select all bad`, `clear selection`, `delete selected` (`/api/remove`), and **auto-fix broken (market)** (`/api/auto-fix`) for one-click AZ-restricted/broken cleanup with backup first.
5. **Advanced mode** — `account dry-run` and `account auto-clean` (`/api/advanced-clean`) restricted to playlists where `owner.id === me.id`.
6. **Catalog metadata (free, read-only)** — `auto-enrich on scan`, genre input, `artist - title` paste box, and `find metadata` (`/api/enrich`) using MusicBrainz + iTunes Search. Works **without Spotify login** when lines are pasted (writes `backups/pasted-catalog.json`); suggestion only, never edits a playlist, no paid API.

Optional `.env` keys: `MUSICBRAINZ_USER_AGENT=spotify-playlist-cleaner/1.0.0 (local tool)` and `ENABLE_AUTO_ENRICH=false`.

API endpoints: `/api/config`, `/auth/login`, `/callback`, `/api/refresh`, `/api/logout`, `/api/playlists`, `/api/tracks`, `/api/enrich`, `/api/auto-fix`, `/api/remove`, `/api/advanced-clean`.

## Playlist naming & SEO standard (documentation / reference only)

Curation convention for playlist titles and descriptions. **Titles are lowercase-only** and follow `for [genre].` (e.g. `for hiphop.`, `for rap.`, `for me.`). Descriptions target ~270–300 characters, lowercase, and cover mood, sourcing, and cleanup policy. These strings are never used by the runtime.

Reference descriptions (all lowercase, 276–295 chars):

- `for hiphop.` — for hiphop. a lowercase-only crate of golden-era cuts, dusty samples, boom bap drums, and lyrical records for late-night listening, deep digs, and uninterrupted sessions. curated for naming consistency and regularly cleaned for broken links, hidden tracks, and regional licensing grey-outs.
- `for boom bap.` — for boom bap. hard drums, chopped horns, crate-dug loops, and raw mcs in a lowercase-only playlist built for head-nodding routines, winter walks, and studio warm-ups. kept tidy by auditing unplayable and restricted items so the sequence stays unbroken across markets and devices.
- `for trap.` — for trap. 808 pressure, sliding hi-hats, dark melodies, and regional street narratives gathered in a lowercase-only rotation for late drives and focused work. descriptions stay documentation-only while the cleaner flags unavailable, restricted, local, and missing-uri tracks before any deletion.
- `for drill.` — for drill. cold piano lines, rolling percussion, and unfiltered street reportage from uk, chicago, and beyond in a lowercase-only sequence made for night transit and deep focus. backups are written before every cleanup so temporary licensing dips never cause permanent losses.
- `for underground.` — for underground. regional underground cuts, mixtape gems, local scenes, and deep catalog sides in a lowercase-only archive for patient listeners and crate diggers. names and ~270-300 char descriptions guide curation only; runtime code solely audits and safely removes unplayable tracks.

## Testing, GitHub push & npm release

Full step-by-step runbook with the "why" behind every guardrail: **[RELEASE.md](RELEASE.md)**.

```bash
# 1. Automated tests (zero deps, node --test) + package allow-list check
npm test
npm pack --dry-run

# 2. Clean GitHub push (verify no secrets/backups, keep bin executable)
chmod +x bin/cli.mjs
git check-ignore -v .env backups/unplayable-backup.json
git status --short
git add .env.example .gitignore AGENTS.md RELEASE.md README.md package.json bin/ src/ public/ test/
git commit -m "feat: single-point CLI + PKCE web UI"
git push -u origin main
git tag -a v1.0.0 -m "v1.0.0" && git push origin v1.0.0

# 3. npm publish + outside-directory npx verification
node -v   # >= 22
npm view spotify-playlist-cleaner version 2>/dev/null || echo "name available"
npm login
npm publish --access public
cd /tmp/opencode && npx -y spotify-playlist-cleaner --help
```

**Why these guardrails:** OAuth PKCE, playlist URL/ID parsing, dry-run backups, 100-URI chunking, HTTP 429 `Retry-After`, and owner-only Advanced Mode (`owner.id === me.id`) must be verified against a real Personal-tier Spotify app (your email in User Management) first; `.env`, client secrets, access/refresh tokens, and `backups/*.json` must never enter git history; `bin/cli.mjs` must stay executable for `npx github:<user>/spotify-playlist-cleaner`; `npm pack --dry-run` must show zero stray files before publish.

## Known issues & roadmap

Tracked as GitHub issues: https://github.com/bahruzmammaddev/spotify-playlist-cleaner/issues

- **Spotify 403 `Active premium subscription required for the owner of the app`** — Personal-tier requirement enforced server-side on the app owner account; wait a few hours after activating Premium, use an eligible free trial, use a Premium-owned Client ID with your email in User Management, or use the free pasted-track metadata mode. No 3rd-party API can bypass it (`#13`).
- **npm publish 2FA blocker (E403)** — `npm publish` currently requires a one-time OTP or a granular token with bypass 2FA; `#1` / `#2` / `#8` (Trusted Publishing via OIDC).
- **CLI parity** for `auto-fix` and read-only `enrich` (`#3`), **auto token refresh on 401** (`#4`).
- **Backup rotation + restore/undo** (`#5`), **multi-market AZ preview** (`#6`), **persistent metadata cache** (`#9`).
- **CI test/pack/executable-bit checks** (`#7`), **optional watch mode** (`#10`), **naming lint & API quota docs** (`#11`, `#12`).

## Maintenance & release management

- **Single source of truth:** `README.md`, `AGENTS.md`, and `RELEASE.md` live in the repo and are packed verbatim into npm (`"files"`), so GitHub and npmjs.com stay in sync on every publish. Keep `package.json` `version`, the `v<version>` git tag, and the npm version equal.
- **Registry metadata:** `repository`, `homepage`, `bugs`, `keywords`, `description`, `author`, and `publishConfig.access=public` in `package.json` populate the npm page; GitHub repo description/topics/homepage mirror them.
- **npm credentials (management detail):** authenticate with `npm login` or a granular access token stored **only in `~/.npmrc`** (`npm config set //registry.npmjs.org/:_authToken=<token>`). Never put a token in `.env`, `package.json`, git, or `backups/`. Rotate/revoke the token in npmjs.com → Access Tokens if exposed; prefer Trusted Publishing (OIDC, issue `#8`) over long-lived tokens.
- **2FA / staged publishing:** new 2FA-protected releases may create a `0.0.0-stage` placeholder and hold the real version for review (`E409 Cannot publish over previously staged version`). Approve it with `npm stage approve <stage-id> --otp=<code>` or on npmjs.com → Staged Packages, then ensure `npm dist-tag add <pkg>@<version> latest`. See `RELEASE.md §3.3`. If a version is stuck in review, bump to the next patch rather than republishing the same number.
- **Versioning & tags:** `main` is always publishable; tag `v<version>` on each release (`git tag -a v1.3.2 -m ... && git push origin v1.3.2`). Publish checks: `chmod +x bin/cli.mjs` → `npm test` → `npm pack --dry-run` → `npm publish --access public` (`prepublishOnly` runs `npm test`). Post-publish verify from outside the repo with `npx -y spotify-playlist-cleaner --help` and `... ui`.
- **Issue triage:** roadmap and known blockers are tracked at https://github.com/bahruzmammaddev/spotify-playlist-cleaner/issues (`#1`/`#2` npm publish, `#13` Spotify Premium 403, `#14` staged publishing, `#3`–`#12` enhancements). Close an issue only after the corresponding release verification passes.
- **Deprecate / unpublish:** prefer `npm deprecate spotify-playlist-cleaner@<bad-version> "<reason>"` over `npm unpublish` (npm permanently blocks reusing unpublished versions). Never delete git tags/history to hide a bad release; publish a fix and document it.

## Safety notes

- Always run a dry-run (`check`, `scan tracks & backup`, or `account dry-run`) before any delete.
- Never commit `.env`, client secrets, access/refresh tokens, or `backups/`. Check `git status` and `npm pack --dry-run` before publishing.
- Backups are written before every `DELETE` call and constrained under `process.cwd()/backups/`.
- AI agents: read `AGENTS.md` before editing; never stage `.env` or backups.
