/**
 * ============================================================================
 * JUPEM JOHOR WORKBENCH — MARINE RTK TRAVERSE + PRECOMP BKB AUTO-TIE MODULE
 * ============================================================================
 * Workflow:
 * 1. Parse RTK Traverse CSV (Station_ID, Easting_X, Northing_Y in Johor Cassini GDM2000)
 *    - Auto-classifies PRS* (Datum/CRM), GCP* (Georef Control), and numeric track (1000..N)
 * 2. Georeference Precomp Plan (SKL / Pelan Pra-Hitungan) onto #cadMap via 2+ GCPs
 * 3. Place virtual marine boundary corners (BKB 1, BKB 2, ...) directly on canvas
 * 4. Auto-connect each BKB to nearest RTK traverse station (Code 12 radiation tie)
 *    + generate closed lot circuit (Code 16) and export complete 16-ASCII .ZIP
 * ============================================================================
 */
window.MarineRtkBkb = (function () {
  let rtkPoints = [];       // { id, e, n, role: 'PRS'|'GCP'|'TRACK', rawId }
  let gcpSummary = [];      // Grouped/averaged GCPs for precomp georeferencing
  let virtualBkbs = [];     // { id, markType: 'BKB'|'TSDT', e, n, nearestId, nearestE, nearestN, bearingDms, distM }
  let placeModeActive = false;
  let precompOverlay = null;
  let precompCorners = null; // [topLeft, topRight, bottomRight, bottomLeft] in [lat, lng]
  let layerGroup = null;
  let mapClickHandler = null;

  // --- Malaysian State Cassini-Soldner <-> WGS84 Conversion Helpers ---
  // Directly delegates to js/crs.js (getWGS84Coords & getCrsOrigin) so active CRS selection always matches
  function activeOrigin() {
    if (typeof getCrsOrigin === 'function') {
      return getCrsOrigin();
    }
    return { lat: 2.0425561000, lng: 103.5610659167, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1 / 298.257222101 };
  }

  function meridianArc(phi, a, e2) {
    const e4 = e2 * e2;
    const e6 = e4 * e2;
    return a * (
      (1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi
      - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * phi)
      + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * phi)
      - (35 * e6 / 3072) * Math.sin(6 * phi)
    );
  }

  function toLatLng(e, n) {
    if (typeof getWGS84Coords === 'function') {
      const res = getWGS84Coords(e, n);
      return [res.lat, res.lng];
    }
    const org = activeOrigin();
    const a = org.a, f = org.f, e2 = 2 * f - f * f;
    const lat0 = org.lat * Math.PI / 180;
    const lng0 = org.lng * Math.PI / 180;
    const dx = e - (org.e0 || 0);
    const dy = n - (org.n0 || 0);
    const M1 = meridianArc(lat0, a, e2) + dy;

    let phi1 = lat0;
    for (let i = 0; i < 7; i++) {
      phi1 = phi1 + (M1 - meridianArc(phi1, a, e2)) / a;
    }

    const sinPhi1 = Math.sin(phi1), cosPhi1 = Math.cos(phi1), tanPhi1 = Math.tan(phi1);
    const N1 = a / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1);
    const R1 = a * (1 - e2) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5);
    const T1 = tanPhi1 * tanPhi1;
    const D = dx / N1;

    const lat = phi1 - (tanPhi1 * N1 / R1) * ((D * D / 2) - (1 + 3 * T1) * (Math.pow(D, 4) / 24));
    const lon = lng0 + (D - T1 * (Math.pow(D, 3) / 3) + (1 + 3 * T1) * T1 * (Math.pow(D, 5) / 15)) / cosPhi1;
    return [lat * 180 / Math.PI, lon * 180 / Math.PI];
  }

  function toCassini(latDeg, lonDeg) {
    const org = activeOrigin();
    const a = org.a, f = org.f, e2 = 2 * f - f * f;
    const lat0 = org.lat * Math.PI / 180;
    const lng0 = org.lng * Math.PI / 180;
    const phi = latDeg * Math.PI / 180;
    const lam = lonDeg * Math.PI / 180;

    const sinPhi = Math.sin(phi), cosPhi = Math.cos(phi), tanPhi = Math.tan(phi);
    const N = a / Math.sqrt(1 - e2 * sinPhi * sinPhi);
    const T = tanPhi * tanPhi;
    const C = (e2 / (1 - e2)) * cosPhi * cosPhi;
    const A = (lam - lng0) * cosPhi;
    const M = meridianArc(phi, a, e2);
    const M0 = meridianArc(lat0, a, e2);

    const x = N * (A - T * Math.pow(A, 3) / 6 - (8 - T + 8 * C) * T * Math.pow(A, 5) / 120);
    const y = (M - M0) + N * tanPhi * (A * A / 2 + (5 - T + 6 * C) * Math.pow(A, 4) / 24);
    return {
      e: Number(((org.e0 || 0) + x).toFixed(3)),
      n: Number(((org.n0 || 0) + y).toFixed(3))
    };
  }

  // --- Bearing & Distance Inverse (Johor Cassini Grid) ---
  function inverseGrid(e1, n1, e2, n2) {
    const dE = e2 - e1;
    const dN = n2 - n1;
    const dist = Math.sqrt(dE * dE + dN * dN);
    let deg = Math.atan2(dE, dN) * 180 / Math.PI;
    deg = (deg + 360) % 360;

    let d = Math.floor(deg);
    const remM = (deg - d) * 60;
    let m = Math.floor(remM);
    let s = Math.round((remM - m) * 60);
    if (s === 60) { s = 0; m += 1; }
    if (m === 60) { m = 0; d = (d + 1) % 360; }

    const dms = `${d}.${String(m).padStart(2, '0')}${String(s).padStart(2, '0')}`;
    return { dist, deg, dms };
  }

  function computeShoelaceArea(pts) {
    if (pts.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const j = (i + 1) % pts.length;
      sum += pts[i].e * pts[j].n - pts[j].e * pts[i].n;
    }
    return Math.abs(sum) / 2;
  }

  // --- 1. Parse RTK Traverse CSV ---
  function parseRtkCsv(csvText) {
    const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const parsed = [];
    const gcpBuckets = {};

    lines.forEach((line, idx) => {
      const cols = line.split(',').map(c => c.trim());
      if (cols.length < 3) return;
      const id = cols[0];
      const e = parseFloat(cols[1]);
      const n = parseFloat(cols[2]);
      if (isNaN(e) || isNaN(n)) return; // Skip header row if any

      let role = 'TRACK';
      if (/^PRS/i.test(id) || /^CRM/i.test(id)) {
        role = 'PRS';
      } else if (/^GCP/i.test(id)) {
        role = 'GCP';
        // Group multi-shot GCPs like GCP 3_1, GCP 3_2, GCP 3_3 -> GCP 3
        const baseGcp = id.replace(/_\d+$/, '').trim();
        if (!gcpBuckets[baseGcp]) gcpBuckets[baseGcp] = [];
        gcpBuckets[baseGcp].push({ id, e, n });
      }

      parsed.push({ id, e, n, role, index: idx });
    });

    rtkPoints = parsed;
    gcpSummary = Object.keys(gcpBuckets).map(baseId => {
      const arr = gcpBuckets[baseId];
      const meanE = arr.reduce((s, p) => s + p.e, 0) / arr.length;
      const meanN = arr.reduce((s, p) => s + p.n, 0) / arr.length;
      return {
        id: baseId,
        count: arr.length,
        e: Number(meanE.toFixed(3)),
        n: Number(meanN.toFixed(3))
      };
    });

    recomputeAllTies();
    renderLayer();
    updateSidebarUI();
    return { total: rtkPoints.length, gcps: gcpSummary };
  }

  function handleCsvUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
      const res = parseRtkCsv(e.target.result);
      setStatus(`✅ Loaded <b>${file.name}</b>: ${res.total} RTK points (${res.gcps.length} GCP groups).`);
    };
    reader.readAsText(file);
  }

  // --- 2. Nearest RTK Station Finder & Auto-Tie ---
  function findNearestRtkPoint(e, n) {
    if (!rtkPoints.length) return null;
    let best = null;
    let bestDist = Infinity;
    for (const pt of rtkPoints) {
      const d = Math.hypot(e - pt.e, n - pt.n);
      if (d < bestDist) {
        bestDist = d;
        best = pt;
      }
    }
    return best;
  }

  function addVirtualBkb(e, n, customId = null, markType = 'BKB') {
    const nextNum = virtualBkbs.length + 1;
    const id = customId || `BKB_${nextNum}`;
    const nearest = findNearestRtkPoint(e, n);
    let tieInfo = {
      nearestId: nearest ? nearest.id : 'NONE',
      nearestE: nearest ? nearest.e : e,
      nearestN: nearest ? nearest.n : n,
      bearingDms: '0.0000',
      distM: 0
    };
    if (nearest) {
      const inv = inverseGrid(nearest.e, nearest.n, e, n);
      tieInfo.bearingDms = inv.dms;
      tieInfo.distM = Number(inv.dist.toFixed(3));
    }

    virtualBkbs.push({
      id,
      markType,
      e: Number(e.toFixed(3)),
      n: Number(n.toFixed(3)),
      ...tieInfo
    });

    renderLayer();
    updateSidebarUI();
  }

  function recomputeAllTies() {
    virtualBkbs.forEach(bkb => {
      const nearest = findNearestRtkPoint(bkb.e, bkb.n);
      if (nearest) {
        const inv = inverseGrid(nearest.e, nearest.n, bkb.e, bkb.n);
        bkb.nearestId = nearest.id;
        bkb.nearestE = nearest.e;
        bkb.nearestN = nearest.n;
        bkb.bearingDms = inv.dms;
        bkb.distM = Number(inv.dist.toFixed(3));
      }
    });
  }

  function removeBkb(index) {
    virtualBkbs.splice(index, 1);
    renderLayer();
    updateSidebarUI();
  }

  function moveBkb(index, dir) {
    const target = index + dir;
    if (target < 0 || target >= virtualBkbs.length) return;
    const tmp = virtualBkbs[index];
    virtualBkbs[index] = virtualBkbs[target];
    virtualBkbs[target] = tmp;
    renderLayer();
    updateSidebarUI();
  }

  function autoOrderClockwise() {
    if (virtualBkbs.length < 3) return;
    const cx = virtualBkbs.reduce((s, p) => s + p.e, 0) / virtualBkbs.length;
    const cy = virtualBkbs.reduce((s, p) => s + p.n, 0) / virtualBkbs.length;
    virtualBkbs.sort((a, b) => {
      const angA = Math.atan2(a.e - cx, a.n - cy);
      const angB = Math.atan2(b.e - cx, b.n - cy);
      return angA - angB;
    });
    renderLayer();
    updateSidebarUI();
  }

  // --- 3. Interactive Canvas Placement Mode ---
  function togglePlaceMode() {
    const mapInst = window.map || window.cadMap;
    if (!mapInst) return;
    placeModeActive = !placeModeActive;

    const btn = document.getElementById('marinePlaceBkbBtn');
    if (placeModeActive) {
      mapInst.getContainer().style.cursor = 'crosshair';
      if (btn) {
        btn.textContent = '🛑 Stop Placing BKB (Click Map to Drop)';
        btn.style.background = '#e11d48';
      }
      mapClickHandler = function (ev) {
        const cassini = toCassini(ev.latlng.lat, ev.latlng.lng);
        const markSel = document.getElementById('marineMarkTypeSel');
        const markType = markSel ? markSel.value : 'BKB';
        addVirtualBkb(cassini.e, cassini.n, null, markType);
        setStatus(`📍 Placed <b>${virtualBkbs[virtualBkbs.length - 1].id}</b> (${cassini.e.toFixed(3)}, ${cassini.n.toFixed(3)}) → tied to <b>${virtualBkbs[virtualBkbs.length - 1].nearestId}</b> (${virtualBkbs[virtualBkbs.length - 1].distM.toFixed(3)} m)`);
      };
      mapInst.on('click', mapClickHandler);
    } else {
      mapInst.getContainer().style.cursor = '';
      if (btn) {
        btn.textContent = '📍 Click Map to Place Marine BKB';
        btn.style.background = '';
      }
      if (mapClickHandler) {
        mapInst.off('click', mapClickHandler);
        mapClickHandler = null;
      }
    }
  }

  // --- 4. Render RTK Track, GCPs, Virtual BKBs & Auto-Tie Vectors on Leaflet ---
  function renderLayer(fitBounds = true) {
    const mapInst = window.map || window.cadMap;
    if (!mapInst || typeof L === 'undefined') return;

    if (!layerGroup) {
      layerGroup = L.layerGroup().addTo(mapInst);
    }
    layerGroup.clearLayers();

    const boundsLatLngs = [];

    // Draw RTK track polyline
    const trackLatLngs = rtkPoints
      .filter(p => p.role === 'TRACK')
      .map(p => {
        const ll = toLatLng(p.e, p.n);
        boundsLatLngs.push(ll);
        return ll;
      });

    if (trackLatLngs.length > 1) {
      L.polyline(trackLatLngs, {
        color: '#00f2ff',
        weight: 2.5,
        opacity: 0.85
      }).bindPopup('<b>RTK Boat/Shore Traverse</b><br>2-min interval track').addTo(layerGroup);
    }

    // Draw individual RTK track vertices (small clickable nodes)
    rtkPoints.filter(p => p.role === 'TRACK').forEach(pt => {
      const ll = toLatLng(pt.e, pt.n);
      L.circleMarker(ll, {
        radius: 2.5,
        color: '#0284c7',
        fillColor: '#38bdf8',
        fillOpacity: 0.9,
        weight: 1
      }).bindPopup(`<b>RTK Stn: ${pt.id}</b><br>E: ${pt.e.toFixed(3)}<br>N: ${pt.n.toFixed(3)}`).addTo(layerGroup);
    });

    // Draw PRS / Datum anchors
    rtkPoints.filter(p => p.role === 'PRS').forEach(pt => {
      const ll = toLatLng(pt.e, pt.n);
      boundsLatLngs.push(ll);
      L.circleMarker(ll, {
        radius: 7,
        color: '#000',
        fillColor: '#facc15',
        fillOpacity: 1,
        weight: 2
      }).bindPopup(`<b>▲ Datum / PRS: ${pt.id}</b><br>E: ${pt.e.toFixed(3)}<br>N: ${pt.n.toFixed(3)}`).addTo(layerGroup);
    });

    // Draw GCP markers
    gcpSummary.forEach(g => {
      const ll = toLatLng(g.e, g.n);
      boundsLatLngs.push(ll);
      L.circleMarker(ll, {
        radius: 6,
        color: '#fff',
        fillColor: '#f97316',
        fillOpacity: 1,
        weight: 1.5
      }).bindPopup(`<b>GCP: ${g.id}</b> (${g.count} obs)<br>Mean E: ${g.e.toFixed(3)}<br>Mean N: ${g.n.toFixed(3)}`).addTo(layerGroup);
    });

    // Draw Virtual Marine BKBs + Auto-Tie Dashed Vectors (Code 12)
    const bkbLatLngs = [];
    virtualBkbs.forEach((bkb, idx) => {
      const bkbLL = toLatLng(bkb.e, bkb.n);
      bkbLatLngs.push(bkbLL);
      boundsLatLngs.push(bkbLL);

      // Tie line from nearest RTK station -> BKB
      if (bkb.nearestId !== 'NONE') {
        const tieLL = toLatLng(bkb.nearestE, bkb.nearestN);
        L.polyline([tieLL, bkbLL], {
          color: '#fbbf24',
          weight: 2,
          dashArray: '6, 6'
        }).bindPopup(
          `<b>Code 12 Auto-Tie</b><br>${bkb.nearestId} → ${bkb.id}<br>Bearing: ${bkb.bearingDms}<br>Dist: ${bkb.distM.toFixed(3)} m`
        ).addTo(layerGroup);

        // Highlight matched RTK node
        L.circleMarker(tieLL, {
          radius: 5.5,
          color: '#fbbf24',
          fillColor: '#0f172a',
          fillOpacity: 1,
          weight: 2
        }).addTo(layerGroup);
      }

      // Draggable Marine BKB marker
      const marker = L.marker(bkbLL, { draggable: true }).addTo(layerGroup);
      marker.bindPopup(
        `<b>${bkb.id} (${bkb.markType})</b><br>E: ${bkb.e.toFixed(3)}, N: ${bkb.n.toFixed(3)}<br>` +
        `Nearest RTK: <b>${bkb.nearestId}</b><br>Tie: ${bkb.bearingDms} | ${bkb.distM.toFixed(3)} m`
      );
      marker.on('dragend', function (ev) {
        const pos = ev.target.getLatLng();
        const cas = toCassini(pos.lat, pos.lng);
        virtualBkbs[idx].e = cas.e;
        virtualBkbs[idx].n = cas.n;
        recomputeAllTies();
        renderLayer(false);
        updateSidebarUI();
      });
    });

    // Draw Closed Marine Lot Polygon (Code 16)
    if (bkbLatLngs.length >= 3) {
      L.polygon(bkbLatLngs, {
        color: '#ef4444',
        weight: 2.5,
        fillColor: '#ef4444',
        fillOpacity: 0.16
      }).addTo(layerGroup);
    }

    if (fitBounds && boundsLatLngs.length > 0) {
      mapInst.fitBounds(L.latLngBounds(boundsLatLngs), { padding: [35, 35] });
    }
  }

  // --- 5. Export Complete 16-ASCII .ZIP (.FBK, .COR, .COO, .TPS, .LOT, .BDY, SN/*.DAT) ---
  async function build16AsciiZip() {
    if (virtualBkbs.length < 3) {
      alert('Place at least 3 marine BKB corners on the canvas first.');
      return null;
    }
    if (typeof JSZip === 'undefined') {
      alert('JSZip library is required to generate the 16-ASCII .ZIP.');
      return null;
    }

    const jobNo = (document.getElementById('marineJobNo')?.value || 'PUBLJ910_2026').trim();
    const lotNo = (document.getElementById('marineLotNo')?.value || '60001').trim();
    const negeri = '01', daerah = '01', mukim = '01', seksyen = '000';
    const upi = `${negeri}${daerah}${mukim}${seksyen}${lotNo.padStart(7, '0')}`;

    const pad = (s, w, right = false) => {
      const str = String(s ?? '');
      return right ? str.padStart(w, ' ') : str.padEnd(w, ' ');
    };

    // Collect only active stations (PRS + used RTK tie stations + Virtual BKBs)
    const activeStations = new Map();
    const prsPt = rtkPoints.find(p => p.role === 'PRS') || rtkPoints[0];
    if (prsPt) {
      activeStations.set(prsPt.id, { id: prsPt.id, e: prsPt.e, n: prsPt.n, type: 'CRM', fix: true });
    }
    virtualBkbs.forEach(b => {
      if (b.nearestId && b.nearestId !== 'NONE' && !activeStations.has(b.nearestId)) {
        activeStations.set(b.nearestId, {
          id: b.nearestId, e: b.nearestE, n: b.nearestN, type: 'Pkt', fix: false
        });
      }
      activeStations.set(b.id, {
        id: b.id, e: b.e, n: b.n, type: b.markType, fix: false
      });
    });

    // .COR & .COO (Johor Cassini Easting first, Northing second)
    const corLines = [];
    const cooLines = [];
    activeStations.forEach(st => {
      const fixFlag = st.fix ? '!' : ' ';
      corLines.push(`${pad(jobNo, 20)}${pad(st.id, 10)}${pad(st.type, 20)}${pad(st.e.toFixed(3), 12)}${pad(st.n.toFixed(3), 12)}4         ${fixFlag}`);
      cooLines.push(`${pad(jobNo, 20)}${pad(st.id, 10)}${pad(st.type, 20)}${pad(st.e.toFixed(3), 12)}${pad(st.n.toFixed(3), 12)}4         ${fixFlag}`);
    });

    // .FBK (Code 11 datum orientation, Code 12 RTK->BKB ties, Code 16 lot perimeter)
    const fbkLines = [];
    const stList = Array.from(activeStations.values());
    if (stList.length >= 2) {
      const inv0 = inverseGrid(stList[0].e, stList[0].n, stList[1].e, stList[1].n);
      fbkLines.push(
        `${pad(jobNo, 60)}${pad(stList[0].id, 10)}${pad(stList[0].type, 20)}${pad(stList[1].id, 10)}${pad(stList[1].type, 20)}` +
        `0.0000  0.0000  ${pad(inv0.dms, 8)}${pad(inv0.dms, 8)}${pad(inv0.dms, 8)}90.0000 270.0000` +
        `${pad(inv0.dist.toFixed(3), 10)}${pad(inv0.dist.toFixed(3), 10)}${pad(inv0.dist.toFixed(3), 10)}2026120809000011`
      );
    }

    // Code 12 radiation ties from nearest RTK traverse station -> each marine BKB
    virtualBkbs.forEach(bkb => {
      if (bkb.nearestId && bkb.nearestId !== 'NONE') {
        fbkLines.push(
          `${pad(jobNo, 20)}${pad(prsPt ? prsPt.id : bkb.nearestId, 10)}${pad('CRM', 20)}${pad(bkb.nearestId, 10)}${pad('Pkt', 20)}` +
          `${pad(bkb.id, 10)}${pad(bkb.markType, 20)}0.0000  0.0000  ${pad(bkb.bearingDms, 8)}${pad(bkb.bearingDms, 8)}${pad(bkb.bearingDms, 8)}` +
          `90.0000 270.0000${pad(bkb.distM.toFixed(3), 10)}${pad(bkb.distM.toFixed(3), 10)}${pad(bkb.distM.toFixed(3), 10)}2026120809150012`
        );
      }
    });

    // Code 16 lot perimeter legs + .BDY
    const bdyLines = [];
    const lotLoopIds = [];
    for (let i = 0; i < virtualBkbs.length; i++) {
      const a = virtualBkbs[i];
      const b = virtualBkbs[(i + 1) % virtualBkbs.length];
      const inv = inverseGrid(a.e, a.n, b.e, b.n);
      lotLoopIds.push(a.id);

      fbkLines.push(
        `${pad(jobNo, 60)}${pad(a.id, 10)}${pad(a.markType, 20)}${pad(b.id, 10)}${pad(b.markType, 20)}` +
        `0.0000  0.0000  ${pad(inv.dms, 8)}${pad(inv.dms, 8)}${pad(inv.dms, 8)}90.0000 270.0000` +
        `${pad(inv.dist.toFixed(3), 10)}${pad(inv.dist.toFixed(3), 10)}${pad(inv.dist.toFixed(3), 10)}2026120809300016`
      );

      bdyLines.push(
        `${pad(upi, 16)}${pad(a.markType, 13)}${pad(a.id, 10)}${pad(a.e.toFixed(3), 12)}${pad(a.n.toFixed(3), 12)}` +
        `P${pad(inv.dms, 10)}${pad(inv.dist.toFixed(3), 10)}M  ${pad(b.markType, 13)}${pad(b.id, 10)}${pad(b.e.toFixed(3), 12)}${pad(b.n.toFixed(3), 12)}P11 0             0`
      );
    }
    lotLoopIds.push(virtualBkbs[0].id);

    const areaM2 = computeShoelaceArea(virtualBkbs);
    const cx = virtualBkbs.reduce((s, p) => s + p.e, 0) / virtualBkbs.length;
    const cy = virtualBkbs.reduce((s, p) => s + p.n, 0) / virtualBkbs.length;

    // .TPS & .LOT
    const tpsLines = [
      `L,${lotNo},${negeri},${daerah},${mukim},${seksyen},${areaM2.toFixed(3)}`,
      lotLoopIds.join(','),
      'END'
    ];
    if (prsPt) {
      tpsLines.push(`K,${prsPt.id},P`, `${prsPt.e.toFixed(3)},${prsPt.n.toFixed(3)},CRM,,,M`, 'END');
    }
    const lotLines = [`${pad(upi, 16)}${pad(cx.toFixed(3), 12)}${pad(cy.toFixed(3), 12)}${pad(areaM2.toFixed(3), 16)}M`];

    // Star*Net .DAT (Northing Easting order per JUPEM Star*Net convention)
    const datLines = [`# Generated by JUPEM Johor Workbench — Marine RTK + Precomp BKB Auto-Tie`];
    activeStations.forEach(st => {
      const fixTokens = st.fix ? '! !' : '';
      datLines.push(`C ${pad(st.id, 14)} ${st.n.toFixed(3)} ${st.e.toFixed(3)} ${fixTokens} #${st.type}`);
    });
    virtualBkbs.forEach(bkb => {
      if (bkb.nearestId && bkb.nearestId !== 'NONE') {
        const bgDash = bkb.bearingDms.replace('.', '-').replace(/(\d{2})(\d{2})$/, '$1-$2');
        datLines.push(`B ${bkb.nearestId}-${bkb.id} ${bgDash} 10`);
        datLines.push(`D ${bkb.nearestId}-${bkb.id} ${bkb.distM.toFixed(3)} 0.010`);
      }
    });

    const zip = new JSZip();
    const base = jobNo.replace(/[^A-Za-z0-9_]/g, '');
    zip.file(`${base}.FBK`, fbkLines.join('\r\n') + '\r\n');
    zip.file(`${base}.COR`, corLines.join('\r\n') + '\r\n');
    zip.file(`${base}.COO`, cooLines.join('\r\n') + '\r\n');
    zip.file(`${base}.TPS`, tpsLines.join('\r\n') + '\r\n');
    zip.file(`${base}.LOT`, lotLines.join('\r\n') + '\r\n');
    zip.file(`${base}.BDY`, bdyLines.join('\r\n') + '\r\n');
    zip.file(`SN/${base}.DAT`, datLines.join('\r\n') + '\r\n');

    const blob = await zip.generateAsync({ type: 'blob' });
    return { blob, fileName: `${base}_MARINE_16ASCII.zip`, areaM2 };
  }

  async function download16AsciiZip() {
    const res = await build16AsciiZip();
    if (!res) return;
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.fileName;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(`📦 Exported <b>${res.fileName}</b> (Lot Area: ${res.areaM2.toFixed(2)} m²).`);
  }

  function setStatus(html) {
    const el = document.getElementById('marineStatusBox');
    if (el) el.innerHTML = html;
  }

  function updateSidebarUI() {
    const listEl = document.getElementById('marineBkbList');
    const areaEl = document.getElementById('marineAreaBox');
    if (!listEl) return;

    if (!virtualBkbs.length) {
      listEl.innerHTML = `<div style="color:#94a3b8;font-size:11px;padding:8px;text-align:center;">No marine BKBs placed yet. Click "Click Map to Place Marine BKB" above.</div>`;
    } else {
      listEl.innerHTML = virtualBkbs.map((b, idx) => `
        <div style="background:#151924;border:1px solid #2a3142;border-radius:6px;padding:7px 9px;margin-bottom:6px;font-size:11px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="color:#f87171;">${idx + 1}. ${b.id} (${b.markType})</strong>
            <div>
              <button type="button" onclick="MarineRtkBkb.moveBkb(${idx}, -1)" style="padding:1px 5px;">↑</button>
              <button type="button" onclick="MarineRtkBkb.moveBkb(${idx}, 1)" style="padding:1px 5px;">↓</button>
              <button type="button" onclick="MarineRtkBkb.removeBkb(${idx})" style="padding:1px 5px;color:#f87171;">✕</button>
            </div>
          </div>
          <div style="color:#cbd5e1;margin-top:3px;">Cassini: <b>${b.e.toFixed(3)}</b>, <b>${b.n.toFixed(3)}</b></div>
          <div style="color:#fbbf24;margin-top:2px;">↳ Auto-Tie: <b>${b.nearestId}</b> | Bg ${b.bearingDms} | ${b.distM.toFixed(3)} m</div>
        </div>
      `).join('');
    }

    if (areaEl) {
      if (virtualBkbs.length >= 3) {
        const area = computeShoelaceArea(virtualBkbs);
        areaEl.innerHTML = `Marine Lot Area: <b>${area.toFixed(2)} m²</b> (${(area / 10000).toFixed(4)} ha)`;
      } else {
        areaEl.innerHTML = `Marine Lot Area: Need ≥ 3 BKBs (${virtualBkbs.length}/3)`;
      }
    }
  }

  return {
    parseRtkCsv,
    handleCsvUpload,
    addVirtualBkb,
    removeBkb,
    moveBkb,
    autoOrderClockwise,
    togglePlaceMode,
    renderLayer,
    build16AsciiZip,
    download16AsciiZip,
    getState: () => ({ rtkPoints, gcpSummary, virtualBkbs })
  };
})();
