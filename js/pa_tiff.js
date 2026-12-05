/**
 * js/pa_tiff.js — Multi-Plan Pelan Akui (.TIFF / .PDF) Viewer, 2-Point Map Overlay & Z-Order Control
 * Copyright © CPDG Johor
 */

var paPlansList = []; // Array of PA plan objects { id, fileName, dataUrl, width, height, viewZoom, viewPanX, viewPanY, imgPt1, imgPt2, mapStn1, mapStn2, overlayLayer, visible, opacity, corners, geoSummary }
var activePaPlanId = null;
var paDrawOrderMode = 'below'; // 'below' (zIndex 220), 'above' (zIndex 450), 'multiply' (zIndex 450 + mix-blend-mode)
var paCalMapMarkersLayer = null;

var paViewerDrag = {
  isDragging: false,
  dragStartX: 0,
  dragStartY: 0,
  calibrating: false,
  calStep: 0 // 0=idle, 1=click img pt1, 2=click map pt1, 3=click img pt2, 4=click map pt2
};

function getActivePaPlan() {
  if (!activePaPlanId) return null;
  return paPlansList.find(p => p.id === activePaPlanId) || null;
}

function ensurePaMapPanes() {
  if (!map) return;
  if (!map.getPane('paUnderlayPane')) {
    var underPane = map.createPane('paUnderlayPane');
    underPane.style.zIndex = 220; // Below overlayPane (400 = survey lines/lots) and markerPane (600)
    underPane.style.pointerEvents = 'none';
  }
  if (!map.getPane('paTopPane')) {
    var topPane = map.createPane('paTopPane');
    topPane.style.zIndex = 450; // Above survey lines (400), below station markers/popups (600+)
    topPane.style.pointerEvents = 'none';
  }
}

function getTargetPaPaneName() {
  return (paDrawOrderMode === 'below') ? 'paUnderlayPane' : 'paTopPane';
}

/* ==========================================================================
   1. FLOATING DRAWER TOGGLE, MULTI-FILE UPLOAD & DECODER (.TIFF / .PDF / .PNG)
   ========================================================================== */

function togglePaTiffDrawer(forceOpen) {
  var drawer = document.getElementById('paTiffDrawer');
  if (!drawer) return;
  var shouldShow = (typeof forceOpen === 'boolean') ? forceOpen : (drawer.style.display === 'none' || !drawer.style.display);
  drawer.style.display = shouldShow ? 'flex' : 'none';
  var plan = getActivePaPlan();
  if (shouldShow && plan && plan.dataUrl) {
    fitPaTiffInViewer();
  }
}

function handlePaTiffFileSelect(e) {
  if (!e.target.files || e.target.files.length === 0) return;
  var files = Array.from(e.target.files);
  files.forEach(file => loadPaTiffFile(file));
  e.target.value = '';
}

