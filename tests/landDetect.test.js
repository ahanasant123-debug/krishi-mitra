import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  maskSatelliteBufferWithSharp,
  computeTileGridForPolygon,
  detectPlotLandCover,
  landDetectCache
} from '../src/modules/landDetectServer.js';
import {
  validatePlotAreaWithTurf,
  evaluateLandCoverTier,
  classifyLandCover,
  detectLandCoverHybrid,
  buildPlotAlertUIState
} from '../src/modules/landCoverModel.js';
import { getLandCoverStyle } from '../src/modules/map.js';
import { canNavigateToStep } from '../src/modules/navigation.js';

describe('Sharp Polygon Masking, Turf.js Guardrails & 3-Tier Alert UX Tests', () => {
  test('maskSatelliteBufferWithSharp masks corners to solid black (flattenBlack: true) and transparent (flattenBlack: false)', async () => {
    const size = 64;
    // Solid bright green satellite image simulating field + noisy neighboring corner pixels
    const rawImage = await sharp({
      create: {
        width: size,
        height: size,
        channels: 4,
        background: { r: 90, g: 180, b: 70, alpha: 1 }
      }
    })
      .png()
      .toBuffer();

    // Inner polygon covering (16,16) -> (48,48)
    const innerPoly = [
      [16, 16],
      [48, 16],
      [48, 48],
      [16, 48]
    ];

    const blackBgBuf = await maskSatelliteBufferWithSharp(rawImage, size, size, innerPoly, {
      flattenBlack: true
    });
    const { data: blackPixels, info: blackInfo } = await sharp(blackBgBuf)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    // Corner pixel (2, 2) outside polygon must be solid black (0, 0, 0)
    const cornerIdx = (2 * blackInfo.width + 2) * 4;
    assert.equal(blackPixels[cornerIdx], 0);
    assert.equal(blackPixels[cornerIdx + 1], 0);
    assert.equal(blackPixels[cornerIdx + 2], 0);

    // Center pixel (32, 32) inside polygon must retain green satellite color
    const centerIdx = (32 * blackInfo.width + 32) * 4;
    assert.ok(blackPixels[centerIdx + 1] > 150);

    // Transparent mode: outside pixels must have alpha === 0
    const transBuf = await maskSatelliteBufferWithSharp(rawImage, size, size, innerPoly, {
      flattenBlack: false
    });
    const { data: transPixels, info: transInfo } = await sharp(transBuf)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const transCornerIdx = (2 * transInfo.width + 2) * 4;
    assert.equal(transPixels[transCornerIdx + 3], 0);
    const transCenterIdx = (32 * transInfo.width + 32) * 4;
    assert.equal(transPixels[transCenterIdx + 3], 255);
  });

  test('computeTileGridForPolygon projects coordinates into bounded pixel dimensions', () => {
    const pts = [
      [29.685, 76.990],
      [29.685, 76.991],
      [29.686, 76.991],
      [29.686, 76.990]
    ];
    const grid = computeTileGridForPolygon(pts, 18);
    assert.ok(grid.width >= 32 && grid.width <= 512);
    assert.ok(grid.height >= 32 && grid.height <= 512);
    assert.equal(grid.polygonPixels.length, 4);
  });

  test('Turf.js guardrail blocks polygons smaller than 100 m² and larger than 500 hectares', () => {
    // Tiny ~9 m² box
    const tinyPts = [
      [29.68500, 76.99000],
      [29.68500, 76.99003],
      [29.68503, 76.99003],
      [29.68503, 76.99000]
    ];
    const smallCheck = validatePlotAreaWithTurf(tinyPts);
    assert.equal(smallCheck.valid, false);
    assert.equal(smallCheck.code, 'TOO_SMALL');
    assert.equal(smallCheck.message, 'Selected area too small for field analysis');

    // Huge > 500 ha box (~0.05 deg x 0.05 deg ≈ 2,700 ha)
    const hugePts = [
      [29.68, 76.99],
      [29.68, 77.04],
      [29.73, 77.04],
      [29.73, 76.99]
    ];
    const largeCheck = validatePlotAreaWithTurf(hugePts);
    assert.equal(largeCheck.valid, false);
    assert.equal(largeCheck.code, 'TOO_LARGE');
    assert.equal(largeCheck.message, 'Selected area exceeds single-plot scan limit');

    // Valid ~1.2 ha field
    const validPts = [
      [29.685, 76.990],
      [29.685, 76.991],
      [29.686, 76.991],
      [29.686, 76.990]
    ];
    const okCheck = validatePlotAreaWithTurf(validPts);
    assert.equal(okCheck.valid, true);
    assert.equal(okCheck.code, 'OK');
  });

  test('Demo Fallback Cache returns preset responses for pure farm, mixed pond/shed, and urban plots', async () => {
    landDetectCache.clear();

    const pureFarm = await detectPlotLandCover({
      points: [
        [29.6854, 76.9902],
        [29.6854, 76.9908],
        [29.6860, 76.9908],
        [29.6860, 76.9902]
      ]
    });
    assert.equal(pureFarm.tier, 'valid');
    assert.equal(pureFarm.canScan, true);
    assert.equal(pureFarm.source, 'demo-cache');

    const partialPlot = await detectPlotLandCover({
      points: [
        [29.7009, 76.9417],
        [29.7009, 76.9423],
        [29.7015, 76.9423],
        [29.7015, 76.9417]
      ]
    });
    assert.equal(partialPlot.tier, 'partial');
    assert.equal(partialPlot.canScan, true);
    assert.equal(partialPlot.excludedPercent, 7);
    assert.ok(partialPlot.netCultivableHa < partialPlot.totalHa);
    assert.ok(partialPlot.osmFootprints.buildings.length >= 1);
    assert.ok(partialPlot.osmFootprints.water.length >= 1);

    const urbanPlot = await detectPlotLandCover({
      points: [
        [29.6917, 76.9887],
        [29.6917, 76.9893],
        [29.6923, 76.9893],
        [29.6923, 76.9887]
      ]
    });
    assert.equal(urbanPlot.tier, 'hard_block');
    assert.equal(urbanPlot.canScan, false);
    assert.ok(urbanPlot.telemetryPill.includes('72% urban'));
    assert.ok(urbanPlot.telemetryPill.includes('18% road'));
    assert.ok(urbanPlot.telemetryPill.includes('Confidence: 94%'));
  });

  test('Tier 1, Tier 2, and Tier 3 UI alert states and map styles match specification', () => {
    // Tier 1: Hard Block
    const tier1 = evaluateLandCoverTier({
      farmlandPercent: 0,
      buildingsPercent: 72,
      roadPercent: 18,
      otherPercent: 10,
      confidence: 94,
      osmBuildingCount: 2,
      osmRoadCount: 1,
      totalAcres: 1.5,
      totalHa: 0.607
    });
    const ui1 = buildPlotAlertUIState(tier1, { valid: true });
    const style1 = getLandCoverStyle(tier1);
    assert.equal(ui1.mode, 'tier1_hard_block');
    assert.equal(ui1.scanDisabled, true);
    assert.equal(ui1.showClearRedraw, true);
    assert.ok(ui1.telemetryPill.includes('OSM: 2 buildings, 1 road'));
    assert.equal(style1.polyStroke, '#ef4444');
    assert.equal(style1.pulse, true);

    // Tier 2: Partial Obstruction (< 10% non-farm)
    const tier2 = evaluateLandCoverTier({
      farmlandPercent: 93,
      buildingsPercent: 4,
      waterPercent: 3,
      confidence: 91,
      totalAcres: 2.0,
      totalHa: 0.8094
    });
    const ui2 = buildPlotAlertUIState(tier2, { valid: true });
    const style2 = getLandCoverStyle(tier2);
    assert.equal(ui2.mode, 'tier2_partial');
    assert.equal(ui2.scanDisabled, false);
    assert.equal(ui2.desc, 'Excluded 7% non-crop area (farm pond/structure) from acreage calculation.');
    assert.ok(ui2.netAreaNote.includes('Net Cultivable Area:'));
    assert.equal(style2.featureColor, '#f59e0b');
    assert.equal(
      canNavigateToStep(4, {
        user: { name: 'F' },
        location: { lat: 29.7, lon: 76.9 },
        plot: { points: [[1, 1], [1, 2], [2, 2]], landCover: tier2 }
      }).allowed,
      true
    );

    // Tier 3: Low Confidence / Ambiguous + manual override toggle
    const tier3 = classifyLandCover(
      [
        [29.685, 76.990],
        [29.685, 76.991],
        [29.686, 76.991],
        [29.686, 76.990]
      ],
      { overrideType: 'ambiguous' }
    );
    const ui3 = buildPlotAlertUIState(tier3, { valid: true });
    const style3 = getLandCoverStyle(tier3);
    assert.equal(ui3.mode, 'tier3_ambiguous');
    assert.equal(ui3.scanDisabled, true);
    assert.equal(ui3.showConfirmToggle, true);
    assert.equal(ui3.toastMessage, 'Uncertain land cover (54% confidence) — verify your plot outline.');
    assert.equal(style3.dashArray, '8 6');
    assert.equal(style3.polyStroke, '#f59e0b');

    // Manual override unlocks scan
    const confirmed = evaluateLandCoverTier({
      ...tier3,
      ...tier3.breakdown,
      userConfirmedFarmland: true
    });
    const uiConfirmed = buildPlotAlertUIState(confirmed, { valid: true });
    assert.equal(uiConfirmed.mode, 'tier3_confirmed');
    assert.equal(uiConfirmed.scanDisabled, false);
    assert.equal(uiConfirmed.confirmed, true);
    assert.equal(
      canNavigateToStep(4, {
        user: { name: 'F' },
        location: { lat: 29.685, lon: 76.99 },
        plot: { points: [[1, 1], [1, 2], [2, 2]], landCover: confirmed }
      }).allowed,
      true
    );
  });

  test('detectLandCoverHybrid falls back seamlessly to static classification when server is unreachable', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('Network unreachable');
    };

    try {
      const pts = [
        [29.635, 76.960],
        [29.635, 76.961],
        [29.636, 76.961],
        [29.636, 76.960]
      ];
      const res = await detectLandCoverHybrid(pts, { locationName: 'Gharaunda Village Farm' });
      assert.equal(res.source, 'static-fallback');
      assert.equal(res.tier, 'valid');
      assert.equal(res.canScan, true);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

