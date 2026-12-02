/**
 * js/crm_parser.js — Real JUPEM eCRM (.POT / .CRM / GDSMPROJECT / TBC .RES) Importer & Map Plotter
 * Parses JUPEM .POT (WGS84, RSO, Johor Cassini), .CRM job header, ROVER_*.JSON (radians), and .RES baselines.
 * Copyright © CPDG Johor
 */

var crmPlotLayerGroup = null;
var activeCrmAuditData = null;

function ensureCrmMapLayer() {
  if (typeof map === 'undefined' || !map) return null;
  if (!crmPlotLayerGroup) {
    crmPlotLayerGroup = L.layerGroup().addTo(map);
  }
  return crmPlotLayerGroup;
}

function clearCrmPlotLayers() {
  if (crmPlotLayerGroup) {
    crmPlotLayerGroup.clearLayers();
  }
  activeCrmAuditData = null;
}

function handleCrmZipUpload(e) {
  if (!e || !e.target || !e.target.files || e.target.files.length === 0) return;
  var file = e.target.files[0];
  e.target.value = '';
  processCrmPackageFile(file);
}

/* ==========================================================================
   1. EXTRACT & PARSE REAL JUPEM CRM.ZIP PACKAGE
   ========================================================================== */

async function processCrmPackageFile(file) {
  if (!file) return;
  var summaryBox = document.getElementById('importSummaryBox');
  if (summaryBox) summaryBox.innerHTML = `⏳ Reading JUPEM eCRM package <b>${file.name}</b>...`;

  await new Promise(function(r) { setTimeout(r, 20); });

  try {
    var crmData = {
      sourceFile: file.name,
      jobNumber: '',
      surveyorName: '',
      receiverSerial: '',
      obsDate: '',
      stations: {},       // id -> { id, stnIdx, e, n, rsoE, rsoN, h, lat, lng, markDesc, startTime, endTime, role, sessions: [] }
      stnByIdx: {},       // numeric StnId (1, 2) -> monument ID ("J07896_1")
      baselines: [],      // TBC .RES baseline records
      evrscal: null,
      pvmText: ''
    };

    var lowerName = file.name.toLowerCase();

    if (!lowerName.endsWith('.zip')) {
      var singleText = await file.text();
      if (lowerName.endsWith('.pot')) parseJupemPotText(singleText, crmData);
      else if (lowerName.endsWith('.crm')) parseJupemCrmHeaderText(singleText, crmData);
    } else {
      if (typeof JSZip === 'undefined') {
        throw new Error('JSZip library not loaded.');
      }
      var zip = await JSZip.loadAsync(file);
      var entries = Object.keys(zip.files);

      // Pass 1: Read .CRM header, .POT (authoritative monument coords), and POT.JSON first
      for (var i = 0; i < entries.length; i++) {
        var path1 = entries[i];
        var obj1 = zip.files[path1];
        if (!obj1 || obj1.dir) continue;
        var low1 = path1.toLowerCase();

        if (low1.endsWith('.crm')) {
          parseJupemCrmHeaderText(await obj1.async('string'), crmData);
        } else if (low1.endsWith('.pot')) {
          parseJupemPotText(await obj1.async('string'), crmData);
        } else if (low1.endsWith('/pot.json') || low1 === 'pot.json') {
          try {
            var potJson = JSON.parse(await obj1.async('string'));
            if (potJson && Array.isArray(potJson.Val)) {
              potJson.Val.forEach(function(v) {
                if (v.StnId && v.StnSerNo) crmData.stnByIdx[String(v.StnId)] = String(v.StnSerNo).trim();
              });
            }
          } catch (e1) { /* ignore */ }
        }
      }

      // Pass 2: Read GDSMPROJECT/ROVER_*.JSON (radian sessions), .RES baselines, EVRSCAL.JSON, and PVM_*.TXT
      for (var j = 0; j < entries.length; j++) {
        var path2 = entries[j];
        var obj2 = zip.files[path2];
        if (!obj2 || obj2.dir) continue;
        var low2 = path2.toLowerCase();
        var baseName = path2.split('/').pop();

        if (low2.includes('rover_') && low2.endsWith('.json')) {
          try {
            var rJson = JSON.parse(await obj2.async('string'));
            parseGdsmRoverSessionJson(rJson, baseName, crmData);
          } catch (e2) { /* ignore */ }
        } else if (low2.endsWith('.res')) {
          var resText = await obj2.async('string');
          var parsedRes = parseTbcResFileText(resText.slice(0, 8192), baseName);
          if (parsedRes) crmData.baselines.push(parsedRes);
        } else if (low2.includes('evrscal') && low2.endsWith('.json')) {
          try {
            crmData.evrscal = JSON.parse(await obj2.async('string'));
          } catch (e3) { /* ignore */ }
        } else if (low2.includes('pvm_') && low2.endsWith('.txt')) {
          crmData.pvmText = await obj2.async('string');
        }
      }
    }

    // Build synthetic CRM-to-CRM azimuth baseline pair if 2+ CRM monuments exist and .RES didn't link them directly
    var crmStns = Object.values(crmData.stations).filter(function(s) { return s.role === 'CRM'; });
    if (crmStns.length >= 2) {
      var sA = crmStns[0];
      var sB = crmStns[1];
      var dE = sB.e - sA.e;
      var dN = sB.n - sA.n;
      var distM = Math.hypot(dE, dN);
      var azDeg = (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360;
      crmData.crmPairVector = {
        from: sA.id,
        to: sB.id,
        dE: dE,
        dN: dN,
        distM: distM,
        bearingDms: formatCrmDegToDms(azDeg)
      };
    }

    var stnList = Object.values(crmData.stations);
    if (stnList.length === 0) {
      throw new Error('No monument records found in .POT or GDSMPROJECT/ROVER_*.JSON.');
    }

    activeCrmAuditData = crmData;
    renderCrmOnMap(crmData);
    renderCrmAuditSummary(crmData);

    if (typeof showToast === 'function') {
      showToast(`Plotted CRM ${crmData.jobNumber || file.name} (${stnList.length} monuments)`, 'success');
    }
  } catch (err) {
    console.error('CRM Package Error:', err);
    if (summaryBox) summaryBox.innerHTML = `<span style="color:#ff5566;">⚠️ CRM Load Error: ${err.message || err}</span>`;
    if (typeof showToast === 'function') showToast(`CRM Error: ${err.message || err}`, 'error');
  }
}

/* ==========================================================================
   2. JUPEM .CRM, .POT & GDSM ROVER JSON PARSERS
   ========================================================================== */

function parseJupemCrmHeaderText(text, crmData) {
  // Format: "PUJC      55_2025             RINAWATI BINTI MD SALLEH                          850427065200202504042025040901060600 5508R00583          5508R00583          Static GPS Observation                            20250409"
  var line = (text.split(/\r?\n/)[0] || '').trim();
  if (!line) return;

  var mJob = line.match(/^([A-Z]{2,6})\s+(\d+_\d{4})\s+(.+?)\s+(\d{12})/);
  if (mJob) {
    crmData.jobNumber = `${mJob[1]}${mJob[2]}`;
    crmData.surveyorName = mJob[3].trim();
  }
  var mSn = line.match(/\b([0-9A-Z]{8,12})\b/g);
  if (mSn && mSn.length > 0) {
    crmData.receiverSerial = mSn[mSn.length - 1];
  }
  var mDate = line.match(/(\d{8})\s*$/);
  if (mDate) {
    crmData.obsDate = `${mDate[1].slice(0, 4)}-${mDate[1].slice(4, 6)}-${mDate[1].slice(6, 8)}`;
  }
}

function parseJupemPotText(text, crmData) {
  // Fixed-width JUPEM .POT record:
  // Col 0..10: Prefix ("PUJC")
  // Col 10..30: FileNo ("55_2025")
  // Col 30..40: StnIdx ("1", "2")
  // Col 40..54: Start YYYYMMDDHHMMSS
  // Col 54..68: End   YYYYMMDDHHMMSS
  // Col 68..82: WGS84 Longitude (e.g. 102.6746550369)
  // Col 82..96: WGS84 Latitude  (e.g. 2.0518379738)
  // Col 96..112: Ellipsoidal Height (9.084)
  // Col 112..128: RSO Easting (519700.003)
  // Col 128..144: RSO Northing (226986.378)
  // Col 144..160: RSO Height (9.084)
  // Col 160..176: Cassini Easting (-98611.960)
  // Col 176..192: Cassini Northing (1053.663)
  // Col 192..208: Cassini Height (9.084)
  // Col 218..228: Mark Type ("PpBB")
  // Col 228..240: State + Monument ID ("41J07896_1" -> "J07896_1")
  var lines = text.split(/\r?\n/);

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (!line || line.trim().length < 180) continue;

    var prefix = line.substring(0, 10).trim();
    var fileNo = line.substring(10, 30).trim();
    if (!crmData.jobNumber && prefix && fileNo) {
      crmData.jobNumber = `${prefix}${fileNo}`;
    }

    var stnIdx = line.substring(30, 40).trim();
    var startRaw = line.substring(40, 54).trim();
    var endRaw = line.substring(54, 68).trim();

    var lng = parseFloat(line.substring(68, 82).trim());
    var lat = parseFloat(line.substring(82, 96).trim());
    var hEll = parseFloat(line.substring(96, 112).trim());

    var rsoE = parseFloat(line.substring(112, 128).trim());
    var rsoN = parseFloat(line.substring(128, 144).trim());

    var casE = parseFloat(line.substring(160, 176).trim());
    var casN = parseFloat(line.substring(176, 192).trim());
    var casH = parseFloat(line.substring(192, 208).trim());

    var markDesc = line.length >= 228 ? line.substring(218, 228).trim() : 'PpBB';
    var rawMonId = line.length >= 240 ? line.substring(228, 240).trim() : '';
    // Strip leading 2-digit JUPEM state/category prefix (e.g. "41J07896_1" -> "J07896_1")
    var monId = rawMonId.replace(/^\d{2}(?=[A-Z])/i, '') || crmData.stnByIdx[stnIdx] || `CRM_${stnIdx}`;

    if (isFinite(casE) && isFinite(casN) && isFinite(lat) && isFinite(lng)) {
      crmData.stnByIdx[stnIdx] = monId;
      crmData.stations[monId] = {
        id: monId,
        stnIdx: stnIdx,
        e: casE,
        n: casN,
        rsoE: isFinite(rsoE) ? rsoE : null,
        rsoN: isFinite(rsoN) ? rsoN : null,
        h: isFinite(casH) ? casH : (isFinite(hEll) ? hEll : null),
        lat: lat,
        lng: lng,
        markDesc: markDesc || 'PpBB',
        startTime: formatPotTimestamp(startRaw),
        endTime: formatPotTimestamp(endRaw),
        role: 'CRM',
        sessions: []
      };
    }
  }
}

