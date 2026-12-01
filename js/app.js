/**
 * KDE Beda Level — Clean Upload, Datum Fix & Leaflet Plot Engine
 * Copyright © CPDG Johor
 */

var points = [];
var legs = [];
var lotPolygons = [];
var datumPoints = [];
var selectedLegIndex = null;
var pickDatumMode = false;
var pickLotMode = false;
var manualLotNodes = [];
var inspectedStationId = null;
var toastTimer = null;

/* Leaflet Map & Layers */
var map = null;
var activeTileLayer = null;
var currentBasemap = 'none';
var basemapAlpha = 0.85;

var lotPolygonsLayer = null;
var surveyLinesLayer = null;
var lineLabelsLayer = null;
var stationsLayer = null;

const TILE_PROVIDERS = {
  google_sat: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
  google_streets: 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
  esri_sat: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}.jpg',
  osm: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
};

window.onload = function() {
  setupDragAndDrop();
  setupKeyboardListeners();
  setupResizableSidebar();

  var crsDropdown = document.getElementById('crsSelect');
  if (crsDropdown) crsDropdown.value = 'johor_gdm2000';

  try {
    initLeafletMap();
  } catch (err) {
    console.warn("Leaflet init warning:", err);
    showToast("Map library still loading or offline—data parser ready.", "warning");
  }

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
};

function initLeafletMap() {
  if (typeof L === 'undefined') {
    showToast("Leaflet map library could not load from CDN. Check internet connection.", "error");
    return;
  }
  map = L.map('cadMap', {
    zoomControl: false,
    attributionControl: false,
    maxZoom: 22
  }).setView([1.4655, 103.7578], 17);

  lotPolygonsLayer = L.layerGroup().addTo(map);
  surveyLinesLayer = L.layerGroup().addTo(map);
  lineLabelsLayer = L.layerGroup().addTo(map);
  stationsLayer = L.layerGroup().addTo(map);

  setBasemap('none');

  map.on('click', function() {
    clearSelections();
  });

  map.on('zoomend', function() {
    updateRotatedLineLabels();
  });
}

function setBasemap(type) {
  currentBasemap = type;
  var mapDiv = document.getElementById('cadMap');
  var copyDiv = document.getElementById('canvasCopyright');

  if (activeTileLayer) {
    map.removeLayer(activeTileLayer);
    activeTileLayer = null;
  }

  if (type === 'pelan_akui') {
    mapDiv.classList.add('pelan-akui-bg');
    if (copyDiv) copyDiv.classList.add('pa-mode');
  } else {
    mapDiv.classList.remove('pelan-akui-bg');
    if (copyDiv) copyDiv.classList.remove('pa-mode');

    if (TILE_PROVIDERS[type]) {
      activeTileLayer = L.tileLayer(TILE_PROVIDERS[type], {
        maxZoom: 22,
        maxNativeZoom: 20,
        opacity: basemapAlpha
      }).addTo(map);
      activeTileLayer.bringToBack();
    }
  }

  renderMapLayers();
}

function changeBasemapOpacity(val) {
  basemapAlpha = parseInt(val, 10) / 100.0;
  if (activeTileLayer) activeTileLayer.setOpacity(basemapAlpha);
}

function isLightSheet() {
  return currentBasemap === 'pelan_akui';
}


/* ==========================================================================
   KPUP BIL. 6/2009 (.TPS) PARSER & MULTI-LOT RECONSTRUCTION ENGINE (v7)
   ========================================================================== */

var tpsCircuits = [];
var tpsLots = [];
var tpsControlPts = [];

function parseTpsBlocks(lines) {
  var circuits = [];
  var lots = [];
  var controls = [];

  var i = 0;
  while (i < lines.length) {
    var line = lines[i].trim();
    if (!line || line.startsWith('#')) { i++; continue; }

    var parts = line.split(',').map(s => s.trim());
    var recType = parts[0].toUpperCase();

    if (recType === 'T' && parts.length >= 2) {
      var circuitId = parts[1];
      var nodes = [];
      i++;
      while (i < lines.length && lines[i].trim().toUpperCase() !== 'END') {
        var row = lines[i].trim();
        if (row) {
          row.split(',').forEach(tok => {
            var id = tok.trim();
            if (id) nodes.push(id);
          });
        }
        i++;
      }
      if (nodes.length >= 2) circuits.push({ id: circuitId, nodes: nodes });
    } else if (recType === 'L' && parts.length >= 2) {
      var lotNo = parts[1];
      var state = parts[2] || '';
      var district = parts[3] || '';
      var mukim = parts[4] || '';
      var section = parts[5] || '';
      var officialArea = parts[6] ? parseFloat(parts[6]) : null;
      var upi = [state, district, mukim, section].filter(Boolean).join('/');
      var nodes = [];
      i++;
      while (i < lines.length && lines[i].trim().toUpperCase() !== 'END') {
        var rowL = lines[i].trim();
        if (rowL) {
          rowL.split(',').forEach(tok => {
            var id = tok.trim();
            if (id) nodes.push(id);
          });
        }
        i++;
      }
      if (nodes.length >= 3) {
        if (nodes[0] !== nodes[nodes.length - 1]) nodes.push(nodes[0]);
        lots.push({
          label: `LOT ${lotNo}`,
          lotNo: lotNo,
          upi: upi,
          officialArea: (!isNaN(officialArea) && officialArea > 0) ? officialArea : null,
          nodes: nodes
        });
      }
    } else if (recType === 'K' && parts.length >= 2) {
      var stnId = parts[1];
      var fixFlag = (parts[2] || 'P').toUpperCase();
      i++;
      while (i < lines.length && lines[i].trim().toUpperCase() !== 'END') {
        var rowK = lines[i].trim();
        if (rowK) {
          var kParts = rowK.split(',').map(s => s.trim());
          var eVal = parseFloat(kParts[0]);
          var nVal = parseFloat(kParts[1]);
          var mType = kParts[2] || 'BKL';
          if (!isNaN(eVal) && !isNaN(nVal)) {
            controls.push({ id: stnId, e: eVal, n: nVal, markType: mType, fixFlag: fixFlag });
          }
        }
        i++;
      }
    }
    i++;
  }

  return { circuits: circuits, lots: lots, controls: controls };
}

function isBoundaryStoneId(id) {
  var pt = points.find(p => p.id === id);
  if (!pt || !pt.markType) return false;
  var u = pt.markType.toUpperCase();
  return u === 'BKL' || u === 'PKL' || u === 'BKB' || u === 'PKB' || u === 'PL' || u === 'TT' || u.startsWith('PPBL');
}

function getBoundaryStonePoints() {
  var travDeg = {};
  legs.forEach(l => {
    if (l.layer === 'traverse' || l.layer === 'tie') {
      travDeg[l.from] = (travDeg[l.from] || 0) + 1;
      travDeg[l.to] = (travDeg[l.to] || 0) + 1;
    }
  });

  return points.filter(p => {
    if (!p.markType) return false;
    var u = p.markType.toUpperCase();
    if (u === 'BKL' || u === 'PKL' || u === 'BKB' || u === 'PKB' || u === 'PL' || u === 'TT') return true;
    if (u.startsWith('PPBL')) {
      var inPo = legs.some(l => l.layer === 'po' && (l.from === p.id || l.to === p.id));
      return (travDeg[p.id] || 0) <= 1 || inPo;
    }
    return false;
  });
}

function materializeLotEdges(polygonsList) {
  // Remove any previously auto-generated lot edges
  legs = legs.filter(l => l.layer !== 'lot');
  if (!polygonsList || polygonsList.length === 0) return;
  var pad = n => String(n).padStart(2, '0');
  var seenEdges = new Set();

  polygonsList.forEach(lot => {
    var cycleNodes = lot.nodes;
    if (!cycleNodes || cycleNodes.length < 4) return;
    for (var i = 0; i < cycleNodes.length - 1; i++) {
      var u = cycleNodes[i];
      var v = cycleNodes[i + 1];
      var edgeKey = [u, v].sort().join('<->');
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);

      var p1 = points.find(p => p.id === u);
      var p2 = points.find(p => p.id === v);
      if (!p1 || !p2) continue;

      var dE = p2.e - p1.e;
      var dN = p2.n - p1.n;
      var distM = Math.hypot(dE, dN);
      var decDeg = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;

      var deg = Math.floor(decDeg);
      var remMin = (decDeg - deg) * 60;
      var min = Math.floor(remMin);
      var sec = Math.round((remMin - min) * 60);
      if (sec === 60) { sec = 0; min += 1; }
      if (min === 60) { min = 0; deg = (deg + 1) % 360; }

      legs.push({
        from: u, to: v, deg: deg, min: min, sec: sec,
        dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
        dist: distM, obsCode: lot.lotNo || 'LOT', layer: 'lot',
        p1: p1, p2: p2
      });
    }
  });
}

