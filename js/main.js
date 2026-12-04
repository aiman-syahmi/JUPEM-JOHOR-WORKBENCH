/**
 * js/main.js — Data-Source Gateway, Verification Tables, Sidebar Controls & Bootstrap
 * Copyright © CPDG Johor
 */

window.onload = function() {
  setupDragAndDrop();
  setupKeyboardListeners();
  setupResizableSidebar();
  if (typeof syncPlotStyleUI === 'function') syncPlotStyleUI();

  var crsDropdown = document.getElementById('crsSelect');
  if (crsDropdown) crsDropdown.value = 'johor_gdm2000';

  try {
    initLeafletMap();
  } catch (err) {
    console.warn("Leaflet init warning:", err);
    showToast("Map library still loading or offline—data parser ready.", "warning");
  }

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  if (typeof setupPaTiffViewerInteractions === 'function') setupPaTiffViewerInteractions();
};

function selectWorkspaceDataMode(mode) {
  var gateway = document.getElementById('dataModeGateway');
  var modeBar = document.getElementById('activeDataModeBar');
  var modeLabel = document.getElementById('activeDataModeLabel');
  var tabBar = document.querySelector('.tab-bar');

  var btnCrm = document.getElementById('tabCrmConvBtn');
  var btnUp = document.getElementById('tabUploadBtn');
  var btnLogs = document.getElementById('tabLogsBtn');
  var btnCogo = document.getElementById('tabCogoBtn');

  var asciiCard = document.getElementById('asciiUploadCardWrap');
  var datCard = document.getElementById('datBlockCardWrap');

  if (gateway) gateway.style.display = 'none';
  if (modeBar) modeBar.style.display = 'flex';
  if (tabBar) tabBar.style.display = 'flex';

  if (mode === 'crm') {
    if (modeLabel) { modeLabel.textContent = '🛰️ Mode: CRM → 16-ASCII'; modeLabel.style.color = '#d8b4fe'; }
    if (btnCrm) btnCrm.style.display = 'block';
    if (btnUp) btnUp.style.display = 'none';
    if (btnLogs) btnLogs.style.display = 'none';
    if (btnCogo) btnCogo.style.display = 'none';
    switchTab('crm_conv');
  } else if (mode === 'ascii') {
    if (modeLabel) { modeLabel.textContent = '📁 Mode: 16-ASCII EQC Audit'; modeLabel.style.color = '#00f2ff'; }
    if (btnCrm) btnCrm.style.display = 'none';
    if (btnUp) btnUp.style.display = 'block';
    if (btnLogs) btnLogs.style.display = 'block';
    if (btnCogo) btnCogo.style.display = 'block';
    if (asciiCard) asciiCard.style.display = 'block';
    if (datCard) datCard.style.display = 'none';
    switchTab('upload');
  } else if (mode === 'dat') {
    if (modeLabel) { modeLabel.textContent = '🧱 Mode: Star*Net .DAT Block'; modeLabel.style.color = '#fcd34d'; }
    if (btnCrm) btnCrm.style.display = 'none';
    if (btnUp) btnUp.style.display = 'block';
    if (btnLogs) btnLogs.style.display = 'none';
    if (btnCogo) btnCogo.style.display = 'none';
    if (asciiCard) asciiCard.style.display = 'none';
    if (datCard) datCard.style.display = 'block';
    switchTab('upload');
  }
}

function resetWorkspaceDataMode() {
  var gateway = document.getElementById('dataModeGateway');
  var modeBar = document.getElementById('activeDataModeBar');
  var tabBar = document.querySelector('.tab-bar');

  document.querySelectorAll('.tab-content').forEach(el => { el.style.display = 'none'; });
  if (window.CrmConverter) window.CrmConverter.clearLayer();

  if (tabBar) tabBar.style.display = 'none';
  if (modeBar) modeBar.style.display = 'none';
  if (gateway) gateway.style.display = 'flex';
}

function clearAllJobData() {
  resetJobState();

  document.getElementById('importPasteArea').value = '';
  document.getElementById('initialStn').value = '';
  document.getElementById('datumE').value = '';
  document.getElementById('datumN').value = '';
  document.getElementById('inspectorToast').style.display = 'none';
  var summaryEl = document.getElementById('importSummaryBox');
  if (summaryEl) summaryEl.innerText = 'Ready to import 16-ASCII .ZIP, .FBK, .TPS, .COR, .DAT, or .CSV files.';

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  renderMapLayers();
  if (typeof refreshCogoTab === 'function') refreshCogoTab();
  if (map) map.setView([1.4655, 103.7578], 17);
  showToast("Cleared all data.", "info");
}

