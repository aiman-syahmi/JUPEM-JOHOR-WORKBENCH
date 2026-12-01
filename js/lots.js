/**
 * js/lots.js — Multi-Lot Polygon Reconstruction (.TPS L-Blocks / .BDY / Heuristic) & Manual Pick
 * Copyright © CPDG Johor
 */

function isBoundaryStoneId(id) {
  var pt = points.find(p => p.id === id);
  if (!pt || !pt.markType) return false;
  var u = pt.markType.toUpperCase();
  return u === 'BKL' || u === 'PKL' || u === 'BKB' || u === 'PKB' || u === 'BL' || u === 'PL' || u === 'TT' || u.startsWith('PPBL');
}

function getBoundaryStonePoints() {
  var travDeg = {};
  legs.forEach(l => {
    if (l.layer === 'traverse' || l.layer === 'tie') {
      travDeg[l.from] = (travDeg[l.from] || 0) + 1;
      travDeg[l.to] = (travDeg[l.to] || 0) + 1;
    }
  });

  return points.filter(p => {
    if (!p.markType) return false;
    var u = p.markType.toUpperCase();
    if (u === 'BKL' || u === 'PKL' || u === 'BKB' || u === 'PKB' || u === 'BL' || u === 'PL' || u === 'TT') return true;
    if (u.startsWith('PPBL')) {
      var inPo = legs.some(l => l.layer === 'po' && (l.from === p.id || l.to === p.id));
      return (travDeg[p.id] || 0) <= 1 || inPo;
    }
    return false;
  });
}

function materializeLotEdges(polygonsList) {
  legs = legs.filter(l => l.layer !== 'lot');
  if (!polygonsList || polygonsList.length === 0) return;
  var pad = n => String(n).padStart(2, '0');
  var seenEdges = new Set();

  polygonsList.forEach(lot => {
    var cycleNodes = lot.nodes;
    if (!cycleNodes || cycleNodes.length < 4) return;
    for (var i = 0; i < cycleNodes.length - 1; i++) {
      var u = cycleNodes[i];
      var v = cycleNodes[i + 1];
      var edgeKey = [u, v].sort().join('<->');
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);

      var p1 = points.find(p => p.id === u);
      var p2 = points.find(p => p.id === v);
      if (!p1 || !p2) continue;

      var dE = p2.e - p1.e;
      var dN = p2.n - p1.n;
      var distM = Math.hypot(dE, dN);
      var decDeg = (Math.atan2(dE, dN) * (180 / Math.PI) + 360) % 360;

      var deg = Math.floor(decDeg);
      var remMin = (decDeg - deg) * 60;
      var min = Math.floor(remMin);
      var sec = Math.round((remMin - min) * 60);
      if (sec === 60) { sec = 0; min += 1; }
      if (min === 60) { min = 0; deg = (deg + 1) % 360; }

      legs.push({
        from: u, to: v, deg: deg, min: min, sec: sec,
        dmsFormatted: `${deg}-${pad(min)}-${pad(sec)}`,
        dist: distM, obsCode: lot.lotNo || 'LOT', layer: 'lot',
        p1: p1, p2: p2
      });
    }
  });
}

function sortNodesClockwise(nodeIds) {
  var unique = [...new Set(nodeIds)];
  var ptsList = unique.map(id => points.find(p => p.id === id)).filter(Boolean);
  if (ptsList.length < 3) return [];
  var cE = ptsList.reduce((acc, p) => acc + p.e, 0) / ptsList.length;
  var cN = ptsList.reduce((acc, p) => acc + p.n, 0) / ptsList.length;
  ptsList.sort((a, b) => {
    var azA = (Math.atan2(a.e - cE, a.n - cN) + 2 * Math.PI) % (2 * Math.PI);
    var azB = (Math.atan2(b.e - cE, b.n - cN) + 2 * Math.PI) % (2 * Math.PI);
    return azA - azB;
  });
  var res = ptsList.map(p => p.id);
  res.push(res[0]);
  return res;
}

