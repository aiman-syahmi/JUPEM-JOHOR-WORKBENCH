/**
 * js/cogo.js — Automated 16-ASCII COGO & EQC Audit Engine (Zero Manual Input Required)
 * Auto-extracts Traverse Loops (.TPS T / .FBK), Lot Boundaries (.TPS L / .BDY / .LOT),
 * Computed PO/Subdivision Lines (Code 26/16/13/23), Road Reserves, and Area Audits.
 * Copyright © CPDG Johor
 */

function parseEqcBearingToDec(val) {
  if (val === null || val === undefined) return NaN;
  var str = String(val).trim();
  if (!str) return NaN;
  if (str.includes('-') || str.includes('°')) {
    var parts = str.split(/[-°'"]/).filter(Boolean);
    var d = parseInt(parts[0] || '0', 10);
    var m = parseInt(parts[1] || '0', 10);
    var s = parseFloat(parts[2] || '0');
    return ((d + m / 60 + s / 3600) % 360 + 360) % 360;
  }
  var dotParts = str.split('.');
  var deg = parseInt(dotParts[0] || '0', 10);
  var frac = (dotParts[1] || '').padEnd(6, '0');
  var min = parseInt(frac.substring(0, 2), 10);
  var sec = parseFloat(frac.substring(2, 4) + '.' + frac.substring(4));
  return ((deg + min / 60 + sec / 3600) % 360 + 360) % 360;
}

function formatDecToDms(decDeg) {
  var norm = ((decDeg % 360) + 360) % 360;
  var d = Math.floor(norm);
  var remM = (norm - d) * 60;
  var m = Math.floor(remM);
  var s = Math.round((remM - m) * 60);
  if (s === 60) { s = 0; m += 1; }
  if (m === 60) { m = 0; d = (d + 1) % 360; }
  var pad = n => String(n).padStart(2, '0');
  return `${d}° ${pad(m)}' ${pad(s)}"`;
}

function formatDecToEqc(decDeg) {
  var norm = ((decDeg % 360) + 360) % 360;
  var d = Math.floor(norm);
  var remM = (norm - d) * 60;
  var m = Math.floor(remM);
  var s = Math.round((remM - m) * 60);
  if (s === 60) { s = 0; m += 1; }
  if (m === 60) { m = 0; d = (d + 1) % 360; }
  var pad = n => String(n).padStart(2, '0');
  return `${d}.${pad(m)}${pad(s)}`;
}

/* ==========================================================================
   MASTER AUTO-REFRESH (Runs Automatically on Import & When Opening Tab 3)
   ========================================================================== */

function refreshCogoTab() {
  var lotSelect = document.getElementById('cogoLotSelector');
  if (lotSelect) {
    var prevIdx = lotSelect.value;
    if (lotPolygons.length > 0) {
      lotSelect.innerHTML = lotPolygons.map((lot, idx) => {
        var upiStr = lot.upi ? ` (${lot.upi})` : '';
        return `<option value="${idx}">${lot.label}${upiStr}</option>`;
      }).join('');
      if (prevIdx !== '' && parseInt(prevIdx, 10) < lotPolygons.length) {
        lotSelect.value = prevIdx;
      }
    } else {
      lotSelect.innerHTML = '<option value="">No Lot Polygons Detected</option>';
    }
  }

  var selA = document.getElementById('cogoStnA');
  var selB = document.getElementById('cogoStnB');
  if (selA && selB) {
    var curA = selA.value;
    var curB = selB.value;
    var opts = '<option value="">-- Pick Stn --</option>' +
      points.map(p => `<option value="${p.id}">${p.id} (${p.markType || 'STN'})</option>`).join('');
    selA.innerHTML = opts;
    selB.innerHTML = opts;
    if (curA) selA.value = curA;
    if (curB) selB.value = curB;
  }

  autoRunTraverseAudit();
  autoRunPoAndMissingAudit();
  autoRunRoadReserveAudit();
  onCogoLotChange();
}

/* ==========================================================================
   1. AUTO LOT BOUNDARY INVERSE & AREA AUDIT (3A & 3E)
   ========================================================================== */

function onCogoLotChange() {
  var lotSelect = document.getElementById('cogoLotSelector');
  var boundaryOut = document.getElementById('cogoAutoLotTable');
  var areaAuditOut = document.getElementById('cogoAreaAuditNote');

  if (!lotSelect || lotPolygons.length === 0) {
    if (boundaryOut) boundaryOut.innerHTML = '<div style="color:#8a8d9b;">Upload a 16-ASCII .ZIP / .TPS / .FBK file to auto-generate boundary inverse &amp; area checks.</div>';
    return;
  }

  var idx = parseInt(lotSelect.value || '0', 10);
  var lot = lotPolygons[idx] || lotPolygons[0];
  var pointsById = {};
  points.forEach(p => { pointsById[p.id] = p; });

  // Index raw FBK observations for bearing/distance residual comparison
  var obsMap = {};
  legs.forEach(l => {
    if (l.layer !== 'lot') {
      var fwdKey = `${l.from}->${l.to}`;
      var revKey = `${l.to}->${l.from}`;
      var fwdDec = (l.deg + l.min / 60 + l.sec / 3600) % 360;
      if (!obsMap[fwdKey]) obsMap[fwdKey] = { bg: fwdDec, dist: l.dist, code: l.obsCode };
      if (!obsMap[revKey]) obsMap[revKey] = { bg: (fwdDec + 180) % 360, dist: l.dist, code: l.obsCode };
    }
  });

  var rowsHtml = '';
  var n = lot.nodes.length - 1;
  var perim = 0;
  var areaSum = 0;

  for (var i = 0; i < n; i++) {
    var u = lot.nodes[i];
    var v = lot.nodes[i + 1];
    var p1 = pointsById[u];
    var p2 = pointsById[v];
    if (!p1 || !p2) continue;

    var dE = p2.e - p1.e;
    var dN = p2.n - p1.n;
    var dist = Math.hypot(dE, dN);
    var bgDec = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;
    perim += dist;
    areaSum += (p1.e * p2.n) - (p2.e * p1.n);

    var obs = obsMap[`${u}->${v}`];
    var residualTag = '<span style="color:#8a8d9b;">Calc</span>';
    if (obs) {
      var dDist = (dist - obs.dist) * 1000; // mm
      var dBgSec = ((bgDec - obs.bg + 540) % 360 - 180) * 3600;
      var ok = Math.abs(dDist) <= 15 && Math.abs(dBgSec) <= 30;
      residualTag = `<span style="color:${ok ? '#25d366' : '#ffea00'};">${dBgSec >= 0 ? '+' : ''}${dBgSec.toFixed(0)}" / ${dDist >= 0 ? '+' : ''}${dDist.toFixed(0)}mm</span>`;
    }

    rowsHtml += `<tr>
      <td><b>${u}→${v}</b></td>
      <td>${formatDecToDms(bgDec)}</td>
      <td>${dist.toFixed(3)}</td>
      <td>${residualTag}</td>
    </tr>`;
  }

  if (boundaryOut) {
    boundaryOut.innerHTML =
      `<div style="font-size:11px; color:#00f2ff; margin-bottom:4px;"><b>${lot.label}</b> — ${n} Sides | Perimeter: <b>${perim.toFixed(3)} m</b></div>` +
      `<div class="table-wrapper" style="max-height:150px;">` +
      `<table><thead><tr><th>Line</th><th>Grid Bearing</th><th>Dist(m)</th><th>ΔObs</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>`;
  }

  // Auto-populate Area Converter & compare Official (.LOT/.TPS) vs Computed Shoelace Area
  var calcArea = Math.abs(areaSum) / 2.0;
  var officialArea = lot.officialArea;
  var displayArea = officialArea || calcArea;
  convertAreaFrom('sqm', displayArea);

  if (areaAuditOut) {
    if (officialArea) {
      var diffArea = calcArea - officialArea;
      var diffPct = (Math.abs(diffArea) / officialArea) * 100;
      areaAuditOut.innerHTML =
        `Official (.LOT/.TPS): <b>${officialArea.toFixed(3)} m²</b> | Computed: <b>${calcArea.toFixed(3)} m²</b><br>` +
        `Area Diff: <b style="color:${diffPct < 0.05 ? '#25d366' : '#ffea00'};">${diffArea >= 0 ? '+' : ''}${diffArea.toFixed(3)} m² (${diffPct.toFixed(4)}%)</b>`;
    } else {
      areaAuditOut.innerHTML = `Computed Shoelace Area: <b>${calcArea.toFixed(3)} m²</b> (No .LOT file in package)`;
    }
  }
}

/* ==========================================================================
   2. OPTIONAL 2-STATION INVERSE OVERRIDE (3F Manual Check)
   ========================================================================== */

function onCogoStationSelect(which) {
  var stnId = document.getElementById(which === 'A' ? 'cogoStnA' : 'cogoStnB').value;
  var pt = points.find(p => p.id === stnId);
  if (!pt) return;
  document.getElementById(which === 'A' ? 'cogoE1' : 'cogoE2').value = pt.e.toFixed(3);
  document.getElementById(which === 'A' ? 'cogoN1' : 'cogoN2').value = pt.n.toFixed(3);
  computeInverseJoin();
}

function computeInverseJoin() {
  var e1 = parseFloat(document.getElementById('cogoE1').value);
  var n1 = parseFloat(document.getElementById('cogoN1').value);
  var e2 = parseFloat(document.getElementById('cogoE2').value);
  var n2 = parseFloat(document.getElementById('cogoN2').value);
  var out = document.getElementById('cogoInverseResult');
  if (!out || isNaN(e1) || isNaN(n1) || isNaN(e2) || isNaN(n2)) return;

  var dE = e2 - e1;
  var dN = n2 - n1;
  var dist = Math.hypot(dE, dN);
  var bgDec = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;

  out.innerHTML =
    `Join Bearing: <b style="color:#00f2ff;">${formatDecToDms(bgDec)}</b> (${formatDecToEqc(bgDec)}) | ` +
    `Dist: <b style="color:#25d366;">${dist.toFixed(3)} m</b><br>` +
    `ΔE: <b>${dE >= 0 ? '+' : ''}${dE.toFixed(3)} m</b> | ΔN: <b>${dN >= 0 ? '+' : ''}${dN.toFixed(3)} m</b>`;
}

/* ==========================================================================
   3. AUTO TRAVERSE MISCLOSURE, LSA CHECK, HIGHLIGHTER & EXCEL/PDF EXPORT (3B)
   ========================================================================== */

function buildCircuitComputationData(circuitIdx) {
  var pointsById = {};
  points.forEach(p => { pointsById[p.id] = p; });

  var obsByPair = {};
  legs.forEach(l => {
    if (l.layer !== 'lot') {
      var fwdDeg = (l.deg + l.min / 60 + l.sec / 3600) % 360;
      var revDeg = (fwdDeg + 180) % 360;
      var rad = fwdDeg * (Math.PI / 180);
      obsByPair[`${l.from}->${l.to}`] = {
        degDec: fwdDeg,
        dmsStr: formatDecToDms(fwdDeg),
        dist: l.dist,
        dep: l.dist * Math.sin(rad),
        lat: l.dist * Math.cos(rad),
        code: l.obsCode || ''
      };
      obsByPair[`${l.to}->${l.from}`] = {
        degDec: revDeg,
        dmsStr: formatDecToDms(revDeg),
        dist: l.dist,
        dep: -l.dist * Math.sin(rad),
        lat: -l.dist * Math.cos(rad),
        code: l.obsCode || ''
      };
    }
  });

  var circuitId = 'TRAVERSE_ALL';
  var nodeList = [];
  var legRows = [];

  if (circuitIdx >= 0 && tpsCircuits[circuitIdx]) {
    var tc = tpsCircuits[circuitIdx];
    circuitId = tc.id;
    nodeList = tc.nodes.slice();
    for (var i = 0; i < nodeList.length - 1; i++) {
      var u = nodeList[i], v = nodeList[i + 1];
      var seg = obsByPair[`${u}->${v}`];
      if (seg) {
        legRows.push({
          no: legRows.length + 1,
          from: u,
          to: v,
          toMark: (pointsById[v] && pointsById[v].markType) || 'Pkt',
          dmsStr: seg.dmsStr,
          degDec: seg.degDec,
          dist: seg.dist,
          lat: seg.lat,
          dep: seg.dep,
          code: seg.code
        });
      }
    }
  } else {
    var travLegs = legs.filter(l => l.layer === 'traverse');
    travLegs.forEach((l, idx) => {
      var fwdDeg = (l.deg + l.min / 60 + l.sec / 3600) % 360;
      var rad = fwdDeg * (Math.PI / 180);
      if (idx === 0) nodeList.push(l.from);
      nodeList.push(l.to);
      legRows.push({
        no: idx + 1,
        from: l.from,
        to: l.to,
        toMark: (pointsById[l.to] && pointsById[l.to].markType) || 'Pkt',
        dmsStr: formatDecToDms(fwdDeg),
        degDec: fwdDeg,
        dist: l.dist,
        lat: l.dist * Math.cos(rad),
        dep: l.dist * Math.sin(rad),
        code: l.obsCode || ''
      });
    });
  }

  var perim = 0, sumLat = 0, sumDep = 0;
  legRows.forEach(r => {
    perim += r.dist;
    sumLat += r.lat;
    sumDep += r.dep;
  });

  var isClosed = nodeList.length >= 3 && nodeList[0] === nodeList[nodeList.length - 1];
  var misclose = Math.hypot(sumDep, sumLat);
  var ratio = misclose > 0.0001 ? Math.round(perim / misclose) : Infinity;
  var ratioStr = isFinite(ratio) ? `1 : ${ratio.toLocaleString()}` : 'NIL';
  var pass = !isClosed || !isFinite(ratio) || ratio >= 8000;

  // Bowditch (Compass Rule) adjustment & final coordinate propagation
  var startPt = pointsById[nodeList[0]] || { e: 0, n: 0, markType: 'FIX' };
  var curE = startPt.e;
  var curN = startPt.n;

  legRows.forEach(r => {
    r.corrLat = (isClosed && perim > 0) ? (-sumLat * (r.dist / perim)) : 0;
    r.corrDep = (isClosed && perim > 0) ? (-sumDep * (r.dist / perim)) : 0;
    r.adjLat = r.lat + r.corrLat;
    r.adjDep = r.dep + r.corrDep;
    curE += r.adjDep;
    curN += r.adjLat;
    // If authoritative .COR/.PTS coordinate exists, show final adjusted coordinate
    var finalPt = pointsById[r.to];
    r.finalE = finalPt ? finalPt.e : curE;
    r.finalN = finalPt ? finalPt.n : curN;
  });

  var crsEl = document.getElementById('crsSelect');
  var crsLabel = crsEl ? crsEl.options[crsEl.selectedIndex].text : 'Johor Cassini (GDM2000)';

  return {
    circuitId: circuitId,
    jobNo: activeJobNumber || 'eKadaster_Job',
    crsLabel: crsLabel,
    isClosed: isClosed,
    nodes: nodeList,
    startPt: startPt,
    rows: legRows,
    perim: perim,
    sumLat: sumLat,
    sumDep: sumDep,
    misclose: misclose,
    ratioStr: ratioStr,
    pass: pass
  };
}

function exportCircuitToExcel(circuitIdx) {
  if (typeof XLSX === 'undefined') {
    showToast("SheetJS Excel library not loaded—check internet connection.", "error");
    return;
  }
  var data = buildCircuitComputationData(circuitIdx);
  if (data.rows.length === 0) {
    showToast("No traverse legs available to export.", "warning");
    return;
  }

  var wb = XLSX.utils.book_new();
  var aoa = [
    ["JUPEM eKADASTER — TRAVERSE COMPUTATION & CLOSURE AUDIT"],
    ["Job Reference:", data.jobNo, "", "Circuit ID:", data.circuitId],
    ["Cadastral CRS:", data.crsLabel, "", "Loop Type:", data.isClosed ? "Closed Traverse" : "Connecting Traverse"],
    ["Generated:", new Date().toLocaleString(), "", "JUPEM Class 1 (1:8,000):", data.pass ? "PASS" : "CHECK"],
    [],
    ["No.", "From", "To", "Mark", "Grid Bearing", "Dist (m)", "Lat ΔN (m)", "Dep ΔE (m)", "Corr ΔN (m)", "Corr ΔE (m)", "Final Easting (X)", "Final Northing (Y)"]
  ];

  // Starting Station Row (Row 7 in 1-based Excel indexing)
  aoa.push([
    0, "START", data.nodes[0] || "1", data.startPt.markType || "FIX",
    "-", 0, 0, 0, 0, 0,
    Number(data.startPt.e.toFixed(3)),
    Number(data.startPt.n.toFixed(3))
  ]);

  var firstLegExcelRow = 8;
  data.rows.forEach(r => {
    aoa.push([
      r.no,
      r.from,
      r.to,
      r.toMark,
      r.dmsStr,
      Number(r.dist.toFixed(3)),
      Number(r.lat.toFixed(4)),
      Number(r.dep.toFixed(4)),
      Number(r.corrLat.toFixed(4)),
      Number(r.corrDep.toFixed(4)),
      Number(r.finalE.toFixed(3)),
      Number(r.finalN.toFixed(3))
    ]);
  });

  var lastLegExcelRow = firstLegExcelRow + data.rows.length - 1;
  aoa.push([
    "", "TOTAL", "", "", "",
    { f: `SUM(F${firstLegExcelRow}:F${lastLegExcelRow})` },
    { f: `SUM(G${firstLegExcelRow}:G${lastLegExcelRow})` },
    { f: `SUM(H${firstLegExcelRow}:H${lastLegExcelRow})` },
    { f: `SUM(I${firstLegExcelRow}:I${lastLegExcelRow})` },
    { f: `SUM(J${firstLegExcelRow}:J${lastLegExcelRow})` },
    "", ""
  ]);

  var totRow = lastLegExcelRow + 1;
  aoa.push([]);
  aoa.push(["Linear Misclosure (m):", { f: `ROUND(SQRT(G${totRow}^2+H${totRow}^2),4)` }, "", "Accuracy Ratio:", data.ratioStr]);
  if (snSummaryInfo) {
    aoa.push(["Star*Net LSA Stations:", snSummaryInfo.stations, "", "LSA Error Factor (EF):", snSummaryInfo.errorFactor !== null ? Number(snSummaryInfo.errorFactor.toFixed(3)) : "N/A"]);
  }

  var ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 6 }, { wch: 10 }, { wch: 10 }, { wch: 10 },
    { wch: 16 }, { wch: 12 }, { wch: 13 }, { wch: 13 },
    { wch: 13 }, { wch: 13 }, { wch: 17 }, { wch: 17 }
  ];

  XLSX.utils.book_append_sheet(wb, ws, `Circuit_${data.circuitId}`.slice(0, 31));
  var safeName = `${data.jobNo}_Circuit_${data.circuitId}_Audit.xlsx`.replace(/[^a-zA-Z0-9_\-.]/g, '_');
  XLSX.writeFile(wb, safeName);
  showToast(`Exported ${safeName}`, "success");
}

