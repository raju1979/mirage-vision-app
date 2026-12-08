import { parseReceiptFromTextRegions } from "./receipt.js";

/**
 * Mirage Vision Studio — Main Application Controller
 * Drives live webcam & static image analysis via WebAssembly Web Worker (/mirage.worker.js)
 */

const PALETTE = [
  "#38bdf8",
  "#34d399",
  "#fbbf24",
  "#f87171",
  "#c084fc",
  "#22d3ee",
  "#f472b6",
  "#a3e635",
  "#fb923c",
  "#818cf8",
];

const FORM_PRESETS = {
  general: {
    environment: { enum: ["indoor", "outdoor", "studio_or_graphic"] },
    has_readable_text: { enum: ["yes", "no"] },
    people_count: { type: "integer", minimum: 0, maximum: 8 },
    primary_subject: { type: "string" },
  },
  traffic: {
    sign_type: { enum: ["stop", "yield", "speed_limit", "street_name", "none"] },
    road_hazard: { enum: ["clear", "pedestrian", "vehicle", "obstruction"] },
    sign_count: { type: "integer", minimum: 0, maximum: 5 },
  },
  desk: {
    workspace_activity: { enum: ["coding_or_tech", "reading", "dining", "relaxing", "other"] },
    clutter_level: { enum: ["minimal", "moderate", "cluttered"] },
    device_count: { type: "integer", minimum: 0, maximum: 6 },
  },
  retail: {
    item_condition: { enum: ["intact", "opened", "damaged"] },
    label_legibility: { enum: ["clear", "partial", "none"] },
    item_count: { type: "integer", minimum: 0, maximum: 10 },
  },
};

// DOM References
const els = {
  engineDot: document.getElementById("engineDot"),
  engineStatusText: document.getElementById("engineStatusText"),
  latencyValue: document.getElementById("latencyValue"),
  fpsChip: document.getElementById("fpsChip"),
  fpsValue: document.getElementById("fpsValue"),

  tabImageMode: document.getElementById("tabImageMode"),
  tabCameraMode: document.getElementById("tabCameraMode"),
  imageControls: document.getElementById("imageControls"),
  cameraControls: document.getElementById("cameraControls"),

  dropzone: document.getElementById("dropzone"),
  fileInput: document.getElementById("fileInput"),
  analyzeBtn: document.getElementById("analyzeBtn"),
  clearBtn: document.getElementById("clearBtn"),

  cameraSelect: document.getElementById("cameraSelect"),
  startCameraBtn: document.getElementById("startCameraBtn"),
  stopCameraBtn: document.getElementById("stopCameraBtn"),
  pauseCameraBtn: document.getElementById("pauseCameraBtn"),

  langSelect: document.getElementById("langSelect"),
  resSelect: document.getElementById("resSelect"),
  keywordsInput: document.getElementById("keywordsInput"),

  engineBadge: document.getElementById("engineBadge"),
  wasmPct: document.getElementById("wasmPct"),
  wasmBar: document.getElementById("wasmBar"),
  modelPct: document.getElementById("modelPct"),
  modelBar: document.getElementById("modelBar"),
  preloadBtn: document.getElementById("preloadBtn"),

  reasoningSection: document.getElementById("reasoningSection"),
  detectedLangBadge: document.getElementById("detectedLangBadge"),
  reasoningBody: document.getElementById("reasoningBody"),

  toggleMasks: document.getElementById("toggleMasks"),
  toggleBoxes: document.getElementById("toggleBoxes"),
  toggleLabels: document.getElementById("toggleLabels"),
  toggleText: document.getElementById("toggleText"),
  toggleRelations: document.getElementById("toggleRelations"),
  toggleSpotlight: document.getElementById("toggleSpotlight"),
  viewportMeta: document.getElementById("viewportMeta"),

  emptyStage: document.getElementById("emptyStage"),
  mediaStage: document.getElementById("mediaStage"),
  webcamVideo: document.getElementById("webcamVideo"),
  displayCanvas: document.getElementById("displayCanvas"),
  liveBadge: document.getElementById("liveBadge"),
  statusMessage: document.getElementById("statusMessage"),
  jsonOutput: document.getElementById("jsonOutput"),
  copyJsonBtn: document.getElementById("copyJsonBtn"),

  inspTabPerception: document.getElementById("inspTabPerception"),
  inspTabReceipt: document.getElementById("inspTabReceipt"),
  inspTabForm: document.getElementById("inspTabForm"),
  perceptionPane: document.getElementById("perceptionPane"),
  receiptPane: document.getElementById("receiptPane"),
  formPane: document.getElementById("formPane"),
  scanReceiptBtn: document.getElementById("scanReceiptBtn"),
  receiptTimeBadge: document.getElementById("receiptTimeBadge"),
  receiptResultsBody: document.getElementById("receiptResultsBody"),

  confSlider: document.getElementById("confSlider"),
  confBadge: document.getElementById("confBadge"),
  inspectorEmpty: document.getElementById("inspectorEmpty"),

  sceneSection: document.getElementById("sceneSection"),
  scenePills: document.getElementById("scenePills"),
  objectsSection: document.getElementById("objectsSection"),
  objectsCount: document.getElementById("objectsCount"),
  objectsList: document.getElementById("objectsList"),
  ocrSection: document.getElementById("ocrSection"),
  ocrCount: document.getElementById("ocrCount"),
  ocrList: document.getElementById("ocrList"),
  relationsSection: document.getElementById("relationsSection"),
  relationsCount: document.getElementById("relationsCount"),
  relationsList: document.getElementById("relationsList"),

  formPresetSelect: document.getElementById("formPresetSelect"),
  formSchemaInput: document.getElementById("formSchemaInput"),
  runFormBtn: document.getElementById("runFormBtn"),
  liveFormToggle: document.getElementById("liveFormToggle"),
  formTimeBadge: document.getElementById("formTimeBadge"),
  formResultsBody: document.getElementById("formResultsBody"),
};

const ctx = els.displayCanvas.getContext("2d");
const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });

// Application State
const state = {
  mode: "image", // 'image' | 'camera'
  engineReady: false,
  worker: null,
  nextRequestId: 1,
  pendingCalls: new Map(),

  loadedImage: null,
  loadedImageName: "",
  loadedObjectUrl: null,

  cameraStream: null,
  cameraRunning: false,
  cameraPaused: false,
  cameraLoopActive: false,
  cameraAnimFrame: 0,
  emaFps: 0,

  lastResult: null,
  lastFormResult: null,
  lastReceipt: null,
  minConfidence: 0,
  hoveredObjectIdx: -1,
  selectedObjectIdx: -1,
  hoveredTextIdx: -1,
};

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------
function colorFor(idx) {
  return PALETTE[idx % PALETTE.length];
}

function hexToRgba(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function passesScore(item) {
  return !item || typeof item.score !== "number" || item.score >= state.minConfidence;
}

function setStatus(msg) {
  els.statusMessage.textContent = msg;
}

function setEngineIndicator(status, label) {
  els.engineDot.className = "status-dot " + status;
  els.engineStatusText.textContent = label;
}

function extractPackedRGB(source, srcWidth, srcHeight, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(srcWidth, srcHeight));
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));

  captureCanvas.width = width;
  captureCanvas.height = height;
  captureCtx.drawImage(source, 0, 0, width, height);

  const rgba = captureCtx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4) {
    rgb[j++] = rgba[i];
    rgb[j++] = rgba[i + 1];
    rgb[j++] = rgba[i + 2];
  }
  return { rgb, width, height };
}

