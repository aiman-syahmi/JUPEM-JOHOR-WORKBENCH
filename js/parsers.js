/**
 * js/parsers.js — High-Speed 16-ASCII (.ZIP), .FBK, .TPS, .COR/.COO, .LOT/.BDY & Star*Net Parsers
 * Segregates Base NDCDB Block (.DAT) into blockState while keeping 16-ASCII survey data in points[]/legs[].
 * Filters out mixed-job ZIP leftovers and unreferenced orphan .COR/.PTS stations.
 * Copyright © CPDG Johor
 */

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
  for (var idx = 0; idx < lines.length; idx++) {
    var line = lines[idx];
    if (!is16AsciiFbkLine(line)) continue;
    var jobPrefix = line.substring(0, 10).trim();
    var jobNo = line.substring(10, 30).trim();
    if (jobPrefix && jobNo && !activeJobNumber) activeJobNumber = jobPrefix + jobNo;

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
  }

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

  if (mode === 'eqc_traverse') return fullSet.filter(r => r.layer === 'traverse');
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

/* KPUP Bil. 6/2009 .TPS Block Parser (T = Traverse, L = Lot, K = Control in Easting, Northing) */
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
          var toks = row.split(',');
          for (var t = 0; t < toks.length; t++) {
            var id = toks[t].trim();
            if (id) nodes.push(id);
          }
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
      var nodesL = [];
      i++;
      while (i < lines.length && lines[i].trim().toUpperCase() !== 'END') {
        var rowL = lines[i].trim();
        if (rowL) {
          var toksL = rowL.split(',');
          for (var tl = 0; tl < toksL.length; tl++) {
            var idL = toksL[tl].trim();
            if (idL) nodesL.push(idL);
          }
        }
        i++;
      }
      if (nodesL.length >= 3) {
        if (nodesL[0] !== nodesL[nodesL.length - 1]) nodesL.push(nodesL[0]);
        lots.push({
          label: `LOT ${lotNo}`,
          lotNo: lotNo,
          upi: upi,
          officialArea: (!isNaN(officialArea) && officialArea > 0) ? officialArea : null,
          nodes: nodesL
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

/* Parse .COR / .COO (Column 1 = Easting X, Column 2 = Northing Y) */
function parseCorOrCooText(text, sourceTag) {
  var lines = text.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (!line || line.length < 70) continue;
    var stnId = line.substring(30, 40).trim();
    var markType = line.substring(40, 60).trim();
    var easting = parseFloat(line.substring(60, 72).trim());
    var northing = parseFloat(line.substring(72, 84).trim());
    var isFixed = line.includes('!');
    if (stnId && !isNaN(easting) && !isNaN(northing)) {
      if (!adjustedCoordsMap[stnId] || sourceTag === 'COR') {
        adjustedCoordsMap[stnId] = { e: easting, n: northing, markType: markType || 'BKL', isFixed: isFixed, source: sourceTag };
      }
    }
  }
}

/* Parse Star*Net .PTS output (PointID  Easting  Northing) */
function parseStarNetPtsText(text) {
  var lines = text.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var parts = lines[i].trim().split(/\s+/);
    if (parts.length >= 3) {
      var stnId = parts[0];
      var easting = parseFloat(parts[1]);
      var northing = parseFloat(parts[2]);
      if (stnId && !isNaN(easting) && !isNaN(northing)) {
        adjustedCoordsMap[stnId] = {
          e: easting, n: northing,
          markType: (adjustedCoordsMap[stnId] && adjustedCoordsMap[stnId].markType) || '',
          isFixed: (adjustedCoordsMap[stnId] && adjustedCoordsMap[stnId].isFixed) || false,
          source: 'PTS'
        };
      }
    }
  }
}

/* Parse Star*Net .SUM Statistical Summary */
function parseStarNetSumText(text) {
  var stnMatch = text.match(/Number of Stations\s*=\s*(\d+)/i);
  var obsMatch = text.match(/Number of Observations\s*=\s*(\d+)/i);
  var redMatch = text.match(/Number of Redundant Obs\s*=\s*(\d+)/i);
  var errMatch = text.match(/Total\s+\d+\s+[\d.]+\s+([\d.]+)/i);
  if (stnMatch || obsMatch) {
    snSummaryInfo = {
      stations: stnMatch ? parseInt(stnMatch[1], 10) : 0,
      observations: obsMatch ? parseInt(obsMatch[1], 10) : 0,
      redundant: redMatch ? parseInt(redMatch[1], 10) : 0,
      errorFactor: errMatch ? parseFloat(errMatch[1]) : null
    };
  }
}

/* Parse .LOT file (UPI  CentroidE  CentroidN  Area  Unit) */
function parseLotFileText(text) {
  var lines = text.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var parts = lines[i].trim().split(/\s+/);
    if (parts.length >= 4) {
      var upi = parts[0];
      var cE = parseFloat(parts[1]);
      var cN = parseFloat(parts[2]);
      var area = parseFloat(parts[3]);
      if (upi && !isNaN(area)) {
        lotMetaMap[upi] = { area: area, centroidE: cE, centroidN: cN };
      }
    }
  }
}

