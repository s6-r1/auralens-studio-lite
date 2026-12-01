/**
 * AuraLens Studio Lite - Main Application Controller
 * Photo-only web studio for Photographic Styles, Portrait Depth, and HEIC/.AAE export.
 */

document.addEventListener('DOMContentLoaded', () => {
  // Engine
  const metadataEngine = new MetadataEngine();

  // iOS Safari safe canvas & Vercel serverless payload limits
  const MAX_CANVAS_EDGE = 4032;
  const MAX_CANVAS_PIXELS = 12500000;
  const VERCEL_MAX_UPLOAD_BYTES = Math.floor(3.8 * 1024 * 1024);

  function fitCanvasDimensions(w, h) {
    if (!w || !h) return { width: 0, height: 0 };
    const edgeScale = Math.max(w, h) > MAX_CANVAS_EDGE ? (MAX_CANVAS_EDGE / Math.max(w, h)) : 1;
    const pixelScale = (w * h) > MAX_CANVAS_PIXELS ? Math.sqrt(MAX_CANVAS_PIXELS / (w * h)) : 1;
    const scale = Math.min(edgeScale, pixelScale, 1);
    return {
      width: Math.max(2, Math.round(w * scale)),
      height: Math.max(2, Math.round(h * scale))
    };
  }

  // App State (Photo-only)
  const state = {
    activeMode: 'photo', // 'photo' | 'metadata'
    files: [], // Array of { id, file, name, isHeic, origDataUrl, rawBuffer, status }
    activeIndex: 0,
    selectedDevice: 'iphone-18-pro',
    selectedStyle: 'standard',
    toneBias: 0,
    colorBias: 0,
    intensity: 1.0,
    renderStyle: true,
    unlockPortrait: true,
    portraitMode: 1, // Studio
    aperture: 2.8,
    unlockTexture: true,
    unlockProRaw: false,
    unlockSpatial: false,
    removeLocation: false,
    cameraStream: null,
    cameraZoom: 1.0
  };

  // DOM Elements
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('fileInput');
  const mediaStageArea = document.getElementById('mediaStageArea');
  const photoCanvas = document.getElementById('photoCanvas');
  const batchContainer = document.getElementById('batchContainer');
  const batchList = document.getElementById('batchList');
  const batchCount = document.getElementById('batchCount');
  const btnClearBatch = document.getElementById('btnClearBatch');
  const desktopAppDownloadLink = document.getElementById('desktopAppDownloadLink');
  const recentExportsContainer = document.getElementById('recentExportsContainer');
  const recentExportsList = document.getElementById('recentExportsList');
  const btnClearExports = document.getElementById('btnClearExports');

  const isTouchOrMobile = /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (desktopAppDownloadLink && isTouchOrMobile) {
    desktopAppDownloadLink.classList.add('is-hidden');
  }

  const photoControls = document.getElementById('photoControlsSection');
  const photoOptionsDropdown = document.getElementById('photoOptionsDropdown');
  const photoOptionsSummaryBadge = document.getElementById('photoOptionsSummaryBadge');
  const metadataLab = document.getElementById('metadataLabSection');
  const metadataLabContent = document.getElementById('metadataLabContent');
  const inspectorModeTitle = document.getElementById('inspectorModeTitle');
  const btnToggleMetadata = document.getElementById('btnToggleMetadata');

  const selectDevice = document.getElementById('selectDevice');
  const chipLabel = document.getElementById('chipLabel');
  const cameraProfileBadge = document.getElementById('cameraProfileBadge');
  const unlockedFeatureBadge = document.getElementById('unlockedFeatureBadge');

  const styleGrid = document.getElementById('styleGrid');
  const styleNameBadge = document.getElementById('styleNameBadge');
  const stylePadArea = document.getElementById('stylePadArea');
  const stylePuck = document.getElementById('stylePuck');
  const padToneVal = document.getElementById('padToneVal');
  const padColorVal = document.getElementById('padColorVal');
  const sliderIntensity = document.getElementById('sliderIntensity');
  const valIntensity = document.getElementById('valIntensity');
  const chkRenderStyle = document.getElementById('chkRenderStyle');

  const advancedSummaryBadge = document.getElementById('advancedSummaryBadge');
  const chkUnlockPortrait = document.getElementById('chkUnlockPortrait');
  const portraitOptionsGroup = document.getElementById('portraitOptionsGroup');
  const sliderAperture = document.getElementById('sliderAperture');
  const valAperture = document.getElementById('valAperture');
  const selectPortraitLighting = document.getElementById('selectPortraitLighting');
  const chkUnlockTexture = document.getElementById('chkUnlockTexture');
  const chkUnlockProRaw = document.getElementById('chkUnlockProRaw');
  const chkUnlockSpatial = document.getElementById('chkUnlockSpatial');
  const chkRemoveLocation = document.getElementById('chkRemoveLocation');

  const EXPORT_TTL_MS = 60 * 60 * 1000;
  const EXPORT_DB_NAME = 'auralens_lite_exports_v1';
  const EXPORT_STORE_NAME = 'exports';

  function openExportsDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(EXPORT_DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(EXPORT_STORE_NAME)) {
          db.createObjectStore(EXPORT_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
    });
  }

  async function saveCreatedExport({ filename, blob, aaeFilename, aaeBlob }) {
    if (!blob) return;
    const db = await openExportsDb();
    try {
      const now = Date.now();
      const record = {
        id: 'exp_' + now + '_' + Math.random().toString(36).slice(2, 7),
        filename,
        blob,
        aaeFilename: aaeFilename || null,
        aaeBlob: aaeBlob || null,
        createdAt: now,
        expiresAt: now + EXPORT_TTL_MS
      };
      await new Promise((resolve, reject) => {
        const tx = db.transaction(EXPORT_STORE_NAME, 'readwrite');
        tx.objectStore(EXPORT_STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function purgeExpiredExports() {
    let db;
    try {
      db = await openExportsDb();
    } catch (_e) {
      return [];
    }
    try {
      const now = Date.now();
      const records = await new Promise((resolve, reject) => {
        const tx = db.transaction(EXPORT_STORE_NAME, 'readwrite');
        const store = tx.objectStore(EXPORT_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const all = req.result || [];
          const active = [];
          for (const rec of all) {
            if (!rec.expiresAt || rec.expiresAt <= now) {
              store.delete(rec.id);
            } else {
              active.push(rec);
            }
          }
          active.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          tx.oncomplete = () => resolve(active);
        };
        tx.onerror = () => reject(tx.error);
      });
      return records;
    } catch (_e) {
      return [];
    } finally {
      db.close();
    }
  }

  async function deleteCreatedExport(id) {
    const db = await openExportsDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(EXPORT_STORE_NAME, 'readwrite');
        tx.objectStore(EXPORT_STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function clearAllCreatedExports() {
    const db = await openExportsDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(EXPORT_STORE_NAME, 'readwrite');
        tx.objectStore(EXPORT_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  function renderRecentExports(records) {
    if (!recentExportsContainer || !recentExportsList) return;
    if (!records || records.length === 0) {
      recentExportsContainer.style.display = 'none';
      recentExportsList.innerHTML = '';
      return;
    }

    recentExportsContainer.style.display = 'block';
    recentExportsList.innerHTML = '';
    const now = Date.now();

    records.forEach((rec) => {
      const chip = document.createElement('div');
      chip.className = 'recent-export-item';

      const nameEl = document.createElement('span');
      nameEl.className = 'recent-export-name';
      nameEl.textContent = rec.filename;
      nameEl.title = rec.filename;

      const minsLeft = Math.max(1, Math.ceil((rec.expiresAt - now) / 60000));
      const ttlEl = document.createElement('span');
      ttlEl.className = 'recent-export-ttl';
      ttlEl.textContent = `${minsLeft}m left`;

      const dlBtn = document.createElement('button');
      dlBtn.className = 'recent-export-dl';
      dlBtn.textContent = 'Download';
      dlBtn.addEventListener('click', () => {
        downloadBlob(rec.blob, rec.filename);
        if (rec.aaeBlob && rec.aaeFilename) {
          setTimeout(() => downloadBlob(rec.aaeBlob, rec.aaeFilename), 300);
        }
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'recent-export-del';
      delBtn.title = 'Remove created photo';
      delBtn.textContent = '×';
      delBtn.addEventListener('click', async () => {
        try {
          await deleteCreatedExport(rec.id);
          renderRecentExports(await purgeExpiredExports());
        } catch (_e) {
          // Ignore delete errors
        }
      });

      chip.appendChild(nameEl);
      chip.appendChild(ttlEl);
      chip.appendChild(dlBtn);
      chip.appendChild(delBtn);
      recentExportsList.appendChild(chip);
    });
  }

  const btnProcessAndDownload = document.getElementById('btnProcessAndDownload');
  const btnDownloadAllZip = document.getElementById('btnDownloadAllZip');
  const btnToggleBeforeAfter = document.getElementById('btnToggleBeforeAfter');

  // Modals & Camera
  const btnOpenVirtualCamera = document.getElementById('btnOpenVirtualCamera');
  const cameraModal = document.getElementById('cameraModal');
  const btnCloseCamera = document.getElementById('btnCloseCamera');
  const cameraVideo = document.getElementById('cameraVideo');
  const btnCapturePhoto = document.getElementById('btnCapturePhoto');
  const lensButtons = document.querySelectorAll('.lens-btn');

  const btnOpenGuide = document.getElementById('btnOpenGuide');
  const guideModal = document.getElementById('guideModal');
  const btnCloseGuide = document.getElementById('btnCloseGuide');
  const btnDismissGuide = document.getElementById('btnDismissGuide');

  const btnOpenLegal = document.getElementById('btnOpenLegal');
  const legalModal = document.getElementById('legalModal');
  const btnCloseLegal = document.getElementById('btnCloseLegal');
  const btnDismissLegal = document.getElementById('btnDismissLegal');
  const linkFooterLegal = document.getElementById('linkFooterLegal');

  const consentModal = document.getElementById('consentModal');
  const btnAcceptConsent = document.getElementById('btnAcceptConsent');
  const btnConsentReadTerms = document.getElementById('btnConsentReadTerms');

  const toastContainer = document.getElementById('toastContainer');

  // Working image instance for canvas
  let currentImageElement = null;

  /* ==========================================================================
     UI Initialization & Helpers
     ========================================================================== */

  function showToast(message, icon = '✓') {
    const isWarn = icon === '⚠️' || icon === '!' || icon === '⚠';
    const isInfo = icon === 'ℹ️' || icon === 'i';
    const iconColor = isWarn ? 'var(--signal-amber)' : (isInfo ? 'var(--accent)' : 'var(--signal-green)');
    const iconSvg = isWarn
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${iconColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`
      : isInfo
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${iconColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${iconColor}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `${iconSvg}<span>${message}</span>`;
    toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      toast.style.transition = 'all 0.28s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3200);
  }

  // Render Photographic Styles Cards
  function initStylesGrid() {
    styleGrid.innerHTML = '';
    const styleEntries = Object.entries(PHOTOGRAPHIC_STYLES);

    const dotColors = {
      'standard': '#e5e5ea',
      'amber': '#ff9f0a',
      'gold': '#ffd60a',
      'rose-gold': '#ff375f',
      'neutral': '#a1a1a6',
      'cool-rose': '#bf5af2',
      'quiet': '#8e8e93',
      'cozy': '#d97706',
      'ethereal': '#bbf2f6',
      'muted': '#78716c',
      'rich-contrast': '#3a3a3c',
      'vibrant': '#30d158',
      'warm': '#f97316',
      'cool': '#0a84ff',
      'dramatic-bw': '#ffffff'
    };

    styleEntries.forEach(([key, style]) => {
      const card = document.createElement('div');
      card.className = `style-card ${key === state.selectedStyle ? 'active' : ''}`;
      card.dataset.style = key;
      card.title = style.description || style.name;
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-pressed', key === state.selectedStyle ? 'true' : 'false');

      card.innerHTML = `
        <div class="style-color-dot" style="background:${dotColors[key] || '#fff'};"></div>
        <span class="style-card-name">${style.name}</span>
        <span class="style-card-desc">${style.description}</span>
      `;

      const activateStyle = () => {
        document.querySelectorAll('.style-card').forEach(c => {
          c.classList.remove('active');
          c.setAttribute('aria-pressed', 'false');
        });
        card.classList.add('active');
        card.setAttribute('aria-pressed', 'true');
        state.selectedStyle = key;
        state.toneBias = style.tone;
        state.colorBias = style.color;
        styleNameBadge.textContent = style.name;
        updatePuckPositionFromValues(style.tone, style.color);
        updatePhotoOptionsSummaryBadge();
        updatePhotoPreview();
      };

      card.addEventListener('click', activateStyle);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activateStyle();
        }
      });

      styleGrid.appendChild(card);
    });
  }

  // 2D Style Pad Drag Logic
  function updatePuckPositionFromValues(tone, color) {
    const xPct = ((color + 100) / 200) * 100;
    const yPct = ((100 - tone) / 200) * 100;
    stylePuck.style.left = `${Math.max(5, Math.min(95, xPct))}%`;
    stylePuck.style.top = `${Math.max(5, Math.min(95, yPct))}%`;
    padToneVal.textContent = (tone >= 0 ? '+' : '') + Math.round(tone);
    padColorVal.textContent = (color >= 0 ? '+' : '') + Math.round(color);
  }

  function handlePadMove(e) {
    const rect = stylePadArea.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;

    let x = (clientX - rect.left) / rect.width;
    let y = (clientY - rect.top) / rect.height;

    x = Math.max(0, Math.min(1, x));
    y = Math.max(0, Math.min(1, y));

    const color = Math.round((x * 200) - 100);
    const tone = Math.round(100 - (y * 200));

    state.colorBias = color;
    state.toneBias = tone;

    updatePuckPositionFromValues(tone, color);
    updatePhotoPreview();
  }

  let isDraggingPad = false;
  stylePadArea.addEventListener('mousedown', (e) => {
    isDraggingPad = true;
    handlePadMove(e);
  });
  window.addEventListener('mousemove', (e) => {
    if (isDraggingPad) handlePadMove(e);
  });
  window.addEventListener('mouseup', () => {
    isDraggingPad = false;
  });
  stylePadArea.addEventListener('touchstart', (e) => {
    isDraggingPad = true;
    handlePadMove(e);
  }, { passive: true });
  window.addEventListener('touchmove', (e) => {
    if (isDraggingPad) handlePadMove(e);
  }, { passive: true });
  window.addEventListener('touchend', () => {
    isDraggingPad = false;
  });

  // Slider & Toggle Events
  sliderIntensity.addEventListener('input', (e) => {
    const val = parseInt(e.target.value, 10);
    valIntensity.textContent = `${val}%`;
    state.intensity = val / 100;
    updatePhotoPreview();
  });

  const LIGHTING_SHORT_LABELS = ['Natural', 'Studio', 'Contour', 'Stage', 'Stage Mono', 'High-Key'];

  function updateAdvancedSummaryBadge() {
    if (!advancedSummaryBadge) return;
    const parts = [];
    if (state.unlockPortrait) {
      const lightingIdx = parseInt(selectPortraitLighting.value, 10);
      const lightingName = LIGHTING_SHORT_LABELS[lightingIdx] || 'Studio';
      parts.push(`f/${state.aperture.toFixed(1)}`);
      parts.push(lightingName);
    }
    if (state.unlockTexture) parts.push('Texture');
    if (state.unlockProRaw) parts.push('ProRAW');
    if (state.unlockSpatial) parts.push('Spatial');
    if (state.removeLocation) parts.push('No GPS');
    advancedSummaryBadge.textContent = parts.length > 0 ? parts.join(' • ') : 'Standard';
  }

  sliderAperture.addEventListener('input', (e) => {
    valAperture.textContent = `f/${parseFloat(e.target.value).toFixed(1)}`;
    state.aperture = parseFloat(e.target.value);
    updateAdvancedSummaryBadge();
  });

  selectPortraitLighting.addEventListener('change', () => {
    updateAdvancedSummaryBadge();
  });

  chkRenderStyle.addEventListener('change', (e) => {
    state.renderStyle = e.target.checked;
    updatePhotoPreview();
  });

  chkUnlockPortrait.addEventListener('change', (e) => {
    state.unlockPortrait = e.target.checked;
    portraitOptionsGroup.style.display = e.target.checked ? '' : 'none';
    updateAdvancedSummaryBadge();
  });

  chkUnlockTexture.addEventListener('change', (e) => {
    state.unlockTexture = e.target.checked;
    updateAdvancedSummaryBadge();
  });

  chkUnlockProRaw.addEventListener('change', (e) => {
    state.unlockProRaw = e.target.checked;
    updateAdvancedSummaryBadge();
  });

  chkUnlockSpatial.addEventListener('change', (e) => {
    state.unlockSpatial = e.target.checked;
    updateAdvancedSummaryBadge();
  });

  chkRemoveLocation.addEventListener('change', (e) => {
    state.removeLocation = e.target.checked;
    updateAdvancedSummaryBadge();
  });

  function updatePhotoOptionsSummaryBadge() {
    if (!photoOptionsSummaryBadge) return;
    const profile = DEVICE_PROFILES[state.selectedDevice] || {};
    const style = PHOTOGRAPHIC_STYLES[state.selectedStyle] || { name: 'Standard' };
    const formatLabel = (selectFormat && selectFormat.value === 'jpeg') ? 'JPEG' : 'HEIC';
    photoOptionsSummaryBadge.textContent = `${profile.model || 'iPhone 18 Pro'} • ${style.name} • ${formatLabel}`;
  }

  selectDevice.addEventListener('change', (e) => {
    state.selectedDevice = e.target.value;
    const profile = DEVICE_PROFILES[state.selectedDevice];
    chipLabel.textContent = profile.chip;
    cameraProfileBadge.innerHTML = `
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
        <circle cx="12" cy="13" r="4"></circle>
      </svg>
      Shot on ${profile.model}
    `;
    updatePhotoOptionsSummaryBadge();
    updateMetadataLab();
  });

  // Mode Switching & In-Place Metadata Inspector
  function setModeActive(mode) {
    state.activeMode = mode;

    photoControls.style.display = mode === 'photo' ? 'block' : 'none';
    metadataLab.style.display = mode === 'metadata' ? 'block' : 'none';

    if (mode === 'metadata') {
      if (photoOptionsDropdown) {
        photoOptionsDropdown.open = true;
      }
      updateMetadataLab();
    }
    if (btnToggleMetadata) {
      btnToggleMetadata.classList.toggle('active', mode === 'metadata');
    }
    if (inspectorModeTitle) {
      inspectorModeTitle.textContent = mode === 'metadata' ? 'Metadata Inspector' : 'Photo Options';
    }
  }

  if (btnToggleMetadata) {
    btnToggleMetadata.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setModeActive(state.activeMode === 'metadata' ? 'photo' : 'metadata');
    });
  }

  /* ==========================================================================
     File Loading & Conversion Handling (Photos Only)
     ========================================================================== */

  const btnAddMedia = document.getElementById('btnAddMedia');
  if (btnAddMedia) {
    btnAddMedia.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.click();
    });
  }

  fileInput.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  dropzone.addEventListener('click', (e) => {
    if (e.target !== fileInput) {
      fileInput.value = '';
      fileInput.click();
    }
  });

  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.value = '';
      fileInput.click();
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.target && dropzone.contains(e.target)) return;
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  });

  fileInput.addEventListener('change', (e) => {
    const picked = Array.from(e.target.files || []);
    fileInput.value = '';
    if (picked.length > 0) {
      handleFiles(picked);
    }
  });

  /* ==========================================================================
     HEIC Conversion Engine (Multi-Tier)
     Tier 1: Native browser decode (Safari / WebKit / Chromium with HEIC support)
     Tier 2: Server endpoint (/api/convert-heic using sips or heif-convert)
     Tier 3: Client-side heic2any WebAssembly/Worker fallback
     ========================================================================== */

  function rasterizeToJpegDataUrl(source, srcW, srcH, quality = 0.95, scale = 1.0) {
    const base = fitCanvasDimensions(srcW, srcH);
    const targetW = Math.max(2, Math.round(base.width * scale));
    const targetH = Math.max(2, Math.round(base.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (!dataUrl || !dataUrl.startsWith('data:image/jpeg') || dataUrl.length < 100) {
      return null;
    }
    return dataUrl;
  }

  async function convertHeicFile(file) {
    // Tier 1A: Native createImageBitmap
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        try {
          if (bitmap && bitmap.width > 0) {
            const dataUrl = rasterizeToJpegDataUrl(bitmap, bitmap.width, bitmap.height, 0.95);
            if (dataUrl) {
              return { dataUrl, method: 'Native Browser Decoder' };
            }
          }
        } finally {
          if (bitmap && typeof bitmap.close === 'function') {
            bitmap.close();
          }
        }
      } catch (_e) {
        // Proceed to next tier
      }
    }

    // Tier 1B: Native Image Element Decode (Safari)
    try {
      const nativeUrl = URL.createObjectURL(file);
      try {
        const nativeImg = new Image();
        const loaded = await new Promise((resolve) => {
          nativeImg.onload = () => resolve(true);
          nativeImg.onerror = () => resolve(false);
          nativeImg.src = nativeUrl;
        });
        if (loaded && nativeImg.naturalWidth > 0) {
          const dataUrl = rasterizeToJpegDataUrl(nativeImg, nativeImg.naturalWidth, nativeImg.naturalHeight, 0.95);
          if (dataUrl) {
            return { dataUrl, method: 'Native Safari Decoder' };
          }
        }
      } finally {
        URL.revokeObjectURL(nativeUrl);
      }
    } catch (_e) {
      // Proceed to Tier 2
    }

    // Tier 2: Server Endpoint (/api/convert-heic)
    if (window.location.protocol.startsWith('http')) {
      try {
        const resp = await fetch('/api/convert-heic', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file
        });
        if (resp.ok) {
          const blob = await resp.blob();
          const dataUrl = await blobToDataUrl(blob);
          return { dataUrl, method: 'Server HEIC Decoder' };
        }
      } catch (e) {
        console.warn('Server HEIC endpoint unavailable, proceeding to heic2any:', e);
      }
    }

    // Tier 3: Client-side heic2any
    if (typeof heic2any === 'function') {
      try {
        const blob = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.95 });
        const convertedBlob = Array.isArray(blob) ? blob[0] : blob;
        const dataUrl = await blobToDataUrl(convertedBlob);
        return { dataUrl, method: 'Client-Side heic2any' };
      } catch (err) {
        console.warn('heic2any worker error:', err);
      }
    }

    throw new Error('Could not decode HEIC file');
  }

  async function handleFiles(files) {
    const startIdx = state.files.length;
    const validPhotos = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const isHeic = Boolean(file.name.match(/\.(heic|heif)$/i) || (file.type && file.type.includes('heic')));
      const isImage = Boolean(isHeic || (file.type && file.type.startsWith('image/')) || file.name.match(/\.(jpe?g|png|webp)$/i));
      if (!isImage) {
        showToast('AuraLens Studio Lite supports photos only (JPEG, PNG, HEIC).', '⚠️');
        continue;
      }
      validPhotos.push({ file, isHeic });
    }

    if (validPhotos.length === 0) return;

    showToast(`Loading ${validPhotos.length} photo(s)...`);

    for (let i = 0; i < validPhotos.length; i++) {
      const { file, isHeic } = validPhotos[i];
      const fileObj = {
        id: 'file_' + Date.now() + '_' + i,
        file: file,
        name: file.name,
        isHeic: isHeic,
        status: 'ready',
        rawBuffer: null,
        origDataUrl: null
      };

      try {
        fileObj.rawBuffer = await file.arrayBuffer();
      } catch (err) {
        console.warn('Could not cache raw file buffer:', err);
      }

      if (isHeic) {
        showToast(`Converting HEIC: ${file.name}...`);
        try {
          const result = await convertHeicFile(file);
          fileObj.origDataUrl = result.dataUrl;
          fileObj.name = file.name.replace(/\.(heic|heif)$/i, '.jpg');
          showToast(`HEIC decoded via ${result.method}!`);
        } catch (err) {
          console.error('HEIC conversion failed:', err);
          showToast(`HEIC conversion failed for ${file.name}`, '⚠️');
          continue;
        }
      } else {
        fileObj.origDataUrl = await blobToDataUrl(file);
        if (file.type === 'image/png' || file.name.match(/\.png$/i)) {
          fileObj.origDataUrl = await convertPngToJpegDataUrl(fileObj.origDataUrl);
          fileObj.name = file.name.replace(/\.png$/i, '.jpg');
        }
      }

      state.files.push(fileObj);
    }

    renderBatchList();
    if (state.files.length > startIdx) {
      selectActiveFile(startIdx);
    }
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.readAsDataURL(blob);
    });
  }

  function convertPngToJpegDataUrl(pngDataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0);
        resolve(c.toDataURL('image/jpeg', 0.98));
      };
      img.src = pngDataUrl;
    });
  }

  /* ==========================================================================
     Batch Queue Management
     ========================================================================== */

  function renderBatchList() {
    if (state.files.length === 0) {
      batchContainer.style.display = 'none';
      btnDownloadAllZip.style.display = 'none';
      return;
    }

    batchContainer.style.display = 'block';
    batchCount.textContent = state.files.length;
    btnDownloadAllZip.style.display = state.files.length > 1 ? 'flex' : 'none';
    batchList.innerHTML = '';

    state.files.forEach((fileObj, idx) => {
      const item = document.createElement('div');
      item.className = `batch-item ${idx === state.activeIndex ? 'active' : ''}`;
      item.title = fileObj.name;
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');
      item.setAttribute('aria-label', `Select ${fileObj.name}`);
      item.innerHTML = `
        <img src="${fileObj.origDataUrl}" alt="${fileObj.name}">
        <div class="batch-item-status">✓</div>
      `;

      item.addEventListener('click', () => {
        selectActiveFile(idx);
      });
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectActiveFile(idx);
        }
      });

      batchList.appendChild(item);
    });
  }

  btnClearBatch.addEventListener('click', () => {
    fileInput.value = '';
    const ctx = photoCanvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, photoCanvas.width, photoCanvas.height);
    }
    state.files = [];
    state.activeIndex = 0;
    currentImageElement = null;
    document.body.classList.add('empty-state');
    dropzone.style.display = '';
    mediaStageArea.classList.remove('active');
    photoCanvas.style.display = 'none';
    renderBatchList();
    updateMetadataLab();
    showToast('Batch cleared');
  });

  function selectActiveFile(index) {
    if (index < 0 || index >= state.files.length) return;
    state.activeIndex = index;
    const fileObj = state.files[index];

    document.body.classList.remove('empty-state');
    dropzone.style.display = 'none';
    mediaStageArea.classList.add('active');
    renderBatchList();

    setModeActive('photo');
    photoCanvas.style.display = 'block';
    unlockedFeatureBadge.textContent = 'Photographic Styles Unlocked';

    currentImageElement = new Image();
    currentImageElement.onload = () => {
      updatePhotoPreview();
    };
    currentImageElement.src = fileObj.origDataUrl;

    updateMetadataLab();
  }

  /* ==========================================================================
     Canvas Photographic Style Preview Pipeline
     ========================================================================== */

  let isShowingOriginal = false;

  function updatePhotoPreview() {
    if (!currentImageElement || state.files.length === 0) return;

    const { width: cw, height: ch } = fitCanvasDimensions(
      currentImageElement.naturalWidth,
      currentImageElement.naturalHeight
    );

    photoCanvas.width = cw;
    photoCanvas.height = ch;
    const ctx = photoCanvas.getContext('2d');

    ctx.drawImage(currentImageElement, 0, 0, cw, ch);

    if (isShowingOriginal || !state.renderStyle) {
      return;
    }

    metadataEngine.applyPhotographicStyleToCanvas(
      ctx,
      cw,
      ch,
      state.selectedStyle,
      state.toneBias,
      state.colorBias,
      state.intensity
    );
  }

  btnToggleBeforeAfter.addEventListener('mousedown', () => {
    isShowingOriginal = true;
    updatePhotoPreview();
  });
  window.addEventListener('mouseup', () => {
    if (isShowingOriginal) {
      isShowingOriginal = false;
      updatePhotoPreview();
    }
  });
  btnToggleBeforeAfter.addEventListener('touchstart', () => {
    isShowingOriginal = true;
    updatePhotoPreview();
  }, { passive: true });
  window.addEventListener('touchend', () => {
    if (isShowingOriginal) {
      isShowingOriginal = false;
      updatePhotoPreview();
    }
  });

  /* ==========================================================================
     Processing & Download Operations
     ========================================================================== */

  const selectFormat = document.getElementById('selectFormat');
  const valFormat = document.getElementById('valFormat');
  const PRIMARY_EXPORT_BTN_HTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        Download Single .HEIC
      `;
  const JPEG_EXPORT_BTN_HTML = `
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        Download JPEG + .AAE
      `;

  if (selectFormat) {
    selectFormat.addEventListener('change', (e) => {
      const isHeic = e.target.value === 'heic';
      if (valFormat) {
        valFormat.textContent = isHeic ? 'High Efficiency HEIC' : 'Standard JPEG';
      }
      btnProcessAndDownload.innerHTML = isHeic ? PRIMARY_EXPORT_BTN_HTML : JPEG_EXPORT_BTN_HTML;
      updatePhotoOptionsSummaryBadge();
    });
  }

  async function dataUrlToBlob(dataUrl) {
    const resp = await fetch(dataUrl);
    return await resp.blob();
  }

  function dataUrlToUint8Array(dataUrl) {
    const byteString = atob(dataUrl.split(',')[1]);
    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < byteString.length; i++) {
      ia[i] = byteString.charCodeAt(i);
    }
    return ia;
  }

  async function reencodeJpegWithinLimit(sourceJpegDataUrl, maxBytes) {
    let bytes = dataUrlToUint8Array(sourceJpegDataUrl);
    if (bytes.byteLength <= maxBytes) {
      return bytes;
    }

    const img = new Image();
    const loaded = await new Promise((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = sourceJpegDataUrl;
    });
    if (!loaded || !img.naturalWidth || !img.naturalHeight) {
      return bytes;
    }

    const attempts = [
      [1.0, 0.88],
      [1.0, 0.78],
      [1.0, 0.65],
      [0.75, 0.75],
      [0.60, 0.70],
      [0.45, 0.65]
    ];
    for (const [scale, quality] of attempts) {
      const reencodedUrl = rasterizeToJpegDataUrl(img, img.naturalWidth, img.naturalHeight, quality, scale);
      if (!reencodedUrl) continue;
      bytes = dataUrlToUint8Array(reencodedUrl);
      if (bytes.byteLength <= maxBytes) {
        return bytes;
      }
    }
    return bytes;
  }

  function createJpegFallbackPayload(sourceJpegDataUrl, injectOpts, width, height) {
    const result = metadataEngine.injectJpegMetadata(sourceJpegDataUrl, injectOpts);
    const aaeContent = metadataEngine.createAppleAaeSidecar({
      deviceProfile: state.selectedDevice,
      photographicStyle: state.selectedStyle,
      tone: state.toneBias,
      color: state.colorBias,
      intensity: state.intensity,
      unlockPortrait: state.unlockPortrait,
      portraitMode: parseInt(selectPortraitLighting.value, 10),
      aperture: state.aperture,
      width: width || 4032,
      height: height || 3024
    });
    return { result, aaeContent };
  }

  async function exportPhotoItem(item, sourceJpegDataUrl, width, height, onProgress) {
    const baseName = item.name.replace(/\.[^/.]+$/, '');
    const profile = metadataEngine.profiles[state.selectedDevice] || metadataEngine.profiles['iphone-18-pro'] || metadataEngine.profiles['iphone-16-pro'];
    const modelTag = profile.model.replace(/\s+/g, '');
    const styleObj = metadataEngine.styles[state.selectedStyle] || metadataEngine.styles['standard'];

    const injectOpts = {
      deviceProfile: state.selectedDevice,
      photographicStyle: state.selectedStyle,
      tone: state.toneBias,
      color: state.colorBias,
      intensity: state.intensity,
      unlockPortrait: state.unlockPortrait,
      portraitMode: parseInt(selectPortraitLighting.value, 10),
      unlockTexture: state.unlockTexture,
      unlockSpatial: state.unlockSpatial,
      unlockProRaw: state.unlockProRaw,
      removeLocation: state.removeLocation
    };

    const chosenFormat = selectFormat ? selectFormat.value : 'heic';

    if (chosenFormat === 'heic' && window.location.protocol.startsWith('http')) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), 55000) : null;
      try {
        if (onProgress) onProgress('Preparing photo...');
        const isHeicSrc = item.rawBuffer && (item.isHeic || (item.file && item.file.name.match(/\.(heic|heif)$/i)));
        const useRawHeic = Boolean(isHeicSrc && item.rawBuffer.byteLength <= VERCEL_MAX_UPLOAD_BYTES);
        let uploadBlob;
        if (useRawHeic) {
          uploadBlob = new Blob([item.rawBuffer], { type: 'image/heic' });
        } else {
          const jpegBytes = await reencodeJpegWithinLimit(sourceJpegDataUrl, VERCEL_MAX_UPLOAD_BYTES);
          uploadBlob = new Blob([jpegBytes], { type: 'image/jpeg' });
        }
        const uploadContentType = useRawHeic ? 'image/heic' : 'image/jpeg';

        const metaPayload = {
          make: profile.make || 'Apple',
          model: profile.model,
          software: profile.software,
          base_name: `${baseName}-${modelTag}`,
          style_key: state.selectedStyle || 'standard',
          style_name: styleObj ? styleObj.name : 'Standard',
          style_index: styleObj ? styleObj.id : 1,
          style_version: profile.makerNoteVersion || 27,
          tone: Number((state.toneBias / 100).toFixed(2)),
          color: Number((state.colorBias / 100).toFixed(2)),
          intensity: Number(state.intensity.toFixed(2)),
          portrait: state.unlockPortrait,
          portrait_mode: parseInt(selectPortraitLighting.value, 10) || 1,
          aperture: state.aperture || 2.8,
          width: width || 4032,
          height: height || 3024
        };

        if (onProgress) onProgress('Encoding .HEIC on server...');
        const resp = await fetch('/api/export-heic', {
          method: 'POST',
          headers: {
            'Content-Type': uploadContentType,
            'X-Photo-Meta': JSON.stringify(metaPayload)
          },
          body: uploadBlob,
          signal: controller ? controller.signal : undefined
        });

        if (resp.ok) {
          if (onProgress) onProgress('Saving .HEIC...');
          const heicBlob = await resp.blob();
          return {
            blob: heicBlob,
            filename: `${baseName}-${modelTag}.heic`,
            toastMessage: `Downloaded ${baseName}-${modelTag}.heic!`,
            toastIcon: '✓'
          };
        }
        let errText = '';
        try {
          errText = (await resp.text()).slice(0, 140);
        } catch (_readErr) {
          // Ignore response body read error
        }
        console.warn('/api/export-heic failed:', resp.status, errText);
        if (resp.status === 413) {
          showToast('Photo exceeds 4.5 MB serverless upload limit — downloading JPEG + .AAE instead.', '⚠️');
        } else {
          showToast(`HEIC server error (HTTP ${resp.status}) — falling back to JPEG + .AAE.`, '⚠️');
        }
      } catch (e) {
        if (e && e.name === 'AbortError') {
          showToast('HEIC encoding timed out after 55s — falling back to JPEG + .AAE.', '⚠️');
        } else {
          console.warn('HEIC export endpoint error, falling back to JPEG + .AAE:', e);
        }
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    }

    if (onProgress) onProgress('Building JPEG + .AAE...');
    const { result, aaeContent } = createJpegFallbackPayload(sourceJpegDataUrl, injectOpts, width, height);
    return {
      dataUrl: result.dataUrl,
      blob: await dataUrlToBlob(result.dataUrl),
      filename: `${baseName}-${modelTag}.jpg`,
      aaeBlob: new Blob([aaeContent], { type: 'application/xml' }),
      aaeFilename: `${baseName}-${modelTag}.AAE`,
      toastMessage: `Downloaded ${baseName}-${modelTag}.jpg + .AAE sidecar!`,
      toastIcon: '✓'
    };
  }

  btnProcessAndDownload.addEventListener('click', async () => {
    if (state.files.length === 0) {
      showToast('Please upload a photo first!', '⚠️');
      return;
    }

    const isHeicMode = !selectFormat || selectFormat.value === 'heic';
    btnProcessAndDownload.disabled = true;
    const setBtnStatus = (text) => {
      btnProcessAndDownload.innerHTML = `<span>${text}</span>`;
    };
    setBtnStatus('Preparing photo...');

    try {
      const current = state.files[state.activeIndex];
      const canvasUrl = state.renderStyle ? photoCanvas.toDataURL('image/jpeg', 0.92) : null;
      const sourceJpegDataUrl = (canvasUrl && canvasUrl.startsWith('data:image/jpeg') && canvasUrl.length > 100)
        ? canvasUrl
        : current.origDataUrl;
      const width = (currentImageElement && currentImageElement.naturalWidth) || 4032;
      const height = (currentImageElement && currentImageElement.naturalHeight) || 3024;

      const exported = await exportPhotoItem(current, sourceJpegDataUrl, width, height, setBtnStatus);
      try {
        await saveCreatedExport({
          filename: exported.filename,
          blob: exported.blob,
          aaeFilename: exported.aaeFilename,
          aaeBlob: exported.aaeBlob
        });
        renderRecentExports(await purgeExpiredExports());
      } catch (_storageErr) {
        // Ignore storage quota or private-browsing IndexedDB restrictions
      }
      if (exported.dataUrl) {
        downloadDataUrl(exported.dataUrl, exported.filename);
      } else {
        downloadBlob(exported.blob, exported.filename);
      }
      if (exported.aaeBlob && exported.aaeFilename) {
        setTimeout(() => downloadBlob(exported.aaeBlob, exported.aaeFilename), 300);
      }
      showToast(exported.toastMessage, exported.toastIcon);
    } catch (err) {
      console.error('Processing error:', err);
      showToast('Error processing photo metadata: ' + err.message, '⚠️');
    } finally {
      btnProcessAndDownload.disabled = false;
      btnProcessAndDownload.innerHTML = isHeicMode ? PRIMARY_EXPORT_BTN_HTML : JPEG_EXPORT_BTN_HTML;
    }
  });

  // Batch ZIP Download
  btnDownloadAllZip.addEventListener('click', async () => {
    if (state.files.length === 0) return;

    btnDownloadAllZip.disabled = true;
    btnDownloadAllZip.textContent = 'Archiving ZIP...';
    showToast(`Processing batch of ${state.files.length} photos...`);

    const zip = new JSZip();
    const profile = metadataEngine.profiles[state.selectedDevice] || metadataEngine.profiles['iphone-18-pro'];
    const modelTag = profile.model.replace(/\s+/g, '');

    try {
      for (let i = 0; i < state.files.length; i++) {
        const item = state.files[i];
        const img = new Image();
        await new Promise((res) => {
          img.onload = res;
          img.src = item.origDataUrl;
        });

        const { width: cw, height: ch } = fitCanvasDimensions(img.naturalWidth, img.naturalHeight);
        const offCanvas = document.createElement('canvas');
        offCanvas.width = cw;
        offCanvas.height = ch;
        const offCtx = offCanvas.getContext('2d');
        offCtx.drawImage(img, 0, 0, cw, ch);

        if (state.renderStyle) {
          metadataEngine.applyPhotographicStyleToCanvas(
            offCtx,
            cw,
            ch,
            state.selectedStyle,
            state.toneBias,
            state.colorBias,
            state.intensity
          );
        }

        const offUrl = state.renderStyle ? offCanvas.toDataURL('image/jpeg', 0.92) : null;
        const jpegDataUrl = (offUrl && offUrl.startsWith('data:image/jpeg') && offUrl.length > 100)
          ? offUrl
          : item.origDataUrl;

        const exported = await exportPhotoItem(item, jpegDataUrl, img.naturalWidth, img.naturalHeight);
        zip.file(exported.filename, await exported.blob.arrayBuffer());
        if (exported.aaeBlob && exported.aaeFilename) {
          zip.file(exported.aaeFilename, await exported.aaeBlob.arrayBuffer());
        }
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      downloadBlob(zipBlob, `AuraLens-Lite-Batch-${modelTag}.zip`);
      showToast('All batch photos successfully packaged & downloaded!');
    } catch (err) {
      console.error('Batch ZIP error:', err);
      showToast('Batch download failed: ' + err.message, '⚠️');
    } finally {
      btnDownloadAllZip.disabled = false;
      btnDownloadAllZip.textContent = 'Download All (ZIP)';
    }
  });

  function downloadDataUrl(dataUrl, filename) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    downloadDataUrl(url, filename);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /* ==========================================================================
     Metadata Lab Inspector
     ========================================================================== */

  function updateMetadataLab() {
    if (state.files.length === 0) {
      metadataLabContent.innerHTML = `<p>Upload a photo to inspect its native EXIF and MakerNote tags compared with the injected iPhone metadata.</p>`;
      return;
    }

    const profile = DEVICE_PROFILES[state.selectedDevice];
    const style = PHOTOGRAPHIC_STYLES[state.selectedStyle];

    metadataLabContent.innerHTML = `
      <table class="metadata-diff-table">
        <thead>
          <tr>
            <th>Metadata Field</th>
            <th>Original Tag</th>
            <th>Injected Tag (${profile.model})</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Camera Make</td>
            <td>(Standard/Original)</td>
            <td class="tag-highlight">${profile.make}</td>
          </tr>
          <tr>
            <td>Camera Model</td>
            <td>(Standard/Original)</td>
            <td class="tag-highlight">${profile.model}</td>
          </tr>
          <tr>
            <td>iOS Firmware</td>
            <td>—</td>
            <td class="tag-highlight">${profile.software}</td>
          </tr>
          <tr>
            <td>Lens Specification</td>
            <td>—</td>
            <td class="tag-highlight">${profile.lensModel}</td>
          </tr>
          <tr>
            <td>Photographic Style</td>
            <td>None</td>
            <td class="tag-highlight">${style.name} (Tone: ${state.toneBias}, Color: ${state.colorBias})</td>
          </tr>
          <tr>
            <td>Apple MakerNote 0x0040</td>
            <td>—</td>
            <td class="tag-highlight">Style ID #${style.id}</td>
          </tr>
          <tr>
            <td>Portrait Mode (f-stop)</td>
            <td>${state.unlockPortrait ? 'Enabled (f/' + state.aperture.toFixed(1) + ')' : 'Disabled'}</td>
            <td class="tag-highlight">Tag 0x0025: Portrait Lighting Mode</td>
          </tr>
          <tr>
            <td>Photonic Engine Deep Fusion</td>
            <td>—</td>
            <td class="tag-highlight">Tag 0x0017: Scene Optimized</td>
          </tr>
          <tr>
            <td>UserComment JSON</td>
            <td>—</td>
            <td class="tag-highlight">SemanticStyle Adjustment Payload v2</td>
          </tr>
        </tbody>
      </table>
    `;
  }

  /* ==========================================================================
     Virtual Camera (Live Viewfinder & Shutter)
     ========================================================================== */

  if (btnOpenVirtualCamera) {
    btnOpenVirtualCamera.addEventListener('click', async () => {
      try {
        cameraModal.classList.add('active');
        state.cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false
        });
        cameraVideo.srcObject = state.cameraStream;
      } catch (err) {
        console.warn('Camera access denied or unavailable:', err);
        showToast('Could not open camera: ' + err.message, '⚠️');
        cameraModal.classList.remove('active');
      }
    });
  }

  function stopCamera() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach(track => track.stop());
      state.cameraStream = null;
    }
    cameraModal.classList.remove('active');
  }

  if (btnCloseCamera) btnCloseCamera.addEventListener('click', stopCamera);

  lensButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      lensButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const lens = btn.dataset.lens;
      const zoomMap = { '24': 1.0, '28': 1.15, '35': 1.45, '48': 2.0 };
      state.cameraZoom = zoomMap[lens] || 1.0;
      cameraVideo.style.transform = `scale(${state.cameraZoom})`;
      showToast(`Switched to ${lens}mm lens`);
    });
  });

  if (btnCapturePhoto) {
    btnCapturePhoto.addEventListener('click', () => {
      if (!cameraVideo.videoWidth) return;

      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = cameraVideo.videoWidth;
      snapCanvas.height = cameraVideo.videoHeight;
      const snapCtx = snapCanvas.getContext('2d');

      const z = state.cameraZoom;
      const cropW = snapCanvas.width / z;
      const cropH = snapCanvas.height / z;
      const startX = (snapCanvas.width - cropW) / 2;
      const startY = (snapCanvas.height - cropH) / 2;

      snapCtx.drawImage(cameraVideo, startX, startY, cropW, cropH, 0, 0, snapCanvas.width, snapCanvas.height);

      const jpegDataUrl = snapCanvas.toDataURL('image/jpeg', 0.98);
      stopCamera();

      const fileObj = {
        id: 'camera_' + Date.now(),
        name: `AuraLens_Capture_${Date.now()}.jpg`,
        isHeic: false,
        status: 'ready',
        origDataUrl: jpegDataUrl,
        rawBuffer: null
      };

      state.files.push(fileObj);
      renderBatchList();
      selectActiveFile(state.files.length - 1);
      showToast('Photo captured! Photographic Style applied.');
    });
  }

  /* ==========================================================================
     Guide & Legal Modals
     ========================================================================== */

  const CONSENT_STORAGE_KEY = 'auralens_lite_consent_v1';
  let memoryConsentAccepted = false;

  function hasAcceptedConsent() {
    if (memoryConsentAccepted) return true;
    try {
      return window.localStorage.getItem(CONSENT_STORAGE_KEY) === '1';
    } catch (_e) {
      return false;
    }
  }

  function saveAcceptedConsent() {
    memoryConsentAccepted = true;
    try {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, '1');
    } catch (_e) {
      // Ignore storage errors in restricted private browsing modes
    }
  }

  function closeConsentDialog() {
    if (consentModal) {
      consentModal.classList.remove('active');
    }
    document.body.classList.remove('modal-open');
  }

  if (consentModal && !hasAcceptedConsent()) {
    consentModal.classList.add('active');
    document.body.classList.add('modal-open');
  }

  if (btnAcceptConsent) {
    btnAcceptConsent.addEventListener('click', () => {
      saveAcceptedConsent();
      closeConsentDialog();
    });
  }

  if (btnConsentReadTerms && legalModal) {
    btnConsentReadTerms.addEventListener('click', () => {
      legalModal.classList.add('active');
    });
  }

  if (btnOpenGuide) btnOpenGuide.addEventListener('click', () => guideModal.classList.add('active'));
  if (btnCloseGuide) btnCloseGuide.addEventListener('click', () => guideModal.classList.remove('active'));
  if (btnDismissGuide) btnDismissGuide.addEventListener('click', () => guideModal.classList.remove('active'));

  if (btnOpenLegal) btnOpenLegal.addEventListener('click', () => legalModal.classList.add('active'));
  if (btnCloseLegal) btnCloseLegal.addEventListener('click', () => legalModal.classList.remove('active'));
  if (btnDismissLegal) {
    btnDismissLegal.addEventListener('click', () => {
      saveAcceptedConsent();
      legalModal.classList.remove('active');
      closeConsentDialog();
    });
  }
  if (linkFooterLegal) {
    linkFooterLegal.addEventListener('click', (e) => {
      e.preventDefault();
      legalModal.classList.add('active');
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (legalModal && legalModal.classList.contains('active')) {
      legalModal.classList.remove('active');
    } else if (cameraModal && cameraModal.classList.contains('active')) {
      stopCamera();
    } else if (guideModal && guideModal.classList.contains('active')) {
      guideModal.classList.remove('active');
    }
  });

  if (btnClearExports) {
    btnClearExports.addEventListener('click', async () => {
      try {
        await clearAllCreatedExports();
        renderRecentExports([]);
        showToast('Created photos cleared');
      } catch (_e) {
        // Ignore clear errors
      }
    });
  }

  // Initialize Styles Grid, Summary Badges, Default Puck & 1-Hour Expiring Exports
  initStylesGrid();
  updatePuckPositionFromValues(0, 0);
  updatePhotoOptionsSummaryBadge();
  updateAdvancedSummaryBadge();
  purgeExpiredExports().then(renderRecentExports);
  setInterval(() => {
    purgeExpiredExports().then(renderRecentExports);
  }, 30000);
});
