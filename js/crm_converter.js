/**
 * js/crm_converter.js — Namespaced Multi-CRM (.ZIP) to JUPEM 16-ASCII Converter
 * Mounts directly onto the existing #cadMap Leaflet instance (`map`) with zero global collisions.
 * Includes direct handoff into the EQC Workbench (`processMultipleFiles`).
 */

window.CrmConverter = (function () {
  let crmStations = []; // { uid, id, sourceFile, markType, role: 'LOT'|'TIE'|'SKIP', e, n, h, spreadMm, sessions, _latLng }
  let converterLayer = null;

  function ensureLayer() {
    if (!map) return null;
    if (!converterLayer) {
      converterLayer = L.layerGroup().addTo(map);
    }
    return converterLayer;
  }

  function clearLayer() {
    if (converterLayer) {
      converterLayer.clearLayers();
    }
  }

  function setConvStatus(msg) {
    const el = document.getElementById('crmConvStatus');
    if (el) el.innerHTML = msg;
    if (typeof showToast === 'function') {
      const plain = msg.replace(/<[^>]*>/g, '');
      showToast(plain, msg.includes('⚠️') ? 'warning' : 'success');
    }
  }

  /* ==========================================================================
     1. BATCH CRM.ZIP PARSER
     ========================================================================== */
  function handleBatchInput(e) {
    if (e && e.target && e.target.files && e.target.files.length) {
      processFiles(e.target.files);
      e.target.value = '';
    }
  }

  async function processFiles(fileList) {
    setConvStatus(`⏳ Processing ${fileList.length} CRM file(s)...`);
    let addedCount = 0;

    for (const file of fileList) {
      if (!file.name.toLowerCase().endsWith('.zip')) continue;
      try {
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const extracted = await extractStationsFromZip(zip, file.name);
        extracted.stations.forEach((st) => {
          // Each monument extracted from CRM.zip defaults to a Lot Corner (user can toggle any reference stone to TIE)
          st.role = 'LOT';
          crmStations.push(st);
          addedCount++;
        });

        // Auto-populate Fail Kerja (Job No) & Negeri from POT.JSON / filename if empty
        const jobInput = document.getElementById('crmConvJobNo');
        if (jobInput && !jobInput.value.trim() && extracted.jobNo) {
          jobInput.value = extracted.jobNo;
        }
        const stateInput = document.getElementById('crmConvState');
        if (stateInput && extracted.negeriCode) {
          stateInput.value = extracted.negeriCode;
        }
      } catch (err) {
        console.error(err);
        setConvStatus(`⚠️ Error reading ${file.name}: ${err.message}`);
      }
    }

    refreshUI(true);
    setConvStatus(`✅ Loaded <b>${addedCount}</b> monument(s) from ${fileList.length} CRM.zip file(s).`);
  }

  async function extractStationsFromZip(zip, fileName) {
    let potText = '';
    const roverSessions = {}; // stnIdx -> [{ lat, lng }]
    let jobNo = fileName.replace(/_crm\.zip$|\.zip$/i, '').toUpperCase();
    let negeriCode = '';

    for (const path of Object.keys(zip.files)) {
      const entry = zip.files[path];
      if (entry.dir) continue;
      const lower = path.toLowerCase();

      if (lower.endsWith('.pot')) {
        potText = await entry.async('string');
      } else if (lower.endsWith('pot.json')) {
        try {
          const potJson = JSON.parse(await entry.async('string'));
          if (potJson.Hdr) {
            if (potJson.Hdr.FileName && potJson.Hdr.FileNo) {
              jobNo = `${potJson.Hdr.FileName}${potJson.Hdr.FileNo}`.toUpperCase();
            }
            if (potJson.Hdr.NegeriCode) {
              negeriCode = String(potJson.Hdr.NegeriCode).padStart(2, '0');
            }
          }
        } catch (_) {}
      } else if (lower.includes('rover_') && lower.endsWith('.json')) {
        try {
          const rObj = JSON.parse(await entry.async('string'));
          if (rObj.StnId && rObj.Coord && typeof rObj.Coord.lam === 'number') {
            const degLat = rObj.Coord.phi * 180 / Math.PI;
            const degLng = rObj.Coord.lam * 180 / Math.PI;
            if (!roverSessions[rObj.StnId]) roverSessions[rObj.StnId] = [];
            roverSessions[rObj.StnId].push({ lat: degLat, lng: degLng });
          }
        } catch (_) {}
      }
    }

    if (!potText) {
      throw new Error('No .POT coordinate file found inside archive.');
    }

    const found = [];
    const lines = potText.split(/\r?\n/);
    let stnIdx = 0;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      const idMatch = line.match(/\b([A-Z]\d{4,6}_\d+|[A-Z0-9_-]{3,16})\s*$/);
      const nums = line.match(/[-+]?\d+\.\d+/g);

      // JUPEM .POT columns: Lng, Lat, EllipH, RSO_E, RSO_N, Cassini_E, Cassini_N, OrthoH
      if (nums && nums.length >= 7) {
        stnIdx++;
        const cassiniE = parseFloat(nums[5]);
        const cassiniN = parseFloat(nums[6]);
        const height = nums.length >= 8 ? parseFloat(nums[7]) : parseFloat(nums[2]);
        const stnId = idMatch ? idMatch[1] : `${fileName.replace(/\.zip$/i, '')}_${stnIdx}`;

        let spreadMm = null;
        const sessList = roverSessions[stnIdx] || [];
        if (sessList.length >= 2) {
          const lats = sessList.map(s => s.lat * 111132000);
          const lngs = sessList.map(s => s.lng * 111132000 * Math.cos(s.lat * Math.PI / 180));
          const dLatMm = Math.max(...lats) - Math.min(...lats);
          const dLngMm = Math.max(...lngs) - Math.min(...lngs);
          spreadMm = Math.hypot(dLatMm, dLngMm);
        }

        found.push({
          uid: 'crm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          id: stnId,
          sourceFile: fileName,
          markType: 'BKB',
          role: 'LOT',
          e: cassiniE,
          n: cassiniN,
          h: height,
          spreadMm,
          sessions: sessList.length
        });
      }
    }

    if (found.length === 0) {
      throw new Error('Could not parse Cassini coordinates from .POT.');
    }
    return { stations: found, jobNo, negeriCode };
  }

  /* ==========================================================================
     2. STATION QUEUE & MANUAL BKL TIE MANAGEMENT
     ========================================================================== */
  function addTieMark() {
    const id = document.getElementById('crmTieIdInput').value.trim();
    const e = parseFloat(document.getElementById('crmTieEastInput').value);
    const n = parseFloat(document.getElementById('crmTieNorthInput').value);
    const markType = document.getElementById('crmTieMarkType').value;

    if (!id || isNaN(e) || isNaN(n)) {
      setConvStatus('⚠️ Enter valid Tie Mark ID, Cassini Easting, and Northing.');
      return;
    }

    crmStations.unshift({
      uid: 'tie_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      id,
      sourceFile: 'Manual Tie',
      markType,
      role: 'TIE',
      e,
      n,
      h: 0,
      spreadMm: null,
      sessions: 0
    });

    document.getElementById('crmTieIdInput').value = '';
    refreshUI(true);
    setConvStatus(`✅ Added fixed tie mark <b>${id}</b> (${markType}).`);
  }

  function move(index, dir) {
    const target = index + dir;
    if (target < 0 || target >= crmStations.length) return;
    const tmp = crmStations[index];
    crmStations[index] = crmStations[target];
    crmStations[target] = tmp;
    refreshUI(false);
  }

  function remove(index) {
    crmStations.splice(index, 1);
    refreshUI(false);
  }

  function updateField(index, field, value) {
    if (!crmStations[index]) return;
    crmStations[index][field] = value;
    refreshUI(false);
  }

  function clearAll() {
    crmStations = [];
    refreshUI(false);
    setConvStatus('Cleared all CRM converter stations.');
  }

  function autoOrderClockwise() {
    const lotPts = crmStations.filter(s => s.role === 'LOT');
    if (lotPts.length < 3) {
      setConvStatus('⚠️ Need at least 3 Lot Corners to sort clockwise.');
      return;
    }
    const cx = lotPts.reduce((sum, p) => sum + p.e, 0) / lotPts.length;
    const cy = lotPts.reduce((sum, p) => sum + p.n, 0) / lotPts.length;

    lotPts.sort((a, b) => {
      const azA = (Math.atan2(a.e - cx, a.n - cy) + 2 * Math.PI) % (2 * Math.PI);
      const azB = (Math.atan2(b.e - cx, b.n - cy) + 2 * Math.PI) % (2 * Math.PI);
      return azA - azB;
    });

    const tiePts = crmStations.filter(s => s.role === 'TIE');
    const skipPts = crmStations.filter(s => s.role === 'SKIP');
    crmStations = [...tiePts, ...lotPts, ...skipPts];
    refreshUI(false);
    setConvStatus('↻ Sorted Tie Marks first and Lot Corners clockwise.');
  }

  /* ==========================================================================
     3. GEOMETRY & #cadMap RENDERING
     ========================================================================== */
  function inverseGrid(p1, p2) {
    const dE = p2.e - p1.e;
    const dN = p2.n - p1.n;
    const dist = Math.hypot(dE, dN);
    const azDeg = (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360;

    let d = Math.floor(azDeg);
    const remM = (azDeg - d) * 60;
    let m = Math.floor(remM);
    let s = Math.round((remM - m) * 60);
    if (s === 60) { s = 0; m += 1; }
    if (m === 60) { m = 0; d = (d + 1) % 360; }

    return {
      dist,
      dddmmss: `${d}.${String(m).padStart(2, '0')}${String(s).padStart(2, '0')}`,
      starNetDms: `${d}-${String(m).padStart(2, '0')}-${String(s).padStart(2, '0')}`,
      dmsText: `${d}° ${String(m).padStart(2, '0')}' ${String(s).padStart(2, '0')}"`
    };
  }

  function calcShoelaceArea(pts) {
    if (!pts || pts.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i];
      const p2 = pts[(i + 1) % pts.length];
      sum += (p1.e * p2.n) - (p2.e * p1.n);
    }
    return Math.abs(sum) / 2;
  }

  function drawLineOnLayer(layer, p1, p2, color, dashArray, labelType) {
    const inv = inverseGrid(p1, p2);
    L.polyline([p1._latLng, p2._latLng], {
      color,
      weight: 2.4,
      dashArray
    }).addTo(layer).bindPopup(
      `<div style="font-family:sans-serif;">` +
      `<b>${labelType}</b><br>` +
      `${p1.id} → ${p2.id}<br>` +
      `Bearing: <b>${inv.dmsText}</b><br>` +
      `Distance: <b>${inv.dist.toFixed(3)} m</b>` +
      `</div>`
    );
  }

  function renderOnCadMap(fitZoom) {
    const layer = ensureLayer();
    if (!layer || !map) return;
    layer.clearLayers();

    const activePts = crmStations.filter(s => s.role !== 'SKIP');
    const tiePts = activePts.filter(s => s.role === 'TIE');
    const lotPts = activePts.filter(s => s.role === 'LOT');
    const bounds = L.latLngBounds([]);

    activePts.forEach(st => {
      // Uses Workbench's global getWGS84Coords(E, N) from js/crs.js
      const wgs = (typeof getWGS84Coords === 'function')
        ? getWGS84Coords(st.e, st.n)
        : { lat: 1.85, lng: 103.55 };
      st._latLng = L.latLng(wgs.lat, wgs.lng);
      bounds.extend(st._latLng);
    });

    // 1. Tie / Datum Vectors (Code 11/12/14)
    if (tiePts.length >= 2) {
      for (let i = 0; i < tiePts.length - 1; i++) {
        drawLineOnLayer(layer, tiePts[i], tiePts[i + 1], '#38bdf8', '6, 6', 'Code 11/12 Tie');
      }
    }
    if (tiePts.length >= 1 && lotPts.length >= 1) {
      drawLineOnLayer(layer, tiePts[tiePts.length - 1], lotPts[0], '#38bdf8', '6, 6', 'Code 12 Approach Tie');
      if (tiePts.length >= 2) {
        drawLineOnLayer(layer, lotPts[lotPts.length - 1], tiePts[0], '#38bdf8', '6, 6', 'Code 14 Closing Tie');
      }
    }

    // 2. Closed Lot Polygon (Code 16)
    const areaBox = document.getElementById('crmConvAreaPreview');
    if (lotPts.length >= 3) {
      const polyCoords = lotPts.map(p => p._latLng);
      L.polygon(polyCoords, {
        color: '#ef4444',
        weight: 2.5,
        fillColor: '#ef4444',
        fillOpacity: 0.16
      }).addTo(layer);

      for (let i = 0; i < lotPts.length; i++) {
        drawLineOnLayer(layer, lotPts[i], lotPts[(i + 1) % lotPts.length], '#ef4444', null, 'Code 16 Boundary');
      }

      const areaSqm = calcShoelaceArea(lotPts);
      if (areaBox) {
        areaBox.textContent = `Lot Polygon (${lotPts.length} corners): ${areaSqm.toFixed(3)} m² (${(areaSqm / 10000).toFixed(4)} ha)`;
      }
    } else if (areaBox) {
      areaBox.textContent = `Lot Polygon: ${lotPts.length}/3 corners selected`;
    }

    // 3. Point Markers & Labels
    activePts.forEach((st, idx) => {
      const isTie = st.role === 'TIE';
      const color = isTie ? '#f59e0b' : '#ef4444';

      L.circleMarker(st._latLng, {
        radius: 7,
        color: '#090c12',
        weight: 2,
        fillColor: color,
        fillOpacity: 1
      }).addTo(layer).bindPopup(
        `<div style="font-family:sans-serif;">` +
        `<b>${st.id}</b> (${st.markType} — ${st.role})<br>` +
        `Cassini E: <b>${st.e.toFixed(3)} m</b><br>` +
        `Cassini N: <b>${st.n.toFixed(3)} m</b><br>` +
        `Source: ${st.sourceFile}` +
        `</div>`
      );

      L.marker(st._latLng, {
        icon: L.divIcon({
          className: '',
          html: `<div style="margin-left:9px; margin-top:-9px; background:rgba(11,14,20,0.9); border:1px solid ${color}; color:${color}; padding:1px 5px; border-radius:3px; font-size:10.5px; font-weight:800; white-space:nowrap;">${idx + 1}: ${st.id} (${st.markType})</div>`,
          iconSize: [0, 0]
        }),
        interactive: false
      }).addTo(layer);
    });

    if (fitZoom && bounds.isValid()) {
      map.fitBounds(bounds.pad(0.35), { maxZoom: 19, animate: false });
    }
  }

  function refreshUI(fitZoom) {
    const listEl = document.getElementById('crmConvQueueList');
    const countEl = document.getElementById('crmConvCountBadge');
    if (countEl) countEl.textContent = crmStations.length;
    if (!listEl) return;

    if (crmStations.length === 0) {
      listEl.innerHTML = `<div style="text-align:center; color:#8a8d9b; font-size:11px; padding:10px 0;">No stations loaded yet. Drop CRM.zip files above.</div>`;
      clearLayer();
      const areaBox = document.getElementById('crmConvAreaPreview');
      if (areaBox) areaBox.textContent = 'Lot Polygon: Need ≥ 3 Lot Corners';
      return;
    }

    listEl.innerHTML = crmStations.map((st, idx) => {
      const borderCol = st.role === 'TIE' ? '#f59e0b' : (st.role === 'LOT' ? '#ef4444' : '#475569');
      const isCrm = st.sourceFile !== 'Manual Tie';
      const spreadTag = st.spreadMm !== null
        ? `<span style="color:${st.spreadMm <= 20 ? '#10b981' : '#ef4444'}; font-weight:700;">Spread: ${st.spreadMm.toFixed(1)}mm</span>`
        : `<span style="color:#8a8d9b;">${st.sourceFile}</span>`;

      return `
        <div style="background:#0f141f; border:1px solid #2a3447; border-left:3px solid ${borderCol}; border-radius:6px; padding:7px 8px; margin-bottom:6px; font-size:11px; opacity:${st.role === 'SKIP' ? '0.55' : '1'};">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:3px;">
            <div>
              <b style="color:#fff;">#${idx + 1} ${st.id}</b>
              <span style="font-size:9.5px; padding:1px 5px; border-radius:3px; font-weight:800; background:${isCrm ? 'rgba(168,85,247,0.2)' : 'rgba(245,158,11,0.2)'}; color:${isCrm ? '#d8b4fe' : '#fcd34d'};">${isCrm ? 'CRM.zip' : 'TIE'}</span>
            </div>
            ${spreadTag}
          </div>
          <div style="font-family:monospace; font-size:10.5px; color:#94a3b8; display:flex; justify-content:space-between;">
            <span>E: ${st.e.toFixed(3)} m</span>
            <span>N: ${st.n.toFixed(3)} m</span>
          </div>
          <div style="display:flex; gap:4px; margin-top:5px; align-items:center;">
            <select style="padding:3px 4px; font-size:10.5px; flex:1;" onchange="CrmConverter.updateField(${idx}, 'role', this.value)">
              <option value="LOT" ${st.role === 'LOT' ? 'selected' : ''}>🔴 Lot Corner</option>
              <option value="TIE" ${st.role === 'TIE' ? 'selected' : ''}>🟡 Tie Control</option>
              <option value="SKIP" ${st.role === 'SKIP' ? 'selected' : ''}>⚪ Ignore</option>
            </select>
            <select style="padding:3px 4px; font-size:10.5px; width:74px;" onchange="CrmConverter.updateField(${idx}, 'markType', this.value)">
              <option value="BKB" ${st.markType === 'BKB' ? 'selected' : ''}>BKB</option>
              <option value="BKL" ${st.markType === 'BKL' ? 'selected' : ''}>BKL</option>
              <option value="BL" ${st.markType === 'BL' ? 'selected' : ''}>BL</option>
              <option value="Pkt" ${st.markType === 'Pkt' ? 'selected' : ''}>Pkt</option>
              <option value="CRM" ${st.markType === 'CRM' ? 'selected' : ''}>CRM</option>
            </select>
            <button type="button" class="icon-btn" onclick="CrmConverter.move(${idx}, -1)" title="Move Up">↑</button>
            <button type="button" class="icon-btn" onclick="CrmConverter.move(${idx}, 1)" title="Move Down">↓</button>
            <button type="button" class="icon-btn" onclick="CrmConverter.remove(${idx})" style="color:#ff5566;" title="Remove">✕</button>
          </div>
        </div>
      `;
    }).join('');

    renderOnCadMap(fitZoom);
  }

  /* ==========================================================================
     4. 16-ASCII PACKAGE BUILDER (DOWNLOAD .ZIP OR SEND DIRECTLY TO WORKBENCH)
     ========================================================================== */
  function padR(str, len) {
    return String(str).padEnd(len, ' ').slice(0, len);
  }

  async function build16AsciiZipBlob() {
    const activePts = crmStations.filter(s => s.role !== 'SKIP');
    const tiePts = activePts.filter(s => s.role === 'TIE');
    const lotPts = activePts.filter(s => s.role === 'LOT');

    if (lotPts.length < 3) {
      setConvStatus('⚠️ Need at least 3 Lot Corners to build a valid 16-ASCII package.');
      return null;
    }

    const jobRaw = (document.getElementById('crmConvJobNo').value.trim() || 'JOB_CRM_2026').toUpperCase();
    const lotInput = document.getElementById('crmConvLotNo');
    const lotNo = lotInput ? lotInput.value.trim() : '';

    if (!lotNo) {
      setConvStatus('⚠️ Please key in the intended <b>No. Lot / PT</b> in Section 4 before generating.');
      if (lotInput) lotInput.focus();
      return null;
    }

    const stateCode = (document.getElementById('crmConvState').value.trim() || '01').padStart(2, '0');
    const distCode = (document.getElementById('crmConvDist').value.trim() || '00').padStart(2, '0');
    const mukimCode = (document.getElementById('crmConvMukim').value.trim() || '00').padStart(2, '0');
    const upi = `${stateCode}${distCode}${mukimCode}000${lotNo}`;

    const ordered = [...tiePts, ...lotPts];
    ordered.forEach((st, i) => { st.seqId = String(i + 1); });

    const jobPrefix = padR(jobRaw.slice(0, 10), 10) + padR(jobRaw.slice(10) || '', 20);
    const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const areaSqm = calcShoelaceArea(lotPts);

// 1. .COO & .COR (Easting first, Northing second — matching Workbench parsers.js)
    const cooLines = ordered.map(st => {
      const fixFlag = st.role === 'TIE' ? '!' : ' ';
      const codeNum = st.role === 'TIE' ? '9' : '4';
      return `${jobPrefix}${padR(st.seqId, 10)}${padR(st.markType, 20)}${padR(st.e.toFixed(3), 12)}${padR(st.n.toFixed(3), 12)}${padR(codeNum, 10)}${padR(fixFlag, 30)}`;
    }).join('\r\n') + '\r\n';

    // 2. .FBK
    const fbkRows = [];
    function pushFbk(bsStn, atStn, toStn, code) {
      const inv = inverseGrid(atStn, toStn);
      const bsInv = bsStn ? inverseGrid(atStn, bsStn) : { dddmmss: '0.0000' };
      fbkRows.push(
        `${jobPrefix}` +
        `${padR(bsStn ? bsStn.seqId : '', 10)}${padR(bsStn ? bsStn.markType : '', 20)}` +
        `${padR(atStn.seqId, 10)}${padR(atStn.markType, 20)}` +
        `${padR(toStn.seqId, 10)}${padR(toStn.markType, 20)}` +
        `${padR(bsInv.dddmmss, 8)}${padR(bsInv.dddmmss, 8)}` +
        `${padR(inv.dddmmss, 8)}${padR(inv.dddmmss, 8)}${padR(inv.dddmmss, 8)}` +
        `${padR('90.0000', 8)}${padR('270.0000', 8)}` +
        `${padR(inv.dist.toFixed(3), 10)}${padR(inv.dist.toFixed(3), 10)}${padR(inv.dist.toFixed(3), 10)}` +
        `${todayStr}080000${padR(code, 2)}${' '.repeat(50)}`
      );
    }

    if (tiePts.length >= 2) {
      pushFbk(null, tiePts[0], tiePts[1], '11');
      for (let i = 1; i < tiePts.length - 1; i++) {
        pushFbk(tiePts[i - 1], tiePts[i], tiePts[i + 1], '12');
      }
      pushFbk(tiePts[tiePts.length - 2], tiePts[tiePts.length - 1], lotPts[0], '12');
    } else if (tiePts.length === 1) {
      pushFbk(null, tiePts[0], lotPts[0], '11');
    }

    for (let i = 0; i < lotPts.length; i++) {
      const prev = i === 0 ? (tiePts[tiePts.length - 1] || lotPts[lotPts.length - 1]) : lotPts[i - 1];
      const curr = lotPts[i];
      const next = lotPts[(i + 1) % lotPts.length];
      pushFbk(prev, curr, next, '16');
    }

    if (tiePts.length >= 2) {
      pushFbk(lotPts[lotPts.length - 2], lotPts[lotPts.length - 1], tiePts[0], '14');
    }

    // 3. .TPS
    const travSeq = [...tiePts.map(s => s.seqId), lotPts[0].seqId, ...(tiePts.length ? [tiePts[0].seqId] : [])];
    const lotRing = [...lotPts.map(s => s.seqId), lotPts[0].seqId];

    let tpsTxt = '';
    if (travSeq.length >= 2) {
      tpsTxt += `T,1\r\n${travSeq.join(',')}\r\nEND\r\n`;
    }
    tpsTxt += `L,${lotNo},${stateCode},${distCode},${mukimCode},000,${areaSqm.toFixed(3)}\r\n${lotRing.join(',')}\r\nEND\r\n`;
    const kPoints = tiePts.length > 0 ? tiePts : [lotPts[0]];
    kPoints.forEach(k => {
      tpsTxt += `K,${k.seqId},P\r\n${k.e.toFixed(3)},${k.n.toFixed(3)},${k.markType},,,M\r\nEND\r\n`;
    });

    // 4. .LOT & .BDY (Easting first, Northing second)
    const centE = lotPts.reduce((s, p) => s + p.e, 0) / lotPts.length;
    const centN = lotPts.reduce((s, p) => s + p.n, 0) / lotPts.length;
    const lotTxt = `${padR(upi, 16)}${padR(centE.toFixed(3), 12)}${padR(centN.toFixed(3), 12)}${padR(areaSqm.toFixed(3), 16)}M  \r\n`;

    const bdyTxt = lotPts.map((p1, i) => {
      const p2 = lotPts[(i + 1) % lotPts.length];
      const inv = inverseGrid(p1, p2);
      return `${padR(upi, 16)}${padR(p1.markType, 13)}${padR(p1.seqId, 10)}${padR(p1.e.toFixed(3), 12)}${padR(p1.n.toFixed(3), 12)}P${padR(inv.dddmmss, 9)}${padR(inv.dist.toFixed(3), 10)}M  ${padR(p2.markType, 13)}${padR(p2.seqId, 10)}${padR(p2.e.toFixed(3), 12)}${padR(p2.n.toFixed(3), 12)}P11 0             0           `;
    }).join('\r\n') + '\r\n';

    // 5. Star*Net SN/*.DAT
    let datTxt = `# Star*Net Input Generated from Multi-CRM Static GNSS (${jobRaw})\r\n`;
    ordered.forEach(st => {
      const fix = st.role === 'TIE' ? '! ! #GNSS #11' : '';
      datTxt += `C ${padR(st.seqId, 10)} ${st.n.toFixed(4)} ${st.e.toFixed(4)} ${fix}\r\n`;
    });
    datTxt += `\r\n# Lot Boundary & Control Vectors\r\n`;
    for (let i = 0; i < lotPts.length; i++) {
      const p1 = lotPts[i];
      const p2 = lotPts[(i + 1) % lotPts.length];
      const inv = inverseGrid(p1, p2);
      datTxt += `B ${p1.seqId}-${p2.seqId}  ${inv.starNetDms}  5\r\n`;
      datTxt += `D ${p1.seqId}-${p2.seqId}  ${inv.dist.toFixed(3)}  0.005\r\n`;
    }

    const zip = new JSZip();
    const folder = zip.folder('ASCII');
    folder.file(`${jobRaw}.FBK`, fbkRows.join('\r\n') + '\r\n');
    folder.file(`${jobRaw}.COR`, cooLines);
    folder.file(`${jobRaw}.COO`, cooLines);
    folder.file(`${jobRaw}.TPS`, tpsTxt);
    folder.file(`${jobRaw}.LOT`, lotTxt);
    folder.file(`${jobRaw}.BDY`, bdyTxt);
    folder.file(`${jobRaw}.JOB`, `${padR(jobRaw, 18)}${todayStr}                          \r\n`);
    folder.folder('SN').file(`${jobRaw}.DAT`, datTxt);

    const blob = await zip.generateAsync({ type: 'blob' });
    return { blob, fileName: `${jobRaw}_ASCII.zip`, lotCount: lotPts.length, tieCount: tiePts.length, areaSqm };
  }

  async function downloadZip() {
    const res = await build16AsciiZipBlob();
    if (!res) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(res.blob);
    a.download = res.fileName;
    a.click();
    setConvStatus(`📦 Downloaded <b>${res.fileName}</b> (${res.lotCount} corners, ${res.areaSqm.toFixed(3)} m²).`);
  }

  async function sendToWorkbench() {
    const res = await build16AsciiZipBlob();
    if (!res) return;
    clearLayer();
    const zipFile = new File([res.blob], res.fileName, { type: 'application/zip' });
    if (typeof processMultipleFiles === 'function') {
      await processMultipleFiles([zipFile]);
      if (typeof switchTab === 'function') switchTab('upload');
      setConvStatus(`⚡ Loaded <b>${res.fileName}</b> directly into EQC Workbench.`);
    } else {
      setConvStatus('⚠️ Workbench file loader (processMultipleFiles) not found.');
    }
  }

  function initDropzone() {
    const dz = document.getElementById('crmConvDropzone');
    if (!dz) return;
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.style.borderColor = '#00f2ff'; });
    dz.addEventListener('dragleave', () => { dz.style.borderColor = ''; });
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.style.borderColor = '';
      if (e.dataTransfer.files.length) processFiles(e.dataTransfer.files);
    });
  }

  document.addEventListener('DOMContentLoaded', initDropzone);

  return {
    handleBatchInput,
    processFiles,
    addTieMark,
    move,
    remove,
    updateField,
    clearAll,
    autoOrderClockwise,
    renderOnCadMap,
    clearLayer,
    downloadZip,
    sendToWorkbench
  };
})();