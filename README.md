<div align="center">
  <img src="assets/logo.png" alt="AuraLens Studio Lite Logo" width="140" />
  <h1>AuraLens Studio Lite</h1>
  <p><strong>Image-Only Web Studio for Photographic Styles, Portrait Depth &amp; HEIC/.AAE Interoperability</strong></p>
  <p>
    <strong>Live Website:</strong> <a href="https://auralens-studio-lite.vercel.app">https://auralens-studio-lite.vercel.app</a>
  </p>
</div>

**AuraLens Studio Lite** is the lightweight, **image-only web edition** of [AuraLens Studio](https://github.com/s6-r1/AuraLens-Studio), engineered for easy local or cloud web hosting. It removes the macOS-dependent Spatial Audio Mix video muxer (`AVAssetWriter` / CoreAudio) while retaining the mobile-first Apple HIG web workspace and Python ISO-BMFF HEIC interoperability backend.

<div align="center">
  <br />
  <img src="assets/screenshot-desktop.png" alt="AuraLens Studio Lite Desktop Interface" width="760" />
  <br /><br />
  <img src="assets/screenshot-mobile.png" alt="AuraLens Studio Lite Mobile Interface" width="260" />
  <p><em>Desktop &amp; mobile views of <a href="https://auralens-studio-lite.vercel.app">auralens-studio-lite.vercel.app</a> with Clear Liquid Glass stage overlays, collapsed Photo Options (Standard default), and single-file .HEIC export.</em></p>
</div>

---

> ### ⚖️ Legal Notice & Non-Affiliation Disclaimer
>
> - **Independent Project:** AuraLens Studio Lite is an independent, community-developed open-source software project. It is **not affiliated with, endorsed by, sponsored by, or associated with Apple Inc. or any related entities.**
> - **Trademark Notices:** *Apple*, *iPhone*, *Apple Photos*, *AirDrop*, *Photographic Styles*, *Photonic Engine*, and *ProRAW* are registered trademarks of Apple Inc. in the United States and other jurisdictions. All product names, logos, and brands referenced herein are the property of their respective holders and are used strictly under **nominative fair use** to describe technical format compatibility and interoperability.
> - **Disclaimer of Warranty & Limitation of Liability:** THIS SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES, OR OTHER LIABILITY ARISING FROM THE USE OF THIS SOFTWARE. **ALWAYS MAINTAIN BACKUP COPIES OF ORIGINAL MEDIA FILES.**
> - **1-Hour Auto-Expiring Privacy Guarantee:** Created photos are cached locally in your browser's IndexedDB for up to 1 hour so you can re-download them, then automatically deleted. Server-side temporary processing files are scrubbed immediately after export (with a 1-hour maximum TTL sweep), and no user photos are sent to third-party servers.

---

## ✨ Features (Photo-Only Web Edition)

- **Photographic Styles (Gen 2 / ISO-BMFF 23008-12):** Live HTML5 Canvas style preview, interactive 2D Tone & Color Pad, intensity slider, Before/After hold toggle, MakerNote Tag `0x0054` / `0x0040`, HEIF `linearthumbnail` & `styledeltamap` auxiliary item grafting (`style_porter.py`).
- **Portrait Depth & Optics Metadata:** Interactive aperture (`f/1.4`–`f/16`), Portrait Lighting mode tags, Deep Fusion / Texture flags, ProRAW curve metadata, and optional GPS location stripping.
- **Flexible Export Formats:**
  - Single `.HEIC` (ready to transfer directly into Apple Photos)
  - `JPEG + .AAE` adjustment sidecar pair
  - Batch `.ZIP` export (`Download All (ZIP)`) via JSZip
- **Metadata Lab Inspector:** Compare original vs. injected EXIF and MakerNote tags in-place.
- **Cross-Platform HEIC Engine:** Automatically uses macOS `sips` locally, `pillow-heif` (`libheif` Python wheel) on Vercel Serverless Functions, or `libheif-examples` (`heif-enc`, `heif-convert`) + `ffmpeg` inside Linux/Docker containers.

---

## 🚀 Quick Start & Cloud Hosting

### 1. Vercel (Live Production — Free Hobby Plan)
**Live deployment:** https://auralens-studio-lite.vercel.app

1. Import the `auralens-studio-lite` GitHub repository in the [Vercel Dashboard](https://vercel.com/new).
2. Vercel automatically detects `server.py` (`Handler`) and `requirements.txt` (`pillow` + `pillow-heif`), serving static assets and `/api/*` endpoints with the `pillow-heif` engine.
3. **Hobby Plan Note:** Serverless request/response payloads are capped at **4.5 MB** (HEIC photos up to ~3.9 MB pass through untouched; larger JPEG/PNG uploads are automatically re-encoded below the threshold before `.HEIC` grafting, or fall back cleanly to `JPEG + .AAE`).

### 2. Docker / Cloud PaaS (Render, Railway, Fly.io, Cloud Run)
The included `Dockerfile` installs `ffmpeg` and `libheif-examples` and binds to `0.0.0.0:$PORT` with no 4.5 MB upload limit:

```bash
docker build -t auralens-studio-lite .
docker run --rm -p 8000:8000 auralens-studio-lite
```

Then open `http://localhost:8000`. Any Docker-compatible host that injects `PORT` will automatically bind to `0.0.0.0:$PORT` with `--no-browser`.

### 3. Local Python Server
```bash
python3 server.py
```
Starts the web app on `http://127.0.0.1:8000` and opens it in your default browser.

---

## 📁 Repository Structure

```
auralens-studio-lite/
├── assets/
│   ├── logo.png               # App logo
│   ├── screenshot-desktop.png # Desktop studio screenshot
│   └── screenshot-mobile.png  # Mobile-first screenshot
├── favicon.ico                # Multi-res website favicon
├── favicon.png                # 256×256 website icon
├── favicon-32x32.png          # 32×32 website icon
├── apple-touch-icon.png       # 180×180 iOS Home Screen icon
├── index.html                 # Mobile-first Apple HIG image workspace
├── style.css                  # Mobile-first Apple HIG design system (light & dark)
├── app.js                 # Photo controller, uploader, batch queue & export
├── metadata-engine.js     # EXIF, Apple MakerNote, .AAE & Canvas style engine
├── server.py              # HTTP server & multi-backend HEIC engine (sips / pillow-heif / libheif)
├── style_porter.py        # ISO-BMFF HEIF Photographic Style grafting engine
├── requirements.txt       # Python dependencies for Vercel (pillow, pillow-heif)
├── vercel.json            # Vercel project schema config
├── Dockerfile             # Production Linux container (Python 3.12 + libheif + ffmpeg)
├── .gitignore             # Ignored caches & logs
├── piexif.js              # Client-side JPEG EXIF editor (MIT License)
├── jszip.min.js           # Client-side ZIP archiving (MIT License)
├── pako.min.js            # Client-side zlib compression (MIT License)
├── heic2any.min.js        # Client-side HEIC-to-JPEG converter (MIT License)
└── README.md              # Documentation & hosting guide
```

---

## 📄 Open Source Attributions & Licenses

- **JSZip:** Copyright © Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso. Licensed under the [MIT License](https://github.com/Stuk/jszip/blob/master/LICENSE.markdown).
- **Pako:** Copyright © Vitaly Puzrin, Andrei Tuputcyn. Licensed under the [MIT License](https://github.com/nodeca/pako/blob/master/LICENSE).
- **heic2any:** Licensed under the [MIT License](https://github.com/alexcorvi/heic2any/blob/master/LICENSE).
- **piexifjs:** Copyright © hMatoba. Licensed under the [MIT License](https://github.com/hMatoba/piexifjs/blob/master/LICENSE.txt).