function exportCircuitToPdf(circuitIdx) {
  if (!window.jspdf || !window.jspdf.jsPDF) {
    showToast("jsPDF library not loaded—check internet connection.", "error");
    return;
  }
  var data = buildCircuitComputationData(circuitIdx);
  if (data.rows.length === 0) {
    showToast("No traverse legs available to export.", "warning");
    return;
  }

  const { jsPDF } = window.jspdf;
  var doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  // Header Banner
  doc.setFillColor(18, 22, 33);
  doc.rect(10, 10, 277, 22, 'F');
  doc.setTextColor(0, 242, 255);
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text(`CADASTRAL TRAVERSE COMPUTATION & CLOSURE REPORT — CIRCUIT ${data.circuitId}`, 14, 19);

  doc.setTextColor(220, 224, 235);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.text(`Job: ${data.jobNo}   |   CRS: ${data.crsLabel}   |   Type: ${data.isClosed ? 'Closed Loop' : 'Connecting'}   |   Date: ${new Date().toLocaleDateString()}`, 14, 27);

  // Closure Summary Strip
  doc.setTextColor(20, 20, 20);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  var lsaTxt = snSummaryInfo && snSummaryInfo.errorFactor !== null ? `   |   Star*Net LSA EF: ${snSummaryInfo.errorFactor.toFixed(3)}` : '';
  doc.text(
    `Perimeter: ${data.perim.toFixed(3)} m   |   dN Misclose: ${data.sumLat >= 0 ? '+' : ''}${data.sumLat.toFixed(4)} m   |   ` +
    `dE Misclose: ${data.sumDep >= 0 ? '+' : ''}${data.sumDep.toFixed(4)} m   |   Linear Misclose: ${data.misclose.toFixed(4)} m (${data.ratioStr})   |   Status: ${data.pass ? 'PASS' : 'CHECK'}${lsaTxt}`,
    14, 39
  );

  var bodyRows = [
    ['0', 'START', data.nodes[0] || '1', data.startPt.markType || 'FIX', '-', '0.000', '0.0000', '0.0000', '0.0000', '0.0000', data.startPt.e.toFixed(3), data.startPt.n.toFixed(3)]
  ];

  data.rows.forEach(r => {
    bodyRows.push([
      String(r.no),
      r.from,
      r.to,
      r.toMark,
      r.dmsStr.replace('°', 'd').replace('"', 's'),
      r.dist.toFixed(3),
      (r.lat >= 0 ? '+' : '') + r.lat.toFixed(4),
      (r.dep >= 0 ? '+' : '') + r.dep.toFixed(4),
      (r.corrLat >= 0 ? '+' : '') + r.corrLat.toFixed(4),
      (r.corrDep >= 0 ? '+' : '') + r.corrDep.toFixed(4),
      r.finalE.toFixed(3),
      r.finalN.toFixed(3)
    ]);
  });

  bodyRows.push([
    '', 'TOTAL', `${data.rows.length} Legs`, '', '',
    data.perim.toFixed(3),
    (data.sumLat >= 0 ? '+' : '') + data.sumLat.toFixed(4),
    (data.sumDep >= 0 ? '+' : '') + data.sumDep.toFixed(4),
    (-data.sumLat >= 0 ? '+' : '') + (-data.sumLat).toFixed(4),
    (-data.sumDep >= 0 ? '+' : '') + (-data.sumDep).toFixed(4),
    '', ''
  ]);

  doc.autoTable({
    startY: 43,
    head: [['No.', 'From', 'To', 'Mark', 'Grid Bearing', 'Dist (m)', 'Lat dN (m)', 'Dep dE (m)', 'Corr dN', 'Corr dE', 'Easting (X)', 'Northing (Y)']],
    body: bodyRows,
    theme: 'grid',
    styles: { fontSize: 7.5, cellPadding: 1.8, halign: 'right' },
    headStyles: { fillColor: [28, 34, 48], textColor: [255, 255, 255], fontStyle: 'bold', halign: 'center' },
    columnStyles: {
      0: { halign: 'center', cellWidth: 10 },
      1: { halign: 'center', cellWidth: 16 },
      2: { halign: 'center', cellWidth: 16 },
      3: { halign: 'center', cellWidth: 16 },
      4: { halign: 'center', cellWidth: 28 }
    },
    didParseCell: function(hookData) {
      if (hookData.row.index === bodyRows.length - 1) {
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.fillColor = [235, 240, 248];
      }
    }
  });

  var pageCount = doc.internal.getNumberOfPages();
  for (var p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.setTextColor(120, 120, 120);
    doc.text(`Copyright © CPDG Johor — Generated by KDE Beda Level eKadaster Audit`, 14, 202);
    doc.text(`Page ${p} of ${pageCount}`, 270, 202);
  }

  var safePdfName = `${data.jobNo}_Circuit_${data.circuitId}_Report.pdf`.replace(/[^a-zA-Z0-9_\-.]/g, '_');
  doc.save(safePdfName);
  showToast(`Exported ${safePdfName}`, "success");
}