/* Parse .BDY file into Lot Polygons if .TPS is absent (Easting first, Northing second) */
function parseBdyFileText(text) {
  var byUpi = {};
  var lines = text.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (!line || line.length < 115) continue;
    var upi = line.substring(0, 16).trim();
    var m1 = line.substring(16, 29).trim();
    var s1 = line.substring(29, 39).trim();
    var e1 = parseFloat(line.substring(39, 51).trim());
    var n1 = parseFloat(line.substring(51, 63).trim());
    var m2 = line.substring(86, 99).trim();
    var s2 = line.substring(99, 109).trim();
    var e2 = parseFloat(line.substring(109, 121).trim());
    var n2 = parseFloat(line.substring(121, 133).trim());
    if (upi && s1 && s2) {
      if (!byUpi[upi]) byUpi[upi] = [];
      byUpi[upi].push({ s1: s1, s2: s2, m1: m1, m2: m2, e1: e1, n1: n1, e2: e2, n2: n2 });
    }
  }

  var bdyLots = [];
  Object.keys(byUpi).forEach(upi => {
    var segs = byUpi[upi];
    if (segs.length < 3) return;
    var chain = [segs[0].s1, segs[0].s2];
    var inChain = new Set(chain);
    for (var i = 1; i < segs.length; i++) {
      var last = chain[chain.length - 1];
      var nextSeg = segs.find(sg => sg.s1 === last && (sg.s2 === chain[0] || !inChain.has(sg.s2)));
      if (nextSeg) {
        chain.push(nextSeg.s2);
        inChain.add(nextSeg.s2);
      }
    }
    if (chain[0] !== chain[chain.length - 1]) chain.push(chain[0]);
    var lotShort = upi.slice(-5).replace(/^0+/, '') || upi;
    var formattedUpi = upi.length >= 10 ? `${upi.slice(0,2)}/${upi.slice(2,4)}/${upi.slice(4,6)}/${upi.slice(6,9)}` : upi;
    var meta = lotMetaMap[upi];
    bdyLots.push({
      label: `LOT ${lotShort}`,
      lotNo: lotShort,
      upi: formattedUpi,
      officialArea: meta ? meta.area : null,
      nodes: chain
    });
  });
  return bdyLots;
}

/* ==========================================================================
   LIVE PROGRESS MODAL & UI YIELD HELPERS
   ========================================================================== */

function updateImportProgressModal(show, stageTitle, processed, total, subDetail) {
  var modal = document.getElementById('importProgressOverlay');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'importProgressOverlay';
    modal.style.cssText =
      'position:fixed; inset:0; background:rgba(8,10,16,0.78); z-index:9999; ' +
      'display:flex; align-items:center; justify-content:center; backdrop-filter:blur(4px);';
    modal.innerHTML =
      '<div style="background:#141824; border:1px solid #00f2ff; border-radius:8px; padding:18px 22px; width:360px; max-width:90vw; box-shadow:0 12px 36px rgba(0,0,0,0.75); font-family:sans-serif; color:#fff;">' +
      '  <div id="impProgTitle" style="font-weight:800; font-size:13px; color:#00f2ff; margin-bottom:8px;">⏳ Processing Survey Data...</div>' +
      '  <div style="background:#0a0c12; border:1px solid #262b3d; border-radius:4px; height:12px; overflow:hidden; margin-bottom:8px;">' +
      '    <div id="impProgBar" style="height:100%; width:0%; background:linear-gradient(90deg,#0284c7,#00f2ff); transition:width 0.08s;"></div>' +
      '  </div>' +
      '  <div style="display:flex; justify-content:space-between; font-size:11.5px; color:#e2e8f0; margin-bottom:4px;">' +
      '    <span id="impProgCounts">Read: 0 / 0</span>' +
      '    <span id="impProgRemain" style="color:#ffea00;">Remaining: 0</span>' +
      '  </div>' +
      '  <div id="impProgDetail" style="font-size:10.5px; color:#94a3b8;">Preparing...</div>' +
      '</div>';
    document.body.appendChild(modal);
  }

  if (!show) {
    modal.style.display = 'none';
    return;
  }

  modal.style.display = 'flex';
  var pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
  var rem = Math.max(0, total - processed);
  document.getElementById('impProgTitle').innerText = stageTitle || '⏳ Processing...';
  document.getElementById('impProgBar').style.width = pct + '%';
  document.getElementById('impProgCounts').innerText = `Read: ${processed.toLocaleString()} / ${total.toLocaleString()} (${pct}%)`;
  document.getElementById('impProgRemain').innerText = `Remaining: ${rem.toLocaleString()}`;
  document.getElementById('impProgDetail').innerText = subDetail || '';
}

function yieldToUiFrame() {
  return new Promise(function(resolve) { setTimeout(resolve, 16); });
}

