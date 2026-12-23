# AGENTS.md

## Project Overview
Zero-dependency Node.js (ESM, >=22) CLI + local web UI to inspect and optionally remove unplayable, restricted, local, or broken tracks from a Spotify playlist. One codebase serves `npm run check|delete|ui`, `npx spotify-playlist-cleaner`, and `npx github:<user>/spotify-playlist-cleaner`.

## Philosophy
`spotify-playlist-cleaner` is built on a local-first principle. It leverages Spotify's modern `/v1/playlists/{id}/items` API, MusicBrainz, and iTunes metadata to perform audits, while maintaining strict adherence to Spotify's API constraints and safety guidelines, ensuring no unauthorized bypasses are introduced.

## Rules & Safety
- Always run a dry-run (`npm run check`, `npx spotify-playlist-cleaner check`, or the UI "dry-run / scan tracks & backup") before destructive deletion.
- **Never commit `.env`, client secrets, access/refresh tokens, or `backups/*.json`** (user exports). This rule applies to AI agents and humans alike; use explicit `git add` paths, never `git add -A`, and verify with `git status --short` and `npm pack --dry-run`.
- Keep `bin/cli.mjs` executable (`chmod +x`) so `npx github:<user>/spotify-playlist-cleaner` works.
- Keep zero external runtime dependencies unless strictly justified; use Node built-ins (`fetch`, `process.loadEnvFile`, `node:http`, `node:crypto`).
- Resolve package assets (`src/`, `public/`) from `import.meta.url`; resolve user-facing outputs (`backups/`) and `.env` lookup from `process.cwd()`. Never write backups into the npm cache or package root.
- Preserve a path-sanitized JSON backup under `process.cwd()/backups/` before calling `DELETE /v1/playlists/{id}/tracks`.
- Keep OAuth access and refresh tokens in server memory only; never store tokens in browser `localStorage` or on disk.
- Advanced whole-account auto-clean must remain owner-only (`owner.id === me.id`), verified server-side.
- Retry Spotify HTTP 429 via `Retry-After`; chunk deletes into batches of 100 URIs.
- Playlist naming (`for [genre].`, lowercase-only) and ~270–300 char SEO descriptions are documentation/reference only; runtime code only audits and cleans.
- Never introduce paid/premium API dependencies: free AZ/broken-track healing uses Spotify `market` + `/api/auto-fix` (backup → chunked delete → rescan); MusicBrainz + iTunes Search (`/api/enrich`) are free, read-only enrichment only and cannot edit playlists.
- Spotify Personal tier requires active Premium on the **app owner** account (403 `Active premium subscription required`); no legal 3rd-party bypass exists. Surface actionable guidance via `formatSpotifyError`, and keep the free pasted-track `/api/enrich` mode token-free.
- Use Spotify's Feb 2026 `/v1/playlists/{id}/items` routes (`items(item(...))`, DELETE body `{ items }`), not the removed `/tracks` routes.
- Personal tier allows app owner + up to 5 allowlisted users (owner needs Premium); wider use requires Business tier. Auto-refresh in-memory tokens on 401; on 403 auto-fallback in the UI to the free pasted-track metadata mode.

## Commands
- Tests: `npm test` (`node --test`; covers lib.mjs, free enrichment mocks, auto-fix guards + UI/CLI smoke)
- Dry-run & backup (CLI): `npm run check` or `npx spotify-playlist-cleaner check`
- Delete flagged tracks (CLI): `npm run delete` or `npx spotify-playlist-cleaner delete`
- Include local files: `node --env-file=.env src/clean-playlist.mjs --include-local`
- Web UI: `npm run ui` or `npx spotify-playlist-cleaner ui` (http://127.0.0.1:8787)
- Help: `node bin/cli.mjs --help`
- Release runbook (local OAuth testing, GitHub push, npm publish): `RELEASE.md`
- Publish check: `chmod +x bin/cli.mjs` → `npm test` → `npm pack --dry-run` → `npm publish --access public`
- Post-publish verify from outside repo: `cd /tmp/opencode && npx -y spotify-playlist-cleaner --help`