function formatPotTimestamp(ts) {
  if (!ts || ts.length < 14) return ts || '';
  return `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)} ${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}`;
}

function parseGdsmRoverSessionJson(rJson, fileName, crmData) {
  if (!rJson || !rJson.Coord) return;
  var stnIdx = String(rJson.StnId || '');
  var monId = crmData.stnByIdx[stnIdx] || `CRM_${stnIdx}`;

  // GDSM ROVER_*.JSON stores "lam" (Longitude) and "phi" (Latitude) in RADIANS
  var radToDeg = 180 / Math.PI;
  var lngDeg = Number(rJson.Coord.lam) * radToDeg;
  var latDeg = Number(rJson.Coord.phi) * radToDeg;
  var eh = Number(rJson.Coord.eh);

  if (!isFinite(latDeg) || !isFinite(lngDeg)) return;

  // Fallback: if .POT was absent, create station from ROVER JSON coordinates
  if (!crmData.stations[monId]) {
    var cas = (typeof getCrsOrigin === 'function') ? forwardWgs84ToCassini(latDeg, lngDeg) : { e: 0, n: 0 };
    crmData.stations[monId] = {
      id: monId,
      stnIdx: stnIdx,
      e: cas.e,
      n: cas.n,
      rsoE: null,
      rsoN: null,
      h: isFinite(eh) ? eh : null,
      lat: latDeg,
      lng: lngDeg,
      markDesc: 'PpBB',
      startTime: rJson.Beg || '',
      endTime: rJson.End || '',
      role: 'CRM',
      sessions: []
    };
  }

  crmData.stations[monId].sessions.push({
    file: fileName,
    setNum: rJson.SetNum,
    lat: latDeg,
    lng: lngDeg,
    eh: eh,
    beg: rJson.Beg || '',
    end: rJson.End || '',
    isRtk: Boolean(rJson.RTK)
  });
}

