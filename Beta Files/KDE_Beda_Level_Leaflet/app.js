/**
 * KDE Cadastral CAD & Mapping Engine — Leaflet.js Architecture
 * Sequential EQC & CPDG Johor Workflow (Traverse vs. Lot Tanda Sempadan + Pelan Akui Renderer)
 * Copyright © CPDG Johor
 */

var points = [];
var legs = [];
var lotRecords = [];
var datumPoints = [];
var fbkRawChecks = [];
var poComparisonList = [];
var ndcdbMarkList = [];

const LINK_TO_METER = 0.201168;

var undoStack = [];
var redoStack = [];

var selectedLegIndex = null;
var selectedLotIndex = null;
var pendingLegData = null;

var pickTargetField = null;
var isMeasureMode = false;
var measurePoints = [];

var isAreaMode = false;
var areaPoints = [];

var isLotCreationMode = false;
var activeLotPa = '';
var activeLotUpi = '';
var activeLotCustomLabel = '';
var activeLotNodes = [];

var toastTimer = null;
var inspectedStationId = null;

/* Leaflet Map & Layer Groups */
var map = null;
var activeTileLayer = null;
var currentBasemap = 'google_sat';
var basemapAlpha = 0.85;

var lotPolygonsLayer = null;
var surveyLinesLayer = null;
var lineLabelsLayer = null;
var stationsLayer = null;
var tempOverlayLayer = null;

const TILE_PROVIDERS = {
  google_sat: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
  google_streets: 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
  esri_sat: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}.jpg',
  esri_topo: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}.jpg',
  osm: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
};

window.onload = function() {
  initLeafletMap();
  setupKeyboardListeners();
  setupResizableSidebar();
  setupDragAndDrop();

  var crsDropdown = document.getElementById('crsSelect');
  if (crsDropdown) crsDropdown.value = 'johor_gdm2000';

  updateStnTable();
  updateLineLogDropdowns();
  updateTable();
  updateLotTable();
  updateDispMarkDropdown();
  updateUndoRedoUI();
};

function initLeafletMap() {
  map = L.map('cadMap', {
    zoomControl: false,
    attributionControl: false,
    maxZoom: 22
  }).setView([1.4655, 103.7578], 17); // Wisma Persekutuan Johor Bahru default

  lotPolygonsLayer = L.layerGroup().addTo(map);
  surveyLinesLayer = L.layerGroup().addTo(map);
  lineLabelsLayer = L.layerGroup().addTo(map);
  stationsLayer = L.layerGroup().addTo(map);
  tempOverlayLayer = L.layerGroup().addTo(map);

  setBasemap('google_sat');

  map.on('click', function() {
    clearSelections();
  });

  // Keep rotated Pelan Akui bearing/distance labels aligned with zoom changes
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
  if (activeTileLayer) {
    activeTileLayer.setOpacity(basemapAlpha);
  }
}

function isPelanAkuiSheet() {
  return currentBasemap === 'pelan_akui';
}

/* --- Area Calculation Utility (Shoelace Formula) --- */
function computePolygonAreaAndPerimeter(coords) {
  if (!coords || coords.length < 3) {
    return { areaSqM: 0, areaHa: 0, areaAc: 0, areaSqFt: 0, perimeterM: 0 };
  }

  var n = coords.length;
  var pts = coords.slice();
  if (pts[0].e === pts[n - 1].e && pts[0].n === pts[n - 1].n) {
    pts.pop();
    n = pts.length;
  }
  if (n < 3) {
    return { areaSqM: 0, areaHa: 0, areaAc: 0, areaSqFt: 0, perimeterM: 0 };
  }

  var areaSum = 0;
  var perimeter = 0;
  for (var i = 0; i < n; i++) {
    var j = (i + 1) % n;
    areaSum += (pts[i].e * pts[j].n) - (pts[j].e * pts[i].n);
    perimeter += Math.hypot(pts[j].e - pts[i].e, pts[j].n - pts[i].n);
  }

  var areaSqM = Math.abs(areaSum) / 2.0;
  return {
    areaSqM: areaSqM,
    areaHa: areaSqM / 10000.0,
    areaAc: areaSqM / 4046.8564224,
    areaSqFt: areaSqM * 10.7639104,
    perimeterM: perimeter
  };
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

  toastTimer = setTimeout(function() {
    toast.style.display = 'none';
  }, 3500);
}

function toggleDropdown(e, menuId) {
  if (e) e.stopPropagation();
  var menu = document.getElementById(menuId);
  var isAlreadyOpen = menu.classList.contains('show');
  document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('show'));
  if (!isAlreadyOpen) menu.classList.add('show');
}

window.addEventListener('click', function(e) {
  if (!e.target.closest('.dropdown-container')) {
    document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('show'));
  }
});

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
    var newWidth = e.clientX;
    if (newWidth >= 300 && newWidth <= 640) {
      sidebar.style.width = newWidth + 'px';
      sidebar.style.minWidth = newWidth + 'px';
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
      Array.from(e.dataTransfer.files).forEach(f => processFile(f));
    }
  });
}

function handleFileSelect(e) {
  if (e.target.files.length > 0) {
    Array.from(e.target.files).forEach(f => processFile(f));
  }
  e.target.value = '';
}

function processFile(file) {
  var reader = new FileReader();
  reader.onload = function(e) {
    var clearToggle = document.getElementById('clearBeforeImportToggle');
    if (clearToggle && clearToggle.checked) {
      document.getElementById('importPasteArea').value = e.target.result;
    } else {
      var cur = document.getElementById('importPasteArea').value;
      document.getElementById('importPasteArea').value = (cur && cur.trim()) ? (cur.trim() + "\n\n" + e.target.result) : e.target.result;
    }
    showToast(`Loaded "${file.name}". Click "Process Data" to import.`, "info");
  };
  reader.readAsText(file);
}

/* ==========================================================================
   SURVEY DATA PARSERS: 16ASCII (.FBK) & STAR*NET (.DAT)
   ========================================================================== */

function is16AsciiFbkLine(line) {
  if (!line || line.length < 220) return false;
  var meanBg = line.substring(152, 160).trim();
  var finalD = line.substring(196, 206).trim();
  var code = line.substring(220, 222).trim();
  return /^\d{1,3}\.\d{4}$/.test(meanBg) && !isNaN(parseFloat(finalD)) && /^\d{1,2}$/.test(code);
}

