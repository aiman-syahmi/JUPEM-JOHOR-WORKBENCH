/**
 * ============================================================================
 * JUPEM JOHOR WORKBENCH — MARINE RTK (2m LOG) + SKL / PRECOMP (.SKB / .PUB) AUTO-TIE
 * ============================================================================
 * 2-File Automated Workflow:
 * 1. RTK Traverse CSV (logged every 2 meters: Station_ID, Easting_X, Northing_Y)
 *    - Auto-classifies PRS* (Datum/CRM), GCP* (Georef Control), and 2m track nodes (1000..N)
 * 2. Jabatan SKL.zip (.SKB / .SKL / .JOB) OR JTB PRECOMPASCII.zip (.PUB / .PUL / !FILEINFO.TXT)
 *    - Extracts exact Johor Cassini (GDM2000) precomp lot polygons, shared party-line vertices & areas
 *    - Automatically classifies each unique corner:
 *        * Within snap tolerance of a 2m RTK point -> BKB (Batu Konkrit Baru, Code 12)
 *        * Unreachable marine/interior corner (no RTK hit) -> TT (Tiada Tanda, Code 24)
 *    - Automatically ties every TT corner to the nearest 2m RTK traverse vertex
 *    - Generates complete 16-ASCII .ZIP (.FBK, .COR, .COO, .TPS, .LOT, .BDY, SN/*.DAT)
 * ============================================================================
 */
