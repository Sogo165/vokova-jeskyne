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
    return 'audio/' + name + '.mp3';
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

  init() {
    this.canvas = document.getElementById('screen');
    // alpha:false zapina v Chromiu subpixelovy antialiasing textu,
    // ktery dela barevne (modre/cervene) okraje. Prislusna alpha:true
    // kombinace s CSS cernym pozadim vypada stejne, ale bez barevnych duh.
    this.ctx = this.canvas.getContext('2d', { alpha: true });

    const fontSize = 16;
    const font = fontSize + 'px "Cascadia Mono", "Consolas", "DejaVu Sans Mono", monospace';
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

    // Auto-repeat: omezit, aby se fronta nezahlcovala (hra stejne ma cooldowny).
    if (event.repeat) {
      const now = performance.now();
      if (now - (this.lastRepeat[key] || 0) < 70) return;
      this.lastRepeat[key] = now;
      // Drzeni mezerniku slouzi k blokovani, do fronty ho neposilame.
      if (key === ' ') return;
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
      'pause':     { key: 'Tab' }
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
      '<p class="tagline">Hra byla ukončena.</p>' +
      '<button id="reloadBtn" type="button">Hrát znovu</button>' +
      '<p class="status">Rozehraná pozice zůstává uložená v tomto prohlížeči.</p>' +
      '</div>' +
      '</div>';
    const reload = document.getElementById('reloadBtn');
    if (reload) reload.addEventListener('click', () => location.reload());
  },

  init() {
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
      if (status) status.textContent = 'Připraveno';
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
      muteButton.textContent = Audio.muted ? '🔇' : '🔊';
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

