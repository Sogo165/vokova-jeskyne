/* =========================================================================
   VOKova jeskyně – webový frontend pro WebAssembly build.
   Stará se o:
     - vykreslení 205x56 znakové mřížky na canvas (jen změněné buňky)
     - převod klávesnice na kódy, které čeká původní konzolová hra
     - přehrávání zkomprimovaného audia přes Web Audio API
   ========================================================================= */
'use strict';

var COLS = 205;
var ROWS = 56;

/* ------------------------------------------------------------------ audio */
const Audio = {
  ctx: null,
  masterGain: null,
  buffers: new Map(),
  loading: new Map(),
  musicEl: null,
  bossEl: null,
  currentMusic: '',
  currentBoss: '',
  musicVolume: 0.5,
  bossVolume: 0.5,
  muted: false,

  init() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;

    this.ctx = new Ctx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1;
    this.masterGain.connect(this.ctx.destination);

    this.musicEl = new window.Audio();
    this.musicEl.loop = true;
    this.musicEl.preload = 'auto';
    this.musicEl.volume = this.effective(this.musicVolume);

    this.bossEl = new window.Audio();
    this.bossEl.loop = true;
    this.bossEl.preload = 'auto';
    this.bossEl.volume = this.effective(this.bossVolume);

    this.preloadInBackground();
  },

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    if (this.musicEl && this.musicEl.paused && this.currentMusic) this.musicEl.play().catch(() => {});
  },

  effective(volume) {
    return this.muted ? 0 : Math.max(0, Math.min(1, volume));
  },

  normalize(name) {
    return String(name)
      .replace(/^.*[\\/]/, '')          // zahodit cestu ("../audio/")
      .replace(/\.(wav|mp3|ogg)$/i, ''); // zahodit priponu
  },

  url(name) {
    return '../audio/' + name + '.mp3';
  },

  available: null,

  has(name) {
    if (!this.available) this.available = new Set(window.AUDIO_NAMES || []);
    return this.available.has(name);
  },

  load(name) {
    const key = this.normalize(name);
    if (!this.has(key)) return Promise.resolve(null);
    if (this.buffers.has(key)) return Promise.resolve(this.buffers.get(key));
    if (this.loading.has(key)) return this.loading.get(key);
    if (!this.ctx) return Promise.resolve(null);

    const promise = fetch(this.url(key))
      .then((response) => {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.arrayBuffer();
      })
      .then((data) => this.ctx.decodeAudioData(data))
      .then((buffer) => {
        this.buffers.set(key, buffer);
        return buffer;
      })
      .catch((error) => {
        console.warn('[VOK] zvuk se nepodarilo nacist: ' + key + ' (' + error.message + ')');
        return null;
      })
      .finally(() => this.loading.delete(key));

    this.loading.set(key, promise);
    return promise;
  },

  playBuffer(buffer, volume) {
    if (!this.ctx || !this.masterGain) return;
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, volume));
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(this.masterGain);
    source.start(0);
  },

  play(name, volume) {
    if (!this.ctx) return;
    const key = this.normalize(name);
    if (!this.has(key)) return;
    const buffer = this.buffers.get(key);
    if (buffer) {
      this.playBuffer(buffer, volume);
      return;
    }
    // Prvni prehrati daneho zvuku: nacteme ho a prehrajeme, jakmile bude ready.
    this.load(key).then((loaded) => {
      if (loaded) this.playBuffer(loaded, volume);
    });
  },

  playMusic(file, volume) {
    if (!this.musicEl) return;
    const name = this.normalize(file);
    this.musicVolume = volume;

    if (this.currentMusic === name && !this.musicEl.paused) {
      this.musicEl.volume = this.effective(volume);
      return;
    }

    this.currentMusic = name;
    this.musicEl.src = this.url(name);
    this.musicEl.volume = this.effective(volume);
    this.musicEl.play().catch(() => {});
  },

  playBossMusic(file, volume) {
    if (!this.bossEl) return;
    const name = this.normalize(file);
    this.bossVolume = volume;

    if (this.currentBoss === name && !this.bossEl.paused) {
      this.bossEl.volume = this.effective(volume);
      return;
    }

    this.currentBoss = name;
    this.bossEl.src = this.url(name);
    this.bossEl.volume = this.effective(volume);
    this.bossEl.play().catch(() => {});
  },

  stopBossMusic() {
    this.currentBoss = '';
    if (!this.bossEl) return;
    this.bossEl.pause();
    this.bossEl.removeAttribute('src');
  },

  setMuted(muted) {
    this.muted = muted;
    if (this.masterGain) this.masterGain.gain.value = muted ? 0 : 1;
    if (this.musicEl) this.musicEl.volume = this.effective(this.musicVolume);
    if (this.bossEl) this.bossEl.volume = this.effective(this.bossVolume);
  },

  pauseAll() {
    if (this.musicEl) this.musicEl.pause();
    if (this.bossEl) this.bossEl.pause();
  },

  async preloadInBackground() {
    const names = Array.isArray(window.AUDIO_NAMES) ? window.AUDIO_NAMES : [];
    if (!names.length || !this.ctx) return;

    let index = 0;
    const worker = async () => {
      while (index < names.length) {
        const name = names[index++];
        await this.load(name);
      }
    };
    for (let i = 0; i < 4; i++) worker();
  }
};