/* ==========================================================================
   DRAG & DROP + MULTI-FILE / 16-ASCII .ZIP UNPACKER
   ========================================================================== */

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
  // If user drops a standalone Star*Net block .DAT file directly, route to segregated blockState
  if (fileList.length === 1 && fileList[0].name.toLowerCase().endsWith('.dat')) {
    loadStarNetBlockFile(fileList[0]);
    return;
  }

  updateImportProgressModal(true, '📦 Unpacking 16-ASCII Package...', 0, fileList.length, `Reading ${fileList[0].name}...`);

  var unpackPromises = fileList.map(file => {
    var ext = file.name.split('.').pop().toUpperCase();
    if (ext === 'ZIP') {
      if (typeof JSZip === 'undefined') {
        updateImportProgressModal(false);
        showToast("JSZip library not loaded—cannot extract .ZIP offline.", "error");
        return Promise.resolve([]);
      }
      return file.arrayBuffer().then(buf => JSZip.loadAsync(buf)).then(zip => {
        var entryPromises = [];
        zip.forEach((relPath, zipEntry) => {
          if (zipEntry.dir) return;
          var baseName = relPath.split('/').pop();
          var entryExt = baseName.split('.').pop().toUpperCase();
          var allowedExts = ['FBK', 'TPS', 'COR', 'COO', 'LOT', 'BDY', 'PO', 'DAT', 'PTS', 'SUM', 'TXT', 'CSV'];
          if (allowedExts.includes(entryExt)) {
            entryPromises.push(
              zipEntry.async('string').then(txt => ({ name: baseName, path: relPath, ext: entryExt, text: txt }))
            );
          }
        });
        return Promise.all(entryPromises);
      });
    } else {
      return new Promise((resolve, reject) => {
        var reader = new FileReader();
        reader.onload = e => resolve([{ name: file.name, path: file.name, ext: ext, text: e.target.result }]);
        reader.onerror = () => reject(file.name);
        reader.readAsText(file);
      });
    }
  });

  Promise.all(unpackPromises).then(nested => {
    var allEntries = nested.flat().filter(e => e && e.text && e.text.trim());
    if (allEntries.length === 0) {
      updateImportProgressModal(false);
      showToast("No supported survey files found in upload.", "warning");
      return;
    }

    // Filter out foreign job files if a ZIP contains mixed job prefixes (e.g. PUJ24_2023 + leftover PUJ304_2021)
    var primaryFbk = allEntries.find(e => e.ext === 'FBK');
    if (primaryFbk) {
      var primaryPrefix = primaryFbk.name.replace(/\.fbk$/i, '').toUpperCase();
      allEntries = allEntries.filter(e => {
        var stem = e.name.replace(/\.[^.]+$/, '').toUpperCase();
        return stem === primaryPrefix || e.ext === 'EDM';
      });
    }

    var clearToggle = document.getElementById('clearBeforeImportToggle');
    if (clearToggle && clearToggle.checked) {
      resetJobState();
    }

    var hasFbk = allEntries.some(e => e.ext === 'FBK');
    var obsChunks = [];
    var bdyLotsCollected = [];

    allEntries.forEach(entry => {
      if (entry.ext === 'COR') {
        parseCorOrCooText(entry.text, 'COR');
      } else if (entry.ext === 'COO') {
        parseCorOrCooText(entry.text, 'COO');
      } else if (entry.ext === 'PTS') {
        parseStarNetPtsText(entry.text);
      } else if (entry.ext === 'SUM') {
        parseStarNetSumText(entry.text);
      } else if (entry.ext === 'LOT') {
        parseLotFileText(entry.text);
      } else if (entry.ext === 'BDY') {
        bdyLotsCollected = bdyLotsCollected.concat(parseBdyFileText(entry.text));
      } else if (entry.ext === 'DAT' && hasFbk) {
        // Skip Star*Net .DAT when 16ASCII .FBK is already present
      } else {
        obsChunks.push(entry);
      }
    });

    obsChunks.sort((a, b) => {
      if (a.ext === 'TPS' && b.ext !== 'TPS') return 1;
      if (a.ext !== 'TPS' && b.ext === 'TPS') return -1;
      return a.name.localeCompare(b.name);
    });

    var combinedText = obsChunks.map(c => c.text.trim()).join("\n\n");
    var pasteArea = document.getElementById('importPasteArea');
    if (combinedText.length <= 120000) {
      if (clearToggle && clearToggle.checked) {
        pasteArea.value = combinedText;
      } else {
        pasteArea.value = (pasteArea.value && pasteArea.value.trim())
          ? (pasteArea.value.trim() + "\n\n" + combinedText)
          : combinedText;
      }
    } else if (pasteArea) {
      pasteArea.value = `[Large eKadaster Package Loaded in Memory: ${(combinedText.length / 1024).toFixed(1)} KB]`;
    }

    parseAndImportData(true, bdyLotsCollected, combinedText);
  }).catch(err => {
    updateImportProgressModal(false);
    console.error("Archive/file load error:", err);
    var msg = (err && err.message) ? err.message : String(err);
    showToast(`Import error: ${msg}`, "error");
  });
}

/* ==========================================================================
   CORE 16-ASCII OBSERVATION & NETWORK IMPORT PIPELINE
   ========================================================================== */

