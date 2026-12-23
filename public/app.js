const els = {
  authStatus: document.getElementById("auth-status"),
  authNote: document.getElementById("auth-note"),
  sharingNote: document.getElementById("sharing-note"),
  guidance: document.getElementById("guidance"),
  loginLink: document.getElementById("login-link"),
  refreshBtn: document.getElementById("refresh-btn"),
  logoutBtn: document.getElementById("logout-btn"),
  playlistSelect: document.getElementById("playlist-select"),
  playlist: document.getElementById("playlist"),
  loadTracksBtn: document.getElementById("load-tracks-btn"),
  token: document.getElementById("SPOTIFY_TOKEN"),
  market: document.getElementById("SPOTIFY_MARKET"),
  backupPath: document.getElementById("BACKUP_PATH"),
  includeLocal: document.getElementById("include-local"),
  summary: document.getElementById("summary"),
  tbody: document.querySelector("#results tbody"),
  selectAllBtn: document.getElementById("select-all-btn"),
  selectBadBtn: document.getElementById("select-bad-btn"),
  clearBtn: document.getElementById("clear-btn"),
  deleteSelectedBtn: document.getElementById("delete-selected-btn"),
  autoFixBtn: document.getElementById("auto-fix-btn"),
  advancedDryBtn: document.getElementById("advanced-dry-btn"),
  advancedCleanBtn: document.getElementById("advanced-clean-btn"),
  advancedSummary: document.getElementById("advanced-summary"),
  autoEnrich: document.getElementById("auto-enrich"),
  genre: document.getElementById("genre"),
  pastedTracks: document.getElementById("pasted-tracks"),
  enrichBtn: document.getElementById("enrich-btn"),
  metadataSummary: document.getElementById("metadata-summary"),
};

function configBody() {
  return {
    SPOTIFY_TOKEN: els.token.value,
    SPOTIFY_MARKET: els.market.value,
    BACKUP_PATH: els.backupPath.value,
    includeLocal: els.includeLocal.checked,
  };
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || null;
    throw err;
  }
  return data;
}

// Why automatic free-mode fallback:
// Spotify Personal apps require Premium on the app owner and an allowlist.
// Instead of dead-ending on a 403, surface exact steps and jump to the free
// pasted-track catalog mode — and run it automatically if lines are already there.
let autoFallbackRunning = false;
async function handleAccessError(err) {
  const tierIssue = err?.status === 403 || err?.code === "PREMIUM_REQUIRED"
    || err?.code === "USER_NOT_ALLOWLISTED" || /active premium subscription|user management/i.test(err?.message || "");
  if (!tierIssue) return false;

  els.guidance.style.display = "block";
  els.guidance.textContent =
    "spotify access blocked (403)\n" +
    "• personal tier: app owner needs active Premium (allow a few hours after activating)\n" +
    "• add each user's email in Developer Dashboard → User Management (owner + 5 users)\n" +
    "• for many/public users: apply for Spotify Business tier\n" +
    "• no legal 3rd-party write bypass exists\n" +
    "→ free fallback: paste 'artist - title' lines in section 06 (no spotify login)";

  const pasted = els.pastedTracks.value.trim();
  if (pasted && !autoFallbackRunning) {
    autoFallbackRunning = true;
    try {
      await findMetadata();
    } finally {
      autoFallbackRunning = false;
    }
  } else {
    els.pastedTracks.scrollIntoView?.({ behavior: "smooth", block: "center" });
    els.pastedTracks.focus?.();
  }
  return true;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setBusy(busy) {
  for (const btn of [els.loadTracksBtn, els.deleteSelectedBtn, els.autoFixBtn, els.advancedDryBtn, els.advancedCleanBtn, els.enrichBtn]) {
    btn.disabled = busy;
  }
}

async function loadConfig() {
  const data = await api("/api/config");
  els.playlist.value = data.env.SPOTIFY_PLAYLIST_ID || "";
  els.market.value = data.env.SPOTIFY_MARKET || "AZ";
  els.backupPath.value = data.env.BACKUP_PATH || "backups/unplayable-backup.json";

  if (data.authenticated) {
    els.authStatus.textContent = `auth: ${data.user?.display_name || data.user?.id || "authenticated"}`;
    els.loginLink.style.display = "none";
    els.refreshBtn.style.display = data.canRefresh ? "inline-block" : "none";
    els.logoutBtn.style.display = "inline-block";
    await loadPlaylists();
  } else {
    els.authStatus.textContent = "auth: not logged in";
    els.loginLink.style.display = "inline-block";
    els.refreshBtn.style.display = "none";
    els.logoutBtn.style.display = "none";
    els.playlistSelect.innerHTML = '<option value="">— select —</option>';
  }

  const parts = [`callback: ${data.redirectUri}`];
  if (!data.hasClientId) parts.push("SPOTIFY_CLIENT_ID missing in .env — set OAuth creds or paste SPOTIFY_TOKEN.");
  if (data.env.SPOTIFY_TOKEN) parts.push("TOKEN in .env is active (masked).");
  els.authNote.textContent = parts.join(" | ");
  els.sharingNote.textContent = data.sharing || "personal tier: owner Premium + User Management; free pasted-track mode available.";
  if (data.freeCatalogMode) els.guidance.style.display = "none";
}

async function loadPlaylists() {
  try {
    const data = await api("/api/playlists");
    els.playlistSelect.innerHTML = '<option value="">— select —</option>';
    for (const p of data.playlists || []) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = `${p.name} (${p.id})${p.ownerId === data.ownerId ? "" : " [followed]"}`;
      els.playlistSelect.appendChild(opt);
    }
  } catch (err) {
    els.authNote.textContent = `playlist list unavailable: ${err.message}`;
    await handleAccessError(err);
  }
}

