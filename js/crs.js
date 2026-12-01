/**
 * js/crs.js — Malaysian State Cassini-Soldner (GDM2000 & Kertau 1948) -> WGS84
 * Copyright © CPDG Johor
 */

const CASSINI_STATE_ORIGINS = {
  "johor_kertau":      { lat: 2.0425, lng: 103.5627583, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "n9_kertau":         { lat: 2.712283333, lng: 101.9411667, e0: -242.0048934, n0: -948.546528, a: 6377304.063, f: 1/300.8017 },
  "pahang_kertau":     { lat: 3.710972222, lng: 102.4361778, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "selangor_kertau":   { lat: 3.680344444, lng: 101.5082444, e0: -21759.43848, n0: 55960.90576, a: 6377304.063, f: 1/300.8017 },
  "kelantan_kertau":   { lat: 5.893922222, lng: 102.1772917, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "terengganu_kertau": { lat: 4.946141667, lng: 102.8952083, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "perak_kertau":      { lat: 4.859380556, lng: 100.8167667, e0: 0.0, n0: 133453.6688, a: 6377304.063, f: 1/300.8017 },
  "penang_kertau":     { lat: 5.421325, lng: 100.3458694, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },
  "kedah_kertau":      { lat: 5.965147222, lng: 100.6375944, e0: 0.0, n0: 0.0, a: 6377304.063, f: 1/300.8017 },

  "johor_gdm2000":     { lat: 2.0425561000, lng: 103.5610659167, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "n9_gdm2000":        { lat: 2.7121205083, lng: 101.9397026917, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "pahang_gdm2000":    { lat: 3.7107479528, lng: 102.4346132556, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "selangor_gdm2000":  { lat: 3.6801049389, lng: 101.5068016139, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "terengganu_gdm2000":{ lat: 4.9458255111, lng: 102.8936124889, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "penang_gdm2000":    { lat: 5.4208900917, lng: 100.3446556222, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "kedah_gdm2000":     { lat: 5.9646726528, lng: 100.6363718333, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "perak_gdm2000":     { lat: 4.8590680222, lng: 100.8154084389, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 },
  "kelantan_gdm2000":  { lat: 5.8936332639, lng: 102.1756236917, e0: 0.0, n0: 0.0, a: 6378137.0, f: 1/298.257222101 }
};

function getCrsOrigin() {
  var crsKey = document.getElementById('crsSelect') ? document.getElementById('crsSelect').value : 'johor_gdm2000';
  var origin = CASSINI_STATE_ORIGINS[crsKey] || CASSINI_STATE_ORIGINS["johor_gdm2000"];
  if (crsKey === 'custom') {
    var baseLat = parseFloat(document.getElementById('datumLat').value) || 1.4655;
    var baseLng = parseFloat(document.getElementById('datumLng').value) || 103.7578;
    origin = { lat: baseLat, lng: baseLng, e0: 0, n0: 0, a: 6378137.0, f: 1/298.257222101 };
  }
  return origin;
}

function getWGS84Coords(easting, northing) {
  var origin = getCrsOrigin();
  var a = origin.a, f = origin.f;
  var e2 = 2 * f - f * f;
  var lat0 = origin.lat * (Math.PI / 180);
  var lng0 = origin.lng * (Math.PI / 180);

  function meridianDistance(phi) {
    return a * ((1 - e2/4 - 3*e2*e2/64 - 5*e2*e2*e2/256) * phi -
                (3*e2/8 + 3*e2*e2/32 + 45*e2*e2*e2/1024) * Math.sin(2*phi) +
                (15*e2*e2/256 + 45*e2*e2*e2/1024) * Math.sin(4*phi) -
                (35*e2*e2/3072) * Math.sin(6*phi));
  }

  var dx = easting - origin.e0;
  var dy = northing - origin.n0;
  var M1 = meridianDistance(lat0) + dy;

  var phi1 = lat0;
  for (var i = 0; i < 7; i++) {
    phi1 = phi1 + (M1 - meridianDistance(phi1)) / a;
  }

  var sinPhi1 = Math.sin(phi1), cosPhi1 = Math.cos(phi1), tanPhi1 = Math.tan(phi1);
  var N1 = a / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1);
  var R1 = a * (1 - e2) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5);
  var T1 = tanPhi1 * tanPhi1;
  var D = dx / N1;

  var lat = phi1 - (tanPhi1 * N1 / R1) * ((D * D / 2) - (1 + 3 * T1) * (Math.pow(D, 4) / 24));
  var lng = lng0 + (D - T1 * (Math.pow(D, 3) / 3) + (1 + 3 * T1) * T1 * (Math.pow(D, 5) / 15)) / cosPhi1;

  return { lat: lat * (180 / Math.PI), lng: lng * (180 / Math.PI) };
}

function togglePickDatum() {
  if (points.length === 0) {
    showToast("Import survey data first before picking a Fix station.", "warning");
    return;
  }
  pickDatumMode = !pickDatumMode;
  var btn = document.getElementById('pickDatumBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  btn.classList.toggle('active-pick', pickDatumMode);
  banner.style.display = pickDatumMode ? 'block' : 'none';
  mapDiv.classList.toggle('pick-cursor', pickDatumMode);
}

function addOrUpdateFixPoint() {
  var stnId = document.getElementById('initialStn').value.trim();
  var eVal = parseFloat(document.getElementById('datumE').value);
  var nVal = parseFloat(document.getElementById('datumN').value);

  if (!stnId || isNaN(eVal) || isNaN(nVal)) {
    showToast("Enter valid Station ID, Easting, and Northing.", "warning");
    return;
  }

  var existingPt = points.find(p => p.id.toLowerCase() === stnId.toLowerCase());
  if (existingPt) {
    var dE = eVal - existingPt.e;
    var dN = nVal - existingPt.n;
    points.forEach(p => { p.e += dE; p.n += dN; });
    datumPoints = [existingPt.id];
  } else {
    points.push({ id: stnId, e: eVal, n: nVal, markType: 'FIX' });
    datumPoints = [stnId];
  }

  updateTable();
  updateStnTable();
  renderMapLayers();
  zoomExtents();
  showToast(`🔺 Station ${stnId} set as Datum Fix (E: ${eVal.toFixed(3)}, N: ${nVal.toFixed(3)})`, "success");
}

function openDatumModal(stnId) {
  var pt = points.find(p => p.id === stnId);
  if (!pt) return;
  document.getElementById('datumStnId').value = pt.id;
  document.getElementById('datumStnDisplay').value = pt.id;
  document.getElementById('datumEastingInput').value = pt.e.toFixed(3);
  document.getElementById('datumNorthingInput').value = pt.n.toFixed(3);
  document.getElementById('datumModal').style.display = 'flex';
}

function closeDatumModal() {
  document.getElementById('datumModal').style.display = 'none';
}

function saveDatumCoordinates() {
  var stnId = document.getElementById('datumStnId').value;
  var newE = parseFloat(document.getElementById('datumEastingInput').value);
  var newN = parseFloat(document.getElementById('datumNorthingInput').value);
  if (isNaN(newE) || isNaN(newN)) { showToast("Enter valid coordinates.", "warning"); return; }

  document.getElementById('initialStn').value = stnId;
  document.getElementById('datumE').value = newE.toFixed(3);
  document.getElementById('datumN').value = newN.toFixed(3);
  closeDatumModal();
  addOrUpdateFixPoint();
}

function onCrsChange() {
  var val = document.getElementById('crsSelect').value;
  document.getElementById('customGpsBlock').style.display = (val === 'custom') ? 'block' : 'none';
  renderMapLayers();
  zoomExtents();
}