# Security policy

## Supported versions

Only the latest `latest` npm release and `main` branch receive fixes. Check `npm view spotify-playlist-cleaner version` and https://github.com/bahruzmammaddev/spotify-playlist-cleaner/releases.

## Credential handling

- **npm publishing:** 2FA is enabled on the npm account. Use `npm login` or a granular access token stored **only in `~/.npmrc`** via `npm config set //registry.npmjs.org/:_authToken=<token>`. Never commit `.npmrc`, `.env`, tokens, or `backups/*.json`; never paste a live token into issues, chat, or CI logs. If exposed, revoke and rotate it immediately in npmjs.com → Access Tokens. Future CI should move to Trusted Publishing via OIDC (issue `#8`).
- **Spotify OAuth:** PKCE with no client secret. Access and refresh tokens stay in server memory only — never in browser `localStorage`, `.env` (except an optional manual `SPOTIFY_TOKEN` override), or on disk.
- **User data:** backups are path-sanitized JSON files under `process.cwd()/backups/` and are gitignored. They contain playlist track metadata from the user's own account; treat them as private exports.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub **Security → Report a vulnerability (private advisory)** at https://github.com/bahruzmammaddev/spotify-playlist-cleaner/security/advisories/new, including:

- affected version (`npm view spotify-playlist-cleaner version`),
- reproduction steps and impact,
- whether credentials or user exports could be exposed.

Expected response: triage within a few days, a fix released as a patch version, and credit in `CHANGELOG.md` on request.

## Safety invariants

- Every destructive path runs dry-run + path-sanitized backup before `DELETE /v1/playlists/{id}/items`.
- Advanced whole-account auto-clean is owner-only (`owner.id === me.id`), enforced server-side.
- MusicBrainz + iTunes enrichment is free and read-only; it cannot edit playlists.
