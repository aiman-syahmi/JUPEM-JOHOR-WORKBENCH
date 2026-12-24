/**
 * js/main.js — Data-Source Gateway, Verification Tables, Sidebar Controls & Bootstrap
 * Copyright © CPDG Johor
 */

function bootstrapJupemWorkbench() {
  if (window._jupemWorkbenchBootstrapped) return;
  window._jupemWorkbenchBootstrapped = true;

  if (typeof setupDragAndDrop === 'function') setupDragAndDrop();
  if (typeof setupKeyboardListeners === 'function') setupKeyboardListeners();
  setupResizableSidebar();
  if (typeof syncPlotStyleUI === 'function') syncPlotStyleUI();

  var crsDropdown = document.getElementById('crsSelect');
  if (crsDropdown) crsDropdown.value = 'johor_gdm2000';

  try {
    if (typeof initLeafletMap === 'function') initLeafletMap();
  } catch (err) {
    console.warn("Leaflet init warning:", err);
    if (typeof showToast === 'function') {
      showToast("Map library still loading or offline—data parser ready.", "warning");
    }
  }

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();

  if (typeof setupPaTiffViewerInteractions === 'function') {
    setupPaTiffViewerInteractions();
  } else if (typeof initPaTiffViewer === 'function') {
    initPaTiffViewer();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapJupemWorkbench);
} else {
  bootstrapJupemWorkbench();
}
window.addEventListener('load', bootstrapJupemWorkbench);

function selectWorkspaceDataMode(mode) {
  var gateway = document.getElementById('dataModeGateway');
  var modeBar = document.getElementById('activeDataModeBar');
  var modeLabel = document.getElementById('activeDataModeLabel');
  var tabBar = document.querySelector('.tab-bar');

  var btnCrm = document.getElementById('tabCrmConvBtn');
  var btnUp = document.getElementById('tabUploadBtn');
  var btnLogs = document.getElementById('tabLogsBtn');
  var btnCogo = document.getElementById('tabCogoBtn');
  var btnStrata3d = document.getElementById('tabStrata3dBtn');

  var asciiCard = document.getElementById('asciiUploadCardWrap');
  var datCard = document.getElementById('datBlockCardWrap');

  if (gateway) gateway.style.display = 'none';
  if (modeBar) modeBar.style.display = 'flex';
  if (tabBar) tabBar.style.display = 'flex';
  if (btnStrata3d) btnStrata3d.style.display = 'block';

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
  var mapViewport = document.getElementById('mapViewport');

  document.querySelectorAll('.tab-content').forEach(el => { el.style.display = 'none'; });
  if (mapViewport) mapViewport.style.display = '';
  if (window.CrmConverter) window.CrmConverter.clearLayer();
  if (window.Strata3dBridge) window.Strata3dBridge.unmount();

  if (tabBar) tabBar.style.display = 'none';
  if (modeBar) modeBar.style.display = 'none';
  if (gateway) gateway.style.display = 'flex';
}

function clearAllJobData() {
  if (typeof resetJobState === 'function') resetJobState();

  var pasteArea = document.getElementById('importPasteArea');
  if (pasteArea) pasteArea.value = '';
  var initStn = document.getElementById('initialStn');
  if (initStn) initStn.value = '';
  var datumE = document.getElementById('datumE');
  if (datumE) datumE.value = '';
  var datumN = document.getElementById('datumN');
  if (datumN) datumN.value = '';
  var toastEl = document.getElementById('inspectorToast');
  if (toastEl) toastEl.style.display = 'none';

  var summaryEl = document.getElementById('importSummaryBox');
  if (summaryEl) summaryEl.innerText = 'Ready to import 16-ASCII .ZIP, .FBK, .TPS, .COR, .DAT, or .CSV files.';

  updateLineLogDropdowns();
  updateTable();
  updateStnTable();
  if (typeof renderMapLayers === 'function') renderMapLayers();
  if (typeof refreshCogoTab === 'function') refreshCogoTab();
  if (typeof map !== 'undefined' && map) map.setView([1.4655, 103.7578], 17);
  if (typeof showToast === 'function') showToast("Cleared all data.", "info");
}

