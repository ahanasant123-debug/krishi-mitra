/**
 * Krishi Mitra — Network API & Deterministic Synthetic Engine
 * Handles live satellite data pulls, reverse geocoding, mandi rate queries,
 * and zero-downtime offline PRNG simulation.
 */

import { isoLocal, addDays, clamp } from './calculations.js';
import { SOILS } from '../data/soils.js';

/* ---------------- Deterministic PRNG Fallback ---------------- */

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates an offline diurnal weather and soil profile using deterministic PRNG.
 * Explicitly tagged as simulated data.
 */
export function generateSyntheticWeather(lat, lon, seedDate = isoLocal()) {
  const seed = hashStr(lat.toFixed(3) + lon.toFixed(3) + seedDate);
  const rnd = mulberry32(seed);

  const times = [];
  const temp = [];
  const rh = [];
  const rain = [];
  const s1 = [];
  const s2 = [];
  const st = [];
  const et = [];
  const wind = [];
  const cloud = [];

  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() - 48);

  for (let i = 0; i < 14 * 24; i++) {
    const t = new Date(start.getTime() + i * 3600000);
    const h = t.getHours();
    // Diurnal sine wave peaking at 14:00 (2 PM)
    const d = Math.sin(((h - 8) / 24) * Math.PI * 2);
    const tv = 25 + d * 7 + (rnd() - 0.5) * 1.5;
    const rhv = clamp(72 - d * 20 + (rnd() - 0.5) * 9, 30, 97);

    times.push(isoLocal(t) + 'T' + String(h).padStart(2, '0') + ':00');
    temp.push(+tv.toFixed(1));
    rh.push(Math.round(rhv));
    rain.push(rnd() > 0.94 ? +(rnd() * 4).toFixed(1) : 0);
    s1.push(+(0.21 + (rnd() - 0.5) * 0.02).toFixed(3));
    s2.push(+(0.23 + (rnd() - 0.5) * 0.015).toFixed(3));
    st.push(+(tv - 3).toFixed(1));
    et.push(+clamp(0.06 + Math.max(0, d) * 0.22, 0, 0.4).toFixed(2));
    wind.push(Math.round(4 + rnd() * 12));
    cloud.push(Math.round(rnd() * 100));
  }

  const D = {
    time: [],
    weather_code: [],
    temperature_2m_max: [],
    temperature_2m_min: [],
    precipitation_sum: [],
    precipitation_probability_max: [],
    et0_fao_evapotranspiration: [],
    wind_speed_10m_max: [],
    uv_index_max: [],
    sunrise: [],
    sunset: []
  };

  for (let i = 0; i < 16; i++) {
    const date = addDays(isoLocal(start), i);
    const base = 27 + Math.sin(i / 3) * 3;
    const rr = rnd() > 0.72 ? +(rnd() * 12).toFixed(1) : 0;
    D.time.push(date);
    D.weather_code.push(rr > 6 ? 82 : rr > 0 ? 61 : 2);
    D.temperature_2m_max.push(+(base + 3 + rnd()).toFixed(1));
    D.temperature_2m_min.push(+(base - 8 + rnd()).toFixed(1));
    D.precipitation_sum.push(rr);
    D.precipitation_probability_max.push(Math.round(clamp(rr * 14 + rnd() * 20, 0, 90)));
    D.et0_fao_evapotranspiration.push(+(3.4 + rnd() * 1.8).toFixed(2));
    D.wind_speed_10m_max.push(Math.round(8 + rnd() * 14));
    D.uv_index_max.push(+(5 + rnd() * 3).toFixed(1));
    D.sunrise.push(date + 'T06:12');
    D.sunset.push(date + 'T17:48');
  }

  return {
    _synthetic: true,
    dataType: 'simulated',
    source: 'simulated',
    current: {
      temperature_2m: temp[48],
      relative_humidity_2m: rh[48],
      apparent_temperature: temp[48] + 1,
      precipitation: 0,
      weather_code: D.weather_code[2],
      wind_speed_10m: wind[48],
      wind_direction_10m: 140,
      cloud_cover: cloud[48]
    },
    hourly: {
      time: times,
      temperature_2m: temp,
      relative_humidity_2m: rh,
      precipitation: rain,
      soil_moisture_0_to_7cm: s1,
      soil_moisture_7_to_28cm: s2,
      soil_temperature_0_to_7cm: st,
      et0_fao_evapotranspiration: et,
      wind_speed_10m: wind,
      cloud_cover: cloud
    },
    daily: D
  };
}

