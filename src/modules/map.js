/**
 * Krishi Mitra — Map & GIS Interaction Module
 * Supports Google Maps JavaScript API (Hybrid/Satellite + Places + Geocoder)
 * with seamless automatic fallback to Leaflet.js + Esri Maxar Satellite Imagery.
 */

export const ESRI_TILES_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

export const GOOGLE_MAPS_STORAGE_KEY = 'km.googleMapsKey';

let googleLoadPromise = null;
let googleAuthFailed = false;
let authFailureCallback = null;

export function isLeafletAvailable() {
  return typeof window !== 'undefined' && !!window.L;
}

export function isGoogleMapsAvailable() {
  return typeof window !== 'undefined' && !googleAuthFailed && !!window.google?.maps?.Map;
}

export function isGoogleMapInstance(map) {
  if (!map) return false;
  if (map._kmProvider === 'google') return true;
  return isGoogleMapsAvailable() && map instanceof window.google.maps.Map;
}

export function getSavedGoogleMapsKey() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    return (window.localStorage.getItem(GOOGLE_MAPS_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveGoogleMapsKey(apiKey) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const trimmed = (apiKey || '').trim();
    if (!trimmed) {
      window.localStorage.removeItem(GOOGLE_MAPS_STORAGE_KEY);
      return true;
    }
    window.localStorage.setItem(GOOGLE_MAPS_STORAGE_KEY, trimmed);
    googleAuthFailed = false;
    googleLoadPromise = null;
    return true;
  } catch {
    return false;
  }
}

export function clearGoogleMapsKey() {
  googleLoadPromise = null;
  googleAuthFailed = false;
  return saveGoogleMapsKey('');
}

/**
 * Resolves the Google Maps browser API key from Vite env, localStorage, or /api/maps/config.
 */