/* --------------------------------------------------------------- obrazovka */
const Screen = {
  canvas: null,
  ctx: null,
  cellW: 10,
  cellH: 19,
  prevChar: null,
  prevFg: null,
  prevBg: null,
  colorCache: new Map(),
  touchMode: false,
  stage: null,
  cssW: 0,
  cssH: 0,
  dpr: 1,
  fontFamily: '"Cascadia Mono", "Consolas", "DejaVu Sans Mono", monospace',
  glyphRatio: 0.6,
  camX: 0,
  camY: 0,
  camCols: 0,
  camReady: false,
  camMode: '',
  camAnimating: false,
  lastCameraTime: 0,
  cameraLoop: null,
  openingActive: false,

  init() {
    this.canvas = document.getElementById('screen');
    // alpha:false zapina v Chromiu subpixelovy antialiasing textu,
    // ktery dela barevne (modre/cervene) okraje. Prislusna alpha:true
    // kombinace s CSS cernym pozadim vypada stejne, ale bez barevnych duh.
    this.ctx = this.canvas.getContext('2d', { alpha: true });
    this.touchMode = document.body.classList.contains('touch-mode');

    if (this.touchMode) {
      this.stage = document.getElementById('stage');
      const meter = document.createElement('canvas').getContext('2d');
      meter.font = '100px ' + this.fontFamily;
      this.glyphRatio = Math.max(0.4, meter.measureText('M').width / 100);

      this.resizeTouch();
      if (window.ResizeObserver) {
        new ResizeObserver(() => this.resizeTouch()).observe(this.stage);
      } else {
        window.addEventListener('resize', () => this.resizeTouch());
      }

      this.ctx.fillStyle = '#000000';
      this.ctx.fillRect(0, 0, this.cssW, this.cssH);
      return;
    }

    const fontSize = 16;
    const font = fontSize + 'px ' + this.fontFamily;
    this.ctx.font = font;
    this.cellW = Math.max(7, Math.ceil(this.ctx.measureText('M').width));
    this.cellH = 19;

    this.canvas.width = COLS * this.cellW;
    this.canvas.height = ROWS * this.cellH;

    // nastaveni kontextu se zmenou velikosti resetuje
    this.ctx.font = font;
    this.ctx.textAlign = 'left';
    this.ctx.textBaseline = 'top';

    this.ctx.fillStyle = '#000000';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const cells = COLS * ROWS;
    this.prevChar = new Uint8Array(cells).fill(255); // 255 = "jeste nic nebylo vykresleno"
    this.prevFg = new Uint32Array(cells);
    this.prevBg = new Uint32Array(cells);
  },

  resizeTouch() {
    if (!this.stage) return;
    const rect = this.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(rect.width * dpr));
    const pixelHeight = Math.max(1, Math.round(rect.height * dpr));

    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }

    this.cssW = rect.width;
    this.cssH = rect.height;
    this.dpr = dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.textAlign = 'left';
    this.ctx.textBaseline = 'middle';
  },

  setFont(size) {
    this.ctx.font = size.toFixed(1) + 'px ' + this.fontFamily;
  },

  color(packed) {
    let value = this.colorCache.get(packed);
    if (value !== undefined) return value;
    const r = (packed >> 16) & 0xff;
    const g = (packed >> 8) & 0xff;
    const b = packed & 0xff;
    value = 'rgb(' + r + ',' + g + ',' + b + ')';
    this.colorCache.set(packed, value);
    return value;
  },

  renderFrame(memory, pointer, width, height) {
    if (!this.ctx || width !== COLS || height !== ROWS) return;

    this.lastMemory = memory;
    this.lastPointer = pointer;
    this.lastWidth = width;
    this.lastHeight = height;

    if (this.touchMode) {
      this.renderTouch(memory, pointer, width, height);
      return;
    }

    const ctx = this.ctx;
    const cellW = this.cellW;
    const cellH = this.cellH;
    const total = width * height;

    for (let i = 0; i < total; i++) {
      const offset = pointer + i * 8;
      const ch = memory[offset];
      const fg = (memory[offset + 1] << 16) | (memory[offset + 2] << 8) | memory[offset + 3];
      const bg = (memory[offset + 4] << 16) | (memory[offset + 5] << 8) | memory[offset + 6];

      if (ch === this.prevChar[i] && fg === this.prevFg[i] && bg === this.prevBg[i]) continue;
      this.prevChar[i] = ch;
      this.prevFg[i] = fg;
      this.prevBg[i] = bg;

      const x = (i % width) * cellW;
      const y = ((i / width) | 0) * cellH;

      if (bg === 0) {
        ctx.clearRect(x, y, cellW, cellH);
      } else {
        ctx.fillStyle = this.color(bg);
        ctx.fillRect(x, y, cellW, cellH);
      }

      if (ch !== 32) {
        ctx.fillStyle = this.color(fg);
        ctx.fillText(String.fromCharCode(ch), x, y + 1);
      }
    }
  },

  hasHud(memory, pointer, width, height) {
    if (height < 56) return false;
    let text = '';
    for (let row = 51; row <= 54; ++row) {
      for (let col = 0; col < Math.min(width, 80); ++col) {
        text += String.fromCharCode(memory[pointer + (row * width + col) * 8]);
      }
    }
    return text.indexOf('Svet [') !== -1 || text.indexOf('HP:') !== -1;
  },

  findHero(memory, pointer, width, height) {
    const rows = Math.min(height, 50);
    for (let row = 0; row < rows; ++row) {
      for (let col = 0; col < width; ++col) {
        if (memory[pointer + (row * width + col) * 8] === 72) {
          return { col, row };
        }
      }
    }
    return null;
  },

  contentBounds(memory, pointer, width, height) {
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let row = 0; row < height; ++row) {
      for (let col = 0; col < width; ++col) {
        const offset = pointer + (row * width + col) * 8;
        const ch = memory[offset];
        const bg = (memory[offset + 4] << 16) | (memory[offset + 5] << 8) | memory[offset + 6];
        if (ch !== 32 || bg !== 0) {
          if (col < minX) minX = col;
          if (col > maxX) maxX = col;
          if (row < minY) minY = row;
          if (row > maxY) maxY = row;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
  },

  renderTouch(memory, pointer, width, height) {
    if (!this.cssW || !this.cssH) this.resizeTouch();

    const ctx = this.ctx;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    if (this.hasHud(memory, pointer, width, height)) {
      const hero = this.findHero(memory, pointer, width, height);
      const crateOverlay = this.openingActive || this.hasCrateOverlay(memory, pointer, width, height);
      this.drawWorld(memory, pointer, width, height, hero, true, crateOverlay);
      if (this.hasBossBar(memory, pointer, width)) {
        this.drawBossOverlay(memory, pointer, width);
      }
      return;
    }

    const bounds = this.contentBounds(memory, pointer, width, height);
    if (!bounds) return;

    const mapLike = bounds.width > 150 || bounds.height > 45;
    const hero = mapLike ? this.findHero(memory, pointer, width, height) : null;
    if (hero) {
      this.drawWorld(memory, pointer, width, height, hero, false, false);
    } else {
      this.stopCameraLoop();
      this.drawUi(memory, pointer, width, height, bounds);
    }
  },

  startCameraLoop() {
    if (!this.touchMode || this.cameraLoop !== null || !this.lastMemory) return;
    const step = () => {
      if (!this.camAnimating) {
        this.cameraLoop = null;
        return;
      }
      if (this.lastMemory && this.lastPointer !== undefined) {
        try {
          this.renderTouch(this.lastMemory, this.lastPointer, this.lastWidth, this.lastHeight);
        } catch (error) {
          this.stopCameraLoop();
          return;
        }
      }
      this.cameraLoop = window.requestAnimationFrame(step);
    };
    this.cameraLoop = window.requestAnimationFrame(step);
  },

  stopCameraLoop() {
    this.camAnimating = false;
    this.openingActive = false;
    if (this.cameraLoop !== null) {
      window.cancelAnimationFrame(this.cameraLoop);
      this.cameraLoop = null;
    }
  },

  hasCrateOverlay(memory, pointer, width, height) {
    const firstRow = 18;
    const lastRow = Math.min(height - 1, 30);
    for (let row = firstRow; row <= lastRow; ++row) {
      let text = '';
      for (let col = 0; col < width; ++col) {
        text += String.fromCharCode(memory[pointer + (row * width + col) * 8]);
      }
      if (text.indexOf('OTEVRAM BEDNU') !== -1 || text.indexOf('STISKNI LIBOVOLNOU') !== -1) {
        return true;
      }
    }
    return false;
  },

  hasBossBar(memory, pointer, width) {
    let text = '';
    for (let col = 0; col < width; ++col) {
      text += String.fromCharCode(memory[pointer + (1 * width + col) * 8]);
    }
    return text.indexOf('General VOK') !== -1;
  },

  drawBossOverlay(memory, pointer, width) {
    const ctx = this.ctx;
    const cols = Math.min(width, 60);
    const cellW = this.cssW / cols;
    const fontPx = cellW / this.glyphRatio;
    const cellH = fontPx * 1.25;
    const top = 4;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(0, top, this.cssW, cellH * 2 + 4);
    this.setFont(fontPx);

    const firstCol = Math.max(0, Math.min(width - cols, 100 - Math.floor(cols / 2)));
    for (let row = 1; row <= 2; ++row) {
      const y = top + (row - 1) * cellH + cellH / 2 + 2;
      for (let col = firstCol; col < firstCol + cols; ++col) {
        const offset = pointer + (row * width + col) * 8;
        const ch = memory[offset];
        if (ch === 32) continue;
        const fg = (memory[offset + 1] << 16) | (memory[offset + 2] << 8) | memory[offset + 3];
        const bg = (memory[offset + 4] << 16) | (memory[offset + 5] << 8) | memory[offset + 6];
        const x = (col - firstCol) * cellW;
        if (bg !== 0) {
          ctx.fillStyle = this.color(bg);
          ctx.fillRect(x, y - cellH / 2, cellW + 0.5, cellH + 0.5);
        }
        ctx.fillStyle = this.color(fg);
        ctx.fillText(String.fromCharCode(ch), x, y);
      }
    }
  },

  drawWorld(memory, pointer, width, height, hero, hud, crateOverlay) {
    const ctx = this.ctx;
    const mapW = Math.min(width, 200);
    const mapH = Math.min(height, 50);
    const portrait = this.cssW < this.cssH;

    const targetCols = Math.min(mapW, crateOverlay ? 60 : (portrait ? 34 : 72));
    const targetX = crateOverlay ? Math.min(mapW - 1, 100) : (hero ? hero.col : mapW / 2);
    const targetY = crateOverlay ? Math.min(mapH - 1, 23) : (hero ? hero.row : mapH / 2);

    const now = performance.now();
    const dt = this.lastCameraTime ? Math.min(80, now - this.lastCameraTime) : 16;
    this.lastCameraTime = now;

    const mode = crateOverlay ? 'crate' : 'hero';
    if (!this.camReady) {
      this.camX = targetX;
      this.camY = targetY;
      this.camCols = targetCols;
      this.camReady = true;
      this.camMode = mode;
      this.camAnimating = false;
    } else if (mode !== this.camMode) {
      this.camMode = mode;
      this.camAnimating = true;
    }

    if (this.camAnimating) {
      const t = 1 - Math.exp(-dt / 40);
      this.camX += (targetX - this.camX) * t;
      this.camY += (targetY - this.camY) * t;
      this.camCols += (targetCols - this.camCols) * t;
      if (Math.abs(targetX - this.camX) < 0.05 &&
          Math.abs(targetY - this.camY) < 0.05 &&
          Math.abs(targetCols - this.camCols) < 0.08) {
        this.camX = targetX;
        this.camY = targetY;
        this.camCols = targetCols;
        this.camAnimating = false;
      }
    } else {
      this.camX = targetX;
      this.camY = targetY;
      this.camCols = targetCols;
    }

    if (this.camAnimating) this.startCameraLoop();

    const camCols = Math.max(1, Math.min(mapW, this.camCols));
    const cellW = this.cssW / camCols;
    const fontPx = cellW / this.glyphRatio;
    const cellH = fontPx * 1.18;
    const hudLayout = hud ? this.getHudLayout(width) : null;
    const mapViewHeight = this.cssH - (hudLayout ? hudLayout.height : 0);

    let visibleRows = Math.max(1, Math.floor(mapViewHeight / cellH));
    visibleRows = Math.min(visibleRows, mapH);

    const centerX = camCols >= mapW
      ? mapW / 2
      : Math.max(camCols / 2, Math.min(mapW - camCols / 2, this.camX));
    const centerY = visibleRows >= mapH
      ? mapH / 2
      : Math.max(visibleRows / 2, Math.min(mapH - visibleRows / 2, this.camY));

    let startX = centerX - camCols / 2;
    startX = Math.max(0, Math.min(mapW - camCols, startX));
    const baseX = Math.floor(startX);
    const offsetX = (startX - baseX) * cellW;
    const endX = Math.min(mapW, baseX + Math.ceil(camCols) + 1);

    let startY = centerY - visibleRows / 2;
    startY = Math.max(0, Math.min(mapH - visibleRows, startY));
    const baseY = Math.floor(startY);
    const offsetY = (startY - baseY) * cellH;
    const endY = Math.min(mapH, baseY + visibleRows + 1);

    const mapOffsetY = Math.max(0, (mapViewHeight - visibleRows * cellH) / 2);

    this.setFont(fontPx);
    for (let row = baseY; row < endY; ++row) {
      const y = mapOffsetY + (row - baseY) * cellH - offsetY;
      for (let col = baseX; col < endX; ++col) {
        const offset = pointer + (row * width + col) * 8;
        const ch = memory[offset];
        const fg = (memory[offset + 1] << 16) | (memory[offset + 2] << 8) | memory[offset + 3];
        const bg = (memory[offset + 4] << 16) | (memory[offset + 5] << 8) | memory[offset + 6];
        const x = (col - baseX) * cellW - offsetX;

        if (bg !== 0) {
          ctx.fillStyle = this.color(bg);
          ctx.fillRect(x, y, cellW + 0.5, cellH + 0.5);
        }
        if (ch !== 32) {
          ctx.fillStyle = this.color(fg);
          ctx.fillText(String.fromCharCode(ch), x, y + cellH / 2);
        }
      }
    }

    if (hud) this.drawHud(memory, pointer, width, height);
  },

  getHudLayout(width) {
    const cols = Math.min(width, this.cssW > 620 ? 120 : 56);
    const cellW = this.cssW / cols;
    const fontPx = cellW / this.glyphRatio;
    const cellH = fontPx * 1.25;
    return { cols, cellW, fontPx, cellH, height: 5 * cellH };
  },

  drawHud(memory, pointer, width, height) {
    const ctx = this.ctx;
    const hudStartRow = 51;
    const layout = this.getHudLayout(width);
    const top = this.cssH - layout.height;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.fillRect(0, top, this.cssW, layout.height);
    ctx.fillStyle = 'rgba(89, 242, 255, 0.2)';
    ctx.fillRect(0, top, this.cssW, 1);

    this.setFont(layout.fontPx);
    for (let row = 0; row < 5; ++row) {
      const y = top + row * layout.cellH + layout.cellH / 2;
      for (let col = 0; col < layout.cols; ++col) {
        const offset = pointer + ((hudStartRow + row) * width + col) * 8;
        const ch = memory[offset];
        if (ch === 32) continue;
        const fg = (memory[offset + 1] << 16) | (memory[offset + 2] << 8) | memory[offset + 3];
        const bg = (memory[offset + 4] << 16) | (memory[offset + 5] << 8) | memory[offset + 6];
        const x = col * layout.cellW;

        if (bg !== 0) {
          ctx.fillStyle = this.color(bg);
          ctx.fillRect(x, y - layout.cellH / 2, layout.cellW + 0.5, layout.cellH + 0.5);
        }
        ctx.fillStyle = this.color(fg);
        ctx.fillText(String.fromCharCode(ch), x, y);
      }
    }
  },

  drawUi(memory, pointer, width, height, bounds) {
    const ctx = this.ctx;
    const padding = 1;
    const minX = Math.max(0, bounds.minX - padding);
    const maxX = Math.min(width - 1, bounds.maxX + padding);
    const minY = Math.max(0, bounds.minY - padding);
    const maxY = Math.min(height - 1, bounds.maxY + padding);
    const cols = maxX - minX + 1;
    const rows = maxY - minY + 1;

    const cellH = Math.min(this.cssW / (cols * this.glyphRatio), this.cssH / rows);
    const cellW = cellH * this.glyphRatio;
    const fontPx = cellH * 0.92;
    const originX = (this.cssW - cols * cellW) / 2;
    const originY = (this.cssH - rows * cellH) / 2;

    this.setFont(fontPx);
    for (let row = minY; row <= maxY; ++row) {
      const y = originY + (row - minY) * cellH + cellH / 2;
      for (let col = minX; col <= maxX; ++col) {
        const offset = pointer + (row * width + col) * 8;
        const ch = memory[offset];
        const fg = (memory[offset + 1] << 16) | (memory[offset + 2] << 8) | memory[offset + 3];
        const bg = (memory[offset + 4] << 16) | (memory[offset + 5] << 8) | memory[offset + 6];
        const x = originX + (col - minX) * cellW;

        if (bg !== 0) {
          ctx.fillStyle = this.color(bg);
          ctx.fillRect(x, y - cellH / 2, cellW + 0.5, cellH + 0.5);
        }
        if (ch !== 32) {
          ctx.fillStyle = this.color(fg);
          ctx.fillText(String.fromCharCode(ch), x, y);
        }
      }
    }
  }
};

/* -------------------------------------------------------------- most do C++ */
const GameBridge = {
  keyQueue: [],
  held: new Set(),
  started: false,
  ended: false,
  lastRepeat: Object.create(null),

  renderFrame(memory, pointer, width, height) {
    Screen.renderFrame(memory, pointer, width, height);
  },

  audio: Audio,

  push(code) {
    if (this.keyQueue.length >= 24) return;
    this.keyQueue.push(code);
  },

  arrowCodes: {
    ArrowUp: 72,
    ArrowDown: 80,
    ArrowLeft: 75,
    ArrowRight: 77
  },

  movementCodes: new Set([87, 65, 83, 68, 119, 97, 115, 100]),

  onKeyDown(event) {
    if (!this.started) return;

    const key = event.key;
    let code = null;
    let isArrow = false;

    if (key in this.arrowCodes) {
      code = this.arrowCodes[key];
      isArrow = true;
    } else if (key === 'Enter') {
      code = 13;
    } else if (key === 'Escape') {
      code = 27;
    } else if (key === 'Tab') {
      code = 9;
    } else if (key === ' ') {
      code = 32;
    } else if (key.length === 1) {
      code = key.charCodeAt(0);
    }

    if (code === null) return;

    // Tab musime odchytit, aby se nepresunoval fokus mimo herni obrazovku.
    if (isArrow || key === ' ' || key === 'Enter' || key === 'Tab') event.preventDefault();

    if (key === ' ') this.held.add(32);

    const lowerKey = key.length === 1 ? key.toLowerCase() : '';
    const isMovement = lowerKey === 'w' || lowerKey === 'a' || lowerKey === 's' || lowerKey === 'd';

    // Auto-repeat: omezit, aby se fronta nezahlcovala (hra stejne ma cooldowny).
    if (event.repeat) {
      const now = performance.now();
      const repeatGap = isArrow ? 160 : 70;
      if (now - (this.lastRepeat[key] || 0) < repeatGap) return;
      this.lastRepeat[key] = now;
      // Drzeni mezerniku slouzi k blokovani, do fronty ho neposilame.
      if (key === ' ') return;
    }

    // Novy smer pohybu ma prednost: zahodit jeste nezpracovane kroky.
    if (isMovement) {
      this.keyQueue = this.keyQueue.filter((queued) => !this.movementCodes.has(queued));
    }

    if (isArrow) {
      this.push(224); // Windows konzole posila sipky jako 224 + kod
      this.push(code);
    } else {
      this.push(code);
    }
  },

  onKeyUp(event) {
    if (event.key === ' ') this.held.delete(32);
  },

  isTouchDevice() {
    if (new URLSearchParams(window.location.search).has('touch')) return true;
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const narrow = window.innerWidth <= 1100;
    return coarse || ((navigator.maxTouchPoints || 0) > 0 && narrow);
  },

  touchBinding(action) {
    const bindings = {
      'w': { key: 'w', repeat: 170 },
      'a': { key: 'a', repeat: 170 },
      's': { key: 's', repeat: 170 },
      'd': { key: 'd', repeat: 170 },
      'attack-up':    { key: 'ArrowUp', repeat: 300 },
      'attack-down':  { key: 'ArrowDown', repeat: 300 },
      'attack-left':  { key: 'ArrowLeft', repeat: 300 },
      'attack-right': { key: 'ArrowRight', repeat: 300 },
      'block':     { key: ' ' },
      'enter':     { key: 'Enter' },
      'inventory': { key: 'i' },
      'pause': { key: 'Tab' }, 'r': { key: 'r' }, 'q': { key: 'q' }
    };
    return bindings[action] || null;
  },

  touchPress(binding, isRepeat) {
    if (!binding) return;
    this.onKeyDown({ key: binding.key, repeat: !!isRepeat, preventDefault() {} });
  },

  touchRelease(binding) {
    if (!binding) return;
    this.onKeyUp({ key: binding.key, preventDefault() {} });
  },

  cameraToOpening() {
    if (!Screen.touchMode) return;
    Screen.openingActive = true;
    Screen.camAnimating = true;
    Screen.camMode = 'crate';
    Screen.lastCameraTime = performance.now();
    Screen.startCameraLoop();
  },

  cameraOpeningEnd() {
    if (!Screen.touchMode) return;
    Screen.openingActive = false;
  },

  initTouchControls() {
    if (this.isTouchDevice()) document.body.classList.add('touch-mode');

    document.querySelectorAll('#touchControls [data-touch]').forEach((button) => {
      const binding = this.touchBinding(button.dataset.touch);
      if (!binding) return;
      let repeatTimer = null;

      const start = (event) => {
        event.preventDefault();
        if (button.dataset.pressed === '1') return;
        button.dataset.pressed = '1';
        button.classList.add('pressed');
        if (event.pointerId !== undefined) {
          try { button.setPointerCapture(event.pointerId); } catch (error) {}
        }
        this.touchPress(binding, false);
        if (binding.repeat) {
          repeatTimer = window.setInterval(() => this.touchPress(binding, true), binding.repeat);
        }
      };

      const end = (event) => {
        event.preventDefault();
        if (button.dataset.pressed !== '1') return;
        delete button.dataset.pressed;
        button.classList.remove('pressed');
        if (repeatTimer !== null) {
          window.clearInterval(repeatTimer);
          repeatTimer = null;
        }
        this.touchRelease(binding);
      };

      button.addEventListener('pointerdown', start, { passive: false });
      button.addEventListener('pointerup', end);
      button.addEventListener('pointercancel', end);
      button.addEventListener('lostpointercapture', end);
      button.addEventListener('contextmenu', (event) => event.preventDefault());
      button.addEventListener('click', (event) => event.preventDefault());
    });
  },

  showEndScreen() {
    if (this.ended) return;
    this.ended = true;
    document.body.classList.remove('game-started');
    Audio.pauseAll();

    const overlay = document.getElementById('overlay');
    if (!overlay) return;
    overlay.classList.remove('hidden');
    overlay.innerHTML =
      '<div class="panel">' +
      '<div class="frame">' +
      '<div class="logo">VOKova jeskyně</div>' +
      '<p class="tagline">Hra byla ukoncena.</p>' +
      '<button id="reloadBtn" type="button">Hrát znovu</button>' +
      '<p class="status">Rozehrana pozice zustava ulozena v tomto prohlizeci.</p>' +
      '</div>' +
      '</div>';
    const reload = document.getElementById('reloadBtn');
    if (reload) reload.addEventListener('click', () => location.reload());
  },

  init() {
    if (this.isTouchDevice()) document.body.classList.add('touch-mode');
    Screen.init();
    this.initTouchControls();

    window.addEventListener('keydown', (event) => this.onKeyDown(event), { passive: false });
    window.addEventListener('keyup', (event) => this.onKeyUp(event));
    window.addEventListener('blur', () => this.held.clear());
    window.addEventListener('contextmenu', (event) => event.preventDefault());

    const overlay = document.getElementById('overlay');
    const startButton = document.getElementById('startBtn');
    const status = document.getElementById('status');

    Module.onRuntimeInitialized = () => {
      startButton.disabled = false;
      startButton.textContent = 'Spustit hru';
      if (status) status.textContent = 'Pripraveno';
    };

    Module.setStatus = (text) => {
      if (status && text) status.textContent = text;
    };

    Module.onExit = () => this.showEndScreen();

    startButton.addEventListener('click', () => {
      Audio.init();
      Audio.resume();
      this.started = true;
      document.body.classList.add('game-started');
      overlay.classList.add('hidden');
      document.getElementById('screen').focus();
    });

    const fsButton = document.getElementById('fsBtn');
    fsButton.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.();
      }
      fsButton.blur();
    });

    const muteButton = document.getElementById('muteBtn');
    muteButton.addEventListener('click', () => {
      Audio.init();
      Audio.setMuted(!Audio.muted);
      muteButton.textContent = Audio.muted ? '[TICHO]' : '[ZVUK]';
      muteButton.blur();
    });
  }
};

window.GameBridge = GameBridge;

/* Module musi existovat jeste pred nactenim projekt.js */
var Module = {
  onRuntimeInitialized: null,
  setStatus: null,
  onExit: null
};

// Skript je vlozeny na konci <body>, takze vsechny elementy uz existuji.
GameBridge.init();

