/**
 * js/map.js — High-Performance Leaflet Canvas Rendering, Basemaps & Segregated Block Layer
 * Copyright © CPDG Johor
 */

function initLeafletMap() {
  if (typeof L === 'undefined') {
    showToast("Leaflet map library could not load from CDN. Check internet connection.", "error");
    return;
  }
  map = L.map('cadMap', {
    zoomControl: false,
    attributionControl: false,
    preferCanvas: true,
    maxZoom: 22
  }).setView([1.4655, 103.7578], 17);

  ndcdbBlockLayer = L.layerGroup().addTo(map);
  lotPolygonsLayer = L.layerGroup().addTo(map);
  surveyLinesLayer = L.layerGroup().addTo(map);
  lineLabelsLayer = L.layerGroup().addTo(map);
  stationsLayer = L.layerGroup().addTo(map);

  setBasemap('none');

  map.on('click', function() {
    clearSelections();
  });

  map.on('zoomend moveend', function() {
    if (points.length > 60 || (typeof blockState !== 'undefined' && blockState.points.length > 60)) {
      renderMapLayers();
    } else {
      updateRotatedLineLabels();
    }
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

function formatBearingPaStyle(deg, min, sec) {
  var pad = n => String(n).padStart(2, '0');
  return `${deg}° ${pad(min)}' ${pad(sec)}"`;
}

function renderBlockLayer() {
  if (!map || !ndcdbBlockLayer) return;
  ndcdbBlockLayer.clearLayers();

  var showBlock = document.getElementById('showBlockLayerToggle')
    ? document.getElementById('showBlockLayerToggle').checked : true;
  if (!showBlock || typeof blockState === 'undefined' || !blockState || blockState.points.length === 0) return;

  var isLight = isLightSheet();
  var curZoom = map.getZoom();
  var viewBounds = map.getBounds().pad(0.15);
  var llCache = {};

  for (var i = 0; i < blockState.points.length; i++) {
    var bp = blockState.points[i];
    var g = getWGS84Coords(bp.e, bp.n);
    llCache[bp.id] = L.latLng(g.lat, g.lng);
  }

  var blockLineColor = isLight ? '#94a3b8' : '#b45309';
  for (var li = 0; li < blockState.legs.length; li++) {
    var bl = blockState.legs[li];
    var ll1 = llCache[bl.from];
    var ll2 = llCache[bl.to];
    if (!ll1 || !ll2) continue;

    var isBgOnly = (bl.obsCode === 'BG-ONLY');
    var line = L.polyline([ll1, ll2], {
      color: isBgOnly ? '#f59e0b' : blockLineColor,
      weight: isBgOnly ? 1.5 : 1.3,
      dashArray: isBgOnly ? '4, 4' : null,
      opacity: 0.72
    }).addTo(ndcdbBlockLayer);

    (function(legRef) {
      line.on('click', function(e) {
        L.DomEvent.stopPropagation(e);
        if (typeof showToast === 'function') {
          showToast(`Block Line ${legRef.from}→${legRef.to} | ${legRef.dmsFormatted} | ${legRef.dist.toFixed(3)}m`, 'info');
        }
      });
    })(bl);
  }

  var datumSet = new Set(blockState.datumPoints);
  for (var si = 0; si < blockState.points.length; si++) {
    var pt = blockState.points[si];
    var ll = llCache[pt.id];
    if (!ll) continue;

    var isFix = datumSet.has(pt.id);
    if (!isFix && curZoom < 17) continue;
    if (!isFix && !viewBounds.contains(ll)) continue;

    var mTag = (pt.markType || '').toUpperCase();
    var col = isFix ? (mTag === 'FS' ? '#ef4444' : '#f59e0b') : '#94a3b8';

    var mk = L.circleMarker(ll, {
      radius: isFix ? 5.5 : 2.5,
      color: '#090a0e',
      weight: isFix ? 1.5 : 1,
      fillColor: col,
      fillOpacity: isFix ? 0.95 : 0.75
    }).addTo(ndcdbBlockLayer);

    if (isFix || curZoom >= 19) {
      mk.bindTooltip(isFix ? `${mTag} ${pt.id}` : pt.id, {
        permanent: true,
        direction: 'right',
        offset: [5, 0],
        className: `stn-lbl-tooltip ${isLight ? 'pa-mode' : ''}`
      });
    }

    (function(bPt) {
      mk.on('click', function(e) {
        L.DomEvent.stopPropagation(e);
        if (typeof showToast === 'function') {
          showToast(`Block Node ${bPt.id} (${bPt.markType || 'BKL'}): E=${bPt.e.toFixed(3)}, N=${bPt.n.toFixed(3)}`, 'info');
        }
      });
    })(pt);
  }
}

function renderMapLayers() {
  if (!map) return;
  renderBlockLayer();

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

  var curZoom = map.getZoom();
  var isLargeJob = points.length > 150 || lotPolygons.length > 15;
  var viewBounds = map.getBounds().pad(0.15);

  var allowLotStamps = !isLargeJob || curZoom >= 17;
  var allowLineLabels = showLineData && (!isLargeJob || curZoom >= 18);
  var allowStnTooltips = showStnLabels && (!isLargeJob || curZoom >= 18);

  var latLngCache = {};
  var pointsById = {};
  for (var pi = 0; pi < points.length; pi++) {
    var pt = points[pi];
    pointsById[pt.id] = pt;
    var g = getWGS84Coords(pt.e, pt.n);
    latLngCache[pt.id] = L.latLng(g.lat, g.lng);
  }

  var activeStyles = (typeof plotStyleConfig !== 'undefined') ? plotStyleConfig : {
    layers: {
      lot:      { color: '#ff4d4d', type: 'solid',  weight: 2.8 },
      traverse: { color: '#00f2ff', type: 'solid',  weight: 2.0 },
      tie:      { color: '#6c757d', type: 'dashed', weight: 1.2 },
      po:       { color: '#ffaa00', type: 'dashed', weight: 1.7 },
      subdiv:   { color: '#25d366', type: 'solid',  weight: 2.2 }
    },
    textColorAuto: true,
    textColor: '#ffffff',
    textSize: 11
  };
  var getDash = (typeof lineTypeToDashArray === 'function') ? lineTypeToDashArray : function(t) {
    return t === 'dashed' ? '7, 5' : (t === 'dotted' ? '2, 5' : (t === 'dashdot' ? '9, 4, 2, 4' : null));
  };

  if (showLot) {
    var lotFills = ['#e62e2e', '#ff7b00', '#9b5de5', '#00bbf9', '#00f5d4', '#f15bb5'];
    var lotCfg = activeStyles.layers.lot;
    for (var lotIdx = 0; lotIdx < lotPolygons.length; lotIdx++) {
      var lot = lotPolygons[lotIdx];
      var lotPts = [];
      var polyLLs = [];
      for (var ni = 0; ni < lot.nodes.length; ni++) {
        var nid = lot.nodes[ni];
        if (pointsById[nid] && latLngCache[nid]) {
          lotPts.push(pointsById[nid]);
          polyLLs.push(latLngCache[nid]);
        }
      }

      if (polyLLs.length >= 3) {
        var fillCol = lotFills[lotIdx % lotFills.length];
        L.polygon(polyLLs, {
          color: lotCfg.color,
          weight: lotCfg.weight,
          dashArray: getDash(lotCfg.type),
          fillColor: fillCol,
          fillOpacity: isLight ? 0.06 : 0.16
        }).addTo(lotPolygonsLayer);

        if (allowLotStamps) {
          var n = lotPts.length - 1;
          var cE = 0, cN = 0, areaSum = 0;
          for (var i = 0; i < n; i++) {
            var j = (i + 1) % n;
            cE += lotPts[i].e;
            cN += lotPts[i].n;
            areaSum += (lotPts[i].e * lotPts[j].n) - (lotPts[j].e * lotPts[i].n);
          }
          cE /= n;
          cN /= n;
          var cGps = getWGS84Coords(cE, cN);
          var cLL = L.latLng(cGps.lat, cGps.lng);

          if (!isLargeJob || viewBounds.contains(cLL)) {
            var areaSqM = lot.officialArea || (Math.abs(areaSum) / 2.0);
            var upiLine = lot.upi ? `<div style="font-size:9px; opacity:0.85;">UPI: ${lot.upi}</div>` : '';
            var stampHtml = `<div class="lot-stamp ${isLight ? 'pa-mode' : ''}">` +
              `<div class="lot-stamp-title">${lot.label}</div>` +
              upiLine +
              `<div class="lot-stamp-area">${areaSqM.toFixed(1)} m²<br>${(areaSqM/10000).toFixed(4)} ha<br>(${(areaSqM/4046.8564224).toFixed(4)} ek)</div>` +
              `</div>`;
            L.marker(cLL, {
              icon: L.divIcon({ className: 'lot-stamp-wrap', html: stampHtml, iconSize: [0, 0] }),
              interactive: false
            }).addTo(lotPolygonsLayer);
          }
        }
      }
    }
  }

  for (var idx = 0; idx < legs.length; idx++) {
    var leg = legs[idx];
    var lyr = leg.layer || 'traverse';
    if (lyr === 'lot' && !showLot) continue;
    if (lyr === 'traverse' && !showTraverse) continue;
    if (lyr === 'tie' && !showTie) continue;
    if (lyr === 'po' && !showPo) continue;
    if (lyr === 'subdiv' && !showSubdiv) continue;

    var ll1 = latLngCache[leg.from];
    var ll2 = latLngCache[leg.to];
    if (!ll1 || !ll2) continue;

    var isSelected = (idx === selectedLegIndex);
    var edgeCanon = leg.from < leg.to ? `${leg.from}<->${leg.to}` : `${leg.to}<->${leg.from}`;
    var isCircuitHighlight = highlightedCircuitEdges && highlightedCircuitEdges.has(edgeCanon);
    var lyrCfg = activeStyles.layers[lyr] || activeStyles.layers.traverse;

    var style = {
      color: lyrCfg.color,
      weight: lyrCfg.weight,
      dashArray: getDash(lyrCfg.type)
    };

    if (isSelected) {
      style.color = '#ff00ea';
      style.weight = Math.max(4.5, lyrCfg.weight + 2);
      style.dashArray = null;
    } else if (isCircuitHighlight) {
      style.color = '#ffea00';
      style.weight = Math.max(4.5, lyrCfg.weight + 2);
      style.dashArray = null;
    }

    var polyLine = L.polyline([ll1, ll2], style).addTo(surveyLinesLayer);
    (function(lineIdx) {
      polyLine.on('click', function(e) {
        L.DomEvent.stopPropagation(e);
        selectLegRecord(lineIdx, true);
      });
    })(idx);

    if (allowLineLabels) {
      var midLL = L.latLng((ll1.lat + ll2.lat) / 2, (ll1.lng + ll2.lng) / 2);
      if (!isLargeJob || viewBounds.contains(midLL)) {
        var bgStr = paAligned ? formatBearingPaStyle(leg.deg, leg.min, leg.sec) : leg.dmsFormatted;
        var distStr = `${leg.dist.toFixed(3)}m`;
        var textInlineStyle = `font-size:${activeStyles.textSize}px;` +
          (!activeStyles.textColorAuto ? ` color:${activeStyles.textColor} !important;` : '');

        var lblHtml = `<div class="pa-line-label ${isLight ? 'pa-mode' : ''} ${isSelected ? 'selected-line-lbl' : ''}" ` +
          `style="${textInlineStyle}" data-ll1="${ll1.lat},${ll1.lng}" data-ll2="${ll2.lat},${ll2.lng}">` +
          `<span class="pa-line-bg" style="${textInlineStyle}">${bgStr}</span>` +
          `<span class="pa-line-dist" style="${textInlineStyle}">${distStr}</span>` +
          `</div>`;

        L.marker(midLL, {
          icon: L.divIcon({ className: 'pa-line-label-wrap', html: lblHtml, iconSize: [0, 0] }),
          interactive: false
        }).addTo(lineLabelsLayer);
      }
    }
  }

  var datumSet = new Set(datumPoints);
  var stnTooltipStyle = `font-size:${Math.max(9, activeStyles.textSize - 1)}px;` +
    (!activeStyles.textColorAuto ? ` color:${activeStyles.textColor} !important;` : '');

  for (var si = 0; si < points.length; si++) {
    var pt = points[si];
    var ll = latLngCache[pt.id];
    if (!ll) continue;
    var isDatum = datumSet.has(pt.id);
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
    } else if (mType === 'BKL' || mType === 'PKL' || mType === 'BL' || mType === 'PL' || mType.startsWith('PPBL')) {
      marker = L.circleMarker(ll, {
        radius: isLargeJob ? 3.5 : 5,
        color: isLight ? '#1a1a1a' : '#25d366',
        weight: 1.8,
        fillColor: isLight ? '#ffffff' : '#090a0e',
        fillOpacity: 1
      }).addTo(stationsLayer);
    } else if (mType === 'BKB' || mType === 'PKB' || mType === 'TT') {
      marker = L.circleMarker(ll, {
        radius: isLargeJob ? 3.5 : 5,
        color: isLight ? '#1a1a1a' : '#ff88ff',
        weight: 1.2,
        fillColor: isLight ? '#d92626' : '#ff88ff',
        fillOpacity: 1
      }).addTo(stationsLayer);
    } else {
      marker = L.circleMarker(ll, {
        radius: isLargeJob ? 2.5 : 4,
        color: isLight ? '#495057' : '#00f2ff',
        weight: 1.2,
        fillColor: isLight ? '#495057' : '#00f2ff',
        fillOpacity: 1
      }).addTo(stationsLayer);
    }

    if (allowStnTooltips && (!isLargeJob || viewBounds.contains(ll))) {
      var stnTxt = isDatum ? `FIX ${pt.id}` : pt.id;
      marker.bindTooltip(`<span style="${stnTooltipStyle}">${stnTxt}</span>`, {
        permanent: true,
        direction: 'right',
        offset: [6, 0],
        className: `stn-lbl-tooltip ${isLight ? 'pa-mode' : ''}`
      });
    }

    (function(stationPt) {
      marker.on('click', function(e) {
        L.DomEvent.stopPropagation(e);
        handleStationClick(stationPt);
      });
    })(pt);
  }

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
  if (typeof handleMapStationForPaCalibration === 'function' && handleMapStationForPaCalibration(pt)) {
    return;
  }
  if (pickLotMode) {
    if (manualLotNodes.length >= 3 && pt.id === manualLotNodes[0]) {
      manualLotNodes.push(pt.id);
      lotPolygons = [{ label: 'LOT 1', nodes: manualLotNodes.slice() }];
      materializeLotEdges(lotPolygons);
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

function zoomIn() { if (map) map.zoomIn(); }
function zoomOut() { if (map) map.zoomOut(); }
function zoomExtents() {
  if (!map) return;
  var targetPts = points.length > 0
    ? points
    : (typeof blockState !== 'undefined' && blockState.points.length > 0 ? blockState.points : []);
  if (targetPts.length === 0) { map.setView([1.4655, 103.7578], 17); return; }
  var latLngs = targetPts.map(p => { var g = getWGS84Coords(p.e, p.n); return [g.lat, g.lng]; });
  map.fitBounds(L.latLngBounds(latLngs), { padding: [70, 70], maxZoom: 20, animate: false });
}