function autoBuildLotFromSurvey() {
  // Priority 0: Authoritative .TPS L-Blocks or .BDY Lot Polygons
  if (tpsLots.length > 0) {
    var validTpsLots = tpsLots.filter(l =>
      l.nodes.length >= 4 && l.nodes.every(id => points.some(p => p.id === id))
    );
    if (validTpsLots.length > 0) {
      lotPolygons = validTpsLots.map(l => ({
        label: l.label,
        lotNo: l.lotNo,
        upi: l.upi,
        officialArea: l.officialArea,
        nodes: l.nodes.slice()
      }));
      materializeLotEdges(lotPolygons);
      return lotPolygons;
    }
  }

  var poLegs = legs.filter(l => l.layer === 'po');
  var subLegs = legs.filter(l => l.layer === 'subdiv');
  var allStones = getBoundaryStonePoints();
  var newStones = points.filter(p => {
    var u = (p.markType || '').toUpperCase();
    return u === 'BKB' || u === 'PKB' || u === 'TT';
  });

  // Stage 1: Multi-lot BKB clustering with parallel road-reserve splitting
  if (newStones.length >= 6) {
    var visitedNew = new Set();
    var clusters = [];
    newStones.forEach(st => {
      if (visitedNew.has(st.id)) return;
      var comp = [];
      var stack = [st];
      visitedNew.add(st.id);
      while (stack.length > 0) {
        var curr = stack.pop();
        comp.push(curr);
        newStones.forEach(other => {
          if (!visitedNew.has(other.id) && Math.hypot(other.e - curr.e, other.n - curr.n) <= 85.0) {
            visitedNew.add(other.id);
            stack.push(other);
          }
        });
      }
      if (comp.length >= 3) clusters.push(comp);
    });

    var splitClusters = [];
    clusters.forEach(comp => {
      var sortedIds = sortNodesClockwise(comp.map(p => p.id));
      var edges = [];
      for (var i = 0; i < sortedIds.length - 1; i++) {
        var p1 = points.find(p => p.id === sortedIds[i]);
        var p2 = points.find(p => p.id === sortedIds[i + 1]);
        if (!p1 || !p2) continue;
        var len = Math.hypot(p2.e - p1.e, p2.n - p1.n);
        var az = (Math.atan2(p2.e - p1.e, p2.n - p1.n) * 180 / Math.PI + 360) % 360;
        if (len >= 25.0) edges.push({ idx: i, u: p1, v: p2, len: len, az: az });
      }

      var roadSplit = null;
      for (var a = 0; a < edges.length; a++) {
        for (var b = a + 1; b < edges.length; b++) {
          var e1 = edges[a], e2 = edges[b];
          var diff = Math.abs(((e1.az - e2.az + 540) % 360) - 180);
          var antiDiff = Math.abs(((e1.az - (e2.az + 180) + 540) % 360) - 180);
          if (Math.min(diff, antiDiff) <= 0.15) {
            var ux = (e1.v.e - e1.u.e) / e1.len;
            var uy = (e1.v.n - e1.u.n) / e1.len;
            var perpDist = Math.abs((e2.u.e - e1.u.e) * uy - (e2.u.n - e1.u.n) * ux);
            if (perpDist >= 10.0 && perpDist <= 35.0) {
              roadSplit = { e1: e1, e2: e2, ux: ux, uy: uy };
              break;
            }
          }
        }
        if (roadSplit) break;
      }

      if (roadSplit) {
        var midE = (roadSplit.e1.u.e + roadSplit.e2.u.e) / 2;
        var midN = (roadSplit.e1.u.n + roadSplit.e2.u.n) / 2;
        var sideA = [], sideB = [];
        comp.forEach(p => {
          var s = (p.e - midE) * roadSplit.uy - (p.n - midN) * roadSplit.ux;
          if (s >= 0) sideA.push(p); else sideB.push(p);
        });
        if (sideA.length >= 3) splitClusters.push(sideA);
        if (sideB.length >= 3) splitClusters.push(sideB);
      } else {
        splitClusters.push(comp);
      }
    });

    if (splitClusters.length >= 2) {
      splitClusters.sort((a, b) => {
        var avgA = a.reduce((s, p) => s + p.e, 0) / a.length;
        var avgB = b.reduce((s, p) => s + p.e, 0) / b.length;
        return avgA - avgB;
      });
      var builtLots = [];
      splitClusters.forEach((grp, idx) => {
        var cyc = sortNodesClockwise(grp.map(p => p.id));
        if (cyc.length >= 4) builtLots.push({ label: `LOT ${idx + 1}`, nodes: cyc });
      });
      if (builtLots.length >= 2) {
        lotPolygons = builtLots;
        materializeLotEdges(lotPolygons);
        return lotPolygons;
      }
    }
  }

  // Stage 2: PO (Code 26) + Subdivision (Code 13/23/24) Chain Closure
  var poAndSubLegs = poLegs.concat(subLegs);
  var cycle = [];

  if (poAndSubLegs.length >= 2) {
    var adj = {};
    poAndSubLegs.forEach(l => {
      if (!adj[l.from]) adj[l.from] = [];
      if (!adj[l.to]) adj[l.to] = [];
      if (!adj[l.from].includes(l.to)) adj[l.from].push(l.to);
      if (!adj[l.to].includes(l.from)) adj[l.to].push(l.from);
    });

    var visited = new Set();
    var bestComp = [];
    Object.keys(adj).forEach(startNode => {
      if (visited.has(startNode)) return;
      var comp = [];
      var stack = [startNode];
      visited.add(startNode);
      while (stack.length > 0) {
        var curr = stack.pop();
        comp.push(curr);
        (adj[curr] || []).forEach(nxt => {
          if (!visited.has(nxt)) { visited.add(nxt); stack.push(nxt); }
        });
      }
      if (comp.length > bestComp.length) bestComp = comp;
    });

    if (bestComp.length >= 3) {
      var endpoints = bestComp.filter(id => (adj[id] || []).length === 1);
      if (endpoints.length === 2) {
        var chain = [endpoints[0]];
        var prev = null;
        var curr = endpoints[0];
        while (curr !== endpoints[1]) {
          var nexts = (adj[curr] || []).filter(n => n !== prev);
          if (nexts.length === 0) break;
          prev = curr;
          curr = nexts[0];
          chain.push(curr);
        }

        var pEnd = points.find(p => p.id === chain[chain.length - 1]);
        var pStart = points.find(p => p.id === chain[0]);
        if (pEnd && pStart) {
          var chordDx = pStart.e - pEnd.e;
          var chordDy = pStart.n - pEnd.n;
          var chordLen = Math.hypot(chordDx, chordDy);

          var interiorCrossSum = 0;
          for (var cIdx = 1; cIdx < chain.length - 1; cIdx++) {
            var pMid = points.find(p => p.id === chain[cIdx]);
            if (pMid) interiorCrossSum += chordDx * (pMid.n - pEnd.n) - chordDy * (pMid.e - pEnd.e);
          }

          var bridgeStones = allStones.filter(st => {
            if (chain.includes(st.id)) return false;
            var d1 = Math.hypot(st.e - pEnd.e, st.n - pEnd.n);
            var d2 = Math.hypot(st.e - pStart.e, st.n - pStart.n);
            if (d1 > chordLen * 1.15 || d2 > chordLen * 1.15) return false;
            var cross = chordDx * (st.n - pEnd.n) - chordDy * (st.e - pEnd.e);
            return (interiorCrossSum === 0) || (cross * interiorCrossSum < 0);
          });

          bridgeStones.sort((a, b) => {
            var projA = (a.e - pEnd.e) * chordDx + (a.n - pEnd.n) * chordDy;
            var projB = (b.e - pEnd.e) * chordDx + (b.n - pEnd.n) * chordDy;
            return projA - projB;
          });

          cycle = chain.concat(bridgeStones.map(s => s.id));
          var signedArea = 0;
          for (var k = 0; k < cycle.length; k++) {
            var pa = points.find(p => p.id === cycle[k]);
            var pb = points.find(p => p.id === cycle[(k + 1) % cycle.length]);
            if (pa && pb) signedArea += (pa.e * pb.n - pb.e * pa.n);
          }
          if (signedArea > 0) cycle.reverse();
          cycle.push(cycle[0]);
        }
      } else if (endpoints.length === 0 && newStones.length >= 2) {
        var retainedPoNodes = bestComp.filter(id => {
          var pt = points.find(p => p.id === id);
          if (!pt) return false;
          return !newStones.some(ns => {
            var d = Math.hypot(ns.e - pt.e, ns.n - pt.n);
            return d > 1.0 && d < 25.0;
          });
        });
        var mergedIds = [...new Set(retainedPoNodes.concat(newStones.map(s => s.id)))];
        if (mergedIds.length >= 3) cycle = sortNodesClockwise(mergedIds);
      }
    }
  }

  // Stage 3: Fallback for Star*Net .DAT files
  if (cycle.length < 4 || cycle[0] !== cycle[cycle.length - 1]) {
    var tieLegs = legs.filter(l => l.layer === 'tie');
    var cornerPts = [];

    if (tieLegs.length >= 3) {
      var spursByParent = {};
      tieLegs.forEach(l => {
        var p1Trav = (l.p1 && (l.p1.markType === 'Pkt' || !isBoundaryStoneId(l.from)));
        var parentId = p1Trav ? l.from : l.to;
        var childId = p1Trav ? l.to : l.from;
        if (!spursByParent[parentId]) spursByParent[parentId] = [];
        if (!spursByParent[parentId].includes(childId)) spursByParent[parentId].push(childId);
      });

      Object.keys(spursByParent).forEach(parentId => {
        var pParent = points.find(p => p.id === parentId);
        var children = spursByParent[parentId];
        if (!pParent) return;

        if (children.length <= 2) {
          children.forEach(cid => {
            var pt = points.find(p => p.id === cid);
            if (pt) cornerPts.push(pt);
          });
        } else {
          var nonDatum = children.filter(cid => !datumPoints.includes(cid));
          var pool = nonDatum.length >= 2 ? nonDatum : children;
          pool.sort((a, b) => {
            var pa = points.find(p => p.id === a);
            var pb = points.find(p => p.id === b);
            var da = pa ? Math.hypot(pa.e - pParent.e, pa.n - pParent.n) : 0;
            var db = pb ? Math.hypot(pb.e - pParent.e, pb.n - pParent.n) : 0;
            return db - da;
          });
          pool.slice(0, 2).forEach(cid => {
            var pt = points.find(p => p.id === cid);
            if (pt) cornerPts.push(pt);
          });
        }
      });
    }

    if (cornerPts.length < 3) cornerPts = allStones.slice();
    if (cornerPts.length >= 3) cycle = sortNodesClockwise(cornerPts.map(p => p.id));
  }

  if (cycle.length >= 4 && cycle[0] === cycle[cycle.length - 1]) {
    lotPolygons = [{ label: 'LOT 1', nodes: cycle }];
    materializeLotEdges(lotPolygons);
    return lotPolygons;
  }
  return [];
}

function togglePickLotMode() {
  if (points.length < 3) {
    showToast("Import survey data first before picking Lot stones.", "warning");
    return;
  }
  if (pickDatumMode) togglePickDatum();

  pickLotMode = !pickLotMode;
  manualLotNodes = [];
  var btn = document.getElementById('pickLotBtn');
  var banner = document.getElementById('pickBanner');
  var mapDiv = document.getElementById('cadMap');

  btn.classList.toggle('active-pick', pickLotMode);
  if (pickLotMode) {
    banner.innerText = "🎯 PICK LOT STONES: CLICK BOUNDARY STONES IN ORDER (CLICK START STONE AGAIN TO CLOSE)";
    banner.style.display = 'block';
    mapDiv.classList.add('pick-cursor');
  } else {
    banner.style.display = 'none';
    mapDiv.classList.remove('pick-cursor');
  }
}