function toggleDropdown(e, menuId) {
  if (e) e.stopPropagation();
  var menu = document.getElementById(menuId);
  var isOpen = menu.classList.contains('show');
  document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('show'));
  if (!isOpen) {
    menu.classList.add('show');
    if (menuId === 'styleDropdownMenu' && typeof syncPlotStyleUI === 'function') {
      syncPlotStyleUI();
    }
  }
}

window.addEventListener('click', function(e) {
  if (!e.target.closest('.dropdown-container')) {
    document.querySelectorAll('.dropdown-menu').forEach(m => m.classList.remove('show'));
  }
});

function switchTab(tab) {
  const tabs = [
    { id: 'crm_conv', el: 'tab-crm_conv', btn: 'tabCrmConvBtn' },
    { id: 'upload',   el: 'tab-upload',   btn: 'tabUploadBtn' },
    { id: 'logs',     el: 'tab-logs',     btn: 'tabLogsBtn' },
    { id: 'cogo',     el: 'tab-cogo',     btn: 'tabCogoBtn' }
  ];

  tabs.forEach(t => {
    const panel = document.getElementById(t.el);
    const button = document.getElementById(t.btn);
    if (panel) panel.style.display = (tab === t.id) ? 'block' : 'none';
    if (button) button.classList.toggle('active', tab === t.id);
  });

  if (tab === 'crm_conv' && window.CrmConverter) {
    window.CrmConverter.renderOnCadMap(true);
  } else if (window.CrmConverter) {
    window.CrmConverter.clearLayer();
  }

  if (tab === 'logs') {
    updateLineLogDropdowns();
    updateTable();
    updateStnTable();
  } else if (tab === 'cogo' && typeof refreshCogoTab === 'function') {
    refreshCogoTab();
  }
}

function switchLogSubTab(sub) {
  document.getElementById('log-subview-lines').style.display = (sub === 'lines') ? 'block' : 'none';
  document.getElementById('log-subview-stns').style.display = (sub === 'stns') ? 'block' : 'none';
  document.getElementById('subTabLinesBtn').classList.toggle('active', sub === 'lines');
  document.getElementById('subTabStnsBtn').classList.toggle('active', sub === 'stns');
  if (sub === 'lines') updateTable(); else updateStnTable();
}