function toggleDropdown(e, menuId) {
  if (e) e.stopPropagation();
  var menu = document.getElementById(menuId);
  if (!menu) return;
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
    { id: 'crm_conv',  el: 'tab-crm_conv',  btn: 'tabCrmConvBtn' },
    { id: 'upload',    el: 'tab-upload',    btn: 'tabUploadBtn' },
    { id: 'logs',      el: 'tab-logs',      btn: 'tabLogsBtn' },
    { id: 'cogo',      el: 'tab-cogo',      btn: 'tabCogoBtn' },
    { id: 'strata_3d', el: 'tab-strata_3d', btn: 'tabStrata3dBtn' }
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

  var mapViewport = document.getElementById('mapViewport');
  if (tab === 'strata_3d') {
    if (mapViewport) mapViewport.style.display = 'none';
    if (typeof toggleLeftSidebar === 'function') toggleLeftSidebar(false);
    if (typeof toggleRightSidebar === 'function') toggleRightSidebar(false);
    if (window.Strata3dBridge) {
      window.Strata3dBridge.mount({
        containerId: 'strata3dMountRoot',
        viewerUrl: './strata_3d/xeokit_minimal.html',
        handoffPatch: getStrata3dHandoffPatch()
      });
    }
  } else {
    if (mapViewport) mapViewport.style.display = '';
    if (window.Strata3dBridge) {
      window.Strata3dBridge.unmount();
    }
    if (typeof map !== 'undefined' && map) {
      setTimeout(function () { map.invalidateSize(true); }, 120);
    }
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
  var linesView = document.getElementById('log-subview-lines');
  var stnsView = document.getElementById('log-subview-stns');
  var linesBtn = document.getElementById('subTabLinesBtn');
  var stnsBtn = document.getElementById('subTabStnsBtn');

  if (linesView) linesView.style.display = (sub === 'lines') ? 'block' : 'none';
  if (stnsView) stnsView.style.display = (sub === 'stns') ? 'block' : 'none';
  if (linesBtn) linesBtn.classList.toggle('active', sub === 'lines');
  if (stnsBtn) stnsBtn.classList.toggle('active', sub === 'stns');
  if (sub === 'lines') updateTable(); else updateStnTable();
}

function setupResizableSidebar() {
  var sidebar = document.getElementById('controlsSidebar');
  var resizer = document.getElementById('dragResizer');
  if (!sidebar || !resizer) return;

  var isResizing = false;

  resizer.addEventListener('mousedown', function(e) {
    isResizing = true;
    resizer.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });

  window.addEventListener('mousemove', function(e) {
    if (!isResizing) return;
    if (e.clientX >= 280 && e.clientX <= 600) {
      sidebar.style.width = e.clientX + 'px';
      sidebar.style.minWidth = e.clientX + 'px';
      if (typeof map !== 'undefined' && map) map.invalidateSize();
    }
  });

  window.addEventListener('mouseup', function() {
    if (!isResizing) return;
    isResizing = false;
    resizer.classList.remove('resizing');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    if (typeof map !== 'undefined' && map) map.invalidateSize();
  });
}

function selectLegRecord(index, switchTabFlag) {
  selectedLegIndex = index;
  updateTableHighlight();
  if (typeof renderMapLayers === 'function') renderMapLayers();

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
  var toastEl = document.getElementById('inspectorToast');
  if (toastEl) toastEl.style.display = 'none';
  updateTableHighlight();
  if (typeof renderMapLayers === 'function') renderMapLayers();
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

  var badge = document.getElementById('lineCountBadge');
  if (badge) badge.innerText = legs.length;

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
  var badge = document.getElementById('stnCountBadge');
  if (badge) badge.innerText = points.length;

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
      if (typeof pickDatumMode !== 'undefined' && pickDatumMode && typeof togglePickDatum === 'function') {
        togglePickDatum();
      }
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

function getStrata3dHandoffPatch(extra) {
  var jobNoEl = document.getElementById('crmConvJobNo') || document.getElementById('marineJobNo') || document.getElementById('printJobNoInput');
  var lotNoEl = document.getElementById('crmConvLotNo') || document.getElementById('marineLotNo') || document.getElementById('printLotNoInput');
  var selectedId = (typeof inspectedStationId !== 'undefined' && inspectedStationId) ? String(inspectedStationId) : null;

  return Object.assign({
    mode: 'local_dimensions',
    job: {
      upi: jobNoEl ? jobNoEl.value.trim() : '',
      lotLabel: lotNoEl ? lotNoEl.value.trim() : '',
      paRef: ''
    },
    viewerState: {
      selectedParcelId: selectedId
    }
  }, extra || {});
}

function openStrata3dForJob(extraPatch) {
  if (window.Strata3dBridge) {
    window.Strata3dBridge.saveDraft(getStrata3dHandoffPatch(extraPatch));
  }
  switchTab('strata_3d');
}