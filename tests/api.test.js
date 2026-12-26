import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashStr,
  mulberry32,
  generateSyntheticWeather,
  buildWeatherURL,
  buildSoilTelemetryURL,
  buildSoilGridsURL,
  classifySoilTexture,
  parseOpenMeteoSoilTelemetry,
  parseSoilGridsResponse,
  fetchRealAgronomicData
} from '../src/modules/api.js';

describe('API & Synthetic Fallback Engine Tests', () => {
  test('hashStr produces deterministic 32-bit unsigned integer', () => {
    const h1 = hashStr('29.68576.9902026-10-28');
    const h2 = hashStr('29.68576.9902026-10-28');
    const hDiff = hashStr('28.61377.2092026-10-28');

    assert.equal(typeof h1, 'number');
    assert.equal(h1, h2);
    assert.notEqual(h1, hDiff);
    assert.ok(h1 >= 0 && h1 <= 4294967295);
  });

  test('mulberry32 generates identical pseudo-random sequence for identical seed', () => {
    const seed = 123456789;
    const prng1 = mulberry32(seed);
    const prng2 = mulberry32(seed);

    const seq1 = [prng1(), prng1(), prng1(), prng1()];
    const seq2 = [prng2(), prng2(), prng2(), prng2()];

    assert.deepEqual(seq1, seq2);
  });

  test('generateSyntheticWeather outputs complete diurnal profile with simulated tag', () => {
    const lat = 29.6857;
    const lon = 76.9905;
    const synth = generateSyntheticWeather(lat, lon, '2026-10-28');

    assert.equal(synth._synthetic, true);
    assert.equal(synth.dataType, 'simulated');
    assert.equal(synth.source, 'simulated');

    // Hourly diurnal curves
    assert.ok(synth.hourly);
    assert.equal(synth.hourly.time.length, 14 * 24);
    assert.equal(synth.hourly.temperature_2m.length, 14 * 24);
    assert.equal(synth.hourly.soil_moisture_0_to_7cm.length, 14 * 24);
    assert.equal(synth.hourly.soil_moisture_7_to_28cm.length, 14 * 24);

    // Daily metrics
    assert.ok(synth.daily);
    assert.equal(synth.daily.time.length, 16);
    assert.equal(synth.daily.precipitation_sum.length, 16);
    assert.equal(synth.daily.et0_fao_evapotranspiration.length, 16);

    // Current metrics
    assert.ok(synth.current);
    assert.ok(typeof synth.current.temperature_2m === 'number');
  });

  test('buildWeatherURL formats Open-Meteo endpoint with correct coordinates and variables', () => {
    const url = buildWeatherURL(29.6857, 76.9905);
    assert.ok(url.includes('latitude=29.6857'));
    assert.ok(url.includes('longitude=76.9905'));
    assert.ok(url.includes('soil_moisture_0_to_7cm'));
    assert.ok(url.includes('soil_moisture_7_to_28cm'));
    assert.ok(url.includes('et0_fao_evapotranspiration'));
  });

  test('buildSoilTelemetryURL & parseOpenMeteoSoilTelemetry parse live soil moisture & ET', () => {
    const url = buildSoilTelemetryURL(29.6857, 76.9905);
    assert.ok(url.includes('soil_temperature_0cm'));
    assert.ok(url.includes('soil_moisture_0_to_1cm'));
    assert.ok(url.includes('soil_moisture_3_to_9cm'));
    assert.ok(url.includes('evapotranspiration'));

    const futureIso = new Date(Date.now() + 3600000).toISOString().slice(0, 16);
    const parsed = parseOpenMeteoSoilTelemetry(
      {
        hourly: {
          time: [futureIso],
          soil_temperature_0cm: [26.4],
          soil_moisture_0_to_1cm: [0.14],
          soil_moisture_3_to_9cm: [0.16],
          evapotranspiration: [0.25]
        }
      },
      1.2
    );

    assert.equal(parsed.ok, true);
    assert.equal(parsed.source, 'open-meteo-live');
    assert.equal(parsed.soilTemp0cm, 26.4);
    assert.equal(parsed.rootZoneMoisturePct, 16);
    assert.ok(parsed.irrigationRecommendation.includes('1.20 ha'));
  });

  test('buildSoilGridsURL & parseSoilGridsResponse parse clay/sand/silt/pH and handle null masks', () => {
    const url = buildSoilGridsURL(29.6857, 76.9905);
    assert.ok(url.includes('rest.isric.org/soilgrids/v2.0/properties/query'));
    assert.ok(url.includes('property=clay&property=sand&property=silt&property=phh2o&property=soc'));

    const valid = parseSoilGridsResponse({
      properties: {
        layers: [
          { name: 'clay', depths: [{ values: { mean: 220 } }] },
          { name: 'sand', depths: [{ values: { mean: 410 } }] },
          { name: 'silt', depths: [{ values: { mean: 370 } }] },
          { name: 'phh2o', depths: [{ values: { mean: 73 } }] },
          { name: 'soc', depths: [{ values: { mean: 85 } }] }
        ]
      }
    });

    assert.equal(valid.ok, true);
    assert.equal(valid.clayPct, 22);
    assert.equal(valid.sandPct, 41);
    assert.equal(valid.siltPct, 37);
    assert.equal(valid.ph, 7.3);
    assert.equal(valid.socGKg, 8.5);
    assert.equal(valid.textureClass, 'Loam');
    assert.equal(classifySoilTexture(45, 25, 30), 'Clay');

    // Urban mask with null values returns ok: false for graceful fallback
    const urbanNull = parseSoilGridsResponse({
      properties: {
        layers: [
          { name: 'clay', depths: [{ values: { mean: null } }] },
          { name: 'sand', depths: [{ values: { mean: null } }] },
          { name: 'silt', depths: [{ values: { mean: null } }] },
          { name: 'phh2o', depths: [{ values: { mean: null } }] }
        ]
      }
    });
    assert.equal(urbanNull.ok, false);
  });

  test('fetchRealAgronomicData falls back gracefully when external APIs fail or time out', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('Request timed out');
    };

    try {
      const data = await fetchRealAgronomicData(29.6857, 76.9905, 0.8, 'alluvial');
      assert.equal(data.soilTelemetry.source, 'simulated-fallback');
      assert.equal(data.soilGrids.source, 'icar-fallback');
      assert.ok(data.soilGrids.textureClass);
      assert.ok(data.soilGrids.ph);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

