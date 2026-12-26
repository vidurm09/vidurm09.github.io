/* VIDUR.US — Gazette Games (SF & Bay Area MapTap + F1 Circuit Silhouette) */
(function () {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  /* =========================================================================
     SHARED UTILITIES (Date Seed, PRNG, Storage, Haversine)
     ========================================================================= */

  const PT_TIMEZONE = "America/Los_Angeles";

  function formatPtDateKey(date) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: PT_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.year}-${map.month}-${map.day}`;
  }

  function getTodayKey() {
    return formatPtDateKey(new Date());
  }

  function getYesterdayKey(fromKey) {
    const baseKey = fromKey || getTodayKey();
    const [y, m, d] = baseKey.split("-").map(Number);
    const prev = new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0));
    return prev.toISOString().slice(0, 10);
  }

  function hashString(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleWithRng(items, rng) {
    const arr = items.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === "object" && !Array.isArray(val);
  }

  function readStore(key, fallback, sanitize) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed)) return fallback;
      return typeof sanitize === "function" ? sanitize(parsed, fallback) : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      // Ignore storage quota or private-mode errors
    }
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        el.setAttribute(k, String(v));
      }
    }
    return el;
  }

  /* =========================================================================
     TAB SWITCHER
     ========================================================================= */

  function initTabs() {
    const tabs = Array.from(document.querySelectorAll(".game-tab[data-tab]"));
    const panels = {
      sf: document.getElementById("panel-sf"),
      f1: document.getElementById("panel-f1"),
    };

    function activate(tabName, updateHash) {
      if (!panels[tabName]) return;
      tabs.forEach((btn) => {
        const isSelected = btn.dataset.tab === tabName;
        btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      });
      Object.entries(panels).forEach(([key, panel]) => {
        if (!panel) return;
        panel.hidden = key !== tabName;
      });
      if (updateHash && window.history && window.history.replaceState) {
        window.history.replaceState(null, "", `#${tabName}`);
      }
    }

    tabs.forEach((btn) => {
      btn.addEventListener("click", () => activate(btn.dataset.tab, true));
    });

    const initialHash = (window.location.hash || "").replace("#", "");
    if (initialHash === "f1" || initialHash === "sf") {
      activate(initialHash, false);
    } else {
      activate("sf", false);
    }
  }

  /* =========================================================================
     GAME 2: SF & BAY AREA MAPTAP
     ========================================================================= */

  const SF_BOUNDS = {
    latMin: 37.705,
    latMax: 37.895,
    lngMin: -122.525,
    lngMax: -122.22,
    width: 800,
    height: 630,
  };

  const SF_ZOOM_VIEWS = {
    bay: { viewBox: "0 0 800 630", label: "Full Bay" },
    sf: { viewBox: "12 248 395 311", label: "SF City" },
    eastbay: { viewBox: "440 38 360 284", label: "East Bay" },
  };

  function projectLatLng(lat, lng) {
    const x =
      ((lng - SF_BOUNDS.lngMin) / (SF_BOUNDS.lngMax - SF_BOUNDS.lngMin)) *
      SF_BOUNDS.width;
    const y =
      ((SF_BOUNDS.latMax - lat) / (SF_BOUNDS.latMax - SF_BOUNDS.latMin)) *
      SF_BOUNDS.height;
    return { x, y };
  }

  function unprojectXY(x, y) {
    const lng =
      SF_BOUNDS.lngMin +
      (x / SF_BOUNDS.width) * (SF_BOUNDS.lngMax - SF_BOUNDS.lngMin);
    const lat =
      SF_BOUNDS.latMax -
      (y / SF_BOUNDS.height) * (SF_BOUNDS.latMax - SF_BOUNDS.latMin);
    return { lat, lng };
  }

  function coordsToPoints(coords) {
    return coords
      .map(([lat, lng]) => {
        const p = projectLatLng(lat, lng);
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(" ");
  }

  const SF_GEO = {
    landPolygons: [
      // San Francisco Peninsula
      [
        [37.705, -122.503],
        [37.72, -122.507],
        [37.745, -122.509],
        [37.768, -122.511],
        [37.778, -122.514],
        [37.782, -122.514],
        [37.788, -122.503],
        [37.793, -122.487],
        [37.805, -122.478],
        [37.807, -122.464],
        [37.806, -122.446],
        [37.808, -122.432],
        [37.809, -122.416],
        [37.808, -122.404],
        [37.802, -122.398],
        [37.795, -122.391],
        [37.788, -122.387],
        [37.779, -122.386],
        [37.771, -122.385],
        [37.761, -122.383],
        [37.752, -122.382],
        [37.744, -122.376],
        [37.73, -122.362],
        [37.722, -122.376],
        [37.712, -122.384],
        [37.705, -122.392],
      ],
      // Marin Headlands & Sausalito
      [
        [37.895, -122.525],
        [37.895, -122.462],
        [37.875, -122.476],
        [37.856, -122.479],
        [37.837, -122.476],
        [37.832, -122.478],
        [37.826, -122.499],
        [37.832, -122.515],
        [37.85, -122.525],
      ],
      // Tiburon Peninsula tip
      [
        [37.895, -122.46],
        [37.873, -122.452],
        [37.871, -122.444],
        [37.882, -122.435],
        [37.895, -122.44],
      ],
      // Angel Island
      [
        [37.868, -122.435],
        [37.866, -122.423],
        [37.856, -122.425],
        [37.858, -122.439],
      ],
      // Alcatraz Island
      [
        [37.828, -122.426],
        [37.827, -122.42],
        [37.825, -122.421],
        [37.826, -122.426],
      ],
      // Treasure Island
      [
        [37.832, -122.374],
        [37.83, -122.365],
        [37.817, -122.368],
        [37.819, -122.377],
      ],
      // Yerba Buena Island
      [
        [37.815, -122.373],
        [37.814, -122.361],
        [37.806, -122.363],
        [37.808, -122.374],
      ],
      // East Bay (Berkeley, Emeryville, Oakland)
      [
        [37.895, -122.312],
        [37.884, -122.309],
        [37.868, -122.318],
        [37.858, -122.304],
        [37.84, -122.304],
        [37.827, -122.305],
        [37.818, -122.326],
        [37.814, -122.325],
        [37.812, -122.307],
        [37.802, -122.326],
        [37.796, -122.322],
        [37.794, -122.295],
        [37.79, -122.275],
        [37.782, -122.256],
        [37.772, -122.238],
        [37.756, -122.22],
        [37.895, -122.22],
      ],
      // Alameda Island
      [
        [37.787, -122.318],
        [37.784, -122.288],
        [37.773, -122.254],
        [37.758, -122.234],
        [37.748, -122.244],
        [37.758, -122.272],
        [37.772, -122.305],
        [37.778, -122.322],
      ],
    ],
    waterOverlays: [
      // Lake Merced
      [
        [37.731, -122.498],
        [37.73, -122.49],
        [37.715, -122.487],
        [37.713, -122.497],
        [37.721, -122.5],
      ],
      // Lake Merritt
      [
        [37.811, -122.261],
        [37.808, -122.252],
        [37.8, -122.255],
        [37.799, -122.263],
        [37.806, -122.264],
      ],
    ],
    parkPolygons: [
      // Golden Gate Park
      [
        [37.7715, -122.5105],
        [37.7745, -122.4535],
        [37.7658, -122.453],
        [37.7636, -122.5095],
      ],
      // Panhandle
      [
        [37.7732, -122.4535],
        [37.7742, -122.4385],
        [37.772, -122.4385],
        [37.771, -122.4535],
      ],
      // Presidio
      [
        [37.805, -122.478],
        [37.804, -122.455],
        [37.799, -122.448],
        [37.788, -122.458],
        [37.788, -122.482],
        [37.793, -122.487],
      ],
      // Twin Peaks & Mt Sutro
      [
        [37.761, -122.458],
        [37.76, -122.445],
        [37.748, -122.445],
        [37.75, -122.459],
      ],
      // McLaren Park
      [
        [37.723, -122.427],
        [37.722, -122.411],
        [37.713, -122.413],
        [37.715, -122.429],
      ],
      // UC Berkeley Campus / Foothill green
      [
        [37.876, -122.266],
        [37.876, -122.248],
        [37.868, -122.248],
        [37.868, -122.266],
      ],
    ],
    corridors: [
      // Geary Blvd
      [
        [37.78, -122.51],
        [37.781, -122.46],
        [37.784, -122.433],
        [37.787, -122.404],
      ],
      // Market St
      [
        [37.763, -122.435],
        [37.776, -122.418],
        [37.794, -122.394],
      ],
      // Van Ness Ave
      [
        [37.806, -122.425],
        [37.775, -122.419],
        [37.765, -122.417],
      ],
      // Embarcadero
      [
        [37.808, -122.412],
        [37.802, -122.399],
        [37.795, -122.392],
        [37.785, -122.388],
        [37.778, -122.387],
      ],
      // 19th Ave / Park Presidio
      [
        [37.788, -122.472],
        [37.765, -122.475],
        [37.72, -122.475],
        [37.705, -122.472],
      ],
      // Mission St
      [
        [37.715, -122.444],
        [37.748, -122.418],
        [37.765, -122.419],
        [37.788, -122.401],
      ],
      // US-101 / I-80 SF
      [
        [37.705, -122.402],
        [37.748, -122.405],
        [37.77, -122.407],
        [37.786, -122.392],
      ],
      // I-80 East Bay
      [
        [37.826, -122.301],
        [37.85, -122.301],
        [37.875, -122.304],
        [37.895, -122.308],
      ],
      // Telegraph Ave
      [
        [37.805, -122.27],
        [37.835, -122.262],
        [37.868, -122.259],
      ],
      // University Ave (Berkeley)
      [
        [37.868, -122.304],
        [37.872, -122.266],
      ],
    ],
    bridges: [
      // Golden Gate Bridge
      [
        [37.807, -122.475],
        [37.832, -122.479],
      ],
      // Bay Bridge
      [
        [37.788, -122.39],
        [37.809, -122.369],
        [37.823, -122.317],
        [37.826, -122.301],
      ],
    ],
  };

  const SF_LOCATIONS = [
    // Venues (11)
    {
      name: "The Independent",
      category: "Venues",
      lat: 37.7755,
      lng: -122.4377,
      clue: "Beloved indie rock & electronic showcase room along the Divisadero corridor.",
    },
    {
      name: "The Midway",
      category: "Venues",
      lat: 37.7489,
      lng: -122.3869,
      clue: "Industrial warehouse arts & dance-music complex in the southeastern waterfront.",
    },
    {
      name: "Great American Music Hall",
      category: "Venues",
      lat: 37.7848,
      lng: -122.4188,
      clue: "1907 gilded concert hall with wrap-around marble balconies near Polk Gulch.",
    },
    {
      name: "The Fillmore",
      category: "Venues",
      lat: 37.7841,
      lng: -122.4331,
      clue: "Historic psychedelic-era ballroom famous for chandeliers, posters, and free apples.",
    },
    {
      name: "Regency Ballroom",
      category: "Venues",
      lat: 37.7879,
      lng: -122.4214,
      clue: "1909 Scottish Rite Temple turned mid-size concert hall along Van Ness.",
    },
    {
      name: "Public Works",
      category: "Venues",
      lat: 37.7689,
      lng: -122.4193,
      clue: "Two-room house & techno club tucked just off Mission St.",
    },
    {
      name: "Greek Theatre Berkeley",
      category: "Venues",
      lat: 37.8736,
      lng: -122.2544,
      clue: "Open-air stone amphitheater nestled in the Berkeley hills above campus.",
    },
    {
      name: "Fox Theater Oakland",
      category: "Venues",
      lat: 37.808,
      lng: -122.2702,
      clue: "Restored 1928 Art Deco movie palace anchoring Uptown Oakland.",
    },
    {
      name: "Bill Graham Civic Auditorium",
      category: "Venues",
      lat: 37.778,
      lng: -122.4174,
      clue: "Beaux-Arts 8,500-seat arena facing Civic Center Plaza.",
    },
    {
      name: "Rickshaw Stop",
      category: "Venues",
      lat: 37.776,
      lng: -122.4204,
      clue: "Intimate former TV studio hosting touring indie acts near Hayes Valley.",
    },
    {
      name: "Audio SF",
      category: "Venues",
      lat: 37.7712,
      lng: -122.4137,
      clue: "Funktion-One sound system nightclub above Bergerac in SoMa.",
    },
    // Parks (6)
    {
      name: "Alta Plaza Park",
      category: "Parks",
      lat: 37.7912,
      lng: -122.4377,
      clue: "Terraced Pacific Heights hilltop steps with sweeping south views.",
    },
    {
      name: "Dolores Park",
      category: "Parks",
      lat: 37.7596,
      lng: -122.4269,
      clue: "Sun-drenched Mission slope overlooking the downtown skyline.",
    },
    {
      name: "Alamo Square",
      category: "Parks",
      lat: 37.7763,
      lng: -122.4346,
      clue: "Hilltop lawn facing the postcard row of Painted Ladies.",
    },
    {
      name: "Lands End Lookout",
      category: "Parks",
      lat: 37.7804,
      lng: -122.5117,
      clue: "Coastal bluff trailhead perched above the ruins of Sutro Baths.",
    },
    {
      name: "Crissy Field",
      category: "Parks",
      lat: 37.8044,
      lng: -122.4648,
      clue: "Restored tidal marsh and bayfront promenade beneath the Golden Gate.",
    },
    {
      name: "Conservatory of Flowers",
      category: "Parks",
      lat: 37.7726,
      lng: -122.4603,
      clue: "Victorian white glass greenhouse in eastern Golden Gate Park.",
    },
    // Landmarks & Cal (8)
    {
      name: "Sather Tower / Campanile",
      category: "Landmarks & Cal",
      lat: 37.8721,
      lng: -122.2578,
      clue: "307-foot granite bell tower standing at the heart of UC Berkeley.",
    },
    {
      name: "Ferry Building",
      category: "Landmarks & Cal",
      lat: 37.7955,
      lng: -122.3937,
      clue: "1898 clock-tower transit hub and food hall at the foot of Market St.",
    },
    {
      name: "Sutro Tower",
      category: "Landmarks & Cal",
      lat: 37.7552,
      lng: -122.4528,
      clue: "Red-and-white three-legged broadcast trident rising above Twin Peaks.",
    },
    {
      name: "Coit Tower",
      category: "Landmarks & Cal",
      lat: 37.8024,
      lng: -122.4058,
      clue: "Art Deco fluted concrete column crowning Telegraph Hill.",
    },
    {
      name: "Palace of Fine Arts",
      category: "Landmarks & Cal",
      lat: 37.8029,
      lng: -122.4484,
      clue: "1915 Panama-Pacific rotunda and colonnade reflected in a Marina lagoon.",
    },
    {
      name: "Oracle Park",
      category: "Landmarks & Cal",
      lat: 37.7786,
      lng: -122.3893,
      clue: "Brick waterfront ballpark overlooking McCovey Cove in China Basin.",
    },
    {
      name: "Chase Center",
      category: "Landmarks & Cal",
      lat: 37.768,
      lng: -122.3877,
      clue: "Mission Bay arena home to the Warriors and Valkyries.",
    },
    {
      name: "Memorial Stadium Berkeley",
      category: "Landmarks & Cal",
      lat: 37.871,
      lng: -122.2508,
      clue: "Historic Cal football bowl straddling the Hayward Fault.",
    },
    // Transit & Streets (3)
    {
      name: "Geary & Fillmore (38R stop)",
      category: "Transit & Streets",
      lat: 37.7845,
      lng: -122.4328,
      clue: "Rapid-bus transfer hub right outside Japantown and the Fillmore.",
    },
    {
      name: "Powell St Cable Car Turnaround",
      category: "Transit & Streets",
      lat: 37.7845,
      lng: -122.4079,
      clue: "Wooden turntable where conductors spin historic cable cars by hand.",
    },
    {
      name: "16th St Mission BART",
      category: "Transit & Streets",
      lat: 37.765,
      lng: -122.4197,
      clue: "Bustling subterranean transit plaza in the heart of the Mission.",
    },
  ];

  function scoreSfDistance(meters) {
    if (meters <= 80) return 1000;
    const raw = 1000 * Math.exp(-(meters - 80) / 1800);
    return Math.max(0, Math.min(1000, Math.round(raw)));
  }

  function formatSfDistance(meters) {
    if (meters < 1000) {
      const m = Math.round(meters);
      const blocks = Math.max(0.5, Math.round((meters / 110) * 10) / 10);
      return `${m} m (~${blocks} SF blocks)`;
    }
    const km = (meters / 1000).toFixed(2);
    if (meters < 2000) {
      const blocks = Math.round(meters / 110);
      return `${km} km (~${blocks} SF blocks)`;
    }
    return `${km} km`;
  }

  function initSfMapTap() {
    const svg = document.getElementById("sf-map-svg");
    if (!svg) return;

    const STORAGE_KEY = "vidur_gazette_sf_maptap_v1";
    const ROUNDS_PER_GAME = 5;

    const elModeDaily = document.getElementById("sf-mode-daily");
    const elModeUnlimited = document.getElementById("sf-mode-unlimited");
    const elStatBest = document.getElementById("sf-stat-best");
    const elStatDaily = document.getElementById("sf-stat-daily");
    const elStatScore = document.getElementById("sf-stat-score");
    const elRoundLabel = document.getElementById("sf-round-label");
    const elCategory = document.getElementById("sf-category");
    const elTargetName = document.getElementById("sf-target-name");
    const elTargetClue = document.getElementById("sf-target-clue");
    const elLockBtn = document.getElementById("sf-lock-btn");
    const elNextBtn = document.getElementById("sf-next-btn");
    const elFeedback = document.getElementById("sf-feedback");
    const elFeedbackScore = document.getElementById("sf-feedback-score");
    const elFeedbackDist = document.getElementById("sf-feedback-dist");
    const elSummary = document.getElementById("sf-summary");
    const elSummaryTotal = document.getElementById("sf-summary-total");
    const elSummaryMsg = document.getElementById("sf-summary-msg");
    const elSharePreview = document.getElementById("sf-share-preview");
    const elShareBtn = document.getElementById("sf-share-btn");
    const elReplayDailyBtn = document.getElementById("sf-replay-daily-btn");
    const elPlayAgainBtn = document.getElementById("sf-play-again-btn");
    const elHistoryList = document.getElementById("sf-history-list");
    const zoomBtns = Array.from(document.querySelectorAll(".zoom-btn[data-zoom]"));

    let store = readStore(
      STORAGE_KEY,
      {
        bestScore: 0,
        dailyCompleted: {},
        dailyRounds: {},
      },
      (parsed) => {
        const dailyCompleted = {};
        if (isPlainObject(parsed.dailyCompleted)) {
          for (const [k, v] of Object.entries(parsed.dailyCompleted)) {
            if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
              dailyCompleted[k] = v;
            }
          }
        }
        const dailyRounds = {};
        if (isPlainObject(parsed.dailyRounds)) {
          for (const [k, arr] of Object.entries(parsed.dailyRounds)) {
            if (!Array.isArray(arr)) continue;
            const normalized = [];
            let valid = true;
            for (let i = 0; i < Math.min(arr.length, ROUNDS_PER_GAME); i++) {
              const entry = arr[i];
              if (typeof entry === "number" && Number.isFinite(entry)) {
                normalized.push({
                  name: `Round ${i + 1}`,
                  points: entry,
                  distShort: "",
                });
              } else if (
                isPlainObject(entry) &&
                typeof entry.points === "number" &&
                Number.isFinite(entry.points)
              ) {
                normalized.push({
                  name: typeof entry.name === "string" && entry.name ? entry.name : `Round ${i + 1}`,
                  points: entry.points,
                  distShort: typeof entry.distShort === "string" ? entry.distShort : "",
                });
              } else {
                valid = false;
                break;
              }
            }
            if (valid && normalized.length > 0) {
              dailyRounds[k] = normalized;
            }
          }
        }
        const bestScore =
          typeof parsed.bestScore === "number" &&
          Number.isFinite(parsed.bestScore) &&
          parsed.bestScore >= 0
            ? parsed.bestScore
            : 0;
        return { bestScore, dailyCompleted, dailyRounds };
      }
    );

    let mode = "daily";
    let activeDailyKey = getTodayKey();
    let zoomKey = "bay";
    let rounds = [];
    let roundIdx = 0;
    let totalScore = 0;
    let guessCoord = null;
    let roundLocked = false;
    let history = [];
    let lastShareText = "";
    let pinLayer = null;
    let activePointer = null;

    function buildBaseMap() {
      svg.innerHTML = "";

      // Water backdrop
      svg.appendChild(
        svgEl("rect", {
          x: 0,
          y: 0,
          width: SF_BOUNDS.width,
          height: SF_BOUNDS.height,
          fill: "#d7e1e4",
        })
      );

      // Subtle latitude/longitude graticule
      const gridGroup = svgEl("g", {
        stroke: "rgba(23,23,23,0.06)",
        "stroke-width": "0.8",
      });
      for (let lat = 37.72; lat <= 37.88; lat += 0.04) {
        const p1 = projectLatLng(lat, SF_BOUNDS.lngMin);
        const p2 = projectLatLng(lat, SF_BOUNDS.lngMax);
        gridGroup.appendChild(
          svgEl("line", { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y })
        );
      }
      for (let lng = -122.5; lng <= -122.24; lng += 0.06) {
        const p1 = projectLatLng(SF_BOUNDS.latMin, lng);
        const p2 = projectLatLng(SF_BOUNDS.latMax, lng);
        gridGroup.appendChild(
          svgEl("line", { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y })
        );
      }
      svg.appendChild(gridGroup);

      // Landmasses
      const landGroup = svgEl("g", {
        fill: "#f5f0e4",
        stroke: "#4a463f",
        "stroke-width": "1.3",
        "stroke-linejoin": "round",
      });
      SF_GEO.landPolygons.forEach((poly) => {
        landGroup.appendChild(
          svgEl("polygon", { points: coordsToPoints(poly) })
        );
      });
      svg.appendChild(landGroup);

      // Parks
      const parkGroup = svgEl("g", {
        fill: "#cfe0cf",
        stroke: "#7c9b7e",
        "stroke-width": "0.9",
        "stroke-linejoin": "round",
      });
      SF_GEO.parkPolygons.forEach((poly) => {
        parkGroup.appendChild(
          svgEl("polygon", { points: coordsToPoints(poly) })
        );
      });
      svg.appendChild(parkGroup);

      // Inland lakes
      const lakeGroup = svgEl("g", {
        fill: "#d7e1e4",
        stroke: "#6f868e",
        "stroke-width": "0.9",
      });
      SF_GEO.waterOverlays.forEach((poly) => {
        lakeGroup.appendChild(
          svgEl("polygon", { points: coordsToPoints(poly) })
        );
      });
      svg.appendChild(lakeGroup);

      // Subtle major corridors
      const roadGroup = svgEl("g", {
        fill: "none",
        stroke: "rgba(92, 87, 78, 0.34)",
        "stroke-width": "1.25",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      });
      SF_GEO.corridors.forEach((line) => {
        roadGroup.appendChild(
          svgEl("polyline", { points: coordsToPoints(line) })
        );
      });
      svg.appendChild(roadGroup);

      // Bridges
      const bridgeGroup = svgEl("g", {
        fill: "none",
        stroke: "#b83227",
        "stroke-width": "2.2",
        "stroke-linecap": "round",
      });
      SF_GEO.bridges.forEach((line) => {
        bridgeGroup.appendChild(
          svgEl("polyline", { points: coordsToPoints(line) })
        );
      });
      svg.appendChild(bridgeGroup);

      // Non-spoiler regional water labels only
      const labelGroup = svgEl("g", {
        fill: "rgba(44, 65, 74, 0.55)",
        "font-family": "SF Mono, ui-monospace, monospace",
        "font-size": "9.5",
        "font-weight": "700",
        "letter-spacing": "1.6",
        "text-anchor": "middle",
        "pointer-events": "none",
      });
      const waterLabels = [
        { text: "SAN FRANCISCO BAY", lat: 37.848, lng: -122.375 },
        { text: "GOLDEN GATE", lat: 37.819, lng: -122.5 },
        { text: "SOUTH BAY", lat: 37.732, lng: -122.318 },
      ];
      waterLabels.forEach((lbl) => {
        const p = projectLatLng(lbl.lat, lbl.lng);
        const t = svgEl("text", { x: p.x.toFixed(1), y: p.y.toFixed(1) });
        t.textContent = lbl.text;
        labelGroup.appendChild(t);
      });
      svg.appendChild(labelGroup);

      // Dynamic pin overlay layer
      pinLayer = svgEl("g", { id: "sf-pin-layer" });
      svg.appendChild(pinLayer);
    }

    function setZoom(nextZoom) {
      if (!SF_ZOOM_VIEWS[nextZoom]) return;
      zoomKey = nextZoom;
      svg.setAttribute("viewBox", SF_ZOOM_VIEWS[nextZoom].viewBox);
      zoomBtns.forEach((b) =>
        b.classList.toggle("is-active", b.dataset.zoom === nextZoom)
      );
      renderPins();
    }

    function clientToSvgPoint(clientX, clientY) {
      const ctm = svg.getScreenCTM && svg.getScreenCTM();
      if (ctm) {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const svgP = pt.matrixTransform(ctm.inverse());
        return { x: svgP.x, y: svgP.y };
      }
      const rect = svg.getBoundingClientRect();
      const [vx, vy, vw, vh] = svg
        .getAttribute("viewBox")
        .split(" ")
        .map(Number);
      const x = vx + ((clientX - rect.left) / rect.width) * vw;
      const y = vy + ((clientY - rect.top) / rect.height) * vh;
      return { x, y };
    }

    function pinScale() {
      return zoomKey === "bay" ? 1 : 0.52;
    }

    function drawPin(lat, lng, color, labelChar) {
      const p = projectLatLng(lat, lng);
      const s = pinScale();
      const g = svgEl("g", {
        transform: `translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)}) scale(${s})`,
      });
      g.appendChild(
        svgEl("circle", {
          cx: 0,
          cy: 0,
          r: 8.5,
          fill: color,
          stroke: "#f8f4ea",
          "stroke-width": 2.2,
        })
      );
      if (labelChar) {
        const t = svgEl("text", {
          x: 0,
          y: 3.3,
          fill: "#f8f4ea",
          "font-family": "SF Mono, ui-monospace, monospace",
          "font-size": "9",
          "font-weight": "700",
          "text-anchor": "middle",
        });
        t.textContent = labelChar;
        g.appendChild(t);
      }
      return g;
    }

    function renderPins() {
      if (!pinLayer) return;
      pinLayer.innerHTML = "";
      const current = rounds[roundIdx];
      const s = pinScale();

      if (roundLocked && guessCoord && current) {
        const gp = projectLatLng(guessCoord.lat, guessCoord.lng);
        const tp = projectLatLng(current.lat, current.lng);
        pinLayer.appendChild(
          svgEl("line", {
            x1: gp.x.toFixed(1),
            y1: gp.y.toFixed(1),
            x2: tp.x.toFixed(1),
            y2: tp.y.toFixed(1),
            stroke: "#171717",
            "stroke-width": (2 * s).toFixed(2),
            "stroke-dasharray": `${(5 * s).toFixed(1)} ${(4 * s).toFixed(1)}`,
          })
        );
        pinLayer.appendChild(drawPin(current.lat, current.lng, "#14452f", "★"));
      }

      if (guessCoord) {
        pinLayer.appendChild(
          drawPin(guessCoord.lat, guessCoord.lng, "#b83227", "✕")
        );
      }
    }

    function isPointInViewBox(pt, viewBoxStr) {
      const [vx, vy, vw, vh] = viewBoxStr.split(" ").map(Number);
      const pad = 12;
      return (
        pt.x >= vx + pad &&
        pt.x <= vx + vw - pad &&
        pt.y >= vy + pad &&
        pt.y <= vy + vh - pad
      );
    }

    function updateStatsUI() {
      const today = activeDailyKey;
      elStatBest.textContent = `${store.bestScore.toLocaleString()} / 5,000`;
      const dailyScore = store.dailyCompleted[today];
      elStatDaily.textContent =
        typeof dailyScore === "number"
          ? `${dailyScore.toLocaleString()} / 5,000`
          : "Not Played";
      elStatScore.textContent = `${totalScore.toLocaleString()} pts`;
    }

    function renderHistory() {
      elHistoryList.innerHTML = "";
      if (!history.length) {
        const li = document.createElement("li");
        li.className = "sf-history-row";
        li.style.color = "var(--ink-muted)";
        li.textContent = "Tap the map to place your first pin.";
        elHistoryList.appendChild(li);
        return;
      }
      history.forEach((h, i) => {
        const li = document.createElement("li");
        li.className = "sf-history-row";
        const left = document.createElement("span");
        left.textContent = `${i + 1}. ${h.name}`;
        const right = document.createElement("span");
        right.className = "sf-history-pts";
        right.textContent = h.distShort
          ? `+${h.points} (${h.distShort})`
          : `+${h.points}`;
        li.appendChild(left);
        li.appendChild(right);
        elHistoryList.appendChild(li);
      });
    }

    function showSfSummary(score, roundEntries) {
      const sfRoundEmoji = (p) => {
        if (p >= 950) return "🎯";
        if (p >= 800) return "🔥";
        if (p >= 600) return "🌉";
        if (p >= 350) return "🚌";
        return "🌫️";
      };
      const formatShareDate = (key) => {
        const [y, m, d] = String(key).split("-").map(Number);
        const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
        return dt.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        });
      };
      const headerLine =
        mode === "daily"
          ? `SF MapTap · ${formatShareDate(activeDailyKey)}`
          : "SF MapTap (Unlimited)";
      const roundLine = roundEntries
        .map((h) => `${sfRoundEmoji(h.points)} ${h.points}`)
        .join("  ");
      lastShareText = [
        headerLine,
        roundLine,
        `Final score: ${score.toLocaleString()} / 5,000`,
        "https://vidur.us/games/",
      ].join("\n");

      if (elSharePreview) {
        elSharePreview.textContent = lastShareText;
      }
      if (elShareBtn) {
        elShareBtn.textContent = "Share Score";
      }
      if (elReplayDailyBtn) {
        elReplayDailyBtn.hidden = mode !== "daily";
      }

      elSummaryTotal.textContent = `${score.toLocaleString()} / 5,000`;
      const verdict =
        score >= 4500
          ? "Certified Muni & Bay Area cartographer."
          : score >= 3600
            ? "Sharp local instincts across the Bay."
            : score >= 2500
              ? "Solid bearings — a few blocks shy on the tricky ones."
              : "Time for another lap around the 49-Mile Scenic Drive.";
      elSummaryMsg.textContent = verdict;
      elSummary.hidden = false;
    }

    function renderRound() {
      const current = rounds[roundIdx];
      elSummary.hidden = true;
      elFeedback.hidden = true;
      elNextBtn.hidden = true;
      elLockBtn.hidden = false;
      elLockBtn.disabled = !guessCoord;
      svg.classList.remove("is-locked");

      elRoundLabel.textContent = `${
        mode === "daily" ? "Daily" : "Unlimited"
      } · Round ${roundIdx + 1} of ${ROUNDS_PER_GAME}`;
      elCategory.textContent = current.category;
      elTargetName.textContent = current.name;
      elTargetClue.textContent = current.clue;

      renderPins();
      updateStatsUI();
      renderHistory();
    }

    function startSession(nextMode, opts = {}) {
      mode = nextMode;
      elModeDaily.classList.toggle("is-active", mode === "daily");
      elModeUnlimited.classList.toggle("is-active", mode === "unlimited");

      if (mode === "daily") {
        activeDailyKey = getTodayKey();
      }

      const rng =
        mode === "daily"
          ? mulberry32(hashString(`sf-maptap-${activeDailyKey}`))
          : mulberry32((Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0);

      rounds = shuffleWithRng(SF_LOCATIONS, rng).slice(0, ROUNDS_PER_GAME);
      guessCoord = null;
      activePointer = null;
      setZoom("bay");

      if (
        mode === "daily" &&
        !opts.forceReplay &&
        typeof store.dailyCompleted[activeDailyKey] === "number" &&
        Array.isArray(store.dailyRounds[activeDailyKey]) &&
        store.dailyRounds[activeDailyKey].length === ROUNDS_PER_GAME
      ) {
        totalScore = store.dailyCompleted[activeDailyKey];
        history = store.dailyRounds[activeDailyKey].map((h) => ({
          name: h.name,
          points: h.points,
          distShort: h.distShort,
        }));
        roundIdx = ROUNDS_PER_GAME - 1;
        roundLocked = true;
        svg.classList.add("is-locked");

        elLockBtn.hidden = true;
        elNextBtn.hidden = true;
        elFeedback.hidden = true;
        elRoundLabel.textContent = "Daily · Completed";
        elCategory.textContent = "Daily Summary";
        elTargetName.textContent = "Today's SF MapTap Complete";
        elTargetClue.textContent =
          "Share your score below, replay today's board, or jump into Unlimited.";

        showSfSummary(totalScore, history);
        renderPins();
        updateStatsUI();
        renderHistory();
        return;
      }

      roundIdx = 0;
      totalScore = 0;
      roundLocked = false;
      history = [];
      if (elReplayDailyBtn) elReplayDailyBtn.hidden = true;

      renderRound();
    }

    function lockPin() {
      if (!guessCoord || roundLocked) return;
      const current = rounds[roundIdx];
      roundLocked = true;
      activePointer = null;
      svg.classList.add("is-locked");

      const meters = haversineMeters(
        guessCoord.lat,
        guessCoord.lng,
        current.lat,
        current.lng
      );
      const pts = scoreSfDistance(meters);
      totalScore += pts;

      const distLabel = formatSfDistance(meters);
      const distShort =
        meters < 1000
          ? `${Math.round(meters)} m`
          : `${(meters / 1000).toFixed(2)} km`;

      history.push({ name: current.name, points: pts, distShort });

      elFeedbackScore.textContent = `+${pts.toLocaleString()} / 1,000 pts`;
      elFeedbackDist.textContent = `Distance from ${current.name}: ${distLabel}`;
      elFeedback.hidden = false;
      elLockBtn.hidden = true;

      if (roundIdx + 1 < ROUNDS_PER_GAME) {
        elNextBtn.textContent = "Next Location →";
        elNextBtn.hidden = false;
      } else {
        // Finish 5-round set
        const isDailyReplay =
          mode === "daily" &&
          typeof store.dailyCompleted[activeDailyKey] === "number";
        if (!isDailyReplay && totalScore > store.bestScore) {
          store.bestScore = totalScore;
        }
        if (mode === "daily" && !isDailyReplay) {
          store.dailyCompleted[activeDailyKey] = totalScore;
          store.dailyRounds[activeDailyKey] = history.map((h) => ({
            name: h.name,
            points: h.points,
            distShort: h.distShort,
          }));
        }
        writeStore(STORAGE_KEY, store);

        showSfSummary(totalScore, history);
      }

      if (zoomKey !== "bay") {
        const activeVb = SF_ZOOM_VIEWS[zoomKey].viewBox;
        const gp = projectLatLng(guessCoord.lat, guessCoord.lng);
        const tp = projectLatLng(current.lat, current.lng);
        if (
          !isPointInViewBox(gp, activeVb) ||
          !isPointInViewBox(tp, activeVb)
        ) {
          setZoom("bay");
        } else {
          renderPins();
        }
      } else {
        renderPins();
      }
      updateStatsUI();
      renderHistory();
    }

    svg.addEventListener("pointerdown", (ev) => {
      if (roundLocked) return;
      if (!ev.isPrimary || (ev.pointerType === "mouse" && ev.button !== 0)) {
        return;
      }
      activePointer = {
        id: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
      };
    });

    svg.addEventListener("pointerup", (ev) => {
      if (roundLocked || !activePointer || ev.pointerId !== activePointer.id) {
        return;
      }
      const dx = ev.clientX - activePointer.x;
      const dy = ev.clientY - activePointer.y;
      activePointer = null;
      if (Math.hypot(dx, dy) >= 10) return;

      const pt = clientToSvgPoint(ev.clientX, ev.clientY);
      const clampedX = Math.max(0, Math.min(SF_BOUNDS.width, pt.x));
      const clampedY = Math.max(0, Math.min(SF_BOUNDS.height, pt.y));
      guessCoord = unprojectXY(clampedX, clampedY);
      elLockBtn.disabled = false;
      renderPins();
    });

    svg.addEventListener("pointercancel", (ev) => {
      if (activePointer && ev.pointerId === activePointer.id) {
        activePointer = null;
      }
    });

    elLockBtn.addEventListener("click", lockPin);

    elNextBtn.addEventListener("click", () => {
      if (roundIdx + 1 >= ROUNDS_PER_GAME) return;
      roundIdx += 1;
      guessCoord = null;
      roundLocked = false;
      renderRound();
    });

    if (elReplayDailyBtn) {
      elReplayDailyBtn.addEventListener("click", () => {
        startSession("daily", { forceReplay: true });
      });
    }

    elPlayAgainBtn.addEventListener("click", () => {
      startSession("unlimited");
    });

    if (elShareBtn) {
      let shareResetTimer = null;
      const flashCopied = (label) => {
        elShareBtn.textContent = label;
        if (shareResetTimer) clearTimeout(shareResetTimer);
        shareResetTimer = setTimeout(() => {
          elShareBtn.textContent = "Share Score";
        }, 2200);
      };
      const copyFallback = (text) => {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try {
          ok = document.execCommand("copy");
        } catch (_) {}
        document.body.removeChild(ta);
        return ok;
      };
      elShareBtn.addEventListener("click", async () => {
        if (!lastShareText) return;
        const isCoarsePointer =
          window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
        if (isCoarsePointer && typeof navigator.share === "function") {
          try {
            await navigator.share({ title: "SF MapTap", text: lastShareText });
            flashCopied("Shared ✓");
            return;
          } catch (err) {
            if (err && err.name === "AbortError") return;
          }
        }
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          try {
            await navigator.clipboard.writeText(lastShareText);
            flashCopied("Copied ✓");
            return;
          } catch (_) {}
        }
        flashCopied(copyFallback(lastShareText) ? "Copied ✓" : "Select & Copy Above");
      });
    }

    elModeDaily.addEventListener("click", () => startSession("daily"));
    elModeUnlimited.addEventListener("click", () => startSession("unlimited"));

    zoomBtns.forEach((btn) => {
      btn.addEventListener("click", () => setZoom(btn.dataset.zoom));
    });

    buildBaseMap();
    startSession("daily");
  }

  /* =========================================================================
     GAME 1: F1 CIRCUIT SILHOUETTE (20 Iconic Circuits)
     ========================================================================= */

  const F1_CIRCUITS = [
    {
      id: "monza",
      name: "Monza",
      aliases: ["Autodromo Nazionale Monza", "Italian GP", "Temple of Speed"],
      country: "Italy",
      city: "Monza",
      lengthKm: 5.793,
      corners: 11,
      debutYear: 1950,
      signatureCorner: "Curva Alboreto (Parabolica)",
      path: "M 42 138 L 166 138 L 170 130 L 178 134 C 194 128 198 106 186 90 L 178 82 L 184 74 L 164 46 C 154 36 144 40 138 50 L 122 68 L 112 62 L 94 78 L 86 74 L 68 96 L 44 106 C 30 114 30 134 42 138 Z",
      sf: { x1: 116, y1: 132, x2: 116, y2: 144 },
    },
    {
      id: "spa",
      name: "Spa-Francorchamps",
      aliases: ["Circuit de Spa-Francorchamps", "Belgian GP", "Spa"],
      country: "Belgium",
      city: "Stavelot",
      lengthKm: 7.004,
      corners: 19,
      debutYear: 1950,
      signatureCorner: "Eau Rouge / Raidillon",
      path: "M 58 140 L 42 128 L 48 118 L 62 104 C 68 92 78 88 92 78 L 138 42 L 154 34 L 162 44 L 148 56 L 160 66 L 178 58 L 196 74 L 184 86 L 162 84 C 148 92 156 106 174 104 L 186 116 L 164 134 L 122 130 L 92 136 L 76 146 L 64 146 Z",
      sf: { x1: 47, y1: 128, x2: 56, y2: 137 },
    },
    {
      id: "suzuka",
      name: "Suzuka",
      aliases: ["Suzuka International Racing Course", "Japanese GP"],
      country: "Japan",
      city: "Suzuka",
      lengthKm: 5.807,
      corners: 18,
      debutYear: 1987,
      signatureCorner: "130R & The Esses",
      path: "M 136 134 L 194 114 C 206 108 206 94 192 90 L 174 92 L 166 82 L 154 88 L 144 76 L 130 82 L 116 64 L 106 72 L 108 92 L 90 102 L 70 92 L 42 74 C 30 64 38 46 56 50 L 82 64 L 116 98 L 142 122 L 132 130 Z",
      sf: { x1: 164, y1: 118, x2: 169, y2: 129 },
    },
    {
      id: "monaco",
      name: "Monaco",
      aliases: ["Circuit de Monaco", "Monte Carlo", "Monaco GP"],
      country: "Monaco",
      city: "Monte Carlo",
      lengthKm: 3.337,
      corners: 19,
      debutYear: 1950,
      signatureCorner: "Fairmont Hairpin & Swimming Pool",
      path: "M 54 132 L 76 100 L 106 68 L 144 48 L 162 56 L 172 44 L 188 50 L 176 64 L 194 68 L 192 78 L 166 76 L 144 92 L 126 92 L 120 100 L 102 104 L 98 112 L 84 114 L 78 124 L 66 132 L 58 140 L 48 138 Z",
      sf: { x1: 60, y1: 112, x2: 71, y2: 119 },
    },
    {
      id: "silverstone",
      name: "Silverstone",
      aliases: ["Silverstone Circuit", "British GP"],
      country: "United Kingdom",
      city: "Silverstone",
      lengthKm: 5.891,
      corners: 18,
      debutYear: 1950,
      signatureCorner: "Maggotts & Becketts",
      path: "M 74 136 L 124 136 L 144 126 L 154 134 L 184 116 L 194 94 L 170 52 L 154 58 L 144 44 L 128 52 L 118 42 L 96 46 L 74 64 L 84 82 L 62 94 L 50 112 L 60 124 L 66 136 Z",
      sf: { x1: 96, y1: 130, x2: 96, y2: 142 },
    },
    {
      id: "interlagos",
      name: "Interlagos",
      aliases: [
        "Autódromo José Carlos Pace",
        "Sao Paulo GP",
        "Brazilian GP",
      ],
      country: "Brazil",
      city: "São Paulo",
      lengthKm: 4.309,
      corners: 15,
      debutYear: 1973,
      signatureCorner: "Senna S",
      path: "M 56 134 L 146 134 L 174 112 C 184 100 180 84 166 82 L 142 88 L 126 76 L 144 62 L 166 54 C 176 46 170 36 154 36 L 86 52 L 56 76 L 68 92 L 94 86 L 106 100 L 82 110 L 54 106 L 44 122 Z",
      sf: { x1: 98, y1: 128, x2: 98, y2: 140 },
    },
    {
      id: "cota",
      name: "Circuit of the Americas",
      aliases: ["COTA", "Austin", "United States GP", "US GP"],
      country: "United States",
      city: "Austin",
      lengthKm: 5.513,
      corners: 20,
      debutYear: 2012,
      signatureCorner: "Turn 1 Climb & Sector 1 Esses",
      path: "M 54 136 L 96 108 L 84 96 L 104 88 L 94 74 L 116 66 L 108 54 L 138 40 L 194 90 L 184 102 L 164 94 L 154 106 L 164 118 L 146 130 C 134 142 116 144 102 134 L 84 144 L 66 144 Z",
      sf: { x1: 71, y1: 117, x2: 79, y2: 127 },
    },
    {
      id: "red-bull-ring",
      name: "Red Bull Ring",
      aliases: ["Spielberg", "Austrian GP", "A1-Ring", "Osterreichring"],
      country: "Austria",
      city: "Spielberg",
      lengthKm: 4.318,
      corners: 10,
      debutYear: 1970,
      signatureCorner: "Rindt & Turn 3 Hairpin",
      path: "M 56 132 L 168 122 L 184 98 L 136 42 L 118 46 L 96 72 L 110 88 L 76 92 L 52 108 L 46 124 Z",
      sf: { x1: 112, y1: 121, x2: 113, y2: 133 },
    },
    {
      id: "imola",
      name: "Imola",
      aliases: [
        "Autodromo Enzo e Dino Ferrari",
        "Emilia Romagna GP",
        "San Marino GP",
      ],
      country: "Italy",
      city: "Imola",
      lengthKm: 4.909,
      corners: 19,
      debutYear: 1980,
      signatureCorner: "Acque Minerali & Tamburello",
      path: "M 48 118 L 94 116 L 112 106 L 136 108 L 158 98 L 186 84 C 198 76 196 60 182 58 L 156 64 L 138 52 L 114 58 L 98 70 L 80 62 L 62 74 L 46 98 L 40 112 Z",
      sf: { x1: 72, y1: 111, x2: 72, y2: 123 },
    },
    {
      id: "zandvoort",
      name: "Zandvoort",
      aliases: ["Circuit Zandvoort", "Dutch GP"],
      country: "Netherlands",
      city: "Zandvoort",
      lengthKm: 4.259,
      corners: 14,
      debutYear: 1952,
      signatureCorner: "Tarzan & Banked Arie Luyendyk",
      path: "M 60 142 L 146 130 C 166 126 178 106 168 92 L 144 88 L 154 70 L 176 58 C 186 48 176 36 160 40 L 122 54 L 106 70 L 82 62 C 66 58 58 72 68 84 L 94 94 L 78 112 L 54 118 C 44 126 48 140 60 142 Z",
      sf: { x1: 98, y1: 130, x2: 100, y2: 142 },
    },
    {
      id: "barcelona",
      name: "Barcelona-Catalunya",
      aliases: [
        "Circuit de Barcelona-Catalunya",
        "Spanish GP",
        "Montmelo",
      ],
      country: "Spain",
      city: "Montmeló",
      lengthKm: 4.657,
      corners: 14,
      debutYear: 1991,
      signatureCorner: "Turn 3 Long Right & Campsa",
      path: "M 48 134 L 166 134 L 176 120 L 194 112 C 204 100 198 78 180 74 L 142 74 L 130 88 L 114 82 L 122 60 L 100 46 L 68 48 L 52 66 L 72 86 L 56 102 L 42 120 Z",
      sf: { x1: 106, y1: 128, x2: 106, y2: 140 },
    },
    {
      id: "montreal",
      name: "Circuit Gilles Villeneuve",
      aliases: ["Montreal", "Canadian GP", "Ile Notre-Dame"],
      country: "Canada",
      city: "Montréal",
      lengthKm: 4.361,
      corners: 14,
      debutYear: 1978,
      signatureCorner: "Wall of Champions",
      path: "M 42 104 L 84 106 L 94 98 L 116 100 L 126 92 L 176 86 C 194 84 202 74 196 64 C 190 54 176 58 164 64 L 116 74 L 104 68 L 82 76 L 68 70 L 42 84 C 32 90 34 102 42 104 Z",
      sf: { x1: 62, y1: 99, x2: 62, y2: 111 },
    },
    {
      id: "albert-park",
      name: "Albert Park",
      aliases: ["Melbourne", "Australian GP", "Albert Park Circuit"],
      country: "Australia",
      city: "Melbourne",
      lengthKm: 5.278,
      corners: 14,
      debutYear: 1996,
      signatureCorner: "Turn 9–10 Fast Chicane",
      path: "M 54 134 L 132 134 L 142 122 L 166 124 L 186 102 L 192 74 L 168 56 L 146 64 L 126 48 L 96 46 L 78 62 L 66 56 L 46 74 L 54 96 L 46 118 Z",
      sf: { x1: 92, y1: 128, x2: 92, y2: 140 },
    },
    {
      id: "bahrain",
      name: "Bahrain International Circuit",
      aliases: ["Sakhir", "Bahrain GP"],
      country: "Bahrain",
      city: "Sakhir",
      lengthKm: 5.412,
      corners: 15,
      debutYear: 2004,
      signatureCorner: "Turn 9–10 Off-Camber Left",
      path: "M 56 140 L 176 140 L 184 128 L 154 114 L 172 96 L 186 64 L 164 44 L 128 52 L 138 76 L 114 84 L 98 66 L 76 74 L 84 96 L 54 108 L 48 128 Z",
      sf: { x1: 118, y1: 134, x2: 118, y2: 146 },
    },
    {
      id: "singapore",
      name: "Marina Bay Street Circuit",
      aliases: ["Singapore GP", "Marina Bay"],
      country: "Singapore",
      city: "Singapore",
      lengthKm: 4.94,
      corners: 19,
      debutYear: 2008,
      signatureCorner: "Anderson Bridge & Esplanade",
      path: "M 52 132 L 142 132 L 146 116 L 174 116 L 182 96 L 196 86 L 186 58 L 154 58 L 154 78 L 126 78 L 122 52 L 88 52 L 84 74 L 62 74 L 62 104 L 46 112 Z",
      sf: { x1: 96, y1: 126, x2: 96, y2: 138 },
    },
    {
      id: "baku",
      name: "Baku City Circuit",
      aliases: ["Azerbaijan GP", "Baku"],
      country: "Azerbaijan",
      city: "Baku",
      lengthKm: 6.003,
      corners: 20,
      debutYear: 2016,
      signatureCorner: "Turn 8 Castle Section",
      path: "M 40 132 L 188 132 L 196 122 L 196 92 L 168 92 L 168 106 L 140 106 L 140 82 L 118 82 L 110 66 L 86 54 L 68 62 L 74 84 L 54 92 L 54 112 L 40 116 Z",
      sf: { x1: 118, y1: 126, x2: 118, y2: 138 },
    },
    {
      id: "hungaroring",
      name: "Hungaroring",
      aliases: ["Hungarian GP", "Budapest", "Mogyorod"],
      country: "Hungary",
      city: "Mogyoród",
      lengthKm: 4.381,
      corners: 14,
      debutYear: 1986,
      signatureCorner: "Turn 4 Mansell & Chicane",
      path: "M 54 136 L 158 136 C 172 136 176 122 164 114 L 136 106 L 156 88 L 184 82 C 194 74 190 56 174 52 L 136 48 L 118 64 L 98 54 L 74 64 L 84 84 L 62 94 L 46 116 Z",
      sf: { x1: 106, y1: 130, x2: 106, y2: 142 },
    },
    {
      id: "yas-marina",
      name: "Yas Marina Circuit",
      aliases: ["Abu Dhabi GP", "Yas Island"],
      country: "United Arab Emirates",
      city: "Abu Dhabi",
      lengthKm: 5.281,
      corners: 16,
      debutYear: 2009,
      signatureCorner: "Hotel Section & Turn 5 Hairpin",
      path: "M 46 128 L 116 128 L 128 112 L 186 112 C 196 106 196 92 184 88 L 126 88 L 118 76 L 176 68 L 184 52 L 144 44 L 106 58 L 76 54 L 64 72 L 72 94 L 46 104 Z",
      sf: { x1: 82, y1: 122, x2: 82, y2: 134 },
    },
    {
      id: "jeddah",
      name: "Jeddah Corniche Circuit",
      aliases: ["Saudi Arabian GP", "Jeddah"],
      country: "Saudi Arabia",
      city: "Jeddah",
      lengthKm: 6.174,
      corners: 27,
      debutYear: 2021,
      signatureCorner: "Banked Turn 13 Hairpin",
      path: "M 32 104 L 66 96 L 84 102 L 106 94 L 126 100 L 150 90 L 176 94 L 204 86 C 214 80 212 66 200 66 L 172 74 L 150 68 L 126 78 L 104 72 L 82 82 L 58 76 L 34 86 C 24 92 24 102 32 104 Z",
      sf: { x1: 54, y1: 93, x2: 57, y2: 105 },
    },
    {
      id: "las-vegas",
      name: "Las Vegas Strip Circuit",
      aliases: ["Las Vegas GP", "Vegas", "The Strip"],
      country: "United States",
      city: "Las Vegas",
      lengthKm: 6.201,
      corners: 17,
      debutYear: 2023,
      signatureCorner: "Las Vegas Blvd Straight & Sphere Loop",
      path: "M 44 134 L 184 134 L 194 120 L 184 96 C 178 86 164 88 160 98 L 146 98 L 138 72 L 152 54 C 150 42 132 40 122 50 L 106 68 L 76 62 L 62 78 L 68 102 L 46 112 Z",
      sf: { x1: 114, y1: 128, x2: 114, y2: 140 },
    },
  ];

  const ROTATION_STEPS = [0, 45, 90, 135, 180, 225, 270, 315];

  function initF1Game() {
    const svg = document.getElementById("f1-track-svg");
    if (!svg) return;

    const STORAGE_KEY = "vidur_gazette_f1_silhouette_v1";
    const MAX_GUESSES = 3;

    const elModeDaily = document.getElementById("f1-mode-daily");
    const elModeUnlimited = document.getElementById("f1-mode-unlimited");
    const elStatStreak = document.getElementById("f1-stat-streak");
    const elStatBest = document.getElementById("f1-stat-best");
    const elStatDaily = document.getElementById("f1-stat-daily");
    const elRoundTag = document.getElementById("f1-round-tag");
    const elRotBadge = document.getElementById("f1-rotation-badge");
    const elTrackGroup = document.getElementById("f1-track-group");
    const elTrackPath = document.getElementById("f1-track-path");
    const elTrackHalo = document.getElementById("f1-track-halo");
    const elSfLine = document.getElementById("f1-sf-line");
    const elSearchInput = document.getElementById("f1-search-input");
    const elDropdown = document.getElementById("f1-dropdown");
    const elGuesses = document.getElementById("f1-guesses");
    const elHintBtn = document.getElementById("f1-hint-btn");
    const elHintList = document.getElementById("f1-hint-list");
    const elResultCard = document.getElementById("f1-result-card");
    const elResultTitle = document.getElementById("f1-result-title");
    const elResultMeta = document.getElementById("f1-result-meta");
    const elNextBtn = document.getElementById("f1-next-btn");

    let store = readStore(
      STORAGE_KEY,
      {
        streak: 0,
        lastDailyWon: null,
        bestScore: 0,
        dailyState: {},
      },
      (parsed) => {
        const dailyState = {};
        if (isPlainObject(parsed.dailyState)) {
          for (const [k, rec] of Object.entries(parsed.dailyState)) {
            if (!isPlainObject(rec)) continue;
            const recStatus =
              rec.status === "won" ||
              rec.status === "lost" ||
              rec.status === "playing"
                ? rec.status
                : "playing";
            const recGuesses = Array.isArray(rec.guesses)
              ? rec.guesses.filter((id) => typeof id === "string")
              : [];
            const recHints =
              typeof rec.hintsUnlocked === "number" &&
              Number.isFinite(rec.hintsUnlocked)
                ? Math.max(0, Math.min(3, Math.floor(rec.hintsUnlocked)))
                : 0;
            const recManualHints =
              typeof rec.manualHintsUsed === "number" &&
              Number.isFinite(rec.manualHintsUsed)
                ? Math.max(0, Math.min(3, Math.floor(rec.manualHintsUsed)))
                : 0;
            dailyState[k] = {
              status: recStatus,
              guesses: recGuesses,
              hintsUnlocked: recHints,
              manualHintsUsed: recManualHints,
            };
          }
        }
        const streak =
          typeof parsed.streak === "number" &&
          Number.isFinite(parsed.streak) &&
          parsed.streak >= 0
            ? Math.floor(parsed.streak)
            : 0;
        const bestScore =
          typeof parsed.bestScore === "number" &&
          Number.isFinite(parsed.bestScore) &&
          parsed.bestScore >= 0
            ? parsed.bestScore
            : 0;
        const lastDailyWon =
          typeof parsed.lastDailyWon === "string" ? parsed.lastDailyWon : null;
        return { streak, lastDailyWon, bestScore, dailyState };
      }
    );

    let mode = "daily";
    let activeDailyKey = getTodayKey();
    let circuit = F1_CIRCUITS[0];
    let rotation = 0;
    let guesses = [];
    let hintsUnlocked = 0;
    let manualHintsUsed = 0;
    let status = "playing"; // "playing" | "won" | "lost"
    let highlightedIdx = 0;
    let unlimitedDeck = [];
    let unlimitedCursor = 0;

    function updateStatsUI() {
      const today = activeDailyKey;
      elStatStreak.textContent = `${store.streak} day${store.streak === 1 ? "" : "s"}`;
      elStatBest.textContent = `${store.bestScore.toLocaleString()} pts`;
      const todayRec = store.dailyState[today];
      if (!todayRec) {
        elStatDaily.textContent = "Unplayed";
      } else if (todayRec.status === "won") {
        elStatDaily.textContent = `Solved (${todayRec.guesses.length}/${MAX_GUESSES})`;
      } else if (todayRec.status === "playing") {
        elStatDaily.textContent = "In Progress";
      } else {
        elStatDaily.textContent = "Missed";
      }
    }

    function applyTrackSVG(isRevealed) {
      elTrackHalo.setAttribute("d", circuit.path);
      elTrackPath.setAttribute("d", circuit.path);
      elSfLine.setAttribute("x1", String(circuit.sf.x1));
      elSfLine.setAttribute("y1", String(circuit.sf.y1));
      elSfLine.setAttribute("x2", String(circuit.sf.x2));
      elSfLine.setAttribute("y2", String(circuit.sf.y2));

      const angle = isRevealed ? 0 : rotation;
      if (!isRevealed) {
        elTrackGroup.style.transition = "none";
        elTrackGroup.style.transform = `rotate(${angle}deg)`;
        void elTrackGroup.getBoundingClientRect();
        elTrackGroup.style.transition = "";
      } else {
        elTrackGroup.style.transform = `rotate(${angle}deg)`;
      }

      if (isRevealed) {
        elRotBadge.textContent = "Aligned · 0° North-Up";
        elRotBadge.classList.add("is-aligned");
      } else if (rotation === 0) {
        elRotBadge.textContent = "Rotated 0°";
        elRotBadge.classList.remove("is-aligned");
      } else {
        elRotBadge.textContent = `Rotated ${rotation}°`;
        elRotBadge.classList.remove("is-aligned");
      }
    }

    function renderGuesses() {
      elGuesses.innerHTML = "";
      for (let i = 0; i < MAX_GUESSES; i++) {
        const slot = document.createElement("div");
        slot.className = "f1-guess-slot";
        const g = guesses[i];
        if (!g) {
          slot.textContent = `Guess ${i + 1} of ${MAX_GUESSES} — empty`;
        } else {
          const isMatch = g.id === circuit.id;
          slot.classList.add(isMatch ? "is-correct" : "is-wrong");
          const left = document.createElement("span");
          left.textContent = `${i + 1}. ${g.name}`;
          const right = document.createElement("span");
          right.textContent = isMatch ? "MATCH ✓" : "MISS ✕";
          slot.appendChild(left);
          slot.appendChild(right);
        }
        elGuesses.appendChild(slot);
      }
    }

    function renderHints() {
      const hintData = [
        {
          label: "Hint 1 · Location",
          text: `${circuit.city}, ${circuit.country}`,
        },
        {
          label: "Hint 2 · Spec",
          text: `${circuit.lengthKm.toFixed(3)} km · ${circuit.corners} corners`,
        },
        {
          label: "Hint 3 · Heritage",
          text: `Signature: ${circuit.signatureCorner} · F1 Debut: ${circuit.debutYear}`,
        },
      ];

      elHintList.innerHTML = "";
      hintData.forEach((h, idx) => {
        const li = document.createElement("li");
        const unlocked = status !== "playing" || idx < hintsUnlocked;
        li.className = `f1-hint-item${unlocked ? " is-unlocked" : ""}`;
        if (unlocked) {
          const strong = document.createElement("strong");
          strong.textContent = h.label;
          li.appendChild(strong);
          li.appendChild(document.createTextNode(h.text));
        } else {
          li.textContent = `${h.label} — locked`;
        }
        elHintList.appendChild(li);
      });

      elHintBtn.disabled = status !== "playing" || hintsUnlocked >= 3;
    }

    function renderResult() {
      if (status === "playing") {
        elResultCard.hidden = true;
        elSearchInput.disabled = false;
        elNextBtn.hidden = mode === "daily";
        return;
      }

      elResultCard.hidden = false;
      elResultCard.classList.toggle("is-win", status === "won");
      elResultCard.classList.toggle("is-loss", status === "lost");
      elSearchInput.disabled = true;
      elDropdown.hidden = true;

      if (status === "won") {
        const pts = computeScore();
        elResultTitle.textContent = `Checkered Flag — ${circuit.name}`;
        elResultMeta.textContent = `Solved in ${guesses.length}/${MAX_GUESSES} · +${pts} pts · ${circuit.city}, ${circuit.country} · ${circuit.lengthKm.toFixed(3)} km (${circuit.corners} corners) · ${circuit.signatureCorner}`;
      } else {
        elResultTitle.textContent = `Out of Laps — ${circuit.name}`;
        elResultMeta.textContent = `${circuit.city}, ${circuit.country} · ${circuit.lengthKm.toFixed(3)} km (${circuit.corners} corners) · Signature: ${circuit.signatureCorner} · Debut ${circuit.debutYear}`;
      }

      elNextBtn.hidden = false;
      elNextBtn.textContent =
        mode === "daily" ? "Play Unlimited →" : "Next Circuit →";
    }

    function computeScore() {
      if (status !== "won") return 0;
      const base =
        guesses.length === 1 ? 1000 : guesses.length === 2 ? 700 : 400;
      return Math.max(100, base - manualHintsUsed * 100);
    }

    function normalizeSearchText(str) {
      return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    }

    function getFilteredCircuits(query) {
      const q = normalizeSearchText(query).trim();
      if (!q) return F1_CIRCUITS;
      return F1_CIRCUITS.filter((c) => {
        if (normalizeSearchText(c.name).includes(q)) return true;
        if (normalizeSearchText(c.country).includes(q)) return true;
        if (normalizeSearchText(c.city).includes(q)) return true;
        return c.aliases.some((a) => normalizeSearchText(a).includes(q));
      });
    }

    function findNextAvailableIndex(matches, usedIds, startIdx, step) {
      if (!matches.length) return -1;
      for (let i = 0; i < matches.length; i++) {
        const idx = (startIdx + i * step + matches.length) % matches.length;
        if (!usedIds.has(matches[idx].id)) return idx;
      }
      return -1;
    }

    function renderDropdown() {
      if (status !== "playing") {
        elDropdown.hidden = true;
        return;
      }
      const matches = getFilteredCircuits(elSearchInput.value);
      const usedIds = new Set(guesses.map((g) => g.id));
      elDropdown.innerHTML = "";

      if (!matches.length) {
        const li = document.createElement("li");
        li.className = "f1-option is-used";
        li.textContent = "No matching circuit in the 20-track calendar.";
        elDropdown.appendChild(li);
        elDropdown.hidden = false;
        return;
      }

      if (
        highlightedIdx < 0 ||
        highlightedIdx >= matches.length ||
        usedIds.has(matches[highlightedIdx].id)
      ) {
        highlightedIdx = findNextAvailableIndex(matches, usedIds, 0, 1);
      }

      matches.forEach((c, idx) => {
        const li = document.createElement("li");
        const isUsed = usedIds.has(c.id);
        li.className = `f1-option${isUsed ? " is-used" : ""}${
          idx === highlightedIdx && !isUsed ? " is-highlighted" : ""
        }`;
        li.setAttribute("role", "option");

        const nameSpan = document.createElement("span");
        nameSpan.textContent = c.name;
        const countrySpan = document.createElement("span");
        countrySpan.className = "f1-option-country";
        countrySpan.textContent = c.country;

        li.appendChild(nameSpan);
        li.appendChild(countrySpan);

        if (!isUsed) {
          li.addEventListener("mousedown", (e) => {
            e.preventDefault();
          });
          li.addEventListener("click", () => {
            submitGuess(c);
          });
        }
        elDropdown.appendChild(li);
      });

      elDropdown.hidden = false;
      const highlightedEl = elDropdown.querySelector(".f1-option.is-highlighted");
      if (highlightedEl && typeof highlightedEl.scrollIntoView === "function") {
        highlightedEl.scrollIntoView({ block: "nearest" });
      }
    }

    function saveDailyProgress() {
      if (mode !== "daily") return;
      const today = activeDailyKey;
      store.dailyState[today] = {
        status,
        guesses: guesses.map((g) => g.id),
        hintsUnlocked,
        manualHintsUsed,
      };
      if (status === "won") {
        const pts = computeScore();
        if (pts > store.bestScore) store.bestScore = pts;
        if (store.lastDailyWon !== today) {
          store.streak =
            store.lastDailyWon === getYesterdayKey(today) ? store.streak + 1 : 1;
          store.lastDailyWon = today;
        }
      }
      writeStore(STORAGE_KEY, store);
    }

    function submitGuess(choice) {
      if (status !== "playing") return;
      if (guesses.some((g) => g.id === choice.id)) return;

      guesses.push(choice);
      elSearchInput.value = "";
      elDropdown.hidden = true;

      if (choice.id === circuit.id) {
        status = "won";
        const pts = computeScore();
        if (pts > store.bestScore) {
          store.bestScore = pts;
          writeStore(STORAGE_KEY, store);
        }
        saveDailyProgress();
        applyTrackSVG(true);
      } else {
        if (guesses.length >= MAX_GUESSES) {
          status = "lost";
          saveDailyProgress();
          applyTrackSVG(true);
        } else {
          hintsUnlocked = Math.min(3, Math.max(hintsUnlocked, guesses.length));
          saveDailyProgress();
        }
      }

      renderGuesses();
      renderHints();
      renderResult();
      updateStatsUI();
    }

    function loadDaily() {
      mode = "daily";
      elModeDaily.classList.add("is-active");
      elModeUnlimited.classList.remove("is-active");

      activeDailyKey = getTodayKey();
      const today = activeDailyKey;
      const rng = mulberry32(hashString(`f1-silhouette-${today}`));
      const idx = Math.floor(rng() * F1_CIRCUITS.length);
      const rotIdx = Math.floor(rng() * ROTATION_STEPS.length);

      circuit = F1_CIRCUITS[idx];
      rotation = ROTATION_STEPS[rotIdx];
      elRoundTag.textContent = `Daily Circuit · ${today}`;

      const saved = store.dailyState[today];
      if (saved) {
        guesses = saved.guesses
          .map((id) => F1_CIRCUITS.find((c) => c.id === id))
          .filter(Boolean);
        hintsUnlocked = saved.hintsUnlocked || 0;
        manualHintsUsed = saved.manualHintsUsed || 0;
        status = saved.status || "playing";
      } else {
        guesses = [];
        hintsUnlocked = 0;
        manualHintsUsed = 0;
        status = "playing";
      }

      elSearchInput.value = "";
      elDropdown.hidden = true;
      applyTrackSVG(status !== "playing");
      renderGuesses();
      renderHints();
      renderResult();
      updateStatsUI();
    }

    function loadNextUnlimited() {
      mode = "unlimited";
      elModeDaily.classList.remove("is-active");
      elModeUnlimited.classList.add("is-active");

      if (!unlimitedDeck.length || unlimitedCursor >= unlimitedDeck.length) {
        const rng = mulberry32(
          (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0
        );
        unlimitedDeck = shuffleWithRng(F1_CIRCUITS, rng);
        unlimitedCursor = 0;
      }

      circuit = unlimitedDeck[unlimitedCursor++];
      rotation =
        ROTATION_STEPS[Math.floor(Math.random() * ROTATION_STEPS.length)];
      guesses = [];
      hintsUnlocked = 0;
      manualHintsUsed = 0;
      status = "playing";
      elRoundTag.textContent = `Unlimited · Track ${unlimitedCursor} of ${F1_CIRCUITS.length}`;

      elSearchInput.value = "";
      elDropdown.hidden = true;
      applyTrackSVG(false);
      renderGuesses();
      renderHints();
      renderResult();
      updateStatsUI();
    }

    elSearchInput.addEventListener("focus", () => {
      highlightedIdx = 0;
      renderDropdown();
    });

    elSearchInput.addEventListener("input", () => {
      highlightedIdx = 0;
      renderDropdown();
    });

    elSearchInput.addEventListener("keydown", (e) => {
      if (status !== "playing") return;
      const matches = getFilteredCircuits(elSearchInput.value);
      const usedIds = new Set(guesses.map((g) => g.id));
      const available = matches.filter((c) => !usedIds.has(c.id));

      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (available.length) {
          const start =
            highlightedIdx < 0 ? 0 : (highlightedIdx + 1) % matches.length;
          highlightedIdx = findNextAvailableIndex(matches, usedIds, start, 1);
          renderDropdown();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (available.length) {
          const start =
            highlightedIdx < 0
              ? matches.length - 1
              : (highlightedIdx - 1 + matches.length) % matches.length;
          highlightedIdx = findNextAvailableIndex(matches, usedIds, start, -1);
          renderDropdown();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const pick =
          matches[highlightedIdx] && !usedIds.has(matches[highlightedIdx].id)
            ? matches[highlightedIdx]
            : available[0];
        if (pick) submitGuess(pick);
      } else if (e.key === "Escape") {
        elDropdown.hidden = true;
      }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".f1-search-wrap")) {
        elDropdown.hidden = true;
      }
    });

    elHintBtn.addEventListener("click", () => {
      if (status !== "playing" || hintsUnlocked >= 3) return;
      hintsUnlocked += 1;
      manualHintsUsed += 1;
      saveDailyProgress();
      renderHints();
    });

    elModeDaily.addEventListener("click", loadDaily);
    elModeUnlimited.addEventListener("click", loadNextUnlimited);
    elNextBtn.addEventListener("click", loadNextUnlimited);

    loadDaily();
  }

  /* =========================================================================
     BOOTSTRAP
     ========================================================================= */

  document.addEventListener("DOMContentLoaded", () => {
    initTabs();
    initSfMapTap();
    initF1Game();
  });
})();