/* ---------------- Weather API ---------------- */

export function buildWeatherURL(lat, lon) {
  return (
    'https://api.open-meteo.com/v1/forecast?latitude=' +
    lat +
    '&longitude=' +
    lon +
    '&hourly=temperature_2m,relative_humidity_2m,precipitation,soil_moisture_0_to_7cm,soil_moisture_7_to_28cm,soil_temperature_0_to_7cm,et0_fao_evapotranspiration,wind_speed_10m,cloud_cover' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,et0_fao_evapotranspiration,wind_speed_10m_max,uv_index_max,sunrise,sunset' +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,cloud_cover' +
    '&timezone=auto&past_days=2&forecast_days=14'
  );
}

export async function fetchWeather(lat, lon, timeoutMs = 12000) {
  const url = buildWeatherURL(lat, lon);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json.daily || !json.hourly) throw new Error('Malformed payload');
    json.dataType = 'live';
    json.source = 'live';
    json._synthetic = false;
    return json;
  } catch (err) {
    clearTimeout(timer);
    console.warn('[API] Weather request failed, using deterministic simulated fallback:', err);
    return generateSyntheticWeather(lat, lon);
  }
}

/* ---------------- Geocoding ---------------- */

export async function reverseGeocode(lat, lon, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const parts = [j.city || j.locality || j.village, j.principalSubdivision].filter(Boolean);
    return parts.join(', ') || 'Your field';
  } catch (err) {
    clearTimeout(timer);
    return 'Your field';
  }
}

export async function searchPlaces(query, timeoutMs = 5000) {
  if (!query || query.trim().length < 2) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
      query.trim()
    )}&count=6&language=en&format=json`;
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const j = await res.json();
    return j.results || [];
  } catch (err) {
    clearTimeout(timer);
    return [];
  }
}

/* ---------------- Real-Time Soil Moisture, ET & SoilGrids APIs ---------------- */

export function buildSoilTelemetryURL(lat, lon) {
  return (
    'https://api.open-meteo.com/v1/forecast?latitude=' +
    lat +
    '&longitude=' +
    lon +
    '&hourly=soil_temperature_0cm,soil_moisture_0_to_1cm,soil_moisture_3_to_9cm,evapotranspiration&timezone=auto'
  );
}

export function buildSoilGridsURL(lat, lon) {
  return (
    `https://rest.isric.org/soilgrids/v2.0/properties/query?lon=${lon}&lat=${lat}` +
    '&property=clay&property=sand&property=silt&property=phh2o&property=soc&depth=0-5cm&value=mean'
  );
}

/**
 * Classifies USDA soil texture from clay, sand, and silt percentages.
 */
export function classifySoilTexture(clayPct, sandPct, siltPct) {
  const clay = Number(clayPct) || 0;
  const sand = Number(sandPct) || 0;
  const silt = Number(siltPct) || 0;

  if (clay >= 40) {
    if (silt >= 40) return 'Silty Clay';
    if (sand >= 45) return 'Sandy Clay';
    return 'Clay';
  }
  if (clay >= 27) {
    if (sand >= 20 && sand < 45) return 'Clay Loam';
    if (sand < 20) return 'Silty Clay Loam';
    return 'Sandy Clay Loam';
  }
  if (silt >= 80 && clay < 12) return 'Silt';
  if (silt >= 50) return 'Silt Loam';
  if (sand >= 85) return 'Sand';
  if (sand >= 70) return 'Loamy Sand';
  if (sand >= 52 || (clay < 7 && silt < 50 && sand >= 43)) return 'Sandy Loam';
  return 'Loam';
}