function classifyFbkComponentLayer(r) {
  if (r.code === '13' || r.code === '23' || r.code === '26') return 'lot';
  var atIsMark = (r.atType === 'BKL' || r.atType === 'BKB');
  var toIsMark = (r.toType === 'BKL' || r.toType === 'BKB');
  if (atIsMark && toIsMark) return 'lot';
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
      var recObj = {
        idx: idx, atStn: atStn, atType: atType, toStn: toStn, toType: toType,
        bgStr: meanBg, dist: finalD, code: code, ref1: ref1, ref2: ref2, layer: 'traverse'
      };
      recObj.layer = classifyFbkComponentLayer(recObj);
      raw.push(recObj);
    }
  });

  fbkRawChecks = raw.slice();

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
    if (r.code === '15') fullSet.push(r);
    else if (r.code === '12' && !subdividedMacroChords.has(r.atStn + '->' + r.toStn)) fullSet.push(r);
    else if (r.code === '13' && firstStepIndices.has(k)) fullSet.push(r);
    else if (r.code === '23' || r.code === '26') fullSet.push(r);
  }

  if (mode === 'eqc_traverse') return fullSet.filter(r => r.layer === 'traverse');
  if (mode === 'eqc_lot_only') return fullSet.filter(r => r.layer === 'lot' || r.layer === 'tie');
  if (mode === 'eqc_all') return raw.filter(r => r.code !== '22' && r.code !== '3' && r.code !== '11' && r.bgStr !== '0.0000');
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
    showToast("Please choose a file or paste data into the text box first!", "warning");
    return;
  }

  pushState();

  var clearBeforeImport = document.getElementById('clearBeforeImportToggle')
    ? document.getElementById('clearBeforeImportToggle').checked : true;

  if (clearBeforeImport) {
    points = [];
    legs = [];
    lotRecords = [];
    datumPoints = [];
    fbkRawChecks = [];
    poComparisonList = [];
    ndcdbMarkList = [];
    selectedLegIndex = null;
    selectedLotIndex = null;
  }

  var lines = rawText.split(/\r?\n/);
  var bRecords = [];
  var dRecords = [];
  var fixPoints = [];
  var checkCoordMarks = [];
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
        var isTrulyFixed = (stdE === '!' && stdN === '!');

        if (!isNaN(easting) && !isNaN(northing)) {
          stnMarkTypes[stnId] = 'BKL';
          if (isTrulyFixed) {
            if (!fixPoints.some(p => p.id === stnId)) fixPoints.push({ id: stnId, e: easting, n: northing });
          } else {
            checkCoordMarks.push({ id: stnId, e: easting, n: northing });
          }
        }
      } else if (code === 'B' && parts.length >= 3) {
        var stnPair = parts[1].split('-');
        if (stnPair.length === 2) {
          var alreadyPaired = bRecords.some(b =>
            (b.from === stnPair[0] && b.to === stnPair[1]) || (b.from === stnPair[1] && b.to === stnPair[0])
          );
          if (!alreadyPaired) {
            bRecords.push({ from: stnPair[0], to: stnPair[1], dmsStr: parts[2], obsCode: 'TRV', layer: 'traverse', isDat: true });
          }
        }
      } else if (code === 'D' && parts.length >= 3) {
        var stnPairD = parts[1].split('-');
        if (stnPairD.length === 2) {
          dRecords.push({ from: stnPairD[0], to: stnPairD[1], dist: parseFloat(parts[2]) });
        }
      }
    });

    if (fixPoints.length === 0 && checkCoordMarks.length > 0) {
      fixPoints.push(checkCoordMarks[0]);
    }

    if (bRecords.length === 0 && dRecords.length === 0) {
      lines.forEach(function(line) {
        var parts = line.trim().split(/[\s,]+/);
        if (parts.length >= 4 && !isNaN(parseFloat(parts[3]))) {
          bRecords.push({ from: parts[0], to: parts[1], dmsStr: parts[2], obsCode: 'CSV', layer: 'traverse', isDat: true });
          dRecords.push({ from: parts[0], to: parts[1], dist: parseFloat(parts[3]) });
        }
      });
    }
  }

  if (bRecords.length === 0 && fixPoints.length === 0) {
    showToast("Could not parse valid line or station records. Please check file content.", "warning");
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
  var initialLegCount = legs.length;

  var pairedRecords = [];
  bRecords.forEach(function(bRec, idx) {
    var dRec = (isFbkDetected && dRecords[idx]) ? dRecords[idx] : dRecords.find(d => (d.from === bRec.from && d.to === bRec.to) || (d.from === bRec.to && d.to === bRec.from));
    if (dRec) pairedRecords.push({ bRec: bRec, dRec: dRec });
  });

  var remaining = pairedRecords.slice();
  var maxPasses = 30;
  var pass = 0;
  var addedInPass = true;

  while (remaining.length > 0 && addedInPass && pass < maxPasses) {
    pass++;
    addedInPass = false;
    var nextRemaining = [];

    for (var i = 0; i < remaining.length; i++) {
      var item = remaining[i];
      var bRec = item.bRec;
      var dRec = item.dRec;

      var alreadyExists = legs.some(l => (l.from === bRec.from && l.to === bRec.to) || (l.from === bRec.to && l.to === bRec.from));
      if (alreadyExists) continue;

      var startPt = points.find(p => p.id === bRec.from);
      var targetPt = points.find(p => p.id === bRec.to);

      var dmsParts = bRec.dmsStr.split(/[-°'"]/);
      var deg = parseInt(dmsParts[0] || '0', 10);
      var min = parseInt(dmsParts[1] || '0', 10);
      var sec = parseInt(dmsParts[2] || '0', 10);

      var decDeg = deg + (min / 60) + (sec / 3600);
      var rad = decDeg * (Math.PI / 180);
      var dE = dRec.dist * Math.sin(rad);
      var dN = dRec.dist * Math.cos(rad);

      if (startPt) {
        if (bRec.fromType && !startPt.markType) startPt.markType = bRec.fromType;
        var calcE = startPt.e + dE;
        var calcN = startPt.n + dN;

        if (!targetPt) {
          var inferredToType = bRec.toType || stnMarkTypes[bRec.to] || (bRec.layer === 'lot' ? 'BKB' : 'STN');
          targetPt = { id: bRec.to, e: calcE, n: calcN, markType: inferredToType };
          points.push(targetPt);
        } else if (bRec.toType && !targetPt.markType) {
          targetPt.markType = bRec.toType;
        }

        legs.push({
          from: bRec.from, to: bRec.to, deg: deg, min: min, sec: sec,
          dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
          dist: dRec.dist, rawDist: dRec.dist, rawUnit: 'm',
          obsCode: bRec.obsCode || '', layer: bRec.layer || 'traverse',
          p1: startPt, p2: targetPt
        });
        addedInPass = true;
      } else if (targetPt) {
        if (bRec.toType && !targetPt.markType) targetPt.markType = bRec.toType;
        var calcE = targetPt.e - dE;
        var calcN = targetPt.n - dN;

        var inferredFromType = bRec.fromType || stnMarkTypes[bRec.from] || (bRec.layer === 'lot' ? 'BKB' : 'STN');
        startPt = { id: bRec.from, e: calcE, n: calcN, markType: inferredFromType };
        points.push(startPt);

        legs.push({
          from: bRec.from, to: bRec.to, deg: deg, min: min, sec: sec,
          dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
          dist: dRec.dist, rawDist: dRec.dist, rawUnit: 'm',
          obsCode: bRec.obsCode || '', layer: bRec.layer || 'traverse',
          p1: startPt, p2: targetPt
        });
        addedInPass = true;
      } else {
        nextRemaining.push(item);
      }
    }
    remaining = nextRemaining;
  }

  // Separate closed Traverse loop edges from dead-end Radiation ties to Batu Sempadan for .DAT files
  if (!isFbkDetected && legs.length > 0) {
    var degMap = {};
    legs.forEach(l => {
      degMap[l.from] = (degMap[l.from] || 0) + 1;
      degMap[l.to] = (degMap[l.to] || 0) + 1;
    });

    legs.forEach(l => {
      if (l.obsCode === 'TRV' || l.obsCode === 'CSV') {
        var isSpur = (degMap[l.from] === 1 || degMap[l.to] === 1);
        if (isSpur) {
          l.layer = 'tie';
          l.obsCode = 'TIE';
          var stoneId = (degMap[l.to] === 1) ? l.to : l.from;
          var piktId = (degMap[l.to] === 1) ? l.from : l.to;
          var stonePt = points.find(p => p.id === stoneId);
          var piktPt = points.find(p => p.id === piktId);
          if (stonePt && !stnMarkTypes[stoneId]) {
            stonePt.markType = datumPoints.includes(stoneId) ? 'BKL' : 'BKB';
          }
          if (piktPt && !stnMarkTypes[piktId]) {
            piktPt.markType = 'Pkt';
          }
        } else {
          l.layer = 'traverse';
          l.obsCode = 'TRV';
          if (l.p1 && !stnMarkTypes[l.p1.id]) l.p1.markType = 'Pkt';
          if (l.p2 && !stnMarkTypes[l.p2.id]) l.p2.markType = 'Pkt';
        }
      }
    });
  }

  checkCoordMarks.forEach(cm => upsertNdcdbMark(cm.id, cm.e, cm.n));

  var addedLegsCount = legs.length - initialLegCount;
  if (legs.length > 0) {
    var lastLeg = legs[legs.length - 1];
    if (document.getElementById('fromStn')) document.getElementById('fromStn').value = lastLeg.to;
    if (document.getElementById('toStn')) document.getElementById('toStn').value = getNextStationId(lastLeg.to);
  }

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateDispMarkDropdown();
  renderPoComparisonTable();
  renderDisplacementTable();
  updateUndoRedoUI();
  renderMapLayers();
  zoomExtents();

  var srcLabel = isFbkDetected ? "16ASCII .FBK" : "Star*Net / Survey";
  showToast(`Imported ${srcLabel}: ${addedLegsCount} line(s) across ${points.length} stations.`, "success");
}

function clearAllJobData() {
  if (points.length === 0 && legs.length === 0 && lotRecords.length === 0) {
    document.getElementById('importPasteArea').value = '';
    showToast("Map is already empty.", "info");
    return;
  }

  pushState();

  points = [];
  legs = [];
  lotRecords = [];
  datumPoints = [];
  fbkRawChecks = [];
  poComparisonList = [];
  ndcdbMarkList = [];
  selectedLegIndex = null;
  selectedLotIndex = null;
  inspectedStationId = null;

  document.getElementById('importPasteArea').value = '';
  document.getElementById('initialStn').value = '';
  document.getElementById('datumE').value = '';
  document.getElementById('datumN').value = '';
  if (document.getElementById('fromStn')) document.getElementById('fromStn').value = '';
  if (document.getElementById('toStn')) document.getElementById('toStn').value = '';
  document.getElementById('inspectorToast').style.display = 'none';

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateLotTable();
  updateDispMarkDropdown();
  renderPoComparisonTable();
  renderDisplacementTable();
  updateUndoRedoUI();
  renderMapLayers();
  map.setView([1.4655, 103.7578], 17);
  showToast("Cleared all job data. Ready for new survey.", "info");
}

/* ==========================================================================
   LEAFLET VECTOR & PELAN AKUI RENDERER
   ========================================================================== */

function formatBearingPaStyle(deg, min, sec) {
  var pad = n => String(n).padStart(2, '0');
  return `${deg}°   ${pad(min)}'   ${pad(sec)}"`;
}

function renderMapLayers() {
  if (!map) return;

  lotPolygonsLayer.clearLayers();
  surveyLinesLayer.clearLayers();
  lineLabelsLayer.clearLayers();
  stationsLayer.clearLayers();
  tempOverlayLayer.clearLayers();

  if (points.length === 0) return;

  var isPaMode = isPelanAkuiSheet();
  var showLotLayer = document.getElementById('showLotLayerToggle') ? document.getElementById('showLotLayerToggle').checked : true;
  var showTraverseLayer = document.getElementById('showTraverseLayerToggle') ? document.getElementById('showTraverseLayerToggle').checked : true;
  var showTieLayer = document.getElementById('showTieLayerToggle') ? document.getElementById('showTieLayerToggle').checked : true;
  var paAlignedLabels = document.getElementById('paAlignedLabelsToggle') ? document.getElementById('paAlignedLabelsToggle').checked : true;
  var showStnLabels = document.getElementById('showStnLabelsToggle') ? document.getElementById('showStnLabelsToggle').checked : true;
  var showLineData = document.getElementById('showLineDataToggle') ? document.getElementById('showLineDataToggle').checked : true;
  var showLotArea = document.getElementById('showLotAreaToggle') ? document.getElementById('showLotAreaToggle').checked : true;

  // Pre-compute WGS84 LatLng for all points
  var latLngCache = {};
  points.forEach(pt => {
    var g = getWGS84Coords(pt.e, pt.n);
    latLngCache[pt.id] = L.latLng(g.lat, g.lng);
  });

  // 1. Render Lot Polygons & Pelan Akui Area Stamps
  lotRecords.forEach((lot, lIdx) => {
    var polyLatLngs = [];
    var lotPts = [];
    lot.nodes.forEach(stnId => {
      var pt = points.find(p => p.id === stnId);
      if (pt && latLngCache[stnId]) {
        lotPts.push(pt);
        polyLatLngs.push(latLngCache[stnId]);
      }
    });

    if (polyLatLngs.length >= 3) {
      var isSel = (lIdx === selectedLotIndex);
      var poly = L.polygon(polyLatLngs, {
        color: isPaMode ? '#d92626' : (isSel ? '#ffea00' : '#ff4d4d'),
        weight: isSel ? 3.2 : 2.2,
        fillColor: isPaMode ? '#e62e2e' : (isSel ? '#ffea00' : '#e62e2e'),
        fillOpacity: isPaMode ? (isSel ? 0.12 : 0.03) : (isSel ? 0.25 : 0.14)
      }).addTo(lotPolygonsLayer);

      poly.on('click', function(e) {
        L.DomEvent.stopPropagation(e);
        selectLotRecord(lIdx, true);
      });

      // Centroid Area Stamp (PTD / Lot, m², ha, ek)
      var cE = lotPts.reduce((acc, p) => acc + p.e, 0) / lotPts.length;
      var cN = lotPts.reduce((acc, p) => acc + p.n, 0) / lotPts.length;
      var cGps = getWGS84Coords(cE, cN);
      var geom = computePolygonAreaAndPerimeter(lotPts);
      var titleStr = lot.lotTitle || `Lot ${lot.lotNo}`;

      var stampHtml = `<div class="lot-stamp ${isPaMode ? 'pa-mode' : ''}">` +
        `<div class="lot-stamp-title">${titleStr}</div>` +
        (showLotArea
          ? `<div class="lot-stamp-area">${geom.areaSqM.toFixed(1)} m²<br>${geom.areaHa.toFixed(4)} ha<br>(${geom.areaAc.toFixed(4)} ek)</div>`
          : '') +
        `</div>`;

      L.marker([cGps.lat, cGps.lng], {
        icon: L.divIcon({ className: 'lot-stamp-wrap', html: stampHtml, iconSize: [0, 0] }),
        interactive: false
      }).addTo(lotPolygonsLayer);

      if (isSel) {
        lot.nodes.forEach((stnId, orderIdx) => {
          if (latLngCache[stnId]) {
            L.marker(latLngCache[stnId], {
              icon: L.divIcon({
                className: 'stn-fix-icon',
                html: `<div class="lot-order-badge">${orderIdx + 1}</div>`,
                iconSize: [0, 0]
              }),
              interactive: false
            }).addTo(tempOverlayLayer);
          }
        });
      }
    }
  });

  // 2. Render In-Progress Active Lot or Area Polygon
  var activePolyNodes = isLotCreationMode ? activeLotNodes : (isAreaMode ? areaPoints.map(p => p.id) : []);
  if (activePolyNodes.length >= 1) {
    var activeLatLngs = activePolyNodes.map(id => latLngCache[id]).filter(Boolean);
    if (activeLatLngs.length >= 2) {
      L.polyline(activeLatLngs, {
        color: isAreaMode ? '#25d366' : '#d92626',
        weight: 2.5,
        dashArray: '6, 4'
      }).addTo(tempOverlayLayer);
    }
    activePolyNodes.forEach((stnId, idx) => {
      if (latLngCache[stnId]) {
        L.marker(latLngCache[stnId], {
          icon: L.divIcon({
            className: 'stn-fix-icon',
            html: `<div class="lot-order-badge">${idx + 1}</div>`,
            iconSize: [0, 0]
          }),
          interactive: false
        }).addTo(tempOverlayLayer);
      }
    });
  }

  // 3. Render Survey Lines (Component B: Lot Boundary vs Component A: Traverse & Ties)
  legs.forEach((leg, idx) => {
    var legLayer = leg.layer || 'traverse';
    if (legLayer === 'lot' && !showLotLayer) return;
    if (legLayer === 'traverse' && !showTraverseLayer) return;
    if (legLayer === 'tie' && !showTieLayer) return;

    var ll1 = latLngCache[leg.from];
    var ll2 = latLngCache[leg.to];
    if (!ll1 || !ll2) return;

    var isSelected = (idx === selectedLegIndex);
    var isCalcLine = (leg.obsCode === '26');
    var isLotLine = (legLayer === 'lot');

    var lineStyle = {
      color: '#00f2ff',
      weight: 2.2,
      dashArray: null
    };

    if (isSelected) {
      lineStyle.color = '#ff00ea';
      lineStyle.weight = 4.5;
    } else if (isLotLine) {
      lineStyle.color = isPaMode ? '#d92626' : '#ff4d4d';
      lineStyle.weight = 2.6;
      lineStyle.dashArray = isCalcLine ? '7, 4' : null;
    } else if (legLayer === 'traverse') {
      lineStyle.color = isPaMode ? '#495057' : '#00f2ff';
      lineStyle.weight = isPaMode ? 1.4 : 2.0;
    } else {
      lineStyle.color = isPaMode ? '#868e96' : '#6c757d';
      lineStyle.weight = 1.3;
      lineStyle.dashArray = '4, 4';
    }

    var polyLine = L.polyline([ll1, ll2], lineStyle).addTo(surveyLinesLayer);
    polyLine.on('click', function(e) {
      L.DomEvent.stopPropagation(e);
      selectLegRecord(idx, true);
    });

    if (showLineData) {
      var midLat = (ll1.lat + ll2.lat) / 2;
      var midLng = (ll1.lng + ll2.lng) / 2;
      var bgStr = paAlignedLabels ? formatBearingPaStyle(leg.deg, leg.min, leg.sec) : leg.dmsFormatted;
      var distStr = `${leg.dist.toFixed(3)}${paAlignedLabels ? '' : 'm'}`;

      var lblHtml = `<div class="pa-line-label ${isPaMode ? 'pa-mode' : ''} ${isSelected ? 'selected-line-lbl' : ''}" data-ll1="${ll1.lat},${ll1.lng}" data-ll2="${ll2.lat},${ll2.lng}">` +
        `<span class="pa-line-bg">${bgStr}</span>` +
        `<span class="pa-line-dist">${distStr}</span>` +
        `</div>`;

      L.marker([midLat, midLng], {
        icon: L.divIcon({ className: 'pa-line-label-wrap', html: lblHtml, iconSize: [0, 0] }),
        interactive: false
      }).addTo(lineLabelsLayer);
    }
  });

  // 4. Render Stations & Batu Sempadan Marks
  points.forEach(pt => {
    var ll = latLngCache[pt.id];
    if (!ll) return;
    var isDatum = datumPoints.includes(pt.id);
    var marker = null;

    if (isDatum) {
      marker = L.marker(ll, {
        icon: L.divIcon({
          className: `stn-fix-icon ${isPaMode ? 'pa-mode' : ''}`,
          html: `<div class="stn-fix-triangle"></div>`,
          iconSize: [0, 0]
        })
      }).addTo(stationsLayer);
    } else if (pt.markType === 'BKL') {
      marker = L.circleMarker(ll, {
        radius: 5,
        color: isPaMode ? '#1a1a1a' : '#25d366',
        weight: 2,
        fillColor: isPaMode ? '#ffffff' : '#090a0e',
        fillOpacity: 1
      }).addTo(stationsLayer);
    } else if (pt.markType === 'BKB') {
      marker = L.circleMarker(ll, {
        radius: 5,
        color: isPaMode ? '#1a1a1a' : '#ff88ff',
        weight: 1.2,
        fillColor: isPaMode ? '#d92626' : '#ff88ff',
        fillOpacity: 1
      }).addTo(stationsLayer);
    } else {
      marker = L.circleMarker(ll, {
        radius: 4,
        color: isPaMode ? '#495057' : '#00f2ff',
        weight: 1.5,
        fillColor: isPaMode ? '#495057' : '#00f2ff',
        fillOpacity: 1
      }).addTo(stationsLayer);
    }

    if (showStnLabels) {
      var lblText = isDatum ? `FIX ${pt.id}` : pt.id;
      marker.bindTooltip(lblText, {
        permanent: true,
        direction: 'right',
        offset: [6, 0],
        className: `stn-lbl-tooltip ${isPaMode ? 'pa-mode' : ''}`
      });
    }

    marker.on('click', function(e) {
      L.DomEvent.stopPropagation(e);
      handleStationNodeClick(pt);
    });
  });

  updateRotatedLineLabels();
}

function updateRotatedLineLabels() {
  if (!map) return;
  var paAligned = document.getElementById('paAlignedLabelsToggle') ? document.getElementById('paAlignedLabelsToggle').checked : true;
  var labels = document.querySelectorAll('.pa-line-label');

  labels.forEach(el => {
    if (!paAligned) {
      el.style.setProperty('--rot', '0deg');
      return;
    }
    var p1Parts = el.getAttribute('data-ll1').split(',');
    var p2Parts = el.getAttribute('data-ll2').split(',');
    var scr1 = map.latLngToLayerPoint([parseFloat(p1Parts[0]), parseFloat(p1Parts[1])]);
    var scr2 = map.latLngToLayerPoint([parseFloat(p2Parts[0]), parseFloat(p2Parts[1])]);

    var dx = scr2.x - scr1.x;
    var dy = scr2.y - scr1.y;
    var segLen = Math.hypot(dx, dy);

    if (segLen < 26) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'inline-block';

    var deg = Math.atan2(dy, dx) * (180 / Math.PI);
    if (deg > 90 || deg < -90) deg += 180;
    el.style.setProperty('--rot', `${deg.toFixed(1)}deg`);
  });
}

function handleStationNodeClick(foundPoint) {
  var toast = document.getElementById('inspectorToast');

  if (pickTargetField === 'datum') {
    document.getElementById('initialStn').value = foundPoint.id;
    document.getElementById('datumE').value = foundPoint.e.toFixed(3);
    document.getElementById('datumN').value = foundPoint.n.toFixed(3);
    togglePickMode('datum');
    openDatumModal(foundPoint.id);
    return;
  }

  if (isLotCreationMode) {
    if (activeLotNodes.length >= 3 && foundPoint.id === activeLotNodes[0]) {
      activeLotNodes.push(foundPoint.id);
      var lotDisplayNo = extractLotNoFromUpi(activeLotUpi);
      var titleStr = activeLotCustomLabel || `Lot ${lotDisplayNo}`;

      pushState();
      materializeLotBoundaryLegs(activeLotNodes);

      lotRecords.push({
        pa: activeLotPa, upi: activeLotUpi, lotNo: lotDisplayNo,
        lotTitle: titleStr, nodes: JSON.parse(JSON.stringify(activeLotNodes))
      });

      isLotCreationMode = false;
      document.getElementById('pickBanner').style.display = 'none';
      document.getElementById('cadMap').classList.remove('pick-cursor');

      updateLineLogDropdowns();
      updateTable();
      updateLotTable();
      switchTab('step4');
      renderMapLayers();
      showToast(`Lot Stn [${activeLotPa} | ${titleStr}] created!`, "success");
      return;
    }

    activeLotNodes.push(foundPoint.id);
    var banner = document.getElementById('pickBanner');
    banner.innerText = `📦 LOT [${activeLotPa}]: ADDED STN ${foundPoint.id} (COUNT: ${activeLotNodes.length}). CLICK START NODE (${activeLotNodes[0]}) TO CLOSE`;
    renderMapLayers();
    return;
  }

  if (isAreaMode) {
    if (areaPoints.length >= 3 && foundPoint.id === areaPoints[0].id) {
      var geom = computePolygonAreaAndPerimeter(areaPoints);
      document.getElementById('toastTitle').innerText = "📐 ENCLOSED BOUNDARY AREA";
      document.getElementById('toastBody').innerHTML =
        `Nodes: <b>${areaPoints.map(p => p.id).join(' ➔ ')}</b><br>` +
        `Area (m²): <b>${geom.areaSqM.toFixed(3)} m²</b><br>` +
        `Area (Hectares): <b>${geom.areaHa.toFixed(4)} ha</b><br>` +
        `Area (Acres): <b>${geom.areaAc.toFixed(4)} ac</b><br>` +
        `Perimeter: <b>${geom.perimeterM.toFixed(3)} m</b>`;
      toast.style.display = 'block';
      toggleAreaTool();
      return;
    }

    areaPoints.push(foundPoint);
    var bnr = document.getElementById('pickBanner');
    bnr.innerText = `📐 AREA TOOL: ADDED STN ${foundPoint.id} (COUNT: ${areaPoints.length}). ${areaPoints.length >= 3 ? 'CLICK START TO CLOSE' : 'CLICK NEXT NODE'}`;
    renderMapLayers();
    return;
  }

  if (isMeasureMode) {
    measurePoints.push(foundPoint);
    var mBanner = document.getElementById('pickBanner');

    if (measurePoints.length === 1) {
      mBanner.innerText = `📐 POINT 1: ${foundPoint.id} SELECTED. CLICK SECOND NODE`;
    } else if (measurePoints.length === 2) {
      var p1 = measurePoints[0];
      var p2 = measurePoints[1];
      var dE = p2.e - p1.e;
      var dN = p2.n - p1.n;
      var distanceM = Math.hypot(dE, dN);
      var distanceLk = distanceM / LINK_TO_METER;
      var deg = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;

      document.getElementById('toastTitle').innerText = "📐 INVERSE MEASUREMENT";
      document.getElementById('toastBody').innerHTML =
        `From: <b>${p1.id}</b> ➔ To: <b>${p2.id}</b><br>` +
        `Bearing: <b>${formatDecimalDegreesToDMS(deg)}</b><br>` +
        `Dist (m): <b>${distanceM.toFixed(3)} m</b><br>` +
        `Dist (lk): <b>${distanceLk.toFixed(2)} lk</b>`;
      toast.style.display = 'block';

      toggleMeasureTool();

      var g1 = getWGS84Coords(p1.e, p1.n);
      var g2 = getWGS84Coords(p2.e, p2.n);
      L.polyline([[g1.lat, g1.lng], [g2.lat, g2.lng]], {
        color: '#ffea00', weight: 3, dashArray: '6, 4'
      }).addTo(tempOverlayLayer);
    }
    return;
  }

  if (pickTargetField) {
    if (pickTargetField === 'from') {
      document.getElementById('fromStn').value = foundPoint.id;
      document.getElementById('toStn').value = getNextStationId(foundPoint.id);
    } else if (pickTargetField === 'to') {
      document.getElementById('toStn').value = foundPoint.id;
    }
    togglePickMode(pickTargetField);
    return;
  }

  // Default: Station Inspector
  var gps = getWGS84Coords(foundPoint.e, foundPoint.n);
  var isDatum = datumPoints.includes(foundPoint.id);
  inspectedStationId = foundPoint.id;

  var markInfo = foundPoint.markType ? ` (${foundPoint.markType})` : '';
  document.getElementById('toastTitle').innerText = (isDatum ? "🔺 FIX STN: " : "STN: ") + foundPoint.id + markInfo;
  document.getElementById('toastBody').innerHTML =
    `Easting (X): <b>${foundPoint.e.toFixed(3)}</b><br>` +
    `Northing (Y): <b>${foundPoint.n.toFixed(3)}</b><br>` +
    `GPS Latitude: <b>${gps.lat.toFixed(6)}°</b><br>` +
    `GPS Longitude: <b>${gps.lng.toFixed(6)}°</b><br>` +
    `Mark / Status: <b style="color: ${isDatum ? '#ffea00' : '#00f2ff'}">${foundPoint.markType || 'STN'} ${isDatum ? '(FIX 🔺)' : ''}</b>`;

  var datumBtn = document.getElementById('toastDatumBtn');
  datumBtn.style.display = 'block';
  datumBtn.onclick = function() { openDatumModal(foundPoint.id); };
  datumBtn.innerText = isDatum ? "Edit Fix Coordinates" : "Set as Fix Point";

  var deleteStnBtn = document.getElementById('toastDeleteStnBtn');
  if (deleteStnBtn) deleteStnBtn.style.display = 'block';

  toast.style.display = 'block';
}

function clearSelections() {
  selectedLegIndex = null;
  selectedLotIndex = null;
  inspectedStationId = null;
  document.getElementById('inspectorToast').style.display = 'none';
  updateTableHighlight();
  updateLotTableHighlight();
  renderMapLayers();
}

function zoomIn() { if (map) map.zoomIn(); }
function zoomOut() { if (map) map.zoomOut(); }

function zoomExtents() {
  if (!map) return;
  if (points.length === 0) {
    map.setView([1.4655, 103.7578], 17);
    return;
  }
  var latLngs = points.map(p => {
    var g = getWGS84Coords(p.e, p.n);
    return [g.lat, g.lng];
  });
  var bounds = L.latLngBounds(latLngs);
  map.fitBounds(bounds, { padding: [70, 70], maxZoom: 20 });
}

/* ==========================================================================
   DATUM FIX, MODALS & STATE HISTORY
   ========================================================================== */

function addOrUpdateFixPoint() {
  var stnId = document.getElementById('initialStn').value.trim();
  var eVal = parseFloat(document.getElementById('datumE').value);
  var nVal = parseFloat(document.getElementById('datumN').value);

  if (!stnId || isNaN(eVal) || isNaN(nVal)) {
    showToast("Please enter a valid Station ID, Easting, and Northing coordinates.", "warning");
    return;
  }

  pushState();

  var existingPt = points.find(p => p.id.toLowerCase() === stnId.toLowerCase());
  if (existingPt) {
    var deltaE = eVal - existingPt.e;
    var deltaN = nVal - existingPt.n;
    points.forEach(p => { p.e += deltaE; p.n += deltaN; });
    if (!datumPoints.includes(existingPt.id)) datumPoints.push(existingPt.id);
  } else {
    points.push({ id: stnId, e: eVal, n: nVal, markType: 'FIX' });
    datumPoints.push(stnId);
  }

  if (document.getElementById('fromStn')) document.getElementById('fromStn').value = stnId;
  if (document.getElementById('toStn')) document.getElementById('toStn').value = getNextStationId(stnId);

  relinkLegPointers();
  updateTable();
  updateStnTable();
  renderDisplacementTable();
  renderMapLayers();
  zoomExtents();
  showToast(`🔺 Station ${stnId} set as Fix Point (E: ${eVal.toFixed(3)}, N: ${nVal.toFixed(3)})`, "success");
}

function openDatumModal(stnId) {
  var pt = points.find(p => p.id === stnId);
  if (!pt) return;

  document.getElementById('datumStnId').value = pt.id;
  document.getElementById('datumStnDisplay').value = pt.id;
  document.getElementById('datumEastingInput').value = pt.e.toFixed(3);
  document.getElementById('datumNorthingInput').value = pt.n.toFixed(3);

  var isDatum = datumPoints.includes(pt.id);
  document.getElementById('removeDatumBtn').style.display = isDatum ? 'block' : 'none';
  document.getElementById('datumModal').style.display = 'flex';
}

function closeDatumModal() { document.getElementById('datumModal').style.display = 'none'; }

function saveDatumCoordinates() {
  var stnId = document.getElementById('datumStnId').value;
  var newE = parseFloat(document.getElementById('datumEastingInput').value);
  var newN = parseFloat(document.getElementById('datumNorthingInput').value);

  if (isNaN(newE) || isNaN(newN)) {
    showToast("Please enter valid numerical Easting and Northing coordinates.", "warning");
    return;
  }

  pushState();
  var pt = points.find(p => p.id === stnId);
  if (pt) {
    pt.e = newE; pt.n = newN;
    if (!datumPoints.includes(stnId)) datumPoints.push(stnId);
  }

  closeDatumModal();
  recomputeTraverseChain();
  updateStnTable();
  renderDisplacementTable();
  showToast(`Updated coordinates for Station ${stnId}.`, "success");
}

function removeSelectedDatum() {
  var stnId = document.getElementById('datumStnId').value;
  var idx = datumPoints.indexOf(stnId);
  if (idx !== -1) {
    pushState();
    datumPoints.splice(idx, 1);
    closeDatumModal();
    recomputeTraverseChain();
    updateStnTable();
    showToast(`Unset Fix status for Station ${stnId}.`, "info");
  }
}

function deleteStationFromDatumModal() {
  var stnId = document.getElementById('datumStnId').value;
  closeDatumModal();
  promptDeleteStation(stnId);
}

function promptDeleteStationFromToast() {
  if (inspectedStationId) promptDeleteStation(inspectedStationId);
}

function promptDeleteStation(stnId) {
  var connectedLegs = legs.filter(l => l.from === stnId || l.to === stnId);
  var isFix = datumPoints.includes(stnId);

  document.getElementById('pendingDeleteStnId').value = stnId;
  var warningText = `Are you sure you want to delete ${isFix ? 'Fix Station 🔺' : 'Station ⭕'} <b>${stnId}</b>?<br><br>`;
  warningText += connectedLegs.length > 0
    ? `⚠️ This station is connected to <b>${connectedLegs.length} line(s)</b>. Deleting it will also remove all connected lines.`
    : `This station has no connected lines.`;

  document.getElementById('deleteStnWarningBody').innerHTML = warningText;
  document.getElementById('deleteStnModal').style.display = 'flex';
}

function closeDeleteStnModal() {
  document.getElementById('pendingDeleteStnId').value = '';
  document.getElementById('deleteStnModal').style.display = 'none';
}

function confirmExecuteDeleteStation() {
  var stnId = document.getElementById('pendingDeleteStnId').value;
  if (!stnId) return;

  pushState();
  points = points.filter(p => p.id !== stnId);
  datumPoints = datumPoints.filter(id => id !== stnId);

  var removedLegsCount = 0;
  for (var i = legs.length - 1; i >= 0; i--) {
    if (legs[i].from === stnId || legs[i].to === stnId) {
      legs.splice(i, 1);
      removedLegsCount++;
    }
  }

  lotRecords.forEach(lot => {
    lot.nodes = lot.nodes.filter(id => id !== stnId);
  });

  closeDeleteStnModal();
  clearSelections();
  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateLotTable();
  updateDispMarkDropdown();
  updateUndoRedoUI();
  renderMapLayers();

  showToast(`Deleted Station ${stnId} ${removedLegsCount > 0 ? `and ${removedLegsCount} line(s)` : ''}.`, "info");
}

function onCrsChange() {
  var val = document.getElementById('crsSelect').value;
  document.getElementById('customGpsBlock').style.display = (val === 'custom') ? 'block' : 'none';
  renderMapLayers();
  zoomExtents();
}

/* ==========================================================================
   4-STEP SEQUENTIAL TAB & TOOL MODE CONTROLS
   ========================================================================== */

function switchTab(tab) {
  ['step1', 'step2', 'step3', 'step4'].forEach(function(s, idx) {
    var el = document.getElementById('tab-' + s);
    var btn = document.getElementById('tabStep' + (idx + 1) + 'Btn');
    if (el) el.style.display = (tab === s) ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', tab === s);
  });

  if (tab === 'step2') {
    computeCurrentTraverseClosure();
    updateLineLogDropdowns();
    updateTable();
    updateStnTable();
  } else if (tab === 'step3') {
    renderPoComparisonTable();
  } else if (tab === 'step4') {
    updateDispMarkDropdown();
    renderDisplacementTable();
    updateLotTable();
  }
}

function switchStep2SubTab(sub) {
  ['bowditch', 'logs', 'tools'].forEach(function(v) {
    var el = document.getElementById('step2-subview-' + v);
    var btn = document.getElementById('subTabStep2' + v.charAt(0).toUpperCase() + v.slice(1) + 'Btn');
    if (el) el.style.display = (sub === v) ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', sub === v);
  });
  if (sub === 'bowditch') computeCurrentTraverseClosure();
  else if (sub === 'logs') { updateLineLogDropdowns(); updateTable(); updateStnTable(); }
}

function switchDataSubTab(sub) {
  var linesEl = document.getElementById('data-subview-lines');
  var stnsEl = document.getElementById('data-subview-stns');
  var manualEl = document.getElementById('data-subview-manual');
  if (linesEl) linesEl.style.display = (sub === 'lines') ? 'block' : 'none';
  if (stnsEl) stnsEl.style.display = (sub === 'stns') ? 'block' : 'none';
  if (manualEl) manualEl.style.display = (sub === 'manual') ? 'block' : 'none';

  if (document.getElementById('subTabLinesBtn')) document.getElementById('subTabLinesBtn').classList.toggle('active', sub === 'lines');
  if (document.getElementById('subTabStnsBtn')) document.getElementById('subTabStnsBtn').classList.toggle('active', sub === 'stns');
  if (document.getElementById('subTabAddManualBtn')) document.getElementById('subTabAddManualBtn').classList.toggle('active', sub === 'manual');

  if (sub === 'lines') { updateLineLogDropdowns(); updateTable(); }
  else if (sub === 'stns') updateStnTable();
}

function openLotModal() {
  if (points.length < 3) {
    showToast("At least 3 survey stations are required to create a Lot boundary!", "warning");
    return;
  }
  document.getElementById('lotModal').style.display = 'flex';
}

function closeLotModal() { document.getElementById('lotModal').style.display = 'none'; }

function extractLotNoFromUpi(upiStr) {
  if (upiStr.length >= 10) {
    var rawNum = upiStr.substring(9);
    var parsedInt = parseInt(rawNum, 10);
    return !isNaN(parsedInt) ? parsedInt.toString() : rawNum;
  }
  var lotNumMatch = upiStr.match(/(\d+)$/);
  return lotNumMatch ? parseInt(lotNumMatch[1], 10).toString() : upiStr;
}

function startLotSelection() {
  var pa = document.getElementById('lotPaInput').value.trim();
  var upi = document.getElementById('lotUpiInput').value.trim();
  var customLabel = document.getElementById('lotCustomLabelInput') ? document.getElementById('lotCustomLabelInput').value.trim() : '';

  if (!pa || !upi) {
    showToast("Please enter valid No. PA and UPI.", "warning");
    return;
  }

  if (lotRecords.some(l => l.upi.toLowerCase() === upi.toLowerCase())) {
    showToast(`Duplicate UPI error: UPI [${upi}] already exists!`, "warning");
    return;
  }

  activeLotPa = pa;
  activeLotUpi = upi;
  activeLotCustomLabel = customLabel;
  activeLotNodes = [];
  isLotCreationMode = true;

  closeLotModal();

  var banner = document.getElementById('pickBanner');
  banner.innerText = `📦 LOT [${activeLotPa} | ${activeLotCustomLabel || activeLotUpi}]: CLICK BOUNDARY STONES CLOCKWISE (CLICK START NODE AGAIN TO CLOSE)`;
  banner.style.display = 'block';
  document.getElementById('cadMap').classList.add('pick-cursor');
}

function materializeLotBoundaryLegs(lotNodes) {
  if (!lotNodes || lotNodes.length < 3) return 0;
  var pad = n => String(n).padStart(2, '0');
  var added = 0;

  for (var i = 0; i < lotNodes.length - 1; i++) {
    var u = lotNodes[i];
    var v = lotNodes[i + 1];
    if (!u || !v || u === v) continue;

    var p1 = points.find(p => p.id === u);
    var p2 = points.find(p => p.id === v);
    if (!p1 || !p2) continue;

    var exists = legs.some(l => l.layer === 'lot' && ((l.from === u && l.to === v) || (l.from === v && l.to === u)));
    if (exists) continue;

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
      dist: distM, rawDist: distM, rawUnit: 'm',
      obsCode: 'INV', layer: 'lot', p1: p1, p2: p2
    });
    added++;
  }
  return added;
}

