# Mirage Vision Studio (22 MB On-Device WebAssembly VLM)

A 100% client-side, zero-backend browser vision studio built with **Cactus Compute's Mirage** (`Cactus-Compute/mirage`) — a 51.3M parameter, 2-bit quantized (~21.6 MB) vision-language model running locally inside a Web Worker via WebAssembly (`cactus.wasm` v4.2.2).

## Capabilities (Single Forward Pass)
- **Live Webcam Loop & Image Upload**: Continuous local webcam vision (with FPS + latency metrics, pause/freeze frame, and camera selector) or static photo upload / drag-and-drop / clipboard paste.
- **Open-Vocabulary Object Detection & Segmentation Masks**: Polygon segmentation masks, bounding boxes (`0–1000` normalized coordinates), attributes (`color`, `shape`, `material`, `state`), and interactive **Spotlight** hover/click cutouts.
- **OCR Text Reader**: Localized Latin-script text detection and recognition with one-click copy.
- **Spatial Relations & Scene Ontology**: Visualized directed graph arrows on canvas (`on`, `attached_to`, `holding`, etc.) plus scene attributes (`lighting`, `setting`, `background`, `time_of_day`).
- **Schema-Constrained Decisions & Form Extraction**: Ask Mirage structured questions (`enum` choices with calibrated probability bars, bounded `integer` counts, and `string` fields).
- **Multilingual**: Supports `en`, `de`, `fr`, `es`, `it`, `nl`, and `pl`.

## Quick Start

```powershell
cd d:\learning\mirage-vision-app
npm install
npm run dev
```

Then open **http://localhost:5173** in your browser.

All model weights (`public/models/mirage.cact`) and WebAssembly binaries (`public/vendor/cactus.js`, `public/vendor/cactus.wasm`) are bundled locally so the app works offline with zero cloud API calls.