function loadPaTiffFile(file) {
  var ext = file.name.split('.').pop().toLowerCase();
  togglePaTiffDrawer(true);

  var statusEl = document.getElementById('paTiffStatus');
  if (statusEl) statusEl.innerText = `Decoding ${file.name}...`;

  file.arrayBuffer().then(function(buf) {
    var bytes = new Uint8Array(buf);
    var isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
    var isJpg = bytes[0] === 0xFF && bytes[1] === 0xD8;
    var isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

    if (isPdf || ext === 'pdf') {
      if (typeof pdfjsLib === 'undefined') {
        throw new Error("PDF.js library not loaded—check internet connection.");
      }
      pdfjsLib.getDocument({ data: buf }).promise.then(function(pdfDoc) {
        return pdfDoc.getPage(1);
      }).then(function(page) {
        var baseVp = page.getViewport({ scale: 1.0 });
        var maxDim = 3200;
        var targetScale = Math.min(2.5, maxDim / Math.max(baseVp.width, baseVp.height));
        var viewport = page.getViewport({ scale: Math.max(1.0, targetScale) });

        var canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function() {
          registerDecodedPaPlan(file.name, canvas.toDataURL('image/png'), canvas.width, canvas.height);
        });
      }).catch(function(pdfErr) {
        console.error("PDF decode error:", pdfErr);
        showToast(`PA PDF Error: ${pdfErr.message || pdfErr}`, "error");
        if (statusEl) statusEl.innerHTML = `<span style="color:#ff6b6b;">⚠️ ${pdfErr.message || pdfErr}</span>`;
      });
      return;
    }

    if (isPng || isJpg || ext === 'png' || ext === 'jpg' || ext === 'jpeg') {
      var blobUrl = URL.createObjectURL(new Blob([buf], { type: isPng ? 'image/png' : 'image/jpeg' }));
      var img = new Image();
      img.onload = function() {
        registerDecodedPaPlan(file.name, blobUrl, img.naturalWidth, img.naturalHeight);
      };
      img.src = blobUrl;
      return;
    }

    var isLE = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2A && bytes[3] === 0x00;
    var isBE = bytes[0] === 0x4D && bytes[1] === 0x4D && bytes[2] === 0x00 && bytes[3] === 0x2A;
    if (!isLE && !isBE) {
      var sigHex = Array.from(bytes.slice(0, 4)).map(b => b.toString(16).padStart(2, '0')).join(' ');
      throw new Error(`Unsupported file signature (bytes: ${sigHex}).`);
    }

    if (typeof UTIF === 'undefined') {
      throw new Error("UTIF.js library not loaded—check internet connection.");
    }

    var ifds = UTIF.decode(buf);
    if (!ifds || ifds.length === 0) {
      throw new Error("No IFD directory entries found in TIFF.");
    }

    function readTagNum(ifd, propName, tagKey) {
      var val = (ifd[propName] !== undefined) ? ifd[propName] : ifd[tagKey];
      if (val === undefined || val === null) return 0;
      if (Array.isArray(val) || ArrayBuffer.isView(val)) return Number(val[0]) || 0;
      return Number(val) || 0;
    }

    var bestIfd = null;
    var bestArea = 0;
    for (var i = 0; i < ifds.length; i++) {
      var ifd = ifds[i];
      var iw = readTagNum(ifd, 'width', 't256');
      var ih = readTagNum(ifd, 'height', 't257');
      if (iw > 0 && ih > 0 && (iw * ih) >= bestArea) {
        bestArea = iw * ih;
        bestIfd = ifd;
        bestIfd._resolvedW = Math.round(iw);
        bestIfd._resolvedH = Math.round(ih);
      }
    }

    if (!bestIfd) {
      throw new Error(`TIFF IFDs missing width/height tags. Found ${ifds.length} IFD(s).`);
    }

    UTIF.decodeImage(buf, bestIfd);
    var rgba = UTIF.toRGBA8(bestIfd);
    var w = bestIfd._resolvedW;
    var h = bestIfd._resolvedH;

    var maxDim = 3200;
    var scale = (w > maxDim || h > maxDim) ? (maxDim / Math.max(w, h)) : 1.0;
    var outW = Math.max(1, Math.round(w * scale));
    var outH = Math.max(1, Math.round(h * scale));

    var tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = w;
    tmpCanvas.height = h;
    var tmpCtx = tmpCanvas.getContext('2d');
    var imgData = tmpCtx.createImageData(w, h);
    imgData.data.set(rgba);
    tmpCtx.putImageData(imgData, 0, 0);

    var finalCanvas = tmpCanvas;
    if (scale < 1.0) {
      finalCanvas = document.createElement('canvas');
      finalCanvas.width = outW;
      finalCanvas.height = outH;
      finalCanvas.getContext('2d').drawImage(tmpCanvas, 0, 0, outW, outH);
    }

    registerDecodedPaPlan(file.name, finalCanvas.toDataURL('image/png'), outW, outH);
  }).catch(function(err) {
    console.error("PA decode error:", err);
    showToast(`PA Load Error: ${err.message || err}`, "error");
    if (statusEl) statusEl.innerHTML = `<span style="color:#ff6b6b;">⚠️ ${err.message || err}</span>`;
  });
}

function registerDecodedPaPlan(fileName, dataUrl, width, height) {
  var newId = 'pa_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  var planObj = {
    id: newId,
    fileName: fileName,
    dataUrl: dataUrl,
    width: width,
    height: height,
    viewZoom: 1.0,
    viewPanX: 0,
    viewPanY: 0,
    imgPt1: null,
    imgPt2: null,
    mapStn1: null,
    mapStn2: null,
    overlayLayer: null,
    corners: null,
    visible: true,
    opacity: 0.85,
    geoSummary: ''
  };

  paPlansList.push(planObj);
  refreshPaPlanSelectorDropdown();
  selectActivePaPlan(newId);
  showToast(`Loaded PA plan (${paPlansList.length} total): ${fileName}`, "success");
}

function refreshPaPlanSelectorDropdown() {
  var sel = document.getElementById('paPlanSelector');
  if (!sel) return;
  if (paPlansList.length === 0) {
    sel.innerHTML = '<option value="">-- No PA Plans Loaded --</option>';
    return;
  }
  sel.innerHTML = paPlansList.map((p, idx) => {
    var badge = p.overlayLayer ? '✅ ' : '⏳ ';
    return `<option value="${p.id}" ${p.id === activePaPlanId ? 'selected' : ''}>${badge}[${idx + 1}] ${p.fileName}</option>`;
  }).join('');
}

function selectActivePaPlan(planId) {
  if (paViewerDrag.calibrating) cancelPaTiffCalibration();
  activePaPlanId = planId;
  refreshPaPlanSelectorDropdown();

  var plan = getActivePaPlan();
  var imgEl = document.getElementById('paTiffImg');
  var emptyEl = document.getElementById('paTiffEmptyState');
  var statusEl = document.getElementById('paTiffStatus');
  var visToggle = document.getElementById('paOverlayVisibleToggle');
  var opSlider = document.getElementById('paOverlayOpacitySlider');

  if (!plan) {
    if (emptyEl) emptyEl.style.display = 'flex';
    if (imgEl) imgEl.style.display = 'none';
    if (statusEl) statusEl.innerText = 'Click ➕ Add PA(s) to load one or multiple signed Pelan Akui (.TIFF / .PDF).';
    updatePaViewerPins();
    updatePaCalibrationUI();
    return;
  }

  if (emptyEl) emptyEl.style.display = 'none';
  if (imgEl) {
    imgEl.src = plan.dataUrl;
    imgEl.style.display = 'block';
  }
  if (visToggle) visToggle.checked = plan.visible;
  if (opSlider) opSlider.value = Math.round(plan.opacity * 100);

  if (statusEl) {
    statusEl.innerHTML = plan.geoSummary
      ? plan.geoSummary
      : `📄 <b>${plan.fileName}</b> (${plan.width}×${plan.height}px) — Not yet snapped`;
  }

  updatePaViewerPins();
  updatePaCalibrationUI();
  setTimeout(fitPaTiffInViewer, 40);
}