function autoDetectLotPolygons() {
  var lotLegs = legs.filter(l => l.layer === 'lot');
  var cycle = [];

  if (lotLegs.length >= 3) {
    var adj = {};
    lotLegs.forEach(l => {
      if (!adj[l.from]) adj[l.from] = [];
      if (!adj[l.to]) adj[l.to] = [];
      if (!adj[l.from].includes(l.to)) adj[l.from].push(l.to);
      if (!adj[l.to].includes(l.from)) adj[l.to].push(l.from);
    });

    var pruned = true;
    var activeNodes = new Set(Object.keys(adj));
    while (pruned) {
      pruned = false;
      activeNodes.forEach(u => {
        var neighbors = (adj[u] || []).filter(v => activeNodes.has(v));
        if (neighbors.length < 2) { activeNodes.delete(u); pruned = true; }
      });
    }

    if (activeNodes.size >= 3) {
      var nodeList = Array.from(activeNodes);
      nodeList.sort((a, b) => {
        var pa = points.find(p => p.id === a);
        var pb = points.find(p => p.id === b);
        if (!pa || !pb) return 0;
        return pa.e !== pb.e ? pa.e - pb.e : pb.n - pa.n;
      });

      var startId = nodeList[0];
      cycle = [startId];
      var prevAngle = Math.PI;
      var currId = startId;

      for (var step = 0; step < 40; step++) {
        var pCurr = points.find(p => p.id === currId);
        var neighbors = (adj[currId] || []).filter(v => activeNodes.has(v));
        if (!pCurr || neighbors.length === 0) break;

        var bestNext = null;
        var bestTurn = Infinity;

        neighbors.forEach(nxtId => {
          if (cycle.length > 1 && nxtId === cycle[cycle.length - 2] && neighbors.length > 1) return;
          var pNxt = points.find(p => p.id === nxtId);
          if (!pNxt) return;
          var ang = Math.atan2(pNxt.n - pCurr.n, pNxt.e - pCurr.e);
          var incoming = (prevAngle + Math.PI) % (2 * Math.PI);
          var turn = (incoming - ang + 4 * Math.PI) % (2 * Math.PI);
          if (turn === 0) turn = 2 * Math.PI;
          if (turn < bestTurn) { bestTurn = turn; bestNext = nxtId; }
        });

        if (!bestNext) break;
        if (bestNext === startId && cycle.length >= 3) { cycle.push(startId); break; }
        if (cycle.includes(bestNext)) break;

        var pNextObj = points.find(p => p.id === bestNext);
        prevAngle = Math.atan2(pNextObj.n - pCurr.n, pNextObj.e - pCurr.e);
        cycle.push(bestNext);
        currId = bestNext;
      }
    }
  }

  if (cycle.length < 4 || cycle[0] !== cycle[cycle.length - 1]) {
    var stonePts = points.filter(p => p.markType === 'BKL' || p.markType === 'BKB');
    if (stonePts.length < 3) {
      showToast("Need at least 3 planted Batu Sempadan (BKL/BKB) or use '+ Trace Lot Clockwise'.", "warning");
      return;
    }

    var cE = stonePts.reduce((acc, p) => acc + p.e, 0) / stonePts.length;
    var cN = stonePts.reduce((acc, p) => acc + p.n, 0) / stonePts.length;

    var sortedStones = stonePts.slice().sort((a, b) => {
      var azA = (Math.atan2(a.e - cE, a.n - cN) + 2 * Math.PI) % (2 * Math.PI);
      var azB = (Math.atan2(b.e - cE, b.n - cN) + 2 * Math.PI) % (2 * Math.PI);
      return azA - azB;
    });

    cycle = sortedStones.map(p => p.id);
    cycle.push(cycle[0]);
  }

  pushState();
  var invAdded = materializeLotBoundaryLegs(cycle);

  var nextIndex = lotRecords.length + 1;
  var defaultPa = document.getElementById('lotPaInput') ? (document.getElementById('lotPaInput').value.trim() || 'PA NEW') : 'PA NEW';
  var defaultLotTitle = `LOT ${nextIndex}`;

  lotRecords.push({
    pa: defaultPa, upi: `010206000000${nextIndex}`,
    lotNo: nextIndex.toString(), lotTitle: defaultLotTitle, nodes: cycle
  });

  selectedLotIndex = lotRecords.length - 1;
  updateLineLogDropdowns();
  updateTable();
  updateLotTable();
  renderMapLayers();
  showToast(`Formed Lot from ${cycle.length - 1} Batu Sempadan (${invAdded} inverse boundary lines computed)!`, "success");
}

