/* ==========================================================================
   JUPEM JOHOR WORKBENCH — BATCH B1 GENERATOR (16-ASCII -> LANDEDXML -> B1)
   Mirrors strataXML -> B4 batch generation for Landed Cadastral Surveys
   ========================================================================== */

const BatchB1Generator = (function () {
  const STANDARD_SCALES = [250, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000];

  let batchState = {
    sheets: [],          // Array of B1 sheet objects compiled from lotPolygons
    activeIndex: 0,      // Currently previewed B1 sheet index
    landedXmlString: '', // Compiled LandedXML string
    globalMeta: {
      negeri: 'JOHOR',
      daerah: '',
      mukim: '',
      seksyen: '000',
      paNo: '',
      tarikh: new Date().toLocaleDateString('ms-MY', { day: '2-digit', month: '2-digit', year: 'numeric' }),
      pelukis: 'CPDG JUPEM JOHOR'
    }
  };

  /* ------------------------------------------------------------------------
     1. COMPILE 16-ASCII WORKBENCH STATE -> UNIFIED LANDEDXML & BATCH SHEETS
     ------------------------------------------------------------------------ */
  function compileFromWorkbench() {
    const srcLots = (typeof lotPolygons !== 'undefined' && Array.isArray(lotPolygons)) ? lotPolygons : [];
    const srcPoints = (typeof points !== 'undefined' && Array.isArray(points)) ? points : [];
    const srcLegs = (typeof legs !== 'undefined' && Array.isArray(legs)) ? legs : [];

    // Pull metadata from DOM if available
    const jobNo = (document.getElementById('crmConvJobNo')?.value ||
                   document.getElementById('jobNoDisplay')?.innerText ||
                   'PUJ_2026').trim();
    const paInput = (document.getElementById('lotPaInput')?.value || '').trim();
    if (paInput && !batchState.globalMeta.paNo) batchState.globalMeta.paNo = paInput;

    // Parse Mukim / Daerah from first UPI if formatted as 13-digit JUPEM UPI (SSDDMMSSLLLLL)
    if (srcLots.length > 0 && srcLots[0].upi && srcLots[0].upi.length >= 9) {
      const u = srcLots[0].upi;
      if (!batchState.globalMeta.daerah) batchState.globalMeta.daerah = u.substring(2, 4);
      if (!batchState.globalMeta.mukim) batchState.globalMeta.mukim = u.substring(4, 6);
      batchState.globalMeta.seksyen = u.substring(6, 9);
    }

    // Collect PO prior-lot labels from Code 26 / 'po' layer lines
    const poRefs = new Set();
    srcLegs.forEach(l => {
      if ((l.layer === 'po' || String(l.obsCode) === '26') && l.note) {
        poRefs.add(l.note.trim());
      }
    });

    batchState.sheets = srcLots.map((lot, idx) => {
      const rawNodes = (lot.nodes || []).slice();
      // Remove duplicate closing node if closed loop
      if (rawNodes.length > 1 && rawNodes[0] === rawNodes[rawNodes.length - 1]) {
        rawNodes.pop();
      }

      const vertices = rawNodes.map(id => srcPoints.find(p => p.id === id)).filter(Boolean);
      const areaSqM = computeShoelaceArea(vertices);
      const legsList = computeClockwiseLegs(vertices, srcLegs);
      const autoScale = computeOptimalMetricScale(vertices);

      // Extract Lot/PT number from UPI or label
      let lotNo = lot.label || `LOT ${idx + 1}`;
      if (lot.upi && lot.upi.length >= 10) {
        const parsedLot = lot.upi.substring(9).replace(/^0+/, '');
        if (parsedLot) lotNo = `LOT ${parsedLot}`;
      }

      // Detect adjoining lots from NDCDB blockState (if loaded) or fallback to PO refs
      const adjoiners = detectBatchAdjoiners(vertices, lotNo, Array.from(poRefs));

      return {
        index: idx,
        upi: lot.upi || `010000000${String(idx + 1).padStart(4, '0')}`,
        lotNo: lotNo,
        hakmilikNo: lot.hakmilikNo || `GRN / HSD ____`,
        paNo: lot.paNo || batchState.globalMeta.paNo || 'PA ______',
        scale: autoScale,
        areaSqM: areaSqM,
        areaHa: areaSqM / 10000,
        areaEk: areaSqM / 4046.8564224,
        vertices: vertices,
        legs: legsList,
        adjoiners: adjoiners,
        selected: true
      };
    });

    batchState.activeIndex = 0;
    batchState.landedXmlString = buildLandedXmlString(jobNo, batchState.globalMeta, batchState.sheets);
    return batchState;
  }

  function computeShoelaceArea(verts) {
    if (!verts || verts.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < verts.length; i++) {
      const j = (i + 1) % verts.length;
      sum += (verts[i].e * verts[j].n) - (verts[j].e * verts[i].n);
    }
    return Math.abs(sum) / 2.0;
  }

  function computeClockwiseLegs(verts, srcLegs) {
    const out = [];
    if (!verts || verts.length < 2) return out;

    for (let i = 0; i < verts.length; i++) {
      const p1 = verts[i];
      const p2 = verts[(i + 1) % verts.length];
      const dE = p2.e - p1.e;
      const dN = p2.n - p1.n;
      const dist = Math.hypot(dE, dN);
      const decDeg = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;

      let deg = Math.floor(decDeg);
      const remMin = (decDeg - deg) * 60;
      let min = Math.floor(remMin);
      let sec = Math.round((remMin - min) * 60);
      if (sec === 60) { sec = 0; min += 1; }
      if (min === 60) { min = 0; deg = (deg + 1) % 360; }

      // Check if an exact observed/PO leg exists for source traceability
      const matchedLeg = srcLegs.find(l =>
        (l.from === p1.id && l.to === p2.id) || (l.from === p2.id && l.to === p1.id)
      );

      out.push({
        from: p1.id,
        to: p2.id,
        fromMark: (p1.markType || 'BKB').toUpperCase(),
        toMark: (p2.markType || 'BKB').toUpperCase(),
        deg, min, sec,
        bearingText: `${deg}° ${String(min).padStart(2, '0')}' ${String(sec).padStart(2, '0')}"`,
        dist: dist,
        distText: dist.toFixed(3),
        sourceLayer: matchedLeg ? (matchedLeg.layer || 'lot') : 'computed'
      });
    }
    return out;
  }

  function computeOptimalMetricScale(verts) {
    if (!verts || verts.length === 0) return 1000;
    const xs = verts.map(v => v.e);
    const ys = verts.map(v => v.n);
    const spanE = Math.max(...xs) - Math.min(...xs);
    const spanN = Math.max(...ys) - Math.min(...ys);

    // B1 drawing frame inner box is approx 165mm (W) x 175mm (H) on A4 Portrait
    const targetW_m = 0.145; // leave 10% margin for adjoiner labels
    const targetH_m = 0.155;
    const rawScale = Math.max(spanE / targetW_m, spanN / targetH_m, 100);

    for (let s of STANDARD_SCALES) {
      if (s >= rawScale) return s;
    }
    return 10000;
  }

  function detectBatchAdjoiners(verts, currentLotNo, poRefs) {
    const labels = [];
    if (!verts || verts.length === 0) return { north: '', south: '', east: '', west: '' };

    const minE = Math.min(...verts.map(v => v.e));
    const maxE = Math.max(...verts.map(v => v.e));
    const minN = Math.min(...verts.map(v => v.n));
    const maxN = Math.max(...verts.map(v => v.n));
    const pad = Math.max(maxE - minE, maxN - minN) * 0.35 + 15;

    // Query NDCDB blockState if loaded in workbench
    if (typeof blockState !== 'undefined' && blockState && Array.isArray(blockState.stations)) {
      blockState.stations.forEach(st => {
        if (st.e >= minE - pad && st.e <= maxE + pad && st.n >= minN - pad && st.n <= maxN + pad) {
          if (st.lotLabel && st.lotLabel !== currentLotNo && !labels.includes(st.lotLabel)) {
            labels.push(st.lotLabel);
          }
        }
      });
    }

    // Fallback / supplement with PO references
    poRefs.forEach(ref => {
      if (!labels.includes(ref)) labels.push(ref);
    });

    return {
      north: labels[0] || 'LOT BERSEBELAHAN',
      east: labels[1] || 'REZAB JALAN',
      south: labels[2] || '',
      west: labels[3] || ''
    };
  }

  function buildLandedXmlString(jobNo, meta, sheets) {
    const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<LandedSurvey schemaVersion="1.0" crs="GDM2000_Johor_Cassini" generatedBy="JUPEM_Johor_Workbench">\n`;
    xml += `  <ProjectHeader>\n`;
    xml += `    <FailKerja>${esc(jobNo)}</FailKerja>\n`;
    xml += `    <Negeri>${esc(meta.negeri)}</Negeri>\n`;
    xml += `    <Daerah>${esc(meta.daerah)}</Daerah>\n`;
    xml += `    <Mukim>${esc(meta.mukim)}</Mukim>\n`;
    xml += `    <PelanAkuiNo>${esc(meta.paNo)}</PelanAkuiNo>\n`;
    xml += `    <TotalLots>${sheets.length}</TotalLots>\n`;
    xml += `  </ProjectHeader>\n`;
    xml += `  <Lots>\n`;

    sheets.forEach(sh => {
      xml += `    <Lot upi="${esc(sh.upi)}" lotNo="${esc(sh.lotNo)}" hakmilikNo="${esc(sh.hakmilikNo)}" scale="1:${sh.scale}">\n`;
      xml += `      <Area sqMeters="${sh.areaSqM.toFixed(3)}" hectares="${sh.areaHa.toFixed(4)}" acres="${sh.areaEk.toFixed(4)}" />\n`;
      xml += `      <Vertices>\n`;
      sh.vertices.forEach((v, i) => {
        xml += `        <Vertex seq="${i + 1}" id="${esc(v.id)}" mark="${esc(v.markType || 'BKB')}" easting="${v.e.toFixed(3)}" northing="${v.n.toFixed(3)}" />\n`;
      });
      xml += `      </Vertices>\n`;
      xml += `      <BoundaryLegs>\n`;
      sh.legs.forEach((lg, i) => {
        xml += `        <Leg seq="${i + 1}" from="${esc(lg.from)}" to="${esc(lg.to)}" bearing="${esc(lg.bearingText)}" distance="${lg.distText}" />\n`;
      });
      xml += `      </BoundaryLegs>\n`;
      xml += `      <Adjoiners north="${esc(sh.adjoiners.north)}" east="${esc(sh.adjoiners.east)}" south="${esc(sh.adjoiners.south)}" west="${esc(sh.adjoiners.west)}" />\n`;
      xml += `    </Lot>\n`;
    });

    xml += `  </Lots>\n`;
    xml += `</LandedSurvey>\n`;
    return xml;
  }

  /* ------------------------------------------------------------------------
     2. RENDER OFFICIAL JUPEM B1 (PELAN HAKMILIK) SHEET ON A4 PORTRAIT CANVAS
     ------------------------------------------------------------------------ */
  function renderB1SheetToCanvas(canvas, sheet, meta) {
    if (!canvas || !sheet) return;
    // A4 Portrait at 150 DPI for crisp preview (1240 x 1754 px), scales cleanly to 300 DPI for PDF
    const W = 1240;
    const H = 1754;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // White B1 Form Paper Background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    // Outer & Inner JUPEM B1 Frame Borders
    const margin = 58;
    const frameW = W - margin * 2;
    const frameH = H - margin * 2;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 3;
    ctx.strokeRect(margin, margin, frameW, frameH);

    // Top Header Banner (JADUAL / BORANG B1 — PELAN HAKMILIK)
    const headerH = 115;
    ctx.lineWidth = 2;
    ctx.strokeRect(margin, margin, frameW, headerH);

    ctx.fillStyle = '#111111';
    ctx.font = 'bold 24px "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.fillText('PELAN HAKMILIK (BORANG B1)', W / 2, margin + 38);

    ctx.font = 'bold 17px "Times New Roman", serif';
    ctx.fillText(`NEGERI ${meta.negeri.toUpperCase()}   •   DAERAH: ${meta.daerah || '____'}   •   MUKIM: ${meta.mukim || '____'}`, W / 2, margin + 68);

    ctx.font = '15px "Times New Roman", serif';
    ctx.fillText(`NO. HAKMILIK: ${sheet.hakmilikNo}      |      NO. LOT: ${sheet.lotNo}      |      PELAN AKUI NO.: ${sheet.paNo}`, W / 2, margin + 96);

    // Map Plotting Box (Middle Section)
    const mapTop = margin + headerH;
    const footerH = 225;
    const mapH = frameH - headerH - footerH;
    ctx.strokeRect(margin, mapTop, frameW, mapH);

    // Compute metric scale conversion (1 meter in ground -> pixels on A4 canvas)
    // A4 width is 210mm = 0.210m -> W = 1240 px => 1 paper meter = 1240 / 0.210 = 5904.76 px
    const pxPerPaperMeter = W / 0.210;
    const pxPerGroundMeter = pxPerPaperMeter / sheet.scale;

    const verts = sheet.vertices;
    if (verts.length >= 3) {
      const minE = Math.min(...verts.map(v => v.e));
      const maxE = Math.max(...verts.map(v => v.e));
      const minN = Math.min(...verts.map(v => v.n));
      const maxN = Math.max(...verts.map(v => v.n));
      const midE = (minE + maxE) / 2;
      const midN = (minN + maxN) / 2;

      const mapCenterX = margin + frameW / 2;
      const mapCenterY = mapTop + mapH / 2;

      const toCanvasXY = (e, n) => ({
        x: mapCenterX + (e - midE) * pxPerGroundMeter,
        y: mapCenterY - (n - midN) * pxPerGroundMeter
      });

      ctx.save();
      ctx.beginPath();
      ctx.rect(margin + 2, mapTop + 2, frameW - 4, mapH - 4);
      ctx.clip();

      // Subtle Johor Cassini Grid Ticks
      const gridStep = sheet.scale <= 500 ? 10 : (sheet.scale <= 1500 ? 25 : (sheet.scale <= 3000 ? 50 : 100));
      const startGridE = Math.floor((midE - (frameW / 2) / pxPerGroundMeter) / gridStep) * gridStep;
      const endGridE = Math.ceil((midE + (frameW / 2) / pxPerGroundMeter) / gridStep) * gridStep;
      const startGridN = Math.floor((midN - (mapH / 2) / pxPerGroundMeter) / gridStep) * gridStep;
      const endGridN = Math.ceil((midN + (mapH / 2) / pxPerGroundMeter) / gridStep) * gridStep;

      ctx.strokeStyle = '#9ca3af';
      ctx.lineWidth = 1;
      ctx.font = '11px monospace';
      ctx.fillStyle = '#4b5563';

      for (let ge = startGridE; ge <= endGridE; ge += gridStep) {
        const pt = toCanvasXY(ge, midN);
        ctx.beginPath();
        ctx.moveTo(pt.x, mapTop);
        ctx.lineTo(pt.x, mapTop + 10);
        ctx.moveTo(pt.x, mapTop + mapH - 10);
        ctx.lineTo(pt.x, mapTop + mapH);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillText(`${ge.toFixed(0)}E`, pt.x, mapTop + 22);
      }
      for (let gn = startGridN; gn <= endGridN; gn += gridStep) {
        const pt = toCanvasXY(midE, gn);
        ctx.beginPath();
        ctx.moveTo(margin, pt.y);
        ctx.lineTo(margin + 10, pt.y);
        ctx.moveTo(margin + frameW - 10, pt.y);
        ctx.lineTo(margin + frameW, pt.y);
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.fillText(`${gn.toFixed(0)}N`, margin + 14, pt.y + 4);
      }

      // Draw Lot Polygon (Official JUPEM Red Boundary #d92626)
      const canvasPts = verts.map(v => toCanvasXY(v.e, v.n));
      ctx.beginPath();
      canvasPts.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(217, 38, 38, 0.04)';
      ctx.fill();
      ctx.strokeStyle = '#d92626';
      ctx.lineWidth = 3.2;
      ctx.stroke();

      // Draw Rotated Bearing & Distance Labels Along Each Boundary Side
      sheet.legs.forEach((leg, i) => {
        const c1 = canvasPts[i];
        const c2 = canvasPts[(i + 1) % canvasPts.length];
        const mx = (c1.x + c2.x) / 2;
        const my = (c1.y + c2.y) / 2;
        const dx = c2.x - c1.x;
        const dy = c2.y - c1.y;
        const lenPx = Math.hypot(dx, dy);
        if (lenPx < 36) return;

        let angle = Math.atan2(dy, dx);
        if (angle > Math.PI / 2 || angle < -Math.PI / 2) {
          angle += Math.PI;
        }

        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(angle);
        ctx.textAlign = 'center';
        ctx.fillStyle = '#111111';
        ctx.font = 'bold 14px "Courier New", monospace';
        ctx.fillText(leg.bearingText, 0, -8);
        ctx.font = '14px "Courier New", monospace';
        ctx.fillText(leg.distText, 0, 18);
        ctx.restore();
      });

      // Draw Boundary Stones (BKB = Filled Red/Black Circle, BKL = Open Circle) & Station IDs
      canvasPts.forEach((pt, i) => {
        const v = verts[i];
        const isBkb = (v.markType || '').toUpperCase().includes('BKB') || (v.markType || '').toUpperCase().includes('PKB');
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
        if (isBkb) {
          ctx.fillStyle = '#d92626';
          ctx.fill();
          ctx.strokeStyle = '#111111';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        } else {
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#111111';
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }

        ctx.fillStyle = '#111111';
        ctx.font = 'bold 13px Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${v.id} (${isBkb ? 'BKB' : 'BKL'})`, pt.x + 9, pt.y - 6);
      });

      // Center JUPEM Lot Area Stamp
      ctx.textAlign = 'center';
      ctx.fillStyle = '#d92626';
      ctx.font = 'bold 24px "Times New Roman", serif';
      ctx.fillText(sheet.lotNo, mapCenterX, mapCenterY - 26);

      ctx.fillStyle = '#111111';
      ctx.font = 'bold 18px "Times New Roman", serif';
      ctx.fillText(`${sheet.areaSqM.toFixed(1)} m²`, mapCenterX, mapCenterY + 2);
      ctx.font = '16px "Times New Roman", serif';
      ctx.fillText(`${sheet.areaHa.toFixed(4)} ha`, mapCenterX, mapCenterY + 24);
      ctx.fillText(`(${sheet.areaEk.toFixed(4)} ek)`, mapCenterX, mapCenterY + 46);

      // Surrounding Adjoiner Labels (Lot Bersebelahan / Rezab Jalan)
      ctx.fillStyle = '#374151';
      ctx.font = 'italic bold 16px "Times New Roman", serif';
      if (sheet.adjoiners.north) ctx.fillText(sheet.adjoiners.north, mapCenterX, mapTop + 56);
      if (sheet.adjoiners.south) ctx.fillText(sheet.adjoiners.south, mapCenterX, mapTop + mapH - 34);
      if (sheet.adjoiners.east) {
        ctx.save();
        ctx.translate(margin + frameW - 42, mapCenterY);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(sheet.adjoiners.east, 0, 0);
        ctx.restore();
      }
      if (sheet.adjoiners.west) {
        ctx.save();
        ctx.translate(margin + 42, mapCenterY);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(sheet.adjoiners.west, 0, 0);
        ctx.restore();
      }

      // North Arrow (Top-Right of Map Frame)
      const naX = margin + frameW - 65;
      const naY = mapTop + 85;
      ctx.strokeStyle = '#111111';
      ctx.fillStyle = '#111111';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(naX, naY + 35);
      ctx.lineTo(naX, naY - 35);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(naX, naY - 38);
      ctx.lineTo(naX - 9, naY - 16);
      ctx.lineTo(naX + 9, naY - 16);
      ctx.closePath();
      ctx.fill();
      ctx.font = 'bold 18px "Times New Roman", serif';
      ctx.fillText('U', naX, naY - 46);

      ctx.restore();
    }

    // Bottom B1 Title Block & Certification Footer
    const footTop = mapTop + mapH;
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 2;
    ctx.strokeRect(margin, footTop, frameW, footerH);

    // Split footer into Left (Legend & Scale) and Right (Pengesahan Pengarah Ukur)
    const splitX = margin + frameW * 0.48;
    ctx.beginPath();
    ctx.moveTo(splitX, footTop);
    ctx.lineTo(splitX, footTop + footerH);
    ctx.stroke();

    // Left Footer: Scale, UPI, Legend
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'left';
    ctx.font = 'bold 16px "Times New Roman", serif';
    ctx.fillText(`SKALA: 1 : ${sheet.scale.toLocaleString()}`, margin + 18, footTop + 34);
    ctx.font = '14px "Times New Roman", serif';
    ctx.fillText(`UPI: ${sheet.upi}`, margin + 18, footTop + 60);
    ctx.fillText(`UNJURAN: CASSINI-SOLDNER JOHOR (GDM2000)`, margin + 18, footTop + 84);

    // Legend symbols
    ctx.beginPath();
    ctx.arc(margin + 26, footTop + 114, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#d92626';
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#111111';
    ctx.fillText('BKB — Batu Konkrit Baru', margin + 40, footTop + 119);

    ctx.beginPath();
    ctx.arc(margin + 26, footTop + 142, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#111111';
    ctx.fillText('BKL — Batu Konkrit Lama', margin + 40, footTop + 147);

    // Metric Scale Bar
    const barPx = 0.05 * pxPerPaperMeter; // 50mm bar on A4
    const barGroundM = 0.05 * sheet.scale;
    ctx.fillStyle = '#111111';
    ctx.fillRect(margin + 18, footTop + 174, barPx / 2, 7);
    ctx.strokeRect(margin + 18, footTop + 174, barPx, 7);
    ctx.font = '12px Arial, sans-serif';
    ctx.fillText('0', margin + 15, footTop + 198);
    ctx.fillText(`${(barGroundM / 2).toFixed(1)}m`, margin + 18 + barPx / 2 - 12, footTop + 198);
    ctx.fillText(`${barGroundM.toFixed(1)}m`, margin + 18 + barPx - 14, footTop + 198);

    // Right Footer: Certification Block
    ctx.textAlign = 'center';
    const rightCenterX = splitX + (margin + frameW - splitX) / 2;
    ctx.font = 'italic 14px "Times New Roman", serif';
    ctx.fillText('Saya memperakui bahawa pelan ini adalah salinan', rightCenterX, footTop + 34);
    ctx.fillText(`yang benar daripada Pelan Akui No. ${sheet.paNo}`, rightCenterX, footTop + 54);
    ctx.fillText(`yang disimpan di pejabat saya.`, rightCenterX, footTop + 74);

    ctx.font = 'bold 14px "Times New Roman", serif';
    ctx.fillText('...........................................................................', rightCenterX, footTop + 145);
    ctx.fillText('b.p. Pengarah Ukur dan Pemetaan Johor', rightCenterX, footTop + 168);
    ctx.font = '13px "Times New Roman", serif';
    ctx.fillText(`Tarikh: ${meta.tarikh}`, rightCenterX, footTop + 194);
  }

  /* ------------------------------------------------------------------------
     3. BATCH UI MODAL CONTROLLER & MULTI-PAGE PDF / LANDEDXML EXPORTS
     ------------------------------------------------------------------------ */
  function openBatchB1Modal() {
    compileFromWorkbench();
    if (batchState.sheets.length === 0) {
      if (typeof showToast === 'function') {
        showToast('Sila muat naik fail 16-ASCII / bentuk poligon lot terlebih dahulu.', 'warning');
      } else {
        alert('Please load a 16-ASCII survey with at least one lot polygon first.');
      }
      return;
    }

    ensureModalExists();
    populateBatchTable();
    selectPreviewSheet(0);
    document.getElementById('batchB1Modal').style.display = 'flex';
  }

  function closeBatchB1Modal() {
    const el = document.getElementById('batchB1Modal');
    if (el) el.style.display = 'none';
  }

  function ensureModalExists() {
    if (document.getElementById('batchB1Modal')) return;
    const modalHtml = `
    <div id="batchB1Modal" class="modal-overlay" style="display:none; z-index:2600; align-items:center; justify-content:center;">
      <div style="background:#141722; border:1px solid #2b3145; border-radius:10px; width:95vw; max-width:1320px; height:90vh; display:flex; flex-direction:column; overflow:hidden; color:#e5e7eb; box-shadow:0 20px 50px rgba(0,0,0,0.75);">
        <!-- Header -->
        <div style="padding:12px 18px; background:#0d1017; border-bottom:1px solid #2b3145; display:flex; justify-content:space-between; align-items:center;">
          <div>
            <span style="background:#d92626; color:#fff; font-size:11px; font-weight:800; padding:3px 8px; border-radius:4px; margin-right:8px;">BATCH B1 ENGINE</span>
            <strong style="font-size:15px; color:#fff;">16-ASCII ➔ LandedXML ➔ Batch Pelan Hakmilik (B1)</strong>
            <span id="b1LotCounterBadge" style="margin-left:10px; font-size:12px; color:#00f2ff;"></span>
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="primary-btn" onclick="BatchB1Generator.downloadLandedXml()" style="margin:0; padding:6px 12px; font-size:12px; background:#1e293b; border:1px solid #38bdf8; color:#38bdf8;">📄 Export LandedXML (.xml)</button>
            <button type="button" class="primary-btn btn-export" onclick="BatchB1Generator.exportBatchB1Pdf()" style="margin:0; padding:6px 14px; font-size:12px;">🖨️ Export All B1 Sheets (PDF)</button>
            <button type="button" class="primary-btn btn-danger" onclick="BatchB1Generator.closeBatchB1Modal()" style="margin:0; padding:6px 12px; font-size:12px;">✕ Close</button>
          </div>
        </div>

        <!-- Body Split: Left Editable Batch Table | Right Live A4 B1 Preview -->
        <div style="display:flex; flex:1; overflow:hidden;">
          <!-- Left Controls & Batch Table -->
          <div style="width:52%; padding:14px; overflow-y:auto; border-right:1px solid #2b3145;">
            <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:8px; margin-bottom:12px; background:#0d1017; padding:10px; border-radius:6px; border:1px solid #262b3d;">
              <div>
                <label style="font-size:10px; color:#9ca3af;">Daerah</label>
                <input type="text" id="b1GlobalDaerah" value="${batchState.globalMeta.daerah}" oninput="BatchB1Generator.updateGlobalMeta('daerah', this.value)" style="width:100%; padding:4px 6px; font-size:12px;">
              </div>
              <div>
                <label style="font-size:10px; color:#9ca3af;">Mukim</label>
                <input type="text" id="b1GlobalMukim" value="${batchState.globalMeta.mukim}" oninput="BatchB1Generator.updateGlobalMeta('mukim', this.value)" style="width:100%; padding:4px 6px; font-size:12px;">
              </div>
              <div>
                <label style="font-size:10px; color:#9ca3af;">Pelan Akui (PA)</label>
                <input type="text" id="b1GlobalPa" value="${batchState.globalMeta.paNo}" oninput="BatchB1Generator.updateGlobalMeta('paNo', this.value)" style="width:100%; padding:4px 6px; font-size:12px;">
              </div>
              <div>
                <label style="font-size:10px; color:#9ca3af;">Tarikh Perakuan</label>
                <input type="text" id="b1GlobalTarikh" value="${batchState.globalMeta.tarikh}" oninput="BatchB1Generator.updateGlobalMeta('tarikh', this.value)" style="width:100%; padding:4px 6px; font-size:12px;">
              </div>
            </div>

            <div style="font-size:11px; color:#9ca3af; margin-bottom:6px;">
              Edit <b>No. Hakmilik</b>, <b>No. Lot</b>, <b>Skala</b>, or <b>Lot Bersebelahan</b> below — preview updates live:
            </div>
            <div style="overflow-x:auto;">
              <table style="width:100%; border-collapse:collapse; font-size:11.5px;">
                <thead>
                  <tr style="background:#0d1017; color:#00f2ff; text-align:left;">
                    <th style="padding:6px;">#</th>
                    <th style="padding:6px;">No. Lot / PT</th>
                    <th style="padding:6px;">No. Hakmilik</th>
                    <th style="padding:6px;">Luas (m²)</th>
                    <th style="padding:6px;">Skala</th>
                    <th style="padding:6px;">Sempadan Utara / Timur</th>
                  </tr>
                </thead>
                <tbody id="b1BatchTableBody"></tbody>
              </table>
            </div>
          </div>

          <!-- Right Live B1 Sheet Canvas -->
          <div style="width:48%; background:#1e2230; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:12px; overflow:auto;">
            <div style="margin-bottom:8px; display:flex; gap:10px; align-items:center;">
              <button type="button" class="tool-btn" onclick="BatchB1Generator.prevSheet()">◀ Prev Lot</button>
              <span id="b1PreviewCaption" style="font-size:12px; font-weight:700; color:#fff;">Sheet 1 / 1</span>
              <button type="button" class="tool-btn" onclick="BatchB1Generator.nextSheet()">Next Lot ▶</button>
            </div>
            <canvas id="b1PreviewCanvas" style="max-height:76vh; width:auto; border:1px solid #000; box-shadow:0 10px 30px rgba(0,0,0,0.6); background:#fff;"></canvas>
          </div>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
  }

  function populateBatchTable() {
    const tbody = document.getElementById('b1BatchTableBody');
    const badge = document.getElementById('b1LotCounterBadge');
    if (badge) badge.innerText = `(${batchState.sheets.length} Lot Compiled)`;
    if (!tbody) return;

    tbody.innerHTML = batchState.sheets.map((sh, idx) => {
      const scaleOpts = STANDARD_SCALES.map(s =>
        `<option value="${s}" ${s === sh.scale ? 'selected' : ''}>1:${s}</option>`
      ).join('');
      return `
      <tr onclick="BatchB1Generator.selectPreviewSheet(${idx})" style="cursor:pointer; border-bottom:1px solid #262b3d; background:${idx === batchState.activeIndex ? 'rgba(0,242,255,0.08)' : 'transparent'};">
        <td style="padding:6px;">${idx + 1}</td>
        <td style="padding:6px;"><input type="text" value="${sh.lotNo}" oninput="BatchB1Generator.updateSheetField(${idx}, 'lotNo', this.value)" style="width:92px; padding:3px 5px; font-size:11px;"></td>
        <td style="padding:6px;"><input type="text" value="${sh.hakmilikNo}" oninput="BatchB1Generator.updateSheetField(${idx}, 'hakmilikNo', this.value)" style="width:110px; padding:3px 5px; font-size:11px;"></td>
        <td style="padding:6px; font-family:monospace;">${sh.areaSqM.toFixed(1)}</td>
        <td style="padding:6px;"><select onchange="BatchB1Generator.updateSheetField(${idx}, 'scale', parseInt(this.value,10))" style="padding:3px; font-size:11px;">${scaleOpts}</select></td>
        <td style="padding:6px;">
          <input type="text" value="${sh.adjoiners.north}" placeholder="Utara" oninput="BatchB1Generator.updateAdjoiner(${idx}, 'north', this.value)" style="width:85px; padding:3px; font-size:10.5px; margin-bottom:2px;">
          <input type="text" value="${sh.adjoiners.east}" placeholder="Timur" oninput="BatchB1Generator.updateAdjoiner(${idx}, 'east', this.value)" style="width:85px; padding:3px; font-size:10.5px;">
        </td>
      </tr>`;
    }).join('');
  }

  function selectPreviewSheet(idx) {
    if (idx < 0 || idx >= batchState.sheets.length) return;
    batchState.activeIndex = idx;
    const sh = batchState.sheets[idx];
    const caption = document.getElementById('b1PreviewCaption');
    if (caption) caption.innerText = `Borang B1 — ${sh.lotNo} (Sheet ${idx + 1} of ${batchState.sheets.length})`;
    const canvas = document.getElementById('b1PreviewCanvas');
    renderB1SheetToCanvas(canvas, sh, batchState.globalMeta);
    populateBatchTable();
  }

  function updateGlobalMeta(key, val) {
    batchState.globalMeta[key] = val;
    if (key === 'paNo') {
      batchState.sheets.forEach(s => { s.paNo = val; });
    }
    selectPreviewSheet(batchState.activeIndex);
  }

  function updateSheetField(idx, field, val) {
    if (!batchState.sheets[idx]) return;
    batchState.sheets[idx][field] = val;
    selectPreviewSheet(idx);
  }

  function updateAdjoiner(idx, dir, val) {
    if (!batchState.sheets[idx]) return;
    batchState.sheets[idx].adjoiners[dir] = val;
    selectPreviewSheet(idx);
  }

  function prevSheet() {
    selectPreviewSheet((batchState.activeIndex - 1 + batchState.sheets.length) % batchState.sheets.length);
  }

  function nextSheet() {
    selectPreviewSheet((batchState.activeIndex + 1) % batchState.sheets.length);
  }

  function downloadLandedXml() {
    compileFromWorkbench();
    const blob = new Blob([batchState.landedXmlString], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LandedXML_${batchState.globalMeta.paNo || 'JUPEM_Johor'}.xml`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportBatchB1Pdf() {
    if (batchState.sheets.length === 0) return;

    // Use jsPDF if loaded in workbench, otherwise fallback to multi-sheet print window
    if (window.jspdf && window.jspdf.jsPDF) {
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const offCanvas = document.createElement('canvas');

      batchState.sheets.forEach((sh, idx) => {
        if (idx > 0) pdf.addPage('a4', 'portrait');
        renderB1SheetToCanvas(offCanvas, sh, batchState.globalMeta);
        const imgData = offCanvas.toDataURL('image/png', 1.0);
        pdf.addImage(imgData, 'PNG', 0, 0, 210, 297);
      });

      pdf.save(`Batch_B1_Pelan_Hakmilik_${batchState.sheets.length}_Lots.pdf`);
    } else {
      // Fallback: render all B1 canvases into a clean print-ready window
      const win = window.open('', '_blank');
      win.document.write('<html><head><title>Batch Pelan Hakmilik (B1)</title><style>@page{size:A4 portrait;margin:0;} body{margin:0;} img{width:210mm;height:297mm;page-break-after:always;display:block;}</style></head><body>');
      const offCanvas = document.createElement('canvas');
      batchState.sheets.forEach(sh => {
        renderB1SheetToCanvas(offCanvas, sh, batchState.globalMeta);
        win.document.write(`<img src="${offCanvas.toDataURL('image/png')}">`);
      });
      win.document.write('<script>window.onload=function(){window.print();};</script></body></html>');
      win.document.close();
    }
  }

  return {
    compileFromWorkbench,
    openBatchB1Modal,
    closeBatchB1Modal,
    selectPreviewSheet,
    updateGlobalMeta,
    updateSheetField,
    updateAdjoiner,
    prevSheet,
    nextSheet,
    downloadLandedXml,
    exportBatchB1Pdf
  };
})();