export function parseOpenMeteoSoilTelemetry(json, netCultivableHa = 0.4) {
  const h = json?.hourly;
  if (!h || !Array.isArray(h.time) || !h.time.length) {
    return null;
  }

  const nowMs = Date.now();
  let idx = h.time.findIndex((t) => new Date(t).getTime() >= nowMs - 30 * 60000);
  if (idx < 0) idx = Math.min(24, h.time.length - 1);

  const soilTemp0cm = Number(h.soil_temperature_0cm?.[idx] ?? 24);
  const soilMoisture0_1cm = Number(h.soil_moisture_0_to_1cm?.[idx] ?? 0.22);
  const soilMoisture3_9cm = Number(h.soil_moisture_3_to_9cm?.[idx] ?? 0.24);
  const evapotranspirationMmHr = Number(h.evapotranspiration?.[idx] ?? 0.18);

  // Sum next 24h hourly ET for daily crop water loss
  const next24Et = (h.evapotranspiration || [])
    .slice(idx, idx + 24)
    .reduce((acc, v) => acc + (Number(v) || 0), 0);
  const dailyEtMm = Number((next24Et > 0 ? next24Et : evapotranspirationMmHr * 12).toFixed(2));

  // Root-zone moisture weighted across 0-1 cm and 3-9 cm layers (m³/m³ -> %)
  const rootZoneVolumetric = soilMoisture0_1cm * 0.25 + soilMoisture3_9cm * 0.75;
  const rootZoneMoisturePct = Math.round(clamp(rootZoneVolumetric * 100, 0, 100));

  const areaHa = Math.max(0.01, Number(netCultivableHa) || 0.4);
  const litersPerMm = areaHa * 10000;
  let recommendedMm = 0;
  let irrigationRecommendation = 'Root-zone moisture adequate — hold irrigation.';

  if (rootZoneMoisturePct < 18) {
    recommendedMm = Math.round(clamp(28 + dailyEtMm * 1.5, 20, 45));
    const totalLiters = Math.round(recommendedMm * litersPerMm);
    irrigationRecommendation = `Irrigate ${recommendedMm} mm (~${totalLiters.toLocaleString('en-IN')} L for ${areaHa.toFixed(2)} ha net area) today.`;
  } else if (rootZoneMoisturePct < 25) {
    recommendedMm = Math.round(clamp(18 + dailyEtMm, 12, 30));
    const totalLiters = Math.round(recommendedMm * litersPerMm);
    irrigationRecommendation = `Plan light irrigation of ${recommendedMm} mm (~${totalLiters.toLocaleString('en-IN')} L for ${areaHa.toFixed(2)} ha net area) within 24–48h.`;
  }

  return {
    ok: true,
    source: 'open-meteo-live',
    observedAt: h.time[idx],
    soilTemp0cm: Number(soilTemp0cm.toFixed(1)),
    soilMoisture0_1cm: Number(soilMoisture0_1cm.toFixed(3)),
    soilMoisture3_9cm: Number(soilMoisture3_9cm.toFixed(3)),
    rootZoneMoisturePct,
    evapotranspirationMmHr: Number(evapotranspirationMmHr.toFixed(2)),
    dailyEtMm,
    recommendedMm,
    irrigationRecommendation
  };
}

export function parseSoilGridsResponse(json) {
  const layers = json?.properties?.layers;
  if (!Array.isArray(layers) || !layers.length) {
    return { ok: false, reason: 'Missing SoilGrids property layers.' };
  }

  const readMean = (name) => {
    const layer = layers.find((l) => l.name === name);
    const val = layer?.depths?.[0]?.values?.mean;
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  };

  const clayRaw = readMean('clay');
  const sandRaw = readMean('sand');
  const siltRaw = readMean('silt');
  const phRaw = readMean('phh2o');
  const socRaw = readMean('soc');

  if (clayRaw === null || sandRaw === null || siltRaw === null || phRaw === null) {
    return { ok: false, reason: 'SoilGrids returned null values (e.g., urban/water mask).' };
  }

  const clayPct = Number((clayRaw / 10).toFixed(1));
  const sandPct = Number((sandRaw / 10).toFixed(1));
  const siltPct = Number((siltRaw / 10).toFixed(1));
  const ph = Number((phRaw / 10).toFixed(1));
  const socGKg = socRaw !== null ? Number((socRaw / 10).toFixed(1)) : null;
  const textureClass = classifySoilTexture(clayPct, sandPct, siltPct);

  return {
    ok: true,
    source: 'isric-soilgrids',
    clayPct,
    sandPct,
    siltPct,
    ph,
    socGKg,
    textureClass
  };
}