function computePolygonArea(nodes) {
  var ptsList = nodes.map(id => points.find(p => p.id === id)).filter(Boolean);
  if (ptsList.length < 4) return 0;
  var n = ptsList.length - 1;
  var sum = 0;
  for (var i = 0; i < n; i++) {
    var j = (i + 1) % n;
    sum += (ptsList[i].e * ptsList[j].n) - (ptsList[j].e * ptsList[i].n);
  }
  return Math.abs(sum) / 2.0;
}

function sortNodesClockwise(nodeIds) {
  var unique = [...new Set(nodeIds)];
  var ptsList = unique.map(id => points.find(p => p.id === id)).filter(Boolean);
  if (ptsList.length < 3) return [];
  var cE = ptsList.reduce((acc, p) => acc + p.e, 0) / ptsList.length;
  var cN = ptsList.reduce((acc, p) => acc + p.n, 0) / ptsList.length;
  ptsList.sort((a, b) => {
    var azA = (Math.atan2(a.e - cE, a.n - cN) + 2 * Math.PI) % (2 * Math.PI);
    var azB = (Math.atan2(b.e - cE, b.n - cN) + 2 * Math.PI) % (2 * Math.PI);
    return azA - azB;
  });
  var res = ptsList.map(p => p.id);
  res.push(res[0]);
  return res;
}

function autoBuildLotFromSurvey() {
  // Priority 0: Authoritative .TPS L-Blocks (KPUP Bil. 6/2009)
  if (tpsLots.length > 0) {
    var validTpsLots = tpsLots.filter(l =>
      l.nodes.length >= 4 && l.nodes.every(id => points.some(p => p.id === id))
    );
    if (validTpsLots.length > 0) {
      lotPolygons = validTpsLots.map(l => ({
        label: l.label,
        lotNo: l.lotNo,
        upi: l.upi,
        officialArea: l.officialArea,
        nodes: l.nodes.slice()
      }));
      materializeLotEdges(lotPolygons);
      return lotPolygons;
    }
  }

  var poLegs = legs.filter(l => l.layer === 'po');
  var subLegs = legs.filter(l => l.layer === 'subdiv');
  var allStones = getBoundaryStonePoints();
  var newStones = points.filter(p => {
    var u = (p.markType || '').toUpperCase();
    return u === 'BKB' || u === 'PKB' || u === 'TT';
  });

  // Stage 1: Multi-lot BKB clustering with parallel road-reserve splitting (e.g. PUBLJ736_2022)
  if (newStones.length >= 6) {
    // Build proximity clusters of NEW_STONE marks (threshold 85m)
    var visitedNew = new Set();
    var clusters = [];
    newStones.forEach(st => {
      if (visitedNew.has(st.id)) return;
      var comp = [];
      var stack = [st];
      visitedNew.add(st.id);
      while (stack.length > 0) {
        var curr = stack.pop();
        comp.push(curr);
        newStones.forEach(other => {
          if (!visitedNew.has(other.id) && Math.hypot(other.e - curr.e, other.n - curr.n) <= 85.0) {
            visitedNew.add(other.id);
            stack.push(other);
          }
        });
      }
      if (comp.length >= 3) clusters.push(comp);
    });

    // Check each cluster for internal parallel road corridors (|dBg| <= 0.1 deg, width 10m..35m)
    var splitClusters = [];
    clusters.forEach(comp => {
      var sortedIds = sortNodesClockwise(comp.map(p => p.id));
      var edges = [];
      for (var i = 0; i < sortedIds.length - 1; i++) {
        var p1 = points.find(p => p.id === sortedIds[i]);
        var p2 = points.find(p => p.id === sortedIds[i + 1]);
        if (!p1 || !p2) continue;
        var len = Math.hypot(p2.e - p1.e, p2.n - p1.n);
        var az = (Math.atan2(p2.e - p1.e, p2.n - p1.n) * 180 / Math.PI + 360) % 360;
        if (len >= 25.0) edges.push({ idx: i, u: p1, v: p2, len: len, az: az });
      }

      var roadSplit = null;
      for (var a = 0; a < edges.length; a++) {
        for (var b = a + 1; b < edges.length; b++) {
          var e1 = edges[a], e2 = edges[b];
          var diff = Math.abs(((e1.az - e2.az + 540) % 360) - 180);
          var antiDiff = Math.abs(((e1.az - (e2.az + 180) + 540) % 360) - 180);
          if (Math.min(diff, antiDiff) <= 0.15) {
            // Perpendicular distance between parallel edges
            var ux = (e1.v.e - e1.u.e) / e1.len;
            var uy = (e1.v.n - e1.u.n) / e1.len;
            var perpDist = Math.abs((e2.u.e - e1.u.e) * uy - (e2.u.n - e1.u.n) * ux);
            if (perpDist >= 10.0 && perpDist <= 35.0) {
              roadSplit = { e1: e1, e2: e2, ux: ux, uy: uy };
              break;
            }
          }
        }
        if (roadSplit) break;
      }

      if (roadSplit) {
        var midE = (roadSplit.e1.u.e + roadSplit.e2.u.e) / 2;
        var midN = (roadSplit.e1.u.n + roadSplit.e2.u.n) / 2;
        var sideA = [], sideB = [];
        comp.forEach(p => {
          var s = (p.e - midE) * roadSplit.uy - (p.n - midN) * roadSplit.ux;
          if (s >= 0) sideA.push(p); else sideB.push(p);
        });
        if (sideA.length >= 3) splitClusters.push(sideA);
        if (sideB.length >= 3) splitClusters.push(sideB);
      } else {
        splitClusters.push(comp);
      }
    });

    if (splitClusters.length >= 2) {
      // Sort clusters west-to-east for consistent LOT 1, LOT 2, LOT 3 numbering
      splitClusters.sort((a, b) => {
        var avgA = a.reduce((s, p) => s + p.e, 0) / a.length;
        var avgB = b.reduce((s, p) => s + p.e, 0) / b.length;
        return avgA - avgB;
      });
      var builtLots = [];
      splitClusters.forEach((grp, idx) => {
        var cyc = sortNodesClockwise(grp.map(p => p.id));
        if (cyc.length >= 4) {
          builtLots.push({ label: `LOT ${idx + 1}`, nodes: cyc });
        }
      });
      if (builtLots.length >= 2) {
        lotPolygons = builtLots;
        materializeLotEdges(lotPolygons);
        return lotPolygons;
      }
    }
  }

  // Stage 2: PO (Code 26) + Subdivision (Code 13/23) + Unmarked TT (Code 24) Chain Closure
  var poAndSubLegs = poLegs.concat(subLegs);
  var cycle = [];

  if (poAndSubLegs.length >= 2) {
    var adj = {};
    poAndSubLegs.forEach(l => {
      if (!adj[l.from]) adj[l.from] = [];
      if (!adj[l.to]) adj[l.to] = [];
      if (!adj[l.from].includes(l.to)) adj[l.from].push(l.to);
      if (!adj[l.to].includes(l.from)) adj[l.to].push(l.from);
    });

    var visited = new Set();
    var bestComp = [];
    Object.keys(adj).forEach(startNode => {
      if (visited.has(startNode)) return;
      var comp = [];
      var stack = [startNode];
      visited.add(startNode);
      while (stack.length > 0) {
        var curr = stack.pop();
        comp.push(curr);
        (adj[curr] || []).forEach(nxt => {
          if (!visited.has(nxt)) { visited.add(nxt); stack.push(nxt); }
        });
      }
      if (comp.length > bestComp.length) bestComp = comp;
    });

    if (bestComp.length >= 3) {
      var endpoints = bestComp.filter(id => (adj[id] || []).length === 1);
      if (endpoints.length === 2) {
        // Open PO chain (e.g. PUJ882_2026: 14 - 9 - 8 - 12): bridge through outward planted/TT stones
        var chain = [endpoints[0]];
        var prev = null;
        var curr = endpoints[0];
        while (curr !== endpoints[1]) {
          var nexts = (adj[curr] || []).filter(n => n !== prev);
          if (nexts.length === 0) break;
          prev = curr;
          curr = nexts[0];
          chain.push(curr);
        }

        var pEnd = points.find(p => p.id === chain[chain.length - 1]);
        var pStart = points.find(p => p.id === chain[0]);
        if (pEnd && pStart) {
          var chordDx = pStart.e - pEnd.e;
          var chordDy = pStart.n - pEnd.n;
          var chordLen = Math.hypot(chordDx, chordDy);

          var interiorCrossSum = 0;
          for (var cIdx = 1; cIdx < chain.length - 1; cIdx++) {
            var pMid = points.find(p => p.id === chain[cIdx]);
            if (pMid) interiorCrossSum += chordDx * (pMid.n - pEnd.n) - chordDy * (pMid.e - pEnd.e);
          }

          var bridgeStones = allStones.filter(st => {
            if (chain.includes(st.id)) return false;
            var d1 = Math.hypot(st.e - pEnd.e, st.n - pEnd.n);
            var d2 = Math.hypot(st.e - pStart.e, st.n - pStart.n);
            if (d1 > chordLen * 1.15 || d2 > chordLen * 1.15) return false;
            var cross = chordDx * (st.n - pEnd.n) - chordDy * (st.e - pEnd.e);
            return (interiorCrossSum === 0) || (cross * interiorCrossSum < 0);
          });

          bridgeStones.sort((a, b) => {
            var projA = (a.e - pEnd.e) * chordDx + (a.n - pEnd.n) * chordDy;
            var projB = (b.e - pEnd.e) * chordDx + (b.n - pEnd.n) * chordDy;
            return projA - projB;
          });

          cycle = chain.concat(bridgeStones.map(s => s.id));
          var signedArea = 0;
          for (var k = 0; k < cycle.length; k++) {
            var pa = points.find(p => p.id === cycle[k]);
            var pb = points.find(p => p.id === cycle[(k + 1) % cycle.length]);
            if (pa && pb) signedArea += (pa.e * pb.n - pb.e * pa.n);
          }
          if (signedArea > 0) cycle.reverse();
          cycle.push(cycle[0]);
        }
      } else if (endpoints.length === 0 && newStones.length >= 2) {
        // Closed PO polygon with new BKB cut-line subdivision (e.g. PUBLJ806_2026: PO 3-5-7-8-9 cut by BKB 11 & 10)
        var retainedPoNodes = bestComp.filter(id => {
          var pt = points.find(p => p.id === id);
          if (!pt) return false;
          // Exclude old PO stones that sit outside the new BKB cut line
          return !newStones.some(ns => {
            var d = Math.hypot(ns.e - pt.e, ns.n - pt.n);
            return d > 1.0 && d < 25.0;
          });
        });
        var mergedIds = [...new Set(retainedPoNodes.concat(newStones.map(s => s.id)))];
        if (mergedIds.length >= 3) {
          cycle = sortNodesClockwise(mergedIds);
        }
      }
    }
  }

  // Stage 3: Fallback for Star*Net .DAT files (parent-station spur filtering)
  if (cycle.length < 4 || cycle[0] !== cycle[cycle.length - 1]) {
    var tieLegs = legs.filter(l => l.layer === 'tie');
    var cornerPts = [];

    if (tieLegs.length >= 3) {
      var spursByParent = {};
      tieLegs.forEach(l => {
        var p1Trav = (l.p1 && (l.p1.markType === 'Pkt' || !isBoundaryStoneId(l.from)));
        var parentId = p1Trav ? l.from : l.to;
        var childId = p1Trav ? l.to : l.from;
        if (!spursByParent[parentId]) spursByParent[parentId] = [];
        if (!spursByParent[parentId].includes(childId)) spursByParent[parentId].push(childId);
      });

      Object.keys(spursByParent).forEach(parentId => {
        var pParent = points.find(p => p.id === parentId);
        var children = spursByParent[parentId];
        if (!pParent) return;

        if (children.length <= 2) {
          children.forEach(cid => {
            var pt = points.find(p => p.id === cid);
            if (pt) cornerPts.push(pt);
          });
        } else {
          var nonDatum = children.filter(cid => !datumPoints.includes(cid));
          var pool = nonDatum.length >= 2 ? nonDatum : children;
          pool.sort((a, b) => {
            var pa = points.find(p => p.id === a);
            var pb = points.find(p => p.id === b);
            var da = pa ? Math.hypot(pa.e - pParent.e, pa.n - pParent.n) : 0;
            var db = pb ? Math.hypot(pb.e - pParent.e, pb.n - pParent.n) : 0;
            return db - da;
          });
          pool.slice(0, 2).forEach(cid => {
            var pt = points.find(p => p.id === cid);
            if (pt) cornerPts.push(pt);
          });
        }
      });
    }

    if (cornerPts.length < 3) cornerPts = allStones.slice();
    if (cornerPts.length >= 3) {
      cycle = sortNodesClockwise(cornerPts.map(p => p.id));
    }
  }

  if (cycle.length >= 4 && cycle[0] === cycle[cycle.length - 1]) {
    lotPolygons = [{ label: 'LOT 1', nodes: cycle }];
    materializeLotEdges(lotPolygons);
    return lotPolygons;
  }
  return [];
}