function getPolygonList(obj) {
  if (!obj || !Array.isArray(obj.mask) || obj.mask.length === 0) return [];
  // mask can be either a flat array [x1,y1,x2,y2,...] or array of polygon arrays [[x1,y1,...], ...]
  if (typeof obj.mask[0] === "number") {
    return obj.mask.length >= 6 ? [obj.mask] : [];
  }
  return obj.mask.filter((poly) => Array.isArray(poly) && poly.length >= 6);
}

function buildObjectPath(obj, w, h) {
  const polys = getPolygonList(obj);
  if (polys.length > 0) {
    const path = new Path2D();
    for (const poly of polys) {
      for (let k = 0; k + 1 < poly.length; k += 2) {
        const px = (poly[k] / 1000) * w;
        const py = (poly[k + 1] / 1000) * h;
        if (k === 0) path.moveTo(px, py);
        else path.lineTo(px, py);
      }
      path.closePath();
    }
    return path;
  }
  if (Array.isArray(obj?.bbox) && obj.bbox.length === 4) {
    const [x1, y1, x2, y2] = obj.bbox;
    const p = new Path2D();
    p.rect((x1 / 1000) * w, (y1 / 1000) * h, ((x2 - x1) / 1000) * w, ((y2 - y1) / 1000) * h);
    return p;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Web Worker Management
// ---------------------------------------------------------------------------
function ensureWorker() {
  if (state.worker) return state.worker;

  const workerUrl = new URL(`${import.meta.env.BASE_URL}mirage.worker.js`, window.location.href);
  const worker = new Worker(workerUrl);
  worker.onmessage = (event) => {
    const msg = event.data || {};

    if (msg.type === "status") {
      setEngineIndicator("loading", msg.message || "Loading...");
      els.engineBadge.textContent = "loading";
      els.engineBadge.className = "badge busy";
      setStatus(msg.message || "Initializing Mirage WASM...");
      return;
    }

    if (msg.type === "progress") {
      const pct = msg.total ? Math.round((msg.received / msg.total) * 100) : null;
      const mb = (msg.received / 1048576).toFixed(1) + " MB";
      if (msg.stage === "wasm") {
        els.wasmBar.style.width = (pct ?? 100) + "%";
        els.wasmPct.textContent = pct !== null ? `${pct}% (${mb})` : mb;
      } else if (msg.stage === "model") {
        els.modelBar.style.width = (pct ?? 100) + "%";
        els.modelPct.textContent = pct !== null ? `${pct}% (${mb})` : mb;
      }
      return;
    }

    if (msg.type === "ready") {
      state.engineReady = true;
      els.wasmBar.style.width = "100%";
      els.modelBar.style.width = "100%";
      els.wasmPct.textContent = (msg.wasmSize / 1048576).toFixed(2) + " MB";
      els.modelPct.textContent = (msg.modelSize / 1048576).toFixed(1) + " MB";
      els.engineBadge.textContent = "ready";
      els.engineBadge.className = "badge ok";
      els.preloadBtn.textContent = "Engine & 2-bit Weights Loaded ✓";
      els.preloadBtn.disabled = true;
      setEngineIndicator("ready", "Mirage Ready (WASM)");
      return;
    }

    if (msg.type === "running") {
      return;
    }

    if (msg.type === "result") {
      const pending = state.pendingCalls.get(msg.id);
      if (pending) {
        state.pendingCalls.delete(msg.id);
        pending.resolve(msg);
      }
      return;
    }

    if (msg.type === "error") {
      const pending = state.pendingCalls.get(msg.id);
      if (pending) {
        state.pendingCalls.delete(msg.id);
        pending.reject(new Error(msg.message));
      } else {
        setEngineIndicator("error", "Engine Error");
        setStatus("Error: " + msg.message);
      }
    }
  };

  worker.onerror = (err) => {
    setEngineIndicator("error", "Worker Failed");
    setStatus("Web Worker error: " + (err.message || "Unknown failure"));
  };

  state.worker = worker;
  return worker;
}

function callWorkerDescribe({ rgb, width, height, options = {}, language = "", keywords = "" }) {
  const worker = ensureWorker();
  const id = state.nextRequestId++;
  return new Promise((resolve, reject) => {
    state.pendingCalls.set(id, { resolve, reject });
    worker.postMessage(
      {
        type: "describe",
        id,
        rgb,
        width,
        height,
        options,
        language,
        keywords,
      },
      [rgb.buffer]
    );
  });
}

function getInferenceMeta() {
  const maxEdge = Number(els.resSelect.value) || 512;
  const language = els.langSelect.value || "";
  const rawKw = els.keywordsInput.value.trim();
  const keywords = rawKw
    ? rawKw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .join("\n")
    : "";
  return { maxEdge, language, keywords };
}

// ---------------------------------------------------------------------------
// Canvas Overlay Rendering (Static Photo & Live 60fps Webcam)
// ---------------------------------------------------------------------------
function renderCanvasFrame() {
  const isLiveCam = state.mode === "camera" && state.cameraRunning;
  const source = isLiveCam ? els.webcamVideo : state.loadedImage;

  if (!source) {
    ctx.clearRect(0, 0, els.displayCanvas.width, els.displayCanvas.height);
    return;
  }

  const w = isLiveCam ? els.webcamVideo.videoWidth : state.loadedImage.naturalWidth;
  const h = isLiveCam ? els.webcamVideo.videoHeight : state.loadedImage.naturalHeight;
  if (!w || !h) return;

  if (els.displayCanvas.width !== w || els.displayCanvas.height !== h) {
    els.displayCanvas.width = w;
    els.displayCanvas.height = h;
  }

  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);

  const result = state.lastResult;
  if (!result) return;

  const objects = result.objects || [];
  const activeIdx = state.hoveredObjectIdx >= 0 ? state.hoveredObjectIdx : state.selectedObjectIdx;

  // 1. Spotlight Mask Cutout
  if (els.toggleSpotlight.checked && activeIdx >= 0 && objects[activeIdx] && passesScore(objects[activeIdx])) {
    const cutout = buildObjectPath(objects[activeIdx], w, h);
    if (cutout) {
      const dim = document.createElement("canvas");
      dim.width = w;
      dim.height = h;
      const dctx = dim.getContext("2d");
      dctx.fillStyle = "rgba(4, 7, 14, 0.66)";
      dctx.fillRect(0, 0, w, h);
      dctx.globalCompositeOperation = "destination-out";
      dctx.fill(cutout);
      ctx.drawImage(dim, 0, 0);

      ctx.save();
      ctx.strokeStyle = colorFor(activeIdx);
      ctx.lineWidth = Math.max(2.5, Math.round(w / 180));
      ctx.stroke(cutout);
      ctx.restore();
    }
  }

  const showMasks = els.toggleMasks.checked;
  const showBoxes = els.toggleBoxes.checked;
  const showLabels = els.toggleLabels.checked;
  const showText = els.toggleText.checked;
  const showRelations = els.toggleRelations.checked;

  const fontSize = Math.max(12, Math.round(w / 44));
  ctx.font = `600 ${fontSize}px Inter, -apple-system, sans-serif`;
  ctx.textBaseline = "top";

  // 2. Segmentation Masks
  if (showMasks) {
    objects.forEach((obj, idx) => {
      if (!passesScore(obj)) return;
      const polys = getPolygonList(obj);
      if (!polys.length) return;

      const color = colorFor(idx);
      const isActive = idx === activeIdx;

      ctx.save();
      if (activeIdx >= 0 && !isActive) ctx.globalAlpha = 0.25;
      for (const poly of polys) {
        ctx.beginPath();
        for (let k = 0; k + 1 < poly.length; k += 2) {
          const px = (poly[k] / 1000) * w;
          const py = (poly[k + 1] / 1000) * h;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = hexToRgba(color, isActive ? 0.48 : 0.26);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(color, 0.92);
        ctx.lineWidth = isActive ? Math.max(3, Math.round(w / 160)) : Math.max(1.5, Math.round(w / 320));
        ctx.stroke();
      }
      ctx.restore();
    });
  }

  // 3. Spatial Relation Arrows between Object Centroids
  if (showRelations && Array.isArray(result.relations) && result.relations.length > 0) {
    const idToCenter = new Map();
    objects.forEach((obj, idx) => {
      if (!passesScore(obj) || !Array.isArray(obj.bbox) || obj.bbox.length !== 4) return;
      if (!idToCenter.has(obj.id)) {
        const [x1, y1, x2, y2] = obj.bbox;
        idToCenter.set(obj.id, {
          cx: (((x1 + x2) / 2) / 1000) * w,
          cy: (((y1 + y2) / 2) / 1000) * h,
          color: colorFor(idx),
        });
      }
    });

    result.relations.forEach((rel) => {
      const from = idToCenter.get(rel.subject);
      const to = idToCenter.get(rel.object);
      if (!from || !to || (from.cx === to.cx && from.cy === to.cy)) return;

      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
      ctx.lineWidth = Math.max(1.5, Math.round(w / 340));
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(from.cx, from.cy);
      ctx.lineTo(to.cx, to.cy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Arrowhead
      const angle = Math.atan2(to.cy - from.cy, to.cx - from.cx);
      const headLen = Math.max(8, Math.round(w / 70));
      ctx.beginPath();
      ctx.moveTo(to.cx, to.cy);
      ctx.lineTo(to.cx - headLen * Math.cos(angle - Math.PI / 6), to.cy - headLen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(to.cx - headLen * Math.cos(angle + Math.PI / 6), to.cy - headLen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fillStyle = "#38bdf8";
      ctx.fill();

      if (showLabels && rel.predicate) {
        const mx = (from.cx + to.cx) / 2;
        const my = (from.cy + to.cy) / 2;
        const predText = String(rel.predicate).replace(/_/g, " ");
        const relFont = Math.max(10, Math.round(fontSize * 0.82));
        ctx.font = `600 ${relFont}px JetBrains Mono, monospace`;
        const tw = ctx.measureText(predText).width;
        const pad = 4;
        ctx.fillStyle = "rgba(7, 9, 14, 0.88)";
        ctx.fillRect(mx - tw / 2 - pad, my - relFont / 2 - pad, tw + pad * 2, relFont + pad * 2);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.6)";
        ctx.lineWidth = 1;
        ctx.strokeRect(mx - tw / 2 - pad, my - relFont / 2 - pad, tw + pad * 2, relFont + pad * 2);
        ctx.fillStyle = "#38bdf8";
        ctx.fillText(predText, mx - tw / 2, my - relFont / 2);
      }
      ctx.restore();
    });
  }

  // 4. Object Bounding Boxes & Labels
  ctx.font = `600 ${fontSize}px Inter, -apple-system, sans-serif`;
  objects.forEach((obj, idx) => {
    if (!passesScore(obj) || !Array.isArray(obj.bbox) || obj.bbox.length !== 4) return;
    if (!showBoxes && !showLabels) return;

    const [x1, y1, x2, y2] = obj.bbox;
    const px1 = (x1 / 1000) * w;
    const py1 = (y1 / 1000) * h;
    const px2 = (x2 / 1000) * w;
    const py2 = (y2 / 1000) * h;
    const color = colorFor(idx);
    const isActive = idx === activeIdx;

    ctx.save();
    if (activeIdx >= 0 && !isActive) ctx.globalAlpha = 0.32;

    if (showBoxes) {
      ctx.strokeStyle = color;
      ctx.lineWidth = isActive ? Math.max(3.5, Math.round(w / 140)) : Math.max(2, Math.round(w / 240));
      ctx.strokeRect(px1, py1, px2 - px1, py2 - py1);
    }

    if (showLabels || isActive) {
      const scoreText = typeof obj.score === "number" ? ` ${Math.round(obj.score * 100)}%` : "";
      const label = `${obj.name || "object"}${scoreText}`;
      const pad = 5;
      const tw = ctx.measureText(label).width;
      const bh = fontSize + pad * 2;
      let by = py1 - bh - 2;
      if (by < 0) by = py1 + 2;

      ctx.fillStyle = color;
      ctx.fillRect(px1, by, tw + pad * 2, bh);
      ctx.fillStyle = "#04101d";
      ctx.fillText(label, px1 + pad, by + pad);
    }
    ctx.restore();
  });

  // 5. OCR Text Regions
  if (showText && Array.isArray(result.text)) {
    result.text.forEach((t, ti) => {
      if (!passesScore(t) || !Array.isArray(t.bbox) || t.bbox.length !== 4) return;
      const [x1, y1, x2, y2] = t.bbox;
      const px1 = (x1 / 1000) * w;
      const py1 = (y1 / 1000) * h;
      const px2 = (x2 / 1000) * w;
      const py2 = (y2 / 1000) * h;

      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = ti === state.hoveredTextIdx ? Math.max(3, Math.round(w / 150)) : Math.max(1.8, Math.round(w / 300));
      ctx.strokeRect(px1, py1, px2 - px1, py2 - py1);
      ctx.setLineDash([]);

      if (showLabels && t.string) {
        const label = `“${t.string}”`;
        const pad = 4;
        const tw = ctx.measureText(label).width;
        const bh = fontSize + pad * 2;
        let by = py2 + 3;
        if (by + bh > h) by = py1 - bh - 3;

        ctx.fillStyle = "#fef3c7";
        ctx.fillRect(px1, by, tw + pad * 2, bh);
        ctx.fillStyle = "#111827";
        ctx.fillText(label, px1 + pad, by + pad);
      }
      ctx.restore();
    });
  }

  // 6. Highlight Extracted Receipt Grand Total Row if present
  if (state.lastReceipt?.totalRowBbox) {
    const [tx1, ty1, tx2, ty2] = state.lastReceipt.totalRowBbox;
    const px1 = (tx1 / 1000) * w - 6;
    const py1 = (ty1 / 1000) * h - 4;
    const pw = ((tx2 - tx1) / 1000) * w + 12;
    const ph = ((ty2 - ty1) / 1000) * h + 8;
    ctx.save();
    ctx.fillStyle = "rgba(52, 211, 153, 0.22)";
    ctx.fillRect(px1, py1, pw, ph);
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = Math.max(3, Math.round(w / 160));
    ctx.strokeRect(px1, py1, pw, ph);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Inspector & Sidebar UI Updates
// ---------------------------------------------------------------------------
function updateInspectorUI() {
  const res = state.lastResult;
  if (!res) {
    els.reasoningSection.hidden = true;
    els.sceneSection.hidden = true;
    els.objectsSection.hidden = true;
    els.ocrSection.hidden = true;
    els.relationsSection.hidden = true;
    els.inspectorEmpty.hidden = false;
    return;
  }

  // 1. Reasoning Trace
  const reasoning = typeof res.reasoning === "string" ? res.reasoning : "";
  const segments = reasoning.split("|").map((s) => s.trim()).filter(Boolean);
  if (segments.length > 0) {
    const langMatch = segments[0].match(/^lang:\s*(\w+)$/i);
    const steps = langMatch ? segments.slice(1) : segments;
    els.detectedLangBadge.hidden = !langMatch;
    if (langMatch) els.detectedLangBadge.textContent = langMatch[1];

    els.reasoningBody.innerHTML = "";
    steps.forEach((step, idx) => {
      const p = document.createElement("p");
      if (idx === steps.length - 1 && /^(cannot|can't|unable|unknown)/i.test(step)) {
        p.className = "caveat";
      }
      p.textContent = step;
      els.reasoningBody.appendChild(p);
    });
    els.reasoningSection.hidden = steps.length === 0;
  } else {
    els.reasoningSection.hidden = true;
  }

  // 2. Scene Attributes
  const scene = res.scene && typeof res.scene === "object" ? res.scene : null;
  const sceneEntries = scene ? Object.entries(scene).filter(([, v]) => v) : [];
  els.scenePills.innerHTML = "";
  if (sceneEntries.length > 0) {
    sceneEntries.forEach(([k, v]) => {
      const chip = document.createElement("span");
      chip.className = "scene-chip";
      chip.innerHTML = `<span class="k">${k.replace(/_/g, " ")}:</span><span class="v"></span>`;
      chip.querySelector(".v").textContent = typeof v === "object" ? JSON.stringify(v) : String(v);
      els.scenePills.appendChild(chip);
    });
    els.sceneSection.hidden = false;
  } else {
    els.sceneSection.hidden = true;
  }

  // 3. Objects List
  const objects = Array.isArray(res.objects) ? res.objects : [];
  els.objectsList.innerHTML = "";
  let visibleObjects = 0;
  objects.forEach((obj, idx) => {
    if (!passesScore(obj)) return;
    visibleObjects++;

    const li = document.createElement("li");
    li.className = "entity-item" + (idx === state.selectedObjectIdx ? " active" : "");
    li.dataset.index = String(idx);

    const attrs = [];
    if (obj.position) attrs.push(obj.position);
    if (obj.description && typeof obj.description === "object") {
      for (const key of ["color", "shape", "material", "state"]) {
        if (obj.description[key]) attrs.push(obj.description[key]);
      }
    }

    const scoreStr = typeof obj.score === "number" ? `${(obj.score * 100).toFixed(0)}%` : "—";
    li.innerHTML = `
      <span class="color-swatch" style="background:${colorFor(idx)}"></span>
      <div class="entity-body">
        <div class="entity-top">
          <span class="entity-name"></span>
          <span class="entity-score">${scoreStr}</span>
        </div>
        ${attrs.length ? `<div class="entity-attrs"></div>` : ""}
      </div>
    `;
    li.querySelector(".entity-name").textContent = `${obj.name || "object"} (#${obj.id ?? idx + 1})`;
    if (attrs.length) {
      li.querySelector(".entity-attrs").textContent = attrs.join(" · ");
    }

    li.addEventListener("mouseenter", () => {
      state.hoveredObjectIdx = idx;
      renderCanvasFrame();
    });
    li.addEventListener("mouseleave", () => {
      state.hoveredObjectIdx = -1;
      renderCanvasFrame();
    });
    li.addEventListener("click", () => {
      state.selectedObjectIdx = state.selectedObjectIdx === idx ? -1 : idx;
      updateInspectorUI();
      renderCanvasFrame();
    });

    els.objectsList.appendChild(li);
  });
  els.objectsCount.textContent =
    visibleObjects < objects.length ? `${visibleObjects}/${objects.length}` : String(objects.length);
  els.objectsSection.hidden = objects.length === 0;

  // 4. OCR Text List
  const texts = Array.isArray(res.text) ? res.text : [];
  els.ocrList.innerHTML = "";
  let visibleTexts = 0;
  texts.forEach((t, idx) => {
    if (!passesScore(t)) return;
    visibleTexts++;

    const li = document.createElement("li");
    li.className = "entity-item";
    const scoreStr = typeof t.score === "number" ? `${(t.score * 100).toFixed(0)}%` : "";
    li.innerHTML = `
      <span class="color-swatch" style="background:#fbbf24"></span>
      <div class="entity-body">
        <div class="entity-top">
          <span class="entity-name"></span>
          <span class="entity-score">${scoreStr}</span>
        </div>
        <div class="entity-attrs">Click to copy text</div>
      </div>
    `;
    li.querySelector(".entity-name").textContent = `“${t.string || ""}”`;
    li.addEventListener("mouseenter", () => {
      state.hoveredTextIdx = idx;
      renderCanvasFrame();
    });
    li.addEventListener("mouseleave", () => {
      state.hoveredTextIdx = -1;
      renderCanvasFrame();
    });
    li.addEventListener("click", async () => {
      if (!t.string) return;
      await navigator.clipboard.writeText(t.string).catch(() => {});
      li.querySelector(".entity-attrs").textContent = "Copied to clipboard ✓";
      setTimeout(() => {
        if (li.isConnected) li.querySelector(".entity-attrs").textContent = "Click to copy text";
      }, 1200);
    });
    els.ocrList.appendChild(li);
  });
  els.ocrCount.textContent = visibleTexts < texts.length ? `${visibleTexts}/${texts.length}` : String(texts.length);
  els.ocrSection.hidden = texts.length === 0;

  // 5. Spatial Relations & Events
  const relations = Array.isArray(res.relations) ? res.relations : [];
  const idToName = new Map();
  objects.forEach((o) => {
    if (o.id !== undefined && !idToName.has(o.id)) {
      idToName.set(o.id, o.name || `entity #${o.id}`);
    }
  });

  els.relationsList.innerHTML = "";
  relations.forEach((rel) => {
    const li = document.createElement("li");
    li.className = "relation-item";
    const subj = idToName.get(rel.subject) || `#${rel.subject}`;
    const obj = idToName.get(rel.object) || `#${rel.object}`;
    const pred = String(rel.predicate || "related_to").replace(/_/g, " ");
    li.innerHTML = `<span class="rel-node"></span><span class="rel-pred">→ ${pred} →</span><span class="rel-node"></span>`;
    const nodes = li.querySelectorAll(".rel-node");
    nodes[0].textContent = subj;
    nodes[1].textContent = obj;
    els.relationsList.appendChild(li);
  });
  els.relationsCount.textContent = String(relations.length);
  els.relationsSection.hidden = relations.length === 0;

  els.inspectorEmpty.hidden =
    !els.sceneSection.hidden || !els.objectsSection.hidden || !els.ocrSection.hidden || !els.relationsSection.hidden;
}

function renderFormResults(formObj, elapsedMs) {
  if (!formObj || typeof formObj !== "object") {
    els.formResultsBody.innerHTML = `<div class="empty-note">No form fields returned.</div>`;
    return;
  }

  if (typeof elapsedMs === "number") {
    els.formTimeBadge.hidden = false;
    els.formTimeBadge.textContent = `${Math.round(elapsedMs)} ms`;
  }

  els.formResultsBody.innerHTML = "";
  for (const [fieldKey, entry] of Object.entries(formObj)) {
    const card = document.createElement("div");
    card.className = "form-field-card";

    let val = entry && typeof entry === "object" && "value" in entry ? entry.value : entry;
    let abstained = false;
    if ((val === null || val === "-") && entry && typeof entry.probabilities === "object") {
      const topNamed = Object.entries(entry.probabilities)
        .filter(([k]) => k !== "-")
        .sort((a, b) => b[1] - a[1])[0];
      if (topNamed) {
        val = `${topNamed[0]} (${(topNamed[1] * 100).toFixed(1)}% · abstained)`;
        abstained = true;
      }
    }
    card.innerHTML = `
      <div class="form-field-head">
        <span class="form-field-key"></span>
        <span class="form-field-val"></span>
      </div>
      <div class="probs-wrap"></div>
    `;
    card.querySelector(".form-field-key").textContent = fieldKey;
    const valEl = card.querySelector(".form-field-val");
    valEl.textContent = String(val);
    if (abstained) valEl.style.color = "var(--amber)";

    const probsWrap = card.querySelector(".probs-wrap");
    if (entry && typeof entry.probabilities === "object") {
      const sorted = Object.entries(entry.probabilities)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6);

      for (const [choice, prob] of sorted) {
        const pct = Math.max(0, Math.min(100, prob * 100));
        const row = document.createElement("div");
        row.className = "prob-row";
        row.innerHTML = `
          <div class="prob-top">
            <span class="mono"></span>
            <span class="mono">${pct.toFixed(1)}%</span>
          </div>
          <div class="prob-bar"><div class="prob-fill" style="width:${pct.toFixed(1)}%"></div></div>
        `;
        row.querySelector(".prob-top span").textContent = choice;
        probsWrap.appendChild(row);
      }
    } else if (entry && typeof entry.probability === "number") {
      const pct = (entry.probability * 100).toFixed(1);
      const row = document.createElement("div");
      row.className = "prob-row";
      row.innerHTML = `
        <div class="prob-top"><span>Confidence</span><span class="mono">${pct}%</span></div>
        <div class="prob-bar"><div class="prob-fill" style="width:${pct}%"></div></div>
      `;
      probsWrap.appendChild(row);
    }

    els.formResultsBody.appendChild(card);
  }
}

// ---------------------------------------------------------------------------
// Image Analysis & Form Extraction Execution
// ---------------------------------------------------------------------------
async function analyzeCurrentImage() {
  if (!state.loadedImage) return;

  els.analyzeBtn.disabled = true;
  els.runFormBtn.disabled = true;
  const { maxEdge, language, keywords } = getInferenceMeta();

  try {
    setStatus("Running local Mirage forward pass in WebAssembly...");
    const { rgb, width, height } = extractPackedRGB(
      state.loadedImage,
      state.loadedImage.naturalWidth,
      state.loadedImage.naturalHeight,
      maxEdge
    );

    const response = await callWorkerDescribe({
      rgb,
      width,
      height,
      options: { mask_format: "polygons" },
      language,
      keywords,
    });

    state.lastResult = response.result;
    state.hoveredObjectIdx = -1;
    state.selectedObjectIdx = -1;

    els.latencyValue.textContent = `${Math.round(response.inferenceMs)} ms`;
    els.viewportMeta.textContent = `${state.loadedImageName} · ${state.loadedImage.naturalWidth}×${state.loadedImage.naturalHeight} (encoded ${width}×${height})`;
    els.jsonOutput.textContent = JSON.stringify(response.result, null, 2);

    updateInspectorUI();
    renderCanvasFrame();

    const objLen = (response.result.objects || []).length;
    const txtLen = (response.result.text || []).length;
    setStatus(
      `Analyzed in ${Math.round(response.inferenceMs)} ms — ${objLen} object(s), ${txtLen} text region(s) extracted locally.`
    );
  } catch (err) {
    setStatus("Analysis failed: " + (err.message || err));
  } finally {
    els.analyzeBtn.disabled = !state.loadedImage;
    els.runFormBtn.disabled = !(state.loadedImage || state.cameraRunning);
  }
}

async function runFormExtractionOnCurrentSource() {
  const isCam = state.mode === "camera" && state.cameraRunning;
  const source = isCam ? els.webcamVideo : state.loadedImage;
  if (!source) return;

  let formSchema;
  try {
    formSchema = JSON.parse(els.formSchemaInput.value);
    if (!formSchema || typeof formSchema !== "object" || Array.isArray(formSchema)) {
      throw new Error("Form schema must be a non-empty JSON object");
    }
  } catch (err) {
    setStatus("Invalid Form JSON Schema: " + err.message);
    return;
  }

  els.runFormBtn.disabled = true;
  const { maxEdge, language, keywords } = getInferenceMeta();
  const srcW = isCam ? els.webcamVideo.videoWidth : state.loadedImage.naturalWidth;
  const srcH = isCam ? els.webcamVideo.videoHeight : state.loadedImage.naturalHeight;

  try {
    setStatus("Evaluating schema-constrained form decisions...");
    const { rgb, width, height } = extractPackedRGB(source, srcW, srcH, maxEdge);
    const response = await callWorkerDescribe({
      rgb,
      width,
      height,
      options: { form: formSchema },
      language,
      keywords,
    });

    state.lastFormResult = response.result.form || response.result;
    renderFormResults(state.lastFormResult, response.inferenceMs);

    // Merge into terminal preview so user can inspect full JSON
    const combined = state.lastResult
      ? { ...state.lastResult, form: state.lastFormResult }
      : response.result;
    els.jsonOutput.textContent = JSON.stringify(combined, null, 2);
    setStatus(`Form decision completed in ${Math.round(response.inferenceMs)} ms.`);
  } catch (err) {
    setStatus("Form extraction error: " + (err.message || err));
  } finally {
    els.runFormBtn.disabled = !(state.loadedImage || state.cameraRunning);
  }
}

function extractBandPackedRGB(source, srcWidth, srcHeight, y0Frac, y1Frac, maxEdge = 768) {
  const sy = Math.floor(srcHeight * y0Frac);
  const sh = Math.max(1, Math.floor(srcHeight * (y1Frac - y0Frac)));
  const scale = Math.min(1, maxEdge / Math.max(srcWidth, sh));
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(sh * scale));

  captureCanvas.width = width;
  captureCanvas.height = height;
  captureCtx.drawImage(source, 0, sy, srcWidth, sh, 0, 0, width, height);

  const rgba = captureCtx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4) {
    rgb[j++] = rgba[i];
    rgb[j++] = rgba[i + 1];
    rgb[j++] = rgba[i + 2];
  }
  return { rgb, width, height };
}

function renderReceiptSummary(receipt, totalMs) {
  els.receiptTimeBadge.hidden = false;
  els.receiptTimeBadge.textContent = `${Math.round(totalMs)} ms`;

  const cur = receipt.currency || "";
  const fmt = (n) => (typeof n === "number" ? `${cur}${n.toFixed(2)}` : "—");

  const card = document.createElement("div");
  card.className = "receipt-card";

  // 1. Hero Bill Total
  const hero = document.createElement("div");
  hero.className = "receipt-hero";
  hero.innerHTML = `
    <div class="receipt-hero-top">
      <span>Extracted Bill Total</span>
      <span>${receipt.rows.length} OCR lines</span>
    </div>
    <div class="receipt-total-amount">${receipt.total !== null ? fmt(receipt.total) : "Not Detected"}</div>
    ${
      receipt.mathVerified
        ? `<div class="receipt-verified">✓ Math Verified (Subtotal + Tax − Discount = Total)</div>`
        : ""
    }
  `;
  card.appendChild(hero);

  // 2. Vendor / Invoice Metadata
  const metaRows = [
    ["Merchant / Vendor", receipt.vendor],
    ["Bill / Invoice No", receipt.invoiceNo],
    ["Date & Time", [receipt.date, receipt.time].filter(Boolean).join(" · ") || null],
    ["Customer", receipt.customer],
  ].filter(([, v]) => v);

  if (metaRows.length > 0) {
    const metaBox = document.createElement("div");
    metaBox.className = "receipt-meta-box";
    for (const [k, v] of metaRows) {
      const r = document.createElement("div");
      r.className = "receipt-meta-row";
      r.innerHTML = `<span class="k"></span><span class="v"></span>`;
      r.querySelector(".k").textContent = k;
      r.querySelector(".v").textContent = v;
      metaBox.appendChild(r);
    }
    card.appendChild(metaBox);
  }

  // 3. Line Items Table
  if (receipt.items.length > 0) {
    const table = document.createElement("table");
    table.className = "receipt-items-table";
    table.innerHTML = `
      <thead>
        <tr>
          <th>Item</th>
          <th class="num">Qty</th>
          <th class="num">Amount</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector("tbody");
    for (const item of receipt.items) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="item-name"></td>
        <td class="num">${item.qty !== null ? item.qty : "—"}</td>
        <td class="num">${fmt(item.amount)}</td>
      `;
      tr.querySelector(".item-name").textContent = item.name;
      tbody.appendChild(tr);
    }
    card.appendChild(table);
  }

  // 4. Financial Breakdown
  const breakdown = document.createElement("div");
  breakdown.className = "receipt-breakdown";
  const bRows = [
    ["Subtotal", receipt.subtotal],
    receipt.discount !== null ? ["Discount", -Math.abs(receipt.discount)] : null,
    receipt.tax !== null ? [receipt.taxLabel || "Tax", receipt.tax] : null,
    receipt.delivery !== null ? ["Delivery", receipt.delivery] : null,
  ].filter(Boolean);

  for (const [label, val] of bRows) {
    if (val === null) continue;
    const r = document.createElement("div");
    r.className = "receipt-breakdown-row";
    r.innerHTML = `<span></span><span class="mono">${val < 0 ? "-" + fmt(Math.abs(val)) : fmt(val)}</span>`;
    r.querySelector("span").textContent = label;
    breakdown.appendChild(r);
  }

  const grand = document.createElement("div");
  grand.className = "receipt-breakdown-row grand";
  grand.innerHTML = `<span>Grand Total</span><span class="mono">${fmt(receipt.total)}</span>`;
  breakdown.appendChild(grand);
  card.appendChild(breakdown);

  els.receiptResultsBody.innerHTML = "";
  els.receiptResultsBody.appendChild(card);
}

async function runTiledReceiptScan() {
  const isCam = state.mode === "camera" && state.cameraRunning;
  const source = isCam ? els.webcamVideo : state.loadedImage;
  if (!source) return;

  const srcW = isCam ? els.webcamVideo.videoWidth : state.loadedImage.naturalWidth;
  const srcH = isCam ? els.webcamVideo.videoHeight : state.loadedImage.naturalHeight;
  if (!srcW || !srcH) return;

  els.scanReceiptBtn.disabled = true;
  selectInspectorTab("receipt");

  const bands = [
    [0.0, 0.42],
    [0.30, 0.72],
    [0.58, 1.0],
  ];

  const tStart = performance.now();
  const collectedTexts = [...(state.lastResult?.text || [])];

  try {
    for (let i = 0; i < bands.length; i++) {
      const [y0, y1] = bands[i];
      setStatus(`Scanning receipt band ${i + 1} of ${bands.length} with Mirage CTC reader...`);
      const { rgb, width, height } = extractBandPackedRGB(source, srcW, srcH, y0, y1, 768);
      const res = await callWorkerDescribe({
        rgb,
        width,
        height,
        options: { sections: ["text"], max_text_lines: 32, text_conf: 0.08 },
      });

      for (const t of res.result.text || []) {
        if (!Array.isArray(t.bbox) || t.bbox.length !== 4) continue;
        const [bx1, by1, bx2, by2] = t.bbox;
        const gy1 = Math.round((y0 + (by1 / 1000) * (y1 - y0)) * 1000);
        const gy2 = Math.round((y0 + (by2 / 1000) * (y1 - y0)) * 1000);
        collectedTexts.push({
          string: t.string,
          score: t.score,
          bbox: [bx1, gy1, bx2, gy2],
        });
      }
    }

    const totalMs = performance.now() - tStart;
    const receipt = parseReceiptFromTextRegions(collectedTexts);
    state.lastReceipt = receipt;

    // Upgrade active perception text boxes with the full merged high-DPI OCR boxes!
    if (state.lastResult) {
      state.lastResult.text = receipt.mergedTextRegions;
      updateInspectorUI();
    }
    renderReceiptSummary(receipt, totalMs);
    renderCanvasFrame();

    const exportJson = {
      receipt_summary: {
        vendor: receipt.vendor,
        invoice_no: receipt.invoiceNo,
        date: receipt.date,
        time: receipt.time,
        customer: receipt.customer,
        currency: receipt.currency,
        items: receipt.items,
        subtotal: receipt.subtotal,
        discount: receipt.discount,
        tax_label: receipt.taxLabel,
        tax: receipt.tax,
        total: receipt.total,
        math_verified: receipt.mathVerified,
      },
      ...(state.lastResult || {}),
    };
    els.jsonOutput.textContent = JSON.stringify(exportJson, null, 2);

    const cur = receipt.currency || "";
    setStatus(
      receipt.total !== null
        ? `Receipt analyzed in ${Math.round(totalMs)} ms — Bill Total: ${cur}${receipt.total.toFixed(2)} (${receipt.items.length} line items).`
        : `Receipt scanned in ${Math.round(totalMs)} ms (${receipt.rows.length} text lines read).`
    );
  } catch (err) {
    setStatus("Receipt scan error: " + (err.message || err));
  } finally {
    els.scanReceiptBtn.disabled = !(state.loadedImage || state.cameraRunning);
  }
}

// ---------------------------------------------------------------------------
// Static Image Loading (Upload, Sample, Drag & Drop, Paste)
// ---------------------------------------------------------------------------
async function loadImageFromUrl(url, displayName, autoReceipt = false) {
  if (state.cameraRunning) stopWebcam();
  switchMode("image");

  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error("Could not decode image"));
    img.src = url;
  });

  state.loadedImage = img;
  state.loadedImageName = displayName;
  state.lastResult = null;
  state.lastReceipt = null;
  state.hoveredObjectIdx = -1;
  state.selectedObjectIdx = -1;

  els.emptyStage.hidden = true;
  els.mediaStage.hidden = false;
  els.liveBadge.hidden = true;
  els.analyzeBtn.disabled = false;
  els.runFormBtn.disabled = false;
  els.scanReceiptBtn.disabled = false;
  els.viewportMeta.textContent = `${displayName} · ${img.naturalWidth}×${img.naturalHeight}`;

  updateInspectorUI();
  renderCanvasFrame();
  await analyzeCurrentImage();
  if (autoReceipt) {
    await runTiledReceiptScan();
  }
}