function removeActivePaPlan() {
  var plan = getActivePaPlan();
  if (!plan) return;
  if (plan.overlayLayer && map) {
    map.removeLayer(plan.overlayLayer);
  }
  paPlansList = paPlansList.filter(p => p.id !== plan.id);
  activePaPlanId = paPlansList.length > 0 ? paPlansList[paPlansList.length - 1].id : null;
  refreshPaPlanSelectorDropdown();
  selectActivePaPlan(activePaPlanId);
  showToast(`Removed ${plan.fileName}`, "info");
}

/* ==========================================================================
   2. PAN & ZOOM CONTROLS INSIDE FLOATING PA VIEWER (DRAG-SAFE FOR CALIBRATION)
   ========================================================================== */

function setupPaTiffViewerInteractions() {
  var viewport = document.getElementById('paTiffViewport');
  if (!viewport) return;

  var downClientX = 0;
  var downClientY = 0;
  var didDragMove = false;

  viewport.addEventListener('wheel', function(e) {
    var plan = getActivePaPlan();
    if (!plan || !plan.dataUrl) return;
    e.preventDefault();
    var rect = viewport.getBoundingClientRect();
    var mx = e.clientX - rect.left;
    var my = e.clientY - rect.top;

    var factor = e.deltaY < 0 ? 1.18 : (1 / 1.18);
    var newZoom = Math.max(0.1, Math.min(12, plan.viewZoom * factor));
    var ratio = newZoom / plan.viewZoom;

    plan.viewPanX = mx - (mx - plan.viewPanX) * ratio;
    plan.viewPanY = my - (my - plan.viewPanY) * ratio;
    plan.viewZoom = newZoom;
    applyPaTiffTransform();
  }, { passive: false });

  viewport.addEventListener('mousedown', function(e) {
    var plan = getActivePaPlan();
    if (!plan || !plan.dataUrl || e.button !== 0) return;
    downClientX = e.clientX;
    downClientY = e.clientY;
    didDragMove = false;
    paViewerDrag.isDragging = true;
    paViewerDrag.dragStartX = e.clientX - plan.viewPanX;
    paViewerDrag.dragStartY = e.clientY - plan.viewPanY;
  });

  window.addEventListener('mousemove', function(e) {
    var plan = getActivePaPlan();
    if (!paViewerDrag.isDragging || !plan) return;
    if (Math.hypot(e.clientX - downClientX, e.clientY - downClientY) > 4) {
      didDragMove = true;
    }
    plan.viewPanX = e.clientX - paViewerDrag.dragStartX;
    plan.viewPanY = e.clientY - paViewerDrag.dragStartY;
    applyPaTiffTransform();
  });

  viewport.addEventListener('mouseup', function(e) {
    var plan = getActivePaPlan();
    if (!plan || !plan.dataUrl || e.button !== 0) return;
    paViewerDrag.isDragging = false;
    if (!didDragMove && paViewerDrag.calibrating && (paViewerDrag.calStep === 1 || paViewerDrag.calStep === 3)) {
      handlePaImageCalibrationClick(e);
    }
  });

  window.addEventListener('mouseup', function() {
    paViewerDrag.isDragging = false;
  });

  window.addEventListener('keydown', function(e) {
    var plan = getActivePaPlan();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && (paViewerDrag.calibrating || (plan && plan.mapStn2))) {
      e.preventDefault();
      undoPaTiffCalibrationStep();
    }
  });
}

function fitPaTiffInViewer() {
  var viewport = document.getElementById('paTiffViewport');
  var plan = getActivePaPlan();
  if (!viewport || !plan || !plan.width || !plan.height) return;
  var vw = viewport.clientWidth || 360;
  var vh = viewport.clientHeight || 300;
  var scale = Math.min((vw - 16) / plan.width, (vh - 16) / plan.height);
  plan.viewZoom = Math.max(0.1, scale);
  plan.viewPanX = (vw - plan.width * plan.viewZoom) / 2;
  plan.viewPanY = (vh - plan.height * plan.viewZoom) / 2;
  applyPaTiffTransform();
}

function zoomPaTiffViewer(factor) {
  var viewport = document.getElementById('paTiffViewport');
  var plan = getActivePaPlan();
  if (!viewport || !plan || !plan.dataUrl) return;
  var cx = (viewport.clientWidth || 360) / 2;
  var cy = (viewport.clientHeight || 300) / 2;
  var newZoom = Math.max(0.1, Math.min(12, plan.viewZoom * factor));
  var ratio = newZoom / plan.viewZoom;
  plan.viewPanX = cx - (cx - plan.viewPanX) * ratio;
  plan.viewPanY = cy - (cy - plan.viewPanY) * ratio;
  plan.viewZoom = newZoom;
  applyPaTiffTransform();
}