function highlightTraverseCircuit(circuitIdx) {
  if (circuitIdx === -1) {
    highlightedCircuitEdges = new Set();
    var ptsForBounds = [];
    legs.forEach(l => {
      if (l.layer === 'traverse') {
        var key = l.from < l.to ? `${l.from}<->${l.to}` : `${l.to}<->${l.from}`;
        highlightedCircuitEdges.add(key);
        if (l.p1) ptsForBounds.push(l.p1);
        if (l.p2) ptsForBounds.push(l.p2);
      }
    });
    highlightedCircuitLabel = 'All Traverse Lines';
    var travToggle = document.getElementById('showTraverseLayerToggle');
    if (travToggle && !travToggle.checked) travToggle.checked = true;
    renderMapLayers();
    autoRunTraverseAudit();
    if (map && ptsForBounds.length > 0) {
      var lls = ptsForBounds.map(p => { var g = getWGS84Coords(p.e, p.n); return [g.lat, g.lng]; });
      map.fitBounds(L.latLngBounds(lls), { padding: [70, 70], maxZoom: 20 });
    }
    showToast(`Highlighted ${highlightedCircuitEdges.size} traverse legs on map.`, "info");
    return;
  }

  var tc = tpsCircuits[circuitIdx];
  if (!tc) return;

  if (highlightedCircuitLabel === tc.id && highlightedCircuitEdges.size > 0) {
    clearCircuitHighlight();
    return;
  }

  highlightedCircuitEdges = new Set();
  for (var i = 0; i < tc.nodes.length - 1; i++) {
    var u = tc.nodes[i], v = tc.nodes[i + 1];
    highlightedCircuitEdges.add(u < v ? `${u}<->${v}` : `${v}<->${u}`);
  }
  highlightedCircuitLabel = tc.id;

  var travToggle = document.getElementById('showTraverseLayerToggle');
  if (travToggle && !travToggle.checked) travToggle.checked = true;

  renderMapLayers();
  autoRunTraverseAudit();

  var pointsById = {};
  points.forEach(p => { pointsById[p.id] = p; });
  var circuitLLs = tc.nodes
    .map(id => pointsById[id])
    .filter(Boolean)
    .map(p => { var g = getWGS84Coords(p.e, p.n); return [g.lat, g.lng]; });

  if (map && circuitLLs.length > 0) {
    map.fitBounds(L.latLngBounds(circuitLLs), { padding: [70, 70], maxZoom: 20 });
  }

  showToast(`Circuit ${tc.id}: ${tc.nodes.join(' ➔ ')}`, "success");
}

