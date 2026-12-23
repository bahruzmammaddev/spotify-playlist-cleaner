# Changelog

All notable changes to `spotify-playlist-cleaner` are documented here. Version numbers match `package.json`, git tags `v<version>`, and the npm `latest` dist-tag. Issue links: https://github.com/bahruzmammaddev/spotify-playlist-cleaner/issues

## 1.3.3 — final baseline

- Synced GitHub repository description/topics/homepage and `package.json` metadata (description, keywords, repository, homepage, bugs, author, `publishConfig.access=public`).
- Added `CHANGELOG.md` and `SECURITY.md` to the packed documentation set.
- Updated README roadmap to clearly separate released work from future updates; documented version-sync and token-rotation management checks.

## 1.3.2

- Published to npm with 2FA + granular access token (`~/.npmrc` only); `npx` and `npx github:` verified from outside the repository.
- Documented npm staged publishing recovery (`0.0.0-stage` + `E409`) in `RELEASE.md §3.3`.
- Added maintenance & release management section to README and token/metadata management to `RELEASE.md §3.0`.
- Closed issues `#1`, `#2`, `#14`.

## 1.3.1

- Patch release to move past the npm staged-review lock on `1.3.0`.

## 1.3.0

- Added multi-user access-tier guidance: Personal (owner Premium + up to 5 emails in User Management) vs Business tier.
- Automatic in-memory OAuth token refresh on 401 and 60 s before expiry (closes `#4`).
- Automatic UI 403 fallback: actionable Premium/allowlist steps plus automatic free pasted-track catalog metadata lookup.
- UI auto-update of playlist list/counts after deletes, auto-fix, and account auto-clean.

## 1.2.0

- Migrated to Spotify's February 2026 `GET/DELETE /v1/playlists/{id}/items` routes (`items(item(...))`, DELETE body `{ items }`).
- `formatSpotifyError` surfaces actionable guidance for `PREMIUM_REQUIRED` and `USER_NOT_ALLOWLISTED` instead of raw JSON.
- Free token-free pasted-track mode (`artist - title`) in `06 / catalog metadata`, writing `backups/pasted-catalog.json`.
- Documented the Spotify Personal-tier Premium 403 blocker (issue `#13`).

## 1.1.0

- Free AZ/broken-track auto-fix (`POST /api/auto-fix`: scan → backup → 100-URI chunked delete → rescan) using only Spotify `market`, no extended-quota or paid API.
- Free read-only catalog enrichment via MusicBrainz + iTunes Search (`POST /api/enrich`, `auto-enrich on scan`) with lowercase `for [genre].` naming and ~270–300 char description suggestions.
- Known issues and roadmap issues `#1`–`#12`.

## 1.0.0

- Zero-dependency Node.js >= 22 CLI + local monochrome web UI (`bin/cli.mjs`, `src/lib.mjs`, `src/clean-playlist.mjs`, `src/server.mjs`, `public/`).
- OAuth PKCE with server-memory-only tokens; dry-run first, path-sanitized JSON backup before any delete, 100-URI chunking, HTTP 429 `Retry-After`, owner-only Advanced Mode (`owner.id === me.id`).
- `npx spotify-playlist-cleaner` and `npx github:<user>/spotify-playlist-cleaner` ready; `npm test` (`node --test`) suite.