function renderRows(items) {
  els.tbody.innerHTML = "";
  for (const item of items || []) {
    const tr = document.createElement("tr");
    const bad = Boolean(item.reason);
    tr.className = bad ? "bad" : "ok";
    tr.innerHTML = `
      <td><input type="checkbox" class="pick" ${item.deletable ? "" : "disabled"} data-uri="${escapeHtml(item.uri || "")}" /></td>
      <td>${escapeHtml(item.artists)}</td>
      <td>${escapeHtml(item.name)}</td>
      <td>${escapeHtml(item.reason || "ok")}</td>
      <td>${escapeHtml(item.uri || "—")}</td>
    `;
    els.tbody.appendChild(tr);
  }
}

function selectedUris() {
  return [...els.tbody.querySelectorAll(".pick:checked")]
    .map((el) => el.dataset.uri)
    .filter((uri) => uri.startsWith("spotify:track:"));
}

function setSelection(selector) {
  for (const box of els.tbody.querySelectorAll(".pick")) {
    if (!box.disabled) box.checked = selector(box);
  }
}

async function scanTracks() {
  const playlist = els.playlistSelect.value || els.playlist.value.trim();
  if (!playlist) {
    els.summary.textContent = "error: select or enter a playlist URL/ID";
    return;
  }

  setBusy(true);
  els.summary.textContent = "scanning & writing backup...";
  try {
    const data = await api("/api/tracks", {
      method: "POST",
      body: JSON.stringify({
        playlist,
        ...configBody(),
        autoEnrich: els.autoEnrich.checked,
        genre: els.genre.value,
      }),
    });
    els.playlist.value = data.playlistId;
    els.summary.textContent =
      `playlist: ${data.playlistId} | market: ${els.market.value} | total: ${data.total} | flagged: ${data.flaggedCount} | backup: ${data.backupPath}` +
      (data.suggested ? `\nsuggested (docs-only): ${data.suggested.name} — ${data.suggested.description}` : "");
    renderRows(data.items);
  } catch (err) {
    els.summary.textContent = `error: ${err.message}`;
    await handleAccessError(err);
  } finally {
    setBusy(false);
  }
}

async function deleteSelected() {
  const uris = selectedUris();
  if (uris.length === 0) {
    els.summary.textContent = "error: no tracks selected";
    return;
  }
  const playlist = els.playlistSelect.value || els.playlist.value.trim();
  if (!playlist) {
    els.summary.textContent = "error: select or enter a playlist URL/ID";
    return;
  }
  if (!confirm(`Delete ${uris.length} selected spotify:track: URI(s)? A backup is written first.`)) return;

  setBusy(true);
  els.summary.textContent = "deleting...";
  try {
    const data = await api("/api/remove", {
      method: "POST",
      body: JSON.stringify({ playlist, uris, ...configBody() }),
    });
    els.summary.textContent =
      `removed: ${data.removedCount} | backup: ${data.backupPath}; rescan to refresh the table.`;
    await loadPlaylists();
  } catch (err) {
    els.summary.textContent = `error: ${err.message}`;
    await handleAccessError(err);
  } finally {
    setBusy(false);
  }
}