function clearCircuitHighlight() {
  highlightedCircuitEdges = new Set();
  highlightedCircuitLabel = '';
  renderMapLayers();
  autoRunTraverseAudit();
}

function autoRunTraverseAudit() {
  var out = document.getElementById('cogoTraverseSummary');
  if (!out) return;

  if (points.length === 0 || legs.length === 0) {
    out.innerHTML = 'Awaiting 16-ASCII survey upload...';
    return;
  }

  var htmlBlocks = [];
  if (tpsCircuits.length > 0) {
    var obsByPair = {};
    legs.forEach(l => {
      if (l.layer !== 'lot') {
        var rad = (l.deg + l.min / 60 + l.sec / 3600) * (Math.PI / 180);
        obsByPair[`${l.from}->${l.to}`] = { dep: l.dist * Math.sin(rad), lat: l.dist * Math.cos(rad), dist: l.dist };
        obsByPair[`${l.to}->${l.from}`] = { dep: -l.dist * Math.sin(rad), lat: -l.dist * Math.cos(rad), dist: l.dist };
      }
    });

    tpsCircuits.forEach((tc, cIdx) => {
      var perim = 0, sumDep = 0, sumLat = 0, matched = 0;
      for (var i = 0; i < tc.nodes.length - 1; i++) {
        var seg = obsByPair[`${tc.nodes[i]}->${tc.nodes[i + 1]}`];
        if (seg) {
          perim += seg.dist;
          sumDep += seg.dep;
          sumLat += seg.lat;
          matched++;
        }
      }
      var isClosed = tc.nodes[0] === tc.nodes[tc.nodes.length - 1];
      var misclose = Math.hypot(sumDep, sumLat);
      var ratio = misclose > 0.0001 ? Math.round(perim / misclose) : Infinity;
      var ratioStr = isFinite(ratio) ? `1 : ${ratio.toLocaleString()}` : 'NIL';
      var pass = !isClosed || !isFinite(ratio) || ratio >= 8000;
      var isActive = (highlightedCircuitLabel === tc.id && highlightedCircuitEdges.size > 0);

      htmlBlocks.push(
        `<div style="margin-bottom:8px; padding:7px; border-radius:4px; background:${isActive ? 'rgba(255,234,0,0.08)' : 'rgba(255,255,255,0.02)'}; border:1px solid ${isActive ? '#ffea00' : '#262936'};">` +
        `<div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-bottom:4px; flex-wrap:wrap;">` +
        `<span><b>Circuit ${tc.id}</b> (${isClosed ? 'Closed' : 'Open'}, ${matched} legs)</span>` +
        `<div style="display:flex; gap:4px;">` +
        `<button type="button" class="icon-btn" style="${isActive ? 'background:#ffea00; color:#090a0e; border-color:#ffea00;' : ''}" onclick="highlightTraverseCircuit(${cIdx})" title="Highlight circuit on map">${isActive ? '✕ Hide' : '👁️ Show'}</button>` +
        `<button type="button" class="icon-btn" style="border-color:#25d366; color:#25d366;" onclick="exportCircuitToExcel(${cIdx})" title="Download Excel (.xlsx) computation sheet">📊 XLSX</button>` +
        `<button type="button" class="icon-btn" style="border-color:#ff6b6b; color:#ff6b6b;" onclick="exportCircuitToPdf(${cIdx})" title="Download PDF computation report">📄 PDF</button>` +
        `</div>` +
        `</div>` +
        `Perim: <b>${perim.toFixed(2)} m</b> | ΔE: <b>${sumDep >= 0 ? '+' : ''}${sumDep.toFixed(4)}m</b> | ΔN: <b>${sumLat >= 0 ? '+' : ''}${sumLat.toFixed(4)}m</b><br>` +
        `Misclose: <b style="color:${pass ? '#25d366' : '#ffea00'};">${misclose.toFixed(4)} m (${ratioStr})</b>` +
        (isActive ? `<div style="margin-top:4px; font-size:10px; color:#ffea00; word-break:break-word;">Stns: ${tc.nodes.join(' ➔ ')}</div>` : '') +
        `</div>`
      );
    });
  } else {
    var travLegs = legs.filter(l => l.layer === 'traverse');
    var sumLat = 0, sumDep = 0, perim = 0;
    travLegs.forEach(l => {
      var rad = (l.deg + l.min / 60 + l.sec / 3600) * (Math.PI / 180);
      sumDep += l.dist * Math.sin(rad);
      sumLat += l.dist * Math.cos(rad);
      perim += l.dist;
    });
    var misclose = Math.hypot(sumDep, sumLat);
    var ratio = misclose > 0.0001 ? Math.round(perim / misclose) : Infinity;
    var isAllActive = (highlightedCircuitLabel === 'All Traverse Lines' && highlightedCircuitEdges.size > 0);
    htmlBlocks.push(
      `<div style="margin-bottom:6px; padding:7px; border-radius:4px; border:1px solid #262936;">` +
      `<div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-bottom:4px; flex-wrap:wrap;">` +
      `<span>Traverse Legs: <b>${travLegs.length}</b> (Perim: <b>${perim.toFixed(2)} m</b>)</span>` +
      `<div style="display:flex; gap:4px;">` +
      `<button type="button" class="icon-btn" onclick="${isAllActive ? 'clearCircuitHighlight()' : 'highlightTraverseCircuit(-1)'}">${isAllActive ? '✕ Hide' : '👁️ Show'}</button>` +
      `<button type="button" class="icon-btn" style="border-color:#25d366; color:#25d366;" onclick="exportCircuitToExcel(-1)">📊 XLSX</button>` +
      `<button type="button" class="icon-btn" style="border-color:#ff6b6b; color:#ff6b6b;" onclick="exportCircuitToPdf(-1)">📄 PDF</button>` +
      `</div>` +
      `</div>` +
      `ΔE: <b>${sumDep >= 0 ? '+' : ''}${sumDep.toFixed(4)}m</b> | ΔN: <b>${sumLat >= 0 ? '+' : ''}${sumLat.toFixed(4)}m</b><br>` +
      `Misclose: <b style="color:#00f2ff;">${misclose.toFixed(4)} m (${isFinite(ratio) ? '1:' + ratio.toLocaleString() : 'NIL'})</b>` +
      `</div>`
    );
  }

  if (snSummaryInfo) {
    htmlBlocks.push(
      `<div style="color:#00f2ff; margin-top:4px;">Star*Net LSA: <b>${snSummaryInfo.stations}</b> stns, <b>${snSummaryInfo.observations}</b> obs, ` +
      `Redundancy: <b>${snSummaryInfo.redundant}</b>${snSummaryInfo.errorFactor !== null ? `, EF: <b>${snSummaryInfo.errorFactor.toFixed(3)}</b>` : ''}</div>`
    );
  }

  out.innerHTML = htmlBlocks.join('');
}
/* ==========================================================================
   4. AUTO PO / SUBDIVISION / MISSING LINE AUDIT (Code 26/16/13/23)
   ========================================================================== */

