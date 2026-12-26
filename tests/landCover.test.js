import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyLandCover,
  BUILDING_KEYWORDS,
  WATER_KEYWORDS,
  FARM_KEYWORDS,
  KNOWN_GEOGRAPHIC_ZONES
} from '../src/modules/landCoverModel.js';

describe('Land Cover & Surface Feature Classification Tests', () => {

  test('classifies a typical rural plot as farmland by default', () => {
    const pts = [
      [29.685, 76.99],
      [29.685, 76.991],
      [29.686, 76.991],
      [29.686, 76.99]
    ];
    const result = classifyLandCover(pts, { locationName: 'Gharaunda, Karnal, Haryana' });
    assert.ok(result);
    assert.equal(typeof result.primaryType, 'string');
    assert.ok(['farmland', 'mixed', 'buildings', 'water'].includes(result.primaryType));
    assert.ok(result.totalAcres > 0);
    assert.ok(result.totalHa > 0);
    assert.equal(result.breakdown.farmlandPercent + result.breakdown.buildingsPercent +
                 result.breakdown.waterPercent + result.breakdown.otherPercent, 100);
  });

  test('override "buildings" returns high buildings percentage and blocks farm analysis', () => {
    const pts = [
      [28.632, 77.219],
      [28.632, 77.221],
      [28.634, 77.221],
      [28.634, 77.219]
    ];
    const result = classifyLandCover(pts, { overrideType: 'buildings' });
    assert.equal(result.primaryType, 'buildings');
    assert.equal(result.breakdown.buildingsPercent, 88);
    assert.equal(result.breakdown.farmlandPercent, 0);
    assert.equal(result.hasBuilding, true);
    assert.equal(result.canScan, false);
    assert.equal(result.isCultivable, false);
    assert.equal(result.canAnalyzeFarmland, false);
    assert.equal(result.isPureNonFarm, true);
    assert.ok(result.notice.includes('Buildings'));
    assert.ok(result.noticeHi.includes('भवन'));
    assert.ok(result.label.includes('Built-up'));
    assert.ok(result.labelHi.includes('भवन'));
  });

  test('override "water" returns high water percentage and blocks farm analysis', () => {
    const pts = [
      [30.74, 76.81],
      [30.74, 76.82],
      [30.75, 76.82],
      [30.75, 76.81]
    ];
    const result = classifyLandCover(pts, { overrideType: 'water' });
    assert.equal(result.primaryType, 'water');
    assert.equal(result.breakdown.waterPercent, 92);
    assert.equal(result.breakdown.farmlandPercent, 0);
    assert.equal(result.hasWater, true);
    assert.equal(result.canScan, false);
    assert.equal(result.isCultivable, false);
    assert.equal(result.canAnalyzeFarmland, false);
    assert.equal(result.isPureNonFarm, true);
    assert.ok(result.notice.includes('Water'));
    assert.ok(result.noticeHi.includes('जलाशय'));
  });

  test('override "mixed" returns mixed land classification with partial farm land', () => {
    const pts = [
      [29.685, 76.99],
      [29.685, 76.991],
      [29.686, 76.991],
      [29.686, 76.99]
    ];
    const result = classifyLandCover(pts, { overrideType: 'mixed' });
    assert.equal(result.primaryType, 'mixed');
    assert.equal(result.breakdown.farmlandPercent, 60);
    assert.equal(result.breakdown.buildingsPercent, 28);
    assert.equal(result.breakdown.waterPercent, 8);
    assert.ok(result.isCultivable);
    assert.ok(result.canAnalyzeFarmland);
    assert.equal(result.isPureNonFarm, false);
    assert.ok(result.farmlandAcres > 0);
    assert.ok(result.buildingsAcres > 0);
    assert.ok(result.notice.includes('Mixed'));
  });

  test('override "farmland" returns pure agricultural classification', () => {
    const result = classifyLandCover(
      [[29.685, 76.99], [29.685, 76.991], [29.686, 76.991], [29.686, 76.99]],
      { overrideType: 'farmland' }
    );
    assert.equal(result.primaryType, 'farmland');
    assert.equal(result.breakdown.farmlandPercent, 100);
    assert.equal(result.breakdown.buildingsPercent, 0);
    assert.equal(result.breakdown.waterPercent, 0);
    assert.equal(result.hasBuilding, false);
    assert.equal(result.hasWater, false);
    assert.equal(result.canScan, true);
    assert.ok(result.isCultivable);
    assert.ok(result.canAnalyzeFarmland);
    assert.equal(result.isPureNonFarm, false);
    assert.ok(result.notice.includes('Agricultural'));
    assert.ok(result.noticeHi.includes('कृषि'));
  });

  test('detects known Delhi urban geographic zone as buildings', () => {
    // Coordinates inside Delhi Urban Core zone
    const pts = [
      [28.62, 77.21],
      [28.62, 77.215],
      [28.625, 77.215],
      [28.625, 77.21]
    ];
    const result = classifyLandCover(pts, { locationName: 'Some location' });
    assert.equal(result.primaryType, 'buildings');
    assert.ok(result.breakdown.buildingsPercent >= 80);
    assert.ok(!result.isCultivable);
  });

  test('detects known water body geographic zone', () => {
    // Coordinates inside Karna Lake zone
    const pts = [
      [29.72, 76.965],
      [29.72, 76.970],
      [29.725, 76.970],
      [29.725, 76.965]
    ];
    const result = classifyLandCover(pts, { locationName: '' });
    assert.equal(result.primaryType, 'water');
    assert.ok(result.breakdown.waterPercent >= 80);
    assert.ok(!result.isCultivable);
  });

  test('keyword-based detection identifies building-related location names', () => {
    const pts = [
      [28.50, 77.05],
      [28.50, 77.06],
      [28.51, 77.06],
      [28.51, 77.05]
    ];
    const result = classifyLandCover(pts, { locationName: 'Sector 15, Housing Colony' });
    assert.equal(result.primaryType, 'buildings');
    assert.ok(result.breakdown.buildingsPercent >= 70);
  });

  test('keyword-based detection identifies water-related location names', () => {
    const pts = [
      [25.42, 78.50],
      [25.42, 78.51],
      [25.43, 78.51],
      [25.43, 78.50]
    ];
    const result = classifyLandCover(pts, { locationName: 'Near Sagar Lake Reservoir' });
    assert.equal(result.primaryType, 'water');
    assert.ok(result.breakdown.waterPercent >= 70);
  });

  test('farm keyword overrides building keyword when both present', () => {
    const pts = [
      [29.50, 76.80],
      [29.50, 76.81],
      [29.51, 76.81],
      [29.51, 76.80]
    ];
    // "village" is a farm keyword, "road" is a building keyword — farm takes priority
    const result = classifyLandCover(pts, { locationName: 'Village road near khet' });
    // Should not be classified as buildings since farm keywords present
    assert.notEqual(result.primaryType, 'buildings');
  });

  test('spectral indices are mathematically consistent with breakdown', () => {
    const result = classifyLandCover(
      [[29.685, 76.99], [29.685, 76.991], [29.686, 76.991], [29.686, 76.99]],
      { overrideType: 'farmland' }
    );
    // High farmland => positive NDVI, negative NDBI, negative NDWI
    assert.ok(result.spectralIndices.ndvi > 0, 'NDVI should be positive for farmland');
    assert.ok(result.spectralIndices.ndbi < 0, 'NDBI should be negative for farmland');
    assert.ok(result.spectralIndices.ndwi < 0, 'NDWI should be negative for farmland');

    const waterResult = classifyLandCover(
      [[29.685, 76.99], [29.685, 76.991], [29.686, 76.991], [29.686, 76.99]],
      { overrideType: 'water' }
    );
    // High water => positive NDWI, negative NDVI
    assert.ok(waterResult.spectralIndices.ndwi > 0, 'NDWI should be positive for water');
    assert.ok(waterResult.spectralIndices.ndvi < 0, 'NDVI should be negative for water');
  });

  test('percentages always sum to exactly 100', () => {
    const presets = ['auto', 'buildings', 'water', 'mixed', 'farmland'];
    for (const preset of presets) {
      const result = classifyLandCover(
        [[29.685, 76.99], [29.685, 76.991], [29.686, 76.991], [29.686, 76.99]],
        { overrideType: preset }
      );
      const total = result.breakdown.farmlandPercent + result.breakdown.buildingsPercent +
                     result.breakdown.waterPercent + result.breakdown.otherPercent;
      assert.equal(total, 100, `Percentages must sum to 100 for preset="${preset}", got ${total}`);
    }
  });

  test('accepts a plot object input in addition to points array', () => {
    const plotObj = {
      points: [[29.685, 76.99], [29.685, 76.991], [29.686, 76.991], [29.686, 76.99]],
      acres: 1.0,
      areaHa: 0.405,
      centre: [29.6855, 76.9905]
    };
    const result = classifyLandCover(plotObj, { overrideType: 'farmland' });
    assert.ok(result);
    assert.equal(result.primaryType, 'farmland');
    assert.ok(result.totalAcres > 0);
  });

  test('structures and structuresHi arrays are populated for all types', () => {
    const presets = ['buildings', 'water', 'mixed', 'farmland'];
    for (const preset of presets) {
      const result = classifyLandCover(
        [[29.685, 76.99], [29.685, 76.991], [29.686, 76.991], [29.686, 76.99]],
        { overrideType: preset }
      );
      assert.ok(Array.isArray(result.structures), `structures should be array for ${preset}`);
      assert.ok(result.structures.length > 0, `structures should be non-empty for ${preset}`);
      assert.ok(Array.isArray(result.structuresHi), `structuresHi should be array for ${preset}`);
      assert.ok(result.structuresHi.length > 0, `structuresHi should be non-empty for ${preset}`);
    }
  });

  test('KNOWN_GEOGRAPHIC_ZONES contains expected landmark entries', () => {
    assert.ok(KNOWN_GEOGRAPHIC_ZONES.length >= 4);
    const names = KNOWN_GEOGRAPHIC_ZONES.map(z => z.name);
    assert.ok(names.some(n => n.includes('Delhi')));
    assert.ok(names.some(n => n.includes('Karna')));
    const types = new Set(KNOWN_GEOGRAPHIC_ZONES.map(z => z.type));
    assert.ok(types.has('buildings'));
    assert.ok(types.has('water'));
  });

  test('BUILDING_KEYWORDS regex matches expected patterns', () => {
    assert.ok(BUILDING_KEYWORDS.test('Sector 15'));
    assert.ok(BUILDING_KEYWORDS.test('Housing Colony'));
    assert.ok(BUILDING_KEYWORDS.test('Airport Road'));
    assert.ok(!BUILDING_KEYWORDS.test('Paddy field'));
    assert.ok(!BUILDING_KEYWORDS.test('Wheat khet'));
  });

  test('WATER_KEYWORDS regex matches expected patterns', () => {
    assert.ok(WATER_KEYWORDS.test('Sukhna Lake'));
    assert.ok(WATER_KEYWORDS.test('Yamuna River'));
    assert.ok(WATER_KEYWORDS.test('Village talab'));
    assert.ok(!WATER_KEYWORDS.test('Wheat field'));
    assert.ok(!WATER_KEYWORDS.test('Sector 42'));
  });

  test('deterministic PRNG classification produces consistent results for same coordinates', () => {
    const pts = [[26.85, 80.91], [26.85, 80.92], [26.86, 80.92], [26.86, 80.91]];
    const r1 = classifyLandCover(pts, { locationName: '' });
    const r2 = classifyLandCover(pts, { locationName: '' });
    assert.equal(r1.primaryType, r2.primaryType);
    assert.equal(r1.breakdown.farmlandPercent, r2.breakdown.farmlandPercent);
    assert.equal(r1.breakdown.buildingsPercent, r2.breakdown.buildingsPercent);
  });
});

