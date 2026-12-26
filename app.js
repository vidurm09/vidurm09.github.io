/* Shared live Weather (Open-Meteo), SF Outlook (Rain/UV/Sunset), Pierce St Muni, and Dateline logic */

const VIDUR_CONFIG = {
  transitApiBase: "https://transit.vidur.us",
  locations: {
    sf: { name: "San Francisco (Pac Heights)", lat: 37.7852, lon: -122.4357 },
    mtv: { name: "Mountain View", lat: 37.3861, lon: -122.0839 }
  },
  // Verified SFMTA stop IDs near 1626 Pierce St, San Francisco (priority: 38R -> 38 -> 22 -> 24 -> 1)
  defaultStops: [
    { id: "17954", line: "38R", group: "38", direction: "Inbound", cardinal: "East", arrow: "→", shortDir: "→ E", intersection: "Geary & Fillmore", destination: "Salesforce Transit Center", sampleMins: [4, 10] },
    { id: "14295", line: "38R", group: "38", direction: "Outbound", cardinal: "West", arrow: "←", shortDir: "← W", intersection: "Geary & Fillmore", destination: "Lands End / 48th Ave", sampleMins: [7, 15] },
    { id: "14761", line: "38", group: "38", direction: "Inbound", cardinal: "East", arrow: "→", shortDir: "→ E", intersection: "Geary & Scott", destination: "Salesforce Transit Center", sampleMins: [8, 19] },
    { id: "14760", line: "38", group: "38", direction: "Outbound", cardinal: "West", arrow: "←", shortDir: "← W", intersection: "Geary & Scott", destination: "Fort Miley / 48th Ave", sampleMins: [5, 16] },
    { id: "14640", line: "22", group: "22", direction: "Inbound", cardinal: "North", arrow: "↑", shortDir: "↑ N", intersection: "Fillmore & Sutter", destination: "Marina / Fillmore", sampleMins: [2, 11] },
    { id: "14641", line: "22", group: "22", direction: "Outbound", cardinal: "South", arrow: "↓", shortDir: "↓ S", intersection: "Fillmore & Sutter", destination: "Mission Bay / 3rd & 20th", sampleMins: [5, 13] },
    { id: "14434", line: "24", group: "24", direction: "Inbound", cardinal: "North", arrow: "↑", shortDir: "↑ N", intersection: "Divisadero & Sutter", destination: "Jackson & Fillmore", sampleMins: [3, 14] },
    { id: "14435", line: "24", group: "24", direction: "Outbound", cardinal: "South", arrow: "↓", shortDir: "↓ S", intersection: "Divisadero & Sutter", destination: "Bayview / 3rd & Palou", sampleMins: [6, 18] },
    { id: "13885", line: "1", group: "1", direction: "Inbound", cardinal: "East", arrow: "→", shortDir: "→ E", intersection: "California & Pierce", destination: "Drumm & Clay (Downtown)", sampleMins: [4, 12] },
    { id: "13884", line: "1", group: "1", direction: "Outbound", cardinal: "West", arrow: "←", shortDir: "← W", intersection: "California & Pierce", destination: "Geary & 33rd Ave", sampleMins: [9, 17] }
  ]
};

const LINE_PRIORITY = { "38R": 0, "38": 1, "22": 2, "24": 3, "1": 4 };

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpUrl(raw, fallback = "") {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch (_) {
    // Reject malformed or non-HTTP(S) URLs
  }
  return fallback;
}

function weatherCodeLabel(code) {
  if (code === 0) return "Clear";
  if (code <= 3) return "Partly Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 67) return "Rain";
  if (code >= 80 && code <= 82) return "Showers";
  if (code >= 95) return "Storm";
  return "Cloudy";
}

function precipIntensityLabel(mmPerHr, probPct) {
  if (mmPerHr >= 7.6) return "Heavy";
  if (mmPerHr >= 2.5) return "Mod";
  if (mmPerHr > 0.1) return "Light";
  if (probPct >= 50) return "Likely";
  return "Dry";
}

function formatSunsetShort(isoLocal) {
  if (!isoLocal) return "--";
  const match = String(isoLocal).match(/T(\d{2}):(\d{2})/);
  if (!match) return "--";
  const h24 = parseInt(match[1], 10);
  const mins = match[2];
  const h12 = h24 % 12 || 12;
  const suffix = h24 >= 12 ? "p" : "a";
  return `${h12}:${mins}${suffix}`;
}

function formatClockShort(date) {
  return date.toLocaleTimeString("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: "2-digit"
  }).replace(" AM", "a").replace(" PM", "p");
}