function autoRunPoAndMissingAudit() {
  var out = document.getElementById('missingLineResult');
  if (!out) return;

  var calcLegs = legs.filter(l => l.layer === 'po' || l.layer === 'subdiv');
  if (calcLegs.length === 0) {
    out.innerHTML = '<span style="color:#8a8d9b;">No Code 26/16 (PO) or Code 13/23 (Subdivision) computed lines in this file.</span>';
    return;
  }

  var rows = calcLegs.slice(0, 25).map(l => {
    var tag = l.layer === 'po' ? '<span style="color:#ffaa00;">PO</span>' : '<span style="color:#25d366;">SUB</span>';
    return `<tr><td>${l.from}→${l.to}</td><td>${formatDecToDms(l.deg + l.min/60 + l.sec/3600)}</td><td>${l.dist.toFixed(3)}</td><td>${tag} (${l.obsCode})</td></tr>`;
  }).join('');

  out.innerHTML =
    `<div style="margin-bottom:4px;">Auto-extracted <b>${calcLegs.length}</b> PO / Subdivision computed lines:</div>` +
    `<div class="table-wrapper" style="max-height:130px;">` +
    `<table><thead><tr><th>Line</th><th>Bearing</th><th>Dist(m)</th><th>Type</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/* ==========================================================================
   5. AUTO ROAD RESERVE / PARALLEL FRONTAGE SCANNER (3D)
   ========================================================================== */

function autoRunRoadReserveAudit() {
  var out = document.getElementById('secantResult');
  if (!out) return;

  if (lotPolygons.length === 0) {
    out.innerHTML = '<span style="color:#8a8d9b;">Awaiting lot boundaries to scan road reserves...</span>';
    return;
  }

  var pointsById = {};
  points.forEach(p => { pointsById[p.id] = p; });

  var edges = [];
  var seen = new Set();
  lotPolygons.forEach(lot => {
    for (var i = 0; i < lot.nodes.length - 1; i++) {
      var u = lot.nodes[i], v = lot.nodes[i + 1];
      var key = u < v ? `${u}<->${v}` : `${v}<->${u}`;
      if (seen.has(key)) continue;
      seen.add(key);
      var p1 = pointsById[u], p2 = pointsById[v];
      if (!p1 || !p2) continue;
      var len = Math.hypot(p2.e - p1.e, p2.n - p1.n);
      var az = (Math.atan2(p2.e - p1.e, p2.n - p1.n) * 180 / Math.PI + 360) % 360;
      if (len >= 15.0) edges.push({ label: `${u}→${v}`, p1: p1, p2: p2, len: len, az: az });
    }
  });

  var reserves = [];
  for (var a = 0; a < edges.length; a++) {
    for (var b = a + 1; b < edges.length; b++) {
      var e1 = edges[a], e2 = edges[b];
      var diff = Math.abs(((e1.az - e2.az + 540) % 360) - 180);
      var antiDiff = Math.abs(((e1.az - (e2.az + 180) + 540) % 360) - 180);
      if (Math.min(diff, antiDiff) <= 0.25) {
        var ux = (e1.p2.e - e1.p1.e) / e1.len;
        var uy = (e1.p2.n - e1.p1.n) / e1.len;
        var width = Math.abs((e2.p1.e - e1.p1.e) * uy - (e2.p1.n - e1.p1.n) * ux);
        if (width >= 6.0 && width <= 45.0) {
          var ft = width * 3.2808399;
          reserves.push(`• <b>${e1.label}</b> // <b>${e2.label}</b>: Width = <b style="color:#25d366;">${width.toFixed(3)} m</b> (${ft.toFixed(1)} ft)`);
        }
      }
    }
  }

  if (reserves.length > 0) {
    out.innerHTML = reserves.slice(0, 6).join('<br>');
  } else {
    out.innerHTML = '<span style="color:#8a8d9b;">No opposing parallel road reserve boundaries detected in active lots.</span>';
  }
}

