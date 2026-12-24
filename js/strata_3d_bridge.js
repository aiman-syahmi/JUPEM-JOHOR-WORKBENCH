/**
 * js/strata_3d_bridge.js — Connected-Tab Bridge for 3D PAB / Strata Inspector
 * Unmounts the viewer iframe/WebGL context on tab exit and persists only a JSON handoff draft.
 * Advisory visual-QA only (not statutory EQC / B4 sign-off).
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'kde_strata3d_handoff_draft_v1';
  const SCHEMA_VERSION = 'strata3d_handoff_v1';

  const state = {
    containerId: 'strata3dMountRoot',
    viewerUrl: './strata_3d/viewer.html', // Swap to your dedicated 3D PAB Inspector route
    iframe: null,
    isMounted: false,
    draft: loadDraft()
  };

  function defaultDraft() {
    return {
      schemaVersion: SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      advisoryOnly: true,
      mode: 'local_dimensions', // Switch to 'cassini_handoff' later if snapping to CRS
      job: {
        upi: '',
        lotLabel: '',
        paRef: ''
      },
      modelMeta: {
        fileName: null,
        schema: null,
        lengthUnit: null,
        scaleToMeters: 1,
        storeys: []
      },
      viewerState: {
        activeFloor: 'ALL',
        sliceZ: 16,
        xrayBoundaries: false,
        selectedParcelId: null
      },
      qaDraft: {
        notes: '',
        flaggedDeltas: []
      }
    };
  }

  function loadDraft() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultDraft();
      const parsed = JSON.parse(raw);
      return Object.assign(defaultDraft(), parsed, { advisoryOnly: true });
    } catch (_) {
      return defaultDraft();
    }
  }

  function saveDraft(patch) {
    if (patch && typeof patch === 'object') {
      state.draft = {
        ...state.draft,
        ...patch,
        job: { ...state.draft.job, ...(patch.job || {}) },
        modelMeta: { ...state.draft.modelMeta, ...(patch.modelMeta || {}) },
        viewerState: { ...state.draft.viewerState, ...(patch.viewerState || {}) },
        qaDraft: { ...state.draft.qaDraft, ...(patch.qaDraft || {}) },
        advisoryOnly: true,
        savedAt: new Date().toISOString()
      };
    } else {
      state.draft.savedAt = new Date().toISOString();
      state.draft.advisoryOnly = true;
    }

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.draft));
    } catch (_) {
      // Storage blocked or quota exceeded; keep in-memory draft
    }
    return state.draft;
  }

  function postHandoff() {
    if (!state.iframe || !state.iframe.contentWindow) return;
    state.iframe.contentWindow.postMessage(
      {
        type: 'STRATA3D_HANDOFF',
        payload: state.draft
      },
      '*'
    );
  }

  function handleMessage(event) {
    if (!state.iframe || event.source !== state.iframe.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'STRATA3D_DRAFT_UPDATE' && msg.payload) {
      saveDraft(msg.payload);
    } else if (msg.type === 'STRATA3D_READY') {
      postHandoff();
    }
  }

  /**
   * Mounts the 3D PAB Inspector iframe on tab entry.
   * @param {Object} [options] - { containerId, viewerUrl, handoffPatch }
   */
  function mount(options) {
    const opts = options || {};
    if (opts.containerId) state.containerId = opts.containerId;
    if (opts.viewerUrl) state.viewerUrl = opts.viewerUrl;
    if (opts.handoffPatch) saveDraft(opts.handoffPatch);

    const root = document.getElementById(state.containerId);
    if (!root) return;

    if (state.isMounted && state.iframe) {
      postHandoff();
      return;
    }

    root.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.id = 'strata3dFrame';
    iframe.src = state.viewerUrl;
    iframe.style.cssText = 'width:100%; height:100%; border:0; display:block; background:#0b0e14;';

    iframe.addEventListener('load', postHandoff);

    root.appendChild(iframe);
    state.iframe = iframe;
    state.isMounted = true;
    window.addEventListener('message', handleMessage);
  }

  /**
   * Unmounts the 3D viewer and forces WebGL/iframe teardown on tab exit.
   * Persists only the lightweight JSON handoff draft (no raw IFC/GLTF binaries).
   * @param {Object} [finalPatch]
   */
  function unmount(finalPatch) {
    if (finalPatch) saveDraft(finalPatch);
    window.removeEventListener('message', handleMessage);

    if (state.iframe) {
      try {
        state.iframe.contentWindow?.postMessage({ type: 'STRATA3D_DISPOSE' }, '*');
      } catch (_) {}
      state.iframe.src = 'about:blank';
      state.iframe.remove();
      state.iframe = null;
    }

    const root = document.getElementById(state.containerId);
    if (root) root.innerHTML = '';
    state.isMounted = false;
  }

  function clearDraft() {
    state.draft = defaultDraft();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
  }

  function exportDraftJson() {
    return JSON.stringify(state.draft, null, 2);
  }

  global.Strata3dBridge = {
    mount,
    unmount,
    saveDraft,
    getDraft: () => state.draft,
    exportDraftJson,
    clearDraft
  };
})(window);