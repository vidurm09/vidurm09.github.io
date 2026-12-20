/* Shared live Weather (Open-Meteo), SF Outlook (Rain/UV/Sunset), Pierce St Muni, and Dateline logic */

const VIDUR_CONFIG = {
  transitApiBase: "https://transit.vidur.us",
  locations: {
    sf: { name: "San Francisco (Pac Heights)", lat: 37.7852, lon: -122.4357 },
    mtv: { name: "Mountain View", lat: 37.3861, lon: -122.0839 }
  },
  // Verified SFMTA stop IDs near 1626 Pierce St, San Francisco (priority: 38R -> 38 -> 22 -> 24 -> 1)
  defaultStops: [
    { id: "17954", line: "38R", group: "38", direction: "Inbound", cardinal: "East", shortDir: "→ E", intersection: "Geary Blvd & Fillmore St", destination: "Salesforce Transit Center", sampleMins: [4, 10] },
    { id: "14295", line: "38R", group: "38", direction: "Outbound", cardinal: "West", shortDir: "← W", intersection: "Geary Blvd & Fillmore St", destination: "Lands End / 48th Ave", sampleMins: [7, 15] },
    { id: "14761", line: "38", group: "38", direction: "Inbound", cardinal: "East", shortDir: "→ E", intersection: "Geary Blvd & Scott St", destination: "Salesforce Transit Center", sampleMins: [8, 19] },
    { id: "14760", line: "38", group: "38", direction: "Outbound", cardinal: "West", shortDir: "← W", intersection: "Geary Blvd & Scott St", destination: "Fort Miley / 48th Ave", sampleMins: [5, 16] },
    { id: "14640", line: "22", group: "22", direction: "Inbound", cardinal: "North", shortDir: "↑ N", intersection: "Fillmore St & Sutter St", destination: "Marina / Fillmore", sampleMins: [2, 11] },
    { id: "14641", line: "22", group: "22", direction: "Outbound", cardinal: "South", shortDir: "↓ S", intersection: "Fillmore St & Sutter St", destination: "Mission Bay / 3rd & 20th", sampleMins: [5, 13] },
    { id: "14434", line: "24", group: "24", direction: "Inbound", cardinal: "North", shortDir: "↑ N", intersection: "Divisadero St & Sutter St", destination: "Jackson & Fillmore", sampleMins: [3, 14] },
    { id: "14435", line: "24", group: "24", direction: "Outbound", cardinal: "South", shortDir: "↓ S", intersection: "Divisadero St & Sutter St", destination: "Bayview / 3rd & Palou", sampleMins: [6, 18] },
    { id: "13885", line: "1", group: "1", direction: "Inbound", cardinal: "East", shortDir: "→ E", intersection: "California St & Pierce St", destination: "Drumm & Clay (Downtown)", sampleMins: [4, 12] },
    { id: "13884", line: "1", group: "1", direction: "Outbound", cardinal: "West", shortDir: "← W", intersection: "California St & Pierce St", destination: "Geary & 33rd Ave", sampleMins: [9, 17] }
  ]
};

const LINE_PRIORITY = { "38R": 0, "38": 1, "22": 2, "24": 3, "1": 4 };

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
  // Open-Meteo returns local wall-clock ISO like "2026-12-19T16:53"
  const match = String(isoLocal).match(/T(\d{2}):(\d{2})/);
  if (!match) return "--";
  const h24 = parseInt(match[1], 10);
  const mins = match[2];
  const h12 = h24 % 12 || 12;
  const suffix = h24 >= 12 ? "p" : "a";
  return `${h12}:${mins}${suffix}`;
}