export async function resolveGoogleMapsApiKey() {
  const viteKey =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_GOOGLE_MAPS_API_KEY
      ? String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY).trim()
      : '';
  if (viteKey) return viteKey;

  const localKey = getSavedGoogleMapsKey();
  if (localKey) return localKey;

  if (typeof fetch !== 'function') return null;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;

  try {
    const res = await fetch('/api/maps/config', {
      signal: ctrl?.signal,
      cache: 'no-store'
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    return json?.enabled && typeof json.apiKey === 'string' ? json.apiKey.trim() : null;
  } catch {
    if (timer) clearTimeout(timer);
    return null;
  }
}

/**
 * Dynamically loads Google Maps JS API (places + geometry) once.
 * Resolves to true when ready, or false if loading/auth fails so callers can fall back cleanly.
 */
export function loadGoogleMaps(apiKey, onAuthFailure = null) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }

  authFailureCallback = onAuthFailure || authFailureCallback;
  const trimmedKey = (apiKey || '').trim();
  if (!trimmedKey) return Promise.resolve(false);

  if (window.google?.maps?.Map && !googleAuthFailed) {
    return Promise.resolve(true);
  }

  if (googleLoadPromise) return googleLoadPromise;

  googleAuthFailed = false;
  window.gm_authFailure = () => {
    googleAuthFailed = true;
    googleLoadPromise = null;
    if (typeof authFailureCallback === 'function') {
      authFailureCallback();
    }
  };

  googleLoadPromise = new Promise((resolve) => {
    const existing = document.querySelector('script[data-km-google-maps="true"]');
    if (existing) existing.remove();

    const callbackName = '__kmGoogleMapsInit';
    const timeoutId = setTimeout(() => {
      delete window[callbackName];
      googleLoadPromise = null;
      resolve(false);
    }, 10000);

    window[callbackName] = () => {
      clearTimeout(timeoutId);
      delete window[callbackName];
      resolve(!googleAuthFailed && !!window.google?.maps?.Map);
    };

    const script = document.createElement('script');
    script.dataset.kmGoogleMaps = 'true';
    script.async = true;
    script.defer = true;
    script.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(trimmedKey)}` +
      `&libraries=places,geometry&v=weekly&callback=${callbackName}`;

    script.onerror = () => {
      clearTimeout(timeoutId);
      delete window[callbackName];
      googleLoadPromise = null;
      resolve(false);
    };

    document.head.appendChild(script);
  });

  return googleLoadPromise;
}

export function createPinIcon() {
  if (!isLeafletAvailable()) return null;
  return window.L.divIcon({
    className: 'custom-loc-pin',
    html: '<div style="width:26px;height:26px;border-radius:50%;background:rgba(217,174,97,.32);display:grid;place-items:center;box-shadow:0 0 0 0 rgba(217,174,97,.5)"><div style="width:11px;height:11px;border-radius:50%;background:#e8c17c;border:2px solid #2b2118"></div></div>',
    iconSize: [26, 26],
    iconAnchor: [13, 13]
  });
}

export function getLandCoverStyle(landCover) {
  const tier = landCover?.tier;

  if (tier === 'ambiguous') {
    return {
      tier: 'ambiguous',
      strokeColor: '#92400e',
      fillColor: '#f59e0b',
      polyStroke: '#f59e0b',
      polyFill: '#fbbf24',
      polyOpacity: 0.22,
      dashArray: '8 6',
      pulse: false,
      featureColor: '#f59e0b',
      tooltipText: `⚠️ Uncertain land cover (${landCover.confidence ?? 50}% confidence) — Click to verify`
    };
  }

  if (tier === 'hard_block' || landCover?.primaryType === 'buildings' || landCover?.primaryType === 'water') {
    const isWater = landCover?.primaryType === 'water' && !landCover?.hasBuilding;
    return {
      tier: 'hard_block',
      strokeColor: '#7f1d1d',
      fillColor: '#ef4444',
      polyStroke: '#ef4444',
      polyFill: '#ef4444',
      polyOpacity: 0.30,
      dashArray: null,
      pulse: true,
      featureColor: '#ef4444',
      tooltipText: isWater
        ? '🚫 Water Body Detected — Scan Blocked (Click for details)'
        : '🚫 Non-Farm / Buildings Detected — Scan Blocked (Click for details)'
    };
  }

  if (tier === 'partial' || landCover?.primaryType === 'mixed') {
    return {
      tier: tier || 'partial',
      strokeColor: '#1e3823',
      fillColor: '#4d7a52',
      polyStroke: '#3f6b45',
      polyFill: '#4d7a52',
      polyOpacity: 0.22,
      dashArray: null,
      pulse: false,
      featureColor: '#f59e0b',
      tooltipText: `🌾 Farm Land (Excluded ${landCover?.excludedPercent || landCover?.nonFarmPercent || 0}% non-crop feature)`
    };
  }

  if (landCover) {
    return {
      tier: tier || 'valid',
      strokeColor: '#1e3823',
      fillColor: '#4d7a52',
      polyStroke: '#3f6b45',
      polyFill: '#4d7a52',
      polyOpacity: 0.22,
      dashArray: '6 5',
      pulse: false,
      featureColor: '#f59e0b',
      tooltipText: '🌾 Agricultural Farm Land (Click for details)'
    };
  }

  return {
    tier: null,
    strokeColor: '#2b2118',
    fillColor: '#e8c17c',
    polyStroke: '#e8c17c',
    polyFill: '#d9ae61',
    polyOpacity: 0.16,
    dashArray: '6 5',
    pulse: false,
    featureColor: '#e8c17c',
    tooltipText: 'Traced Area'
  };
}

export function initLocationMap(containerId, center = [29.6857, 76.9905], onLocationChange, options = {}) {
  const el = typeof containerId === 'string' ? document.getElementById(containerId) : containerId;
  if (!el) return { map: null, marker: null, provider: null };

  if (!options.forceLeaflet && isGoogleMapsAvailable()) {
    el.innerHTML = '';
    const gmaps = window.google.maps;
    const position = { lat: center[0], lng: center[1] };

    const map = new gmaps.Map(el, {
      center: position,
      zoom: 13,
      mapTypeId: 'hybrid',
      mapTypeControl: true,
      mapTypeControlOptions: {
        position: gmaps.ControlPosition?.TOP_RIGHT
      },
      streetViewControl: false,
      fullscreenControl: true,
      gestureHandling: 'cooperative'
    });
    map._kmProvider = 'google';
    map._kmContainer = el;

    const marker = new gmaps.Marker({
      position,
      map,
      title: 'Selected field',
      icon: {
        path: gmaps.SymbolPath.CIRCLE,
        scale: 8,
        fillColor: '#e8c17c',
        fillOpacity: 1,
        strokeColor: '#2b2118',
        strokeWeight: 2.5
      }
    });
    marker._kmProvider = 'google';

    map.addListener('click', (e) => {
      if (onLocationChange && e?.latLng) {
        onLocationChange(e.latLng.lat(), e.latLng.lng());
      }
    });

    return { map, marker, provider: 'google' };
  }

  if (!isLeafletAvailable()) return { map: null, marker: null, provider: null };
  const L = window.L;
  el.innerHTML = '';

  const map = L.map(el, { zoomControl: true, scrollWheelZoom: false }).setView(center, 12);
  map._kmProvider = 'leaflet';
  L.tileLayer(ESRI_TILES_URL, { maxZoom: 19, attribution: 'Esri, Maxar' }).addTo(map);
  map.attributionControl.setPrefix(false);

  const icon = createPinIcon();
  const marker = L.marker(center, { icon }).addTo(map);
  marker._kmProvider = 'leaflet';

  map.on('click', (e) => {
    if (onLocationChange) {
      onLocationChange(e.latlng.lat, e.latlng.lng);
    }
  });

  return { map, marker, provider: 'leaflet' };
}

export function initTraceMap(containerId, center = [29.6857, 76.9905], onMapClick, options = {}) {
  const el = typeof containerId === 'string' ? document.getElementById(containerId) : containerId;
  if (!el) return null;

  if (!options.forceLeaflet && isGoogleMapsAvailable()) {
    el.innerHTML = '';
    const gmaps = window.google.maps;
    const map = new gmaps.Map(el, {
      center: { lat: center[0], lng: center[1] },
      zoom: 16,
      mapTypeId: 'hybrid',
      mapTypeControl: true,
      mapTypeControlOptions: {
        position: gmaps.ControlPosition?.TOP_RIGHT
      },
      streetViewControl: false,
      fullscreenControl: true,
      gestureHandling: 'cooperative',
      clickableIcons: false
    });
    map._kmProvider = 'google';
    map._kmContainer = el;

    map.addListener('click', (e) => {
      if (onMapClick && e?.latLng) {
        onMapClick(e.latLng.lat(), e.latLng.lng());
      }
    });

    return map;
  }

  if (!isLeafletAvailable()) return null;
  const L = window.L;
  el.innerHTML = '';

  const map = L.map(el, { zoomControl: true, scrollWheelZoom: false }).setView(center, 15);
  map._kmProvider = 'leaflet';
  L.tileLayer(ESRI_TILES_URL, { maxZoom: 19, attribution: 'Esri, Maxar' }).addTo(map);
  map.attributionControl.setPrefix(false);

  map.on('click', (e) => {
    if (onMapClick) {
      onMapClick(e.latlng.lat, e.latlng.lng);
    }
  });

  return map;
}

export function destroyMap(map) {
  if (!map) return;
  try {
    if (isGoogleMapInstance(map)) {
      window.google?.maps?.event?.clearInstanceListeners?.(map);
      if (map._kmContainer) map._kmContainer.innerHTML = '';
    } else if (typeof map.remove === 'function') {
      map.remove();
    }
  } catch {
    // Ignore cleanup errors
  }
}

export function setMapView(map, lat, lon, zoom = null) {
  if (!map) return;
  if (isGoogleMapInstance(map)) {
    map.setCenter({ lat, lng: lon });
    if (zoom != null && typeof map.setZoom === 'function') {
      map.setZoom(zoom);
    }
    return;
  }
  if (typeof map.setView === 'function') {
    const targetZoom = zoom != null ? zoom : (typeof map.getZoom === 'function' ? map.getZoom() : 12);
    map.setView([lat, lon], targetZoom);
  }
}

export function moveMarker(marker, lat, lon) {
  if (!marker) return;
  if (marker._kmProvider === 'google' || typeof marker.setPosition === 'function') {
    marker.setPosition({ lat, lng: lon });
    return;
  }
  if (typeof marker.setLatLng === 'function') {
    marker.setLatLng([lat, lon]);
  }
}

export function resizeMap(map) {
  if (!map) return;
  if (isGoogleMapInstance(map)) {
    window.google?.maps?.event?.trigger?.(map, 'resize');
    return;
  }
  if (typeof map.invalidateSize === 'function') {
    map.invalidateSize();
  }
}

function clearLayer(map, layer) {
  if (!layer) return;
  try {
    if (layer._kmPulseTimer) {
      clearInterval(layer._kmPulseTimer);
      layer._kmPulseTimer = null;
    }
    if (layer._kmExtraOverlays) {
      layer._kmExtraOverlays.forEach((ov) => clearLayer(map, ov));
      layer._kmExtraOverlays = null;
    }
    if (layer._kmInfoWindow && typeof layer._kmInfoWindow.close === 'function') {
      layer._kmInfoWindow.close();
    }
    if (typeof layer.setMap === 'function') {
      layer.setMap(null);
    } else if (map && typeof map.removeLayer === 'function') {
      map.removeLayer(layer);
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Synchronizes map corner markers, polygon styling (3-tier alert UX), and detected OSM footprint overlays.
 */
export function syncTraceLayers(
  map,
  points,
  currentMarkers = [],
  currentPolygon = null,
  landCover = null,
  onPolygonClick = null,
  currentFootprints = []
) {
  if (!map) return { markers: [], polygon: null, footprints: [] };

  (currentMarkers || []).forEach((m) => clearLayer(map, m));
  (currentFootprints || []).forEach((f) => clearLayer(map, f));
  clearLayer(map, currentPolygon);

  const style = getLandCoverStyle(landCover);
  const osmFootprints = landCover?.osmFootprints || {};
  const buildingPolys = Array.isArray(osmFootprints.buildings) ? osmFootprints.buildings : [];
  const roadPaths = Array.isArray(osmFootprints.roads) ? osmFootprints.roads : [];
  const waterPolys = Array.isArray(osmFootprints.water) ? osmFootprints.water : [];

  if (isGoogleMapInstance(map)) {
    const gmaps = window.google.maps;
    const newMarkers = (points || []).map((pt) => {
      return new gmaps.Marker({
        position: { lat: pt[0], lng: pt[1] },
        map,
        clickable: false,
        icon: {
          path: gmaps.SymbolPath.CIRCLE,
          scale: 6,
          strokeColor: style.strokeColor,
          strokeWeight: 2,
          fillColor: style.fillColor,
          fillOpacity: 1
        }
      });
    });

    let newPolygon = null;
    const newFootprints = [];

    if (points && points.length >= 3) {
      const path = points.map((pt) => ({ lat: pt[0], lng: pt[1] }));
      newPolygon = new gmaps.Polygon({
        paths: path,
        strokeColor: style.polyStroke,
        strokeOpacity: style.tier === 'ambiguous' ? 0.25 : 0.95,
        strokeWeight: 2.5,
        fillColor: style.polyFill,
        fillOpacity: style.polyOpacity,
        map
      });

      // Dashed amber/yellow outline overlay for Tier 3 ambiguous polygons on Google Maps
      if (style.tier === 'ambiguous' && typeof gmaps.Polyline === 'function') {
        const closedPath = [...path, path[0]];
        const dashOverlay = new gmaps.Polyline({
          path: closedPath,
          strokeOpacity: 0,
          icons: [
            {
              icon: {
                path: 'M 0,-1 0,1',
                strokeOpacity: 1,
                strokeColor: style.polyStroke,
                strokeWeight: 3,
                scale: 3
              },
              offset: '0',
              repeat: '14px'
            }
          ],
          clickable: false,
          map
        });
        newPolygon._kmExtraOverlays = [dashOverlay];
      }

      // Pulsing crimson opacity animation for Tier 1 hard block on Google Maps
      if (style.pulse && typeof newPolygon.setOptions === 'function' && typeof setInterval === 'function') {
        let high = false;
        newPolygon._kmPulseTimer = setInterval(() => {
          high = !high;
          newPolygon.setOptions({
            fillOpacity: high ? 0.42 : 0.18,
            strokeWeight: high ? 3.5 : 2.2
          });
        }, 700);
      }

      if (typeof gmaps.InfoWindow === 'function') {
        const info = new gmaps.InfoWindow({
          content: `<div style="font-size:12px;font-weight:600;color:#1b281e;padding:2px 4px">${style.tooltipText}</div>`
        });
        newPolygon._kmInfoWindow = info;
        newPolygon.addListener('mouseover', (e) => {
          if (e?.latLng) {
            info.setPosition(e.latLng);
            info.open({ map });
          }
        });
        newPolygon.addListener('mouseout', () => info.close());
      }

      if (onPolygonClick) {
        newPolygon.addListener('click', () => {
          onPolygonClick();
        });
      }

      // Highlight detected OSM building/road/water footprints inside polygon
      if (style.tier === 'hard_block' || style.tier === 'partial') {
        const fColor = style.featureColor;
        buildingPolys.concat(waterPolys).forEach((ring) => {
          if (ring.length >= 3) {
            newFootprints.push(
              new gmaps.Polygon({
                paths: ring.map((c) => ({ lat: c[0], lng: c[1] })),
                strokeColor: fColor,
                strokeWeight: 2,
                fillColor: fColor,
                fillOpacity: 0.45,
                clickable: false,
                map
              })
            );
          }
        });
        if (typeof gmaps.Polyline === 'function') {
          roadPaths.forEach((line) => {
            if (line.length >= 2) {
              newFootprints.push(
                new gmaps.Polyline({
                  path: line.map((c) => ({ lat: c[0], lng: c[1] })),
                  strokeColor: fColor,
                  strokeWeight: 3.5,
                  strokeOpacity: 0.9,
                  clickable: false,
                  map
                })
              );
            }
          });
        }
      }
    }

    return { markers: newMarkers, polygon: newPolygon, footprints: newFootprints };
  }

  if (!isLeafletAvailable()) {
    return { markers: [], polygon: null, footprints: [] };
  }
  const L = window.L;

  const newMarkers = (points || []).map((pt) => {
    return L.circleMarker(pt, {
      radius: 5,
      color: style.strokeColor,
      weight: 2,
      fillColor: style.fillColor,
      fillOpacity: 1
    }).addTo(map);
  });

  let newPolygon = null;
  const newFootprints = [];

  if (points && points.length >= 3) {
    newPolygon = L.polygon(points, {
      color: style.polyStroke,
      weight: style.pulse ? 3 : 2.2,
      dashArray: style.dashArray || undefined,
      fillColor: style.polyFill,
      fillOpacity: style.polyOpacity,
      className: style.pulse ? 'km-poly-pulse' : ''
    }).addTo(map);

    if (typeof newPolygon.bindTooltip === 'function') {
      newPolygon.bindTooltip(style.tooltipText, { sticky: true, className: 'map-land-tooltip' });
    }

    if (onPolygonClick) {
      newPolygon.on('click', (e) => {
        if (L.DomEvent && L.DomEvent.stopPropagation) {
          L.DomEvent.stopPropagation(e);
        }
        onPolygonClick();
      });
    }

    if (style.tier === 'hard_block' || style.tier === 'partial') {
      const fColor = style.featureColor;
      buildingPolys.concat(waterPolys).forEach((ring) => {
        if (ring.length >= 3) {
          newFootprints.push(
            L.polygon(ring, {
              color: fColor,
              weight: 2,
              fillColor: fColor,
              fillOpacity: 0.45
            }).addTo(map)
          );
        }
      });
      roadPaths.forEach((line) => {
        if (line.length >= 2 && typeof L.polyline === 'function') {
          newFootprints.push(
            L.polyline(line, {
              color: fColor,
              weight: 3.5,
              opacity: 0.9
            }).addTo(map)
          );
        }
      });
    }
  }

  return { markers: newMarkers, polygon: newPolygon, footprints: newFootprints };
}

export function fitBounds(map, points, padding = [40, 40]) {
  if (!map || !points || points.length < 2) return;
  try {
    if (isGoogleMapInstance(map)) {
      const gmaps = window.google.maps;
      const bounds = new gmaps.LatLngBounds();
      points.forEach((pt) => bounds.extend({ lat: pt[0], lng: pt[1] }));
      const pad = Array.isArray(padding) ? Math.max(...padding) : Number(padding) || 40;
      map.fitBounds(bounds, pad);
      return;
    }
    if (!isLeafletAvailable()) return;
    const L = window.L;
    map.fitBounds(L.latLngBounds(points), { padding });
  } catch {
    // Ignore invalid bounds
  }
}

/**
 * Searches places via Google Maps Places Autocomplete + Geocoder when available.
 * Returns null if Google Places/Geocoder is unavailable or fails so callers can fall back.
 */
export async function searchGooglePlaces(query) {
  if (!isGoogleMapsAvailable() || !query || query.trim().length < 2) return null;
  const gmaps = window.google.maps;
  if (!gmaps.places?.AutocompleteService || !gmaps.Geocoder) return null;

  try {
    const autoSvc = new gmaps.places.AutocompleteService();
    const predictions = await new Promise((resolve) => {
      autoSvc.getPlacePredictions(
        {
          input: query.trim(),
          componentRestrictions: { country: 'in' }
        },
        (preds, status) => {
          if (status === gmaps.places.PlacesServiceStatus.OK && Array.isArray(preds)) {
            resolve(preds.slice(0, 6));
          } else {
            resolve(null);
          }
        }
      );
    });

    if (!predictions || !predictions.length) return null;

    const geocoder = new gmaps.Geocoder();
    const resolved = await Promise.all(
      predictions.map(
        (pred) =>
          new Promise((res) => {
            geocoder.geocode({ placeId: pred.place_id }, (results, status) => {
              if (status !== 'OK' || !results?.[0]?.geometry?.location) {
                res(null);
                return;
              }
              const loc = results[0].geometry.location;
              const comps = results[0].address_components || [];
              const stateComp = comps.find((c) => c.types?.includes('administrative_area_level_1'));
              const countryComp = comps.find((c) => c.types?.includes('country'));
              res({
                name: pred.structured_formatting?.main_text || pred.description,
                admin1: stateComp?.long_name || pred.structured_formatting?.secondary_text || '',
                country: countryComp?.long_name || 'India',
                latitude: loc.lat(),
                longitude: loc.lng()
              });
            });
          })
      )
    );

    const valid = resolved.filter(Boolean);
    return valid.length ? valid : null;
  } catch {
    return null;
  }
}

/**
 * Reverse geocodes coordinates using Google Maps Geocoder when available.
 * Returns null if unavailable or unsuccessful so callers can fall back cleanly.
 */
export async function reverseGeocodeGoogle(lat, lon) {
  if (!isGoogleMapsAvailable() || !window.google.maps.Geocoder) return null;
  const geocoder = new window.google.maps.Geocoder();

  try {
    return await new Promise((resolve) => {
      geocoder.geocode({ location: { lat, lng: lon } }, (results, status) => {
        if (status !== 'OK' || !Array.isArray(results) || !results.length) {
          resolve(null);
          return;
        }
        const comps = results[0].address_components || [];
        const locality =
          comps.find((c) => c.types?.includes('locality'))?.long_name ||
          comps.find((c) => c.types?.includes('sublocality_level_1'))?.long_name ||
          comps.find((c) => c.types?.includes('administrative_area_level_3'))?.long_name ||
          comps.find((c) => c.types?.includes('administrative_area_level_2'))?.long_name;
        const state = comps.find((c) => c.types?.includes('administrative_area_level_1'))?.long_name;
        const label = [locality, state].filter(Boolean).join(', ');
        resolve(label || results[0].formatted_address || null);
      });
    });
  } catch {
    return null;
  }
}