function handleFileSelect(file) {
  if (!file || !file.type.startsWith("image/")) {
    setStatus("Please choose a valid JPG, PNG, or WebP image file.");
    return;
  }
  document.querySelectorAll(".sample-btn").forEach((b) => b.classList.remove("active"));
  if (state.loadedObjectUrl) URL.revokeObjectURL(state.loadedObjectUrl);
  state.loadedObjectUrl = URL.createObjectURL(file);
  loadImageFromUrl(state.loadedObjectUrl, file.name);
}

// ---------------------------------------------------------------------------
// Live Webcam Continuous Loop
// ---------------------------------------------------------------------------
async function populateCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput");
    const current = els.cameraSelect.value;
    els.cameraSelect.innerHTML = `<option value="">Default Webcam</option>`;
    cams.forEach((cam, i) => {
      const opt = document.createElement("option");
      opt.value = cam.deviceId;
      opt.textContent = cam.label || `Camera ${i + 1}`;
      els.cameraSelect.appendChild(opt);
    });
    if (current) els.cameraSelect.value = current;
  } catch {}
}

async function startWebcam() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("Webcam access is not supported in this browser context.");
    return;
  }

  try {
    setStatus("Requesting camera permission...");
    const deviceId = els.cameraSelect.value;
    const constraints = {
      audio: false,
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    await populateCameras();

    state.cameraStream = stream;
    state.cameraRunning = true;
    state.cameraPaused = false;
    state.lastResult = null;
    state.emaFps = 0;

    els.webcamVideo.srcObject = stream;
    await els.webcamVideo.play();

    els.emptyStage.hidden = true;
    els.mediaStage.hidden = false;
    els.liveBadge.hidden = false;
    els.fpsChip.hidden = false;
    els.startCameraBtn.hidden = true;
    els.stopCameraBtn.hidden = false;
    els.pauseCameraBtn.disabled = false;
    els.pauseCameraBtn.textContent = "Pause";
    els.runFormBtn.disabled = false;
    els.scanReceiptBtn.disabled = false;

    startVideoRenderLoop();
    runContinuousCameraInference();
  } catch (err) {
    setStatus("Camera error: " + (err.message || "Permission denied or no camera available"));
  }
}