function setGazetteDateline() {
  const el = document.getElementById("gazette-date");
  if (!el) return;
  const now = new Date();
  const compact = typeof window !== "undefined" && window.innerWidth < 640;
  const formatted = now.toLocaleDateString("en-US", compact
    ? { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric" }
    : { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", year: "numeric" }
  );
  el.textContent = formatted.toUpperCase();
}

async function fetchCityWeather(loc) {
  const params = new URLSearchParams({
    latitude: String(loc.lat),
    longitude: String(loc.lon),
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,precipitation,uv_index",
    hourly: "temperature_2m,precipitation_probability",
    daily: "temperature_2m_max,temperature_2m_min,sunset,uv_index_max,precipitation_probability_max",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    timezone: "America/Los_Angeles",
    forecast_days: "1"
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`Weather HTTP ${res.status}`);
    const data = await res.json();
    const precipMm = Number(data.current.precipitation || 0);
    const precipProb = Math.round(
      (data.daily && data.daily.precipitation_probability_max && data.daily.precipitation_probability_max[0]) || 0
    );
    const uvNow = Math.round(Number(data.current.uv_index || 0));
    const uvMax = Math.round(
      (data.daily && data.daily.uv_index_max && data.daily.uv_index_max[0]) || uvNow
    );
    const sunset = formatSunsetShort(data.daily && data.daily.sunset && data.daily.sunset[0]);

    return {
      temp: Math.round(data.current.temperature_2m),
      feelsLike: Math.round(data.current.apparent_temperature),
      wind: Math.round(data.current.wind_speed_10m),
      condition: weatherCodeLabel(data.current.weather_code),
      high: Math.round(data.daily.temperature_2m_max[0]),
      low: Math.round(data.daily.temperature_2m_min[0]),
      precipProb,
      precipMm,
      precipIntensity: precipIntensityLabel(precipMm, precipProb),
      uvNow,
      uvMax,
      sunset,
      hourlyTemps: (data.hourly.temperature_2m || []).slice(8, 21).map((v) => Math.round(v))
    };
  } finally {
    clearTimeout(timer);
  }
}

function hydrateOutlookEar(sf, isLive) {
  const statusEl = document.getElementById("ear-outlook-status");
  const rainEl = document.getElementById("ear-outlook-rain");
  const uvEl = document.getElementById("ear-outlook-uv");
  const sunsetEl = document.getElementById("ear-outlook-sunset");
  if (!rainEl && !uvEl && !sunsetEl) return;

  if (statusEl) statusEl.textContent = isLive ? "LIVE" : "OFFLINE";
  if (rainEl) rainEl.textContent = `${sf.precipProb}% ${sf.precipIntensity}`;
  if (uvEl) uvEl.textContent = `${sf.uvNow} (max ${sf.uvMax})`;
  if (sunsetEl) sunsetEl.textContent = sf.sunset;
}

async function hydrateWeatherEar() {
  const sfEl = document.getElementById("ear-sf-temp");
  const mtvEl = document.getElementById("ear-mtv-temp");
  const hiloEl = document.getElementById("ear-sf-hilo");
  const statusEl = document.getElementById("ear-weather-status");
  if (!sfEl && !mtvEl && !document.getElementById("ear-outlook-rain")) return null;

  try {
    const [sf, mtv] = await Promise.all([
      fetchCityWeather(VIDUR_CONFIG.locations.sf),
      fetchCityWeather(VIDUR_CONFIG.locations.mtv)
    ]);
    if (sfEl) sfEl.textContent = `${sf.temp}°F`;
    if (mtvEl) mtvEl.textContent = `${mtv.temp}°F`;
    if (hiloEl) hiloEl.textContent = `${sf.high}° / ${sf.low}°`;
    if (statusEl) statusEl.textContent = "LIVE";
    hydrateOutlookEar(sf, true);
    return { sf, mtv };
  } catch (err) {
    const fallbackSf = {
      temp: 58, feelsLike: 56, wind: 11, condition: "Offline Preview",
      high: 61, low: 50, precipProb: 10, precipMm: 0, precipIntensity: "Dry",
      uvNow: 3, uvMax: 4, sunset: "4:53p",
      hourlyTemps: [52, 54, 56, 58, 60, 61, 60, 59, 58, 56, 54, 52, 51]
    };
    if (sfEl && sfEl.textContent === "--°F") sfEl.textContent = `${fallbackSf.temp}°F`;
    if (mtvEl && mtvEl.textContent === "--°F") mtvEl.textContent = "67°F";
    if (hiloEl && hiloEl.textContent === "-- / --") hiloEl.textContent = `${fallbackSf.high}° / ${fallbackSf.low}°`;
    if (statusEl) statusEl.textContent = "OFFLINE";
    hydrateOutlookEar(fallbackSf, false);
    return null;
  }
}

function sortTransitItems(items) {
  return [...items].sort((a, b) => {
    const pa = Object.prototype.hasOwnProperty.call(LINE_PRIORITY, a.line) ? LINE_PRIORITY[a.line] : 99;
    const pb = Object.prototype.hasOwnProperty.call(LINE_PRIORITY, b.line) ? LINE_PRIORITY[b.line] : 99;
    if (pa !== pb) return pa - pb;
    if (a.direction !== b.direction) return a.direction === "Inbound" ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });
}

function findArrivalForStop(items, stopId, preferredLine) {
  const atStop = items.filter((i) => String(i.id) === String(stopId));
  if (!atStop.length) return { first: "—", next: null, empty: true };
  const match = (preferredLine && atStop.find((i) => i.line === preferredLine)) || atStop[0];
  if (!match || !match.mins || !match.mins.length) return { first: "—", next: null, empty: true };
  return {
    first: `${match.mins[0]}m`,
    next: match.mins.length > 1 ? `${match.mins[1]}m` : null,
    empty: false
  };
}

function findNextArrivalForStop(items, stopId, preferredLine) {
  return findArrivalForStop(items, stopId, preferredLine).first;
}

async function fetchTransitArrivals(stopIds) {
  if (Array.isArray(stopIds) && stopIds.length === 0) {
    return { live: true, items: [] };
  }
  const query = stopIds && stopIds.length ? `?stops=${encodeURIComponent(stopIds.join(","))}` : "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(`${VIDUR_CONFIG.transitApiBase}/updateData${query}`, {
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`Transit HTTP ${res.status}`);
    const payload = await res.json();
    const now = Date.now();
    const normalized = payload.map((item) => {
      const meta = VIDUR_CONFIG.defaultStops.find((s) => s.id === String(item.stopId));
      const mins = (item.estimatedArrivalTimes || [])
        .map((ts) => Math.max(0, Math.round((new Date(ts).getTime() - now) / 60000)))
        .filter(Number.isFinite)
        .slice(0, 2);
      return {
        id: String(item.stopId),
        line: item.busLine || (meta ? meta.line : "MUNI"),
        group: meta ? meta.group : String(item.busLine || "").replace(/\D/g, ""),
        direction: meta ? meta.direction : "Live",
        cardinal: meta ? meta.cardinal : "Live",
        arrow: meta ? meta.arrow : "•",
        shortDir: meta ? meta.shortDir : "Live",
        intersection: meta ? meta.intersection : (item.stopPointName || `Stop #${item.stopId}`),
        destination: item.destinationName || (meta ? meta.destination : "SF Muni"),
        mins: mins.length ? mins : [0]
      };
    });
    return { live: true, items: sortTransitItems(normalized) };
  } catch (err) {
    clearTimeout(timer);
    const activeSet = new Set((stopIds || VIDUR_CONFIG.defaultStops.map((s) => s.id)).map(String));
    const fallback = VIDUR_CONFIG.defaultStops
      .filter((s) => activeSet.has(s.id))
      .map((s) => ({
        id: s.id,
        line: s.line,
        group: s.group,
        direction: s.direction,
        cardinal: s.cardinal,
        arrow: s.arrow,
        shortDir: s.shortDir,
        intersection: s.intersection,
        destination: s.destination,
        mins: s.sampleMins
      }));
    return { live: false, items: sortTransitItems(fallback) };
  }
}

