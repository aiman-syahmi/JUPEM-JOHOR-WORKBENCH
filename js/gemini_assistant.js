/**
 * js/gemini_assistant.js — Embedded Gemini Cadastral Co-Pilot (Context-Aware + Multimodal PA Vision)
 * Automatically packages active 16-ASCII survey metrics, COGO checks, and active PA .TIFF/.PDF raster.
 * Copyright © CPDG Johor
 */

var geminiChatState = {
  apiKey: '',
  model: 'gemini-3.5-flash-lite',
  history: [], // Array of { role: 'user'|'model', parts: [...] }
  isSending: false
};

(function loadSavedGeminiConfig() {
  try {
    var savedKey = localStorage.getItem('kde_gemini_api_key_v1');
    var savedModel = localStorage.getItem('kde_gemini_model_v1');
    if (savedKey) geminiChatState.apiKey = savedKey;
    if (savedModel) geminiChatState.model = savedModel;
  } catch (e) { /* Ignore storage restrictions */ }
})();

function toggleGeminiDrawer(forceOpen) {
  var drawer = document.getElementById('geminiAssistantDrawer');
  if (!drawer) return;
  var shouldShow = (typeof forceOpen === 'boolean')
    ? forceOpen
    : (drawer.style.display === 'none' || !drawer.style.display);
  drawer.style.display = shouldShow ? 'flex' : 'none';

  if (shouldShow) {
    syncGeminiSettingsUI();
    var inputEl = document.getElementById('geminiPromptInput');
    if (inputEl) inputEl.focus();
  }
}

function toggleGeminiSettingsBar() {
  var bar = document.getElementById('geminiSettingsBar');
  if (!bar) return;
  bar.style.display = (bar.style.display === 'none' || !bar.style.display) ? 'block' : 'none';
  syncGeminiSettingsUI();
}

function syncGeminiSettingsUI() {
  var keyInput = document.getElementById('geminiApiKeyInput');
  var modelSel = document.getElementById('geminiModelSelect');
  var paVisionWrap = document.getElementById('geminiIncludePaWrap');

  if (keyInput) keyInput.value = geminiChatState.apiKey || '';
  if (modelSel) modelSel.value = geminiChatState.model || 'gemini-3.5-flash-lite';

  var activePa = (typeof getActivePaPlan === 'function') ? getActivePaPlan() : null;
  if (paVisionWrap) {
    paVisionWrap.style.display = (activePa && activePa.dataUrl) ? 'flex' : 'none';
  }
}

function saveGeminiSettings() {
  var keyInput = document.getElementById('geminiApiKeyInput');
  var modelSel = document.getElementById('geminiModelSelect');
  if (keyInput) geminiChatState.apiKey = keyInput.value.trim();
  if (modelSel) geminiChatState.model = modelSel.value;

  try {
    localStorage.setItem('kde_gemini_api_key_v1', geminiChatState.apiKey);
    localStorage.setItem('kde_gemini_model_v1', geminiChatState.model);
  } catch (e) { /* Ignore */ }

  var bar = document.getElementById('geminiSettingsBar');
  if (bar) bar.style.display = 'none';
  showToast("Gemini assistant settings saved.", "success");
}

function clearGeminiChat() {
  geminiChatState.history = [];
  var feed = document.getElementById('geminiChatFeed');
  if (feed) {
    feed.innerHTML =
      `<div style="background: rgba(0, 242, 255, 0.08); border: 1px solid rgba(0, 242, 255, 0.25); border-radius: 6px; padding: 8px 10px; font-size: 11px; color: #d8dce8; line-height: 1.45;">` +
      `<b>✨ Gemini Cadastral Co-Pilot Ready</b><br>` +
      `Ask anything about your loaded 16-ASCII survey, traverse misclosure, Star*Net LSA stats, KPUP Bil. 6/2009 tolerances, or open Pelan Akui (.TIFF/.PDF).` +
      `</div>`;
  }
}

/* ==========================================================================
   BUILD LIVE CADASTRAL CONTEXT SNAPSHOT FROM APP STATE
   ========================================================================== */

