/**
 * js/exporter_16ascii.js — JUPEM 16-ASCII Package (.ZIP) Generator
 * Synthesizes .FBK, .COR, .COO, .TPS, .LOT, .BDY, .JOB, and Star*Net SN/*.DAT
 */

function padR(str, len) {
  return String(str).padEnd(len, ' ').slice(0, len);
}

async function export16AsciiZip() {
  const activePts = stations.filter(s => s.role !== 'SKIP');
  const tiePts = activePts.filter(s => s.role === 'TIE');
  const lotPts = activePts.filter(s => s.role === 'LOT');

  if (lotPts.length < 3) {
    setStatus('⚠️ Need at least 3 Lot Corners to export a valid 16-ASCII lot.');
    return;
  }

  const jobRaw = (document.getElementById('jobNoInput').value.trim() || 'PUBLJ901_2026').toUpperCase();
  const lotNo = document.getElementById('lotNoInput').value.trim() || '50101';
  const stateCode = document.getElementById('stateCodeInput').value.trim().padStart(2, '0');
  const distCode = document.getElementById('distCodeInput').value.trim().padStart(2, '0');
  const mukimCode = document.getElementById('mukimCodeInput').value.trim().padStart(2, '0');
  const upi = `${stateCode}${distCode}${mukimCode}000${lotNo}`;

  // Assign sequential numeric IDs (1..N) for strict 16-ASCII compatibility
  const ordered = [...tiePts, ...lotPts];
  ordered.forEach((st, i) => { st.seqId = String(i + 1); });

  const jobPrefix = padR(jobRaw.slice(0, 10), 10) + padR(jobRaw.slice(10) || '', 20);
  const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const areaSqm = calcShoelaceArea(lotPts);

  // 1. .COO & .COR (JUPEM .COO/.COR stores Northing first, Easting second)
  const cooLines = ordered.map(st => {
    const fixFlag = st.role === 'TIE' ? '!' : ' ';
    const codeNum = st.role === 'TIE' ? '9' : '4';
    return `${jobPrefix}${padR(st.seqId, 10)}${padR(st.markType, 20)}${padR(st.n.toFixed(3), 12)}${padR(st.e.toFixed(3), 12)}${padR(codeNum, 10)}${padR(fixFlag, 30)}`;
  }).join('\r\n') + '\r\n';

  // 2. .FBK (Synthesized GNSS/Control Vectors)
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

  // 3. .TPS (Traverse T, Lot L, Fixed Control K — K uses Easting, Northing)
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

  // 4. .LOT & .BDY
  const centE = lotPts.reduce((s, p) => s + p.e, 0) / lotPts.length;
  const centN = lotPts.reduce((s, p) => s + p.n, 0) / lotPts.length;
  const lotTxt = `${padR(upi, 16)}${padR(centN.toFixed(3), 12)}${padR(centE.toFixed(3), 12)}${padR(areaSqm.toFixed(3), 16)}M  \r\n`;

  const bdyTxt = lotPts.map((p1, i) => {
    const p2 = lotPts[(i + 1) % lotPts.length];
    const inv = inverseGrid(p1, p2);
    return `${padR(upi, 16)}${padR(p1.markType, 13)}${padR(p1.seqId, 10)}${padR(p1.n.toFixed(3), 12)}${padR(p1.e.toFixed(3), 12)}P${padR(inv.dddmmss, 9)}${padR(inv.dist.toFixed(3), 10)}M  ${padR(p2.markType, 13)}${padR(p2.seqId, 10)}${padR(p2.n.toFixed(3), 12)}${padR(p2.e.toFixed(3), 12)}P11 0             0           `;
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

  // Bundle into JUPEM 16-ASCII .ZIP structure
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
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${jobRaw}_ASCII.zip`;
  a.click();

  setStatus(`📦 Exported ${jobRaw}_ASCII.zip (${lotPts.length} lot corners, ${tiePts.length} tie anchors, ${areaSqm.toFixed(3)} m²).`);
}
