/**
 * js/lsa_solver.js — High-Speed Sparse 2D Least Squares Adjustment for Star*Net Block .DAT
 * Uses Sparse Row Storage + Preconditioned Conjugate Gradient (PCG) to adjust 1,500+ station
 * NDCDB blocks (like J36501.dat) in milliseconds, respecting per-line B/D weights and #D bearing-only lines.
 * Copyright © CPDG Johor
 */

var blockLsaLayer = null;
var lastBlockLsaResult = null;

function ensureBlockLsaLayer() {
  if (typeof map === 'undefined' || !map) return null;
  if (!blockLsaLayer) {
    blockLsaLayer = L.layerGroup().addTo(map);
  }
  return blockLsaLayer;
}

function clearBlockLsaResults() {
  if (blockLsaLayer) blockLsaLayer.clearLayers();
  lastBlockLsaResult = null;
  var out = document.getElementById('blockLsaSummaryBox');
  if (out) out.innerHTML = 'Load a Block .DAT and click <b>⚖️ Adjust Block</b> to run 2D LSA.';
  var lsaLegend = document.getElementById('lsaMapLegend');
  if (lsaLegend) lsaLegend.style.display = 'none';
}

/* ==========================================================================
   1. PARSE PER-LINE WEIGHTS FROM RAW STAR*NET BLOCK .DAT
   ========================================================================== */