function buildLiveSurveyContextSummary() {
  var crsEl = document.getElementById('crsSelect');
  var crsName = crsEl ? crsEl.options[crsEl.selectedIndex].text : 'Johor Cassini (GDM2000)';

  var ctx = {
    jobNumber: (typeof activeJobNumber !== 'undefined' && activeJobNumber) ? activeJobNumber : 'None loaded',
    crs: crsName,
    stationCount: (typeof points !== 'undefined') ? points.length : 0,
    lineCount: (typeof legs !== 'undefined') ? legs.length : 0,
    datumFixes: (typeof datumPoints !== 'undefined') ? datumPoints : [],
    lots: [],
    traverseCircuits: [],
    starNetLSA: (typeof snSummaryInfo !== 'undefined' && snSummaryInfo) ? snSummaryInfo : null,
    selectedLine: null,
    activePelanAkui: null
  };

  if (typeof lotPolygons !== 'undefined' && lotPolygons.length > 0) {
    ctx.lots = lotPolygons.slice(0, 15).map(l => ({
      label: l.label,
      upi: l.upi || null,
      officialAreaSqM: l.officialArea || null,
      vertexCount: l.nodes ? l.nodes.length - 1 : 0
    }));
  }

  if (typeof tpsCircuits !== 'undefined' && tpsCircuits.length > 0 && typeof buildCircuitComputationData === 'function') {
    ctx.traverseCircuits = tpsCircuits.map((tc, idx) => {
      var cData = buildCircuitComputationData(idx);
      return {
        id: cData.circuitId,
        type: cData.isClosed ? 'Closed Loop' : 'Connecting',
        legCount: cData.rows.length,
        perimeterM: Number(cData.perim.toFixed(3)),
        dN_m: Number(cData.sumLat.toFixed(4)),
        dE_m: Number(cData.sumDep.toFixed(4)),
        linearMiscloseM: Number(cData.misclose.toFixed(4)),
        accuracyRatio: cData.ratioStr,
        class1Pass_1_8000: cData.pass
      };
    });
  }

  if (typeof selectedLegIndex !== 'undefined' && selectedLegIndex !== null && legs[selectedLegIndex]) {
    var sel = legs[selectedLegIndex];
    ctx.selectedLine = {
      from: sel.from,
      to: sel.to,
      bearing: sel.dmsFormatted,
      distanceM: Number(sel.dist.toFixed(3)),
      obsCode: sel.obsCode || '',
      layer: sel.layer || 'traverse'
    };
  }

  var activePa = (typeof getActivePaPlan === 'function') ? getActivePaPlan() : null;
  if (activePa) {
    ctx.activePelanAkui = {
      fileName: activePa.fileName,
      snappedToMap: Boolean(activePa.overlayLayer),
      anchorStn1: activePa.mapStn1 ? activePa.mapStn1.id : null,
      anchorStn2: activePa.mapStn2 ? activePa.mapStn2.id : null
    };
  }

  return JSON.stringify(ctx, null, 2);
}

/* ==========================================================================
   SEND PROMPT TO GEMINI (SUPPORTS DIRECT API KEY OR APPS SCRIPT PROXY)
   ========================================================================== */

function sendQuickGeminiPrompt(promptText) {
  var inputEl = document.getElementById('geminiPromptInput');
  if (inputEl) inputEl.value = promptText;
  submitGeminiPrompt();
}