function toggleMeasureTool() {
  if (points.length < 2) {
    showToast("At least 2 logged stations are required to measure!", "warning");
    return;
  }
  isMeasureMode = !isMeasureMode;
  measurePoints = [];
  var btn = document.getElementById('measureBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  if (isMeasureMode) {
    if (isAreaMode) toggleAreaTool();
    if (pickTargetField) togglePickMode(pickTargetField);
    isLotCreationMode = false;
    btn.classList.add('active-tool');
    banner.innerText = "📐 MEASURE TOOL: CLICK FIRST STATION NODE";
    banner.style.display = 'block';
    mapDiv.classList.add('pick-cursor');
  } else {
    btn.classList.remove('active-tool');
    banner.style.display = 'none';
    mapDiv.classList.remove('pick-cursor');
    renderMapLayers();
  }
}

function toggleAreaTool() {
  if (points.length < 3) {
    showToast("At least 3 survey stations are required to calculate area!", "warning");
    return;
  }
  isAreaMode = !isAreaMode;
  areaPoints = [];
  var btn = document.getElementById('areaMeasureBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  if (isAreaMode) {
    if (isMeasureMode) toggleMeasureTool();
    if (pickTargetField) togglePickMode(pickTargetField);
    isLotCreationMode = false;
    btn.classList.add('active-tool');
    banner.innerText = "📐 AREA TOOL: CLICK STATION NODES AROUND BOUNDARY (CLICK START TO CLOSE)";
    banner.style.display = 'block';
    mapDiv.classList.add('pick-cursor');
  } else {
    btn.classList.remove('active-tool');
    banner.style.display = 'none';
    mapDiv.classList.remove('pick-cursor');
    renderMapLayers();
  }
}

function togglePickMode(target) {
  if (points.length === 0) {
    showToast("No stations available to pick! Upload data or set a Fix Point first.", "warning");
    return;
  }

  if (isMeasureMode) toggleMeasureTool();
  if (isAreaMode) toggleAreaTool();
  isLotCreationMode = false;

  var fromBtn = document.getElementById('pickFromBtn');
  var toBtn = document.getElementById('pickToBtn');
  var datumBtn = document.getElementById('pickDatumBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  if (pickTargetField === target) {
    pickTargetField = null;
    if (fromBtn) fromBtn.classList.remove('active-pick');
    if (toBtn) toBtn.classList.remove('active-pick');
    if (datumBtn) datumBtn.classList.remove('active-pick');
    banner.style.display = 'none';
    mapDiv.classList.remove('pick-cursor');
  } else {
    pickTargetField = target;
    if (fromBtn) fromBtn.classList.toggle('active-pick', target === 'from');
    if (toBtn) toBtn.classList.toggle('active-pick', target === 'to');
    if (datumBtn) datumBtn.classList.toggle('active-pick', target === 'datum');
    banner.innerText = `🎯 CLICK ANY STATION NODE TO ${target === 'datum' ? 'SET AS DATUM FIX' : 'SELECT ' + target.toUpperCase() + ' STN'}`;
    banner.style.display = 'block';
    mapDiv.classList.add('pick-cursor');
  }
}