async function autoFixBroken() {
  const playlist = els.playlistSelect.value || els.playlist.value.trim();
  if (!playlist) {
    els.summary.textContent = "error: select or enter a playlist URL/ID";
    return;
  }
  if (!confirm(`Auto-fix broken / market-restricted (${els.market.value}) tracks? A backup is written before deletion.`)) return;

  setBusy(true);
  els.summary.textContent = "scanning for broken tracks, writing backup, then cleaning...";
  try {
    const data = await api("/api/auto-fix", {
      method: "POST",
      body: JSON.stringify({ playlist, ...configBody() }),
    });
    els.playlist.value = data.playlistId;
    els.summary.textContent =
      `market: ${data.market} | found: ${data.found} | removed: ${data.removed} | remaining flagged: ${data.remainingFlagged} | backup: ${data.backupPath}`;
    renderRows(data.remainingItems || []);
    await loadPlaylists();
  } catch (err) {
    els.summary.textContent = `error: ${err.message}`;
    await handleAccessError(err);
  } finally {
    setBusy(false);
  }
}

async function findMetadata() {
  const playlist = els.playlistSelect.value || els.playlist.value.trim();
  const pasted = els.pastedTracks.value.trim();
  if (!pasted && !playlist) {
    els.metadataSummary.textContent = "error: select/enter a playlist URL/ID or paste artist - title lines";
    return;
  }

  setBusy(true);
  els.metadataSummary.textContent = "looking up free metadata (musicbrainz + itunes)...";
  try {
    const data = await api("/api/enrich", {
      method: "POST",
      body: JSON.stringify({ playlist, ...configBody(), genre: els.genre.value, ...(pasted ? { tracks: pasted } : {}) }),
    });
    const lines = [
      `mode: ${data.mode} | playlist: ${data.playlistId || "pasted"} | enriched: ${data.enrichedCount}/${data.total} | sources: musicbrainz ${data.sources.musicbrainz}, itunes ${data.sources.itunes}, spotify-only ${data.sources.spotifyOnly}`,
      ...(data.backupPath ? [`backup: ${data.backupPath}`] : []),
      `suggested (docs-only): ${data.suggested.name}`,
      data.suggested.description,
    ];
    els.metadataSummary.textContent = lines.join("\n");
  } catch (err) {
    els.metadataSummary.textContent = `error: ${err.message}`;
    await handleAccessError(err);
  } finally {
    setBusy(false);
  }
}

async function advancedClean(shouldDelete) {
  if (shouldDelete) {
    if (!confirm("Auto-clean ALL flagged tracks across playlists you own? Backups are written first.")) return;
  }

  setBusy(true);
  els.advancedSummary.textContent = shouldDelete ? "account auto-clean..." : "account dry-run...";
  try {
    const data = await api("/api/advanced-clean", {
      method: "POST",
      body: JSON.stringify({ ...configBody(), delete: shouldDelete }),
    });
    const lines = [
      `owner: ${data.ownerId} | scanned owned playlists: ${data.scannedPlaylists} | flagged: ${data.flaggedTotal} | removed: ${data.removedTotal} | dry-run: ${data.dryRun} | manifest: ${data.backupPath}`,
      ...(data.playlists || []).map((p) => `  ${p.name} (${p.id}): flagged ${p.flaggedCount}, removed ${p.removedCount}, backup ${p.backupPath}`),
    ];
    els.advancedSummary.textContent = lines.join("\n") || "no owned playlists";
    if (shouldDelete) await loadPlaylists();
  } catch (err) {
    els.advancedSummary.textContent = `error: ${err.message}`;
    await handleAccessError(err);
  } finally {
    setBusy(false);
  }
}

els.playlistSelect.addEventListener("change", () => {
  if (els.playlistSelect.value) els.playlist.value = els.playlistSelect.value;
});
els.refreshBtn.addEventListener("click", async () => {
  try {
    await api("/api/refresh", { method: "POST" });
    els.authNote.textContent = "access token refreshed in server memory.";
    await loadConfig();
  } catch (err) {
    els.authNote.textContent = `refresh error: ${err.message}`;
  }
});
els.logoutBtn.addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
  els.token.value = "";
  await loadConfig();
});
els.loadTracksBtn.addEventListener("click", scanTracks);
els.selectAllBtn.addEventListener("click", () => setSelection(() => true));
els.selectBadBtn.addEventListener("click", () => {
  const badUris = new Set(
    [...els.tbody.querySelectorAll("tr.bad .pick")].map((box) => box.dataset.uri),
  );
  setSelection((box) => badUris.has(box.dataset.uri));
});
els.clearBtn.addEventListener("click", () => setSelection(() => false));
els.deleteSelectedBtn.addEventListener("click", deleteSelected);
els.autoFixBtn.addEventListener("click", autoFixBroken);
els.enrichBtn.addEventListener("click", findMetadata);
els.advancedDryBtn.addEventListener("click", () => advancedClean(false));
els.advancedCleanBtn.addEventListener("click", () => advancedClean(true));

loadConfig().catch((err) => {
  els.summary.textContent = `error loading config: ${err.message}`;
});