function forwardWgs84ToCassini(latDeg, lngDeg) {
  var origin = (typeof getCrsOrigin === 'function')
    ? getCrsOrigin()
    : { lat: 2.0425561000, lng: 103.5610659167, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1 / 298.257222101 };
  var a = origin.a, f = origin.f;
  var e2 = 2 * f - f * f;
  var lat = latDeg * (Math.PI / 180), lng = lngDeg * (Math.PI / 180);
  var lat0 = origin.lat * (Math.PI / 180), lng0 = origin.lng * (Math.PI / 180);
  function mDist(phi) {
    return a * ((1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256) * phi -
                (3 * e2 / 8 + 3 * e2 * e2 / 32 + 45 * e2 * e2 * e2 / 1024) * Math.sin(2 * phi) +
                (15 * e2 * e2 / 256 + 45 * e2 * e2 * e2 / 1024) * Math.sin(4 * phi) -
                (35 * e2 * e2 / 3072) * Math.sin(6 * phi));
  }
  var N = a / Math.sqrt(1 - e2 * Math.sin(lat) * Math.sin(lat));
  var T = Math.tan(lat) * Math.tan(lat);
  var C = (e2 / (1 - e2)) * Math.cos(lat) * Math.cos(lat);
  var A = (lng - lng0) * Math.cos(lat);
  return {
    e: origin.e0 + N * (A - (T * Math.pow(A, 3)) / 6 - (8 - T + 8 * C) * T * Math.pow(A, 5) / 120),
    n: origin.n0 + (mDist(lat) - mDist(lat0)) + N * Math.tan(lat) * ((A * A) / 2 + (5 - T + 6 * C) * Math.pow(A, 4) / 24)
  };
}