function togglePickLotMode() {
  if (points.length < 3) {
    showToast("Import survey data first before picking Lot stones.", "warning");
    return;
  }
  if (pickDatumMode) togglePickDatum();

  pickLotMode = !pickLotMode;
  manualLotNodes = [];
  var btn = document.getElementById('pickLotBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  btn.classList.toggle('active-pick', pickLotMode);
  if (pickLotMode) {
    banner.innerText = "🎯 PICK LOT STONES: CLICK BOUNDARY STONES IN ORDER (CLICK START STONE AGAIN TO CLOSE)";
    banner.style.display = 'block';
    mapDiv.classList.add('pick-cursor');
  } else {
    banner.style.display = 'none';
    mapDiv.classList.remove('pick-cursor');
  }
}

/* --- UI Helpers --- */
function showToast(message, type) {
  var toast = document.getElementById('globalToast');
  if (!toast) return;
  if (toastTimer) clearTimeout(toastTimer);

  toast.innerText = message;
  toast.style.borderColor = (type === 'warning' || type === 'error') ? '#ff3344' : '#00f2ff';
  toast.style.color = (type === 'warning' || type === 'error') ? '#ff5566' : '#ffffff';
  toast.style.display = 'block';

  toastTimer = setTimeout(function() { toast.style.display = 'none'; }, 3500);
}

function toggleDropdown(e, menuId) {
  if (e) e.stopPropagation();
  var menu = document.getElementById(menuId);
  var isOpen = menu.classList.contains('show');
  document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('show'));
  if (!isOpen) menu.classList.add('show');
}

window.addEventListener('click', function(e) {
  if (!e.target.closest('.dropdown-container')) {
    document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('show'));
  }
});

function switchTab(tab) {
  document.getElementById('tab-upload').style.display = (tab === 'upload') ? 'block' : 'none';
  document.getElementById('tab-logs').style.display = (tab === 'logs') ? 'block' : 'none';
  document.getElementById('tabUploadBtn').classList.toggle('active', tab === 'upload');
  document.getElementById('tabLogsBtn').classList.toggle('active', tab === 'logs');

  if (tab === 'logs') {
    updateLineLogDropdowns();
    updateTable();
    updateStnTable();
  }
}

function switchLogSubTab(sub) {
  document.getElementById('log-subview-lines').style.display = (sub === 'lines') ? 'block' : 'none';
  document.getElementById('log-subview-stns').style.display = (sub === 'stns') ? 'block' : 'none';
  document.getElementById('subTabLinesBtn').classList.toggle('active', sub === 'lines');
  document.getElementById('subTabStnsBtn').classList.toggle('active', sub === 'stns');
  if (sub === 'lines') updateTable(); else updateStnTable();
}

function setupResizableSidebar() {
  var sidebar = document.getElementById('controlsSidebar');
  var resizer = document.getElementById('dragResizer');
  var isResizing = false;

  resizer.addEventListener('mousedown', function() {
    isResizing = true;
    resizer.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  window.addEventListener('mousemove', function(e) {
    if (!isResizing) return;
    if (e.clientX >= 280 && e.clientX <= 600) {
      sidebar.style.width = e.clientX + 'px';
      sidebar.style.minWidth = e.clientX + 'px';
      if (map) map.invalidateSize();
    }
  });

  window.addEventListener('mouseup', function() {
    if (isResizing) {
      isResizing = false;
      resizer.classList.remove('resizing');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (map) map.invalidateSize();
    }
  });
}

function setupDragAndDrop() {
  var dropZone = document.getElementById('dropZone');
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(ev => {
    dropZone.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); }, false);
  });
  ['dragenter', 'dragover'].forEach(ev => {
    dropZone.addEventListener(ev, () => dropZone.classList.add('drag-over'), false);
  });
  ['dragleave', 'drop'].forEach(ev => {
    dropZone.addEventListener(ev, () => dropZone.classList.remove('drag-over'), false);
  });
  dropZone.addEventListener('drop', function(e) {
    if (e.dataTransfer.files.length > 0) {
      processMultipleFiles(Array.from(e.dataTransfer.files));
    }
  });
}

function handleFileSelect(e) {
  if (e.target.files.length > 0) {
    processMultipleFiles(Array.from(e.target.files));
  }
  e.target.value = '';
}