function stopWebcam() {
  state.cameraRunning = false;
  state.cameraPaused = false;
  state.cameraLoopActive = false;

  if (state.cameraAnimFrame) {
    cancelAnimationFrame(state.cameraAnimFrame);
    state.cameraAnimFrame = 0;
  }
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach((t) => t.stop());
    state.cameraStream = null;
  }
  els.webcamVideo.srcObject = null;

  els.liveBadge.hidden = true;
  els.fpsChip.hidden = true;
  els.startCameraBtn.hidden = false;
  els.stopCameraBtn.hidden = true;
  els.pauseCameraBtn.disabled = true;
  els.pauseCameraBtn.textContent = "Pause";

  if (!state.loadedImage) {
    els.runFormBtn.disabled = true;
    els.scanReceiptBtn.disabled = true;
  }
  setStatus("Live camera stopped.");
}

function startVideoRenderLoop() {
  const tick = () => {
    if (!state.cameraRunning) return;
    if (!state.cameraPaused) {
      renderCanvasFrame();
    }
    state.cameraAnimFrame = requestAnimationFrame(tick);
  };
  state.cameraAnimFrame = requestAnimationFrame(tick);
}

async function runContinuousCameraInference() {
  if (state.cameraLoopActive) return;
  state.cameraLoopActive = true;

  while (state.cameraRunning) {
    if (state.cameraPaused || document.hidden || els.webcamVideo.readyState < 2) {
      await new Promise((r) => setTimeout(r, 120));
      continue;
    }

    const vw = els.webcamVideo.videoWidth;
    const vh = els.webcamVideo.videoHeight;
    if (!vw || !vh) {
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }

    const { maxEdge, language, keywords } = getInferenceMeta();
    const { rgb, width, height } = extractPackedRGB(els.webcamVideo, vw, vh, maxEdge);

    try {
      const tStart = performance.now();
      const response = await callWorkerDescribe({
        rgb,
        width,
        height,
        options: { mask_format: "polygons" },
        language,
        keywords,
      });

      if (!state.cameraRunning) break;

      state.lastResult = response.result;
      const dtMs = performance.now() - tStart;
      const instFps = 1000 / Math.max(1, dtMs);
      state.emaFps = state.emaFps ? state.emaFps * 0.7 + instFps * 0.3 : instFps;

      els.latencyValue.textContent = `${Math.round(response.inferenceMs)} ms`;
      els.fpsValue.textContent = state.emaFps.toFixed(1);
      els.viewportMeta.textContent = `Live Webcam ${vw}×${vh} (WASM input ${width}×${height})`;
      els.jsonOutput.textContent = JSON.stringify(response.result, null, 2);

      updateInspectorUI();
      setStatus(
        `Live inference · ${Math.round(response.inferenceMs)} ms/frame (${state.emaFps.toFixed(1)} FPS) · ${(response.result.objects || []).length} objects`
      );

      // Optional live form evaluation
      if (els.liveFormToggle.checked && state.cameraRunning && !state.cameraPaused) {
        try {
          const formSchema = JSON.parse(els.formSchemaInput.value);
          const fFrame = extractPackedRGB(els.webcamVideo, vw, vh, maxEdge);
          const fRes = await callWorkerDescribe({
            rgb: fFrame.rgb,
            width: fFrame.width,
            height: fFrame.height,
            options: { form: formSchema },
            language,
            keywords,
          });
          if (state.cameraRunning) {
            renderFormResults(fRes.result.form || fRes.result, fRes.inferenceMs);
          }
        } catch {}
      }
    } catch (err) {
      setStatus("Live frame error: " + (err.message || err));
      await new Promise((r) => setTimeout(r, 400));
    }

    // Yield briefly so UI remains responsive
    await new Promise((r) => setTimeout(r, 15));
  }

  state.cameraLoopActive = false;
}