function submitGeminiPrompt() {
  if (geminiChatState.isSending) return;

  var inputEl = document.getElementById('geminiPromptInput');
  var userText = inputEl ? inputEl.value.trim() : '';
  if (!userText) return;

  var includePaChk = document.getElementById('geminiIncludePaCheckbox');
  var activePa = (typeof getActivePaPlan === 'function') ? getActivePaPlan() : null;
  var attachPaImage = Boolean(includePaChk && includePaChk.checked && activePa && activePa.dataUrl);

  appendGeminiMessageBubble('user', userText, attachPaImage ? activePa.fileName : null);
  if (inputEl) inputEl.value = '';

  var liveContextJson = buildLiveSurveyContextSummary();
  var systemInstructionText =
    "You are an expert Malaysian Cadastral Survey & JUPEM eKadaster (KPUP Bil. 6/2009) assistant embedded inside 'KDE Beda Level', a web-GIS tool used by CPDG Johor and EQC officers.\n" +
    "Key domain context:\n" +
    "- 16-ASCII observation codes: 11=Backsight/Datum, 12=Traverse, 13/23=Subdivision line, 14=Closing check, 15=Initial bearing, 16=Calculated check (Ki), 22=Baseline check (Garis Asas), 24=Offset/TT, 26=Prior/Old Lot boundary (PO).\n" +
    "- Stone marks: BKL/pkL/BL=Old concrete boundary stone, BKB/pkB=New concrete boundary stone, Pkt=Traverse picket.\n" +
    "- JUPEM 4-stage adjustment pipeline: (1) Raw field survey -> (2) EQC Absolute LSA (3 fixed good marks, often fails upper/lower chi-square bound tests) -> (3) EQC Relative LSA (1 fixed good mark, produces certified Pelan Akui .TIFF values) -> (4) Post-PA NDCDB block adjustment (Star*Net multi-job block LSA, causing small mm/cm differences between signed PA .TIFF and NDCDB attribute tables).\n" +
    "- First-class traverse closure threshold is 1:8,000.\n" +
    "Be concise, practical, and reference the live survey metrics provided below.\n\n" +
    "LIVE WORKSPACE STATE:\n" + liveContextJson;

  var userParts = [{ text: userText }];
  if (attachPaImage && activePa.dataUrl.startsWith('data:image/')) {
    var splitIdx = activePa.dataUrl.indexOf(',');
    var header = activePa.dataUrl.substring(5, splitIdx);
    var mimeType = header.split(';')[0] || 'image/png';
    var base64Data = activePa.dataUrl.substring(splitIdx + 1);
    userParts.push({
      inline_data: {
        mime_type: mimeType,
        data: base64Data
      }
    });
  }

  geminiChatState.history.push({ role: 'user', parts: userParts });
  if (geminiChatState.history.length > 10) {
    geminiChatState.history = geminiChatState.history.slice(-10);
  }

  var loadingId = appendGeminiMessageBubble('model', '⏳ Analyzing survey data...', null, true);
  geminiChatState.isSending = true;

  // Option 1: Google Apps Script server-side proxy if hosted on GAS (no client API key needed)
  if (!geminiChatState.apiKey && typeof google !== 'undefined' && google.script && google.script.run) {
    google.script.run
      .withSuccessHandler(function(replyText) {
        geminiChatState.isSending = false;
        geminiChatState.history.push({ role: 'model', parts: [{ text: replyText }] });
        updateGeminiBubbleText(loadingId, replyText);
      })
      .withFailureHandler(function(err) {
        geminiChatState.isSending = false;
        updateGeminiBubbleText(loadingId, `⚠️ Server proxy error: ${err.message || err}`);
      })
      .askGeminiFromWebApp(systemInstructionText, userText);
    return;
  }

  // Option 2: Direct Gemini REST API call using user's API key
  if (!geminiChatState.apiKey) {
    geminiChatState.isSending = false;
    toggleGeminiSettingsBar();
    updateGeminiBubbleText(
      loadingId,
      "⚠️ Please enter your Gemini API key in the settings bar above (get one free from Google AI Studio) and click <b>Save</b>."
    );
    return;
  }

  var endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiChatState.model)}:generateContent?key=${encodeURIComponent(geminiChatState.apiKey)}`;

  fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemInstructionText }] },
      contents: geminiChatState.history,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 1200
      }
    })
  })
    .then(async function(res) {
      var data = await res.json();
      if (!res.ok) {
        var errMsg = (data && data.error && data.error.message) ? data.error.message : `HTTP ${res.status}`;
        throw new Error(errMsg);
      }
      var replyText = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts)
        ? data.candidates[0].content.parts.map(p => p.text || '').join('\n')
        : 'No response generated.';
      geminiChatState.history.push({ role: 'model', parts: [{ text: replyText }] });
      updateGeminiBubbleText(loadingId, replyText);
    })
    .catch(function(err) {
      console.error("Gemini API error:", err);
      updateGeminiBubbleText(loadingId, `⚠️ Gemini API Error: ${err.message || err}`);
    })
    .finally(function() {
      geminiChatState.isSending = false;
    });
}

function formatSimpleMarkdown(text) {
  var escaped = String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,0.08); padding:1px 4px; border-radius:3px;">$1</code>')
    .replace(/\n/g, '<br>');
}

function appendGeminiMessageBubble(role, text, attachedFileName, isTemp) {
  var feed = document.getElementById('geminiChatFeed');
  if (!feed) return null;

  var msgId = 'gemMsg_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  var isUser = (role === 'user');
  var badge = attachedFileName ? `<div style="font-size:9.5px; color:#ffea00; margin-bottom:3px;">📎 Attached PA: ${attachedFileName}</div>` : '';

  var div = document.createElement('div');
  div.id = msgId;
  div.style.cssText = isUser
    ? 'align-self: flex-end; max-width: 88%; background: #1e293b; border: 1px solid #334155; border-radius: 8px 8px 2px 8px; padding: 7px 10px; font-size: 11.5px; color: #f8fafc; line-height: 1.45;'
    : 'align-self: flex-start; max-width: 94%; background: rgba(15, 23, 42, 0.9); border: 1px solid #262d42; border-radius: 8px 8px 8px 2px; padding: 8px 10px; font-size: 11.5px; color: #e2e8f0; line-height: 1.5;';

  div.innerHTML = badge + (isTemp ? text : formatSimpleMarkdown(text));
  feed.appendChild(div);
  feed.scrollTop = feed.scrollHeight;
  return msgId;
}

function updateGeminiBubbleText(msgId, newText) {
  if (!msgId) return;
  var el = document.getElementById(msgId);
  if (el) {
    el.innerHTML = formatSimpleMarkdown(newText);
    var feed = document.getElementById('geminiChatFeed');
    if (feed) feed.scrollTop = feed.scrollHeight;
  }
}