function renderSparklineSvg(temps, strokeColor, sharedRange) {
  if (!temps || temps.length < 2) return "";
  const min = sharedRange ? sharedRange.min : Math.min(...temps) - 2;
  const max = sharedRange ? sharedRange.max : Math.max(...temps) + 2;
  const span = Math.max(1, max - min);
  const w = 280;
  const topPad = 16;
  const bottomY = 50;
  const plotH = bottomY - topPad;

  const coords = temps.map((t, i) => ({
    t,
    x: Math.round((i / (temps.length - 1)) * (w - 16) + 8),
    y: Math.round(bottomY - ((t - min) / span) * plotH)
  }));

  const points = coords.map((c) => `${c.x},${c.y}`).join(" ");
  const start = coords[0];
  const end = coords[coords.length - 1];
  const peak = coords.reduce((best, cur) => (cur.t > best.t ? cur : best), coords[0]);

  const showPeakLabel = peak !== start && peak !== end;

  return `
    <svg viewBox="0 0 ${w} 68" width="100%" height="68" role="img" aria-label="Hourly temperature trend from ${start.t} to ${end.t} degrees">
      <line x1="8" y1="${bottomY}" x2="${w - 8}" y2="${bottomY}" stroke="#e2dccd" stroke-width="1" />
      <polyline fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${points}" />
      <circle cx="${peak.x}" cy="${peak.y}" r="2.5" fill="${strokeColor}" />
      <g font-family="monospace" font-size="10.5" fill="#171717" font-weight="700">
        <text x="${start.x}" y="${Math.max(11, start.y - 5)}" text-anchor="start">${start.t}°</text>
        ${showPeakLabel ? `<text x="${peak.x}" y="${Math.max(11, peak.y - 5)}" text-anchor="middle">${peak.t}°</text>` : ""}
        <text x="${end.x}" y="${Math.max(11, end.y - 5)}" text-anchor="end">${end.t}°</text>
      </g>
      <g font-family="monospace" font-size="10.5" fill="#5c574e">
        <text x="8" y="64" text-anchor="start">8a</text>
        <text x="96" y="64" text-anchor="middle">12p</text>
        <text x="184" y="64" text-anchor="middle">4p</text>
        <text x="272" y="64" text-anchor="end">8p</text>
      </g>
    </svg>
  `;
}

document.addEventListener("DOMContentLoaded", () => {
  setGazetteDateline();
});

if ("serviceWorker" in navigator && window.location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