// ---------------------------------------------------------------------------
// UI Event Wiring
// ---------------------------------------------------------------------------
function switchMode(mode) {
  state.mode = mode;
  const isImage = mode === "image";
  els.tabImageMode.classList.toggle("active", isImage);
  els.tabImageMode.setAttribute("aria-selected", String(isImage));
  els.tabCameraMode.classList.toggle("active", !isImage);
  els.tabCameraMode.setAttribute("aria-selected", String(!isImage));

  els.imageControls.hidden = !isImage;
  els.cameraControls.hidden = isImage;

  if (isImage && state.cameraRunning) {
    stopWebcam();
    if (state.loadedImage) {
      renderCanvasFrame();
    } else {
      els.mediaStage.hidden = true;
      els.emptyStage.hidden = false;
    }
  } else if (!isImage) {
    populateCameras();
  }
}

els.tabImageMode.addEventListener("click", () => switchMode("image"));
els.tabCameraMode.addEventListener("click", () => switchMode("camera"));

// Dropzone, File Input & Paste
els.dropzone.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", (e) => handleFileSelect(e.target.files?.[0]));

["dragenter", "dragover"].forEach((ev) =>
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.add("dragover");
  })
);
["dragleave", "drop"].forEach((ev) =>
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("dragover");
  })
);
els.dropzone.addEventListener("drop", (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f) handleFileSelect(f);
});

