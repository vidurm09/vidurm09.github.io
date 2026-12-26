/* VIDUR.US — The Crate (/crate/) Client Logic */

(() => {
  "use strict";

  const STORAGE_KEY = "vidur_crate_saved_v1";
  const KEXP_API_URL = "https://api.kexp.org/v2/plays/?limit=12";
  const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

  const state = {
    activeTab: "all",
    activeGenre: "all",
    crateData: {
      updatedAt: null,
      sourceMode: "loading",
      youtubeSets: [],
      ntsMixes: [],
      albums: []
    },
    loadError: "",
    saved: loadSaved(),
    kexp: {
      status: "idle", // idle | loading | ready | error
      plays: [],
      fetchedAt: null,
      error: ""
    },
    modalSetId: null,
    modalSetItem: null,
    modalTriggerEl: null,
    playingAudio: null, // { type: "album" | "nts", id: string, item: object } | null
    audioError: ""
  };

  let kexpAbortController = null;

  const audio = new Audio();
  audio.preload = "none";

  function esc(str) {
    if (typeof window.escapeHtml === "function") {
      return window.escapeHtml(str);
    }
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(raw, fallback = "") {
    if (typeof window.safeHttpUrl === "function") {
      return window.safeHttpUrl(raw, fallback);
    }
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) return fallback;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch (_) {}
    return fallback;
  }

  function validVideoId(id) {
    return typeof id === "string" && YT_VIDEO_ID_RE.test(id) ? id : "";
  }

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const clean = {};
      Object.entries(parsed).forEach(([key, entry]) => {
        if (
          entry &&
          typeof entry === "object" &&
          !Array.isArray(entry) &&
          (entry.type === "youtube" || entry.type === "nts" || entry.type === "album") &&
          entry.item &&
          typeof entry.item === "object" &&
          !Array.isArray(entry.item) &&
          typeof entry.item.id === "string" &&
          entry.item.id
        ) {
          clean[key] = entry;
        }
      });
      return clean;
    } catch {
      return {};
    }
  }

  function persistSaved() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.saved));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  function savedCount() {
    return Object.keys(state.saved).length;
  }

  function isSaved(id) {
    return Boolean(state.saved[id]);
  }

  function toggleSaved(type, item) {
    if (!item || !item.id) return;
    if (state.saved[item.id]) {
      delete state.saved[item.id];
    } else {
      state.saved[item.id] = {
        type,
        item,
        savedAt: new Date().toISOString()
      };
    }
    persistSaved();
    updateSavedTabCount();
    renderAll();
    updateModalSaveButton();
  }

  function genreClass(genreStr) {
    const g = String(genreStr || "").toUpperCase();
    if (g.includes("RAGE") || g.includes("TRAP")) return "rage";
    if (g.includes("EDM") || g.includes("UKG") || g.includes("HOUSE") || g.includes("TECHNO") || g.includes("DNB")) return "edm";
    if (g.includes("RAP") || g.includes("R&B") || g.includes("HIP")) return "rap";
    if (g.includes("PSYCH") || g.includes("INDIE") || g.includes("ROCK")) return "psych";
    return "";
  }

  function matchesGenre(genreStr, filterKey) {
    if (filterKey === "all") return true;
    const g = String(genreStr || "").toUpperCase();
    if (filterKey === "edm") {
      return (
        g.includes("EDM") ||
        g.includes("UKG") ||
        g.includes("GARAGE") ||
        g.includes("HOUSE") ||
        g.includes("TECHNO") ||
        g.includes("DNB") ||
        g.includes("ELECTRONIC") ||
        g.includes("RAVE") ||
        g.includes("CLUB")
      );
    }
    if (filterKey === "rap") {
      return g.includes("RAP") || g.includes("RAGE") || g.includes("TRAP") || g.includes("R&B") || g.includes("HIP");
    }
    if (filterKey === "psych") {
      return g.includes("PSYCH") || g.includes("INDIE") || g.includes("ROCK") || g.includes("DREAM");
    }
    return true;
  }

  function formatShortDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric"
    });
  }

  function formatKexpTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("en-US", {
      timeZone: "America/Los_Angeles",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  function updateSavedTabCount() {
    const badge = document.getElementById("saved-tab-count");
    if (badge) {
      badge.textContent = `(${savedCount()})`;
    }
  }

  function updateMetaBox() {
    const ytEl = document.getElementById("meta-yt-count");
    const ntsEl = document.getElementById("meta-nts-count");
    const albEl = document.getElementById("meta-album-count");
    const updEl = document.getElementById("meta-updated");

    if (ytEl) ytEl.textContent = String(state.crateData.youtubeSets.length);
    if (ntsEl) ntsEl.textContent = String(state.crateData.ntsMixes.length);
    if (albEl) albEl.textContent = String(state.crateData.albums.length);
    if (updEl) {
      updEl.textContent = state.loadError
        ? "OFFLINE"
        : state.crateData.updatedAt
          ? formatShortDate(state.crateData.updatedAt)
          : "LOCAL";
    }
  }

  function isAudioPlaying(type, id) {
    return Boolean(
      state.playingAudio &&
      state.playingAudio.type === type &&
      state.playingAudio.id === id &&
      !audio.paused
    );
  }

  /* ---------- Renderers ---------- */

  function renderYouTubeCard(item) {
    const saved = isSaved(item.id);
    const gCls = genreClass(item.genre);
    const thumbUrl = safeUrl(item.thumbnail);
    const vid = validVideoId(item.videoId);
    const watchHref = safeUrl(item.watchUrl, vid ? `https://www.youtube.com/watch?v=${vid}` : "https://www.youtube.com");
    return `
      <article class="yt-card" data-yt-id="${esc(item.id)}">
        <button type="button" class="yt-thumb-wrap" data-action="play-yt" data-id="${esc(item.id)}" aria-label="Play ${esc(item.title)}">
          ${thumbUrl ? `<img class="yt-thumb" src="${esc(thumbUrl)}" alt="${esc(item.title)}" loading="lazy" />` : ""}
          <span class="yt-channel-stamp">${esc(item.channel)}</span>
          <span class="yt-play-badge">▶ Play Set</span>
        </button>
        <div class="yt-body">
          <div class="yt-meta">
            <span class="genre-tag ${gCls}">${esc(item.genre)}</span>
            <span>${esc(formatShortDate(item.publishedAt))}</span>
          </div>
          <h3 class="yt-title">${esc(item.title)}</h3>
          <div class="yt-actions">
            <button type="button" class="crate-btn crate-btn-primary crate-btn-sm" data-action="play-yt" data-id="${esc(item.id)}">▶ Play Set</button>
            <button type="button" class="crate-btn crate-btn-save crate-btn-sm" data-action="save-item" data-type="youtube" data-id="${esc(item.id)}" aria-pressed="${saved ? "true" : "false"}">${saved ? "★ Saved" : "★ Save"}</button>
            <a class="yt-ext-link" href="${esc(watchHref)}" target="_blank" rel="noreferrer">YT ↗</a>
          </div>
        </div>
      </article>
    `;
  }

  function renderNtsCard(item) {
    const saved = isSaved(item.id);
    const gCls = genreClass(item.genre);
    const isPlaying = isAudioPlaying("nts", item.id);
    const hasStream = Boolean(safeUrl(item.streamUrl));
    const artUrl = safeUrl(item.artwork);
    const ntsHref = safeUrl(item.url, "https://www.nts.live");

    const artMarkup = artUrl
      ? `<img class="nts-art" src="${esc(artUrl)}" alt="${esc(item.title)}" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
         <div class="nts-art-fallback" style="display:none;">NTS</div>`
      : `<div class="nts-art-fallback">NTS</div>`;

    const badgeMarkup = item.isLiveChannel
      ? `<span class="nts-live-pill"><span class="nts-live-dot" aria-hidden="true"></span>ON AIR</span>`
      : `<span>24/7 MIXTAPE</span>`;

    return `
      <article class="nts-card ${isPlaying ? "is-playing" : ""}" data-nts-id="${esc(item.id)}">
        <div class="nts-head">
          <span class="genre-tag ${gCls}">${esc(item.genre)}</span>
          ${badgeMarkup}
        </div>
        <div class="nts-top">
          <div class="nts-art-frame">${artMarkup}</div>
          <div class="nts-info">
            <h3 class="nts-title">${esc(item.title)}</h3>
            <p class="nts-subtitle">${esc(item.subtitle || "24/7 curated NTS stream")}</p>
          </div>
        </div>
        <div class="nts-actions">
          ${hasStream
            ? `<button type="button" class="crate-btn crate-btn-primary crate-btn-sm" data-action="toggle-nts" data-id="${esc(item.id)}" aria-pressed="${isPlaying ? "true" : "false"}">${isPlaying ? "❚❚ Pause Live" : "▶ Stream Live"}</button>`
            : ""}
          <button type="button" class="crate-btn crate-btn-save crate-btn-sm" data-action="save-item" data-type="nts" data-id="${esc(item.id)}" aria-pressed="${saved ? "true" : "false"}">${saved ? "★ Saved" : "★ Save"}</button>
          <a class="yt-ext-link" href="${esc(ntsHref)}" target="_blank" rel="noreferrer">Open on NTS ↗</a>
        </div>
      </article>
    `;
  }

  function renderAlbumCard(item) {
    const saved = isSaved(item.id);
    const gCls = genreClass(item.genre);
    const isPlaying = isAudioPlaying("album", item.id);
    const hasPreview = Boolean(safeUrl(item.previewUrl));
    const artUrl = safeUrl(item.artworkUrl);
    const spotifyHref = safeUrl(item.spotifySearchUrl);
    const appleHref = safeUrl(item.appleMusicUrl);

    const artMarkup = artUrl
      ? `<img class="album-art" src="${esc(artUrl)}" alt="${esc(item.title)} cover" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
         <div class="album-sleeve-fallback" style="display:none;"><span class="album-sleeve-code">${esc(item.genre)}</span></div>`
      : `<div class="album-sleeve-fallback"><span class="album-sleeve-code">${esc(item.genre)}</span></div>`;

    const previewMarkup = hasPreview
      ? `
        <div class="album-preview-row">
          <button type="button" class="crate-btn crate-btn-primary crate-btn-sm" data-action="toggle-preview" data-id="${esc(item.id)}" aria-pressed="${isPlaying ? "true" : "false"}">
            ${isPlaying ? "❚❚ Pause" : "▶ 30s Preview"}
          </button>
          <span class="album-preview-track" title="${esc(item.previewTrack || item.title)}">${esc(item.previewTrack || "Track Preview")}</span>
        </div>
      `
      : `
        <div class="album-preview-row">
          <span class="album-preview-track">${item.previewTrack ? `Key cut: ${esc(item.previewTrack)}` : "Stream full album via links below"}</span>
        </div>
      `;

    return `
      <article class="album-card ${isPlaying ? "is-playing" : ""}" data-album-id="${esc(item.id)}">
        <div class="album-top">
          <div class="album-art-frame">${artMarkup}</div>
          <div class="album-info">
            <div class="album-meta-row">
              <span class="genre-tag ${gCls}">${esc(item.genre)}</span>
              ${item.releaseDate ? `<span>${esc(item.releaseDate.slice(0, 4))}</span>` : ""}
            </div>
            <h3 class="album-title">${esc(item.title)}</h3>
            <div class="album-artist">${esc(item.artist)}</div>
          </div>
        </div>
        ${previewMarkup}
        <div class="album-actions">
          <button type="button" class="crate-btn crate-btn-save crate-btn-sm" data-action="save-item" data-type="album" data-id="${esc(item.id)}" aria-pressed="${saved ? "true" : "false"}">${saved ? "★ Saved" : "★ Save"}</button>
          ${spotifyHref ? `<a class="crate-btn crate-btn-sm" href="${esc(spotifyHref)}" target="_blank" rel="noreferrer">Spotify ↗</a>` : ""}
          ${appleHref ? `<a class="crate-btn crate-btn-sm" href="${esc(appleHref)}" target="_blank" rel="noreferrer">Apple ↗</a>` : ""}
        </div>
      </article>
    `;
  }

  function renderKexpSection() {
    const container = document.getElementById("kexp-list");
    const statusEl = document.getElementById("kexp-status-text");
    if (!container) return;

    if (state.kexp.status === "loading") {
      if (statusEl) statusEl.textContent = "Tuning 90.3 FM Seattle…";
      container.innerHTML = `<div class="crate-empty">Fetching live spins from KEXP 90.3 FM…</div>`;
      return;
    }

    if (state.kexp.status === "error") {
      if (statusEl) statusEl.textContent = "Offline / unreachable";
      container.innerHTML = `
        <div class="crate-empty">
          <strong>KEXP Live API is currently unreachable.</strong><br />
          ${esc(state.kexp.error || "Check your network connection or try refreshing in a moment.")}
        </div>
      `;
      return;
    }

    if (!state.kexp.plays.length) {
      if (statusEl) statusEl.textContent = "No recent track plays";
      container.innerHTML = `<div class="crate-empty">No recent track plays returned by KEXP right now.</div>`;
      return;
    }

    if (statusEl) {
      statusEl.textContent = `Updated ${formatKexpTime(state.kexp.fetchedAt)} PT · ${state.kexp.plays.length} track plays`;
    }

    container.innerHTML = state.kexp.plays
      .map((play) => {
        const art = safeUrl(play.thumbnail_uri || play.image_uri);
        const artHtml = art
          ? `<img class="kexp-art" src="${esc(art)}" alt="${esc(play.album || play.song || "KEXP spin")}" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
             <div class="kexp-art album-sleeve-fallback" style="display:none;"><span class="album-sleeve-code">KEXP</span></div>`
          : `<div class="kexp-art album-sleeve-fallback"><span class="album-sleeve-code">KEXP</span></div>`;
        const commentHtml = play.comment
          ? `<p class="kexp-comment">“${esc(play.comment)}”</p>`
          : "";
        return `
          <article class="kexp-row">
            ${artHtml}
            <div class="kexp-main">
              <div class="kexp-head">
                <span>${esc(formatKexpTime(play.airdate))} PT</span>
                ${play.release_date ? `<span>${esc(String(play.release_date).slice(0, 4))}</span>` : ""}
              </div>
              <h3 class="kexp-song">${esc(play.song || "Untitled Track")}</h3>
              <div class="kexp-artist-album">
                <strong>${esc(play.artist || "Unknown Artist")}</strong>${play.album ? ` — <em>${esc(play.album)}</em>` : ""}
              </div>
              ${commentHtml}
            </div>
          </article>
        `;
      })
      .join("");
  }

  function renderSavedSection() {
    const container = document.getElementById("saved-container");
    if (!container) return;

    const entries = Object.values(state.saved).filter((entry) =>
      entry &&
      typeof entry === "object" &&
      entry.item &&
      typeof entry.item === "object" &&
      matchesGenre(entry.item.genre, state.activeGenre)
    );

    if (!entries.length) {
      container.innerHTML = `
        <div class="crate-empty">
          ${savedCount() === 0
            ? "Your Saved Crate is empty. Click <strong>★ Save</strong> on any YouTube set, NTS mixtape, or album to keep it here."
            : "No saved items match the current genre filter."}
        </div>
      `;
      return;
    }

    const ytItems = entries.filter((e) => e.type === "youtube").map((e) => e.item);
    const ntsItems = entries.filter((e) => e.type === "nts").map((e) => e.item);
    const albItems = entries.filter((e) => e.type === "album").map((e) => e.item);

    let html = "";
    if (ytItems.length) {
      html += `<h3 class="section-rule"><span>Saved Live Sets (YouTube)</span><span>${ytItems.length}</span></h3>`;
      html += `<div class="yt-grid" style="margin-bottom:24px;">${ytItems.map(renderYouTubeCard).join("")}</div>`;
    }
    if (ntsItems.length) {
      html += `<h3 class="section-rule"><span>Saved NTS Radio &amp; Mixtapes</span><span>${ntsItems.length}</span></h3>`;
      html += `<div class="nts-grid" style="margin-bottom:24px;">${ntsItems.map(renderNtsCard).join("")}</div>`;
    }
    if (albItems.length) {
      html += `<h3 class="section-rule"><span>Saved Albums</span><span>${albItems.length}</span></h3>`;
      html += `<div class="album-grid">${albItems.map(renderAlbumCard).join("")}</div>`;
    }
    container.innerHTML = html;
  }

  function renderAll() {
    const tab = state.activeTab;
    const genre = state.activeGenre;
    const isKexp = tab === "kexp";

    // Toggle section visibility
    const secYt = document.getElementById("section-youtube");
    const secNts = document.getElementById("section-nts");
    const secAlb = document.getElementById("section-albums");
    const secKexp = document.getElementById("section-kexp");
    const secSaved = document.getElementById("section-saved");
    const genreBar = document.getElementById("genre-filters-wrap");

    if (secYt) secYt.hidden = !(tab === "all" || tab === "youtube");
    if (secNts) secNts.hidden = !(tab === "all" || tab === "nts");
    if (secAlb) secAlb.hidden = !(tab === "all" || tab === "albums");
    if (secKexp) secKexp.hidden = !isKexp;
    if (secSaved) secSaved.hidden = tab !== "saved";
    if (genreBar) genreBar.style.opacity = isKexp ? "0.45" : "1";
    document.querySelectorAll(".genre-pill").forEach((pill) => {
      pill.disabled = isKexp;
    });

    const offlineHtml = state.loadError
      ? `<div class="crate-empty"><strong>Crate data is currently offline.</strong><br />Could not load crate.json (${esc(state.loadError)}). Try refreshing in a moment.</div>`
      : "";

    // Filter datasets
    const ytFiltered = state.crateData.youtubeSets.filter((x) => matchesGenre(x.genre, genre));
    const ntsFiltered = state.crateData.ntsMixes.filter((x) => matchesGenre(x.genre, genre));
    const albFiltered = state.crateData.albums.filter((x) => matchesGenre(x.genre, genre));

    // Render YouTube
    const ytGrid = document.getElementById("yt-grid");
    const ytCount = document.getElementById("yt-section-count");
    if (ytCount) ytCount.textContent = state.loadError ? "Offline" : `${ytFiltered.length} long-form sets · No Shorts`;
    if (ytGrid) {
      ytGrid.innerHTML = state.loadError
        ? offlineHtml
        : ytFiltered.length
          ? ytFiltered.map(renderYouTubeCard).join("")
          : `<div class="crate-empty">No YouTube sets match this genre filter.</div>`;
    }

    // Render NTS Radio & Infinite Mixtapes
    const ntsGrid = document.getElementById("nts-grid");
    const ntsCount = document.getElementById("nts-section-count");
    if (ntsCount) ntsCount.textContent = state.loadError ? "Offline" : `${ntsFiltered.length} live streams · Built-in HTML5 player`;
    if (ntsGrid) {
      ntsGrid.innerHTML = state.loadError
        ? offlineHtml
        : ntsFiltered.length
          ? ntsFiltered.map(renderNtsCard).join("")
          : `<div class="crate-empty">No NTS streams match this genre filter.</div>`;
    }

    // Render Albums
    const albGrid = document.getElementById("album-grid");
    const albCount = document.getElementById("album-section-count");
    if (albCount) albCount.textContent = state.loadError ? "Offline" : `${albFiltered.length} releases · 40% EDM/UKG · 35% Psych/Indie · 25% Rap/Rage`;
    if (albGrid) {
      albGrid.innerHTML = state.loadError
        ? offlineHtml
        : albFiltered.length
          ? albFiltered.map(renderAlbumCard).join("")
          : `<div class="crate-empty">No albums match this genre filter.</div>`;
    }

    if (isKexp) {
      if (state.kexp.status === "idle") {
        fetchKexpLive();
      } else {
        renderKexpSection();
      }
    }

    if (tab === "saved") {
      renderSavedSection();
    }
  }

  /* ---------- Data Fetching ---------- */

  async function loadCrateJson() {
    const noteEl = document.getElementById("crate-status-note");
    try {
      const res = await fetch("../crate.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.loadError = "";
      state.crateData = {
        updatedAt: data.updatedAt || null,
        sourceMode: data.sourceMode || "live",
        youtubeSets: Array.isArray(data.youtubeSets) ? data.youtubeSets : [],
        ntsMixes: Array.isArray(data.ntsMixes) ? data.ntsMixes : [],
        albums: Array.isArray(data.albums) ? data.albums : []
      };
      if (noteEl) {
        noteEl.textContent =
          state.crateData.sourceMode === "fallback"
            ? "Curated offline crate · Auto-refreshes via GitHub Actions"
            : `Freshly pressed · Updated ${formatShortDate(state.crateData.updatedAt)}`;
      }
    } catch (err) {
      state.loadError = err && err.message ? err.message : "Network error";
      state.crateData.sourceMode = "error";
      if (noteEl) {
        noteEl.textContent = `Offline · Could not load crate.json (${state.loadError})`;
      }
    }
    updateMetaBox();
    updateSavedTabCount();
    renderAll();
  }

  async function fetchKexpLive() {
    if (kexpAbortController) {
      kexpAbortController.abort();
    }
    const controller = new AbortController();
    kexpAbortController = controller;
    const timer = setTimeout(() => controller.abort(), 10000);

    state.kexp.status = "loading";
    renderKexpSection();
    try {
      const res = await fetch(KEXP_API_URL, {
        cache: "no-cache",
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`KEXP API HTTP ${res.status}`);
      const data = await res.json();
      if (kexpAbortController !== controller) return;
      const results = Array.isArray(data.results) ? data.results : [];
      state.kexp.plays = results.filter((p) => p && p.play_type === "trackplay");
      state.kexp.fetchedAt = new Date().toISOString();
      state.kexp.status = "ready";
      state.kexp.error = "";
    } catch (err) {
      if (kexpAbortController !== controller) return;
      state.kexp.status = "error";
      state.kexp.error = err && err.name === "AbortError"
        ? "KEXP API request timed out."
        : (err && err.message ? err.message : "Network request failed.");
    } finally {
      clearTimeout(timer);
    }
    if (kexpAbortController === controller) {
      renderKexpSection();
    }
  }

  /* ---------- Lookup Helper ---------- */

  function findItemById(type, id) {
    if (type === "youtube") {
      return (
        state.crateData.youtubeSets.find((x) => x.id === id) ||
        (state.saved[id] && state.saved[id].item) ||
        null
      );
    }
    if (type === "nts") {
      return (
        state.crateData.ntsMixes.find((x) => x.id === id) ||
        (state.saved[id] && state.saved[id].item) ||
        null
      );
    }
    if (type === "album") {
      return (
        state.crateData.albums.find((x) => x.id === id) ||
        (state.saved[id] && state.saved[id].item) ||
        null
      );
    }
    return null;
  }

  /* ---------- YouTube Distraction-Free Modal ---------- */

  function updateModalSaveButton() {
    const btn = document.getElementById("modal-save-btn");
    if (!btn || !state.modalSetId) return;
    const saved = isSaved(state.modalSetId);
    btn.textContent = saved ? "★ Saved" : "★ Save";
    btn.setAttribute("aria-pressed", saved ? "true" : "false");
  }

  function openYouTubeModal(id) {
    const item = findItemById("youtube", id);
    if (!item) return;

    // Stop any running audio stream or 30s preview
    stopAudioPlayer();

    state.modalTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.modalSetId = item.id;
    state.modalSetItem = item;
    const backdrop = document.getElementById("yt-modal-backdrop");
    const kicker = document.getElementById("modal-kicker");
    const title = document.getElementById("modal-title");
    const iframe = document.getElementById("modal-iframe");
    const extLink = document.getElementById("modal-ext-link");
    const closeBtn = document.getElementById("modal-close-btn");

    const vid = validVideoId(item.videoId);
    const watchHref = safeUrl(item.watchUrl, vid ? `https://www.youtube.com/watch?v=${vid}` : "https://www.youtube.com");

    if (kicker) kicker.textContent = `${item.channel} · ${item.genre}`;
    if (title) title.textContent = item.title;
    if (extLink) {
      extLink.href = watchHref;
    }
    if (iframe) {
      let embedSrc = "";
      if (vid) {
        embedSrc = `https://www.youtube-nocookie.com/embed/${vid}?rel=0&autoplay=1&modestbranding=1`;
      } else {
        const fallbackEmbed = safeUrl(item.embedUrl);
        if (fallbackEmbed) {
          const sep = fallbackEmbed.includes("?") ? "&" : "?";
          embedSrc = `${fallbackEmbed}${sep}autoplay=1&modestbranding=1`;
        }
      }
      iframe.src = safeUrl(embedSrc, "about:blank");
    }
    updateModalSaveButton();
    if (backdrop) {
      backdrop.hidden = false;
      document.body.style.overflow = "hidden";
    }
    if (closeBtn) closeBtn.focus();
  }

  function closeYouTubeModal() {
    const backdrop = document.getElementById("yt-modal-backdrop");
    const iframe = document.getElementById("modal-iframe");
    if (iframe) iframe.src = "about:blank";
    if (backdrop) backdrop.hidden = true;
    document.body.style.overflow = "";
    state.modalSetId = null;
    state.modalSetItem = null;
    const trigger = state.modalTriggerEl;
    state.modalTriggerEl = null;
    if (trigger && trigger.isConnected && typeof trigger.focus === "function") {
      trigger.focus();
    }
  }

  /* ---------- Shared HTML5 Audio Player (NTS Live Streams + 30s Album Previews) ---------- */

  function syncPlayingCards() {
    document.querySelectorAll(".nts-card[data-nts-id]").forEach((card) => {
      const id = card.dataset.ntsId;
      const playing = isAudioPlaying("nts", id);
      card.classList.toggle("is-playing", playing);
      const btn = card.querySelector('[data-action="toggle-nts"]');
      if (btn) {
        btn.setAttribute("aria-pressed", playing ? "true" : "false");
        btn.textContent = playing ? "❚❚ Pause Live" : "▶ Stream Live";
      }
    });

    document.querySelectorAll(".album-card[data-album-id]").forEach((card) => {
      const id = card.dataset.albumId;
      const playing = isAudioPlaying("album", id);
      card.classList.toggle("is-playing", playing);
      const btn = card.querySelector('[data-action="toggle-preview"]');
      if (btn) {
        btn.setAttribute("aria-pressed", playing ? "true" : "false");
        btn.textContent = playing ? "❚❚ Pause" : "▶ 30s Preview";
      }
    });
  }

  function updateAudioBar() {
    const bar = document.getElementById("audio-bar");
    const info = document.getElementById("audio-bar-info");
    const toggleBtn = document.getElementById("audio-bar-toggle");
    const fill = document.getElementById("audio-bar-fill");
    const timeEl = document.getElementById("audio-bar-time");

    if (!bar) return;
    if (!state.playingAudio) {
      bar.hidden = true;
      document.body.classList.remove("has-audio-bar");
      return;
    }

    const { type, id } = state.playingAudio;
    const item = state.playingAudio.item || findItemById(type, id);
    if (!item) {
      bar.hidden = true;
      document.body.classList.remove("has-audio-bar");
      return;
    }

    bar.hidden = false;
    document.body.classList.add("has-audio-bar");

    if (toggleBtn) {
      toggleBtn.textContent = audio.paused ? "▶ Resume" : "❚❚ Pause";
    }

    if (type === "nts") {
      if (info) {
        info.textContent = state.audioError
          ? `⚠ ${state.audioError} — NTS: ${item.title}`
          : `● NTS LIVE: ${item.title}`;
      }
      if (fill) {
        fill.classList.add("is-live");
        fill.style.width = "100%";
      }
      if (timeEl) {
        timeEl.textContent = state.audioError ? "ERROR" : (audio.paused ? "PAUSED" : "LIVE");
      }
      return;
    }

    // Album 30s preview
    if (info) {
      info.textContent = state.audioError
        ? `⚠ ${state.audioError} — ${item.artist}`
        : `▶ 30s Preview: ${item.artist} — ${item.previewTrack || item.title}`;
    }
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30;
    const cur = audio.currentTime || 0;
    const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
    if (fill) {
      fill.classList.remove("is-live");
      fill.style.width = `${pct.toFixed(1)}%`;
    }
    if (timeEl) {
      timeEl.textContent = state.audioError ? "ERROR" : `${Math.floor(cur)}s / ${Math.round(dur)}s`;
    }
  }

  function playAudioWithFeedback() {
    state.audioError = "";
    const p = audio.play();
    if (p && typeof p.catch === "function") {
      p.catch((err) => {
        if (!state.playingAudio) return;
        state.audioError = err && err.name === "NotAllowedError"
          ? "Playback blocked — tap Resume"
          : "Stream unavailable — tap Resume";
        updateAudioBar();
        syncPlayingCards();
      });
    }
  }

  function resumeActiveAudio() {
    if (!state.playingAudio) return;
    const { type, item } = state.playingAudio;
    if (type === "nts") {
      const liveUrl = safeUrl(item && item.streamUrl);
      if (!liveUrl) return;
      audio.src = liveUrl;
      audio.load();
    }
    playAudioWithFeedback();
    updateAudioBar();
    syncPlayingCards();
  }

  function stopAudioPlayer() {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    state.playingAudio = null;
    state.audioError = "";
    updateAudioBar();
    syncPlayingCards();
  }

  function toggleAudioSource(type, id, streamUrl, item) {
    const safeStream = safeUrl(streamUrl);
    if (!safeStream) return;

    if (state.playingAudio && state.playingAudio.type === type && state.playingAudio.id === id) {
      if (audio.paused) {
        resumeActiveAudio();
      } else {
        audio.pause();
        updateAudioBar();
        syncPlayingCards();
      }
      return;
    }

    audio.pause();
    state.playingAudio = { type, id, item };
    state.audioError = "";
    audio.src = safeStream;
    playAudioWithFeedback();
    updateAudioBar();
    syncPlayingCards();
  }

  function toggleAlbumPreview(id) {
    const item = findItemById("album", id);
    if (!item || !item.previewUrl) return;
    toggleAudioSource("album", id, item.previewUrl, item);
  }

  function toggleNtsStream(id) {
    const item = findItemById("nts", id);
    if (!item || !item.streamUrl) return;
    toggleAudioSource("nts", id, item.streamUrl, item);
  }

  audio.addEventListener("timeupdate", updateAudioBar);
  audio.addEventListener("ended", () => {
    state.playingAudio = null;
    state.audioError = "";
    updateAudioBar();
    syncPlayingCards();
  });
  audio.addEventListener("pause", () => {
    updateAudioBar();
    syncPlayingCards();
  });
  audio.addEventListener("play", () => {
    state.audioError = "";
    updateAudioBar();
    syncPlayingCards();
  });
  audio.addEventListener("error", () => {
    if (!state.playingAudio) return;
    state.audioError = "Audio stream error — tap Resume";
    updateAudioBar();
    syncPlayingCards();
  });

  /* ---------- Event Wiring ---------- */

  function bindEvents() {
    // Tabs
    document.querySelectorAll(".crate-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = btn.dataset.tab;
        if (!nextTab) return;
        state.activeTab = nextTab;
        document.querySelectorAll(".crate-tab").forEach((b) => {
          b.setAttribute("aria-selected", b.dataset.tab === nextTab ? "true" : "false");
        });
        renderAll();
      });
    });

    // Genre filters
    document.querySelectorAll(".genre-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        const nextGenre = btn.dataset.genre;
        if (!nextGenre) return;
        state.activeGenre = nextGenre;
        document.querySelectorAll(".genre-pill").forEach((b) => {
          b.setAttribute("aria-pressed", b.dataset.genre === nextGenre ? "true" : "false");
        });
        renderAll();
      });
    });

    // Delegated card actions
    const main = document.querySelector("main");
    if (main) {
      main.addEventListener("click", (e) => {
        const target = e.target.closest("[data-action]");
        if (!target) return;
        const action = target.dataset.action;
        const id = target.dataset.id;

        if (action === "play-yt") {
          openYouTubeModal(id);
        } else if (action === "toggle-nts") {
          toggleNtsStream(id);
        } else if (action === "toggle-preview") {
          toggleAlbumPreview(id);
        } else if (action === "save-item") {
          const type = target.dataset.type;
          const item = findItemById(type, id);
          toggleSaved(type, item);
        }
      });
    }

    // KEXP refresh
    const kexpRefresh = document.getElementById("kexp-refresh-btn");
    if (kexpRefresh) {
      kexpRefresh.addEventListener("click", fetchKexpLive);
    }

    // Modal controls
    const backdrop = document.getElementById("yt-modal-backdrop");
    const closeBtn = document.getElementById("modal-close-btn");
    const modalSaveBtn = document.getElementById("modal-save-btn");

    if (closeBtn) closeBtn.addEventListener("click", closeYouTubeModal);
    if (backdrop) {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeYouTubeModal();
      });
    }
    if (modalSaveBtn) {
      modalSaveBtn.addEventListener("click", () => {
        if (!state.modalSetId) return;
        const item = state.modalSetItem || findItemById("youtube", state.modalSetId);
        toggleSaved("youtube", item);
      });
    }

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.modalSetId) {
        closeYouTubeModal();
      }
    });

    // Sticky audio bar controls
    const barToggle = document.getElementById("audio-bar-toggle");
    const barClose = document.getElementById("audio-bar-close");
    if (barToggle) {
      barToggle.addEventListener("click", () => {
        if (!state.playingAudio) return;
        if (audio.paused) {
          resumeActiveAudio();
        } else {
          audio.pause();
        }
      });
    }
    if (barClose) {
      barClose.addEventListener("click", stopAudioPlayer);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    updateSavedTabCount();
    loadCrateJson();
  });
})();