/* ==========================================================================
   6. CADASTRAL AREA CONVERTER (Auto-Synced + Bi-Directional)
   ========================================================================== */

function convertAreaFrom(unit, overrideVal) {
  var sqM = 0;
  if (typeof overrideVal === 'number') {
    sqM = overrideVal;
  } else {
    var raw = parseFloat(document.getElementById(
      unit === 'sqm' ? 'areaSqM' :
      unit === 'ha' ? 'areaHa' :
      unit === 'acre' ? 'areaAcre' : 'areaSqFt'
    ).value);
    if (isNaN(raw)) return;
    if (unit === 'sqm') sqM = raw;
    else if (unit === 'ha') sqM = raw * 10000.0;
    else if (unit === 'acre') sqM = raw * 4046.8564224;
    else if (unit === 'sqft') sqM = raw / 10.7639104167;
  }

  if (unit !== 'sqm' || typeof overrideVal === 'number') document.getElementById('areaSqM').value = sqM.toFixed(3);
  if (unit !== 'ha') document.getElementById('areaHa').value = (sqM / 10000.0).toFixed(5);
  if (unit !== 'acre') document.getElementById('areaAcre').value = (sqM / 4046.8564224).toFixed(5);
  if (unit !== 'sqft') document.getElementById('areaSqFt').value = (sqM * 10.7639104167).toFixed(2);
}