export async function fetchLiveSoilTelemetry(lat, lon, netCultivableHa = 0.4, timeoutMs = 8000) {
  const url = buildSoilTelemetryURL(lat, lon);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

  try {
    const res = await fetch(url, { signal: ctrl?.signal, cache: 'no-store' });
    if (timer) clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const parsed = parseOpenMeteoSoilTelemetry(json, netCultivableHa);
    if (!parsed) throw new Error('Malformed Open-Meteo soil payload');
    return parsed;
  } catch {
    if (timer) clearTimeout(timer);
    const synth = generateSyntheticWeather(lat, lon);
    const idx = 48;
    const sm = synth.hourly?.soil_moisture_0_to_7cm?.[idx] ?? 0.21;
    const smDeep = synth.hourly?.soil_moisture_7_to_28cm?.[idx] ?? 0.23;
    const temp = synth.hourly?.soil_temperature_0_to_7cm?.[idx] ?? 23;
    const et = synth.hourly?.et0_fao_evapotranspiration?.[idx] ?? 0.18;
    return {
      ok: true,
      source: 'simulated-fallback',
      observedAt: synth.hourly?.time?.[idx] || isoLocal(),
      soilTemp0cm: Number(temp.toFixed(1)),
      soilMoisture0_1cm: Number(sm.toFixed(3)),
      soilMoisture3_9cm: Number(smDeep.toFixed(3)),
      rootZoneMoisturePct: Math.round((sm * 0.25 + smDeep * 0.75) * 100),
      evapotranspirationMmHr: Number(et.toFixed(2)),
      dailyEtMm: Number((et * 14).toFixed(2)),
      recommendedMm: 22,
      irrigationRecommendation: 'Offline soil baseline — check root-zone moisture manually before pumping.'
    };
  }
}

export async function fetchSoilGridsProfile(lat, lon, fallbackSoilKey = 'alluvial', timeoutMs = 6500) {
  const url = buildSoilGridsURL(lat, lon);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

  try {
    const res = await fetch(url, { signal: ctrl?.signal });
    if (timer) clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const parsed = parseSoilGridsResponse(json);
    if (parsed.ok) return parsed;
    throw new Error(parsed.reason || 'Empty SoilGrids response');
  } catch {
    if (timer) clearTimeout(timer);
    const fallback = SOILS[fallbackSoilKey] || SOILS.alluvial;
    return {
      ok: true,
      source: 'icar-fallback',
      clayPct: null,
      sandPct: null,
      siltPct: null,
      ph: fallback.ph,
      socGKg: null,
      textureClass: fallback.texture
    };
  }
}

export async function fetchRealAgronomicData(lat, lon, netCultivableHa = 0.4, fallbackSoilKey = 'alluvial') {
  const [soilTelemetry, soilGrids] = await Promise.all([
    fetchLiveSoilTelemetry(lat, lon, netCultivableHa),
    fetchSoilGridsProfile(lat, lon, fallbackSoilKey)
  ]);

  return {
    lat,
    lon,
    netCultivableHa,
    soilTelemetry,
    soilGrids,
    fetchedAt: new Date().toISOString()
  };
}

/* ---------------- Mandi Commodity Rates ---------------- */

export async function fetchMandiRates(commodity = 'Wheat') {
  try {
    const res = await fetch(`/api/market?commodity=${encodeURIComponent(commodity)}`);
    if (!res.ok) return [];
    const j = await res.json();
    return j.records || [];
  } catch (err) {
    return [];
  }
}