window.MarineRtkBkb = (function () {
  let rtkPoints = [];        // { id, e, n, role: 'PRS'|'GCP'|'TRACK' }
  let gcpSummary = [];       // Grouped/averaged GCPs
  let sklLots = [];          // [{ upi, lotNo, areaM2, segments: [...], vertices: [...] }]
  let virtualBkbs = [];      // [{ id, markType: 'TT'|'BKB', e, n, lotNos: [...], upis: [...], nearestId, nearestE, nearestN, bearingDms, distM }]
  let placeModeActive = false;
  let layerGroup = null;
  let mapClickHandler = null;
  let loadedJobNo = 'PUJ856_2026';

  // --- Malaysian State Cassini-Soldner <-> WGS84 Conversion Helpers ---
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

  // --- 1. Parse 2-Meter RTK Traverse CSV ---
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
      if (isNaN(e) || isNaN(n)) return;

      let role = 'TRACK';
      if (/^PRS/i.test(id) || /^CRM/i.test(id)) {
        role = 'PRS';
      } else if (/^GCP/i.test(id)) {
        role = 'GCP';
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

    if (sklLots.length > 0) {
      classifySklCornersAgainstRtk();
    } else {
      recomputeAllTies();
    }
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
      const matchedMsg = sklLots.length
        ? ` Auto-matched against <b>${sklLots.length} SKL lot(s)</b>.`
        : '';
      setStatus(`✅ Loaded <b>${file.name}</b>: ${res.total} RTK points (2m log).${matchedMsg}`);
    };
    reader.readAsText(file);
  }

  // --- 2A. Parse Jabatan SKL (.SKB / .SKL / .JOB) ---
  function parseJabatanSklContent(skbText, sklText, jobText, fallbackName) {
    let jobNo = fallbackName || loadedJobNo;
    if (jobText) {
      const m = jobText.slice(9, 45).trim();
      if (m) jobNo = m;
    }

    // Parse .SKL for approved/calculated areas by UPI
    const sklAreas = {};
    if (sklText) {
      sklText.split(/\r?\n/).filter(Boolean).forEach(line => {
        const upi = line.slice(0, 16).trim();
        const nums = line.slice(70).trim().split(/\s+/).map(parseFloat).filter(v => !isNaN(v) && v > 0);
        if (upi && nums.length > 0) {
          sklAreas[upi] = nums[nums.length - 1];
        }
      });
    }

    // Parse .SKB segments:
    // Cols 0..30: JobNo | 30..46: UPI | 46..66: Mark1 | 66..78: N1 | 78..90: E1 | 90..98: Bg | 98..108: Dist | 110..130: Mark2 | 130..142: N2 | 142..154: E2
    const lotsMap = new Map();
    const lines = (skbText || '').split(/\r?\n/).filter(l => l.trim().length >= 145);

    lines.forEach(line => {
      const lineJob = line.slice(0, 30).trim();
      if (lineJob) jobNo = lineJob;
      const upi = line.slice(30, 46).trim() || '0102030000000001';
      const lotNo = upi.slice(-6).replace(/^0+/, '') || '1';
      const n1 = parseFloat(line.slice(66, 78).trim());
      const e1 = parseFloat(line.slice(78, 90).trim());
      const bg = line.slice(90, 98).trim();
      const dist = parseFloat(line.slice(98, 108).trim());
      const n2 = parseFloat(line.slice(130, 142).trim());
      const e2 = parseFloat(line.slice(142, 154).trim());

      if (isNaN(n1) || isNaN(e1) || isNaN(n2) || isNaN(e2)) return;

      if (!lotsMap.has(upi)) {
        lotsMap.set(upi, {
          upi,
          lotNo,
          areaM2: sklAreas[upi] || 0,
          segments: [],
          vertices: []
        });
      }
      const lotObj = lotsMap.get(upi);
      lotObj.segments.push({ e1, n1, e2, n2, bg, dist });

      const exists = lotObj.vertices.some(v => Math.hypot(v.e - e1, v.n - n1) < 0.005);
      if (!exists) {
        lotObj.vertices.push({ e: e1, n: n1 });
      }
    });

    loadedJobNo = jobNo;
    const jobInp = document.getElementById('marineJobNo');
    if (jobInp && jobNo) jobInp.value = jobNo;

    sklLots = Array.from(lotsMap.values());
    sklLots.forEach(lot => {
      if (!lot.areaM2 && lot.vertices.length >= 3) {
        lot.areaM2 = computeShoelaceArea(lot.vertices);
      }
    });

    if (sklLots.length > 0) {
      const lotInp = document.getElementById('marineLotNo');
      if (lotInp) lotInp.value = sklLots.map(l => l.lotNo).join(',');
      classifySklCornersAgainstRtk();
    }

    renderLayer();
    updateSidebarUI();
    return sklLots;
  }

  // --- 2B. Parse JTB PRECOMPASCII (.PUB / .PUL / !FILEINFO.TXT) ---
  function parsePubPulContent(pubText, pulText, fileInfoText, fallbackName) {
    let jobNo = fallbackName || loadedJobNo;
    if (fileInfoText) {
      const m = fileInfoText.match(/NoFailUkur\s*=\s*([^\r\n]+)/i);
      if (m && m[1]) jobNo = m[1].trim();
    }
    loadedJobNo = jobNo;
    const jobInp = document.getElementById('marineJobNo');
    if (jobInp && jobNo) jobInp.value = jobNo;

    const pulAreas = {};
    if (pulText) {
      pulText.split(/\r?\n/).filter(Boolean).forEach(line => {
        const upi = line.slice(0, 16).trim();
        const nums = line.slice(60).trim().split(/\s+/).map(parseFloat).filter(v => !isNaN(v));
        if (upi && nums.length > 0) {
          pulAreas[upi] = nums[0];
        }
      });
    }

    const lotsMap = new Map();
    const lines = (pubText || '').split(/\r?\n/).filter(l => l.trim().length > 80);

    lines.forEach(line => {
      const upi = line.slice(0, 16).trim() || '0101010000000001';
      const lotNo = line.slice(24, 32).trim() || upi.slice(-6).replace(/^0+/, '') || '1';
      const tailTokens = line.slice(115).trim().split(/\s+/);
      const floats = [];
      for (const tok of tailTokens) {
        if (/^-?\d+\.\d+$/.test(tok)) {
          floats.push(parseFloat(tok));
        }
      }
      if (floats.length < 6) return;

      const n1 = floats[0], e1 = floats[1], bg = floats[2], dist = floats[3];
      const n2 = floats[4], e2 = floats[5];

      if (!lotsMap.has(upi)) {
        lotsMap.set(upi, {
          upi,
          lotNo,
          areaM2: pulAreas[upi] || 0,
          segments: [],
          vertices: []
        });
      }
      const lotObj = lotsMap.get(upi);
      lotObj.segments.push({ e1, n1, e2, n2, bg, dist });

      const exists = lotObj.vertices.some(v => Math.hypot(v.e - e1, v.n - n1) < 0.005);
      if (!exists) {
        lotObj.vertices.push({ e: e1, n: n1 });
      }
    });

    sklLots = Array.from(lotsMap.values());
    sklLots.forEach(lot => {
      if (!lot.areaM2 && lot.vertices.length >= 3) {
        lot.areaM2 = computeShoelaceArea(lot.vertices);
      }
    });

    if (sklLots.length > 0) {
      const lotInp = document.getElementById('marineLotNo');
      if (lotInp) lotInp.value = sklLots.map(l => l.lotNo).join(',');
      classifySklCornersAgainstRtk();
    }

    renderLayer();
    updateSidebarUI();
    return sklLots;
  }

  // --- Unified SKL / Precomp Uploader (Handles Jabatan SKL.zip & JTB PRECOMPASCII.zip) ---
  async function handlePrecompUpload(event) {
    const files = event.target.files;
    if (!files || !files.length) return;

    try {
      let skbText = '', sklText = '', jobText = '';
      let pubText = '', pulText = '', fileInfoText = '';
      let fallbackName = '';

      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.zip')) {
          if (typeof JSZip === 'undefined') {
            alert('JSZip is required to read SKL / Precomp ZIP archives.');
            return;
          }
          const zip = await JSZip.loadAsync(file);
          const entries = Object.keys(zip.files).filter(k => !zip.files[k].dir);

          const skbEntry = entries.find(k => k.toLowerCase().endsWith('.skb'));
          const sklEntry = entries.find(k => k.toLowerCase().endsWith('.skl'));
          const jobEntry = entries.find(k => k.toLowerCase().endsWith('.job'));

          if (skbEntry) {
            skbText = await zip.files[skbEntry].async('string');
            fallbackName = skbEntry.split('/').pop().replace(/\.skb$/i, '');
            if (sklEntry) sklText = await zip.files[sklEntry].async('string');
            if (jobEntry) jobText = await zip.files[jobEntry].async('string');
          }

          const pubEntries = entries.filter(k => k.toLowerCase().endsWith('.pub'));
          if (pubEntries.length > 0) {
            pubEntries.sort((a, b) => (b.toLowerCase().includes('tols/') ? 1 : 0) - (a.toLowerCase().includes('tols/') ? 1 : 0));
            pubText = await zip.files[pubEntries[0]].async('string');
            if (!fallbackName) fallbackName = pubEntries[0].split('/').pop().replace(/\.pub$/i, '');
          }
          const pulEntries = entries.filter(k => k.toLowerCase().endsWith('.pul'));
          if (pulEntries.length > 0) {
            pulEntries.sort((a, b) => (b.toLowerCase().includes('tols/') ? 1 : 0) - (a.toLowerCase().includes('tols/') ? 1 : 0));
            pulText = await zip.files[pulEntries[0]].async('string');
          }
          const infoEntry = entries.find(k => k.toLowerCase().endsWith('fileinfo.txt'));
          if (infoEntry) {
            fileInfoText = await zip.files[infoEntry].async('string');
          }
        } else if (lower.endsWith('.skb')) {
          skbText = await file.text();
          fallbackName = file.name.replace(/\.skb$/i, '');
        } else if (lower.endsWith('.skl')) {
          sklText = await file.text();
        } else if (lower.endsWith('.job')) {
          jobText = await file.text();
        } else if (lower.endsWith('.pub')) {
          pubText = await file.text();
          fallbackName = file.name.replace(/\.pub$/i, '');
        } else if (lower.endsWith('.pul')) {
          pulText = await file.text();
        }
      }

      let lots = [];
      let sourceKind = '';
      if (skbText) {
        lots = parseJabatanSklContent(skbText, sklText, jobText, fallbackName);
        sourceKind = 'Jabatan SKL (.SKB/.SKL)';
      } else if (pubText) {
        lots = parsePubPulContent(pubText, pulText, fileInfoText, fallbackName);
        sourceKind = 'JTB Precomp (.PUB/.PUL)';
      } else {
        setStatus('⚠️ No .SKB (Jabatan SKL) or .PUB (JTB Precomp) file found inside archive.');
        return;
      }

      const totalCorners = virtualBkbs.length;
      const ttCount = virtualBkbs.filter(b => b.markType === 'TT').length;
      const bkbCount = virtualBkbs.filter(b => b.markType === 'BKB').length;
      setStatus(
        `✅ Loaded ${sourceKind} (<b>${loadedJobNo}</b>): <b>${lots.length} lot(s)</b>, <b>${totalCorners} unique corners</b> → ` +
        `<span style="color:#fbbf24;"><b>${ttCount} TT</b> (Tiada Tanda)</span>, ` +
        `<span style="color:#4ade80;"><b>${bkbCount} BKB</b></span>.`
      );
    } catch (err) {
      console.error(err);
      setStatus(`⚠️ Error reading SKL / Precomp file: ${err.message}`);
    }
  }

  // --- 3. Deduplicate Shared Party-Line Vertices & Auto-Classify BKB vs TT (Code 24) ---
  function getSnapTolerance() {
    const inp = document.getElementById('marineSnapTolInput');
    const val = inp ? parseFloat(inp.value) : 2.5;
    return isNaN(val) || val <= 0 ? 2.5 : val;
  }

  function classifySklCornersAgainstRtk() {
    const snapTol = getSnapTolerance();
    const uniqueCorners = [];

    sklLots.forEach(lot => {
      lot.vertices.forEach(v => {
        const existing = uniqueCorners.find(u => Math.hypot(u.e - v.e, u.n - v.n) < 0.005);
        if (existing) {
          if (!existing.lotNos.includes(lot.lotNo)) existing.lotNos.push(lot.lotNo);
          if (!existing.upis.includes(lot.upi)) existing.upis.push(lot.upi);
        } else {
          uniqueCorners.push({
            e: v.e,
            n: v.n,
            lotNos: [lot.lotNo],
            upis: [lot.upi]
          });
        }
      });
    });

    let ttIdx = 1;
    let bkbIdx = 1;

    virtualBkbs = uniqueCorners.map(u => {
      const nearest = findNearestRtkPoint(u.e, u.n);
      let distToRtk = Infinity;
      let bearingDms = '0.0000';
      if (nearest) {
        const inv = inverseGrid(nearest.e, nearest.n, u.e, u.n);
        distToRtk = inv.dist;
        bearingDms = inv.dms;
      }

      const isPhysicallyMarked = (nearest && distToRtk <= snapTol);
      const markType = isPhysicallyMarked ? 'BKB' : 'TT';
      const id = isPhysicallyMarked ? `BKB_${bkbIdx++}` : `TT_${ttIdx++}`;

      return {
        id,
        markType,
        e: Number(u.e.toFixed(3)),
        n: Number(u.n.toFixed(3)),
        lotNo: u.lotNos.join('/'),
        lotNos: u.lotNos,
        upis: u.upis,
        nearestId: nearest ? nearest.id : 'NONE',
        nearestE: nearest ? nearest.e : u.e,
        nearestN: nearest ? nearest.n : u.n,
        bearingDms,
        distM: nearest ? Number(distToRtk.toFixed(3)) : 0
      };
    });
  }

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

  function addVirtualBkb(e, n, customId = null, markType = 'TT') {
    const prefix = markType === 'BKB' ? 'BKB' : 'TT';
    const nextNum = virtualBkbs.filter(b => b.markType === markType).length + 1;
    const id = customId || `${prefix}_${nextNum}`;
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

    const lotVal = (document.getElementById('marineLotNo')?.value || '60001').trim();
    virtualBkbs.push({
      id,
      markType,
      e: Number(e.toFixed(3)),
      n: Number(n.toFixed(3)),
      lotNo: lotVal,
      lotNos: [lotVal],
      upis: [],
      ...tieInfo
    });

    renderLayer();
    updateSidebarUI();
  }

  function setCornerMarkType(index, newType) {
    const item = virtualBkbs[index];
    if (!item) return;
    const targetType = (newType === 'BKB') ? 'BKB' : 'TT';
    item.markType = targetType;
    item.id = item.id.replace(/^(TT|BKB)_/, `${targetType}_`);
    renderLayer(false);
    updateSidebarUI();
  }

  function toggleCornerMarkType(index) {
    const item = virtualBkbs[index];
    if (!item) return;
    setCornerMarkType(index, item.markType === 'TT' ? 'BKB' : 'TT');
  }

  function setAllCornersMarkType(newType) {
    const targetType = (newType === 'BKB') ? 'BKB' : 'TT';
    let counter = 1;
    virtualBkbs.forEach(item => {
      item.markType = targetType;
      item.id = `${targetType}_${counter++}`;
    });
    renderLayer(false);
    updateSidebarUI();
    setStatus(`🔄 Set all ${virtualBkbs.length} corners to <b>${targetType}</b>.`);
  }

  function recomputeAllTies() {
    if (sklLots.length > 0) {
      classifySklCornersAgainstRtk();
      renderLayer(false);
      updateSidebarUI();
      return;
    }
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
    renderLayer(false);
    updateSidebarUI();
  }

  function moveBkb(index, dir) {
    const target = index + dir;
    if (target < 0 || target >= virtualBkbs.length) return;
    const tmp = virtualBkbs[index];
    virtualBkbs[index] = virtualBkbs[target];
    virtualBkbs[target] = tmp;
    renderLayer(false);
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
    renderLayer(false);
    updateSidebarUI();
  }

  // --- 4. Optional Manual Placement Mode ---
  function togglePlaceMode() {
    const mapInst = window.map || window.cadMap;
    if (!mapInst) return;
    placeModeActive = !placeModeActive;

    const btn = document.getElementById('marinePlaceBkbBtn');
    if (placeModeActive) {
      mapInst.getContainer().style.cursor = 'crosshair';
      if (btn) {
        btn.textContent = '🛑 Stop Manual Corner Placement';
        btn.style.background = '#e11d48';
      }
      mapClickHandler = function (ev) {
        const cassini = toCassini(ev.latlng.lat, ev.latlng.lng);
        const selType = document.getElementById('marineManualMarkType')?.value || 'TT';
        addVirtualBkb(cassini.e, cassini.n, null, selType);
        const added = virtualBkbs[virtualBkbs.length - 1];
        setStatus(`📍 Placed <b>${added.id}</b> (${selType}) → tied to <b>${added.nearestId}</b> (${added.distM.toFixed(3)} m)`);
      };
      mapInst.on('click', mapClickHandler);
    } else {
      mapInst.getContainer().style.cursor = '';
      if (btn) {
        btn.textContent = '📍 Manual Map Click';
        btn.style.background = '';
      }
      if (mapClickHandler) {
        mapInst.off('click', mapClickHandler);
        mapClickHandler = null;
      }
    }
  }

  // --- 5. Render 2m RTK Track, Multi-Lot SKL Polygons & Auto-Tie Vectors ---
  function renderLayer(fitBounds = true) {
    const mapInst = window.map || window.cadMap;
    if (!mapInst || typeof L === 'undefined') return;

    if (!layerGroup) {
      layerGroup = L.layerGroup().addTo(mapInst);
    }
    layerGroup.clearLayers();

    const boundsLatLngs = [];

    // 5A. Draw 2m RTK Traverse Polyline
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
      }).bindPopup('<b>RTK Boat/Shore Traverse</b><br>2-meter logged track').addTo(layerGroup);
    }

    rtkPoints.filter(p => p.role === 'TRACK').forEach(pt => {
      const ll = toLatLng(pt.e, pt.n);
      L.circleMarker(ll, {
        radius: 2.2,
        color: '#0284c7',
        fillColor: '#38bdf8',
        fillOpacity: 0.85,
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

    // 5B. Draw SKL Precomp Polygons (.SKB / .PUB)
    const lotPalette = ['#e879f9', '#34d399', '#60a5fa', '#fb7185', '#a78bfa'];
    sklLots.forEach((lot, idx) => {
      const col = lotPalette[idx % lotPalette.length];
      const polyLL = lot.vertices.map(v => {
        const ll = toLatLng(v.e, v.n);
        boundsLatLngs.push(ll);
        return ll;
      });
      if (polyLL.length >= 3) {
        L.polygon(polyLL, {
          color: col,
          weight: 2.2,
          dashArray: '7, 5',
          fillColor: col,
          fillOpacity: 0.10
        }).bindPopup(
          `<b>SKL Lot ${lot.lotNo}</b><br>UPI: ${lot.upi}<br>SKL Area: ${lot.areaM2.toFixed(3)} m²`
        ).addTo(layerGroup);
      }
    });

    // 5C. Draw Classified Corners (TT vs BKB) + Auto-Tie Vectors
    const bkbLatLngs = [];
    virtualBkbs.forEach((bkb, idx) => {
      const bkbLL = toLatLng(bkb.e, bkb.n);
      bkbLatLngs.push(bkbLL);
      boundsLatLngs.push(bkbLL);

      const isTT = bkb.markType === 'TT';
      const codeLabel = isTT ? 'Code 24 (Tiada Tanda)' : 'Code 12 (BKB Physical)';

      if (bkb.nearestId !== 'NONE') {
        const tieLL = toLatLng(bkb.nearestE, bkb.nearestN);
        L.polyline([tieLL, bkbLL], {
          color: isTT ? '#fbbf24' : '#4ade80',
          weight: 1.8,
          dashArray: isTT ? '5, 5' : '2, 4'
        }).bindPopup(
          `<b>${codeLabel} Auto-Tie</b><br>${bkb.nearestId} → ${bkb.id}<br>Bearing: ${bkb.bearingDms}<br>Dist: ${bkb.distM.toFixed(3)} m`
        ).addTo(layerGroup);

        L.circleMarker(tieLL, {
          radius: 4.5,
          color: isTT ? '#fbbf24' : '#4ade80',
          fillColor: '#0f172a',
          fillOpacity: 1,
          weight: 2
        }).addTo(layerGroup);
      }

      const cornerMarker = L.circleMarker(bkbLL, {
        radius: 6,
        color: '#000',
        fillColor: isTT ? '#f59e0b' : '#ef4444',
        fillOpacity: 1,
        weight: 2
      }).addTo(layerGroup);

      cornerMarker.bindPopup(
        `<b>${bkb.id} — ${isTT ? 'Tiada Tanda (TT)' : 'Batu Konkrit Baru (BKB)'}</b><br>` +
        `Lot(s): ${bkb.lotNo || '-'}<br>` +
        `E: ${bkb.e.toFixed(3)}, N: ${bkb.n.toFixed(3)}<br>` +
        `Nearest RTK (2m): <b>${bkb.nearestId}</b><br>Tie: ${bkb.bearingDms} | ${bkb.distM.toFixed(3)} m<br>` +
        `<div style="margin-top:6px;display:flex;gap:4px;">` +
        `<button type="button" onclick="MarineRtkBkb.setCornerMarkType(${idx}, 'TT')" style="padding:2px 6px;font-size:10px;background:${isTT ? '#f59e0b' : '#1e293b'};color:${isTT ? '#000' : '#fff'};border:1px solid #f59e0b;border-radius:4px;cursor:pointer;">Set TT</button>` +
        `<button type="button" onclick="MarineRtkBkb.setCornerMarkType(${idx}, 'BKB')" style="padding:2px 6px;font-size:10px;background:${!isTT ? '#22c55e' : '#1e293b'};color:${!isTT ? '#000' : '#fff'};border:1px solid #22c55e;border-radius:4px;cursor:pointer;">Set BKB</button>` +
        `</div>`
      );
    });

    if (!sklLots.length && bkbLatLngs.length >= 3) {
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

  // --- 6. Export Complete 16-ASCII .ZIP (.FBK, .COR, .COO, .TPS, .LOT, .BDY, SN/*.DAT) ---
  async function build16AsciiZip() {
    if (virtualBkbs.length < 3) {
      alert('Load an SKL (.SKB/.PUB) or place at least 3 marine corners first.');
      return null;
    }
    if (typeof JSZip === 'undefined') {
      alert('JSZip library is required to generate the 16-ASCII .ZIP.');
      return null;
    }

    const jobNo = (document.getElementById('marineJobNo')?.value || loadedJobNo || 'PUJ856_2026').trim();
    const defaultLotNo = (document.getElementById('marineLotNo')?.value || '174619').trim();
    const defaultUpi = `010203000${defaultLotNo.padStart(7, '0')}`;

    const pad = (s, w, right = false) => {
      const str = String(s ?? '');
      return right ? str.padStart(w, ' ') : str.padEnd(w, ' ');
    };

    // 1. Build thinned RTK traverse backbone (keeps PRS, all matched BKB/TT tie nodes, and ~20m chord nodes)
    const usedTieIds = new Set(virtualBkbs.map(b => b.nearestId).filter(id => id && id !== 'NONE'));
    const prsPt = rtkPoints.find(p => p.role === 'PRS') || rtkPoints[0];
    const trackNodes = rtkPoints.filter(p => p.role === 'TRACK');

    const traverseChain = [];
    if (prsPt) {
      traverseChain.push({ id: prsPt.id, e: prsPt.e, n: prsPt.n, type: 'Pkt', fix: true });
    }

    let lastKept = traverseChain[0] || null;
    trackNodes.forEach((pt, idx) => {
      const mustKeep = usedTieIds.has(pt.id) || idx === 0 || idx === trackNodes.length - 1;
      const distFromLast = lastKept ? Math.hypot(pt.e - lastKept.e, pt.n - lastKept.n) : Infinity;
      if (mustKeep || distFromLast >= 20.0) {
        if (!traverseChain.some(t => t.id === pt.id)) {
          const nodeObj = { id: pt.id, e: pt.e, n: pt.n, type: 'Pkt', fix: false };
          traverseChain.push(nodeObj);
          lastKept = nodeObj;
        }
      }
    });

    // Close traverse loop back to PRS
    if (prsPt && traverseChain.length >= 3) {
      traverseChain.push({ id: prsPt.id, e: prsPt.e, n: prsPt.n, type: 'Pkt', fix: true });
    }

    // 2. Collect all active stations (Traverse backbone + Virtual/Physical SKL corners)
    const activeStations = new Map();
    traverseChain.forEach(st => {
      if (!activeStations.has(st.id)) {
        activeStations.set(st.id, st);
      }
    });
    virtualBkbs.forEach(b => {
      activeStations.set(b.id, {
        id: b.id, e: b.e, n: b.n, type: b.markType, fix: false
      });
    });

    // 3. .COR & .COO (Easting first, Northing second — matching js/parsers.js columns 60-72 & 72-84)
    const corLines = [];
    const cooLines = [];
    activeStations.forEach(st => {
      const fixFlag = st.fix ? '!' : ' ';
      corLines.push(`${pad(jobNo, 30)}${pad(st.id, 10)}${pad(st.type, 20)}${pad(st.e.toFixed(3), 12)}${pad(st.n.toFixed(3), 12)}4         ${fixFlag}`);
      cooLines.push(`${pad(jobNo, 30)}${pad(st.id, 10)}${pad(st.type, 20)}${pad(st.e.toFixed(3), 12)}${pad(st.n.toFixed(3), 12)}4         ${fixFlag}`);
    });

    // 4. .FBK (Code 11 orientation, Code 12 traverse Pkt->Pkt legs, Code 24/12 ties, Code 16 lot perimeter)
    const fbkLines = [];
    if (traverseChain.length >= 2) {
      const inv0 = inverseGrid(traverseChain[0].e, traverseChain[0].n, traverseChain[1].e, traverseChain[1].n);
      fbkLines.push(
        `${pad(jobNo, 60)}${pad(traverseChain[0].id, 10)}${pad('Pkt', 20)}${pad(traverseChain[1].id, 10)}${pad('Pkt', 20)}` +
        `0.0000  0.0000  ${pad(inv0.dms, 8)}${pad(inv0.dms, 8)}${pad(inv0.dms, 8)}90.0000 270.0000` +
        `${pad(inv0.dist.toFixed(3), 10)}${pad(inv0.dist.toFixed(3), 10)}${pad(inv0.dist.toFixed(3), 10)}2026120809000011`
      );
    }

    // Write Traverse Legs (Pkt -> Pkt, Code 12) so Workbench plots the cyan Terabas circuit
    for (let i = 0; i < traverseChain.length - 1; i++) {
      const t1 = traverseChain[i];
      const t2 = traverseChain[i + 1];
      const invT = inverseGrid(t1.e, t1.n, t2.e, t2.n);
      fbkLines.push(
        `${pad(jobNo, 60)}${pad(t1.id, 10)}${pad('Pkt', 20)}${pad(t2.id, 10)}${pad('Pkt', 20)}` +
        `0.0000  0.0000  ${pad(invT.dms, 8)}${pad(invT.dms, 8)}${pad(invT.dms, 8)}90.0000 270.0000` +
        `${pad(invT.dist.toFixed(3), 10)}${pad(invT.dist.toFixed(3), 10)}${pad(invT.dist.toFixed(3), 10)}2026120809050012`
      );
    }

    // Radiation ties from nearest 2m RTK station -> each corner (Code 24 for TT, Code 12 for BKB)
    virtualBkbs.forEach(bkb => {
      if (bkb.nearestId && bkb.nearestId !== 'NONE') {
        const obsCode = bkb.markType === 'TT' ? '24' : '12';
        fbkLines.push(
          `${pad(jobNo, 60)}${pad(bkb.nearestId, 10)}${pad('Pkt', 20)}${pad(bkb.id, 10)}${pad(bkb.markType, 20)}` +
          `0.0000  0.0000  ${pad(bkb.bearingDms, 8)}${pad(bkb.bearingDms, 8)}${pad(bkb.bearingDms, 8)}90.0000 270.0000` +
          `${pad(bkb.distM.toFixed(3), 10)}${pad(bkb.distM.toFixed(3), 10)}${pad(bkb.distM.toFixed(3), 10)}20261208091500${obsCode}`
        );
      }
    });

    // 5. .TPS (T,1 Traverse Circuit + L Lot Blocks + K Control Block in Easting, Northing)
    const bdyLines = [];
    const tpsLines = [];
    const lotLines = [];
    let totalAreaM2 = 0;

    if (traverseChain.length >= 2) {
      tpsLines.push('T,1', traverseChain.map(t => t.id).join(','), 'END');
    }

    if (sklLots.length > 0) {
      sklLots.forEach(lot => {
        const lotCorners = lot.vertices.map(v => {
          return virtualBkbs.find(b => Math.hypot(b.e - v.e, b.n - v.n) < 0.005) || {
            id: 'UNK', markType: 'TT', e: v.e, n: v.n
          };
        });
        if (lotCorners.length < 3) return;

        const upi = lot.upi || defaultUpi;
        const negeri = upi.slice(0, 2) || '01';
        const daerah = upi.slice(2, 4) || '02';
        const mukim = upi.slice(4, 6) || '03';
        const seksyen = upi.slice(6, 9) || '000';
        const lotLoopIds = [];

        for (let i = 0; i < lotCorners.length; i++) {
          const a = lotCorners[i];
          const b = lotCorners[(i + 1) % lotCorners.length];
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
        lotLoopIds.push(lotCorners[0].id);

        const areaM2 = lot.areaM2 || computeShoelaceArea(lotCorners);
        totalAreaM2 += areaM2;
        const cx = lotCorners.reduce((s, p) => s + p.e, 0) / lotCorners.length;
        const cy = lotCorners.reduce((s, p) => s + p.n, 0) / lotCorners.length;

        tpsLines.push(`L,${lot.lotNo},${negeri},${daerah},${mukim},${seksyen},${areaM2.toFixed(3)}`, lotLoopIds.join(','), 'END');
        lotLines.push(`${pad(upi, 16)}${pad(cx.toFixed(3), 12)}${pad(cy.toFixed(3), 12)}${pad(areaM2.toFixed(3), 16)}M`);
      });
    } else {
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
          `${pad(defaultUpi, 16)}${pad(a.markType, 13)}${pad(a.id, 10)}${pad(a.e.toFixed(3), 12)}${pad(a.n.toFixed(3), 12)}` +
          `P${pad(inv.dms, 10)}${pad(inv.dist.toFixed(3), 10)}M  ${pad(b.markType, 13)}${pad(b.id, 10)}${pad(b.e.toFixed(3), 12)}${pad(b.n.toFixed(3), 12)}P11 0             0`
        );
      }
      lotLoopIds.push(virtualBkbs[0].id);
      totalAreaM2 = computeShoelaceArea(virtualBkbs);
      const cx = virtualBkbs.reduce((s, p) => s + p.e, 0) / virtualBkbs.length;
      const cy = virtualBkbs.reduce((s, p) => s + p.n, 0) / virtualBkbs.length;
      tpsLines.push(`L,${defaultLotNo},01,02,03,000,${totalAreaM2.toFixed(3)}`, lotLoopIds.join(','), 'END');
      lotLines.push(`${pad(defaultUpi, 16)}${pad(cx.toFixed(3), 12)}${pad(cy.toFixed(3), 12)}${pad(totalAreaM2.toFixed(3), 16)}M`);
    }

    if (prsPt) {
      tpsLines.push(`K,${prsPt.id},P`, `${prsPt.e.toFixed(3)},${prsPt.n.toFixed(3)},Pkt,,,M`, 'END');
    }

    // 6. Star*Net .DAT (Easting Northing order matching js/parsers.js loadStarNetBlockFile)
    const datLines = [`# Generated by JUPEM Johor Workbench — Marine RTK (2m) + SKL Auto-Tie`];
    activeStations.forEach(st => {
      const fixTokens = st.fix ? '! !' : '';
      datLines.push(`C ${pad(st.id, 18)} ${st.e.toFixed(3)} ${st.n.toFixed(3)} ${fixTokens} #${st.type}`);
    });
    for (let i = 0; i < traverseChain.length - 1; i++) {
      const t1 = traverseChain[i];
      const t2 = traverseChain[i + 1];
      const invT = inverseGrid(t1.e, t1.n, t2.e, t2.n);
      const bgDash = invT.dms.replace('.', '-').replace(/(\d{2})(\d{2})$/, '$1-$2');
      datLines.push(`B ${t1.id}-${t2.id} ${bgDash} 10 #Pkt`);
      datLines.push(`D ${t1.id}-${t2.id} ${invT.dist.toFixed(3)} 0.010`);
    }
    virtualBkbs.forEach(bkb => {
      if (bkb.nearestId && bkb.nearestId !== 'NONE') {
        const bgDash = bkb.bearingDms.replace('.', '-').replace(/(\d{2})(\d{2})$/, '$1-$2');
        datLines.push(`B ${bkb.nearestId}-${bkb.id} ${bgDash} 10 #${bkb.markType}`);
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
    return { blob, fileName: `${base}_MARINE_16ASCII.zip`, areaM2: totalAreaM2 };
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
    setStatus(`📦 Exported <b>${res.fileName}</b> (Total Area: ${res.areaM2.toFixed(2)} m²).`);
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
      listEl.innerHTML = `<div style="color:#94a3b8;font-size:11px;padding:8px;text-align:center;">Upload <b>RTK CSV (2m)</b> &amp; <b>SKL.zip (.SKB) / PRECOMPASCII.zip (.PUB)</b> above to auto-classify corners &amp; ties.</div>`;
    } else {
      listEl.innerHTML = virtualBkbs.map((b, idx) => {
        const isTT = b.markType === 'TT';
        const badgeColor = isTT ? '#f59e0b' : '#22c55e';
        return `
        <div style="background:#151924;border:1px solid #2a3142;border-radius:6px;padding:7px 9px;margin-bottom:6px;font-size:11px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div style="display:flex;align-items:center;gap:6px;">
              <strong style="color:${badgeColor};">${idx + 1}. ${b.id}</strong>
              <select onchange="MarineRtkBkb.setCornerMarkType(${idx}, this.value)" style="font-size:10px;padding:1px 4px;border-radius:4px;border:1px solid ${badgeColor};background:#0d111b;color:${badgeColor};font-weight:700;cursor:pointer;">
                <option value="TT" ${isTT ? 'selected' : ''}>TT (Tiada Tanda)</option>
                <option value="BKB" ${!isTT ? 'selected' : ''}>BKB (Physical)</option>
              </select>
            </div>
            <div>
              <button type="button" onclick="MarineRtkBkb.moveBkb(${idx}, -1)" style="padding:1px 5px;">↑</button>
              <button type="button" onclick="MarineRtkBkb.moveBkb(${idx}, 1)" style="padding:1px 5px;">↓</button>
              <button type="button" onclick="MarineRtkBkb.removeBkb(${idx})" style="padding:1px 5px;color:#f87171;">✕</button>
            </div>
          </div>
          <div style="color:#cbd5e1;margin-top:3px;">Cassini: <b>${b.e.toFixed(3)}</b>, <b>${b.n.toFixed(3)}</b> ${b.lotNo ? `<span style="color:#94a3b8;">(Lot ${b.lotNo})</span>` : ''}</div>
          <div style="color:#38bdf8;margin-top:2px;">↳ Nearest 2m RTK: <b>${b.nearestId}</b> | Bg ${b.bearingDms} | ${b.distM.toFixed(3)} m</div>
        </div>`;
      }).join('');
    }

    if (areaEl) {
      if (sklLots.length > 0) {
        const totArea = sklLots.reduce((s, l) => s + l.areaM2, 0);
        const ttCount = virtualBkbs.filter(b => b.markType === 'TT').length;
        const bkbCount = virtualBkbs.filter(b => b.markType === 'BKB').length;
        areaEl.innerHTML = `SKL Lots: <b>${sklLots.length}</b> | Area: <b>${totArea.toFixed(2)} m²</b> | <b>${ttCount} TT</b>, <b>${bkbCount} BKB</b>`;
      } else if (virtualBkbs.length >= 3) {
        const area = computeShoelaceArea(virtualBkbs);
        areaEl.innerHTML = `Marine Lot Area: <b>${area.toFixed(2)} m²</b> (${(area / 10000).toFixed(4)} ha)`;
      } else {
        areaEl.innerHTML = `Awaiting SKL (.SKB/.PUB) or ≥ 3 corners (${virtualBkbs.length}/3)`;
      }
    }
  }

  return {
    parseRtkCsv,
    handleCsvUpload,
    handlePrecompUpload,
    parseJabatanSklContent,
    parsePubPulContent,
    recomputeAllTies,
    setCornerMarkType,
    setAllCornersMarkType,
    toggleCornerMarkType,
    addVirtualBkb,
    removeBkb,
    moveBkb,
    autoOrderClockwise,
    togglePlaceMode,
    renderLayer,
    build16AsciiZip,
    download16AsciiZip,
    getState: () => ({ rtkPoints, gcpSummary, sklLots, virtualBkbs })
  };
})();