window.addEventListener("paste", (e) => {
  const items = e.clipboardData?.items || [];
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      handleFileSelect(item.getAsFile());
      break;
    }
  }
});

// Sample Buttons
document.querySelectorAll(".sample-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".sample-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    loadImageFromUrl(btn.dataset.sample, btn.dataset.name, btn.dataset.autoReceipt === "true");
  });
});

els.analyzeBtn.addEventListener("click", analyzeCurrentImage);

els.clearBtn.addEventListener("click", () => {
  state.loadedImage = null;
  state.loadedImageName = "";
  state.lastResult = null;
  state.hoveredObjectIdx = -1;
  state.selectedObjectIdx = -1;
  els.fileInput.value = "";
  document.querySelectorAll(".sample-btn").forEach((b) => b.classList.remove("active"));

  els.analyzeBtn.disabled = true;
  els.runFormBtn.disabled = !state.cameraRunning;
  els.scanReceiptBtn.disabled = !state.cameraRunning;
  state.lastReceipt = null;
  els.mediaStage.hidden = true;
  els.emptyStage.hidden = false;
  els.viewportMeta.textContent = "No input active";
  els.jsonOutput.textContent = "// Cleared. Pick a sample image, upload a photo, or start Live Webcam.";
  updateInspectorUI();
  setStatus("Cleared.");
});