function parseTbcResFileText(text, fileName) {
  var fromStn = '', toStn = '', dE = NaN, dN = NaN, rms = null, ratio = null;
  var lines = text.split(/\r?\n/);
  for (var li = 0; li < lines.length; li++) {
    var line = lines[li].trim();
    if (!line) continue;
    var mFrom = line.match(/^From\s+Station\s*:\s*(.+)$/i);
    if (mFrom) fromStn = mFrom[1].trim();
    var mTo = line.match(/^To\s+Station\s*:\s*(.+)$/i);
    if (mTo) toStn = mTo[1].trim();
    var mDe = line.match(/^Delta\s+Easting\s*:\s*([+-]?\d+(?:\.\d+)?)/i);
    if (mDe) dE = parseFloat(mDe[1]);
    var mDn = line.match(/^Delta\s+Northing\s*:\s*([+-]?\d+(?:\.\d+)?)/i);
    if (mDn) dN = parseFloat(mDn[1]);
    var mRms = line.match(/^RMS\s*:\s*(\d+(?:\.\d+)?)/i);
    if (mRms) rms = parseFloat(mRms[1]);
    var mRatio = line.match(/^Ratio\s*:\s*(\d+(?:\.\d+)?)/i);
    if (mRatio) ratio = parseFloat(mRatio[1]);
  }
  if (!fromStn || !toStn) return null;
  return { sessionFile: fileName, from: fromStn, to: toStn, dE: dE, dN: dN, rms: rms, ratio: ratio };
}

