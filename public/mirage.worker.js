"use strict";

/**
 * Mirage WebAssembly Inference Worker
 * Runs Cactus 4.2.2 WASM + Mirage 2-bit (mirage.cact, ~21.6 MB) completely off the main thread.
 */

const OUTPUT_CAPACITY = 16 * 1024 * 1024; // 16 MB JSON output buffer
const CACTUS_VISION = 4;

const WORKER_BASE = new URL(".", self.location.href).href;
const ENGINE_JS_URL = new URL("vendor/cactus.js", WORKER_BASE).href;
const ENGINE_WASM_URL = new URL("vendor/cactus.wasm", WORKER_BASE).href;
const MODEL_URL = new URL("models/mirage.cact", WORKER_BASE).href;

// Fallback Hugging Face URLs if local public files aren't present
const HF_ENGINE_BASE = "https://huggingface.co/Cactus-Compute/cactus/resolve/7a7cdaecce37d83bea9060a1b8be81daba02c00c/releases/4.2.2/wasm";
const HF_MIRAGE_URL = "https://huggingface.co/Cactus-Compute/mirage/resolve/76c1e9e53381aca8fc3843c636216c96ff220122/mirage.cact";

let engineState = null;
let loadingPromise = null;

async function fetchBytes(primaryUrl, fallbackUrl, stage, onProgress) {
  let response;
  try {
    response = await fetch(primaryUrl);
    if (!response.ok && fallbackUrl) {
      response = await fetch(fallbackUrl);
    }
  } catch (err) {
    if (!fallbackUrl) throw err;
    response = await fetch(fallbackUrl);
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch ${stage} (HTTP ${response.status})`);
  }

  const total = Number(response.headers.get("Content-Length")) || 0;
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (onProgress) onProgress(stage, bytes.length, bytes.length);
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (onProgress) onProgress(stage, received, total);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function allocCString(Module, str) {
  if (!str) return 0;
  const encoded = new TextEncoder().encode(str);
  const ptr = Module._malloc(encoded.length + 1);
  if (!ptr) throw new Error("Out of WASM memory allocating string");
  Module.HEAPU8.set(encoded, ptr);
  Module.HEAPU8[ptr + encoded.length] = 0;
  return ptr;
}

async function initEngine(requestId) {
  const reportProgress = (stage, received, total) => {
    self.postMessage({
      type: "progress",
      id: requestId,
      stage,
      received,
      total,
    });
  };

  self.postMessage({ type: "status", status: "loading_wasm", message: "Loading Cactus WASM runtime..." });

  const [jsBytes, wasmBytes] = await Promise.all([
    fetchBytes(ENGINE_JS_URL, `${HF_ENGINE_BASE}/cactus.js`, "js", null),
    fetchBytes(ENGINE_WASM_URL, `${HF_ENGINE_BASE}/cactus.wasm`, "wasm", reportProgress),
  ]);

  if (typeof self.createCactus !== "function") {
    const blobUrl = URL.createObjectURL(new Blob([jsBytes], { type: "text/javascript" }));
    try {
      self.importScripts(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  if (typeof self.createCactus !== "function") {
    throw new Error("createCactus factory was not exported by cactus.js");
  }

  const Module = await self.createCactus({ wasmBinary: wasmBytes });

  self.postMessage({ type: "status", status: "loading_model", message: "Loading Mirage 2-bit weights (~21.6 MB)..." });

  const modelBytes = await fetchBytes(MODEL_URL, HF_MIRAGE_URL, "model", reportProgress);

  const modelPtr = Module._malloc(modelBytes.length);
  if (!modelPtr) {
    throw new Error("Out of browser WebAssembly memory while allocating Mirage weights");
  }

  let loadCode = -1;
  try {
    Module.HEAPU8.set(modelBytes, modelPtr);
    loadCode = Module._cactus_load(modelPtr, BigInt(modelBytes.length));
  } finally {
    Module._free(modelPtr);
  }

  if (loadCode < 0) {
    const errPtr = Module._cactus_last_error();
    const errMsg = errPtr ? Module.UTF8ToString(errPtr) : "cactus_load failed";
    throw new Error(errMsg);
  }

  const loadedMask = Module._cactus_models();
  if (!(loadedMask & CACTUS_VISION)) {
    throw new Error("Loaded archive does not contain a Mirage vision model");
  }

  const outputPtr = Module._malloc(OUTPUT_CAPACITY);
  if (!outputPtr) {
    throw new Error("Out of WASM memory allocating 16 MB output buffer");
  }

  const state = { Module, outputPtr, modelBytesLength: modelBytes.length, wasmBytesLength: wasmBytes.length };
  engineState = state;

  self.postMessage({
    type: "ready",
    wasmSize: wasmBytes.length,
    modelSize: modelBytes.length,
  });

  return state;
}

async function ensureLoaded(requestId) {
  if (engineState) return engineState;
  if (!loadingPromise) {
    loadingPromise = initEngine(requestId).catch((err) => {
      loadingPromise = null;
      throw err;
    });
  }
  return loadingPromise;
}

async function runDescribe(payload) {
  const {
    id,
    rgb,
    width,
    height,
    options = {},
    language = "",
    keywords = "",
  } = payload;

  try {
    if (!rgb || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error(`Invalid RGB frame dimensions (${width}x${height})`);
    }
    const rgbBytes = rgb instanceof Uint8Array ? rgb : new Uint8Array(rgb);
    if (rgbBytes.length !== width * height * 3) {
      throw new Error(`RGB byte length (${rgbBytes.length}) does not match ${width}x${height}x3`);
    }

    const { Module, outputPtr } = await ensureLoaded(id);

    const rgbPtr = Module._malloc(rgbBytes.byteLength);
    if (!rgbPtr) throw new Error("Out of WASM memory allocating RGB frame");

    const optionsJson = JSON.stringify(options || {});
    const optsPtr = allocCString(Module, optionsJson);
    const langPtr = language ? allocCString(Module, language) : 0;
    const kwPtr = keywords ? allocCString(Module, keywords) : 0;

    try {
      // Re-read HEAPU8 after all mallocs in case WASM memory grew
      Module.HEAPU8.set(rgbBytes, rgbPtr);

      self.postMessage({ type: "running", id });
      const t0 = performance.now();

      const code = Module._cactus_describe(
        rgbPtr,
        width,
        height,
        optsPtr,
        langPtr,
        kwPtr,
        outputPtr,
        OUTPUT_CAPACITY
      );

      const inferenceMs = performance.now() - t0;

      if (code < 0) {
        const errPtr = Module._cactus_last_error();
        const errMsg = errPtr ? Module.UTF8ToString(errPtr) : "cactus_describe returned an error";
        throw new Error(errMsg);
      }

      const rawJson = Module.UTF8ToString(outputPtr);
      const result = JSON.parse(rawJson);

      self.postMessage({
        type: "result",
        id,
        result,
        inferenceMs,
        inputWidth: width,
        inputHeight: height,
        optionsUsed: options,
      });
    } finally {
      Module._free(rgbPtr);
      if (optsPtr) Module._free(optsPtr);
      if (langPtr) Module._free(langPtr);
      if (kwPtr) Module._free(kwPtr);
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      id,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

let queue = Promise.resolve();

self.onmessage = (event) => {
  const data = event.data || {};
  if (data.type === "init") {
    queue = queue.then(() =>
      ensureLoaded(data.id || 0).catch((err) => {
        self.postMessage({
          type: "error",
          id: data.id || 0,
          message: err instanceof Error ? err.message : String(err),
        });
      })
    );
    return;
  }

  if (data.type === "describe") {
    queue = queue.then(() => runDescribe(data));
  }
};