function setupResizableSidebar() {
  var sidebar = document.getElementById('controlsSidebar');
  var resizer = document.getElementById('dragResizer');
  var isResizing = false;

  resizer.addEventListener('mousedown', function() {
    isResizing = true;
    resizer.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  window.addEventListener('mousemove', function(e) {
    if (!isResizing) return;
    if (e.clientX >= 280 && e.clientX <= 600) {
      sidebar.style.width = e.clientX + 'px';
      sidebar.style.minWidth = e.clientX + 'px';
      if (map) map.invalidateSize();
    }
  });

  window.addEventListener('mouseup', function() {
    if (isResizing) {
      isResizing = false;
      resizer.classList.remove('resizing');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (map) map.invalidateSize();
    }
  });
}

function selectLegRecord(index, switchTabFlag) {
  selectedLegIndex = index;
  updateTableHighlight();
  renderMapLayers();

  if (switchTabFlag) {
    switchTab('logs');
    switchLogSubTab('lines');
    var row = document.getElementById(`legRow_${index}`);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  if (typeof comparePaLineWithSurvey === 'function') comparePaLineWithSurvey();
}

function clearSelections() {
  selectedLegIndex = null;
  inspectedStationId = null;
  if (typeof highlightedCircuitEdges !== 'undefined') {
    highlightedCircuitEdges = new Set();
    highlightedCircuitLabel = '';
  }
  document.getElementById('inspectorToast').style.display = 'none';
  updateTableHighlight();
  renderMapLayers();
  if (typeof autoRunTraverseAudit === 'function') autoRunTraverseAudit();
}

function updateLineLogDropdowns() {
  var fromSelect = document.getElementById('filterFromStn');
  var toSelect = document.getElementById('filterToStn');
  if (!fromSelect || !toSelect) return;

  var curFrom = fromSelect.value, curTo = toSelect.value;
  var uniqueFrom = [...new Set(legs.map(l => l.from))].sort();
  var uniqueTo = [...new Set(legs.map(l => l.to))].sort();

  fromSelect.innerHTML = '<option value="">All From</option>' + uniqueFrom.map(id => `<option value="${id}" ${id === curFrom ? 'selected' : ''}>${id}</option>`).join('');
  toSelect.innerHTML = '<option value="">All To</option>' + uniqueTo.map(id => `<option value="${id}" ${id === curTo ? 'selected' : ''}>${id}</option>`).join('');
}

function updateTable() {
  var tbody = document.querySelector('#traverseTable tbody');
  if (!tbody) return;

  var layerFilter = document.getElementById('filterLayerType') ? document.getElementById('filterLayerType').value : '';
  var fromFilter = document.getElementById('filterFromStn') ? document.getElementById('filterFromStn').value : '';
  var toFilter = document.getElementById('filterToStn') ? document.getElementById('filterToStn').value : '';

  document.getElementById('lineCountBadge').innerText = legs.length;

  var rows = [];
  var maxRender = 500;
  for (var idx = 0; idx < legs.length; idx++) {
    var leg = legs[idx];
    var lyr = leg.layer || 'traverse';
    if ((!layerFilter || lyr === layerFilter) && (!fromFilter || leg.from === fromFilter) && (!toFilter || leg.to === toFilter)) {
      if (rows.length >= maxRender) {
        rows.push(`<tr><td colspan="6" style="text-align:center; color:#ffea00; font-size:10.5px;">Showing first ${maxRender} of ${legs.length} lines — use From/To filters above to narrow results</td></tr>`);
        break;
      }
      var isSel = (idx === selectedLegIndex);
      var tagColor = lyr === 'lot' ? '#ff6b6b' : (lyr === 'traverse' ? '#00f2ff' : (lyr === 'po' ? '#ffaa00' : (lyr === 'subdiv' ? '#25d366' : '#8a8d9b')));
      rows.push(`<tr id="legRow_${idx}" class="${isSel ? 'selected-row' : ''}" onclick="selectLegRecord(${idx}, false)">` +
        `<td>${leg.from}</td>` +
        `<td>${leg.to}</td>` +
        `<td>${leg.dmsFormatted}</td>` +
        `<td>${leg.dist.toFixed(3)}</td>` +
        `<td>${leg.obsCode || '-'}</td>` +
        `<td style="font-weight:700; color:${tagColor}; text-transform:uppercase;">${lyr}</td>` +
        `</tr>`);
    }
  }
  tbody.innerHTML = rows.join('');
}

function updateTableHighlight() {
  document.querySelectorAll('#traverseTable tbody tr').forEach((row, i) => {
    row.classList.toggle('selected-row', i === selectedLegIndex);
  });
}

function updateStnTable() {
  var tbody = document.querySelector('#stnTable tbody');
  if (!tbody) return;

  var filter = document.getElementById('stnSearchFilter') ? document.getElementById('stnSearchFilter').value.trim().toLowerCase() : '';
  document.getElementById('stnCountBadge').innerText = points.length;

  var datumSet = new Set(datumPoints);
  var rows = [];
  var maxRender = 500;
  for (var i = 0; i < points.length; i++) {
    var pt = points[i];
    var markStr = (pt.markType || 'STN').toLowerCase();
    if (!filter || pt.id.toLowerCase().includes(filter) || markStr.includes(filter)) {
      if (rows.length >= maxRender) {
        rows.push(`<tr><td colspan="5" style="text-align:center; color:#ffea00; font-size:10.5px;">Showing first ${maxRender} of ${points.length} stations — type in search box above to filter</td></tr>`);
        break;
      }
      var isFix = datumSet.has(pt.id);
      rows.push(`<tr onclick="openDatumModal('${pt.id}')">` +
        `<td style="font-weight:bold; color:${isFix ? '#ffea00' : '#ffffff'};">${pt.id}</td>` +
        `<td>${pt.markType || 'STN'}</td>` +
        `<td>${pt.e.toFixed(3)}</td>` +
        `<td>${pt.n.toFixed(3)}</td>` +
        `<td>${isFix ? '🔺 FIX' : '—'}</td>` +
        `</tr>`);
    }
  }
  tbody.innerHTML = rows.join('');
}

function setupKeyboardListeners() {
  window.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      clearSelections();
      if (pickDatumMode) togglePickDatum();
    }
  });
}

function toggleLegendCollapse() {
  var body = document.getElementById('mapLegendBody');
  var icon = document.getElementById('legendCollapseIcon');
  if (!body || !icon) return;
  var isHidden = body.style.display === 'none';
  body.style.display = isHidden ? 'block' : 'none';
  icon.innerText = isHidden ? '▾' : '▸';
}

function toggleLegendVisibility(show) {
  var legend = document.getElementById('mapLegend');
  if (legend) legend.style.display = show ? 'block' : 'none';
}