// Webcam Buttons
els.startCameraBtn.addEventListener("click", startWebcam);
els.stopCameraBtn.addEventListener("click", stopWebcam);
els.pauseCameraBtn.addEventListener("click", () => {
  if (!state.cameraRunning) return;
  state.cameraPaused = !state.cameraPaused;
  els.pauseCameraBtn.textContent = state.cameraPaused ? "Resume" : "Pause";
  if (state.cameraPaused) {
    els.webcamVideo.pause();
    setStatus("Live camera paused — hover objects on canvas to inspect.");
  } else {
    els.webcamVideo.play();
    setStatus("Resumed live webcam inference.");
  }
});

// Preload Engine Button
els.preloadBtn.addEventListener("click", () => {
  els.preloadBtn.disabled = true;
  els.preloadBtn.textContent = "Downloading & compiling WASM...";
  const worker = ensureWorker();
  worker.postMessage({ type: "init", id: 0 });
});

// Overlay Toggles
[
  els.toggleMasks,
  els.toggleBoxes,
  els.toggleLabels,
  els.toggleText,
  els.toggleRelations,
  els.toggleSpotlight,
].forEach((el) => el.addEventListener("change", renderCanvasFrame));

// Interactive Canvas Hover & Click Hit-Testing
els.displayCanvas.addEventListener("mousemove", (e) => {
  if (!state.lastResult) return;
  const rect = els.displayCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const nx = ((e.clientX - rect.left) / rect.width) * 1000;
  const ny = ((e.clientY - rect.top) / rect.height) * 1000;

  const objects = state.lastResult.objects || [];
  let bestIdx = -1;
  let bestArea = Infinity;
  objects.forEach((obj, idx) => {
    if (!passesScore(obj) || !Array.isArray(obj.bbox) || obj.bbox.length !== 4) return;
    const [x1, y1, x2, y2] = obj.bbox;
    if (nx >= x1 && nx <= x2 && ny >= y1 && ny <= y2) {
      const area = (x2 - x1) * (y2 - y1);
      if (area < bestArea) {
        bestArea = area;
        bestIdx = idx;
      }
    }
  });

  if (bestIdx !== state.hoveredObjectIdx) {
    state.hoveredObjectIdx = bestIdx;
    els.displayCanvas.style.cursor = bestIdx >= 0 ? "pointer" : "default";
    renderCanvasFrame();
  }
});