function applyPaTiffTransform() {
  var stage = document.getElementById('paTiffStage');
  var plan = getActivePaPlan();
  if (!stage || !plan) return;
  stage.style.transform = `translate(${plan.viewPanX}px, ${plan.viewPanY}px) scale(${plan.viewZoom})`;
}

/* ==========================================================================
   3. 2-POINT GEOREFERENCED MAP OVERLAY & CANVAS Z-ORDER CONTROL
   ========================================================================== */

function updatePaCalibrationUI() {
  var btn = document.getElementById('paCalibrateBtn');
  var undoBtn = document.getElementById('paUndoCalBtn');
  var banner = document.getElementById('pickBanner');
  var viewport = document.getElementById('paTiffViewport');
  var plan = getActivePaPlan();

  if (viewport) {
    viewport.style.cursor = (paViewerDrag.calibrating && (paViewerDrag.calStep === 1 || paViewerDrag.calStep === 3))
      ? 'crosshair'
      : 'grab';
  }

  if (!paViewerDrag.calibrating || paViewerDrag.calStep === 0) {
    if (btn) {
      btn.style.background = '';
      btn.style.color = '';
      btn.innerText = '📍 Snap PA to Map (2-Point)';
    }
    if (undoBtn) {
      undoBtn.style.display = (plan && plan.mapStn2) ? 'inline-block' : 'none';
      undoBtn.innerText = '↩ Undo';
    }
    if (banner) banner.style.display = 'none';
    return;
  }

  if (btn) {
    btn.style.background = '#ffea00';
    btn.style.color = '#090a0e';
  }
  if (undoBtn) {
    undoBtn.style.display = 'inline-block';
    undoBtn.innerText = paViewerDrag.calStep === 1 ? '✕ Cancel' : '↩ Undo';
  }

  if (paViewerDrag.calStep === 1) {
    if (btn) btn.innerText = 'Step 1/4: Click Stone #1 on PA';
    if (banner) {
      banner.style.display = 'block';
      banner.innerText = '📌 STEP 1/4: DRAG/ZOOM TO PAN, CLICK STONE #1 ON PA IMAGE';
    }
  } else if (paViewerDrag.calStep === 2) {
    if (btn) btn.innerText = 'Step 2/4: Click Stn #1 on Map';
    if (banner) {
      banner.style.display = 'block';
      banner.innerText = '🎯 STEP 2/4: CLICK MATCHING STATION #1 ON MAP (OR CLICK ↩ UNDO)';
    }
  } else if (paViewerDrag.calStep === 3) {
    if (btn) btn.innerText = 'Step 3/4: Click Stone #2 on PA';
    if (banner) {
      banner.style.display = 'block';
      banner.innerText = `📌 STEP 3/4: CLICK STONE #2 ON PA (STN #1 = ${plan && plan.mapStn1 ? plan.mapStn1.id : ''})`;
    }
  } else if (paViewerDrag.calStep === 4) {
    if (btn) btn.innerText = 'Step 4/4: Click Stn #2 on Map';
    if (banner) {
      banner.style.display = 'block';
      banner.innerText = '🎯 STEP 4/4: CLICK MATCHING STATION #2 ON MAP (OR CLICK ↩ UNDO)';
    }
  }
}

function startPaTiffCalibration() {
  var plan = getActivePaPlan();
  if (!plan || !plan.dataUrl) {
    showToast("Load a Pelan Akui .TIFF / .PDF image first.", "warning");
    return;
  }
  if (points.length < 2) {
    showToast("Load your survey job (.ZIP/.FBK/.TPS) onto the map first.", "warning");
    return;
  }

  paViewerDrag.calibrating = true;
  paViewerDrag.calStep = 1;
  plan.imgPt1 = null;
  plan.imgPt2 = null;
  plan.mapStn1 = null;
  plan.mapStn2 = null;
  updatePaViewerPins();
  updatePaCalibrationUI();
}

function undoPaTiffCalibrationStep() {
  var plan = getActivePaPlan();
  if (!plan) return;

  if (!paViewerDrag.calibrating && plan.mapStn2) {
    if (plan.overlayLayer && map) {
      map.removeLayer(plan.overlayLayer);
      plan.overlayLayer = null;
    }
    plan.mapStn2 = null;
    plan.geoSummary = '';
    refreshPaPlanSelectorDropdown();
    paViewerDrag.calibrating = true;
    paViewerDrag.calStep = 4;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast("Removed overlay & undid Map Station #2. Re-click Station #2 on map.", "info");
    return;
  }

  if (!paViewerDrag.calibrating) return;

  if (paViewerDrag.calStep === 4) {
    plan.imgPt2 = null;
    paViewerDrag.calStep = 3;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast("Undid Stone #2 on PA. Re-click Stone #2 on the PA image.", "info");
  } else if (paViewerDrag.calStep === 3) {
    plan.mapStn1 = null;
    paViewerDrag.calStep = 2;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast("Undid Map Station #1. Re-click Station #1 on the map.", "info");
  } else if (paViewerDrag.calStep === 2) {
    plan.imgPt1 = null;
    paViewerDrag.calStep = 1;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast("Undid Stone #1 on PA. Re-click Stone #1 on the PA image.", "info");
  } else {
    cancelPaTiffCalibration();
    showToast("Cancelled PA georeferencing.", "info");
  }
}