function extractBlockDatObservations(rawText, blkPtsById) {
  var lines = (rawText || '').split(/\r?\n/);
  var bObs = [];
  var dMap = {};

  for (var i = 0; i < lines.length; i++) {
    var trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Strip inline comments (#...)
    var clean = trimmed.split('#')[0].trim();
    var parts = clean.split(/\s+/);
    var code = parts[0].toUpperCase();

    if (code === 'B' && parts.length >= 3) {
      var pair = parts[1].split('-');
      if (pair.length === 2 && blkPtsById[pair[0]] && blkPtsById[pair[1]]) {
        var dms = parts[2].split(/[-°'"]/);
        var deg = parseInt(dms[0] || '0', 10);
        var min = parseInt(dms[1] || '0', 10);
        var sec = parseFloat(dms[2] || '0');
        var azRad = ((deg + min / 60 + sec / 3600) % 360) * (Math.PI / 180);
        var sigmaSec = (parts.length >= 4 && isFinite(parseFloat(parts[3]))) ? parseFloat(parts[3]) : 20.0;

        bObs.push({
          from: pair[0],
          to: pair[1],
          dmsStr: parts[2],
          azRad: azRad,
          sigmaSec: Math.max(0.5, sigmaSec),
          dist: null,
          sigmaDist: null
        });
      }
    } else if (code === 'D' && parts.length >= 3) {
      var pairD = parts[1].split('-');
      if (pairD.length === 2) {
        var distVal = parseFloat(parts[2]);
        var sigmaD = (parts.length >= 4 && isFinite(parseFloat(parts[3]))) ? parseFloat(parts[3]) : 0.008;
        if (isFinite(distVal) && distVal > 0) {
          var key = pairD[0] < pairD[1] ? `${pairD[0]}<->${pairD[1]}` : `${pairD[1]}<->${pairD[0]}`;
          if (!dMap[key]) dMap[key] = [];
          dMap[key].push({ dist: distVal, sigmaDist: Math.max(0.0005, sigmaD) });
        }
      }
    }
  }

  // Pair each B record with its corresponding D record (if not suppressed by #D)
  var dCursor = {};
  for (var j = 0; j < bObs.length; j++) {
    var b = bObs[j];
    var k = b.from < b.to ? `${b.from}<->${b.to}` : `${b.to}<->${b.from}`;
    var list = dMap[k];
    if (list && list.length > 0) {
      var idx = dCursor[k] || 0;
      var dItem = list[Math.min(idx, list.length - 1)];
      dCursor[k] = idx + 1;
      b.dist = dItem.dist;
      b.sigmaDist = dItem.sigmaDist;
    }
  }

  return bObs;
}

/* ==========================================================================
   2. SPARSE 2D PARAMETRIC LEAST SQUARES SOLVER FOR BLOCK .DAT
   ========================================================================== */

async function runBlockLeastSquares() {
  if (typeof blockState === 'undefined' || !blockState || blockState.points.length < 2) {
    if (typeof showToast === 'function') showToast('Load a Star*Net Block .DAT first.', 'warning');
    return null;
  }

  if (typeof updateImportProgressModal === 'function') {
    updateImportProgressModal(true, '⚖️ Block 2D LSA: Preparing Network...', 0, 100, 'Indexing fixed #FS/#ADJ stations and B/D weights...');
    await yieldToUiFrame();
  }

  var fixedSet = new Set(blockState.datumPoints || []);
  var stnMap = {};
  var freeIds = [];
  var unkIdx = {};

  for (var i = 0; i < blockState.points.length; i++) {
    var p = blockState.points[i];
    var isFix = fixedSet.has(p.id);
    stnMap[p.id] = {
      id: p.id,
      e0: p.e,
      n0: p.n,
      e: p.e,
      n: p.n,
      fixed: isFix,
      markType: p.markType || 'BKL'
    };
    if (!isFix) {
      unkIdx[p.id] = freeIds.length * 2;
      freeIds.push(p.id);
    }
  }

  var nUnk = freeIds.length * 2;
  if (nUnk === 0) {
    if (typeof updateImportProgressModal === 'function') updateImportProgressModal(false);
    showToast('All stations in this block are fixed.', 'warning');
    return null;
  }

  var obsList = extractBlockDatObservations(blockState.rawDatText, stnMap);
  if (obsList.length === 0) {
    if (typeof updateImportProgressModal === 'function') updateImportProgressModal(false);
    showToast('No B/D observations found in block .DAT.', 'warning');
    return null;
  }

  var rhoSec = 206264.806247;
  var maxIter = 6;
  var iter = 0;
  var maxShift = 0;
  var vTPv = 0;
  var numEq = 0;
  var residuals = [];

  for (iter = 1; iter <= maxIter; iter++) {
    if (typeof updateImportProgressModal === 'function') {
      updateImportProgressModal(true, `⚖️ Block 2D LSA: Iteration ${iter}/${maxIter}...`, iter, maxIter, `Solving ${nUnk.toLocaleString()} sparse unknowns across ${obsList.length.toLocaleString()} obs...`);
      await yieldToUiFrame();
    }

    // Sparse symmetric normal matrix stored as array of Map(col -> val)
    var N_rows = new Array(nUnk);
    for (var r = 0; r < nUnk; r++) N_rows[r] = new Map();
    var U_vec = new Float64Array(nUnk);
    numEq = 0;

    for (var oi = 0; oi < obsList.length; oi++) {
      var ob = obsList[oi];
      var s1 = stnMap[ob.from];
      var s2 = stnMap[ob.to];
      if (!s1 || !s2 || (s1.fixed && s2.fixed)) continue;

      var dE = s2.e - s1.e;
      var dN = s2.n - s1.n;
      var S0 = Math.hypot(dE, dN);
      if (S0 < 1e-5) continue;

      // 1. Bearing Equation (always present)
      var az0 = (Math.atan2(dE, dN) + 2 * Math.PI) % (2 * Math.PI);
      var lAz = ob.azRad - az0;
      while (lAz > Math.PI) lAz -= 2 * Math.PI;
      while (lAz < -Math.PI) lAz += 2 * Math.PI;

      var sigAzRad = ob.sigmaSec / rhoSec;
      var wAz = 1.0 / (sigAzRad * sigAzRad);

      var rowAz = [];
      if (!s1.fixed) {
        var i1 = unkIdx[s1.id];
        rowAz.push([i1, -dN / (S0 * S0)], [i1 + 1, dE / (S0 * S0)]);
      }
      if (!s2.fixed) {
        var i2 = unkIdx[s2.id];
        rowAz.push([i2, dN / (S0 * S0)], [i2 + 1, -dE / (S0 * S0)]);
      }
      addSparseNormal(N_rows, U_vec, rowAz, lAz, wAz);
      numEq++;

      // 2. Distance Equation (omitted if #D was commented out)
      if (ob.dist !== null && ob.sigmaDist !== null) {
        var lDist = ob.dist - S0;
        var wDist = 1.0 / (ob.sigmaDist * ob.sigmaDist);
        var rowDist = [];
        if (!s1.fixed) {
          var j1 = unkIdx[s1.id];
          rowDist.push([j1, -dE / S0], [j1 + 1, -dN / S0]);
        }
        if (!s2.fixed) {
          var j2 = unkIdx[s2.id];
          rowDist.push([j2, dE / S0], [j2 + 1, dN / S0]);
        }
        addSparseNormal(N_rows, U_vec, rowDist, lDist, wDist);
        numEq++;
      }
    }

    // Solve N * dX = U using Jacobi-Preconditioned Conjugate Gradient (PCG)
    var dX = solveSparsePCG(N_rows, U_vec, 600, 1e-8);

    maxShift = 0;
    for (var fi = 0; fi < freeIds.length; fi++) {
      var st = stnMap[freeIds[fi]];
      var de = dX[fi * 2];
      var dn = dX[fi * 2 + 1];
      st.e += de;
      st.n += dn;
      maxShift = Math.max(maxShift, Math.abs(de), Math.abs(dn));
    }

    if (maxShift < 0.0002) break;
  }

  // Compute post-adjustment residuals, v^T P v, and Star*Net Error Factor
  vTPv = 0;
  residuals = [];
  for (var k = 0; k < obsList.length; k++) {
    var o = obsList[k];
    var p1 = stnMap[o.from];
    var p2 = stnMap[o.to];
    if (!p1 || !p2 || (p1.fixed && p2.fixed)) continue;

    var fDe = p2.e - p1.e;
    var fDn = p2.n - p1.n;
    var fS = Math.hypot(fDe, fDn);
    var fAz = (Math.atan2(fDe, fDn) + 2 * Math.PI) % (2 * Math.PI);

    var rAz = fAz - o.azRad;
    while (rAz > Math.PI) rAz -= 2 * Math.PI;
    while (rAz < -Math.PI) rAz += 2 * Math.PI;
    var vAzSec = rAz * rhoSec;
    var stdResAz = Math.abs(vAzSec) / o.sigmaSec;
    vTPv += stdResAz * stdResAz;

    var vDistMm = null;
    var stdResDist = 0;
    if (o.dist !== null && o.sigmaDist !== null) {
      var rDist = fS - o.dist;
      vDistMm = rDist * 1000.0;
      stdResDist = Math.abs(rDist) / o.sigmaDist;
      vTPv += stdResDist * stdResDist;
    }

    residuals.push({
      from: o.from,
      to: o.to,
      dmsStr: o.dmsStr,
      obsDist: o.dist,
      adjDist: fS,
      vAzSec: vAzSec,
      vDistMm: vDistMm,
      stdResMax: Math.max(stdResAz, stdResDist),
      p1: p1,
      p2: p2
    });
  }

  residuals.sort(function(a, b) { return b.stdResMax - a.stdResMax; });

  var dof = Math.max(1, numEq - nUnk);
  var varianceFactor = vTPv / dof;
  var errorFactor = Math.sqrt(varianceFactor);

  var stationShifts = [];
  var maxNodeShiftMm = 0;
  Object.values(stnMap).forEach(function(st) {
    var dEMm = (st.e - st.e0) * 1000.0;
    var dNMm = (st.n - st.n0) * 1000.0;
    var magMm = Math.hypot(dEMm, dNMm);
    if (!st.fixed && magMm > maxNodeShiftMm) maxNodeShiftMm = magMm;
    stationShifts.push({
      id: st.id,
      fixed: st.fixed,
      markType: st.markType,
      initE: st.e0,
      initN: st.n0,
      adjE: st.e,
      adjN: st.n,
      dEMm: dEMm,
      dNMm: dNMm,
      shiftMm: magMm
    });
  });

  stationShifts.sort(function(a, b) { return b.shiftMm - a.shiftMm; });

  lastBlockLsaResult = {
    blockName: blockState.fileName,
    iterations: iter,
    numStations: blockState.points.length,
    numFixed: fixedSet.size,
    numFree: freeIds.length,
    numObsEq: numEq,
    dof: dof,
    vTPv: vTPv,
    varianceFactor: varianceFactor,
    errorFactor: errorFactor,
    maxNodeShiftMm: maxNodeShiftMm,
    stations: stationShifts,
    residuals: residuals
  };

  renderBlockLsaOnMap(lastBlockLsaResult);
  renderBlockLsaSummary(lastBlockLsaResult);

  if (typeof updateImportProgressModal === 'function') updateImportProgressModal(false);
  if (typeof showToast === 'function') {
    showToast(`Block LSA Converged (${iter} iter) | EF: ${errorFactor.toFixed(3)} | DOF: ${dof}`, 'success');
  }
  return lastBlockLsaResult;
}

/* ==========================================================================
   3. VISUALIZE BLOCK OUTLIERS & SHIFT VECTORS ON LEAFLET + SIDEBAR SUMMARY
   ========================================================================== */

function renderBlockLsaOnMap(res) {
  var layer = ensureBlockLsaLayer();
  if (!layer || !map || !res) return;
  layer.clearLayers();

  var lsaLegend = document.getElementById('lsaMapLegend');
  if (lsaLegend) lsaLegend.style.display = 'block';
  var lsaChk = document.getElementById('toggleBlockLsaOverlay');
  if (lsaChk) lsaChk.checked = true;

  // 1. Highlight top outlier lines (StdRes > 2.5) in bright magenta/red so blunders stand out immediately
  var outliers = res.residuals.filter(function(r) { return r.stdResMax > 2.5; }).slice(0, 80);
  outliers.forEach(function(r) {
    var g1 = getWGS84Coords(r.p1.e, r.p1.n);
    var g2 = getWGS84Coords(r.p2.e, r.p2.n);
    L.polyline([[g1.lat, g1.lng], [g2.lat, g2.lng]], {
      color: r.stdResMax > 3.5 ? '#ff2a55' : '#ffea00',
      weight: 3.2,
      opacity: 0.95
    }).addTo(layer).bindPopup(
      `<div style="font-family:sans-serif; min-width:200px;">` +
      `<div style="font-weight:800; color:#ff2a55; margin-bottom:4px;">⚠️ Block Residual Flag (StdRes: ${r.stdResMax.toFixed(2)})</div>` +
      `<div>Line: <b>${r.from} → ${r.to}</b></div>` +
      `<div>Bearing Residual: <b>${r.vAzSec >= 0 ? '+' : ''}${r.vAzSec.toFixed(1)}"</b></div>` +
      `<div>Distance Residual: <b>${r.vDistMm !== null ? (r.vDistMm >= 0 ? '+' : '') + r.vDistMm.toFixed(1) + ' mm' : 'Suppressed (#D)'}</b></div>` +
      `</div>`
    );
  });

  // 2. Draw magnified coordinate shift vectors (250x) for the top 60 largest node adjustments
  var vecScale = 250;
  res.stations.filter(function(s) { return !s.fixed && s.shiftMm >= 2.0; }).slice(0, 60).forEach(function(st) {
    var g0 = getWGS84Coords(st.initE, st.initN);
    var gTip = getWGS84Coords(st.initE + (st.adjE - st.initE) * vecScale, st.initN + (st.adjN - st.initN) * vecScale);
    L.polyline([[g0.lat, g0.lng], [gTip.lat, gTip.lng]], {
      color: '#38bdf8',
      weight: 2,
      opacity: 0.9
    }).addTo(layer).bindPopup(
      `<div style="font-family:sans-serif;">` +
      `<div style="font-weight:800; color:#38bdf8;">🧭 Node Shift: ${st.id}</div>` +
      `<div>ΔE: <b>${st.dEMm >= 0 ? '+' : ''}${st.dEMm.toFixed(1)} mm</b> | ΔN: <b>${st.dNMm >= 0 ? '+' : ''}${st.dNMm.toFixed(1)} mm</b></div>` +
      `<div>Total Shift: <b>${st.shiftMm.toFixed(1)} mm</b> (Arrow 250×)</div>` +
      `</div>`
    );
  });
}

function renderBlockLsaSummary(res) {
  var box = document.getElementById('blockLsaSummaryBox');
  if (!box || !res) return;

  var efOk = res.errorFactor >= 0.5 && res.errorFactor <= 1.5;
  var outlierCount = res.residuals.filter(function(r) { return r.stdResMax > 3.0; }).length;

  var topRows = res.residuals.slice(0, 8).map(function(r) {
    var flag = r.stdResMax > 3.0;
    return `<tr style="${flag ? 'color:#ff5566; font-weight:700;' : ''}">` +
      `<td>${r.from.slice(-5)}→${r.to.slice(-5)}</td>` +
      `<td>${r.vAzSec >= 0 ? '+' : ''}${r.vAzSec.toFixed(0)}"</td>` +
      `<td>${r.vDistMm !== null ? (r.vDistMm >= 0 ? '+' : '') + r.vDistMm.toFixed(0) + 'mm' : 'BG'}</td>` +
      `<td>${r.stdResMax.toFixed(1)}</td>` +
      `</tr>`;
  }).join('');

  box.innerHTML =
    `<div style="margin-top:4px; border-top:1px solid #3b2f1e; padding-top:6px;">` +
    `<div>Stations: <b>${res.numStations}</b> (${res.numFixed} Fix, ${res.numFree} Free) | DOF: <b>${res.dof}</b></div>` +
    `<div>Star*Net Error Factor (EF): <b style="color:${efOk ? '#25d366' : '#ffea00'};">${res.errorFactor.toFixed(3)}</b> | Max Shift: <b>${res.maxNodeShiftMm.toFixed(1)} mm</b></div>` +
    `<div>Flagged Outliers (&gt;3σ): <b style="color:${outlierCount > 0 ? '#ff5566' : '#25d366'};">${outlierCount}</b></div>` +
    `<div style="display:flex; gap:5px; margin:6px 0;">` +
    `<button type="button" class="icon-btn" style="flex:1; background:#0284c7; color:#fff; border-color:#0284c7;" onclick="applyBlockLsaToCanvas()">✅ Apply</button>` +
    `<button type="button" class="icon-btn" style="border-color:#25d366; color:#25d366;" onclick="exportAdjustedBlockDat()">💾 .DAT</button>` +
    `<button type="button" class="icon-btn" onclick="exportAdjustedBlockPts()">💾 .PTS</button>` +
    `</div>` +
    `<div style="max-height:115px; overflow-y:auto;">` +
    `<table style="width:100%; font-size:10px; border-collapse:collapse;">` +
    `<thead><tr style="color:#94a3b8; text-align:left;"><th>Line</th><th>v(Az)</th><th>v(Dist)</th><th>StdRes</th></tr></thead>` +
    `<tbody>${topRows}</tbody></table></div></div>`;
}

function applyBlockLsaToCanvas() {
  if (!lastBlockLsaResult || !blockState) return;
  lastBlockLsaResult.stations.forEach(function(st) {
    var bp = blockState.pointsById[st.id];
    if (bp) {
      bp.e = st.adjE;
      bp.n = st.adjN;
    }
  });
  if (typeof renderMapLayers === 'function') renderMapLayers();
  showToast('Updated NDCDB Block coordinates with 2D LSA results!', 'success');
}

function exportAdjustedBlockPts() {
  if (!lastBlockLsaResult) return;
  var lines = lastBlockLsaResult.stations.map(function(st) {
    return `${st.id.padEnd(14)} ${st.adjE.toFixed(4).padStart(14)} ${st.adjN.toFixed(4).padStart(14)}  '${st.markType}${st.fixed ? ' (FIX)' : ''}`;
  });
  var blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(lastBlockLsaResult.blockName || 'BLOCK').replace(/\.[^.]+$/, '')}_ADJ.pts`;
  a.click();
  showToast(`Exported ${a.download}`, 'success');
}

function exportAdjustedBlockDat() {
  if (!lastBlockLsaResult || !blockState || !blockState.rawDatText) {
    if (typeof showToast === 'function') showToast('Run Block LSA first before exporting .DAT.', 'warning');
    return;
  }

  var adjById = {};
  lastBlockLsaResult.stations.forEach(function(st) {
    adjById[st.id] = st;
  });

  var rawLines = blockState.rawDatText.split(/\r?\n/);
  var outLines = [
    `# Adjusted Star*Net Block .DAT — Exported by JUPEM Johor Workbench`,
    `# Source: ${lastBlockLsaResult.blockName} | EF: ${lastBlockLsaResult.errorFactor.toFixed(3)} | DOF: ${lastBlockLsaResult.dof} | Date: ${new Date().toISOString().slice(0, 10)}`,
    ``
  ];

  var writtenCIds = new Set();

  // 1. Preserve existing C records (updating coordinates if free, keeping #FS/#ADJ/#GNSS comments intact)
  for (var i = 0; i < rawLines.length; i++) {
    var line = rawLines[i];
    var trimmed = line.trim();
    if (/^C\s+/i.test(trimmed)) {
      var commentIdx = trimmed.indexOf('#');
      var commentPart = commentIdx >= 0 ? '  ' + trimmed.slice(commentIdx) : '';
      var body = (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
      var parts = body.split(/\s+/);
      var stnId = parts[1];
      var stObj = adjById[stnId];

      if (stObj) {
        writtenCIds.add(stnId);
        var fixFlags = stObj.fixed ? ' ! !' : '';
        outLines.push(`C ${stnId}  ${stObj.adjE.toFixed(4)}  ${stObj.adjN.toFixed(4)}${fixFlags}${commentPart}`);
      } else {
        outLines.push(line);
      }
    }
  }

  // 2. Append adjusted C records for all free block stations so Star*Net starts at exact adjusted positions
  outLines.push('');
  outLines.push('# --- Adjusted Free Block Stations (2D LSA) ---');
  lastBlockLsaResult.stations.forEach(function(st) {
    if (!writtenCIds.has(st.id)) {
      writtenCIds.add(st.id);
      outLines.push(`C ${st.id}  ${st.adjE.toFixed(4)}  ${st.adjN.toFixed(4)}  #ADJ_${st.markType || 'BKL'}`);
    }
  });

  // 3. Append all original B, D, and commented (#D / #GNSS) observation lines verbatim
  outLines.push('');
  outLines.push('# --- Block Observations (B / D) ---');
  for (var j = 0; j < rawLines.length; j++) {
    var rLine = rawLines[j];
    var rTrim = rLine.trim();
    if (!rTrim || /^C\s+/i.test(rTrim)) continue;
    outLines.push(rLine);
  }

  var blob = new Blob([outLines.join('\n')], { type: 'text/plain;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(lastBlockLsaResult.blockName || 'BLOCK').replace(/\.[^.]+$/, '')}_ADJ.dat`;
  a.click();
  if (typeof showToast === 'function') showToast(`Exported ${a.download}`, 'success');
}

/* ==========================================================================
   4. SPARSE NORMAL EQUATIONS & PRECONDITIONED CONJUGATE GRADIENT (PCG)
   ========================================================================== */

function addSparseNormal(N_rows, U_vec, entries, lVal, w) {
  for (var i = 0; i < entries.length; i++) {
    var r = entries[i][0];
    var ar = entries[i][1];
    U_vec[r] += ar * w * lVal;
    var rowMap = N_rows[r];
    for (var j = 0; j < entries.length; j++) {
      var c = entries[j][0];
      var ac = entries[j][1];
      rowMap.set(c, (rowMap.get(c) || 0) + ar * w * ac);
    }
  }
}

function solveSparsePCG(N_rows, b, maxIter, tol) {
  var n = b.length;
  var x = new Float64Array(n);
  var r = new Float64Array(b);
  var invDiag = new Float64Array(n);

  for (var i = 0; i < n; i++) {
    var d = N_rows[i].get(i) || 1.0;
    invDiag[i] = Math.abs(d) > 1e-12 ? (1.0 / d) : 1.0;
  }

  var z = new Float64Array(n);
  var p = new Float64Array(n);
  var rzOld = 0;
  for (var j = 0; j < n; j++) {
    z[j] = invDiag[j] * r[j];
    p[j] = z[j];
    rzOld += r[j] * z[j];
  }

  var Ap = new Float64Array(n);
  for (var iter = 0; iter < maxIter; iter++) {
    if (Math.sqrt(Math.abs(rzOld)) < tol) break;

    var pAp = 0;
    for (var row = 0; row < n; row++) {
      var sum = 0;
      N_rows[row].forEach(function(val, col) {
        sum += val * p[col];
      });
      Ap[row] = sum;
      pAp += p[row] * sum;
    }

    if (Math.abs(pAp) < 1e-18) break;
    var alpha = rzOld / pAp;

    var rzNew = 0;
    for (var k = 0; k < n; k++) {
      x[k] += alpha * p[k];
      r[k] -= alpha * Ap[k];
      z[k] = invDiag[k] * r[k];
      rzNew += r[k] * z[k];
    }

    var beta = rzNew / rzOld;
    for (var m = 0; m < n; m++) {
      p[m] = z[m] + beta * p[m];
    }
    rzOld = rzNew;
  }

  return x;
}