function setGazetteDateline() {
  const el = document.getElementById("gazette-date");
  if (!el) return;
  const now = new Date();
  const formatted = now.toLocaleDateString("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric"
  });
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
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`);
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
}

function hydrateOutlookEar(sf, isLive) {
  const statusEl = document.getElementById("ear-outlook-status");
  const rainEl = document.getElementById("ear-outlook-rain");
  const uvSunEl = document.getElementById("ear-outlook-uvsun");
  if (!rainEl && !uvSunEl) return;

  if (statusEl) statusEl.textContent = isLive ? "LIVE" : "OFFLINE";
  if (rainEl) rainEl.textContent = `${sf.precipProb}% · ${sf.precipIntensity}`;
  if (uvSunEl) uvSunEl.textContent = `UV ${sf.uvNow} · ${sf.sunset}`;
}

async function hydrateWeatherEar() {
  const sfEl = document.getElementById("ear-sf-temp");
  const mtvEl = document.getElementById("ear-mtv-temp");
  const statusEl = document.getElementById("ear-weather-status");
  if (!sfEl && !mtvEl && !document.getElementById("ear-outlook-rain")) return null;

  try {
    const [sf, mtv] = await Promise.all([
      fetchCityWeather(VIDUR_CONFIG.locations.sf),
      fetchCityWeather(VIDUR_CONFIG.locations.mtv)
    ]);
    if (sfEl) sfEl.textContent = `${sf.temp}°F`;
    if (mtvEl) mtvEl.textContent = `${mtv.temp}°F`;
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

function findNextArrivalForStop(items, stopId, preferredLine) {
  const atStop = items.filter((i) => String(i.id) === String(stopId));
  if (!atStop.length) return "--";
  const match = (preferredLine && atStop.find((i) => i.line === preferredLine)) || atStop[0];
  return match && match.mins && match.mins.length ? `${match.mins[0]}m` : "--";
}

async function fetchTransitArrivals(stopIds) {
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
        .slice(0, 2);
      return {
        id: String(item.stopId),
        line: item.busLine || (meta ? meta.line : "MUNI"),
        group: meta ? meta.group : String(item.busLine || "").replace(/\D/g, ""),
        direction: meta ? meta.direction : "Live",
        cardinal: meta ? meta.cardinal : "Live",
        shortDir: meta ? meta.shortDir : "Live",
        intersection: item.stopPointName || (meta ? meta.intersection : `Stop #${item.stopId}`),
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
        shortDir: s.shortDir,
        intersection: s.intersection,
        destination: s.destination,
        mins: s.sampleMins
      }));
    return { live: false, items: sortTransitItems(fallback) };
  }
}

function hydrateMuniEar(result) {
  const statusEl = document.getElementById("ear-muni-status");
  const row1 = document.getElementById("ear-muni-row1");
  const row2 = document.getElementById("ear-muni-row2");
  if (!row1 || !row2) return;

  if (statusEl) statusEl.textContent = result.live ? "LIVE" : "PREVIEW";

  // Geary & Fillmore (prefers 38R, falls back to 38 late at night)
  const eFillmore = findNextArrivalForStop(result.items, "17954", "38R");
  const wFillmore = findNextArrivalForStop(result.items, "14295", "38R");
  // Geary & Scott (38 local)
  const eScott = findNextArrivalForStop(result.items, "14761", "38");
  const wScott = findNextArrivalForStop(result.items, "14760", "38");

  row1.textContent = `→E ${eFillmore} · ←W ${wFillmore}`;
  row2.textContent = `→E ${eScott} · ←W ${wScott}`;
}

function renderSparklineSvg(temps, strokeColor) {
  if (!temps || temps.length < 2) return "";
  const min = Math.min(...temps) - 2;
  const max = Math.max(...temps) + 2;
  const span = Math.max(1, max - min);
  const w = 280;
  const h = 42;
  const points = temps
    .map((t, i) => {
      const x = Math.round((i / (temps.length - 1)) * (w - 12) + 6);
      const y = Math.round(h - 6 - ((t - min) / span) * (h - 14));
      return `${x},${y}`;
    })
    .join(" ");

  return `
    <svg viewBox="0 0 ${w} 56" width="100%" height="56" role="img" aria-label="Hourly temperature trend">
      <polyline fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${points}" />
      <g font-family="monospace" font-size="11" fill="#656056">
        <text x="4" y="54">8a</text>
        <text x="90" y="54">12p</text>
        <text x="178" y="54">4p</text>
        <text x="252" y="54">8p</text>
      </g>
    </svg>
  `;
}

document.addEventListener("DOMContentLoaded", () => {
  setGazetteDateline();
});