function cancelPaTiffCalibration() {
  paViewerDrag.calibrating = false;
  paViewerDrag.calStep = 0;
  updatePaCalibrationUI();
}

function handlePaImageCalibrationClick(e) {
  var viewport = document.getElementById('paTiffViewport');
  var plan = getActivePaPlan();
  if (!viewport || !plan) return;

  var rect = viewport.getBoundingClientRect();
  var clickX = e.clientX - rect.left;
  var clickY = e.clientY - rect.top;

  var imgX = (clickX - plan.viewPanX) / plan.viewZoom;
  var imgY = (clickY - plan.viewPanY) / plan.viewZoom;

  if (imgX < 0 || imgY < 0 || imgX > plan.width || imgY > plan.height) {
    showToast("Click directly inside the PA plan image.", "warning");
    return;
  }

  if (paViewerDrag.calStep === 1) {
    plan.imgPt1 = { x: imgX, y: imgY };
    paViewerDrag.calStep = 2;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast("Point #1 marked on PA. Now click matching station on map.", "info");
  } else if (paViewerDrag.calStep === 3) {
    plan.imgPt2 = { x: imgX, y: imgY };
    paViewerDrag.calStep = 4;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast("Point #2 marked on PA. Now click matching station on map.", "info");
  }
}

function handleMapStationForPaCalibration(pt) {
  if (!paViewerDrag.calibrating) return false;
  var plan = getActivePaPlan();
  if (!plan) return false;

  if (paViewerDrag.calStep !== 2 && paViewerDrag.calStep !== 4) {
    showToast("Click on the PA plan image first.", "warning");
    return true;
  }

  if (paViewerDrag.calStep === 2) {
    plan.mapStn1 = { id: pt.id, e: pt.e, n: pt.n };
    paViewerDrag.calStep = 3;
    updatePaViewerPins();
    updatePaCalibrationUI();
    showToast(`Matched Stn ${pt.id}. Now click Stone #2 on PA image.`, "info");
    return true;
  }

  if (paViewerDrag.calStep === 4) {
    plan.mapStn2 = { id: pt.id, e: pt.e, n: pt.n };
    updatePaViewerPins();
    cancelPaTiffCalibration();
    applyTwoPointPaOverlay(plan);
    return true;
  }
  return false;
}

function updatePaViewerPins() {
  var plan = getActivePaPlan();
  var pin1 = document.getElementById('paPin1');
  var pin2 = document.getElementById('paPin2');

  // 1. Update pins inside the floating PA image viewer
  if (pin1) {
    if (plan && plan.imgPt1) {
      pin1.style.display = 'block';
      pin1.style.left = plan.imgPt1.x + 'px';
      pin1.style.top = plan.imgPt1.y + 'px';
    } else {
      pin1.style.display = 'none';
    }
  }
  if (pin2) {
    if (plan && plan.imgPt2) {
      pin2.style.display = 'block';
      pin2.style.left = plan.imgPt2.x + 'px';
      pin2.style.top = plan.imgPt2.y + 'px';
    } else {
      pin2.style.display = 'none';
    }
  }

  // 2. Mirror numbered highlight rings (1 & 2) onto the main Leaflet map
  if (!map) return;
  if (!paCalMapMarkersLayer) {
    paCalMapMarkersLayer = L.layerGroup().addTo(map);
  }
  paCalMapMarkersLayer.clearLayers();

  if (!plan) return;

  function addMapCalPin(stnObj, numLabel, bgColor) {
    if (!stnObj) return;
    var g = getWGS84Coords(stnObj.e, stnObj.n);
    var ll = L.latLng(g.lat, g.lng);

    L.circleMarker(ll, {
      radius: 14,
      color: bgColor,
      weight: 2.5,
      fillColor: bgColor,
      fillOpacity: 0.22,
      interactive: false
    }).addTo(paCalMapMarkersLayer);

    L.marker(ll, {
      icon: L.divIcon({
        className: 'pa-map-cal-pin',
        html: `<div style="width:18px; height:18px; margin:-9px 0 0 -9px; border-radius:50%; background:${bgColor}; border:2px solid #090a0e; color:#090a0e; font-size:10px; font-weight:900; text-align:center; line-height:14px; box-shadow:0 0 8px ${bgColor};">${numLabel}</div>`,
        iconSize: [0, 0]
      }),
      interactive: false,
      zIndexOffset: 1000
    }).addTo(paCalMapMarkersLayer);
  }

  addMapCalPin(plan.mapStn1, '1', '#ffea00');
  addMapCalPin(plan.mapStn2, '2', '#00f2ff');
}