els.displayCanvas.addEventListener("mouseleave", () => {
  if (state.hoveredObjectIdx !== -1) {
    state.hoveredObjectIdx = -1;
    renderCanvasFrame();
  }
});

els.displayCanvas.addEventListener("click", () => {
  if (state.hoveredObjectIdx >= 0) {
    state.selectedObjectIdx =
      state.selectedObjectIdx === state.hoveredObjectIdx ? -1 : state.hoveredObjectIdx;
    updateInspectorUI();
    renderCanvasFrame();
  } else if (state.selectedObjectIdx !== -1) {
    state.selectedObjectIdx = -1;
    updateInspectorUI();
    renderCanvasFrame();
  }
});

// Confidence Slider
els.confSlider.addEventListener("input", () => {
  state.minConfidence = Number(els.confSlider.value) / 100;
  els.confBadge.textContent = state.minConfidence.toFixed(2);
  updateInspectorUI();
  renderCanvasFrame();
});

// Inspector Tabs
function selectInspectorTab(target) {
  [
    [els.inspTabPerception, els.perceptionPane, "perception"],
    [els.inspTabReceipt, els.receiptPane, "receipt"],
    [els.inspTabForm, els.formPane, "form"],
  ].forEach(([tabEl, paneEl, key]) => {
    const active = key === target;
    tabEl.classList.toggle("active", active);
    paneEl.hidden = !active;
  });
}

[els.inspTabPerception, els.inspTabReceipt, els.inspTabForm].forEach((tab) => {
  tab.addEventListener("click", () => selectInspectorTab(tab.dataset.insp));
});

els.scanReceiptBtn.addEventListener("click", runTiledReceiptScan);

// Form Preset & Run Button
function applyFormPreset(key) {
  const schema = FORM_PRESETS[key] || FORM_PRESETS.general;
  els.formSchemaInput.value = JSON.stringify(schema, null, 2);
}
els.formPresetSelect.addEventListener("change", () => applyFormPreset(els.formPresetSelect.value));
applyFormPreset("general");

els.runFormBtn.addEventListener("click", runFormExtractionOnCurrentSource);

// Copy JSON
els.copyJsonBtn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(els.jsonOutput.textContent).catch(() => {});
  const orig = els.copyJsonBtn.textContent;
  els.copyJsonBtn.textContent = "Copied ✓";
  setTimeout(() => {
    els.copyJsonBtn.textContent = orig;
  }, 1200);
});
