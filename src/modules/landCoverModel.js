/**
 * Krishi Mitra — Hybrid Land Cover, Turf.js Guardrail & Surface Feature Analysis Engine
 *
 * Combines:
 * - Turf.js polygon area guardrails (< 100 m² and > 500 ha bounds)
 * - Hybrid OpenStreetMap + Gemini Vision + Spectral classification
 * - 3-Tier Non-Farm Alert classification:
 *   * Tier 1 ('hard_block'): Built-up / road / permanent water >= 10% (or dominant non-farm)
 *   * Tier 2 ('partial'): < 10% non-farm feature (deducted from Net Cultivable Area)
 *   * Tier 3 ('ambiguous'): Low confidence / flooded paddy vs pond (manual override toggle)
 *   * Clear ('valid' / 'confirmed'): Pure or user-confirmed cultivable farmland
 * - Static client-side fallback when Node backend is unreachable
 */

import { area as turfArea, polygon as turfPolygon } from '@turf/turf';
import { polygonAreaAcres, polygonAreaHa, centroid } from './calculations.js';

export const MIN_PLOT_AREA_M2 = 100;
export const MAX_PLOT_AREA_HA = 500;
export const LOW_CONFIDENCE_THRESHOLD = 65;
export const PARTIAL_NON_FARM_MAX_PERCENT = 10;

// Regex patterns to detect urban/construction vs aquatic vs rural environments from geocoded names
export const BUILDING_KEYWORDS =
  /\b(building|buildings|house|houses|housing|apartment|apartments|sector|nagar|colony|enclave|mall|complex|bazaar|market|road|highway|railway|metro|airport|industrial|hospital|school|college|plaza|tower|residence|residential|commercial|slum|connaught|gurgaon|noida|chandigarh|delhi|mumbai|urban|city|town|estate|hub)\b/i;

export const WATER_KEYWORDS =
  /\b(lake|pond|river|canal|nahar|talab|reservoir|water|sagar|dam|wetland|jheel|stream|creek|drain|nadi|pokhar|sarovar|ocean|sea|marsh|lagoon)\b/i;

export const FARM_KEYWORDS =
  /\b(farm|farmland|field|khet|krishi|village|gram|gaon|rural|tehsil|alluvial|agricultural|pasture|crop|paddy|wheat|sugarcane|kisan|chak)\b/i;

// Geographic bounding boxes for known urban settlement cores and water bodies
export const KNOWN_GEOGRAPHIC_ZONES = [
  { name: 'Karna Lake', type: 'water', latMin: 29.715, latMax: 29.728, lonMin: 76.962, lonMax: 76.976 },
  { name: 'Sukhna Lake', type: 'water', latMin: 30.735, latMax: 30.755, lonMin: 76.805, lonMax: 76.832 },
  { name: 'Brahma Sarovar', type: 'water', latMin: 29.955, latMax: 29.968, lonMin: 76.823, lonMax: 76.842 },
  { name: 'Yamuna River', type: 'water', latMin: 28.50, latMax: 28.75, lonMin: 77.23, lonMax: 77.27 },
  { name: 'Hussain Sagar', type: 'water', latMin: 17.418, latMax: 17.432, lonMin: 78.465, lonMax: 78.482 },
  { name: 'Delhi Urban Core', type: 'buildings', latMin: 28.50, latMax: 28.75, lonMin: 77.05, lonMax: 77.30 },
  { name: 'Karnal City Urban', type: 'buildings', latMin: 29.670, latMax: 29.705, lonMin: 76.970, lonMax: 77.015 },
  { name: 'Gurgaon Urban', type: 'buildings', latMin: 28.43, latMax: 28.53, lonMin: 77.02, lonMax: 77.12 },
  { name: 'Chandigarh Urban', type: 'buildings', latMin: 30.69, latMax: 30.77, lonMin: 76.73, lonMax: 76.82 }
];

/**
 * Turf.js pre-check guardrail: enforces 100 m² <= area <= 500 hectares before backend detection.
 *
 * @param {Array<[number, number]>} points - Array of [lat, lon] vertices
 */
