/* Shared live Weather (Open-Meteo), Pierce St Muni (transit.vidur.us), and Dateline logic */

const VIDUR_CONFIG = {
  transitApiBase: "https://transit.vidur.us",
  locations: {
    sf: { name: "San Francisco (Pac Heights)", lat: 37.7852, lon: -122.4357 },
    mtv: { name: "Mountain View", lat: 37.3861, lon: -122.0839 }
  },
  // Verified SFMTA stop IDs near 1626 Pierce St, San Francisco (priority: 38R -> 38 -> 22 -> 24 -> 1)
  defaultStops: [
    { id: "17954", line: "38R", group: "38", direction: "Inbound", intersection: "Geary Blvd & Fillmore St", destination: "Salesforce Transit Center", sampleMins: [4, 10] },
    { id: "14295", line: "38R", group: "38", direction: "Outbound", intersection: "Geary Blvd & Fillmore St", destination: "Lands End / 48th Ave", sampleMins: [7, 15] },
    { id: "14761", line: "38", group: "38", direction: "Inbound", intersection: "Geary Blvd & Scott St", destination: "Salesforce Transit Center", sampleMins: [8, 19] },
    { id: "14760", line: "38", group: "38", direction: "Outbound", intersection: "Geary Blvd & Scott St", destination: "Fort Miley / 48th Ave", sampleMins: [5, 16] },
    { id: "14640", line: "22", group: "22", direction: "Inbound", intersection: "Fillmore St & Sutter St", destination: "Marina / Fillmore", sampleMins: [2, 11] },
    { id: "14641", line: "22", group: "22", direction: "Outbound", intersection: "Fillmore St & Sutter St", destination: "Mission Bay / 3rd & 20th", sampleMins: [5, 13] },
    { id: "14434", line: "24", group: "24", direction: "Inbound", intersection: "Divisadero St & Sutter St", destination: "Jackson & Fillmore", sampleMins: [3, 14] },
    { id: "14435", line: "24", group: "24", direction: "Outbound", intersection: "Divisadero St & Sutter St", destination: "Bayview / 3rd & Palou", sampleMins: [6, 18] },
    { id: "13885", line: "1", group: "1", direction: "Inbound", intersection: "California St & Pierce St", destination: "Drumm & Clay (Downtown)", sampleMins: [4, 12] },
    { id: "13884", line: "1", group: "1", direction: "Outbound", intersection: "California St & Pierce St", destination: "Geary & 33rd Ave", sampleMins: [9, 17] }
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
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
    hourly: "temperature_2m",
    daily: "temperature_2m_max,temperature_2m_min",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    timezone: "America/Los_Angeles",
    forecast_days: "1"
  });
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`);
  if (!res.ok) throw new Error(`Weather HTTP ${res.status}`);
  const data = await res.json();
  return {
    temp: Math.round(data.current.temperature_2m),
    feelsLike: Math.round(data.current.apparent_temperature),
    wind: Math.round(data.current.wind_speed_10m),
    condition: weatherCodeLabel(data.current.weather_code),
    high: Math.round(data.daily.temperature_2m_max[0]),
    low: Math.round(data.daily.temperature_2m_min[0]),
    hourlyTemps: (data.hourly.temperature_2m || []).slice(8, 21).map((v) => Math.round(v))
  };
}

async function hydrateWeatherEar() {
  const sfEl = document.getElementById("ear-sf-temp");
  const mtvEl = document.getElementById("ear-mtv-temp");
  const statusEl = document.getElementById("ear-weather-status");
  if (!sfEl && !mtvEl) return null;

  try {
    const [sf, mtv] = await Promise.all([
      fetchCityWeather(VIDUR_CONFIG.locations.sf),
      fetchCityWeather(VIDUR_CONFIG.locations.mtv)
    ]);
    if (sfEl) sfEl.textContent = `${sf.temp}°F`;
    if (mtvEl) mtvEl.textContent = `${mtv.temp}°F`;
    if (statusEl) statusEl.textContent = "LIVE";
    return { sf, mtv };
  } catch (err) {
    if (sfEl && sfEl.textContent === "--°F") sfEl.textContent = "58°F";
    if (mtvEl && mtvEl.textContent === "--°F") mtvEl.textContent = "67°F";
    if (statusEl) statusEl.textContent = "OFFLINE";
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

  // Geary & Fillmore (prefers 38R, falls back to 38 late at night when 38R stops running)
  const ibFillmore = findNextArrivalForStop(result.items, "17954", "38R");
  const obFillmore = findNextArrivalForStop(result.items, "14295", "38R");
  // Geary & Scott (38 local)
  const ibScott = findNextArrivalForStop(result.items, "14761", "38");
  const obScott = findNextArrivalForStop(result.items, "14760", "38");

  row1.textContent = `IB ${ibFillmore} · OB ${obFillmore}`;
  row2.textContent = `IB ${ibScott} · OB ${obScott}`;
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
