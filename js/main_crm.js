/**
 * js/main.js — UI List Rendering, Drag-and-Drop Wiring & App Bootstrap
 */

function refreshUIAndMap(fitZoom) {
  const listEl = document.getElementById('stationQueueList');
  document.getElementById('stnCountBadge').textContent = stations.length;

  if (stations.length === 0) {
    listEl.innerHTML = `<div class="empty-msg">No stations loaded yet. Upload CRM.zip files above.</div>`;
    if (plotLayer) plotLayer.clearLayers();
    document.getElementById('areaPreviewBox').textContent = 'Lot Polygon: Need ≥ 3 Lot Corners';
    return;
  }

  listEl.innerHTML = stations.map((st, idx) => {
    const roleClass = st.role === 'TIE' ? 'role-tie' : (st.role === 'LOT' ? 'role-lot' : 'role-skip');
    const isCrm = st.sourceFile !== 'Manual Tie';
    const spreadTag = st.spreadMm !== null
      ? `<span style="color:${st.spreadMm <= 20 ? '#10b981' : '#ef4444'}; font-weight:700;">Spread: ${st.spreadMm.toFixed(1)}mm</span>`
      : `<span>${st.sourceFile}</span>`;

    return `
      <div class="stn-item ${roleClass}">
        <div class="stn-top">
          <div>
            <b>#${idx + 1} ${st.id}</b>
            <span class="badge ${isCrm ? 'badge-crm' : 'badge-bkl'}">${isCrm ? 'CRM.zip' : 'TIE'}</span>
          </div>
          ${spreadTag}
        </div>
        <div class="coords-row">
          <span>E: ${st.e.toFixed(3)} m</span>
          <span>N: ${st.n.toFixed(3)} m</span>
        </div>
        <div class="actions-row">
          <select style="padding:3px 5px; font-size:11px;" onchange="updateStationField(${idx}, 'role', this.value)">
            <option value="LOT" ${st.role === 'LOT' ? 'selected' : ''}>🔴 Lot Corner</option>
            <option value="TIE" ${st.role === 'TIE' ? 'selected' : ''}>🟡 Tie Control (Fixed)</option>
            <option value="SKIP" ${st.role === 'SKIP' ? 'selected' : ''}>⚪ Ignore / Skip</option>
          </select>
          <select style="padding:3px 5px; font-size:11px; width:95px;" onchange="updateStationField(${idx}, 'markType', this.value)">
            <option value="BKB" ${st.markType === 'BKB' ? 'selected' : ''}>BKB</option>
            <option value="BKL" ${st.markType === 'BKL' ? 'selected' : ''}>BKL</option>
            <option value="BL" ${st.markType === 'BL' ? 'selected' : ''}>BL</option>
            <option value="Pkt" ${st.markType === 'Pkt' ? 'selected' : ''}>Pkt</option>
            <option value="CRM" ${st.markType === 'CRM' ? 'selected' : ''}>CRM</option>
          </select>
          <button type="button" class="btn-sm" onclick="moveStation(${idx}, -1)" title="Move Up">↑</button>
          <button type="button" class="btn-sm" onclick="moveStation(${idx}, 1)" title="Move Down">↓</button>
          <button type="button" class="btn-sm" onclick="removeStation(${idx})" style="color:#f87171;" title="Remove">✕</button>
        </div>
      </div>
    `;
  }).join('');

  renderMap(fitZoom);
}

function setupDropzone() {
  const dz = document.getElementById('crmDropzone');
  if (!dz) return;
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    if (e.dataTransfer.files.length) {
      processCrmFiles(e.dataTransfer.files);
    }
  });
}

window.onload = function() {
  initLeafletMap();
  setupDropzone();
};