export function validatePlotAreaWithTurf(points) {
  if (!Array.isArray(points) || points.length < 3) {
    return {
      valid: false,
      code: 'TOO_FEW_POINTS',
      areaM2: 0,
      areaHa: 0,
      areaAcres: 0,
      message: null
    };
  }

  const ring = points.map((p) => [Number(p[1]), Number(p[0])]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }

  let areaM2 = 0;
  try {
    areaM2 = turfArea(turfPolygon([ring]));
  } catch {
    areaM2 = polygonAreaHa(points) * 10000;
  }

  const areaHa = areaM2 / 10000;
  const areaAcres = areaHa * 2.4710538;

  if (areaM2 < MIN_PLOT_AREA_M2) {
    return {
      valid: false,
      code: 'TOO_SMALL',
      areaM2: Number(areaM2.toFixed(1)),
      areaHa: Number(areaHa.toFixed(5)),
      areaAcres: Number(areaAcres.toFixed(4)),
      message: 'Selected area too small for field analysis'
    };
  }

  if (areaHa > MAX_PLOT_AREA_HA) {
    return {
      valid: false,
      code: 'TOO_LARGE',
      areaM2: Number(areaM2.toFixed(1)),
      areaHa: Number(areaHa.toFixed(2)),
      areaAcres: Number(areaAcres.toFixed(2)),
      message: 'Selected area exceeds single-plot scan limit'
    };
  }

  return {
    valid: true,
    code: 'OK',
    areaM2: Number(areaM2.toFixed(1)),
    areaHa: Number(areaHa.toFixed(4)),
    areaAcres: Number(areaAcres.toFixed(2)),
    message: null
  };
}

/**
 * Live OpenStreetMap reverse geocoding check for real building and water features.
 */