function formatCrmDegToDms(degFloat) {
  var d = Math.floor(degFloat);
  var remM = (degFloat - d) * 60;
  var m = Math.floor(remM);
  var s = Math.round((remM - m) * 60);
  if (s === 60) { s = 0; m += 1; }
  if (m === 60) { m = 0; d = (d + 1) % 360; }
  return `${d}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"`;
}

/* ==========================================================================
   3. PLOT CRM MONUMENTS & AZIMUTH PAIR VECTOR ON LEAFLET MAP
   ========================================================================== */

function renderCrmOnMap(crmData) {
  var layerGroup = ensureCrmMapLayer();
  if (!layerGroup || !map) return;
  layerGroup.clearLayers();

  var bounds = L.latLngBounds([]);

  Object.values(crmData.stations).forEach(function(stn) {
    if (isFinite(stn.lat) && isFinite(stn.lng)) {
      stn._latLng = L.latLng(stn.lat, stn.lng);
      bounds.extend(stn._latLng);
    }
  });

  // Draw CRM-to-CRM Azimuth Pair Line (e.g. J07896_1 -> J07896_2)
  if (crmData.crmPairVector) {
    var pv = crmData.crmPairVector;
    var s1 = crmData.stations[pv.from];
    var s2 = crmData.stations[pv.to];
    if (s1 && s2 && s1._latLng && s2._latLng) {
      var polyLine = L.polyline([s1._latLng, s2._latLng], {
        color: '#a855f7',
        weight: 3.5,
        opacity: 0.95
      }).addTo(layerGroup);

      polyLine.bindPopup(
        `<div style="font-family:sans-serif; min-width:220px;">` +
        `<div style="font-weight:800; color:#a855f7; margin-bottom:4px;">🛰️ JUPEM CRM Azimuth Pair</div>` +
        `<div><b>${pv.from} → ${pv.to}</b></div>` +
        `<div>Johor Cassini Bearing: <b>${pv.bearingDms}</b></div>` +
        `<div>Johor Cassini Distance: <b>${pv.distM.toFixed(3)} m</b></div>` +
        `<div>ΔE: <b>${pv.dE >= 0 ? '+' : ''}${pv.dE.toFixed(3)} m</b> | ΔN: <b>${pv.dN >= 0 ? '+' : ''}${pv.dN.toFixed(3)} m</b></div>` +
        `</div>`
      );

      var midLat = (s1._latLng.lat + s2._latLng.lat) / 2;
      var midLng = (s1._latLng.lng + s2._latLng.lng) / 2;
      L.marker([midLat, midLng], {
        icon: L.divIcon({
          className: 'crm-baseline-label',
          html: `<div style="background:rgba(15,18,28,0.9); border:1px solid #a855f7; color:#e9d5ff; padding:2px 6px; border-radius:4px; font-size:10px; font-weight:700; white-space:nowrap; transform:translate(-50%,-50%);">${pv.bearingDms} | ${pv.distM.toFixed(3)}m</div>`,
          iconSize: [0, 0]
        }),
        interactive: false
      }).addTo(layerGroup);
    }
  }

  // Draw CRM Monuments
  Object.values(crmData.stations).forEach(function(stn) {
    if (!stn._latLng) return;
    var color = '#ffea00';

    var sessHtml = (stn.sessions && stn.sessions.length > 0)
      ? `<div style="margin-top:5px; border-top:1px solid #cbd5e1; padding-top:4px; font-size:10.5px;">` +
        `<b>Static Sessions (${stn.sessions.length}):</b><br>` +
        stn.sessions.map(function(ss) {
          return `Set ${ss.setNum}: ${ss.lat.toFixed(7)}°N, ${ss.lng.toFixed(7)}°E (h=${ss.eh.toFixed(3)}m)`;
        }).join('<br>') + `</div>`
      : '';

    L.circleMarker(stn._latLng, {
      radius: 8,
      color: '#090a0e',
      weight: 2,
      fillColor: color,
      fillOpacity: 1
    }).addTo(layerGroup).bindPopup(
      `<div style="font-family:sans-serif; min-width:230px;">` +
      `<div style="font-weight:800; color:#d97706; margin-bottom:4px;">📍 JUPEM CRM: ${stn.id} (${stn.markDesc})</div>` +
      `<div>Johor Cassini X (E): <b>${stn.e.toFixed(3)} m</b></div>` +
      `<div>Johor Cassini Y (N): <b>${stn.n.toFixed(3)} m</b></div>` +
      (stn.rsoE !== null ? `<div>RSO GDM2000: <b>${stn.rsoE.toFixed(3)} E, ${stn.rsoN.toFixed(3)} N</b></div>` : '') +
      `<div>WGS84: <b>${stn.lat.toFixed(7)}°N, ${stn.lng.toFixed(7)}°E</b></div>` +
      `<div>Height: <b>${stn.h !== null ? stn.h.toFixed(3) + ' m' : 'N/A'}</b></div>` +
      sessHtml +
      `</div>`
    );

    L.marker(stn._latLng, {
      icon: L.divIcon({
        className: 'crm-stn-label',
        html: `<div style="margin-left:10px; margin-top:-8px; background:rgba(10,12,18,0.9); border:1px solid ${color}; color:${color}; padding:1px 5px; border-radius:3px; font-size:10.5px; font-weight:800; white-space:nowrap;">CRM ${stn.id}</div>`,
        iconSize: [0, 0]
      }),
      interactive: false
    }).addTo(layerGroup);
  });

  if (bounds.isValid()) {
    map.fitBounds(bounds.pad(0.8), { maxZoom: 18, animate: false });
  }
}