function selectLotRecord(lotIdx, switchTabFlag) {
  selectedLotIndex = lotIdx;
  updateLotTableHighlight();
  renderMapLayers();

  var selectedLot = lotRecords[lotIdx];
  if (selectedLot) {
    var lotPts = [];
    selectedLot.nodes.forEach(stnId => {
      var pt = points.find(p => p.id === stnId);
      if (pt) lotPts.push(pt);
    });

    var geom = computePolygonAreaAndPerimeter(lotPts);
    var toast = document.getElementById('inspectorToast');
    var displayTitle = selectedLot.lotTitle || `Lot ${selectedLot.lotNo}`;
    document.getElementById('toastTitle').innerText = displayTitle;
    document.getElementById('toastBody').innerHTML =
      `PA No: <b>${selectedLot.pa}</b><br>` +
      `UPI: <b>${selectedLot.upi}</b><br>` +
      `Area (m²): <b>${geom.areaSqM.toFixed(1)} m²</b><br>` +
      `Area (ha): <b>${geom.areaHa.toFixed(4)} ha</b><br>` +
      `Area (ek): <b>(${geom.areaAc.toFixed(4)} ek)</b><br>` +
      `Perimeter: <b>${geom.perimeterM.toFixed(3)} m</b>`;
    document.getElementById('toastDatumBtn').style.display = 'none';
    toast.style.display = 'block';
  }

  if (switchTabFlag) {
    switchTab('step4');
    var row = document.getElementById(`lotRow_${lotIdx}_0`);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function updateLotTableHighlight() {
  document.querySelectorAll('#lotTable tbody tr').forEach(row => {
    var idx = parseInt(row.getAttribute('data-lot-idx'), 10);
    row.classList.toggle('selected-row', idx === selectedLotIndex);
  });
}

function selectLegRecord(index, switchTabFlag) {
  selectedLegIndex = index;
  updateTableHighlight();
  renderMapLayers();

  if (switchTabFlag) {
    switchTab('step2');
    switchStep2SubTab('logs');
    switchDataSubTab('lines');
    var row = document.getElementById(`legRow_${index}`);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function updateTableHighlight() {
  document.querySelectorAll('#traverseTable tbody tr').forEach((row, i) => {
    row.classList.toggle('selected-row', i === selectedLegIndex);
  });
}

/* ==========================================================================
   COORDINATE TRANSFORMATION (CASSINI-SOLDNER <--> WGS84)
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
    var baseLat = parseFloat(document.getElementById('datumLat').value) || 3.139003;
    var baseLng = parseFloat(document.getElementById('datumLng').value) || 101.686855;
    origin = { lat: baseLat, lng: baseLng, e0: 0, n0: 0, a: 6378137.0, f: 1/298.257222101 };
  }
  return origin;
}

function getWGS84Coords(easting, northing) {
  var origin = getCrsOrigin();
  var a = origin.a;
  var f = origin.f;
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
  var M0 = meridianDistance(lat0);
  var M1 = M0 + dy;

  var phi1 = lat0;
  for (var i = 0; i < 7; i++) {
    phi1 = phi1 + (M1 - meridianDistance(phi1)) / a;
  }

  var sinPhi1 = Math.sin(phi1);
  var cosPhi1 = Math.cos(phi1);
  var tanPhi1 = Math.tan(phi1);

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
      if (isMeasureMode) toggleMeasureTool();
      if (isAreaMode) toggleAreaTool();
      if (pickTargetField) togglePickMode(pickTargetField);
      if (isLotCreationMode) {
        isLotCreationMode = false;
        document.getElementById('pickBanner').style.display = 'none';
        document.getElementById('cadMap').classList.remove('pick-cursor');
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      if (e.shiftKey) redo(); else undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      redo();
    }
  });
}

function pushState() {
  undoStack.push({
    points: JSON.parse(JSON.stringify(points)),
    legs: JSON.parse(JSON.stringify(legs)),
    lotRecords: JSON.parse(JSON.stringify(lotRecords)),
    datumPoints: JSON.parse(JSON.stringify(datumPoints)),
    poComparisonList: JSON.parse(JSON.stringify(poComparisonList)),
    ndcdbMarkList: JSON.parse(JSON.stringify(ndcdbMarkList))
  });
  redoStack = [];
  updateUndoRedoUI();
}

function undo() {
  if (undoStack.length === 0) return;
  redoStack.push({
    points: JSON.parse(JSON.stringify(points)),
    legs: JSON.parse(JSON.stringify(legs)),
    lotRecords: JSON.parse(JSON.stringify(lotRecords)),
    datumPoints: JSON.parse(JSON.stringify(datumPoints)),
    poComparisonList: JSON.parse(JSON.stringify(poComparisonList)),
    ndcdbMarkList: JSON.parse(JSON.stringify(ndcdbMarkList))
  });

  var prev = undoStack.pop();
  points = prev.points; legs = prev.legs; lotRecords = prev.lotRecords || [];
  datumPoints = prev.datumPoints || []; poComparisonList = prev.poComparisonList || [];
  ndcdbMarkList = prev.ndcdbMarkList || [];

  relinkLegPointers();
  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateLotTable();
  updateDispMarkDropdown();
  renderPoComparisonTable();
  renderDisplacementTable();
  updateUndoRedoUI();
  renderMapLayers();
  showToast("Undo applied.", "info");
}

function redo() {
  if (redoStack.length === 0) return;
  undoStack.push({
    points: JSON.parse(JSON.stringify(points)),
    legs: JSON.parse(JSON.stringify(legs)),
    lotRecords: JSON.parse(JSON.stringify(lotRecords)),
    datumPoints: JSON.parse(JSON.stringify(datumPoints)),
    poComparisonList: JSON.parse(JSON.stringify(poComparisonList)),
    ndcdbMarkList: JSON.parse(JSON.stringify(ndcdbMarkList))
  });

  var nxt = redoStack.pop();
  points = nxt.points; legs = nxt.legs; lotRecords = nxt.lotRecords || [];
  datumPoints = nxt.datumPoints || []; poComparisonList = nxt.poComparisonList || [];
  ndcdbMarkList = nxt.ndcdbMarkList || [];

  relinkLegPointers();
  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateLotTable();
  updateDispMarkDropdown();
  renderPoComparisonTable();
  renderDisplacementTable();
  updateUndoRedoUI();
  renderMapLayers();
  showToast("Redo applied.", "info");
}

function relinkLegPointers() {
  legs.forEach(leg => {
    leg.p1 = points.find(p => p.id === leg.from);
    leg.p2 = points.find(p => p.id === leg.to);
  });
}

function recomputeTraverseChain() {
  if (legs.length === 0) return;
  legs.forEach(leg => {
    var startPt = points.find(p => p.id === leg.from);
    if (!startPt) return;

    var rad = (leg.deg + (leg.min / 60) + (leg.sec / 3600)) * (Math.PI / 180);
    var dE = leg.dist * Math.sin(rad);
    var dN = leg.dist * Math.cos(rad);

    var targetPt = points.find(p => p.id === leg.to);
    if (!targetPt) {
      targetPt = { id: leg.to, e: startPt.e + dE, n: startPt.n + dN };
      points.push(targetPt);
    } else if (!datumPoints.includes(targetPt.id)) {
      targetPt.e = startPt.e + dE;
      targetPt.n = startPt.n + dN;
    }

    leg.p1 = startPt;
    leg.p2 = targetPt;
  });

  updateTable();
  renderMapLayers();
}

function updateUndoRedoUI() {
  document.getElementById('undoBtnTop').disabled = undoStack.length === 0;
  document.getElementById('redoBtnTop').disabled = redoStack.length === 0;
}

/* ==========================================================================
   MANUAL LINE ENTRY, EDITING & EXPORTS
   ========================================================================== */

function reverseBearing() {
  var deg = Number(document.getElementById('deg').value) || 0;
  var min = Number(document.getElementById('min').value) || 0;
  var sec = Number(document.getElementById('sec').value) || 0;

  var totalDecimal = deg + (min / 60) + (sec / 3600);
  totalDecimal = (totalDecimal < 180) ? (totalDecimal + 180) : (totalDecimal - 180);

  var newDeg = Math.floor(totalDecimal);
  var remMin = (totalDecimal - newDeg) * 60;
  var newMin = Math.floor(remMin);
  var newSec = Math.round((remMin - newMin) * 60);

  if (newSec === 60) { newSec = 0; newMin += 1; }
  if (newMin === 60) { newMin = 0; newDeg = (newDeg + 1) % 360; }

  document.getElementById('deg').value = newDeg;
  document.getElementById('min').value = newMin;
  document.getElementById('sec').value = newSec;
}

function updateUnitPreview() {
  var rawDist = Number(document.getElementById('dist').value);
  var unit = document.getElementById('unitSelect').value;
  var hint = document.getElementById('unitHint');
  hint.innerText = (unit === 'lk' && !isNaN(rawDist) && rawDist > 0)
    ? `= ${(rawDist * LINK_TO_METER).toFixed(3)} m (${rawDist} lk × 0.201168)` : '';
}

function getNextStationId(currentId) {
  if (!currentId) return '';
  var match = currentId.match(/^(.*?)(\d+)$/);
  if (match) {
    var nextNum = (parseInt(match[2], 10) + 1).toString().padStart(match[2].length, '0');
    return match[1] + nextNum;
  }
  return '';
}

function addLeg() {
  var fromStnId = document.getElementById('fromStn').value.trim();
  var toStnId = document.getElementById('toStn').value.trim();
  var layerVal = document.getElementById('manualLayerSelect') ? document.getElementById('manualLayerSelect').value : 'lot';
  var deg = Number(document.getElementById('deg').value) || 0;
  var min = Number(document.getElementById('min').value) || 0;
  var sec = Number(document.getElementById('sec').value) || 0;
  var rawDist = Number(document.getElementById('dist').value);
  var unit = document.getElementById('unitSelect').value;

  if (!fromStnId || !toStnId || fromStnId.toLowerCase() === toStnId.toLowerCase() || isNaN(rawDist) || rawDist <= 0) {
    showToast("Please enter valid From/To STN IDs and positive distance.", "warning");
    return;
  }

  var distMeter = (unit === 'lk') ? (rawDist * LINK_TO_METER) : rawDist;
  var startPoint = points.find(p => p.id === fromStnId);
  if (!startPoint) {
    showToast("Station '" + fromStnId + "' does not exist! Configure a Fix Point first.", "warning");
    return;
  }

  var rad = (deg + (min / 60) + (sec / 3600)) * (Math.PI / 180);
  var calcE = startPoint.e + distMeter * Math.sin(rad);
  var calcN = startPoint.n + distMeter * Math.cos(rad);
  var existingTarget = points.find(p => p.id === toStnId);

  if (existingTarget) {
    var misclosureDist = Math.hypot(calcE - existingTarget.e, calcN - existingTarget.n);
    if (misclosureDist > 0.05) {
      pendingLegData = {
        fromStnId, toStnId, deg, min, sec, distMeter, rawDist, unit,
        layer: layerVal, calcE, calcN, startPoint, misclosureDist
      };
      document.getElementById('closureWarningBody').innerHTML =
        `Target station <b>${toStnId}</b> exists, but lands <b>${misclosureDist.toFixed(3)}m</b> away (outside 0.05m tolerance).`;
      document.getElementById('closureModal').style.display = 'flex';
      return;
    } else {
      commitLegAddition(fromStnId, toStnId, deg, min, sec, distMeter, rawDist, unit, startPoint, existingTarget, layerVal);
      return;
    }
  }

  var newTarget = { id: toStnId, e: calcE, n: calcN, markType: layerVal === 'lot' ? 'BKB' : 'STN' };
  points.push(newTarget);
  commitLegAddition(fromStnId, toStnId, deg, min, sec, distMeter, rawDist, unit, startPoint, newTarget, layerVal);
}

function confirmProceedDuplicate() {
  if (!pendingLegData) return;
  var d = pendingLegData;
  var dup = { id: d.toStnId, e: d.calcE, n: d.calcN, markType: d.layer === 'lot' ? 'BKB' : 'STN' };
  points.push(dup);
  commitLegAddition(d.fromStnId, d.toStnId, d.deg, d.min, d.sec, d.distMeter, d.rawDist, d.unit, d.startPoint, dup, d.layer);
  closeClosureModal();
}

function closeClosureModal() { pendingLegData = null; document.getElementById('closureModal').style.display = 'none'; }

function commitLegAddition(fromStnId, toStnId, deg, min, sec, distMeter, rawDist, unit, startPoint, targetPoint, layerVal) {
  pushState();
  var pad = n => String(n).padStart(2, '0');
  var finalLayer = layerVal || 'lot';

  legs.push({
    from: fromStnId, to: toStnId, deg, min, sec,
    dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
    dist: distMeter, rawDist, rawUnit: unit,
    obsCode: finalLayer === 'lot' ? 'BDY' : (finalLayer === 'tie' ? 'TIE' : 'TRV'),
    layer: finalLayer, p1: startPoint, p2: targetPoint
  });

  document.getElementById('fromStn').value = toStnId;
  document.getElementById('toStn').value = getNextStationId(toStnId);

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateDispMarkDropdown();
  updateUndoRedoUI();
  renderMapLayers();
}

function editLeg(index, e) {
  if (e) e.stopPropagation();
  var leg = legs[index];
  document.getElementById('editLegIndex').value = index;
  if (document.getElementById('editLegLayer')) document.getElementById('editLegLayer').value = leg.layer || 'lot';
  document.getElementById('editFromStn').value = leg.from;
  document.getElementById('editToStn').value = leg.to;
  document.getElementById('editDeg').value = leg.deg;
  document.getElementById('editMin').value = leg.min;
  document.getElementById('editSec').value = leg.sec;
  document.getElementById('editDist').value = leg.dist.toFixed(3);
  document.getElementById('editModal').style.display = 'flex';
}

function closeEditModal() { document.getElementById('editModal').style.display = 'none'; }

function saveLegEdit() {
  var index = parseInt(document.getElementById('editLegIndex').value, 10);
  var layerVal = document.getElementById('editLegLayer') ? document.getElementById('editLegLayer').value : 'lot';
  var fromId = document.getElementById('editFromStn').value.trim();
  var toId = document.getElementById('editToStn').value.trim();
  var deg = Number(document.getElementById('editDeg').value) || 0;
  var min = Number(document.getElementById('editMin').value) || 0;
  var sec = Number(document.getElementById('editSec').value) || 0;
  var dist = parseFloat(document.getElementById('editDist').value);

  if (!fromId || !toId || isNaN(dist) || dist <= 0) {
    showToast("Please enter valid line parameters.", "warning");
    return;
  }

  pushState();
  var pad = n => String(n).padStart(2, '0');
  var leg = legs[index];
  leg.layer = layerVal; leg.from = fromId; leg.to = toId;
  leg.deg = deg; leg.min = min; leg.sec = sec;
  leg.dmsFormatted = `${deg}-${pad(min)}-${pad(sec)}`;
  leg.dist = dist; leg.rawDist = dist; leg.rawUnit = 'm';

  closeEditModal();
  recomputeTraverseChain();
  updateLineLogDropdowns();
  updateStnTable();
  computeCurrentTraverseClosure();
  showToast("Line record updated.", "success");
}

function editLot(lotIdx, e) {
  if (e) e.stopPropagation();
  var lot = lotRecords[lotIdx];
  document.getElementById('editLotIndex').value = lotIdx;
  document.getElementById('editLotPa').value = lot.pa;
  document.getElementById('editLotUpi').value = lot.upi;
  if (document.getElementById('editLotLabel')) document.getElementById('editLotLabel').value = lot.lotTitle || `Lot ${lot.lotNo}`;
  document.getElementById('editLotNodesStr').value = lot.nodes.join(',');
  document.getElementById('editLotModal').style.display = 'flex';
}

function closeEditLotModal() { document.getElementById('editLotModal').style.display = 'none'; }

function saveLotEdit() {
  var lotIdx = parseInt(document.getElementById('editLotIndex').value, 10);
  var pa = document.getElementById('editLotPa').value.trim();
  var upi = document.getElementById('editLotUpi').value.trim();
  var customTitle = document.getElementById('editLotLabel') ? document.getElementById('editLotLabel').value.trim() : '';
  var nodesStr = document.getElementById('editLotNodesStr').value.trim();

  var nodesArr = nodesStr.split(',').map(s => s.trim()).filter(Boolean);
  if (!pa || !upi || nodesArr.length < 3) {
    showToast("Please enter valid PA, UPI, and at least 3 nodes.", "warning");
    return;
  }

  pushState();
  var lotDisplayNo = extractLotNoFromUpi(upi);
  var lot = lotRecords[lotIdx];
  lot.pa = pa; lot.upi = upi; lot.lotNo = lotDisplayNo;
  lot.lotTitle = customTitle || `Lot ${lotDisplayNo}`;
  if (nodesArr[0] !== nodesArr[nodesArr.length - 1]) nodesArr.push(nodesArr[0]);
  lot.nodes = nodesArr;
  materializeLotBoundaryLegs(nodesArr);

  closeEditLotModal();
  updateLineLogDropdowns();
  updateTable();
  updateLotTable();
  renderMapLayers();
  showToast("Lot record updated.", "success");
}

function deleteLeg(index, e) {
  if (e) e.stopPropagation();
  var legToDelete = legs[index];
  pushState();
  legs.splice(index, 1);
  if (selectedLegIndex === index) selectedLegIndex = null;
  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  updateUndoRedoUI();
  renderMapLayers();
  showToast(`Deleted line ${legToDelete.from} ➔ ${legToDelete.to}`, "info");
}

function deleteLot(lotIdx) {
  var lot = lotRecords[lotIdx];
  pushState();
  lotRecords.splice(lotIdx, 1);
  selectedLotIndex = null;
  updateLotTable();
  renderMapLayers();
  showToast(`Deleted Lot [${lot.pa} | ${lot.lotTitle || 'Lot ' + lot.lotNo}]`, "info");
}

function openExportModal() {
  if (legs.length === 0) { showToast("No line records available to export!", "warning"); return; }
  document.getElementById('exportModal').style.display = 'flex';
}
function closeExportModal() { document.getElementById('exportModal').style.display = 'none'; }

function executeExport() {
  var format = document.getElementById('exportFormat').value;
  if (format === 'txt') downloadTxtFile();
  else if (format === 'dxf') downloadDxfFile();
  else if (format === 'kml') downloadKmlFile();
  closeExportModal();
}

function downloadTxtFile() {
  var bWeight = document.getElementById('bearingWeight').value.trim() || '15';
  var dWeight = document.getElementById('distanceWeight').value.trim() || '0.01';
  var lines = [];
  legs.forEach(leg => {
    lines.push(`B ${leg.from}-${leg.to} ${leg.dmsFormatted} ${bWeight}`);
    lines.push(`D ${leg.from}-${leg.to} ${leg.dist.toFixed(3)} ${dWeight}`);
  });
  triggerFileDownload(lines.join('\n'), 'KDE_NEXT_LEVEL_Export.txt', 'text/plain');
}

function exportLotStnTxt() {
  if (lotRecords.length === 0) { showToast("No Lot Stn records available to export!", "warning"); return; }
  var lines = ["PA\tUPI\tOrder\tNode"];
  lotRecords.forEach(lot => {
    lot.nodes.forEach((stnId, idx) => lines.push(`${lot.pa}\t${lot.upi}\t${idx + 1}\t${stnId}`));
  });
  triggerFileDownload(lines.join('\n'), 'KDE_Lot_Stn_Export.txt', 'text/plain');
}

function downloadDxfFile() {
  var dxf = ["0\nSECTION\n2\nHEADER\n0\nENDSEC", "0\nSECTION\n2\nENTITIES"];
  legs.forEach(leg => {
    var dxfLayer = (leg.layer === 'lot') ? 'LOT_BOUNDARY' : (leg.layer === 'traverse' ? 'TRAVERSE_LINES' : 'CONNECTION_TIES');
    dxf.push(`0\nLINE\n8\n${dxfLayer}\n10\n${leg.p1.e}\n20\n${leg.p1.n}\n30\n0.0\n11\n${leg.p2.e}\n21\n${leg.p2.n}\n31\n0.0`);
  });
  points.forEach(pt => {
    dxf.push(`0\nPOINT\n8\nSTATION_NODES\n10\n${pt.e}\n20\n${pt.n}\n30\n0.0`);
    dxf.push(`0\nTEXT\n8\nSTATION_TEXT\n10\n${pt.e + 1}\n20\n${pt.n + 1}\n30\n0.0\n40\n1.5\n1\n${pt.id}`);
  });
  lotRecords.forEach(lot => {
    var lotPts = lot.nodes.map(id => points.find(p => p.id === id)).filter(Boolean);
    if (lotPts.length >= 3) {
      var geom = computePolygonAreaAndPerimeter(lotPts);
      var cE = lotPts.reduce((acc, p) => acc + p.e, 0) / lotPts.length;
      var cN = lotPts.reduce((acc, p) => acc + p.n, 0) / lotPts.length;
      dxf.push(`0\nTEXT\n8\nLOT_IDENTIFIER\n10\n${cE}\n20\n${cN + 2}\n30\n0.0\n40\n2.0\n1\n${lot.lotTitle || 'Lot ' + lot.lotNo}`);
      dxf.push(`0\nTEXT\n8\nLOT_AREA_TEXT\n10\n${cE}\n20\n${cN - 2}\n30\n0.0\n40\n1.4\n1\n${geom.areaSqM.toFixed(1)} m²`);
    }
  });
  dxf.push("0\nENDSEC\n0\nEOF");
  triggerFileDownload(dxf.join('\n'), 'KDE_Traverse_Plot.dxf', 'image/vnd.dxf');
}

function downloadKmlFile() {
  if (points.length === 0) return;
  var placemarks = [];
  lotRecords.forEach(lot => {
    var lotCoords = [];
    var lotPts = [];
    lot.nodes.forEach(stnId => {
      var p = points.find(pt => pt.id === stnId);
      if (p) { lotPts.push(p); var g = getWGS84Coords(p.e, p.n); lotCoords.push(`${g.lng.toFixed(7)},${g.lat.toFixed(7)},0`); }
    });
    if (lotCoords.length >= 3) {
      if (lotCoords[0] !== lotCoords[lotCoords.length - 1]) lotCoords.push(lotCoords[0]);
      var geom = computePolygonAreaAndPerimeter(lotPts);
      placemarks.push(`<Placemark><name>${lot.lotTitle || 'Lot ' + lot.lotNo} (${lot.pa})</name><description><![CDATA[<b>Area:</b> ${geom.areaSqM.toFixed(1)} m² (${geom.areaHa.toFixed(4)} ha / ${geom.areaAc.toFixed(4)} ek)]]></description><Polygon><outerBoundaryIs><LinearRing><coordinates>${lotCoords.join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`);
    }
  });
  legs.forEach(leg => {
    var g1 = getWGS84Coords(leg.p1.e, leg.p1.n);
    var g2 = getWGS84Coords(leg.p2.e, leg.p2.n);
    placemarks.push(`<Placemark><name>${leg.from} - ${leg.to}</name><LineString><coordinates>${g1.lng.toFixed(7)},${g1.lat.toFixed(7)},0 ${g2.lng.toFixed(7)},${g2.lat.toFixed(7)},0</coordinates></LineString></Placemark>`);
  });
  var kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>KDE Cadastral Survey</name>${placemarks.join('')}</Document></kml>`;
  triggerFileDownload(kml, 'KDE_Cadastral_Survey.kml', 'application/vnd.google-earth.kml+xml');
}

function triggerFileDownload(content, filename, contentType) {
  var blob = new Blob([content], { type: contentType });
  var link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  showToast(`Downloaded ${filename}`, "success");
}

/* ==========================================================================
   SIDEBAR TABLES & BOWDITCH / COGO / PO / DISPLACEMENT LOGIC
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

  var badge = document.getElementById('lineCountBadge');
  if (badge) badge.innerText = legs.length;

  legs.forEach((leg, idx) => {
    var legLayer = leg.layer || 'traverse';
    if ((!layerFilter || legLayer === layerFilter) && (!fromFilter || leg.from === fromFilter) && (!toFilter || leg.to === toFilter)) {
      var isSelected = (idx === selectedLegIndex);
      var layerTag = legLayer === 'lot'
        ? `<span style="font-size:9.5px; padding:1px 5px; border-radius:3px; background:rgba(230,46,46,0.2); color:#ff6b6b; font-weight:700;">LOT</span>`
        : (legLayer === 'traverse'
          ? `<span style="font-size:9.5px; padding:1px 5px; border-radius:3px; background:rgba(0,242,255,0.15); color:#00f2ff; font-weight:700;">TRV</span>`
          : `<span style="font-size:9.5px; padding:1px 5px; border-radius:3px; background:#232530; color:#8a8d9b;">TIE</span>`);

      tbody.innerHTML += `<tr id="legRow_${idx}" class="${isSelected ? 'selected-row' : ''}" onclick="selectLegRecord(${idx}, false)">
        <td>${leg.from}</td><td>${leg.to}</td><td>${leg.dmsFormatted}</td><td>${leg.dist.toFixed(3)}</td><td>${layerTag}</td>
        <td><button class="tbl-btn" onclick="editLeg(${idx}, event)">✏️</button><button class="tbl-btn" onclick="deleteLeg(${idx}, event)">🗑️</button></td>
      </tr>`;
    }
  });
}

function updateStnTable() {
  var tbody = document.querySelector('#stnTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';

  var filter = document.getElementById('stnSearchFilter') ? document.getElementById('stnSearchFilter').value.trim().toLowerCase() : '';
  var countBadge = document.getElementById('stnCountBadge');
  if (countBadge) countBadge.innerText = points.length;

  points.forEach(pt => {
    var markStr = (pt.markType || 'STN').toLowerCase();
    if (!filter || pt.id.toLowerCase().includes(filter) || markStr.includes(filter)) {
      var isFix = datumPoints.includes(pt.id);
      var markLabel = pt.markType && pt.markType !== 'STN' ? pt.markType : (isFix ? 'FIX' : 'STN');
      var badgeColor = isFix ? '#ffea00' : (markLabel === 'BKL' ? '#25d366' : (markLabel === 'BKB' ? '#ff88ff' : '#00f2ff'));
      tbody.innerHTML += `<tr>
        <td style="font-weight: bold; color: ${isFix ? '#ffea00' : '#ffffff'};">${pt.id}</td>
        <td><span style="font-size: 10px; font-weight: 700; color: ${badgeColor};">${isFix ? '🔺 ' + markLabel : markLabel}</span></td>
        <td>${pt.e.toFixed(3)}</td><td>${pt.n.toFixed(3)}</td>
        <td><button class="tbl-btn" onclick="openDatumModal('${pt.id}')">✏️</button><button class="tbl-btn" onclick="promptDeleteStation('${pt.id}')">🗑️</button></td>
      </tr>`;
    }
  });
}

function updateLotTable() {
  var tbody = document.querySelector('#lotTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  var totalArea = 0;

  lotRecords.forEach((lot, lotIdx) => {
    var lotPts = lot.nodes.map(id => points.find(p => p.id === id)).filter(Boolean);
    var geom = computePolygonAreaAndPerimeter(lotPts);
    totalArea += geom.areaSqM;
    var titleStr = lot.lotTitle || `Lot ${lot.lotNo}`;

    lot.nodes.forEach((stnId, orderIdx) => {
      var isSelected = (lotIdx === selectedLotIndex);
      tbody.innerHTML += `<tr id="lotRow_${lotIdx}_${orderIdx}" data-lot-idx="${lotIdx}" class="${isSelected ? 'selected-row' : ''}" onclick="selectLotRecord(${lotIdx}, false)">
        <td>${orderIdx === 0 ? `<b>${titleStr}</b><br><span style="font-size:9.5px; color:#8a8d9b;">${lot.pa}</span>` : lot.pa}</td>
        <td>${orderIdx === 0 ? `${geom.areaSqM.toFixed(1)} m²<br><span style="font-size:9.5px; color:#25d366;">${geom.areaHa.toFixed(4)} ha (${geom.areaAc.toFixed(4)} ek)</span>` : '-'}</td>
        <td>${stnId}</td>
        <td>${orderIdx === 0 ? `<button class="tbl-btn" onclick="editLot(${lotIdx}, event)">✏️</button><button class="tbl-btn" onclick="deleteLot(${lotIdx})">🗑️</button>` : ''}</td>
      </tr>`;
    });
  });

  var areaBadge = document.getElementById('totalLotAreaBadge');
  if (areaBadge) areaBadge.innerText = `${totalArea.toFixed(1)} m² (${(totalArea / 10000).toFixed(4)} ha)`;
}

function switchCalcTool(toolKey) {
  ['inverse', 'missing', 'secant', 'converter'].forEach(t => {
    var el = document.getElementById('calc-tool-' + t);
    var btn = document.getElementById('subTabCalc' + t.charAt(0).toUpperCase() + t.slice(1) + 'Btn');
    if (el) el.style.display = (t === toolKey) ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', t === toolKey);
  });
}

function parseDmsInput(val) {
  if (typeof val === 'number') val = val.toString();
  val = (val || '').trim();
  if (!val) return 0;
  if (val.includes('-')) {
    var p = val.split('-');
    return (parseInt(p[0], 10) || 0) + ((parseInt(p[1], 10) || 0) / 60) + ((parseFloat(p[2]) || 0) / 3600);
  }
  var parts = val.split('.');
  var deg = parseInt(parts[0], 10) || 0;
  var frac = parts[1] || '0';
  var min = parseInt(frac.substring(0, 2), 10) || 0;
  var sec = parseFloat(frac.substring(2, 4) + (frac.length > 4 ? '.' + frac.substring(4) : '')) || 0;
  return deg + (min / 60) + (sec / 3600);
}

function formatDecimalDegreesToDMS(decDeg) {
  decDeg = (decDeg % 360 + 360) % 360;
  var deg = Math.floor(decDeg);
  var remMin = (decDeg - deg) * 60;
  var min = Math.floor(remMin);
  var sec = Math.round((remMin - min) * 60);
  if (sec === 60) { sec = 0; min += 1; }
  if (min === 60) { min = 0; deg = (deg + 1) % 360; }
  var pad = n => String(n).padStart(2, '0');
  return `${deg}°${pad(min)}'${pad(sec)}"`;
}

var lastBowditchAdjustment = null;

function computeAngularClosureReport(loopStationCount) {
  var angDiv = document.getElementById('angularClosureReport');
  if (!angDiv) return;

  var closeCheck = fbkRawChecks.find(r => r.code === '14');
  var initCheck = fbkRawChecks.find(r => r.code === '15' || r.code === '11');

  if (closeCheck) {
    var closeDeg = parseDmsInput(closeCheck.bgStr);
    var refDeg = null, refLabel = '';
    if (initCheck && initCheck.atStn === closeCheck.atStn && initCheck.toStn === closeCheck.toStn) {
      refDeg = parseDmsInput(initCheck.bgStr); refLabel = initCheck.bgStr;
    } else {
      var matchingLeg = legs.find(l => (l.from === closeCheck.atStn && l.to === closeCheck.toStn) || (l.from === closeCheck.toStn && l.to === closeCheck.atStn));
      if (matchingLeg) {
        var legDeg = matchingLeg.deg + matchingLeg.min / 60 + matchingLeg.sec / 3600;
        if (matchingLeg.from === closeCheck.toStn) legDeg = (legDeg + 180) % 360;
        refDeg = legDeg; refLabel = formatDecimalDegreesToDMS(legDeg);
      }
    }

    if (refDeg !== null) {
      var diffDeg = closeDeg - refDeg;
      if (diffDeg > 180) diffDeg -= 360;
      if (diffDeg < -180) diffDeg += 360;
      var angularMiscloseSec = Math.round(diffDeg * 3600);
      var allowSec = Math.min(30, Math.round(10 * Math.sqrt(Math.max(3, loopStationCount))));
      var isPass = Math.abs(angularMiscloseSec) <= allowSec;

      angDiv.innerHTML =
        `<b>Closing Line (Code 14):</b> ${closeCheck.atStn} ➔ ${closeCheck.toStn}<br>` +
        `<b>Initial Bearing:</b> ${refLabel} | <b>Closing Bearing:</b> ${formatDecimalDegreesToDMS(closeDeg)}<br>` +
        `<b>Angular Misclosure:</b> <span style="color: ${isPass ? '#25d366' : '#ff5566'}; font-weight: 800;">${angularMiscloseSec >= 0 ? '+' : ''}${angularMiscloseSec}"</span> (Allowable: ±${allowSec}")<br>` +
        `<b>Regulation Check:</b> <span class="${isPass ? 'status-pass' : 'status-fail'}">${isPass ? '✓ PASS (WITHIN TOLERANCE)' : '✗ EXCEEDS TOLERANCE'}</span>`;
      return;
    }
  }

  var nStn = Math.max(3, loopStationCount);
  angDiv.innerHTML =
    `<b>Closing Check (Code 14):</b> <span style="color: #8a8d9b;">Not present in file (Bearings pre-reduced)</span><br>` +
    `<b>Closed Loop Stations (N):</b> ${nStn} | <b>Max Allowable Misclose:</b> ±${Math.min(30, Math.round(10 * Math.sqrt(nStn)))}"`;
}

function computeCurrentTraverseClosure() {
  var reportDiv = document.getElementById('traverseClosureReport');
  var applyBtn = document.getElementById('applyBowditchBtn');
  if (!reportDiv) return;

  if (legs.length === 0) {
    reportDiv.innerHTML = `⚠️ <b>No survey lines logged yet.</b> Upload survey data in Step 1 first.`;
    if (applyBtn) applyBtn.style.display = 'none';
    computeAngularClosureReport(0);
    return;
  }

  var candidateLegs = legs.filter(l => l.layer === 'traverse');
  if (candidateLegs.length < 3) candidateLegs = legs.filter(l => l.layer === 'lot');
  if (candidateLegs.length < 3) candidateLegs = legs.slice();

  var loopLegs = candidateLegs.slice();
  var pruned = true;
  while (pruned && loopLegs.length > 0) {
    pruned = false;
    var degree = {};
    loopLegs.forEach(l => {
      degree[l.from] = (degree[l.from] || 0) + 1;
      degree[l.to] = (degree[l.to] || 0) + 1;
    });
    var nextLoopLegs = loopLegs.filter(l => degree[l.from] > 1 && degree[l.to] > 1);
    if (nextLoopLegs.length < loopLegs.length) { loopLegs = nextLoopLegs; pruned = true; }
  }

  var fieldLoopLegs = loopLegs.filter(l => l.obsCode !== '26' && l.obsCode !== '14');
  if (fieldLoopLegs.length >= 3) loopLegs = fieldLoopLegs;

  computeAngularClosureReport(loopLegs.length);

  if (loopLegs.length < 3) {
    reportDiv.innerHTML = `⚠️ <b>No closed loop detected.</b> Logged lines are open spurs/radiations.`;
    if (applyBtn) applyBtn.style.display = 'none';
    return;
  }

  var sumDist = 0, sumLat = 0, sumDep = 0;
  var anchorPt = points.find(p => p.id === loopLegs[0].from) || { e: 0, n: 0 };
  var traverseRows = [];

  loopLegs.forEach(leg => {
    var rad = (leg.deg + (leg.min / 60) + (leg.sec / 3600)) * (Math.PI / 180);
    var lat = leg.dist * Math.cos(rad);
    var dep = leg.dist * Math.sin(rad);
    sumDist += leg.dist; sumLat += lat; sumDep += dep;
    traverseRows.push({ leg, dist: leg.dist, lat, dep });
  });

  var miscloseDist = Math.hypot(sumLat, sumDep);
  var miscloseBgDeg = (Math.atan2(sumDep, sumLat) * (180 / Math.PI) + 360) % 360;
  var precisionRatio = (miscloseDist > 0.0001) ? Math.round(sumDist / miscloseDist) : 999999;
  var isFirstClass = precisionRatio >= 8000;

  var adjCoords = [{ id: loopLegs[0].from, e: anchorPt.e, n: anchorPt.n }];
  var adjE = anchorPt.e, adjN = anchorPt.n;

  traverseRows.forEach((r, idx) => {
    adjN += r.lat - sumLat * (r.dist / sumDist);
    adjE += r.dep - sumDep * (r.dist / sumDist);
    if (idx === traverseRows.length - 1) { adjN = anchorPt.n; adjE = anchorPt.e; }
    adjCoords.push({ id: r.leg.to, e: adjE, n: adjN });
  });

  var geomAdj = computePolygonAreaAndPerimeter(adjCoords);

  reportDiv.innerHTML =
    `<b>Closed Loop Lines:</b> ${loopLegs.length} (of ${legs.length} total)<br>` +
    `<b>Loop Perimeter:</b> ${sumDist.toFixed(3)} m (${(sumDist / LINK_TO_METER).toFixed(2)} lk)<br>` +
    `<b>Total Latitude (ΔN):</b> ${sumLat.toFixed(4)} m | <b>Departure (ΔE):</b> ${sumDep.toFixed(4)} m<br>` +
    `<b>Linear Misclose:</b> <span style="color: ${miscloseDist <= 0.05 ? '#25d366' : '#ff5566'}; font-weight: bold;">${miscloseDist.toFixed(4)} m</span> (${formatDecimalDegreesToDMS(miscloseBgDeg)})<br>` +
    `<b>Precision Ratio:</b> <span style="color: ${isFirstClass ? '#25d366' : '#ff5566'}; font-weight: 800; font-size: 13px;">1 : ${precisionRatio >= 999999 ? 'Exact' : precisionRatio.toLocaleString()}</span> ${isFirstClass ? '<span class="status-pass">[1st Class ✓]</span>' : '<span class="status-fail">[Check Loop]</span>'}<br>` +
    `<b>Bowditch Loop Area:</b> <span style="color: #ffea00; font-weight: bold;">${geomAdj.areaSqM.toFixed(2)} m² (${geomAdj.areaHa.toFixed(4)} ha / ${geomAdj.areaAc.toFixed(4)} ek)</span>`;

  if (applyBtn) applyBtn.style.display = 'block';
  lastBowditchAdjustment = { adjCoords };
}

function applyBowditchAdjustment() {
  if (!lastBowditchAdjustment || !lastBowditchAdjustment.adjCoords) return;
  pushState();
  lastBowditchAdjustment.adjCoords.forEach(adj => {
    var pt = points.find(p => p.id === adj.id);
    if (pt) { pt.e = adj.e; pt.n = adj.n; }
  });
  relinkLegPointers();
  updateTable();
  updateStnTable();
  renderDisplacementTable();
  renderMapLayers();
  showToast("Bowditch corrections applied to survey stations!", "success");
}

function executeInverseCalc() {
  var e1 = parseFloat(document.getElementById('invE1').value);
  var n1 = parseFloat(document.getElementById('invN1').value);
  var e2 = parseFloat(document.getElementById('invE2').value);
  var n2 = parseFloat(document.getElementById('invN2').value);
  var box = document.getElementById('inverseResultBox');
  if (isNaN(e1) || isNaN(n1) || isNaN(e2) || isNaN(n2)) { showToast("Enter valid coordinates!", "warning"); return; }

  var dE = e2 - e1, dN = n2 - n1;
  var distM = Math.hypot(dE, dN);
  var deg = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;
  box.style.display = 'block';
  box.innerHTML = `<b>Bearing:</b> <span style="color:#00f2ff;font-weight:bold;">${formatDecimalDegreesToDMS(deg)}</span><br><b>Distance:</b> <b>${distM.toFixed(3)} m</b> (${(distM / LINK_TO_METER).toFixed(2)} lk)<br><b>ΔE:</b> ${dE.toFixed(3)} m | <b>ΔN:</b> ${dN.toFixed(3)} m`;
}

function toggleMissingType() {
  var type = document.getElementById('missingTypeSelect').value;
  document.getElementById('missingDistancesInput').style.display = (type === 'distances') ? 'block' : 'none';
  document.getElementById('missingBearingsInput').style.display = (type === 'bearings') ? 'block' : 'none';
  document.getElementById('missingResultBox').style.display = 'none';
}

function executeMissingDataCalc() {
  var type = document.getElementById('missingTypeSelect').value;
  var box = document.getElementById('missingResultBox');
  var baseE = parseFloat(document.getElementById('missBaseE').value);
  var baseN = parseFloat(document.getElementById('missBaseN').value);
  if (isNaN(baseE) || isNaN(baseN)) { showToast("Enter closing baseline ΔE and ΔN!", "warning"); return; }

  if (type === 'distances') {
    var r1 = parseDmsInput(document.getElementById('missBg1').value) * (Math.PI / 180);
    var r2 = parseDmsInput(document.getElementById('missBg2').value) * (Math.PI / 180);
    var det = Math.sin(r1) * Math.cos(r2) - Math.cos(r1) * Math.sin(r2);
    if (Math.abs(det) < 1e-6) { showToast("Lines are parallel!", "warning"); return; }
    var d1 = (baseE * Math.cos(r2) - baseN * Math.sin(r2)) / det;
    var d2 = (Math.sin(r1) * baseN - Math.cos(r1) * baseE) / det;
    box.style.display = 'block';
    box.innerHTML = `<b>Dist 1:</b> <span style="color:#25d366;font-weight:bold;">${d1.toFixed(3)} m</span><br><b>Dist 2:</b> <span style="color:#25d366;font-weight:bold;">${d2.toFixed(3)} m</span>`;
  } else {
    var dist1 = parseFloat(document.getElementById('missDist1').value);
    var dist2 = parseFloat(document.getElementById('missDist2').value);
    var cDist = Math.hypot(baseE, baseN);
    var cBgRad = Math.atan2(baseE, baseN);
    if (dist1 + dist2 < cDist || Math.abs(dist1 - dist2) > cDist) { showToast("Triangle cannot close!", "warning"); return; }
    var cosA1 = Math.max(-1, Math.min(1, (dist1 * dist1 + cDist * cDist - dist2 * dist2) / (2 * dist1 * cDist)));
    var a1 = Math.acos(cosA1);
    box.style.display = 'block';
    box.innerHTML = `<b>Sol 1:</b> ${formatDecimalDegreesToDMS(((cBgRad + a1) * 180 / Math.PI + 360) % 360)}<br><b>Sol 2:</b> ${formatDecimalDegreesToDMS(((cBgRad - a1) * 180 / Math.PI + 360) % 360)}`;
  }
}

function executeSecantCalc() {
  var theta1 = parseDmsInput(document.getElementById('secantBg1').value);
  var theta2 = parseDmsInput(document.getElementById('secantBg2').value);
  var widthVal = parseFloat(document.getElementById('secantWidth').value);
  var box = document.getElementById('secantResultBox');
  if (isNaN(widthVal) || widthVal <= 0) { showToast("Enter valid road width!", "warning"); return; }
  var delta = Math.abs(theta2 - theta1);
  if (delta > 180) delta = 360 - delta;
  var secantDist = widthVal / Math.sin((delta / 2) * (Math.PI / 180));
  box.style.display = 'block';
  box.innerHTML = `<b>Secant Cut:</b> <span style="color:#25d366;font-weight:800;">${secantDist.toFixed(3)} m</span> (${(secantDist / LINK_TO_METER).toFixed(2)} lk)`;
}

function convertAreaFrom(source) {
  var sqMEl = document.getElementById('convSqM'), haEl = document.getElementById('convHa'), acEl = document.getElementById('convAc'), sqFtEl = document.getElementById('convSqFt');
  var val = source === 'm2' ? (parseFloat(sqMEl.value) || 0) : (source === 'ha' ? (parseFloat(haEl.value) || 0) * 10000 : (source === 'ac' ? (parseFloat(acEl.value) || 0) * 4046.8564224 : (parseFloat(sqFtEl.value) || 0) / 10.7639104));
  if (source !== 'm2') sqMEl.value = val ? val.toFixed(3) : '';
  if (source !== 'ha') haEl.value = val ? (val / 10000).toFixed(5) : '';
  if (source !== 'ac') acEl.value = val ? (val / 4046.8564224).toFixed(5) : '';
  if (source !== 'ft2') sqFtEl.value = val ? (val * 10.7639104).toFixed(2) : '';
}

function executeMeanBearingCalc() {
  var bg1 = parseDmsInput(document.getElementById('meanBg1').value);
  var bg2 = parseDmsInput(document.getElementById('meanBg2').value);
  var bg2Rev = (bg2 < 180) ? (bg2 + 180) : (bg2 - 180);
  var diff = bg2Rev - bg1;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  var meanBg = (bg1 + diff / 2 + 360) % 360;
  var box = document.getElementById('meanResultBox');
  box.style.display = 'block';
  box.innerHTML = `<b>Mean Bearing:</b> <span style="color:#ffea00;font-weight:800;">${formatDecimalDegreesToDMS(meanBg)}</span>`;
}

/* ==========================================================================
   STEP 3 & STEP 4: PO COMPARISON & STONE DISPLACEMENT
   ========================================================================== */

function handlePoFileSelect(e) {
  var file = e.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function(ev) {
    var lines = ev.target.result.split(/\r?\n/);
    var bMap = {}, dMap = {}, added = 0;
    lines.forEach(line => {
      var trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      var parts = trimmed.split(/\s+/);
      var code = parts[0].toUpperCase();
      if (code === 'B' && parts.length >= 3) bMap[parts[1]] = parts[2];
      else if (code === 'D' && parts.length >= 3) dMap[parts[1]] = parseFloat(parts[2]);
    });
    Object.keys(bMap).forEach(pairKey => {
      if (dMap[pairKey] !== undefined) {
        var pair = pairKey.split('-');
        if (pair.length === 2) { upsertPoRecord(pair[0], pair[1], bMap[pairKey], dMap[pairKey]); added++; }
      }
    });
    renderPoComparisonTable();
    showToast(`Loaded ${added} PO line(s).`, "success");
  };
  reader.readAsText(file);
  e.target.value = '';
}

function upsertPoRecord(fromId, toId, poBgStr, poDist) {
  var ex = poComparisonList.find(p => (p.from === fromId && p.to === toId) || (p.from === toId && p.to === fromId));
  if (ex) { ex.from = fromId; ex.to = toId; ex.poBgStr = poBgStr; ex.poDist = poDist; }
  else poComparisonList.push({ from: fromId, to: toId, poBgStr, poDist });
}

function addSinglePoComparison() {
  var fromId = document.getElementById('poFromInput').value.trim();
  var toId = document.getElementById('poToInput').value.trim();
  var poBgStr = document.getElementById('poBgInput').value.trim();
  var poDist = parseFloat(document.getElementById('poDistInput').value);
  if (!fromId || !toId || !poBgStr || isNaN(poDist) || poDist <= 0) { showToast("Enter valid PO line details.", "warning"); return; }
  pushState();
  upsertPoRecord(fromId, toId, poBgStr, poDist);
  renderPoComparisonTable();
}

function autoPopulatePoFromCalc26() {
  if (legs.length === 0) { showToast("No survey lines loaded yet.", "warning"); return; }
  pushState();
  var candidates = legs.filter(l => l.layer === 'lot' || l.obsCode === '26');
  if (candidates.length === 0) candidates = legs.slice();
  candidates.forEach(leg => upsertPoRecord(leg.from, leg.to, leg.dmsFormatted, leg.dist));
  renderPoComparisonTable();
  showToast(`Populated ${candidates.length} boundary line(s).`, "info");
}

function renderPoComparisonTable() {
  var tbody = document.querySelector('#poCompareTable tbody');
  var badge = document.getElementById('poDiffSummaryBadge');
  if (!tbody) return;
  if (badge) badge.innerText = `${poComparisonList.length} line(s)`;
  if (poComparisonList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:#6a6d7c;padding:14px;">Upload PO file or click "+ Add PO Line" / "Auto-Fill Boundary" to compare.</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  poComparisonList.forEach(po => {
    var p1 = points.find(p => p.id === po.from), p2 = points.find(p => p.id === po.to);
    var newBgFormatted = '-', newDistStr = '-', deltaStr = '-', statusHtml = '<span style="color:#8a8d9b;">Missing</span>';
    if (p1 && p2) {
      var dE = p2.e - p1.e, dN = p2.n - p1.n;
      var newDist = Math.hypot(dE, dN);
      var newDeg = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;
      var diffDeg = newDeg - parseDmsInput(po.poBgStr);
      if (diffDeg > 180) diffDeg -= 360;
      if (diffDeg < -180) diffDeg += 360;
      var diffSec = Math.round(diffDeg * 3600);
      var diffDist = newDist - po.poDist;
      var isMatch = Math.abs(diffSec) <= 30 && Math.abs(diffDist) <= Math.max(0.025, po.poDist / 4000.0);
      newBgFormatted = formatDecimalDegreesToDMS(newDeg);
      newDistStr = `${newDist.toFixed(3)}m`;
      deltaStr = `${diffSec >= 0 ? '+' : ''}${diffSec}"<br>${diffDist >= 0 ? '+' : ''}${diffDist.toFixed(3)}m`;
      statusHtml = isMatch ? `<span class="status-pass">✓ OK</span>` : `<span class="status-fail">⚠️ DIFF</span>`;
    }
    tbody.innerHTML += `<tr><td><b>${po.from}➔${po.to}</b></td><td>${po.poBgStr}<br><span style="color:#8a8d9b;">${po.poDist.toFixed(3)}m</span></td><td>${newBgFormatted}<br><span style="color:#00f2ff;">${newDistStr}</span></td><td style="font-family:monospace;">${deltaStr}</td><td>${statusHtml}</td></tr>`;
  });
}

function updateDispMarkDropdown() {
  var sel = document.getElementById('dispMarkSelect');
  if (!sel) return;
  var prevVal = sel.value;
  var sortedPts = points.slice().sort((a, b) => {
    var aBkl = a.markType === 'BKL' ? 0 : 1, bBkl = b.markType === 'BKL' ? 0 : 1;
    return aBkl !== bBkl ? aBkl - bBkl : a.id.localeCompare(b.id, undefined, { numeric: true });
  });
  sel.innerHTML = sortedPts.length === 0 ? '<option value="">No stations loaded</option>' : sortedPts.map(pt => `<option value="${pt.id}" ${pt.id === prevVal ? 'selected' : ''}>STN ${pt.id}${pt.markType ? ' [' + pt.markType + ']' : ''}</option>`).join('');
}

function handleNdcdbCoordFile(e) {
  var file = e.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function(ev) {
    var count = 0;
    ev.target.result.split(/\r?\n/).forEach(line => {
      var trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      var parts = trimmed.split(/[\s,]+/);
      if (parts[0].toUpperCase() === 'C' && parts.length >= 4 && !isNaN(parseFloat(parts[2]))) {
        upsertNdcdbMark(parts[1], parseFloat(parts[2]), parseFloat(parts[3])); count++;
      } else if (parts.length >= 3 && !isNaN(parseFloat(parts[1]))) {
        upsertNdcdbMark(parts[0], parseFloat(parts[1]), parseFloat(parts[2])); count++;
      }
    });
    renderDisplacementTable();
    showToast(`Loaded ${count} NDCDB mark coordinate(s).`, "success");
  };
  reader.readAsText(file);
  e.target.value = '';
}

function upsertNdcdbMark(id, ndcdbE, ndcdbN) {
  var ex = ndcdbMarkList.find(m => m.id === id);
  if (ex) { ex.ndcdbE = ndcdbE; ex.ndcdbN = ndcdbN; }
  else ndcdbMarkList.push({ id, ndcdbE, ndcdbN });
}

function addNdcdbMarkComparison() {
  var stnId = document.getElementById('dispMarkSelect').value;
  var ndcdbE = parseFloat(document.getElementById('ndcdbEInput').value);
  var ndcdbN = parseFloat(document.getElementById('ndcdbNInput').value);
  if (!stnId || isNaN(ndcdbE) || isNaN(ndcdbN)) { showToast("Enter valid NDCDB coordinates.", "warning"); return; }
  pushState();
  upsertNdcdbMark(stnId, ndcdbE, ndcdbN);
  renderDisplacementTable();
}

function renderDisplacementTable() {
  var tbody = document.querySelector('#displacementTable tbody');
  if (!tbody) return;
  var tolM = document.getElementById('dispToleranceInput') ? (parseFloat(document.getElementById('dispToleranceInput').value) || 0.050) : 0.050;
  if (ndcdbMarkList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:#6a6d7c;padding:10px;">Existing marks with tolerances (e.g. 0.03) auto-populate here.</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  ndcdbMarkList.forEach(item => {
    var pt = points.find(p => p.id === item.id);
    if (!pt) { tbody.innerHTML += `<tr><td><b>${item.id}</b></td><td colspan="3" style="color:#8a8d9b;">Not found</td><td>-</td></tr>`; return; }
    var dE = pt.e - item.ndcdbE, dN = pt.n - item.ndcdbN, shift = Math.hypot(dE, dN);
    var isOk = shift <= tolM;
    tbody.innerHTML += `<tr><td><b>${item.id}</b> <span style="font-size:9px;color:#25d366;">${pt.markType || ''}</span></td><td style="font-family:monospace;">${dE >= 0 ? '+' : ''}${dE.toFixed(3)}</td><td style="font-family:monospace;">${dN >= 0 ? '+' : ''}${dN.toFixed(3)}</td><td style="font-family:monospace;font-weight:bold;color:${isOk ? '#ffffff' : '#ff5566'};">${shift.toFixed(3)}</td><td>${isOk ? '<span class="status-pass">✓ OK</span>' : '<span class="status-fail">⚠️ SHIFT</span>'}</td></tr>`;
  });
}

/* --- Map Legend Controls --- */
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