function applyTwoPointPaOverlay(plan) {
  plan = plan || getActivePaPlan();
  if (!map || !plan || !plan.dataUrl || !plan.imgPt1 || !plan.imgPt2 || !plan.mapStn1 || !plan.mapStn2) {
    return;
  }

  ensurePaMapPanes();

  var u1 = plan.imgPt1.x, v1 = -plan.imgPt1.y;
  var u2 = plan.imgPt2.x, v2 = -plan.imgPt2.y;
  var du = u2 - u1, dv = v2 - v1;
  var denom = du * du + dv * dv;
  if (denom < 1) {
    showToast("Selected points on PA image are too close together.", "error");
    return;
  }

  var e1 = plan.mapStn1.e, n1 = plan.mapStn1.n;
  var e2 = plan.mapStn2.e, n2 = plan.mapStn2.n;
  var dE = e2 - e1, dN = n2 - n1;

  var a = (dE * du + dN * dv) / denom;
  var b = (dN * du - dE * dv) / denom;
  var tx = e1 - (a * u1 - b * v1);
  var ty = n1 - (b * u1 + a * v1);

  function imgPxToLatLng(px, py) {
    var u = px, v = -py;
    var gridE = a * u - b * v + tx;
    var gridN = b * u + a * v + ty;
    var wgs = getWGS84Coords(gridE, gridN);
    return L.latLng(wgs.lat, wgs.lng);
  }

  var w = plan.width;
  var h = plan.height;
  plan.corners = [
    imgPxToLatLng(0, 0),
    imgPxToLatLng(w, 0),
    imgPxToLatLng(w, h),
    imgPxToLatLng(0, h)
  ];

  if (plan.overlayLayer && map) {
    map.removeLayer(plan.overlayLayer);
  }

  plan.overlayLayer = createRotatedImageOverlay(
    plan.dataUrl,
    plan.corners,
    plan.opacity,
    getTargetPaPaneName(),
    paDrawOrderMode === 'multiply'
  );

  if (plan.visible) {
    plan.overlayLayer.addTo(map);
  }

  var chk = document.getElementById('paOverlayVisibleToggle');
  if (chk) chk.checked = plan.visible;

  var scaleMPerPx = Math.hypot(a, b);
  var rotDeg = (Math.atan2(b, a) * 180 / Math.PI).toFixed(2);
  plan.geoSummary = `✅ <b>${plan.fileName}</b> snapped via <b>${plan.mapStn1.id}</b> &amp; <b>${plan.mapStn2.id}</b> ` +
    `(Scale: ${scaleMPerPx.toFixed(4)} m/px, Rot: ${rotDeg}°)`;

  var statusEl = document.getElementById('paTiffStatus');
  if (statusEl) statusEl.innerHTML = plan.geoSummary;

  refreshPaPlanSelectorDropdown();
  updatePaCalibrationUI();
  showToast(`Snapped ${plan.fileName} onto map!`, "success");
}

function createRotatedImageOverlay(url, corners, opacity, paneName, useMultiplyBlend) {
  var RotatedOverlay = L.Layer.extend({
    options: { pane: paneName || 'paUnderlayPane' },
    onAdd: function(mapInstance) {
      this._map = mapInstance;
      this._canvas = L.DomUtil.create('canvas', 'leaflet-pa-tiff-overlay');
      this._canvas.style.position = 'absolute';
      this._canvas.style.pointerEvents = 'none';
      this._canvas.style.opacity = opacity;
      this._canvas.style.mixBlendMode = useMultiplyBlend ? 'multiply' : 'normal';

      var pane = mapInstance.getPane(this.options.pane) || mapInstance.getPanes().overlayPane;
      pane.appendChild(this._canvas);

      this._img = new Image();
      this._img.onload = () => this._redraw();
      this._img.src = url;

      mapInstance.on('moveend zoomend viewreset resize', this._redraw, this);
      this._redraw();
    },
    onRemove: function(mapInstance) {
      mapInstance.off('moveend zoomend viewreset resize', this._redraw, this);
      if (this._canvas && this._canvas.parentNode) {
        this._canvas.parentNode.removeChild(this._canvas);
      }
    },
    setOpacity: function(val) {
      if (this._canvas) this._canvas.style.opacity = val;
    },
    _redraw: function() {
      if (!this._map || !this._img || !this._img.complete) return;

      var pTL = this._map.latLngToLayerPoint(corners[0]);
      var pTR = this._map.latLngToLayerPoint(corners[1]);
      var pBR = this._map.latLngToLayerPoint(corners[2]);
      var pBL = this._map.latLngToLayerPoint(corners[3]);

      // Intersect PA bounding box with visible map viewport so high zoom never exceeds canvas limits
      var mapSize = this._map.getSize();
      var topLeftLayer = this._map.containerPointToLayerPoint([0, 0]);
      var botRightLayer = this._map.containerPointToLayerPoint([mapSize.x, mapSize.y]);

      var imgMinX = Math.floor(Math.min(pTL.x, pTR.x, pBR.x, pBL.x));
      var imgMinY = Math.floor(Math.min(pTL.y, pTR.y, pBR.y, pBL.y));
      var imgMaxX = Math.ceil(Math.max(pTL.x, pTR.x, pBR.x, pBL.x));
      var imgMaxY = Math.ceil(Math.max(pTL.y, pTR.y, pBR.y, pBL.y));

      var minX = Math.max(imgMinX, Math.floor(topLeftLayer.x));
      var minY = Math.max(imgMinY, Math.floor(topLeftLayer.y));
      var maxX = Math.min(imgMaxX, Math.ceil(botRightLayer.x));
      var maxY = Math.min(imgMaxY, Math.ceil(botRightLayer.y));

      var cw = maxX - minX;
      var ch = maxY - minY;
      if (cw <= 0 || ch <= 0) {
        this._canvas.width = 1;
        this._canvas.height = 1;
        return;
      }

      L.DomUtil.setPosition(this._canvas, L.point(minX, minY));
      this._canvas.width = cw;
      this._canvas.height = ch;

      var ctx = this._canvas.getContext('2d');
      ctx.clearRect(0, 0, cw, ch);

      var w = this._img.naturalWidth || 1;
      var h = this._img.naturalHeight || 1;
      var m11 = (pTR.x - pTL.x) / w;
      var m12 = (pTR.y - pTL.y) / w;
      var m21 = (pBL.x - pTL.x) / h;
      var m22 = (pBL.y - pTL.y) / h;
      var dx = pTL.x - minX;
      var dy = pTL.y - minY;

      ctx.save();
      ctx.setTransform(m11, m12, m21, m22, dx, dy);
      ctx.drawImage(this._img, 0, 0);
      ctx.restore();
    }
  });

  return new RotatedOverlay();
}