function processMultipleFiles(fileList) {
  // Sort so .FBK / .DAT files precede .TPS files when dropped together
  var sortedFiles = fileList.slice().sort((a, b) => {
    var extA = a.name.split('.').pop().toUpperCase();
    var extB = b.name.split('.').pop().toUpperCase();
    if (extA === 'TPS' && extB !== 'TPS') return 1;
    if (extA !== 'TPS' && extB === 'TPS') return -1;
    return a.name.localeCompare(b.name);
  });

  Promise.all(sortedFiles.map(file => new Promise((resolve, reject) => {
    var reader = new FileReader();
    reader.onload = e => resolve({ name: file.name, text: e.target.result });
    reader.onerror = () => reject(file.name);
    reader.readAsText(file);
  }))).then(results => {
    var combined = results.map(r => r.text.trim()).filter(Boolean).join("\n\n");
    var clearToggle = document.getElementById('clearBeforeImportToggle');
    if (clearToggle && clearToggle.checked) {
      document.getElementById('importPasteArea').value = combined;
    } else {
      var cur = document.getElementById('importPasteArea').value;
      document.getElementById('importPasteArea').value = (cur && cur.trim()) ? (cur.trim() + "\n\n" + combined) : combined;
    }
    parseAndImportData();
  }).catch(badName => {
    showToast(`Failed to read file "${badName}".`, "error");
  });
}

/* ==========================================================================
   PARSER ENGINE: 16ASCII (.FBK), STAR*NET (.DAT), KDE (.TXT), CSV
   ========================================================================== */

function is16AsciiFbkLine(line) {
  if (!line || line.length < 220) return false;
  var meanBg = line.substring(152, 160).trim();
  var finalD = line.substring(196, 206).trim();
  var code = line.substring(220, 222).trim();
  return /^\d{1,3}\.\d{4}$/.test(meanBg) && !isNaN(parseFloat(finalD)) && /^\d{1,2}$/.test(code);
}

function classifyFbkLayer(r) {
  if (r.code === '26' || r.code === '16') return 'po';
  if (r.code === '13' || r.code === '23' || r.code === '24') return 'subdiv';
  if (r.atType === 'Pkt' && r.toType === 'Pkt') return 'traverse';
  return 'tie';
}

function parse16AsciiFbkLines(lines, mode) {
  var raw = [];
  lines.forEach(function(line, idx) {
    if (!is16AsciiFbkLine(line)) return;
    var atStn = line.substring(60, 70).trim();
    var atType = line.substring(70, 90).trim();
    var toStn = line.substring(90, 100).trim();
    var toType = line.substring(100, 120).trim();
    var meanBg = line.substring(152, 160).trim();
    var finalD = parseFloat(line.substring(196, 206).trim());
    var code = line.substring(220, 222).trim();
    var ref1 = line.length >= 262 ? line.substring(252, 262).trim() : '';
    var ref2 = line.length >= 272 ? line.substring(262, 272).trim() : '';

    if (atStn && toStn && !isNaN(finalD)) {
      var rec = {
        idx: idx, atStn: atStn, atType: atType, toStn: toStn, toType: toType,
        bgStr: meanBg, dist: finalD, code: code, ref1: ref1, ref2: ref2, layer: 'traverse'
      };
      rec.layer = classifyFbkLayer(rec);
      raw.push(rec);
    }
  });

  // Deduplicate cumulative subdivision chords (Code 12 macro line replaced by first Code 13 + Code 23 steps)
  var subdividedMacroChords = new Set();
  var firstStepIndices = new Set();
  for (var i = 0; i < raw.length; i++) {
    if (raw[i].code === '23') {
      for (var j = i - 1; j >= 0; j--) {
        if (raw[j].code === '13' && raw[j].toStn === raw[i].atStn) {
          firstStepIndices.add(j);
          subdividedMacroChords.add(raw[j].ref1 + '->' + raw[j].ref2);
          break;
        }
      }
    }
  }

  var fullSet = [];
  for (var k = 0; k < raw.length; k++) {
    var r = raw[k];
    if (r.code === '22' || r.code === '3' || r.code === '11' || r.bgStr === '0.0000') continue;
    if (r.code === '12' && subdividedMacroChords.has(r.atStn + '->' + r.toStn)) continue;
    if (r.code === '13' && !firstStepIndices.has(k)) continue;
    fullSet.push(r);
  }

  if (mode === 'eqc_traverse') {
    return fullSet.filter(r => r.layer === 'traverse');
  }
  if (mode === 'eqc_all') {
    return raw.filter(r => r.code !== '22' && r.code !== '3' && r.code !== '11' && r.bgStr !== '0.0000');
  }
  return fullSet;
}

function parseDddMmssString(bgStr) {
  var parts = bgStr.trim().split('.');
  var deg = parseInt(parts[0] || '0', 10);
  var frac = (parts[1] || '0000').padEnd(4, '0');
  var min = parseInt(frac.substring(0, 2), 10);
  var sec = parseInt(frac.substring(2, 4), 10);
  return { deg: deg, min: min, sec: sec };
}