/* ==========================================================================
   4. POPULATE SIDEBAR AUDIT SUMMARY
   ========================================================================== */

function renderCrmAuditSummary(crmData) {
  var summaryBox = document.getElementById('importSummaryBox');
  var cogoSummary = document.getElementById('cogoTraverseSummary');

  var crmStns = Object.values(crmData.stations);
  var pv = crmData.crmPairVector;

  var html =
    `✅ <b>eCRM Loaded:</b> ${crmData.jobNumber || crmData.sourceFile}` +
    (crmData.obsDate ? ` (${crmData.obsDate})` : '') + `<br>` +
    (crmData.surveyorName ? `👷 <b>Surveyor:</b> ${crmData.surveyorName}<br>` : '') +
    `📍 <b>Monuments:</b> ${crmStns.map(function(s) { return `${s.id} (${s.e.toFixed(3)}, ${s.n.toFixed(3)})`; }).join(' | ')}` +
    (pv ? `<br>📐 <b>CRM Baseline:</b> ${pv.from}→${pv.to} | <b>${pv.bearingDms}</b> | <b>${pv.distM.toFixed(3)} m</b>` : '');

  if (summaryBox) summaryBox.innerHTML = html;
  if (cogoSummary) {
    cogoSummary.innerHTML = html +
      (crmData.pvmText ? `<pre style="margin-top:6px; font-size:10px; background:#0b0e17; padding:6px; border-radius:4px; overflow-x:auto; color:#cbd5e1;">${crmData.pvmText}</pre>` : '');
  }
}