async function parseAndImportData(preserveAuxState, fallbackBdyLots, directRawText) {
  var rawText = (typeof directRawText === 'string') ? directRawText : document.getElementById('importPasteArea').value;
  var hasAdjCoords = Object.keys(adjustedCoordsMap).length > 0;

  if ((!rawText || !rawText.trim() || rawText.startsWith('[Large ')) && !hasAdjCoords && tpsLots.length === 0) {
    updateImportProgressModal(false);
    showToast("Please choose a file or paste data first!", "warning");
    return;
  }

  var clearBeforeImport = document.getElementById('clearBeforeImportToggle')
    ? document.getElementById('clearBeforeImportToggle').checked : true;

  if (clearBeforeImport && !preserveAuxState) {
    resetJobState();
  } else if (clearBeforeImport && preserveAuxState) {
    points = [];
    legs = [];
    lotPolygons = [];
    datumPoints = [];
    selectedLegIndex = null;
    inspectedStationId = null;
  }

  var lines = (rawText || '').split(/\r?\n/);
  var totalLines = lines.length;
  updateImportProgressModal(true, '📄 Step 1/4: Reading 16-ASCII Lines...', 0, totalLines, 'Scanning file records...');
  await yieldToUiFrame();

  var parsedTps = parseTpsBlocks(lines);
  if (parsedTps.circuits.length > 0) tpsCircuits = parsedTps.circuits;
  if (parsedTps.lots.length > 0) tpsLots = parsedTps.lots;
  if (parsedTps.controls.length > 0) tpsControlPts = parsedTps.controls;

  if (tpsLots.length === 0 && fallbackBdyLots && fallbackBdyLots.length > 0) {
    tpsLots = fallbackBdyLots;
  }

  var bRecords = [];
  var dRecords = [];
  var fixPoints = [];
  var fixIdsSet = new Set();
  var stnMarkTypes = {};
  var isFbkDetected = false;
  for (var lf = 0; lf < Math.min(lines.length, 200); lf++) {
    if (is16AsciiFbkLine(lines[lf])) { isFbkDetected = true; break; }
  }
  if (!isFbkDetected) isFbkDetected = lines.some(l => is16AsciiFbkLine(l));

  var importMode = document.getElementById('fbkImportMode') ? document.getElementById('fbkImportMode').value : 'eqc_full';
  var pad = n => String(n).padStart(2, '0');

  if (isFbkDetected) {
    var fbkRecords = parse16AsciiFbkLines(lines, importMode);
    for (var fi = 0; fi < fbkRecords.length; fi++) {
      var rec = fbkRecords[fi];
      if (rec.atType) stnMarkTypes[rec.atStn] = rec.atType;
      if (rec.toType) stnMarkTypes[rec.toStn] = rec.toType;

      var dms = parseDddMmssString(rec.bgStr);
      bRecords.push({
        from: rec.atStn, to: rec.toStn,
        dmsStr: `${dms.deg}-${pad(dms.min)}-${pad(dms.sec)}`,
        obsCode: rec.code, layer: rec.layer,
        fromType: rec.atType, toType: rec.toType, isFbk: true
      });
      dRecords.push({ from: rec.atStn, to: rec.toStn, dist: rec.dist });
    }
  } else {
    var fallbackCoords = [];
    var seenDatPairs = new Set();
    for (var li = 0; li < totalLines; li++) {
      var trimmed = lines[li].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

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
            if (!fixIdsSet.has(stnId)) {
              fixIdsSet.add(stnId);
              fixPoints.push({ id: stnId, e: easting, n: northing });
            }
          } else {
            fallbackCoords.push({ id: stnId, e: easting, n: northing });
          }
        }
      } else if (code === 'B' && parts.length >= 3) {
        var stnPair = parts[1].split('-');
        if (stnPair.length === 2) {
          var pairKey = stnPair[0] < stnPair[1] ? `${stnPair[0]}<->${stnPair[1]}` : `${stnPair[1]}<->${stnPair[0]}`;
          if (!seenDatPairs.has(pairKey)) {
            seenDatPairs.add(pairKey);
            bRecords.push({ from: stnPair[0], to: stnPair[1], dmsStr: parts[2], obsCode: 'DAT', layer: 'traverse' });
          }
        }
      } else if (code === 'D' && parts.length >= 3) {
        var stnPairD = parts[1].split('-');
        if (stnPairD.length === 2) {
          dRecords.push({ from: stnPairD[0], to: stnPairD[1], dist: parseFloat(parts[2]) });
        }
      }
    }

    if (fixPoints.length === 0 && fallbackCoords.length > 0) {
      fixPoints.push(fallbackCoords[0]);
    }

    if (bRecords.length === 0 && dRecords.length === 0) {
      for (var ci = 0; ci < lines.length; ci++) {
        var partsCsv = lines[ci].trim().split(/[\s,]+/);
        if (partsCsv.length >= 4 && !isNaN(parseFloat(partsCsv[3]))) {
          bRecords.push({ from: partsCsv[0], to: partsCsv[1], dmsStr: partsCsv[2], obsCode: 'CSV', layer: 'traverse' });
          dRecords.push({ from: partsCsv[0], to: partsCsv[1], dist: parseFloat(partsCsv[3]) });
        }
      }
    }
  }

  if (bRecords.length === 0 && fixPoints.length === 0 && tpsControlPts.length === 0 && tpsLots.length === 0 && !hasAdjCoords) {
    updateImportProgressModal(false);
    showToast("No valid survey observations found in file.", "warning");
    return;
  }

  var pointsById = {};
  for (var pi = 0; pi < points.length; pi++) {
    pointsById[points[pi].id] = points[pi];
  }

  if (fixPoints.length > 0) {
    fixPoints.forEach(p => {
      var existing = pointsById[p.id];
      if (existing) {
        existing.e = p.e; existing.n = p.n;
        if (stnMarkTypes[p.id]) existing.markType = stnMarkTypes[p.id];
      } else {
        var newPt = { id: p.id, e: p.e, n: p.n, markType: stnMarkTypes[p.id] || 'BKL' };
        points.push(newPt);
        pointsById[p.id] = newPt;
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
    var initPt = { id: initId, e: baseE, n: baseN, markType: stnMarkTypes[initId] || 'STN' };
    points.push(initPt);
    pointsById[initId] = initPt;
    if (!datumPoints.includes(initId)) datumPoints.push(initId);
    document.getElementById('initialStn').value = initId;
  }

  var dRecMap = {};
  if (!isFbkDetected) {
    for (var di = 0; di < dRecords.length; di++) {
      var dr = dRecords[di];
      var dk = dr.from < dr.to ? `${dr.from}<->${dr.to}` : `${dr.to}<->${dr.from}`;
      if (!dRecMap[dk]) dRecMap[dk] = dr;
    }
  }

  var pairedRecords = [];
  for (var bi = 0; bi < bRecords.length; bi++) {
    var bRec = bRecords[bi];
    var dRec = null;
    if (isFbkDetected && dRecords[bi]) {
      dRec = dRecords[bi];
    } else {
      var bk = bRec.from < bRec.to ? `${bRec.from}<->${bRec.to}` : `${bRec.to}<->${bRec.from}`;
      dRec = dRecMap[bk];
    }
    if (dRec) pairedRecords.push({ bRec: bRec, dRec: dRec });
  }

  updateImportProgressModal(true, '🧭 Step 2/4: Computing Survey Coordinates...', 0, pairedRecords.length, 'Propagating coordinates...');
  await yieldToUiFrame();

  var adjByStn = {};
  for (var pri = 0; pri < pairedRecords.length; pri++) {
    var pr = pairedRecords[pri];
    var u = pr.bRec.from, v = pr.bRec.to;
    if (!adjByStn[u]) adjByStn[u] = [];
    if (!adjByStn[v]) adjByStn[v] = [];
    adjByStn[u].push(pri);
    adjByStn[v].push(pri);
  }

  var existingLegKeys = new Set();
  for (var eli = 0; eli < legs.length; eli++) {
    var el = legs[eli];
    existingLegKeys.add(el.from < el.to ? `${el.from}<->${el.to}` : `${el.to}<->${el.from}`);
  }

  var bfsQueue = points.map(function(p) { return p.id; });
  var qHead = 0;
  var visitedPairs = new Uint8Array(pairedRecords.length);

  while (qHead < bfsQueue.length) {
    var currId = bfsQueue[qHead++];
    var currPt = pointsById[currId];
    var inc = adjByStn[currId];
    if (!currPt || !inc) continue;

    for (var ii = 0; ii < inc.length; ii++) {
      var pairIdx = inc[ii];
      if (visitedPairs[pairIdx]) continue;
      visitedPairs[pairIdx] = 1;

      var bRec = pairedRecords[pairIdx].bRec;
      var dRec = pairedRecords[pairIdx].dRec;
      var edgeKey = bRec.from < bRec.to ? `${bRec.from}<->${bRec.to}` : `${bRec.to}<->${bRec.from}`;
      if (existingLegKeys.has(edgeKey)) continue;

      var dmsParts = bRec.dmsStr.split(/[-°'"]/);
      var deg = parseInt(dmsParts[0] || '0', 10);
      var min = parseInt(dmsParts[1] || '0', 10);
      var sec = parseInt(dmsParts[2] || '0', 10);

      var rad = (deg + (min / 60) + (sec / 3600)) * (Math.PI / 180);
      var dE = dRec.dist * Math.sin(rad);
      var dN = dRec.dist * Math.cos(rad);

      var startPt = pointsById[bRec.from];
      var targetPt = pointsById[bRec.to];

      if (startPt) {
        if (bRec.fromType && !startPt.markType) startPt.markType = bRec.fromType;
        if (!targetPt) {
          targetPt = { id: bRec.to, e: startPt.e + dE, n: startPt.n + dN, markType: bRec.toType || stnMarkTypes[bRec.to] || 'STN' };
          points.push(targetPt);
          pointsById[bRec.to] = targetPt;
          bfsQueue.push(bRec.to);
        } else if (bRec.toType && !targetPt.markType) {
          targetPt.markType = bRec.toType;
        }
      } else if (targetPt) {
        if (bRec.toType && !targetPt.markType) targetPt.markType = bRec.toType;
        startPt = { id: bRec.from, e: targetPt.e - dE, n: targetPt.n - dN, markType: bRec.fromType || stnMarkTypes[bRec.from] || 'STN' };
        points.push(startPt);
        pointsById[bRec.from] = startPt;
        bfsQueue.push(bRec.from);
      }

      if (startPt && targetPt) {
        legs.push({
          from: bRec.from, to: bRec.to, deg: deg, min: min, sec: sec,
          dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
          dist: dRec.dist, obsCode: bRec.obsCode || '', layer: bRec.layer || 'traverse',
          p1: startPt, p2: targetPt
        });
        existingLegKeys.add(edgeKey);
      }
    }
  }

  var remaining = [];
  for (var ri = 0; ri < pairedRecords.length; ri++) {
    if (!visitedPairs[ri]) remaining.push(pairedRecords[ri]);
  }

  if (!isFbkDetected && legs.length > 0) {
    var degMap = {};
    for (var dmi = 0; dmi < legs.length; dmi++) {
      var dl = legs[dmi];
      degMap[dl.from] = (degMap[dl.from] || 0) + 1;
      degMap[dl.to] = (degMap[dl.to] || 0) + 1;
    }
    var datumSet = new Set(datumPoints);
    for (var cli = 0; cli < legs.length; cli++) {
      var l = legs[cli];
      if (degMap[l.from] === 1 || degMap[l.to] === 1) {
        l.layer = 'tie';
        var stoneId = (degMap[l.to] === 1) ? l.to : l.from;
        var piktId = (degMap[l.to] === 1) ? l.from : l.to;
        var stonePt = pointsById[stoneId];
        var piktPt = pointsById[piktId];
        if (stonePt && !stnMarkTypes[stoneId]) stonePt.markType = datumSet.has(stoneId) ? 'BKL' : 'BKB';
        if (piktPt && !stnMarkTypes[piktId]) piktPt.markType = 'Pkt';
      } else {
        l.layer = 'traverse';
        if (l.p1 && !stnMarkTypes[l.p1.id]) l.p1.markType = 'Pkt';
        if (l.p2 && !stnMarkTypes[l.p2.id]) l.p2.markType = 'Pkt';
      }
    }
  }

  if (tpsControlPts.length > 0) {
    var anchor = tpsControlPts[0];
    var existingAnchor = pointsById[anchor.id];
    if (existingAnchor) {
      var shiftE = anchor.e - existingAnchor.e;
      var shiftN = anchor.n - existingAnchor.n;
      for (var si = 0; si < points.length; si++) {
        points[si].e += shiftE;
        points[si].n += shiftN;
      }
    } else {
      tpsControlPts.forEach(kp => {
        if (!pointsById[kp.id]) {
          var newKp = { id: kp.id, e: kp.e, n: kp.n, markType: kp.markType || 'BKL' };
          points.push(newKp);
          pointsById[kp.id] = newKp;
        }
      });
    }
    datumPoints = tpsControlPts.map(kp => kp.id);
    if (document.getElementById('initialStn')) document.getElementById('initialStn').value = anchor.id;
    if (document.getElementById('datumE')) document.getElementById('datumE').value = anchor.e.toFixed(3);
    if (document.getElementById('datumN')) document.getElementById('datumN').value = anchor.n.toFixed(3);
  }

  // Collect stations actually referenced by .FBK legs, .TPS blocks, or datum fixes so orphan .COR/.PTS rows are ignored
  var referencedStns = new Set(datumPoints);
  for (var li2 = 0; li2 < legs.length; li2++) {
    referencedStns.add(legs[li2].from);
    referencedStns.add(legs[li2].to);
  }
  tpsLots.forEach(l => l.nodes.forEach(n => referencedStns.add(n)));
  tpsCircuits.forEach(c => c.nodes.forEach(n => referencedStns.add(n)));
  tpsControlPts.forEach(k => referencedStns.add(k.id));

  var coordSnapSource = '';
  var adjIds = Object.keys(adjustedCoordsMap);
  if (adjIds.length > 0) {
    for (var ai = 0; ai < adjIds.length; ai++) {
      var stnId = adjIds[ai];
      var adj = adjustedCoordsMap[stnId];
      if (!coordSnapSource) coordSnapSource = adj.source;
      var pt = pointsById[stnId];
      if (pt) {
        pt.e = adj.e;
        pt.n = adj.n;
        if (adj.markType && (!pt.markType || pt.markType === 'STN')) pt.markType = adj.markType;
      } else if (referencedStns.size === 0 || referencedStns.has(stnId)) {
        var addedPt = { id: stnId, e: adj.e, n: adj.n, markType: adj.markType || 'BKL' };
        points.push(addedPt);
        pointsById[stnId] = addedPt;
      }
      if (adj.isFixed && pointsById[stnId] && !datumPoints.includes(stnId)) {
        datumPoints.push(stnId);
      }
    }
    if (datumPoints.length > 0) {
      var dPt = pointsById[datumPoints[0]];
      if (dPt) {
        document.getElementById('initialStn').value = dPt.id;
        document.getElementById('datumE').value = dPt.e.toFixed(3);
        document.getElementById('datumN').value = dPt.n.toFixed(3);
      }
    }
  }

  if (tpsCircuits.length > 0) {
    var travEdgeSet = new Set();
    tpsCircuits.forEach(tc => {
      for (var ti = 0; ti < tc.nodes.length - 1; ti++) {
        var u = tc.nodes[ti], v = tc.nodes[ti + 1];
        travEdgeSet.add(u < v ? `${u}<->${v}` : `${v}<->${u}`);
      }
    });
    for (var tli = 0; tli < legs.length; tli++) {
      var tl = legs[tli];
      var tk = tl.from < tl.to ? `${tl.from}<->${tl.to}` : `${tl.to}<->${tl.from}`;
      if (tl.layer !== 'po' && tl.layer !== 'subdiv' && travEdgeSet.has(tk)) {
        tl.layer = 'traverse';
      }
    }
  }

  var detectedLots = autoBuildLotFromSurvey();

  updateImportProgressModal(
    true,
    '📋 Step 3/4: Updating Verification Logs...',
    legs.length,
    legs.length,
    `Indexing ${legs.length.toLocaleString()} lines & ${points.length.toLocaleString()} stations...`
  );
  await yieldToUiFrame();

  var summaryEl = document.getElementById('importSummaryBox');
  if (summaryEl) {
    var lotMsg = '';
    if (detectedLots.length === 1) {
      var l0 = detectedLots[0];
      var upiTag = l0.upi ? ` [${l0.upi}]` : '';
      lotMsg = `<br>🔴 <b>${l0.label}</b>${upiTag}: <b>${l0.nodes.slice(0, -1).join(' ➔ ')}</b>`;
    } else if (detectedLots.length > 1 && detectedLots.length <= 10) {
      var names = detectedLots.map(l => l.label).join(', ');
      lotMsg = `<br>🔴 Detected <b>${detectedLots.length} Lots</b>: <b>${names}</b>`;
    } else if (detectedLots.length > 10) {
      lotMsg = `<br>🔴 Detected <b>${detectedLots.length} Lots</b> (zoom in to inspect individual lot labels)`;
    }
    var badges = [];
    if (tpsLots.length > 0 || tpsControlPts.length > 0) badges.push('.TPS');
    if (coordSnapSource) badges.push(`.${coordSnapSource} Adj`);
    if (snSummaryInfo && snSummaryInfo.errorFactor !== null) badges.push(`LSA EF:${snSummaryInfo.errorFactor.toFixed(3)}`);
    var badgeHtml = badges.length > 0 ? ` <span style="color:#00f2ff;">[${badges.join(' • ')}]</span>` : '';

    summaryEl.innerHTML = `✅ Imported <b>${legs.length}</b> lines &amp; <b>${points.length}</b> stations${badgeHtml}` +
      (remaining.length > 0 ? ` (<span style="color:#ffea00;">${remaining.length} disconnected</span>)` : '.') + lotMsg;
  }

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();

  updateImportProgressModal(
    true,
    '🗺️ Step 4/4: Plotting Map Canvas...',
    points.length,
    points.length,
    `Rendering ${legs.length.toLocaleString()} survey lines & ${points.length.toLocaleString()} stations...`
  );
  await yieldToUiFrame();

  renderMapLayers();
  zoomExtents();

  updateImportProgressModal(false);
  showToast(`Plotted ${legs.length} survey lines across ${points.length} stations (${detectedLots.length} lots).`, "success");
}

/* ==========================================================================
   SEGREGATED STAR*NET NDCDB BLOCK (.DAT) LOADER -> blockState
   ========================================================================== */

function handleBlockDatUpload(e) {
  if (!e || !e.target || !e.target.files || e.target.files.length === 0) return;
  var file = e.target.files[0];
  e.target.value = '';
  loadStarNetBlockFile(file);
}

async function loadStarNetBlockFile(file) {
  if (!file) return;
  updateImportProgressModal(true, '🧱 Loading NDCDB Block .DAT...', 0, 100, `Reading ${file.name}...`);
  await yieldToUiFrame();

  try {
    var text = await file.text();
    var lines = text.split(/\r?\n/);
    var totalLines = lines.length;

    var bRecords = [];
    var dRecords = [];
    var bearingOnly = [];
    var fixPoints = [];
    var fixIdsSet = new Set();
    var stnMarkTypes = {};
    var fallbackCoords = [];
    var seenPairs = new Set();

    for (var li = 0; li < totalLines; li++) {
      if (li > 0 && li % 1500 === 0) {
        updateImportProgressModal(true, '🧱 Parsing Block .DAT...', li, totalLines, `Read ${bRecords.length.toLocaleString()} block bearings`);
        await yieldToUiFrame();
      }
      var trimmed = lines[li].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      var parts = trimmed.split(/\s+/);
      var code = parts[0].toUpperCase();

      if (code === 'C' && parts.length >= 4) {
        var stnId = parts[1];
        var eVal = parseFloat(parts[2]);
        var nVal = parseFloat(parts[3]);
        var isFixed = ((parts[4] || '!') === '!' && (parts[5] || '!') === '!');
        var tagMatch = trimmed.match(/#(FS|ADJ|GNSS)\b/i);
        var cTag = tagMatch ? tagMatch[1].toUpperCase() : 'BKL';

        if (isFinite(eVal) && isFinite(nVal)) {
          stnMarkTypes[stnId] = cTag;
          if (isFixed && !fixIdsSet.has(stnId)) {
            fixIdsSet.add(stnId);
            fixPoints.push({ id: stnId, e: eVal, n: nVal, markType: cTag });
          } else if (!isFixed) {
            fallbackCoords.push({ id: stnId, e: eVal, n: nVal, markType: cTag });
          }
        }
      } else if (code === 'B' && parts.length >= 3) {
        var pair = parts[1].split('-');
        if (pair.length === 2) {
          var key = pair[0] < pair[1] ? `${pair[0]}<->${pair[1]}` : `${pair[1]}<->${pair[0]}`;
          if (!seenPairs.has(key)) {
            seenPairs.add(key);
            bRecords.push({ from: pair[0], to: pair[1], dmsStr: parts[2] });
          }
        }
      } else if (code === 'D' && parts.length >= 3) {
        var pairD = parts[1].split('-');
        if (pairD.length === 2) {
          dRecords.push({ from: pairD[0], to: pairD[1], dist: parseFloat(parts[2]) });
        }
      }
    }

    if (fixPoints.length === 0 && fallbackCoords.length > 0) {
      fixPoints.push(fallbackCoords[0]);
    }

    var dRecMap = {};
    for (var di = 0; di < dRecords.length; di++) {
      var dr = dRecords[di];
      var dk = dr.from < dr.to ? `${dr.from}<->${dr.to}` : `${dr.to}<->${dr.from}`;
      if (!dRecMap[dk]) dRecMap[dk] = dr;
    }

    var paired = [];
    for (var bi = 0; bi < bRecords.length; bi++) {
      var br = bRecords[bi];
      var bk = br.from < br.to ? `${br.from}<->${br.to}` : `${br.to}<->${br.from}`;
      if (dRecMap[bk]) paired.push({ bRec: br, dRec: dRecMap[bk] });
      else bearingOnly.push(br);
    }

    updateImportProgressModal(true, '🧭 Propagating Block Coordinates...', 0, paired.length, 'Running BFS from fixed control points...');
    await yieldToUiFrame();

    var blkPts = [];
    var blkPtsById = {};
    var blkDatum = [];
    var blkLegs = [];

    fixPoints.forEach(function(fp) {
      blkPts.push(fp);
      blkPtsById[fp.id] = fp;
      blkDatum.push(fp.id);
    });

    var adj = {};
    for (var pi = 0; pi < paired.length; pi++) {
      var u = paired[pi].bRec.from, v = paired[pi].bRec.to;
      if (!adj[u]) adj[u] = [];
      if (!adj[v]) adj[v] = [];
      adj[u].push(pi);
      adj[v].push(pi);
    }

    var queue = blkPts.map(function(p) { return p.id; });
    var head = 0;
    var visited = new Uint8Array(paired.length);
    var legKeys = new Set();
    var pad = function(n) { return String(n).padStart(2, '0'); };

    while (head < queue.length) {
      var cid = queue[head++];
      var cpt = blkPtsById[cid];
      var inc = adj[cid];
      if (!cpt || !inc) continue;

      for (var ii = 0; ii < inc.length; ii++) {
        var idx = inc[ii];
        if (visited[idx]) continue;
        visited[idx] = 1;

        var bRec = paired[idx].bRec;
        var dRec = paired[idx].dRec;
        var eKey = bRec.from < bRec.to ? `${bRec.from}<->${bRec.to}` : `${bRec.to}<->${bRec.from}`;
        if (legKeys.has(eKey)) continue;

        var dms = bRec.dmsStr.split(/[-°'"]/);
        var deg = parseInt(dms[0] || '0', 10);
        var min = parseInt(dms[1] || '0', 10);
        var sec = parseInt(dms[2] || '0', 10);
        var rad = (deg + min / 60 + sec / 3600) * (Math.PI / 180);
        var dE = dRec.dist * Math.sin(rad);
        var dN = dRec.dist * Math.cos(rad);

        var p1 = blkPtsById[bRec.from];
        var p2 = blkPtsById[bRec.to];
        if (p1 && !p2) {
          p2 = { id: bRec.to, e: p1.e + dE, n: p1.n + dN, markType: stnMarkTypes[bRec.to] || 'BKL' };
          blkPts.push(p2);
          blkPtsById[bRec.to] = p2;
          queue.push(bRec.to);
        } else if (p2 && !p1) {
          p1 = { id: bRec.from, e: p2.e - dE, n: p2.n - dN, markType: stnMarkTypes[bRec.from] || 'BKL' };
          blkPts.push(p1);
          blkPtsById[bRec.from] = p1;
          queue.push(bRec.from);
        }

        if (p1 && p2) {
          blkLegs.push({
            from: bRec.from, to: bRec.to, deg: deg, min: min, sec: sec,
            dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
            dist: dRec.dist, obsCode: 'NDCDB', layer: 'block'
          });
          legKeys.add(eKey);
        }
      }
    }

    for (var boi = 0; boi < bearingOnly.length; boi++) {
      var bo = bearingOnly[boi];
      var boKey = bo.from < bo.to ? `${bo.from}<->${bo.to}` : `${bo.to}<->${bo.from}`;
      if (legKeys.has(boKey)) continue;
      var pA = blkPtsById[bo.from], pB = blkPtsById[bo.to];
      if (pA && pB) {
        var bDms = bo.dmsStr.split(/[-°'"]/);
        var bd = parseInt(bDms[0] || '0', 10), bm = parseInt(bDms[1] || '0', 10), bs = parseInt(bDms[2] || '0', 10);
        blkLegs.push({
          from: bo.from, to: bo.to, deg: bd, min: bm, sec: bs,
          dmsFormatted: `${bd}-${pad(bm)}-${pad(bs)}`,
          dist: Math.hypot(pB.e - pA.e, pB.n - pA.n), obsCode: 'BG-ONLY', layer: 'block'
        });
        legKeys.add(boKey);
      }
    }

    blockState = {
      fileName: file.name,
      rawDatText: text,
      points: blkPts,
      legs: blkLegs,
      datumPoints: blkDatum,
      pointsById: blkPtsById
    };

    var blockBox = document.getElementById('blockSummaryBox');
    if (blockBox) {
      blockBox.innerHTML =
        `🧱 <b>NDCDB Block:</b> ${file.name}<br>` +
        `📍 <b>Nodes:</b> ${blkPts.length.toLocaleString()} stns (${blkDatum.length} Fixed #FS/#ADJ) | <b>Lines:</b> ${blkLegs.length.toLocaleString()}`;
    }

    updateImportProgressModal(true, '🗺️ Plotting NDCDB Block...', blkPts.length, blkPts.length, 'Rendering block backdrop...');
    await yieldToUiFrame();

    renderMapLayers();
    if (points.length === 0 && blkPts.length > 0 && map) {
      var lls = blkPts.map(function(p) { var g = getWGS84Coords(p.e, p.n); return [g.lat, g.lng]; });
      map.fitBounds(L.latLngBounds(lls), { padding: [50, 50], maxZoom: 18, animate: false });
    }

    updateImportProgressModal(false);
    showToast(`Loaded NDCDB Block ${file.name} (${blkPts.length} nodes, ${blkLegs.length} lines)`, 'success');
  } catch (err) {
    updateImportProgressModal(false);
    console.error('Block DAT Load Error:', err);
    showToast(`Block .DAT Error: ${err.message || err}`, 'error');
  }
}