function parseAndImportData() {
  var rawText = document.getElementById('importPasteArea').value;
  if (!rawText || !rawText.trim()) {
    showToast("Please choose a file or paste data first!", "warning");
    return;
  }

  var clearBeforeImport = document.getElementById('clearBeforeImportToggle')
    ? document.getElementById('clearBeforeImportToggle').checked : true;

  if (clearBeforeImport) {
    points = [];
    legs = [];
    lotPolygons = [];
    datumPoints = [];
    tpsCircuits = [];
    tpsLots = [];
    tpsControlPts = [];
    selectedLegIndex = null;
    inspectedStationId = null;
  }

  var lines = rawText.split(/\r?\n/);
  var parsedTps = parseTpsBlocks(lines);
  if (parsedTps.circuits.length > 0) tpsCircuits = parsedTps.circuits;
  if (parsedTps.lots.length > 0) tpsLots = parsedTps.lots;
  if (parsedTps.controls.length > 0) tpsControlPts = parsedTps.controls;

  var bRecords = [];
  var dRecords = [];
  var fixPoints = [];
  var stnMarkTypes = {};
  var isFbkDetected = lines.some(l => is16AsciiFbkLine(l));
  var importMode = document.getElementById('fbkImportMode') ? document.getElementById('fbkImportMode').value : 'eqc_full';

  if (isFbkDetected) {
    var fbkRecords = parse16AsciiFbkLines(lines, importMode);
    fbkRecords.forEach(function(rec) {
      if (rec.atType) stnMarkTypes[rec.atStn] = rec.atType;
      if (rec.toType) stnMarkTypes[rec.toStn] = rec.toType;

      var dms = parseDddMmssString(rec.bgStr);
      var pad = n => String(n).padStart(2, '0');
      bRecords.push({
        from: rec.atStn, to: rec.toStn,
        dmsStr: `${dms.deg}-${pad(dms.min)}-${pad(dms.sec)}`,
        obsCode: rec.code, layer: rec.layer,
        fromType: rec.atType, toType: rec.toType, isFbk: true
      });
      dRecords.push({ from: rec.atStn, to: rec.toStn, dist: rec.dist });
    });
  } else {
    // Star*Net .DAT, KDE .TXT, or CSV
    var fallbackCoords = [];
    lines.forEach(function(line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;

      var parts = trimmed.split(/\s+/);
      var code = parts[0].toUpperCase();

      if (code === 'C' && parts.length >= 4) {
        var stnId = parts[1];
        var easting = parseFloat(parts[2]);
        var northing = parseFloat(parts[3]);
        var stdE = parts[4] || '!';
        var stdN = parts[5] || '!';
        var isFixed = (stdE === '!' && stdN === '!');

        if (!isNaN(easting) && !isNaN(northing)) {
          stnMarkTypes[stnId] = 'BKL';
          if (isFixed) {
            if (!fixPoints.some(p => p.id === stnId)) fixPoints.push({ id: stnId, e: easting, n: northing });
          } else {
            fallbackCoords.push({ id: stnId, e: easting, n: northing });
          }
        }
      } else if (code === 'B' && parts.length >= 3) {
        var stnPair = parts[1].split('-');
        if (stnPair.length === 2) {
          var alreadyPaired = bRecords.some(b =>
            (b.from === stnPair[0] && b.to === stnPair[1]) || (b.from === stnPair[1] && b.to === stnPair[0])
          );
          if (!alreadyPaired) {
            bRecords.push({ from: stnPair[0], to: stnPair[1], dmsStr: parts[2], obsCode: 'DAT', layer: 'traverse' });
          }
        }
      } else if (code === 'D' && parts.length >= 3) {
        var stnPairD = parts[1].split('-');
        if (stnPairD.length === 2) {
          dRecords.push({ from: stnPairD[0], to: stnPairD[1], dist: parseFloat(parts[2]) });
        }
      }
    });

    if (fixPoints.length === 0 && fallbackCoords.length > 0) {
      fixPoints.push(fallbackCoords[0]);
    }

    if (bRecords.length === 0 && dRecords.length === 0) {
      lines.forEach(function(line) {
        var parts = line.trim().split(/[\s,]+/);
        if (parts.length >= 4 && !isNaN(parseFloat(parts[3]))) {
          bRecords.push({ from: parts[0], to: parts[1], dmsStr: parts[2], obsCode: 'CSV', layer: 'traverse' });
          dRecords.push({ from: parts[0], to: parts[1], dist: parseFloat(parts[3]) });
        }
      });
    }
  }

  if (bRecords.length === 0 && fixPoints.length === 0 && tpsControlPts.length === 0 && tpsLots.length === 0) {
    showToast("No valid survey observations found in file.", "warning");
    return;
  }

  if (fixPoints.length > 0) {
    fixPoints.forEach(p => {
      var existing = points.find(pt => pt.id === p.id);
      if (existing) {
        existing.e = p.e; existing.n = p.n;
        if (stnMarkTypes[p.id]) existing.markType = stnMarkTypes[p.id];
      } else {
        points.push({ id: p.id, e: p.e, n: p.n, markType: stnMarkTypes[p.id] || 'BKL' });
      }
      if (!datumPoints.includes(p.id)) datumPoints.push(p.id);
    });
    document.getElementById('datumE').value = fixPoints[0].e.toFixed(3);
    document.getElementById('datumN').value = fixPoints[0].n.toFixed(3);
    document.getElementById('initialStn').value = fixPoints[0].id;
  } else if (points.length === 0) {
    var baseE = parseFloat(document.getElementById('datumE').value) || 0;
    var baseN = parseFloat(document.getElementById('datumN').value) || 0;
    var initId = (bRecords.length > 0) ? bRecords[0].from : (document.getElementById('initialStn').value.trim() || '1');
    points.push({ id: initId, e: baseE, n: baseN, markType: stnMarkTypes[initId] || 'STN' });
    if (!datumPoints.includes(initId)) datumPoints.push(initId);
    document.getElementById('initialStn').value = initId;
  }

  var pad = n => String(n).padStart(2, '0');
  var pairedRecords = [];
  bRecords.forEach(function(bRec, idx) {
    var dRec = (isFbkDetected && dRecords[idx]) ? dRecords[idx] : dRecords.find(d => (d.from === bRec.from && d.to === bRec.to) || (d.from === bRec.to && d.to === bRec.from));
    if (dRec) pairedRecords.push({ bRec: bRec, dRec: dRec });
  });

  var remaining = pairedRecords.slice();
  var pass = 0;
  var addedInPass = true;

  while (remaining.length > 0 && addedInPass && pass < 35) {
    pass++;
    addedInPass = false;
    var nextRemaining = [];

    for (var i = 0; i < remaining.length; i++) {
      var bRec = remaining[i].bRec;
      var dRec = remaining[i].dRec;

      var alreadyExists = legs.some(l => (l.from === bRec.from && l.to === bRec.to) || (l.from === bRec.to && l.to === bRec.from));
      if (alreadyExists) continue;

      var startPt = points.find(p => p.id === bRec.from);
      var targetPt = points.find(p => p.id === bRec.to);

      var dmsParts = bRec.dmsStr.split(/[-°'"]/);
      var deg = parseInt(dmsParts[0] || '0', 10);
      var min = parseInt(dmsParts[1] || '0', 10);
      var sec = parseInt(dmsParts[2] || '0', 10);

      var rad = (deg + (min / 60) + (sec / 3600)) * (Math.PI / 180);
      var dE = dRec.dist * Math.sin(rad);
      var dN = dRec.dist * Math.cos(rad);

      if (startPt) {
        if (bRec.fromType && !startPt.markType) startPt.markType = bRec.fromType;
        if (!targetPt) {
          targetPt = { id: bRec.to, e: startPt.e + dE, n: startPt.n + dN, markType: bRec.toType || stnMarkTypes[bRec.to] || 'STN' };
          points.push(targetPt);
        } else if (bRec.toType && !targetPt.markType) {
          targetPt.markType = bRec.toType;
        }
        legs.push({
          from: bRec.from, to: bRec.to, deg: deg, min: min, sec: sec,
          dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
          dist: dRec.dist, obsCode: bRec.obsCode || '', layer: bRec.layer || 'traverse',
          p1: startPt, p2: targetPt
        });
        addedInPass = true;
      } else if (targetPt) {
        if (bRec.toType && !targetPt.markType) targetPt.markType = bRec.toType;
        startPt = { id: bRec.from, e: targetPt.e - dE, n: targetPt.n - dN, markType: bRec.fromType || stnMarkTypes[bRec.from] || 'STN' };
        points.push(startPt);
        legs.push({
          from: bRec.from, to: bRec.to, deg: deg, min: min, sec: sec,
          dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
          dist: dRec.dist, obsCode: bRec.obsCode || '', layer: bRec.layer || 'traverse',
          p1: startPt, p2: targetPt
        });
        addedInPass = true;
      } else {
        nextRemaining.push(remaining[i]);
      }
    }
    remaining = nextRemaining;
  }

  // Classify .DAT degree-1 radiation ties vs closed traverse loop
  if (!isFbkDetected && legs.length > 0) {
    var degMap = {};
    legs.forEach(l => {
      degMap[l.from] = (degMap[l.from] || 0) + 1;
      degMap[l.to] = (degMap[l.to] || 0) + 1;
    });
    legs.forEach(l => {
      if (degMap[l.from] === 1 || degMap[l.to] === 1) {
        l.layer = 'tie';
        var stoneId = (degMap[l.to] === 1) ? l.to : l.from;
        var piktId = (degMap[l.to] === 1) ? l.from : l.to;
        var stonePt = points.find(p => p.id === stoneId);
        var piktPt = points.find(p => p.id === piktId);
        if (stonePt && !stnMarkTypes[stoneId]) stonePt.markType = datumPoints.includes(stoneId) ? 'BKL' : 'BKB';
        if (piktPt && !stnMarkTypes[piktId]) piktPt.markType = 'Pkt';
      } else {
        l.layer = 'traverse';
        if (l.p1 && !stnMarkTypes[l.p1.id]) l.p1.markType = 'Pkt';
        if (l.p2 && !stnMarkTypes[l.p2.id]) l.p2.markType = 'Pkt';
      }
    });
  }

  // Apply KPUP .TPS Control Coordinates (K blocks) to anchor the survey onto exact Cassini-Soldner grid
  if (tpsControlPts.length > 0) {
    var anchor = tpsControlPts[0];
    var existingAnchor = points.find(p => p.id === anchor.id);
    if (existingAnchor) {
      var shiftE = anchor.e - existingAnchor.e;
      var shiftN = anchor.n - existingAnchor.n;
      points.forEach(p => { p.e += shiftE; p.n += shiftN; });
    } else {
      tpsControlPts.forEach(kp => {
        if (!points.some(p => p.id === kp.id)) {
          points.push({ id: kp.id, e: kp.e, n: kp.n, markType: kp.markType || 'BKL' });
        }
      });
    }
    datumPoints = tpsControlPts.map(kp => kp.id);
    if (document.getElementById('initialStn')) document.getElementById('initialStn').value = anchor.id;
    if (document.getElementById('datumE')) document.getElementById('datumE').value = anchor.e.toFixed(3);
    if (document.getElementById('datumN')) document.getElementById('datumN').value = anchor.n.toFixed(3);
  }

  // Tag primary traverse legs from .TPS T-circuits if present
  if (tpsCircuits.length > 0) {
    var travEdgeSet = new Set();
    tpsCircuits.forEach(tc => {
      for (var ti = 0; ti < tc.nodes.length - 1; ti++) {
        travEdgeSet.add([tc.nodes[ti], tc.nodes[ti + 1]].sort().join('<->'));
      }
    });
    legs.forEach(l => {
      if (l.layer !== 'po' && l.layer !== 'subdiv' && travEdgeSet.has([l.from, l.to].sort().join('<->'))) {
        l.layer = 'traverse';
      }
    });
  }

  // Automatically build the closed Lot Polygon(s) from .TPS L-blocks or geometric rules
  var detectedLots = autoBuildLotFromSurvey();

  var summaryEl = document.getElementById('importSummaryBox');
  if (summaryEl) {
    var lotMsg = '';
    if (detectedLots.length === 1) {
      var l0 = detectedLots[0];
      var upiTag = l0.upi ? ` [${l0.upi}]` : '';
      lotMsg = `<br>🔴 <b>${l0.label}</b>${upiTag}: <b>${l0.nodes.slice(0, -1).join(' ➔ ')}</b>`;
    } else if (detectedLots.length > 1) {
      var names = detectedLots.map(l => l.label).join(', ');
      lotMsg = `<br>🔴 Detected <b>${detectedLots.length} Lots</b>: <b>${names}</b>`;
    }
    var tpsBadge = (tpsLots.length > 0 || tpsControlPts.length > 0) ? ' <span style="color:#00f2ff;">[.TPS Linked]</span>' : '';
    summaryEl.innerHTML = `✅ Imported <b>${legs.length}</b> lines &amp; <b>${points.length}</b> stations${tpsBadge}` +
      (remaining.length > 0 ? ` (<span style="color:#ffea00;">${remaining.length} disconnected</span>)` : '.') + lotMsg;
  }

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  renderMapLayers();
  zoomExtents();
  showToast(`Plotted ${legs.length} lines across ${points.length} stations.`, "success");
}

function clearAllJobData() {
  points = [];
  legs = [];
  lotPolygons = [];
  datumPoints = [];
  tpsCircuits = [];
  tpsLots = [];
  tpsControlPts = [];
  selectedLegIndex = null;
  inspectedStationId = null;

  document.getElementById('importPasteArea').value = '';
  document.getElementById('initialStn').value = '';
  document.getElementById('datumE').value = '';
  document.getElementById('datumN').value = '';
  document.getElementById('inspectorToast').style.display = 'none';
  var summaryEl = document.getElementById('importSummaryBox');
  if (summaryEl) summaryEl.innerText = 'Ready to import .FBK, .TPS, .DAT, .TXT, or .CSV files.';

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  renderMapLayers();
  map.setView([1.4655, 103.7578], 17);
  showToast("Cleared all data.", "info");
}

/* ==========================================================================
   DATUM FIX & NETWORK SHIFTING
   ========================================================================== */

function togglePickDatum() {
  if (points.length === 0) {
    showToast("Import survey data first before picking a Fix station.", "warning");
    return;
  }
  pickDatumMode = !pickDatumMode;
  var btn = document.getElementById('pickDatumBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  btn.classList.toggle('active-pick', pickDatumMode);
  banner.style.display = pickDatumMode ? 'block' : 'none';
  mapDiv.classList.toggle('pick-cursor', pickDatumMode);
}

function addOrUpdateFixPoint() {
  var stnId = document.getElementById('initialStn').value.trim();
  var eVal = parseFloat(document.getElementById('datumE').value);
  var nVal = parseFloat(document.getElementById('datumN').value);

  if (!stnId || isNaN(eVal) || isNaN(nVal)) {
    showToast("Enter valid Station ID, Easting, and Northing.", "warning");
    return;
  }

  var existingPt = points.find(p => p.id.toLowerCase() === stnId.toLowerCase());
  if (existingPt) {
    var dE = eVal - existingPt.e;
    var dN = nVal - existingPt.n;
    points.forEach(p => { p.e += dE; p.n += dN; });
    datumPoints = [existingPt.id];
  } else {
    points.push({ id: stnId, e: eVal, n: nVal, markType: 'FIX' });
    datumPoints = [stnId];
  }

  updateTable();
  updateStnTable();
  renderMapLayers();
  zoomExtents();
  showToast(`🔺 Station ${stnId} set as Datum Fix (E: ${eVal.toFixed(3)}, N: ${nVal.toFixed(3)})`, "success");
}

function openDatumModal(stnId) {
  var pt = points.find(p => p.id === stnId);
  if (!pt) return;
  document.getElementById('datumStnId').value = pt.id;
  document.getElementById('datumStnDisplay').value = pt.id;
  document.getElementById('datumEastingInput').value = pt.e.toFixed(3);
  document.getElementById('datumNorthingInput').value = pt.n.toFixed(3);
  document.getElementById('datumModal').style.display = 'flex';
}

function closeDatumModal() { document.getElementById('datumModal').style.display = 'none'; }

function saveDatumCoordinates() {
  var stnId = document.getElementById('datumStnId').value;
  var newE = parseFloat(document.getElementById('datumEastingInput').value);
  var newN = parseFloat(document.getElementById('datumNorthingInput').value);
  if (isNaN(newE) || isNaN(newN)) { showToast("Enter valid coordinates.", "warning"); return; }

  document.getElementById('initialStn').value = stnId;
  document.getElementById('datumE').value = newE.toFixed(3);
  document.getElementById('datumN').value = newN.toFixed(3);
  closeDatumModal();
  addOrUpdateFixPoint();
}

function onCrsChange() {
  var val = document.getElementById('crsSelect').value;
  document.getElementById('customGpsBlock').style.display = (val === 'custom') ? 'block' : 'none';
  renderMapLayers();
  zoomExtents();
}

/* ==========================================================================
   LEAFLET MAP RENDERING
   ========================================================================== */

function formatBearingPaStyle(deg, min, sec) {
  var pad = n => String(n).padStart(2, '0');
  return `${deg}° ${pad(min)}' ${pad(sec)}"`;
}

function renderMapLayers() {
  if (!map) return;
  lotPolygonsLayer.clearLayers();
  surveyLinesLayer.clearLayers();
  lineLabelsLayer.clearLayers();
  stationsLayer.clearLayers();

  if (points.length === 0) return;

  var isLight = isLightSheet();
  var showLot = document.getElementById('showLotLayerToggle') ? document.getElementById('showLotLayerToggle').checked : true;
  var showTraverse = document.getElementById('showTraverseLayerToggle') ? document.getElementById('showTraverseLayerToggle').checked : true;
  var showTie = document.getElementById('showTieLayerToggle') ? document.getElementById('showTieLayerToggle').checked : true;
  var showPo = document.getElementById('showPoLayerToggle') ? document.getElementById('showPoLayerToggle').checked : true;
  var showSubdiv = document.getElementById('showSubdivLayerToggle') ? document.getElementById('showSubdivLayerToggle').checked : true;

  var showLineData = document.getElementById('showLineDataToggle') ? document.getElementById('showLineDataToggle').checked : true;
  var paAligned = document.getElementById('paAlignedLabelsToggle') ? document.getElementById('paAlignedLabelsToggle').checked : true;
  var showStnLabels = document.getElementById('showStnLabelsToggle') ? document.getElementById('showStnLabelsToggle').checked : true;

  var latLngCache = {};
  points.forEach(pt => {
    var g = getWGS84Coords(pt.e, pt.n);
    latLngCache[pt.id] = L.latLng(g.lat, g.lng);
  });

  // Render Shaded Lot Polygon(s) & Area Stamp(s)
  if (showLot) {
    var lotFills = ['#e62e2e', '#ff7b00', '#9b5de5', '#00bbf9', '#00f5d4', '#f15bb5'];
    lotPolygons.forEach((lot, lotIdx) => {
      var lotPts = lot.nodes.map(id => points.find(p => p.id === id)).filter(Boolean);
      var polyLLs = lot.nodes.map(id => latLngCache[id]).filter(Boolean);
      if (polyLLs.length >= 3) {
        var fillCol = lotFills[lotIdx % lotFills.length];
        L.polygon(polyLLs, {
          color: isLight ? '#d92626' : '#ff4d4d',
          weight: 2.8,
          fillColor: fillCol,
          fillOpacity: isLight ? 0.06 : 0.16
        }).addTo(lotPolygonsLayer);

        // Shoelace area calculation (or official .TPS area if present)
        var n = lotPts.length - 1;
        var areaSum = 0;
        for (var i = 0; i < n; i++) {
          var j = (i + 1) % n;
          areaSum += (lotPts[i].e * lotPts[j].n) - (lotPts[j].e * lotPts[i].n);
        }
        var calcAreaSqM = Math.abs(areaSum) / 2.0;
        var areaSqM = lot.officialArea || calcAreaSqM;
        var cE = lotPts.slice(0, n).reduce((a, p) => a + p.e, 0) / n;
        var cN = lotPts.slice(0, n).reduce((a, p) => a + p.n, 0) / n;
        var cGps = getWGS84Coords(cE, cN);

        var upiLine = lot.upi ? `<div style="font-size:9px; opacity:0.85;">UPI: ${lot.upi}</div>` : '';
        var stampHtml = `<div class="lot-stamp ${isLight ? 'pa-mode' : ''}">` +
          `<div class="lot-stamp-title">${lot.label}</div>` +
          upiLine +
          `<div class="lot-stamp-area">${areaSqM.toFixed(1)} m²<br>${(areaSqM/10000).toFixed(4)} ha<br>(${(areaSqM/4046.8564224).toFixed(4)} ek)</div>` +
          `</div>`;
        L.marker([cGps.lat, cGps.lng], {
          icon: L.divIcon({ className: 'lot-stamp-wrap', html: stampHtml, iconSize: [0, 0] }),
          interactive: false
        }).addTo(lotPolygonsLayer);
      }
    });
  }

  legs.forEach((leg, idx) => {
    var lyr = leg.layer || 'traverse';
    if (lyr === 'lot' && !showLot) return;
    if (lyr === 'traverse' && !showTraverse) return;
    if (lyr === 'tie' && !showTie) return;
    if (lyr === 'po' && !showPo) return;
    if (lyr === 'subdiv' && !showSubdiv) return;

    var ll1 = latLngCache[leg.from];
    var ll2 = latLngCache[leg.to];
    if (!ll1 || !ll2) return;

    var isSelected = (idx === selectedLegIndex);
    var style = { color: '#00f2ff', weight: 2.2, dashArray: null };

    if (isSelected) {
      style.color = '#ff00ea';
      style.weight = 4.5;
    } else if (lyr === 'lot') {
      style.color = isLight ? '#d92626' : '#ff4d4d';
      style.weight = 2.8;
    } else if (lyr === 'subdiv') {
      style.color = '#25d366';
      style.weight = 2.4;
    } else if (lyr === 'po') {
      style.color = isLight ? '#b37400' : '#ffaa00';
      style.weight = 1.9;
      style.dashArray = '6, 4';
    } else if (lyr === 'tie') {
      style.color = isLight ? '#868e96' : '#6c757d';
      style.weight = 1.4;
      style.dashArray = '4, 4';
    } else {
      style.color = isLight ? '#1a1a1a' : '#00f2ff';
      style.weight = isLight ? 1.8 : 2.2;
    }

    var polyLine = L.polyline([ll1, ll2], style).addTo(surveyLinesLayer);
    polyLine.on('click', function(e) {
      L.DomEvent.stopPropagation(e);
      selectLegRecord(idx, true);
    });

    if (showLineData) {
      var midLat = (ll1.lat + ll2.lat) / 2;
      var midLng = (ll1.lng + ll2.lng) / 2;
      var bgStr = paAligned ? formatBearingPaStyle(leg.deg, leg.min, leg.sec) : leg.dmsFormatted;
      var distStr = `${leg.dist.toFixed(3)}m`;

      var lblHtml = `<div class="pa-line-label ${isLight ? 'pa-mode' : ''} ${isSelected ? 'selected-line-lbl' : ''}" data-ll1="${ll1.lat},${ll1.lng}" data-ll2="${ll2.lat},${ll2.lng}">` +
        `<span class="pa-line-bg">${bgStr}</span>` +
        `<span class="pa-line-dist">${distStr}</span>` +
        `</div>`;

      L.marker([midLat, midLng], {
        icon: L.divIcon({ className: 'pa-line-label-wrap', html: lblHtml, iconSize: [0, 0] }),
        interactive: false
      }).addTo(lineLabelsLayer);
    }
  });

  points.forEach(pt => {
    var ll = latLngCache[pt.id];
    if (!ll) return;
    var isDatum = datumPoints.includes(pt.id);
    var mType = (pt.markType || '').toUpperCase();
    var marker = null;

    if (isDatum) {
      marker = L.marker(ll, {
        icon: L.divIcon({
          className: `stn-fix-icon ${isLight ? 'pa-mode' : ''}`,
          html: `<div class="stn-fix-triangle"></div>`,
          iconSize: [0, 0]
        })
      }).addTo(stationsLayer);
    } else if (mType === 'BKL' || mType === 'PKL' || mType === 'PL' || mType.startsWith('PPBL')) {
      marker = L.circleMarker(ll, {
        radius: 5,
        color: isLight ? '#1a1a1a' : '#25d366',
        weight: 2,
        fillColor: isLight ? '#ffffff' : '#090a0e',
        fillOpacity: 1
      }).addTo(stationsLayer);
    } else if (mType === 'BKB' || mType === 'PKB' || mType === 'TT') {
      marker = L.circleMarker(ll, {
        radius: 5,
        color: isLight ? '#1a1a1a' : '#ff88ff',
        weight: 1.2,
        fillColor: isLight ? '#d92626' : '#ff88ff',
        fillOpacity: 1
      }).addTo(stationsLayer);
    } else {
      marker = L.circleMarker(ll, {
        radius: 4,
        color: isLight ? '#495057' : '#00f2ff',
        weight: 1.5,
        fillColor: isLight ? '#495057' : '#00f2ff',
        fillOpacity: 1
      }).addTo(stationsLayer);
    }

    if (showStnLabels) {
      marker.bindTooltip(isDatum ? `FIX ${pt.id}` : pt.id, {
        permanent: true,
        direction: 'right',
        offset: [6, 0],
        className: `stn-lbl-tooltip ${isLight ? 'pa-mode' : ''}`
      });
    }

    marker.on('click', function(e) {
      L.DomEvent.stopPropagation(e);
      handleStationClick(pt);
    });
  });

  updateRotatedLineLabels();
}

function updateRotatedLineLabels() {
  if (!map) return;
  var paAligned = document.getElementById('paAlignedLabelsToggle') ? document.getElementById('paAlignedLabelsToggle').checked : true;
  document.querySelectorAll('.pa-line-label').forEach(el => {
    if (!paAligned) {
      el.style.setProperty('--rot', '0deg');
      return;
    }
    var p1 = el.getAttribute('data-ll1').split(',');
    var p2 = el.getAttribute('data-ll2').split(',');
    var s1 = map.latLngToLayerPoint([parseFloat(p1[0]), parseFloat(p1[1])]);
    var s2 = map.latLngToLayerPoint([parseFloat(p2[0]), parseFloat(p2[1])]);
    var dx = s2.x - s1.x, dy = s2.y - s1.y;
    if (Math.hypot(dx, dy) < 26) { el.style.display = 'none'; return; }
    el.style.display = 'inline-block';
    var deg = Math.atan2(dy, dx) * (180 / Math.PI);
    if (deg > 90 || deg < -90) deg += 180;
    el.style.setProperty('--rot', `${deg.toFixed(1)}deg`);
  });
}

function handleStationClick(pt) {
  if (pickLotMode) {
    if (manualLotNodes.length >= 3 && pt.id === manualLotNodes[0]) {
      manualLotNodes.push(pt.id);
      lotPolygons = [{ label: 'LOT 1', nodes: manualLotNodes.slice() }];
      materializeLotEdges(manualLotNodes);
      togglePickLotMode();
      updateLineLogDropdowns();
      updateTable();
      renderMapLayers();
      var summaryEl = document.getElementById('importSummaryBox');
      if (summaryEl) summaryEl.innerHTML = `🔴 Manual Lot: <b>${manualLotNodes.slice(0, -1).join(' ➔ ')}</b>`;
      showToast(`Lot created: ${manualLotNodes.slice(0, -1).join(' ➔ ')}`, "success");
      return;
    }
    manualLotNodes.push(pt.id);
    document.getElementById('pickBanner').innerText =
      `🎯 PICK LOT STONES: ${manualLotNodes.join(' ➔ ')} (CLICK ${manualLotNodes[0]} TO CLOSE)`;
    return;
  }

  if (pickDatumMode) {
    document.getElementById('initialStn').value = pt.id;
    document.getElementById('datumE').value = pt.e.toFixed(3);
    document.getElementById('datumN').value = pt.n.toFixed(3);
    togglePickDatum();
    openDatumModal(pt.id);
    return;
  }

  var gps = getWGS84Coords(pt.e, pt.n);
  var isDatum = datumPoints.includes(pt.id);
  inspectedStationId = pt.id;

  document.getElementById('toastTitle').innerText = (isDatum ? "🔺 FIX STN: " : "STN: ") + pt.id + (pt.markType ? ` (${pt.markType})` : '');
  document.getElementById('toastBody').innerHTML =
    `Easting (X): <b>${pt.e.toFixed(3)}</b><br>` +
    `Northing (Y): <b>${pt.n.toFixed(3)}</b><br>` +
    `GPS Lat: <b>${gps.lat.toFixed(6)}°</b><br>` +
    `GPS Lng: <b>${gps.lng.toFixed(6)}°</b>`;

  var btn = document.getElementById('toastDatumBtn');
  btn.onclick = function() { openDatumModal(pt.id); };
  btn.innerText = isDatum ? "Edit Fix Coordinates" : "Set as Datum Fix";
  document.getElementById('inspectorToast').style.display = 'block';
}

function selectLegRecord(index, switchTabFlag) {
  selectedLegIndex = index;
  updateTableHighlight();
  renderMapLayers();

  if (switchTabFlag) {
    switchTab('logs');
    switchLogSubTab('lines');
    var row = document.getElementById(`legRow_${index}`);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function clearSelections() {
  selectedLegIndex = null;
  inspectedStationId = null;
  document.getElementById('inspectorToast').style.display = 'none';
  updateTableHighlight();
  renderMapLayers();
}

function zoomIn() { if (map) map.zoomIn(); }
function zoomOut() { if (map) map.zoomOut(); }
function zoomExtents() {
  if (!map) return;
  if (points.length === 0) { map.setView([1.4655, 103.7578], 17); return; }
  var latLngs = points.map(p => { var g = getWGS84Coords(p.e, p.n); return [g.lat, g.lng]; });
  map.fitBounds(L.latLngBounds(latLngs), { padding: [70, 70], maxZoom: 20 });
}

/* ==========================================================================
   VERIFICATION TABLES (LINES & STATIONS)
   ========================================================================== */

function updateLineLogDropdowns() {
  var fromSelect = document.getElementById('filterFromStn');
  var toSelect = document.getElementById('filterToStn');
  if (!fromSelect || !toSelect) return;

  var curFrom = fromSelect.value, curTo = toSelect.value;
  var uniqueFrom = [...new Set(legs.map(l => l.from))].sort();
  var uniqueTo = [...new Set(legs.map(l => l.to))].sort();

  fromSelect.innerHTML = '<option value="">All From</option>' + uniqueFrom.map(id => `<option value="${id}" ${id === curFrom ? 'selected' : ''}>${id}</option>`).join('');
  toSelect.innerHTML = '<option value="">All To</option>' + uniqueTo.map(id => `<option value="${id}" ${id === curTo ? 'selected' : ''}>${id}</option>`).join('');
}

function updateTable() {
  var tbody = document.querySelector('#traverseTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  var layerFilter = document.getElementById('filterLayerType') ? document.getElementById('filterLayerType').value : '';
  var fromFilter = document.getElementById('filterFromStn') ? document.getElementById('filterFromStn').value : '';
  var toFilter = document.getElementById('filterToStn') ? document.getElementById('filterToStn').value : '';

  document.getElementById('lineCountBadge').innerText = legs.length;

  legs.forEach((leg, idx) => {
    var lyr = leg.layer || 'traverse';
    if ((!layerFilter || lyr === layerFilter) && (!fromFilter || leg.from === fromFilter) && (!toFilter || leg.to === toFilter)) {
      var isSel = (idx === selectedLegIndex);
      var tagColor = lyr === 'lot' ? '#ff6b6b' : (lyr === 'traverse' ? '#00f2ff' : (lyr === 'po' ? '#ffaa00' : (lyr === 'subdiv' ? '#25d366' : '#8a8d9b')));
      tbody.innerHTML += `<tr id="legRow_${idx}" class="${isSel ? 'selected-row' : ''}" onclick="selectLegRecord(${idx}, false)">
        <td>${leg.from}</td>
        <td>${leg.to}</td>
        <td>${leg.dmsFormatted}</td>
        <td>${leg.dist.toFixed(3)}</td>
        <td>${leg.obsCode || '-'}</td>
        <td style="font-weight:700; color:${tagColor}; text-transform:uppercase;">${lyr}</td>
      </tr>`;
    }
  });
}

function updateTableHighlight() {
  document.querySelectorAll('#traverseTable tbody tr').forEach((row, i) => {
    row.classList.toggle('selected-row', i === selectedLegIndex);
  });
}

function updateStnTable() {
  var tbody = document.querySelector('#stnTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  var filter = document.getElementById('stnSearchFilter') ? document.getElementById('stnSearchFilter').value.trim().toLowerCase() : '';
  document.getElementById('stnCountBadge').innerText = points.length;

  points.forEach(pt => {
    var markStr = (pt.markType || 'STN').toLowerCase();
    if (!filter || pt.id.toLowerCase().includes(filter) || markStr.includes(filter)) {
      var isFix = datumPoints.includes(pt.id);
      tbody.innerHTML += `<tr onclick="openDatumModal('${pt.id}')">
        <td style="font-weight:bold; color:${isFix ? '#ffea00' : '#ffffff'};">${pt.id}</td>
        <td>${pt.markType || 'STN'}</td>
        <td>${pt.e.toFixed(3)}</td>
        <td>${pt.n.toFixed(3)}</td>
        <td>${isFix ? '🔺 FIX' : '—'}</td>
      </tr>`;
    }
  });
}

/* ==========================================================================
   CASSINI-SOLDNER -> WGS84 PROJECTION
   ========================================================================== */

const CASSINI_STATE_ORIGINS = {
  "johor_kertau":      { lat: 2.0425, lng: 103.5627583, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "n9_kertau":         { lat: 2.712283333, lng: 101.9411667, e0: -242.0048934, n0: -948.546528, a: 6377304.063, f: 1/300.8017 },
  "pahang_kertau":     { lat: 3.710972222, lng: 102.4361778, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "selangor_kertau":   { lat: 3.680344444, lng: 101.5082444, e0: -21759.43848, n0: 55960.90576, a: 6377304.063, f: 1/300.8017 },
  "kelantan_kertau":   { lat: 5.893922222, lng: 102.1772917, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "terengganu_kertau": { lat: 4.946141667, lng: 102.8952083, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "perak_kertau":      { lat: 4.859380556, lng: 100.8167667, e0: 0.0, n0: 133453.6688, a: 6377304.063, f: 1/300.8017 },
  "penang_kertau":     { lat: 5.421325, lng: 100.3458694, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "kedah_kertau":      { lat: 5.965147222, lng: 100.6375944, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },

  "johor_gdm2000":     { lat: 2.0425561000, lng: 103.5610659167, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "n9_gdm2000":        { lat: 2.7121205083, lng: 101.9397026917, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "pahang_gdm2000":    { lat: 3.7107479528, lng: 102.4346132556, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "selangor_gdm2000":  { lat: 3.6801049389, lng: 101.5068016139, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "terengganu_gdm2000":{ lat: 4.9458255111, lng: 102.8936124889, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "penang_gdm2000":    { lat: 5.4208900917, lng: 100.3446556222, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "kedah_gdm2000":     { lat: 5.9646726528, lng: 100.6363718333, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "perak_gdm2000":     { lat: 4.8590680222, lng: 100.8154084389, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "kelantan_gdm2000":  { lat: 5.8936332639, lng: 102.1756236917, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 }
};

function getCrsOrigin() {
  var crsKey = document.getElementById('crsSelect') ? document.getElementById('crsSelect').value : 'johor_gdm2000';
  var origin = CASSINI_STATE_ORIGINS[crsKey] || CASSINI_STATE_ORIGINS["johor_gdm2000"];
  if (crsKey === 'custom') {
    var baseLat = parseFloat(document.getElementById('datumLat').value) || 1.4655;
    var baseLng = parseFloat(document.getElementById('datumLng').value) || 103.7578;
    origin = { lat: baseLat, lng: baseLng, e0: 0, n0: 0, a: 6378137.0, f: 1/298.257222101 };
  }
  return origin;
}

function getWGS84Coords(easting, northing) {
  var origin = getCrsOrigin();
  var a = origin.a, f = origin.f;
  var e2 = 2 * f - f * f;
  var lat0 = origin.lat * (Math.PI / 180);
  var lng0 = origin.lng * (Math.PI / 180);

  function meridianDistance(phi) {
    return a * ((1 - e2/4 - 3*e2*e2/64 - 5*e2*e2*e2/256) * phi -
                (3*e2/8 + 3*e2*e2/32 + 45*e2*e2*e2/1024) * Math.sin(2*phi) +
                (15*e2*e2/256 + 45*e2*e2*e2/1024) * Math.sin(4*phi) -
                (35*e2*e2/3072) * Math.sin(6*phi));
  }

  var dx = easting - origin.e0;
  var dy = northing - origin.n0;
  var M1 = meridianDistance(lat0) + dy;

  var phi1 = lat0;
  for (var i = 0; i < 7; i++) {
    phi1 = phi1 + (M1 - meridianDistance(phi1)) / a;
  }

  var sinPhi1 = Math.sin(phi1), cosPhi1 = Math.cos(phi1), tanPhi1 = Math.tan(phi1);
  var N1 = a / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1);
  var R1 = a * (1 - e2) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5);
  var T1 = tanPhi1 * tanPhi1;
  var D = dx / N1;

  var lat = phi1 - (tanPhi1 * N1 / R1) * ((D * D / 2) - (1 + 3 * T1) * (Math.pow(D, 4) / 24));
  var lng = lng0 + (D - T1 * (Math.pow(D, 3) / 3) + (1 + 3 * T1) * T1 * (Math.pow(D, 5) / 15)) / cosPhi1;

  return { lat: lat * (180 / Math.PI), lng: lng * (180 / Math.PI) };
}

function setupKeyboardListeners() {
  window.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      clearSelections();
      if (pickDatumMode) togglePickDatum();
    }
  });
}

function toggleLegendCollapse() {
  var body = document.getElementById('mapLegendBody');
  var icon = document.getElementById('legendCollapseIcon');
  if (!body || !icon) return;
  var isHidden = body.style.display === 'none';
  body.style.display = isHidden ? 'block' : 'none';
  icon.innerText = isHidden ? '▾' : '▸';
}

function toggleLegendVisibility(show) {
  var legend = document.getElementById('mapLegend');
  if (legend) legend.style.display = show ? 'block' : 'none';
}