export async function detectRealLandFeaturesLive(lat, lon, timeoutMs = 3500) {
  if (typeof fetch === 'undefined') return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&zoom=18&format=json`;
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    clearTimeout(timer);
    if (!res.ok) return null;
    const j = await res.json();
    const cat = (j.category || j.class || '').toLowerCase();
    const type = (j.type || '').toLowerCase();
    const name = (j.display_name || '').toLowerCase();

    const isBuilding =
      cat === 'building' ||
      cat === 'amenity' ||
      cat === 'shop' ||
      cat === 'office' ||
      cat === 'commercial' ||
      cat === 'residential' ||
      BUILDING_KEYWORDS.test(name) ||
      ['house', 'apartments', 'residential', 'commercial', 'industrial', 'retail', 'civic', 'school', 'hospital', 'shed', 'construction'].includes(type);

    const isWater =
      cat === 'waterway' ||
      (cat === 'natural' && ['water', 'pond', 'lake', 'wetland'].includes(type)) ||
      WATER_KEYWORDS.test(name) ||
      ['water', 'pond', 'lake', 'canal', 'river', 'reservoir', 'stream', 'drain'].includes(type);

    if (isBuilding) return { type: 'buildings', name: j.display_name };
    if (isWater) return { type: 'water', name: j.display_name };
    return null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

/**
 * Normalizes raw OSM + Vision + geometric percentages into a unified 3-tier LandCoverResult.
 */
export function evaluateLandCoverTier(metrics) {
  const totalAcres = Number(metrics.totalAcres || 1.0);
  const totalHa = Number(metrics.totalHa || totalAcres * 0.404686);
  const centre = metrics.centre || [29.6857, 76.9905];

  let farmlandPercent = Math.max(0, Math.round(Number(metrics.farmlandPercent ?? 100)));
  let buildingsPercent = Math.max(0, Math.round(Number(metrics.buildingsPercent ?? 0)));
  const roadPercent = Math.max(0, Math.round(Number(metrics.roadPercent ?? 0)));
  let waterPercent = Math.max(0, Math.round(Number(metrics.waterPercent ?? 0)));
  let otherPercent = Math.max(0, Math.round(Number(metrics.otherPercent ?? 0)));

  const builtTotalPercent = buildingsPercent + roadPercent;
  const totalSum = farmlandPercent + builtTotalPercent + waterPercent + otherPercent;
  if (totalSum !== 100) {
    farmlandPercent = Math.max(0, farmlandPercent + (100 - totalSum));
  }

  const confidence = Math.max(0, Math.min(100, Math.round(Number(metrics.confidence ?? 95))));
  const osmFootprints = {
    buildings: Array.isArray(metrics.osmFootprints?.buildings) ? metrics.osmFootprints.buildings : [],
    roads: Array.isArray(metrics.osmFootprints?.roads) ? metrics.osmFootprints.roads : [],
    water: Array.isArray(metrics.osmFootprints?.water) ? metrics.osmFootprints.water : []
  };

  const osmBuildingCount = metrics.osmBuildingCount ?? osmFootprints.buildings.length;
  const osmRoadCount = metrics.osmRoadCount ?? osmFootprints.roads.length;
  const osmWaterCount = metrics.osmWaterCount ?? osmFootprints.water.length;
  const userConfirmedFarmland = Boolean(metrics.userConfirmedFarmland);
  const isAmbiguousSignal = Boolean(metrics.ambiguous) || confidence < LOW_CONFIDENCE_THRESHOLD;

  const nonFarmPercent = Math.min(100, builtTotalPercent + waterPercent);

  const farmlandAcres = Number(((totalAcres * farmlandPercent) / 100).toFixed(2));
  const buildingsAcres = Number(((totalAcres * builtTotalPercent) / 100).toFixed(2));
  const waterAcres = Number(((totalAcres * waterPercent) / 100).toFixed(2));
  const otherAcres = Number(((totalAcres * otherPercent) / 100).toFixed(2));
  const nonFarmAcres = Number((buildingsAcres + waterAcres + otherAcres).toFixed(2));

  const hasBuilding = builtTotalPercent > 0 || osmBuildingCount > 0 || osmRoadCount > 0;
  const hasWater = waterPercent > 0 || osmWaterCount > 0;
  const isPureFarm = farmlandPercent >= 95 && nonFarmPercent === 0 && !isAmbiguousSignal;

  let primaryType = 'farmland';
  if (builtTotalPercent >= 50) {
    primaryType = 'buildings';
  } else if (waterPercent >= 50) {
    primaryType = 'water';
  } else if (farmlandPercent >= 65 && nonFarmPercent < 10) {
    primaryType = 'farmland';
  } else if (nonFarmPercent >= 10 || farmlandPercent < 65) {
    primaryType = 'mixed';
  }

  let tier = 'valid';
  let canScan = true;
  let isCultivable = true;
  let canAnalyzeFarmland = farmlandAcres >= 0.05 && farmlandPercent >= 15;
  let isPureNonFarm = farmlandPercent < 15 && (builtTotalPercent >= 50 || waterPercent >= 50);

  if (isAmbiguousSignal && !userConfirmedFarmland) {
    tier = 'ambiguous';
    canScan = false;
    canAnalyzeFarmland = false;
    isCultivable = false;
  } else if (
    !userConfirmedFarmland &&
    (nonFarmPercent >= PARTIAL_NON_FARM_MAX_PERCENT ||
      primaryType === 'buildings' ||
      primaryType === 'water' ||
      farmlandPercent < 50)
  ) {
    tier = 'hard_block';
    canScan = false;
    if (primaryType === 'buildings' || primaryType === 'water') {
      isCultivable = false;
      canAnalyzeFarmland = false;
    }
  } else if (nonFarmPercent > 0 && nonFarmPercent < PARTIAL_NON_FARM_MAX_PERCENT) {
    tier = 'partial';
    canScan = true;
    canAnalyzeFarmland = true;
    isCultivable = true;
  } else if (userConfirmedFarmland) {
    tier = 'confirmed';
    canScan = true;
    canAnalyzeFarmland = true;
    isCultivable = true;
  }

  const excludedPercent = tier === 'partial' ? nonFarmPercent : 0;
  const netRatio = tier === 'partial' ? (100 - excludedPercent) / 100 : farmlandPercent / 100;
  const netCultivableHa = Number((totalHa * Math.max(0, netRatio)).toFixed(4));
  const netCultivableAcres = Number((totalAcres * Math.max(0, netRatio)).toFixed(2));

  const osmParts = [];
  if (osmBuildingCount > 0) osmParts.push(`${osmBuildingCount} building${osmBuildingCount === 1 ? '' : 's'}`);
  if (osmRoadCount > 0) osmParts.push(`${osmRoadCount} road${osmRoadCount === 1 ? '' : 's'}`);
  if (osmWaterCount > 0) osmParts.push(`${osmWaterCount} water`);
  const osmSummary = osmParts.length ? `OSM: ${osmParts.join(', ')}` : 'OSM: 0 buildings';

  const visionParts = [];
  if (buildingsPercent > 0) visionParts.push(`${buildingsPercent}% urban`);
  if (roadPercent > 0) visionParts.push(`${roadPercent}% road`);
  if (waterPercent > 0) visionParts.push(`${waterPercent}% water`);
  if (!visionParts.length) visionParts.push(`${farmlandPercent}% crop/soil`);
  const visionSummary = `Vision: ${visionParts.join(', ')}`;

  const telemetryPill = `${osmSummary} | ${visionSummary} | Confidence: ${confidence}%`;

  let scanBlockedReason = '';
  let scanBlockedReasonHi = '';
  if (tier === 'ambiguous') {
    scanBlockedReason = `Uncertain land cover (${confidence}% confidence) — verify your plot outline or confirm farmland.`;
    scanBlockedReasonHi = `अस्पष्ट भूमि आवरण (${confidence}% विश्वास) — सीमा जांचें या कृषि भूमि की पुष्टि करें।`;
  } else if (tier === 'hard_block') {
    if (waterPercent > builtTotalPercent && hasWater) {
      scanBlockedReason = 'Scan Blocked: This area contains a water body. Krishi Mitra only analyzes agricultural farm lands.';
      scanBlockedReasonHi = 'स्कैन अवरुद्ध: इस क्षेत्र में जलाशय मौजूद है। कृषि मित्र केवल कृषि योग्य खेत का विश्लेषण करता है।';
    } else {
      scanBlockedReason = 'Scan Blocked: This area contains existing buildings/construction. Krishi Mitra only analyzes agricultural farm lands.';
      scanBlockedReasonHi = 'स्कैन अवरुद्ध: इस क्षेत्र में पहले से भवन/पक्का निर्माण मौजूद है। कृषि मित्र केवल कृषि योग्य खेत का विश्लेषण करता है।';
    }
  }

  const ndvi = Number((0.75 * (farmlandPercent / 100) - 0.25 * (builtTotalPercent / 100) - 0.45 * (waterPercent / 100)).toFixed(2));
  const ndbi = Number((0.65 * (builtTotalPercent / 100) - 0.35 * (farmlandPercent / 100) - 0.40 * (waterPercent / 100)).toFixed(2));
  const ndwi = Number((0.80 * (waterPercent / 100) - 0.20 * (farmlandPercent / 100) - 0.35 * (builtTotalPercent / 100)).toFixed(2));

  const structures = [];
  const structuresHi = [];
  if (builtTotalPercent > 0 || osmBuildingCount > 0 || osmRoadCount > 0) {
    structures.push(
      builtTotalPercent >= 50
        ? 'Permanent masonry / concrete building construction (impervious ground cover)'
        : 'Farm shed / non-crop structure or edge road detected'
    );
    structuresHi.push(
      builtTotalPercent >= 50
        ? 'स्थाई कंक्रीट/ईंट भवन व पक्का निर्माण (गैर-कृषि पक्की सतह)'
        : 'खेत में छोटा ढांचा / शेड या कच्चा मार्ग मौजूद'
    );
  }
  if (waterPercent > 0 || osmWaterCount > 0) {
    structures.push(
      waterPercent >= 50
        ? 'Open surface water body (lake, pond, canal or retention reservoir)'
        : 'Small farm pond / irrigation water channel present in area'
    );
    structuresHi.push(
      waterPercent >= 50
        ? 'सतही खुला जलाशय (झील, तालाब, नहर या जल संचयन ढांचा)'
        : 'खेत में छोटा तालाब / सिंचाई नाली मौजूद'
    );
  }
  if (farmlandPercent > 0) {
    structures.push('Arable agricultural topsoil suitable for crop cultivation');
    structuresHi.push('कृषि योग्य उपजाऊ मिट्टी जिसमें फसलें उगाई जा सकती हैं');
  }
  if (otherPercent > 0) {
    structures.push('Boundary paths / field bunds (daul)');
    structuresHi.push('खेत की मेड़ / कच्चा रास्ता');
  }

  let notice = '';
  let noticeHi = '';
  if (tier === 'ambiguous') {
    notice =
      metrics.ambiguousReason ||
      `Uncertain land cover (${confidence}% confidence — e.g. flooded paddy vs. pond). Verify your outline or confirm this is farmland.`;
    noticeHi = `अस्पष्ट भूमि आवरण (${confidence}% विश्वास) — कृपया सीमा जांचें या कृषि भूमि होने की पुष्टि करें।`;
  } else if (primaryType === 'mixed' && tier !== 'partial') {
    notice = `⚠️ Mixed Land with Construction: Contains ${builtTotalPercent}% construction and ${waterPercent}% water bodies. Krishi Mitra only analyzes farm lands.`;
    noticeHi = `⚠️ निर्माण युक्त मिश्रित भूमि: इसमें ${builtTotalPercent}% निर्माण व ${waterPercent}% जलाशय शामिल है। कृषि मित्र केवल कृषि भूमि का विश्लेषण करता है।`;
  } else if (primaryType === 'buildings' || (tier === 'hard_block' && builtTotalPercent >= waterPercent)) {
    notice =
      '⚠️ Construction / Buildings Detected: This area already has buildings and construction. Krishi Mitra cannot scan this plot because it only analyzes agricultural farm lands.';
    noticeHi =
      '⚠️ भवन/निर्माण क्षेत्र: इस चयनित क्षेत्र में पहले से निर्मित इमारतें व पक्का निर्माण मौजूद है। कृषि मित्र इस खेत को स्कैन नहीं कर सकता क्योंकि यह केवल कृषि योग्य खेत का विश्लेषण करता है।';
  } else if (primaryType === 'water' || (tier === 'hard_block' && waterPercent > builtTotalPercent)) {
    notice =
      '⚠️ Water Body Detected: This area is occupied by a water body (pond / lake / canal / reservoir). Krishi Mitra cannot scan this plot because it only analyzes agricultural farm lands.';
    noticeHi =
      '⚠️ जलाशय / जल निकाय: यह चयनित क्षेत्र जलाशय (तालाब / झील / नहर) है। कृषि मित्र इस खेत को स्कैन नहीं कर सकता क्योंकि यह केवल कृषि योग्य खेत का विश्लेषण करता है।';
  } else if (tier === 'partial') {
    notice = `Excluded ${excludedPercent}% non-crop area (farm pond/structure) from acreage calculation.`;
    noticeHi = `गैर-फसल क्षेत्र (${excludedPercent}% तालाब/शेड) को शुद्ध कृषि क्षेत्र से अलग किया गया।`;
  } else {
    notice =
      '✅ Agricultural Farmland: Pure arable soil. Suitable for crop suitability, soil moisture tracking, and irrigation advice.';
    noticeHi =
      '✅ शुद्ध कृषि भूमि: फसल योजना, मिट्टी की नमी एवं सिंचाई गणना हेतु पूर्णतः उपयुक्त।';
  }

  let label = 'Farmland';
  let labelHi = 'कृषि भूमि';
  if (tier === 'ambiguous') {
    label = 'Uncertain / Verify Outline';
    labelHi = 'संदिग्ध / पुष्टि आवश्यक';
  } else if (primaryType === 'buildings') {
    label = 'Built-up / Construction';
    labelHi = 'भवन एवं निर्माण';
  } else if (primaryType === 'water') {
    label = 'Water Body';
    labelHi = 'जलाशय / जल निकाय';
  } else if (primaryType === 'mixed' || tier === 'partial') {
    label = 'Mixed Land Use';
    labelHi = 'मिश्रित भूमि';
  }

  return {
    tier,
    primaryType,
    label,
    labelHi,
    hasBuilding,
    hasWater,
    isPureFarm,
    canScan,
    scanBlockedReason,
    scanBlockedReasonHi,
    isCultivable,
    canAnalyzeFarmland,
    isPureNonFarm,
    userConfirmedFarmland,
    confidence,
    ambiguous: isAmbiguousSignal,
    ambiguousReason: metrics.ambiguousReason || '',
    totalAcres,
    totalHa,
    farmlandAcres,
    buildingsAcres,
    waterAcres,
    otherAcres,
    nonFarmAcres,
    nonFarmPercent,
    excludedPercent,
    netCultivableHa,
    netCultivableAcres,
    osmFootprints,
    osmBuildingCount,
    osmRoadCount,
    osmWaterCount,
    osmSummary,
    visionSummary,
    telemetryPill,
    source: metrics.source || 'local-model',
    maskedPreviewAvailable: Boolean(metrics.maskedPreviewAvailable),
    breakdown: {
      farmlandPercent,
      buildingsPercent: builtTotalPercent,
      urbanPercent: buildingsPercent,
      roadPercent,
      waterPercent,
      otherPercent
    },
    structures,
    structuresHi,
    notice,
    noticeHi,
    spectralIndices: { ndvi, ndbi, ndwi },
    centre
  };
}

/**
 * Classifies land cover of a given plot boundary or geographic point (static/deterministic model).
 */
export function classifyLandCover(plotInput, options = {}) {
  const {
    locationName = '',
    overrideType = 'auto',
    userConfirmedFarmland = false
  } = options;

  let points = [];
  let totalAcres = 1.0;
  let totalHa = 0.405;
  let c = [29.6857, 76.9905];

  if (Array.isArray(plotInput)) {
    points = plotInput;
    if (points.length >= 3) {
      totalHa = polygonAreaHa(points);
      totalAcres = polygonAreaAcres(points);
      c = centroid(points) || [points[0][0], points[0][1]];
    } else if (points.length > 0) {
      c = [points[0][0], points[0][1]];
    }
  } else if (plotInput && typeof plotInput === 'object') {
    points = plotInput.points || [];
    totalAcres = Number(plotInput.acres || 1.0);
    totalHa = Number(plotInput.areaHa || totalAcres * 0.404686);
    c = plotInput.centre || (points.length ? centroid(points) : [29.6857, 76.9905]);
  }

  const [lat, lon] = c;

  let farmlandPercent = 100;
  let buildingsPercent = 0;
  let roadPercent = 0;
  let waterPercent = 0;
  let otherPercent = 0;
  let confidence = 95;
  let ambiguous = false;
  let ambiguousReason = '';

  if (overrideType === 'buildings') {
    buildingsPercent = 72;
    roadPercent = 16;
    farmlandPercent = 0;
    waterPercent = 0;
    otherPercent = 12;
    confidence = 94;
  } else if (overrideType === 'water') {
    waterPercent = 92;
    farmlandPercent = 0;
    buildingsPercent = 0;
    otherPercent = 8;
    confidence = 95;
  } else if (overrideType === 'farmland') {
    farmlandPercent = 100;
    confidence = 96;
  } else if (overrideType === 'mixed') {
    farmlandPercent = 60;
    buildingsPercent = 28;
    waterPercent = 8;
    otherPercent = 4;
    confidence = 89;
  } else if (overrideType === 'partial') {
    farmlandPercent = 93;
    buildingsPercent = 4;
    waterPercent = 3;
    confidence = 91;
  } else if (overrideType === 'ambiguous') {
    farmlandPercent = 62;
    waterPercent = 35;
    otherPercent = 3;
    confidence = 54;
    ambiguous = true;
    ambiguousReason = 'Uncertain land cover (54% confidence — flooded paddy vs. pond). Verify your plot outline.';
  } else {
    let matchedZone = null;
    for (const zone of KNOWN_GEOGRAPHIC_ZONES) {
      if (lat >= zone.latMin && lat <= zone.latMax && lon >= zone.lonMin && lon <= zone.lonMax) {
        matchedZone = zone;
        break;
      }
    }

    if (matchedZone) {
      if (matchedZone.type === 'water') {
        waterPercent = 92;
        buildingsPercent = 2;
        farmlandPercent = 2;
        otherPercent = 4;
        confidence = 94;
      } else if (matchedZone.type === 'buildings') {
        buildingsPercent = 72;
        roadPercent = 16;
        waterPercent = 2;
        farmlandPercent = 2;
        otherPercent = 8;
        confidence = 94;
      }
    } else {
      const isWater = WATER_KEYWORDS.test(locationName);
      const isBuilding = BUILDING_KEYWORDS.test(locationName);
      const isFarm = FARM_KEYWORDS.test(locationName);

      if (isWater && !isFarm) {
        waterPercent = 90;
        farmlandPercent = 0;
        buildingsPercent = 4;
        otherPercent = 6;
        confidence = 91;
      } else if (isBuilding && !isFarm) {
        buildingsPercent = 70;
        roadPercent = 16;
        farmlandPercent = 0;
        waterPercent = 4;
        otherPercent = 10;
        confidence = 92;
      } else {
        farmlandPercent = 100;
        confidence = 95;
      }
    }
  }

  return evaluateLandCoverTier({
    farmlandPercent,
    buildingsPercent,
    roadPercent,
    waterPercent,
    otherPercent,
    confidence,
    ambiguous,
    ambiguousReason,
    totalAcres,
    totalHa,
    centre: c,
    userConfirmedFarmland,
    source: 'static-fallback'
  });
}

/**
 * Queries the backend hybrid OSM + Gemini Vision + Sharp-masked detector,
 * falling back seamlessly to static classification when Node server is unreachable.
 */
export async function detectLandCoverHybrid(points, options = {}) {
  const { locationName = '', timeoutMs = 8000 } = options;

  if (!Array.isArray(points) || points.length < 3 || typeof fetch !== 'function') {
    return classifyLandCover(points, { locationName });
  }

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

  try {
    const res = await fetch('/api/land-cover/detect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ points, locationName }),
      signal: ctrl?.signal
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !data.breakdown) throw new Error('Malformed detector payload');
    return data;
  } catch {
    if (timer) clearTimeout(timer);
    return classifyLandCover(points, { locationName });
  }
}

/**
 * Derives the exact 3-tier UI alert state (plus Turf guardrail) for Step 3 controls.
 */
export function buildPlotAlertUIState(landCover, guardrail = null) {
  if (guardrail && !guardrail.valid && guardrail.code !== 'TOO_FEW_POINTS') {
    return {
      mode: 'guardrail',
      showBanner: false,
      guardrailMessage: guardrail.message,
      scanDisabled: true,
      showClearRedraw: false,
      showConfirmToggle: false,
      confirmed: false,
      netAreaNote: null
    };
  }

  if (!landCover) {
    return {
      mode: 'idle',
      showBanner: false,
      guardrailMessage: null,
      scanDisabled: true,
      showClearRedraw: false,
      showConfirmToggle: false,
      confirmed: false,
      netAreaNote: null
    };
  }

  if (landCover.tier === 'hard_block') {
    return {
      mode: 'tier1_hard_block',
      bannerClass: 'tier-hard',
      showBanner: true,
      title: '🚫 Non-Farm Area Detected — Scan Blocked',
      desc: landCover.notice,
      telemetryPill: landCover.telemetryPill,
      guardrailMessage: null,
      scanDisabled: true,
      showClearRedraw: true,
      showConfirmToggle: false,
      confirmed: false,
      netAreaNote: null
    };
  }

  if (landCover.tier === 'partial') {
    const pct = landCover.excludedPercent ?? landCover.nonFarmPercent ?? 0;
    const netAc = Number(landCover.netCultivableAcres ?? landCover.farmlandAcres ?? 0).toFixed(2);
    const netHa = Number(landCover.netCultivableHa ?? landCover.totalHa ?? 0).toFixed(2);
    return {
      mode: 'tier2_partial',
      bannerClass: 'tier-partial',
      showBanner: true,
      title: '⚠️ Partial Non-Farm Feature Excluded',
      desc: `Excluded ${pct}% non-crop area (farm pond/structure) from acreage calculation.`,
      telemetryPill: landCover.telemetryPill,
      guardrailMessage: null,
      scanDisabled: false,
      showClearRedraw: false,
      showConfirmToggle: false,
      confirmed: false,
      netAreaNote: `Net Cultivable Area: ${netAc} ac (${netHa} ha)`
    };
  }

  if (landCover.tier === 'ambiguous') {
    const conf = landCover.confidence ?? 55;
    return {
      mode: 'tier3_ambiguous',
      bannerClass: 'tier-ambiguous',
      showBanner: true,
      title: '⚠️ Uncertain Land Cover — Verify Outline',
      desc: landCover.notice,
      toastMessage: `Uncertain land cover (${conf}% confidence) — verify your plot outline.`,
      telemetryPill: landCover.telemetryPill,
      guardrailMessage: null,
      scanDisabled: true,
      showClearRedraw: true,
      showConfirmToggle: true,
      confirmed: false,
      netAreaNote: null
    };
  }

  if (landCover.tier === 'confirmed') {
    return {
      mode: 'tier3_confirmed',
      bannerClass: 'tier-partial',
      showBanner: true,
      title: '✅ Farmland Confirmed by Grower',
      desc: 'Manual farmland verification active — real-time soil & crop scan unlocked.',
      telemetryPill: landCover.telemetryPill,
      guardrailMessage: null,
      scanDisabled: false,
      showClearRedraw: false,
      showConfirmToggle: true,
      confirmed: true,
      netAreaNote: null
    };
  }

  return {
    mode: 'clear',
    bannerClass: '',
    showBanner: false,
    guardrailMessage: null,
    scanDisabled: false,
    showClearRedraw: false,
    showConfirmToggle: false,
    confirmed: false,
    netAreaNote: null
  };
}