/* Switch drawing order for ALL snapped PA plans ('below', 'above', or 'multiply') */
function setPaOverlayDrawOrder(mode) {
  paDrawOrderMode = mode || 'below';
  if (!map) return;
  ensurePaMapPanes();

  paPlansList.forEach(plan => {
    if (plan.corners && plan.dataUrl) {
      if (plan.overlayLayer && map.hasLayer(plan.overlayLayer)) {
        map.removeLayer(plan.overlayLayer);
      }
      plan.overlayLayer = createRotatedImageOverlay(
        plan.dataUrl,
        plan.corners,
        plan.opacity,
        getTargetPaPaneName(),
        paDrawOrderMode === 'multiply'
      );
      if (plan.visible) {
        plan.overlayLayer.addTo(map);
      }
    }
  });
}

function toggleActivePaOverlay(visible) {
  var plan = getActivePaPlan();
  if (!plan) return;
  plan.visible = visible;
  if (!plan.overlayLayer || !map) return;
  if (visible) {
    if (!map.hasLayer(plan.overlayLayer)) plan.overlayLayer.addTo(map);
  } else {
    if (map.hasLayer(plan.overlayLayer)) map.removeLayer(plan.overlayLayer);
  }
}

function changeActivePaOpacity(val) {
  var plan = getActivePaPlan();
  if (!plan) return;
  plan.opacity = parseInt(val, 10) / 100.0;
  if (plan.overlayLayer && plan.overlayLayer.setOpacity) {
    plan.overlayLayer.setOpacity(plan.opacity);
  }
}

function removeAllPaMapOverlays() {
  paPlansList.forEach(plan => {
    if (plan.overlayLayer && map) map.removeLayer(plan.overlayLayer);
  });
  paPlansList = [];
  activePaPlanId = null;
  if (paCalMapMarkersLayer) paCalMapMarkersLayer.clearLayers();
  refreshPaPlanSelectorDropdown();
  selectActivePaPlan(null);
}

/* ==========================================================================
   4. QUICK PA .TIFF / .PDF VS. SURVEY LINE TOLERANCE AUDIT
   ========================================================================== */

function comparePaLineWithSurvey() {
  var paBgStr = document.getElementById('paCheckBgInput').value.trim();
  var paDist = parseFloat(document.getElementById('paCheckDistInput').value);
  var out = document.getElementById('paCheckDiffResult');
  if (!out) return;

  if (selectedLegIndex === null || !legs[selectedLegIndex]) {
    out.innerHTML = '<span style="color:#ffea00;">Click any line on the map first to compare against PA values.</span>';
    return;
  }

  var leg = legs[selectedLegIndex];
  var survBg = (leg.deg + leg.min / 60 + leg.sec / 3600) % 360;
  var survDist = leg.dist;

  var paBg = parseEqcBearingToDec(paBgStr);
  if (isNaN(paBg) || isNaN(paDist)) {
    out.innerHTML = `Selected Line <b>${leg.from}→${leg.to}</b>: Survey = <b>${formatDecToDms(survBg)}</b>, <b>${survDist.toFixed(3)} m</b>`;
    return;
  }

  var dBgSec = ((survBg - paBg + 540) % 360 - 180) * 3600;
  var dDistMm = (survDist - paDist) * 1000;
  var withinTol = Math.abs(dBgSec) <= 30 && Math.abs(dDistMm) <= 25;

  out.innerHTML =
    `Line <b>${leg.from}→${leg.to}</b> | Survey: <b>${formatDecToDms(survBg)}</b> / <b>${survDist.toFixed(3)}m</b><br>` +
    `Diff vs PA: <b style="color:${withinTol ? '#25d366' : '#ff5566'};">` +
    `${dBgSec >= 0 ? '+' : ''}${dBgSec.toFixed(1)}" | ${dDistMm >= 0 ? '+' : ''}${dDistMm.toFixed(1)} mm</b> ` +
    `${withinTol ? '✅ Within PA Tolerance' : '⚠️ Exceeds Tolerance'}`;
}

