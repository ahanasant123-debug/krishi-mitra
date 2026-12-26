import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isGoogleMapsAvailable,
  isGoogleMapInstance,
  initLocationMap,
  initTraceMap,
  syncTraceLayers,
  setMapView,
  moveMarker,
  fitBounds
} from '../src/modules/map.js';

function createMockContainer() {
  return { innerHTML: '' };
}

function createGoogleMapsMock() {
  const listeners = new Map();

  class MockMap {
    constructor(el, opts) {
      this.el = el;
      this.opts = opts;
      this.center = opts.center;
      this.zoom = opts.zoom;
      this.fittedBounds = null;
      this.listeners = {};
    }
    addListener(event, cb) {
      this.listeners[event] = cb;
      listeners.set(event, cb);
      return { remove() {} };
    }
    setCenter(center) {
      this.center = center;
    }
    setZoom(zoom) {
      this.zoom = zoom;
    }
    fitBounds(bounds, padding) {
      this.fittedBounds = { bounds, padding };
    }
  }

  class MockMarker {
    constructor(opts) {
      this.opts = opts;
      this.position = opts.position;
      this.map = opts.map;
    }
    setPosition(pos) {
      this.position = pos;
    }
    setMap(m) {
      this.map = m;
    }
  }

  class MockPolygon {
    constructor(opts) {
      this.opts = opts;
      this.map = opts.map;
      this.listeners = {};
    }
    addListener(event, cb) {
      this.listeners[event] = cb;
    }
    setMap(m) {
      this.map = m;
    }
  }

  class MockLatLngBounds {
    constructor() {
      this.points = [];
    }
    extend(pt) {
      this.points.push(pt);
    }
  }

  class MockInfoWindow {
    constructor(opts) {
      this.opts = opts;
      this.opened = false;
    }
    setPosition(pos) {
      this.position = pos;
    }
    open() {
      this.opened = true;
    }
    close() {
      this.opened = false;
    }
  }

  return {
    Map: MockMap,
    Marker: MockMarker,
    Polygon: MockPolygon,
    LatLngBounds: MockLatLngBounds,
    InfoWindow: MockInfoWindow,
    SymbolPath: { CIRCLE: 0 },
    ControlPosition: { TOP_RIGHT: 3 },
    event: {
      clearInstanceListeners() {},
      trigger() {}
    }
  };
}

describe('Google Maps & Dual-Provider GIS Adapter Tests', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  beforeEach(() => {
    const containers = {
      locMap: createMockContainer(),
      traceMap: createMockContainer()
    };
    globalThis.document = {
      getElementById(id) {
        return containers[id] || null;
      }
    };
    globalThis.window = {
      google: {
        maps: createGoogleMapsMock()
      }
    };
  });

  afterEach(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  });

  test('detects Google Maps availability and initializes hybrid location map', () => {
    assert.equal(isGoogleMapsAvailable(), true);

    let clicked = null;
    const { map, marker, provider } = initLocationMap('locMap', [29.6857, 76.9905], (lat, lon) => {
      clicked = [lat, lon];
    });

    assert.equal(provider, 'google');
    assert.equal(isGoogleMapInstance(map), true);
    assert.equal(map.opts.mapTypeId, 'hybrid');
    assert.deepEqual(marker.position, { lat: 29.6857, lng: 76.9905 });

    setMapView(map, 28.6139, 77.209, 14);
    moveMarker(marker, 28.6139, 77.209);
    assert.deepEqual(map.center, { lat: 28.6139, lng: 77.209 });
    assert.equal(map.zoom, 14);
    assert.deepEqual(marker.position, { lat: 28.6139, lng: 77.209 });

    map.listeners.click({
      latLng: { lat: () => 29.7, lng: () => 77.0 }
    });
    assert.deepEqual(clicked, [29.7, 77.0]);
  });

  test('initializes Google trace map, syncs land-cover styled polygon, and fits bounds', () => {
    const map = initTraceMap('traceMap', [29.6857, 76.9905], () => {});
    assert.equal(isGoogleMapInstance(map), true);
    assert.equal(map.opts.clickableIcons, false);

    const pts = [
      [29.685, 76.99],
      [29.686, 76.99],
      [29.686, 76.991],
      [29.685, 76.991]
    ];

    let polygonClicked = false;
    const { markers, polygon } = syncTraceLayers(
      map,
      pts,
      [],
      null,
      { primaryType: 'farmland' },
      () => {
        polygonClicked = true;
      }
    );

    assert.equal(markers.length, 4);
    assert.ok(polygon);
    assert.equal(polygon.opts.strokeColor, '#3f6b45');
    assert.equal(polygon.opts.paths.length, 4);

    polygon.listeners.click();
    assert.equal(polygonClicked, true);

    fitBounds(map, pts, [40, 40]);
    assert.ok(map.fittedBounds);
    assert.equal(map.fittedBounds.bounds.points.length, 4);
    assert.equal(map.fittedBounds.padding, 40);

    // Re-sync with buildings style clears previous markers/polygon
    const next = syncTraceLayers(map, pts, markers, polygon, { primaryType: 'buildings' });
    assert.equal(markers[0].map, null);
    assert.equal(polygon.map, null);
    assert.equal(next.polygon.opts.strokeColor, '#ef4444');
  });
});

