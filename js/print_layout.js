/* ==========================================================================
   JUPEM JOHOR WORKBENCH — PRINT LAYOUT COMPOSER (js/print_layout.js)
   ========================================================================== */

(function () {
  let printPreviewMap = null;
  let printOverlayGroup = null;
  let printBasemapLayer = null;

  const PAPER_DIMS_MM = {
    'a4_landscape': { w: 297, h: 210, label: 'A4 Landscape (297 × 210 mm)' },
    'a4_portrait':  { w: 210, h: 297, label: 'A4 Portrait (210 × 297 mm)' },
    'a3_landscape': { w: 420, h: 297, label: 'A3 Landscape (420 × 297 mm)' },
    'a3_portrait':  { w: 297, h: 420, label: 'A3 Portrait (297 × 420 mm)' }
  };

  function getActiveSurveyStations() {
    if (window.surveyData && surveyData.stations) return surveyData.stations;
    return window.stations || {};
  }

  function getActiveSurveyLines() {
    if (window.surveyData && Array.isArray(surveyData.lines)) return surveyData.lines;
    return window.traverseLines || window.surveyLines || [];
  }

  function getActiveSurveyLots() {
    if (window.surveyData && Array.isArray(surveyData.detectedLots)) return surveyData.detectedLots;
    return window.detectedLots || [];
  }

  window.openPrintLayoutModal = function () {
    const modal = document.getElementById('printLayoutModal');
    if (!modal) return;
    modal.style.display = 'flex';

    autoFillPrintMetadata();
    updatePrintSheetDimensions();

    setTimeout(() => {
      initPrintPreviewMap();
      syncPrintPreviewLayers();
      applyPrintScale();
    }, 150);
  };

  window.closePrintLayoutModal = function () {
    const modal = document.getElementById('printLayoutModal');
    if (modal) modal.style.display = 'none';
  };

  function autoFillPrintMetadata() {
    const fileInput = document.getElementById('printJobNoInput');
    const mukimInput = document.getElementById('printMukimInput');
    const lotInput = document.getElementById('printLotNoInput');
    const areaInput = document.getElementById('printAreaInput');
    const crsInput = document.getElementById('printCrsInput');

    const crsEl = document.getElementById('crsSelect');
    if (crsInput && crsEl && !crsInput.value) {
      crsInput.value = crsEl.options[crsEl.selectedIndex]?.text || 'Johor Cassini (GDM2000)';
    }

    const meta = (window.surveyData && surveyData.meta) || window.jobMeta || {};
    if (fileInput && !fileInput.value && meta.jobNo) fileInput.value = meta.jobNo;
    if (mukimInput && !mukimInput.value && (meta.mukim || meta.daerah)) {
      mukimInput.value = [meta.mukim, meta.daerah].filter(Boolean).join(' / ');
    }

    const lots = getActiveSurveyLots();
    if (lots.length > 0) {
      const lot = lots[0];
      if (lotInput && !lotInput.value) lotInput.value = lot.lotNo || lot.name || 'LOT BARU';
      if (areaInput && !areaInput.value && lot.area) {
        const sqm = Number(lot.area);
        const ha = sqm / 10000;
        areaInput.value = `${sqm.toFixed(2)} m² (${ha.toFixed(4)} ha)`;
      }
    }
    updatePrintTitleBlockPreview();
  }

  window.updatePrintTitleBlockPreview = function () {
    const title = document.getElementById('printPlanTitleInput')?.value || 'PELAN SEMAKAN UKUR KADASTER (EQC)';
    const jobNo = document.getElementById('printJobNoInput')?.value || '-';
    const mukim = document.getElementById('printMukimInput')?.value || '-';
    const lotNo = document.getElementById('printLotNoInput')?.value || '-';
    const area = document.getElementById('printAreaInput')?.value || '-';
    const crs = document.getElementById('printCrsInput')?.value || 'Johor Cassini (GDM2000)';
    const scaleVal = document.getElementById('printScaleSelect')?.value || 'fit';

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setTxt('tbPlanTitle', title);
    setTxt('tbJobNo', jobNo);
    setTxt('tbMukim', mukim);
    setTxt('tbLotNo', lotNo);
    setTxt('tbArea', area);
    setTxt('tbCrs', crs);
    setTxt('tbScale', scaleVal === 'fit' ? 'AUTO-FIT' : `1 : ${Number(scaleVal).toLocaleString()}`);
  };

  window.updatePrintSheetDimensions = function () {
    const key = document.getElementById('printPaperSelect')?.value || 'a4_landscape';
    const spec = PAPER_DIMS_MM[key] || PAPER_DIMS_MM.a4_landscape;
    const sheet = document.getElementById('printPaperSheet');
    if (!sheet) return;

    const stage = document.getElementById('printPreviewStage');
    const maxW = Math.max(300, (stage?.clientWidth || 720) - 36);
    const maxH = Math.max(240, (stage?.clientHeight || 520) - 36);
    const ratio = spec.w / spec.h;

    let pxW = maxW;
    let pxH = pxW / ratio;
    if (pxH > maxH) {
      pxH = maxH;
      pxW = pxH * ratio;
    }

    sheet.style.width = `${Math.round(pxW)}px`;
    sheet.style.height = `${Math.round(pxH)}px`;

    if (printPreviewMap) {
      setTimeout(() => {
        printPreviewMap.invalidateSize(true);
        applyPrintScale();
      }, 80);
    }
  };

  function initPrintPreviewMap() {
    const container = document.getElementById('printPreviewMap');
    if (!container || typeof L === 'undefined') return;

    if (!printPreviewMap) {
      printPreviewMap = L.map(container, {
        zoomControl: false,
        attributionControl: false,
        preferCanvas: true
      }).setView([1.4655, 103.7578], 17);

      printOverlayGroup = L.layerGroup().addTo(printPreviewMap);
      printPreviewMap.on('moveend zoomend', updatePrintGridTicks);
    }
    printPreviewMap.invalidateSize(true);
  }

  function syncPrintBasemap() {
    if (!printPreviewMap) return;
    if (printBasemapLayer) {
      printPreviewMap.removeLayer(printBasemapLayer);
      printBasemapLayer = null;
    }

    const selectedBm = document.querySelector('input[name="basemapRadio"]:checked')?.value || 'none';
    const opacity = (Number(document.getElementById('basemapOpacity')?.value || 85)) / 100;
    let url = null;

    if (selectedBm === 'google_sat') {
      url = 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}';
    } else if (selectedBm === 'esri_sat') {
      url = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
    } else if (selectedBm === 'google_streets') {
      url = 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}';
    } else if (selectedBm === 'osm') {
      url = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
    }

    if (url) {
      printBasemapLayer = L.tileLayer(url, { maxZoom: 22, opacity }).addTo(printPreviewMap);
      printBasemapLayer.bringToBack();
    }
  }

  window.syncPrintPreviewLayers = function () {
    if (!printPreviewMap || !printOverlayGroup) return;
    printPreviewMap.invalidateSize(true);
    syncPrintBasemap();
    printOverlayGroup.clearLayers();

    const cleanPaMode = document.getElementById('printCleanPaToggle')?.checked;
    const showStn = document.getElementById('printShowStnToggle')?.checked;
    const showBgDist = document.getElementById('printShowLabelsToggle')?.checked;

    const stns = getActiveSurveyStations();
    const lines = getActiveSurveyLines();
    const latLngs = [];

    // 1. Draw Base NDCDB Block (.DAT) if loaded
    if (window.blockState && blockState.stations && Array.isArray(blockState.lines)) {
      blockState.lines.forEach(bl => {
        const b1 = blockState.stations[bl.from];
        const b2 = blockState.stations[bl.to];
        if (!b1 || !b2 || b1.lat == null || b2.lat == null) return;
        L.polyline([[b1.lat, b1.lng], [b2.lat, b2.lng]], {
          color: '#b45309',
          weight: 1.1,
          opacity: 0.75
        }).addTo(printOverlayGroup);
        latLngs.push([b1.lat, b1.lng], [b2.lat, b2.lng]);
      });
    }

    // 2. Draw Survey Lines (from surveyData.lines)
    lines.forEach(ln => {
      const s1 = stns[ln.from];
      const s2 = stns[ln.to];
      if (!s1 || !s2 || s1.lat == null || s2.lat == null) return;

      const ltype = (ln.layer || ln.type || '').toLowerCase();
      if (cleanPaMode && (ltype === 'traverse' || ltype === 'tie')) return;

      let color = '#1e293b';
      let weight = 1.6;
      let dashArray = null;

      if (ltype === 'lot') {
        color = '#dc2626';
        weight = 2.4;
      } else if (ltype === 'traverse') {
        color = '#0284c7';
        weight = 1.4;
      } else if (ltype === 'tie') {
        color = '#64748b';
        weight = 1.1;
        dashArray = '4,4';
      } else if (ltype === 'po') {
        color = '#d97706';
        weight = 1.3;
        dashArray = '5,3';
      } else if (ltype === 'subdiv') {
        color = '#16a34a';
        weight = 1.8;
      }

      L.polyline([[s1.lat, s1.lng], [s2.lat, s2.lng]], {
        color,
        weight,
        dashArray
      }).addTo(printOverlayGroup);

      latLngs.push([s1.lat, s1.lng], [s2.lat, s2.lng]);

      const bgTxt = ln.bearingStr || ln.bearing || '';
      const distVal = ln.dist != null ? ln.dist : ln.distance;
      if (showBgDist && (bgTxt || distVal != null)) {
        const midLat = (s1.lat + s2.lat) / 2;
        const midLng = (s1.lng + s2.lng) / 2;
        const txt = `${bgTxt} ${distVal != null ? Number(distVal).toFixed(3) + 'm' : ''}`.trim();
        L.marker([midLat, midLng], {
          interactive: false,
          icon: L.divIcon({
            className: 'print-line-lbl',
            html: `<div style="font-size:8.5px;font-weight:700;color:${color};white-space:nowrap;text-shadow:0 0 2px #fff,0 0 2px #fff;transform:translate(-50%,-50%);">${txt}</div>`
          })
        }).addTo(printOverlayGroup);
      }
    });

    // 3. Draw Station Nodes & Labels
    Object.entries(stns).forEach(([id, s]) => {
      if (s.lat == null || s.lng == null) return;
      const isLotCorner = (s.mark || s.type || '').match(/BKL|BKB|BL|PpBL|CRM/i);
      if (cleanPaMode && !isLotCorner && !s.isFix) return;

      latLngs.push([s.lat, s.lng]);

      L.circleMarker([s.lat, s.lng], {
        radius: s.isFix ? 4.5 : 3,
        color: s.isFix ? '#b45309' : (isLotCorner ? '#dc2626' : '#0284c7'),
        fillColor: '#ffffff',
        fillOpacity: 1,
        weight: 1.8
      }).addTo(printOverlayGroup);

      if (showStn) {
        L.marker([s.lat, s.lng], {
          interactive: false,
          icon: L.divIcon({
            className: 'print-stn-lbl',
            html: `<div style="font-size:8.5px;font-weight:800;color:#0f172a;white-space:nowrap;transform:translate(5px,-10px);text-shadow:0 0 2px #fff;">${id}</div>`
          })
        }).addTo(printOverlayGroup);
      }
    });

    // Fit preview map to plotted survey bounds (or main map view if empty)
    if (latLngs.length > 0) {
      printPreviewMap.fitBounds(L.latLngBounds(latLngs), { padding: [22, 22], animate: false });
    } else if (window.map) {
      printPreviewMap.setView(map.getCenter(), map.getZoom(), { animate: false });
    }
    updatePrintGridTicks();
  };

  window.applyPrintScale = function () {
    updatePrintTitleBlockPreview();
    if (!printPreviewMap) return;

    const scaleVal = document.getElementById('printScaleSelect')?.value || 'fit';
    if (scaleVal === 'fit') {
      syncPrintPreviewLayers();
      return;
    }

    const denom = Number(scaleVal);
    if (!denom || denom <= 0) return;

    const key = document.getElementById('printPaperSelect')?.value || 'a4_landscape';
    const spec = PAPER_DIMS_MM[key] || PAPER_DIMS_MM.a4_landscape;
    const sheetEl = document.getElementById('printPaperSheet');
    const mapEl = document.getElementById('printPreviewMap');
    if (!sheetEl || !mapEl) return;

    const frameFractionW = mapEl.clientWidth / Math.max(1, sheetEl.clientWidth);
    const paperFrameMetersW = ((spec.w * frameFractionW) / 1000) * denom;

    const center = printPreviewMap.getCenter();
    const metersPerDegLng = 111320 * Math.cos((center.lat * Math.PI) / 180);
    const deltaLng = paperFrameMetersW / Math.max(1, metersPerDegLng);

    const bounds = L.latLngBounds(
      [center.lat - deltaLng * 0.35, center.lng - deltaLng / 2],
      [center.lat + deltaLng * 0.35, center.lng + deltaLng / 2]
    );
    printPreviewMap.fitBounds(bounds, { padding: [0, 0], animate: false });
    updatePrintGridTicks();
  };

  function updatePrintGridTicks() {
    if (!printPreviewMap) return;
    const b = printPreviewMap.getBounds();
    const sw = b.getSouthWest();
    const ne = b.getNorthEast();

    const tickTopLeft = document.getElementById('printTickTL');
    const tickBottomRight = document.getElementById('printTickBR');

    if (typeof latLngToCassini === 'function') {
      const crsKey = document.getElementById('crsSelect')?.value || 'johor_gdm2000';
      const cNW = latLngToCassini(ne.lat, sw.lng, crsKey);
      const cSE = latLngToCassini(sw.lat, ne.lng, crsKey);
      if (tickTopLeft && cNW) tickTopLeft.textContent = `E ${cNW.e.toFixed(1)} | N ${cNW.n.toFixed(1)}`;
      if (tickBottomRight && cSE) tickBottomRight.textContent = `E ${cSE.e.toFixed(1)} | N ${cSE.n.toFixed(1)}`;
    } else {
      if (tickTopLeft) tickTopLeft.textContent = `${ne.lat.toFixed(5)}°N, ${sw.lng.toFixed(5)}°E`;
      if (tickBottomRight) tickBottomRight.textContent = `${sw.lat.toFixed(5)}°N, ${ne.lng.toFixed(5)}°E`;
    }
  }

  window.exportPrintSheetPdf = function () {
    const key = document.getElementById('printPaperSelect')?.value || 'a4_landscape';
    const spec = PAPER_DIMS_MM[key] || PAPER_DIMS_MM.a4_landscape;
    const orientation = spec.w > spec.h ? 'landscape' : 'portrait';
    const format = key.startsWith('a3') ? 'a3' : 'a4';

    if (!window.jspdf || !window.jspdf.jsPDF) {
      window.print();
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation, unit: 'mm', format });

    const margin = 10;
    const innerW = spec.w - margin * 2;
    const innerH = spec.h - margin * 2;
    const titleH = 26;
    const mapBoxH = innerH - titleH;

    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.7);
    doc.rect(margin, margin, innerW, innerH);
    doc.setLineWidth(0.3);
    doc.rect(margin + 1.5, margin + 1.5, innerW - 3, innerH - 3);

    const b = printPreviewMap.getBounds();
    const minLng = b.getWest(), maxLng = b.getEast();
    const minLat = b.getSouth(), maxLat = b.getNorth();
    const mapX = margin + 3, mapY = margin + 3;
    const mapW = innerW - 6, mapH = mapBoxH - 4;

    const toPdfXY = (lat, lng) => {
      const x = mapX + ((lng - minLng) / Math.max(1e-9, maxLng - minLng)) * mapW;
      const y = mapY + mapH - ((lat - minLat) / Math.max(1e-9, maxLat - minLat)) * mapH;
      return [x, y];
    };

    const stns = getActiveSurveyStations();
    const lines = getActiveSurveyLines();
    const cleanPaMode = document.getElementById('printCleanPaToggle')?.checked;

    lines.forEach(ln => {
      const s1 = stns[ln.from], s2 = stns[ln.to];
      if (!s1 || !s2 || s1.lat == null || s2.lat == null) return;
      const ltype = (ln.layer || ln.type || '').toLowerCase();
      if (cleanPaMode && (ltype === 'traverse' || ltype === 'tie')) return;

      const [x1, y1] = toPdfXY(s1.lat, s1.lng);
      const [x2, y2] = toPdfXY(s2.lat, s2.lng);
      if (x1 < mapX || x1 > mapX + mapW || y1 < mapY || y1 > mapY + mapH) return;

      if (ltype === 'lot') {
        doc.setDrawColor(220, 38, 38);
        doc.setLineWidth(0.55);
      } else if (ltype === 'traverse') {
        doc.setDrawColor(2, 132, 199);
        doc.setLineWidth(0.3);
      } else {
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.2);
      }
      doc.line(x1, y1, x2, y2);

      const bgTxt = ln.bearingStr || ln.bearing || '';
      const distVal = ln.dist != null ? ln.dist : ln.distance;
      if (document.getElementById('printShowLabelsToggle')?.checked && (bgTxt || distVal != null)) {
        doc.setFontSize(6.5);
        doc.setTextColor(30, 41, 59);
        const label = `${bgTxt} ${distVal != null ? Number(distVal).toFixed(3) : ''}`.trim();
        doc.text(label, (x1 + x2) / 2, (y1 + y2) / 2 - 0.8, { align: 'center' });
      }
    });

    Object.entries(stns).forEach(([id, s]) => {
      if (s.lat == null || s.lng == null) return;
      const isLotCorner = (s.mark || s.type || '').match(/BKL|BKB|BL|PpBL|CRM/i);
      if (cleanPaMode && !isLotCorner && !s.isFix) return;
      const [px, py] = toPdfXY(s.lat, s.lng);
      if (px < mapX || px > mapX + mapW || py < mapY || py > mapY + mapH) return;

      doc.setDrawColor(220, 38, 38);
      doc.setFillColor(255, 255, 255);
      doc.circle(px, py, 0.8, 'FD');

      if (document.getElementById('printShowStnToggle')?.checked) {
        doc.setFontSize(6.5);
        doc.setTextColor(15, 23, 42);
        doc.text(String(id), px + 1.2, py - 1);
      }
    });

    const tbY = margin + mapBoxH;
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.45);
    doc.line(margin, tbY, margin + innerW, tbY);

    const title = document.getElementById('printPlanTitleInput')?.value || 'PELAN SEMAKAN UKUR KADASTER (EQC)';
    const jobNo = document.getElementById('printJobNoInput')?.value || '-';
    const mukim = document.getElementById('printMukimInput')?.value || '-';
    const lotNo = document.getElementById('printLotNoInput')?.value || '-';
    const area = document.getElementById('printAreaInput')?.value || '-';
    const crs = document.getElementById('printCrsInput')?.value || 'Johor Cassini (GDM2000)';
    const scaleVal = document.getElementById('printScaleSelect')?.value || 'fit';
    const scaleTxt = scaleVal === 'fit' ? 'AUTO-FIT' : `1 : ${Number(scaleVal).toLocaleString()}`;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(title, margin + 4, tbY + 6.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`No. Fail Ukur: ${jobNo}`, margin + 4, tbY + 12.5);
    doc.text(`Mukim / Daerah: ${mukim}`, margin + 4, tbY + 17.5);
    doc.text(`Sistem Koordinat: ${crs}`, margin + 4, tbY + 22.5);

    const col2X = margin + innerW * 0.52;
    doc.text(`No. Lot / PT: ${lotNo}`, col2X, tbY + 12.5);
    doc.text(`Keluasan: ${area}`, col2X, tbY + 17.5);
    doc.text(`Skala Pelan: ${scaleTxt}   |   JUPEM Johor Workbench`, col2X, tbY + 22.5);

    const safeLot = (lotNo || 'Plan').replace(/[^a-zA-Z0-9_-]/g, '_');
    doc.save(`JUPEM_Johor_${safeLot}.pdf`);
  };
})();