/* ==========================================================================
   MANUAL GCP COORDINATE INPUT SUPPORT (CASSINI E/N OR WGS84 LAT/LONG)
   ========================================================================== */

window.onPaGcpCoordTypeChange = function () {
  const mode = document.getElementById('paGcpCoordType')?.value || 'cassini';
  const e1 = document.getElementById('paGcp1East');
  const n1 = document.getElementById('paGcp1North');
  const e2 = document.getElementById('paGcp2East');
  const n2 = document.getElementById('paGcp2North');

  if (mode === 'wgs84') {
    if (e1) { e1.placeholder = 'Lat 1 (°N)'; e1.step = '0.000001'; }
    if (n1) { n1.placeholder = 'Long 1 (°E)'; n1.step = '0.000001'; }
    if (e2) { e2.placeholder = 'Lat 2 (°N)'; e2.step = '0.000001'; }
    if (n2) { n2.placeholder = 'Long 2 (°E)'; n2.step = '0.000001'; }
  } else {
    if (e1) { e1.placeholder = 'Easting 1 (X)'; e1.step = '0.001'; }
    if (n1) { n1.placeholder = 'Northing 1 (Y)'; n1.step = '0.001'; }
    if (e2) { e2.placeholder = 'Easting 2 (X)'; e2.step = '0.001'; }
    if (n2) { n2.placeholder = 'Northing 2 (Y)'; n2.step = '0.001'; }
  }
};

window.applyManualGcpCoordinates = function () {
  const mode = document.getElementById('paGcpCoordType')?.value || 'cassini';
  const v1a = parseFloat(document.getElementById('paGcp1East')?.value);
  const v1b = parseFloat(document.getElementById('paGcp1North')?.value);
  const v2a = parseFloat(document.getElementById('paGcp2East')?.value);
  const v2b = parseFloat(document.getElementById('paGcp2North')?.value);
  const statusEl = document.getElementById('paTiffStatus');

  if (!Number.isFinite(v1a) || !Number.isFinite(v1b) || !Number.isFinite(v2a) || !Number.isFinite(v2b)) {
    if (statusEl) {
      statusEl.innerHTML = mode === 'wgs84'
        ? '<span style="color:#ff5566;">⚠️ Enter valid Latitude (°N) &amp; Longitude (°E) for Pin 1 and Pin 2.</span>'
        : '<span style="color:#ff5566;">⚠️ Enter valid Cassini Easting (X) &amp; Northing (Y) for Pin 1 and Pin 2.</span>';
    }
    return;
  }

  let ll1 = null;
  let ll2 = null;
  const crsKey = document.getElementById('crsSelect')?.value || 'johor_gdm2000';

  if (mode === 'wgs84') {
    if (Math.abs(v1a) > 90 || Math.abs(v2a) > 90 || Math.abs(v1b) > 180 || Math.abs(v2b) > 180) {
      if (statusEl) statusEl.innerHTML = '<span style="color:#ff5566;">⚠️ Invalid Lat/Long range (Lat must be ±90°, Long ±180°).</span>';
      return;
    }
    ll1 = { lat: v1a, lng: v1b };
    ll2 = { lat: v2a, lng: v2b };
  } else {
    if (typeof cassiniToLatLng !== 'function') {
      if (statusEl) statusEl.textContent = '⚠️ CRS converter (js/crs.js) not loaded.';
      return;
    }
    ll1 = cassiniToLatLng(v1a, v1b, crsKey);
    ll2 = cassiniToLatLng(v2a, v2b, crsKey);
  }

  if (!ll1 || !ll2) {
    if (statusEl) statusEl.textContent = '⚠️ Could not convert GCP coordinates.';
    return;
  }

  const plan = (typeof getActivePaPlan === 'function')
    ? getActivePaPlan()
    : (window.paPlans && window.activePaPlanId ? window.paPlans[window.activePaPlanId] : null);

  if (!plan || !plan.imgPts || plan.imgPts.length < 2) {
    if (statusEl) {
      statusEl.innerHTML = '<span style="color:#ffea00;">📍 First click <b>Snap PA to Map</b> and pick Pin 1 &amp; Pin 2 on the PA image, then click <b>Apply GCPs</b>.</span>';
    }
    return;
  }

  plan.mapPts = [
    L.latLng(ll1.lat, ll1.lng),
    L.latLng(ll2.lat, ll2.lng)
  ];

  if (typeof updatePaPlanOverlayTransform === 'function') {
    updatePaPlanOverlayTransform(plan);
  } else if (typeof renderAllPaOverlays === 'function') {
    renderAllPaOverlays();
  }

  if (window.map && typeof map.fitBounds === 'function') {
    map.fitBounds(L.latLngBounds(plan.mapPts).pad(0.35));
  }

  if (statusEl) {
    const label = mode === 'wgs84' ? 'WGS84 Lat/Long' : `Cassini (${crsKey})`;
    statusEl.innerHTML = `<span style="color:#00f2ff;">✅ PA snapped via manual ${label} GCPs.</span>`;
  }
};
