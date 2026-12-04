/**
 * js/state.js — Shared Application State, Constants & Notification Helpers
 * Copyright © CPDG Johor
 */

var points = [];
var legs = [];
var lotPolygons = [];
var datumPoints = [];
var selectedLegIndex = null;
var highlightedCircuitEdges = new Set(); // Stores canonical "stnA<->stnB" keys for active circuit highlight
var highlightedCircuitLabel = '';
var pickDatumMode = false;
var pickLotMode = false;
var manualLotNodes = [];
var inspectedStationId = null;
var toastTimer = null;

/* KPUP Bil. 6/2009 (.TPS / .COR / .LOT / .BDY / Star*Net) Metadata State */
var tpsCircuits = [];
var tpsLots = [];
var tpsControlPts = [];
var adjustedCoordsMap = {}; // { stnId: { e, n, markType, isFixed, source } }
var lotMetaMap = {};        // { upi: { area, centroidE, centroidN } }
var snSummaryInfo = null;   // { stations, observations, redundant, errorFactor, chiSquareOk }
var activeJobNumber = '';

/* Segregated Base NDCDB Block State (Star*Net .DAT / .PTS) */
var blockState = {
  fileName: '',
  rawDatText: '',
  points: [],
  legs: [],
  datumPoints: [],
  pointsById: {}
};

/* Leaflet Map & Layer Groups */
var map = null;
var activeTileLayer = null;
var currentBasemap = 'none';
var basemapAlpha = 0.85;

var ndcdbBlockLayer = null;
var lotPolygonsLayer = null;
var surveyLinesLayer = null;
var lineLabelsLayer = null;
var stationsLayer = null;

const TILE_PROVIDERS = {
  google_sat: 'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
  google_streets: 'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
  esri_sat: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}.jpg',
  osm: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
};

function showToast(message, type) {
  var toast = document.getElementById('globalToast');
  if (!toast) return;
  if (toastTimer) clearTimeout(toastTimer);

  toast.innerText = message;
  toast.style.borderColor = (type === 'warning' || type === 'error') ? '#ff3344' : '#00f2ff';
  toast.style.color = (type === 'warning' || type === 'error') ? '#ff5566' : '#ffffff';
  toast.style.display = 'block';

  toastTimer = setTimeout(function() { toast.style.display = 'none'; }, 3500);
}

function isLightSheet() {
  return currentBasemap === 'pelan_akui';
}

function resetJobState() {
  points = [];
  legs = [];
  lotPolygons = [];
  datumPoints = [];
  tpsCircuits = [];
  tpsLots = [];
  tpsControlPts = [];
  adjustedCoordsMap = {};
  lotMetaMap = {};
  snSummaryInfo = null;
  activeJobNumber = '';
  selectedLegIndex = null;
  inspectedStationId = null;

  highlightedCircuitEdges = new Set();
  highlightedCircuitLabel = '';
}

function resetBlockState() {
  blockState = {
    fileName: '',
    rawDatText: '',
    points: [],
    legs: [],
    datumPoints: [],
    pointsById: {}
  };
  if (ndcdbBlockLayer) ndcdbBlockLayer.clearLayers();
  var blockBox = document.getElementById('blockSummaryBox');
  if (blockBox) blockBox.innerText = 'No NDCDB block .DAT loaded.';
}

/* ==========================================================================
   CUSTOMIZABLE PLOT STYLING STATE (Line Color, Type, Weight, Text Color/Size)
   ========================================================================== */

const DEFAULT_PLOT_STYLES = {
  layers: {
    lot:      { color: '#ff4d4d', type: 'solid',  weight: 2.8 },
    traverse: { color: '#00f2ff', type: 'solid',  weight: 2.0 },
    tie:      { color: '#6c757d', type: 'dashed', weight: 1.2 },
    po:       { color: '#ffaa00', type: 'dashed', weight: 1.7 },
    subdiv:   { color: '#25d366', type: 'solid',  weight: 2.2 }
  },
  textColorAuto: true,
  textColor: '#ffffff',
  textSize: 11
};

var plotStyleConfig = JSON.parse(JSON.stringify(DEFAULT_PLOT_STYLES));

(function loadSavedPlotStyles() {
  try {
    var saved = localStorage.getItem('kde_plot_styles_v1');
    if (saved) {
      var parsed = JSON.parse(saved);
      if (parsed && parsed.layers) {
        Object.keys(DEFAULT_PLOT_STYLES.layers).forEach(k => {
          if (parsed.layers[k]) Object.assign(plotStyleConfig.layers[k], parsed.layers[k]);
        });
      }
      if (typeof parsed.textColorAuto === 'boolean') plotStyleConfig.textColorAuto = parsed.textColorAuto;
      if (parsed.textColor) plotStyleConfig.textColor = parsed.textColor;
      if (parsed.textSize) plotStyleConfig.textSize = parsed.textSize;
    }
  } catch (e) { /* Ignore storage restrictions */ }
})();

function savePlotStyles() {
  try {
    localStorage.setItem('kde_plot_styles_v1', JSON.stringify(plotStyleConfig));
  } catch (e) { /* Ignore */ }
}

function lineTypeToDashArray(type) {
  if (type === 'dashed') return '7, 5';
  if (type === 'dotted') return '2, 5';
  if (type === 'dashdot') return '9, 4, 2, 4';
  return null;
}

function syncPlotStyleUI() {
  var targetEl = document.getElementById('styleTargetLayer');
  if (!targetEl) return;
  var lyr = targetEl.value || 'lot';
  var cfg = plotStyleConfig.layers[lyr] || DEFAULT_PLOT_STYLES.layers.lot;

  document.getElementById('styleLineColor').value = cfg.color;
  document.getElementById('styleLineType').value = cfg.type;
  document.getElementById('styleLineWeight').value = cfg.weight;
  document.getElementById('styleLineWeightVal').innerText = cfg.weight;

  document.getElementById('styleTextAutoToggle').checked = plotStyleConfig.textColorAuto;
  document.getElementById('styleTextColor').value = plotStyleConfig.textColor;
  document.getElementById('styleTextSize').value = plotStyleConfig.textSize;
  document.getElementById('styleTextSizeVal').innerText = plotStyleConfig.textSize;
}

function updatePlotStyleFromUI() {
  var lyr = document.getElementById('styleTargetLayer').value || 'lot';
  var colorVal = document.getElementById('styleLineColor').value;
  var typeVal = document.getElementById('styleLineType').value;
  var weightVal = parseFloat(document.getElementById('styleLineWeight').value) || 2.0;

  plotStyleConfig.layers[lyr] = { color: colorVal, type: typeVal, weight: weightVal };
  document.getElementById('styleLineWeightVal').innerText = weightVal;

  plotStyleConfig.textColorAuto = document.getElementById('styleTextAutoToggle').checked;
  plotStyleConfig.textColor = document.getElementById('styleTextColor').value;
  plotStyleConfig.textSize = parseInt(document.getElementById('styleTextSize').value, 10) || 11;
  document.getElementById('styleTextSizeVal').innerText = plotStyleConfig.textSize;

  savePlotStyles();
  if (typeof renderMapLayers === 'function') renderMapLayers();
}

function resetPlotStyles() {
  plotStyleConfig = JSON.parse(JSON.stringify(DEFAULT_PLOT_STYLES));
  savePlotStyles();
  syncPlotStyleUI();
  if (typeof renderMapLayers === 'function') renderMapLayers();
  showToast("Reset plot styles to default.", "info");
}