(() => {
  'use strict';

  // ------------------------------------------------------------------
  // Settings — tweak freely. Distances are in "units": 1 unit = one dish width.
  // ------------------------------------------------------------------
  const CONFIG = {
    DISH_COUNT: 32,          // dishes/s1.png … s32.png
    STACK_TO_WIN: 10,        // dishes on Maximo's head to get Merry Christmas + confetti
    LIVES: 5,                // dishes that may go splat before game over

    MOVE_SPEED: 9,           // top walking speed (units/s)
    MOVE_ACCEL: 60,          // how quickly Maximo speeds up
    STOP_FRICTION: 12,       // how abruptly he stops (higher = more wobble when stopping)

    FALL_SPEED: 3.0,         // starting fall speed (units/s)
    FALL_SPEED_PER_DISH: 0.18,
    TWO_AT_ONCE_FROM: 5,     // from this stack height, two dishes can be falling at once
    SPAWN_GAP: 1.4,          // seconds between drops at the start
    MIN_SPAWN_GAP: 0.75,
    CATCH_WIDTH: 0.6,        // how far off-centre a catch may be
    COAL_CHANCE: 0.15,       // chance a drop is coal (once the stack has 2+ dishes)

    WOBBLE_SPRING: 60,       // how strongly the stack straightens itself
    WOBBLE_DAMPING: 8,       // lower = wobbles longer
    WOBBLE_INERTIA: 0.09,    // how much the stack lags behind Maximo's moves
    TOPPLE_LEAN: 0.45,       // lean (units) at which a dish slides off
  };

  const N = CONFIG.DISH_COUNT;
  const GOAL = CONFIG.STACK_TO_WIN;
  const MAXIMO_SIZE = 1.9;   // sprite size in units
  const HEAD_TOP = 1.35;     // ground → top of Maximo's head
  const LAYER = 0.42;        // vertical spacing between stacked dishes
  const DISH = 1;            // dish draw size

  const KEYS_LEFT = ['ArrowLeft', 'KeyA'];
  const KEYS_RIGHT = ['ArrowRight', 'KeyD'];
  const CATCH_WORDS = ['Nice!', 'Yum!', 'Got it!', 'Wheee!', 'Steady…', 'Ooh!'];
  const SPARK_COLORS = ['#f5c542', '#ffffff', '#d7263d', '#7ee081', '#ffd6e0'];
  const SPLAT_COLORS = ['#a0522d', '#d2691e', '#f4a460', '#8b4513', '#e9c46a'];
  const CONFETTI_COLORS = ['#d7263d', '#f5c542', '#2e8b57', '#ffffff', '#4fc3f7', '#ff8fab', '#b388ff'];

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const range = (n) => Array.from({ length: n }, (_, i) => i);
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeOutBack = (t) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  };
  const dishSrc = (i) => `dishes/s${i + 1}.png`;

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Could not load ${src}`));
      img.src = src;
    });
  }

  function prerender(img, size = 160) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const s = Math.min(size / img.width, size / img.height);
    const w = img.width * s, h = img.height * s;
    g.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    return c;
  }

  // ------------------------------------------------------------------
  // Assets
  // ------------------------------------------------------------------
  const assets = { walk: [], idle: [], jump: [], wiggle: [], dishes: [] };

  async function loadAssets(onProgress) {
    const jobs = [
      ...range(6).map((i) => ['walk', i, `frames/spud/walk_${i}.png`]),
      ...range(6).map((i) => ['idle', i, `frames/spud/idle_${i}.png`]),
      ...range(5).map((i) => ['jump', i, `frames/spud/jump_${i}.png`]),
      ...range(4).map((i) => ['wiggle', i, `frames/spud_back/wiggle_${i}.png`]),
      ...range(N).map((i) => ['dishes', i, dishSrc(i)]),
    ];
    let done = 0;
    await Promise.all(
      jobs.map(async ([key, i, src]) => {
        const img = await loadImage(src);
        assets[key][i] = key === 'dishes' ? prerender(img) : img;
        onProgress(++done / jobs.length);
      })
    );
  }

  // ------------------------------------------------------------------
  // DOM
  // ------------------------------------------------------------------
  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  const stage = $('stage');
  const ui = {
    start: $('overlay-start'),
    pause: $('overlay-pause'),
    over: $('overlay-over'),
    overMsg: $('over-msg'),
    loading: $('loading'),
    startBtn: $('start-btn'),
    count: $('count'),
    barFill: $('bar-fill'),
    lives: $('lives'),
    win: $('win'),
    winSub: $('win-sub'),
  };
  $('goal-text').textContent = GOAL;
  ui.winSub.textContent = `Maximo balanced ${GOAL} dishes!`;

  // ------------------------------------------------------------------
  // Layout: S = pixels per unit; WW/WH = world size in units; G = ground line
  // ------------------------------------------------------------------
  let W = 0, H = 0, S = 50, dpr = 1, WW = 10, WH = 12, G = 11;
  let bgCanvas = null;

  // ------------------------------------------------------------------
  // Game state
  // ------------------------------------------------------------------
  let state = 'loading'; // loading | ready | playing | paused | over | feasted | won
  let mx = 5, mvx = 0, prevMvx = 0, facing = 1;
  let stack = [];    // { dish, off, vel, rest, born } — off = lean relative to the dish below
  let falling = [];  // { kind: 'dish' | 'coal', dish, x, y, vy, rot, vr, shape }
  let debris = [];   // things knocked off the stack, tumbling to the ground
  let splats = [];
  let particles = [];
  let floaters = [];
  let lives = CONFIG.LIVES;
  let spawnTimer = 0;
  let best = 0;
  let reaction = { frames: null, until: 0 };
  let winDishes = [];
  const held = { left: false, right: false };
  let pointerX = null;

  function reset() {
    resize();
    mx = WW / 2;
    mvx = prevMvx = 0;
    facing = 1;
    stack = [];
    falling = [];
    debris = [];
    splats = [];
    particles = [];
    floaters = [];
    lives = CONFIG.LIVES;
    spawnTimer = 0.8;
    best = 0;
    reaction = { frames: null, until: 0 };
    winDishes = [];
    pointerX = null;
    held.left = held.right = false;
    updateHud();
  }

  function updateHud() {
    ui.count.textContent = `${stack.length} / ${GOAL}`;
    ui.barFill.style.width = `${(Math.min(stack.length, GOAL) / GOAL) * 100}%`;
    ui.lives.innerHTML = range(CONFIG.LIVES)
      .map((i) => `<span class="${i < lives ? '' : 'lost'}">❤️</span>`)
      .join('');
  }

  function showOverlay(name) {
    for (const key of ['start', 'pause', 'over']) ui[key].classList.toggle('hidden', key !== name);
  }

  function shake() {
    stage.classList.remove('shake');
    void stage.offsetWidth;
    stage.classList.add('shake');
  }

  function react(frames, ms, now) {
    reaction = { frames, until: now + ms };
  }

  // ------------------------------------------------------------------
  // Flow
  // ------------------------------------------------------------------
  function toReady() {
    ui.win.classList.add('hidden');
    stopConfetti();
    reset();
    state = 'ready';
    showOverlay('start');
  }

  function startGame() {
    if (state !== 'ready') return;
    state = 'playing';
    showOverlay(null);
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      showOverlay('pause');
    } else if (state === 'paused') {
      state = 'playing';
      showOverlay(null);
    }
  }

  function gameOver() {
    state = 'over';
    ui.overMsg.innerHTML = `Too many dishes went splat.<br>Tallest tower: <b>${best} / ${GOAL}</b> dishes.`;
    setTimeout(() => showOverlay('over'), 700);
  }

  function towerComplete(now) {
    state = 'feasted';
    winDishes = stack.map((s) => s.dish);
    for (const f of falling) poof(f.x, f.y, 10);
    falling = [];
    floaters.push({ x: mx, y: stackTopY() - 0.6, text: 'TA-DA!', life: 0, max: 1.2, big: true });
    burst(mx, stackTopY(), 30, SPARK_COLORS);
    setTimeout(showWin, 1300);
  }

  // ------------------------------------------------------------------
  // Stack geometry
  // ------------------------------------------------------------------
  const headTopY = () => G - HEAD_TOP;
  const layerY = (i) => headTopY() - 0.25 - i * LAYER;

  function stackPositions() {
    const out = [];
    let x = mx;
    for (let i = 0; i < stack.length; i++) {
      const s = stack[i];
      x += s.off;
      out.push({ x, y: layerY(i), rot: s.off * 0.8 + s.vel * 0.03 });
    }
    return out;
  }

  function stackTopX() {
    let x = mx;
    for (const s of stack) x += s.off;
    return x;
  }

  function stackTopY() {
    return stack.length ? layerY(stack.length - 1) - 0.2 : headTopY();
  }

  // ------------------------------------------------------------------
  // Simulation
  // ------------------------------------------------------------------
  function pickDish() {
    const used = new Set([...stack.map((s) => s.dish), ...falling.map((f) => f.dish)]);
    const free = range(N).filter((i) => !used.has(i));
    return pick(free.length ? free : range(N));
  }

  function spawn(gap) {
    const isCoal = stack.length >= 2 && Math.random() < CONFIG.COAL_CHANCE;
    const vy = CONFIG.FALL_SPEED + stack.length * CONFIG.FALL_SPEED_PER_DISH;
    // Keep every dish catchable: if another dish is still falling, the new one must land
    // within walking distance of it (Maximo needs time to get there without a wild stop).
    const prev = falling.filter((f) => f.kind === 'dish').sort((a, b) => a.y - b.y)[0];
    let x = rand(0.8, WW - 0.8);
    if (prev && !isCoal) {
      const reach = Math.max(1.5, CONFIG.MOVE_SPEED * 0.5 * gap);
      x = clamp(prev.x + rand(-reach, reach), 0.8, WW - 0.8);
    }
    falling.push({
      kind: isCoal ? 'coal' : 'dish',
      dish: isCoal ? -1 : pickDish(),
      x, y: -0.7,
      vy: isCoal ? vy * 1.15 : vy,
      rot: rand(-0.5, 0.5),
      vr: rand(-1.5, 1.5),
      shape: isCoal ? range(8).map(() => rand(0.75, 1.15)) : null,
    });
  }

  function updateMovement(dt, allowInput) {
    let desired = 0;
    if (allowInput) {
      if (pointerX !== null) {
        const d = pointerX - mx;
        desired = Math.abs(d) < 0.05 ? 0 : clamp(d * 8, -CONFIG.MOVE_SPEED, CONFIG.MOVE_SPEED);
      } else {
        desired = ((held.right ? 1 : 0) - (held.left ? 1 : 0)) * CONFIG.MOVE_SPEED;
      }
    }
    const speedingUp = Math.abs(desired) > Math.abs(mvx) || Math.sign(desired) !== Math.sign(mvx);
    if (desired !== 0 && speedingUp) {
      const step = CONFIG.MOVE_ACCEL * dt;
      mvx += clamp(desired - mvx, -step, step);
    } else {
      mvx = desired + (mvx - desired) * Math.exp(-CONFIG.STOP_FRICTION * dt);
    }

    mx += mvx * dt;
    if (mx < 0.6 || mx > WW - 0.6) {
      mx = clamp(mx, 0.6, WW - 0.6);
      mvx = 0; // bonk into the edge → the stack lurches
    }
    if (Math.abs(mvx) > 0.4) facing = Math.sign(mvx);

    const baseAcc = dt > 0 ? (mvx - prevMvx) / dt : 0;
    prevMvx = mvx;
    return baseAcc;
  }

  function updateStack(dt, baseAcc, allowTopple, now) {
    const n = stack.length;
    const k = CONFIG.WOBBLE_SPRING / (1 + 0.08 * n);
    for (let i = 0; i < n; i++) {
      const s = stack[i];
      const heavier = 1.2 * (n - 1 - i); // more dishes above → floppier
      const acc =
        -(k - heavier) * (s.off - s.rest) -
        CONFIG.WOBBLE_DAMPING * s.vel -
        CONFIG.WOBBLE_INERTIA * baseAcc * (1 + 0.1 * i);
      s.vel += acc * dt;
      s.off += s.vel * dt;
      s.rest *= Math.exp(-0.5 * dt); // slowly settles straight again
    }
    if (!allowTopple) return;
    for (let i = 0; i < stack.length; i++) {
      if (Math.abs(stack[i].off) > CONFIG.TOPPLE_LEAN) {
        topple(i, now);
        break;
      }
    }
  }

  function topple(from, now, word = 'Whoops!') {
    if (from >= stack.length) return;
    const pos = stackPositions();
    const lean = Math.sign(stack[from].off) || (Math.random() < 0.5 ? -1 : 1);
    const lost = stack.splice(from);
    lost.forEach((s, j) => {
      const p = pos[from + j];
      debris.push({
        kind: 'dish', dish: s.dish, x: p.x, y: p.y, rot: p.rot,
        vx: mvx * 0.4 + lean * rand(1.5, 3.5) + lean * j * 0.4,
        vy: -rand(1.5, 4),
        vr: lean * rand(3, 8),
      });
    });
    floaters.push({ x: pos[from].x, y: pos[from].y - 0.5, text: word, life: 0, max: 1, big: true });
    shake();
    react(assets.wiggle, 800, now);
    updateHud();
  }

  function catchItem(f, topX, now) {
    if (f.kind === 'coal') {
      poof(f.x, f.y, 14);
      if (stack.length) topple(Math.max(0, stack.length - 2), now, 'Coal?!');
      else {
        floaters.push({ x: f.x, y: f.y - 0.4, text: 'Bonk!', life: 0, max: 0.9 });
        react(assets.wiggle, 600, now);
      }
      return;
    }
    const off = f.x - topX;
    stack.push({
      dish: f.dish,
      off,
      vel: mvx * 0.05,
      rest: clamp(off * 0.3, -0.12, 0.12), // off-centre catches leave the tower a bit crooked for a while
      born: now,
    });
    best = Math.max(best, stack.length);
    burst(f.x, f.y, 12, SPARK_COLORS);
    floaters.push({ x: f.x, y: f.y - 0.5, text: pick(CATCH_WORDS), life: 0, max: 0.8 });
    updateHud();
  }

  function splat(item, now, costsLife) {
    splats.push({ dish: item.dish, x: item.x, life: 0, max: 1.6 });
    burst(item.x, G - 0.1, 16, SPLAT_COLORS, true);
    if (!costsLife) return;
    lives--;
    floaters.push({ x: item.x, y: G - 0.8, text: 'SPLAT!', life: 0, max: 1, big: true });
    shake();
    react(assets.wiggle, 700, now);
    updateHud();
    if (lives <= 0) gameOver();
  }

  function burst(x, y, count, colors, splashy = false) {
    for (let i = 0; i < count; i++) {
      const a = splashy ? rand(-Math.PI * 0.95, -Math.PI * 0.05) : rand(0, Math.PI * 2);
      const v = rand(1.5, splashy ? 5 : 4.5);
      particles.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (splashy ? 1 : 1.2),
        life: 0, max: rand(0.45, 0.9), size: rand(0.04, 0.09), color: pick(colors), round: splashy,
      });
    }
  }

  function poof(x, y, count) {
    burst(x, y, count, ['#444', '#666', '#888', '#bbb']);
  }

  function update(dt, now) {
    const playing = state === 'playing';
    const baseAcc = updateMovement(dt, playing);
    updateStack(dt, baseAcc, playing, now);

    if (playing) {
      spawnTimer -= dt;
      const maxInAir = stack.length >= CONFIG.TWO_AT_ONCE_FROM ? 2 : 1;
      if (spawnTimer <= 0 && falling.length < maxInAir) {
        const gap = Math.max(CONFIG.MIN_SPAWN_GAP, CONFIG.SPAWN_GAP - stack.length * 0.07);
        spawn(gap);
        spawnTimer = gap;
      }
    }

    for (let i = falling.length - 1; i >= 0; i--) {
      const f = falling[i];
      const prevBottom = f.y + 0.3;
      f.y += f.vy * dt;
      f.rot += f.vr * dt;
      const bottom = f.y + 0.3;
      const surface = stackTopY();
      const topX = stackTopX();
      if (playing && prevBottom < surface && bottom >= surface && Math.abs(f.x - topX) < CONFIG.CATCH_WIDTH) {
        falling.splice(i, 1);
        catchItem(f, topX, now);
        if (stack.length >= GOAL && state === 'playing') {
          towerComplete(now); // clears `falling`, so stop iterating it
          break;
        }
        continue;
      }
      if (bottom >= G) {
        falling.splice(i, 1);
        if (f.kind === 'coal') poof(f.x, G - 0.1, 10);
        else if (state === 'playing') splat(f, now, true);
      }
    }
  }

  function updateEffects(dt) {
    for (let i = debris.length - 1; i >= 0; i--) {
      const d = debris[i];
      d.vy += 14 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.rot += d.vr * dt;
      if (d.y + 0.3 >= G) {
        debris.splice(i, 1);
        splat(d, 0, false);
      }
    }
    for (const p of particles) {
      p.life += dt;
      p.vy += 9 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    particles = particles.filter((p) => p.life < p.max);
    for (const f of floaters) { f.life += dt; f.y -= 0.8 * dt; }
    floaters = floaters.filter((f) => f.life < f.max);
    for (const s of splats) s.life += dt;
    splats = splats.filter((s) => s.life < s.max);
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const hudH = $('hud').offsetHeight;
    const hintH = $('hint').offsetHeight;
    const availW = window.innerWidth - 32;
    const availH = window.innerHeight - hudH - hintH - 56;
    if (window.innerHeight > window.innerWidth * 1.1) {
      W = availW;
      H = Math.min(availH, W * 1.8);
    } else {
      H = Math.min(availH, 820);
      W = Math.min(availW, H * 1.3);
    }
    W = Math.floor(W);
    H = Math.floor(H);
    S = clamp(Math.min(W / 9, H / 11.5), 26, 80);
    WW = W / S;
    WH = H / S;
    G = WH - 0.85;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    mx = clamp(mx, 0.6, WW - 0.6);
    buildBackground();
    sizeFx();
    sizeSnow();
  }

  function buildBackground() {
    bgCanvas = document.createElement('canvas');
    bgCanvas.width = W * dpr;
    bgCanvas.height = H * dpr;
    const g = bgCanvas.getContext('2d');
    g.scale(dpr, dpr);
    const gy = G * S;

    const sky = g.createLinearGradient(0, 0, 0, gy);
    sky.addColorStop(0, '#0b1631');
    sky.addColorStop(1, '#2a4a7a');
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);

    g.fillStyle = '#fff';
    for (let i = 0; i < 60; i++) {
      g.globalAlpha = rand(0.3, 0.9);
      g.beginPath();
      g.arc(rand(0, W), rand(0, gy * 0.65), rand(0.5, 1.6), 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;

    const moonX = W * 0.82, moonY = H * 0.14, moonR = S * 0.6;
    const glow = g.createRadialGradient(moonX, moonY, moonR * 0.5, moonX, moonY, moonR * 3);
    glow.addColorStop(0, 'rgba(255,246,216,0.35)');
    glow.addColorStop(1, 'rgba(255,246,216,0)');
    g.fillStyle = glow;
    g.fillRect(moonX - moonR * 3, moonY - moonR * 3, moonR * 6, moonR * 6);
    g.fillStyle = '#fff6d8';
    g.beginPath();
    g.arc(moonX, moonY, moonR, 0, Math.PI * 2);
    g.fill();

    // far snowy hills with little pine trees
    const hill = (base, amp, freq, phase, color) => {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, H);
      for (let x = 0; x <= W; x += 8) g.lineTo(x, base - Math.sin(x / (S * freq) + phase) * amp * S);
      g.lineTo(W, H);
      g.fill();
    };
    hill(gy - S * 1.6, 0.5, 2.2, 1, '#3b5c8c');
    for (let i = 0; i < 9; i++) {
      const tx = rand(0, W), ty = gy - S * rand(1.1, 1.9), th = S * rand(0.5, 0.9);
      g.fillStyle = '#1d3b2a';
      g.beginPath();
      g.moveTo(tx, ty - th);
      g.lineTo(tx - th * 0.35, ty);
      g.lineTo(tx + th * 0.35, ty);
      g.fill();
    }
    hill(gy - S * 0.7, 0.3, 1.5, 3, '#c9d8ee');

    const snow = g.createLinearGradient(0, gy, 0, H);
    snow.addColorStop(0, '#f4f8ff');
    snow.addColorStop(1, '#cddcf0');
    g.fillStyle = snow;
    g.beginPath();
    g.moveTo(0, H);
    for (let x = 0; x <= W; x += 8) g.lineTo(x, gy + Math.sin(x / (S * 0.9)) * S * 0.05);
    g.lineTo(W, H);
    g.fill();
  }

  function drawShadow(x, y, w, alpha = 0.25) {
    ctx.fillStyle = `rgba(20,30,60,${alpha})`;
    ctx.beginPath();
    ctx.ellipse(x * S, y * S, (w / 2) * S, (w / 7) * S, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawDish(dish, x, y, rot, scale = 1) {
    const size = DISH * S * scale;
    ctx.save();
    ctx.translate(x * S, y * S);
    ctx.rotate(rot);
    ctx.drawImage(assets.dishes[dish], -size / 2, -size / 2, size, size);
    ctx.restore();
  }

  function drawCoal(f) {
    ctx.save();
    ctx.translate(f.x * S, f.y * S);
    ctx.rotate(f.rot);
    const r = 0.32 * S;
    ctx.beginPath();
    f.shape.forEach((m, i) => {
      const a = (i / f.shape.length) * Math.PI * 2;
      ctx.lineTo(Math.cos(a) * r * m, Math.sin(a) * r * m);
    });
    ctx.closePath();
    ctx.fillStyle = '#222';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#555';
    ctx.stroke();
    // grumpy little face
    ctx.fillStyle = '#ff5a5a';
    ctx.fillRect(-r * 0.4, -r * 0.15, r * 0.18, r * 0.18);
    ctx.fillRect(r * 0.22, -r * 0.15, r * 0.18, r * 0.18);
    ctx.strokeStyle = '#ff5a5a';
    ctx.beginPath();
    ctx.moveTo(-r * 0.5, -r * 0.35);
    ctx.lineTo(-r * 0.15, -r * 0.2);
    ctx.moveTo(r * 0.5, -r * 0.35);
    ctx.lineTo(r * 0.15, -r * 0.2);
    ctx.stroke();
    ctx.restore();
  }

  function drawMaximo(now) {
    let frames = Math.abs(mvx) > 0.5 ? assets.walk : assets.idle;
    let speed = Math.abs(mvx) > 0.5 ? 85 : 160;
    if (reaction.frames && now < reaction.until) { frames = reaction.frames; speed = 110; }
    if (state === 'over') { frames = assets.wiggle; speed = 140; }
    const img = frames[Math.floor(now / speed) % frames.length];
    const size = MAXIMO_SIZE * S;
    drawShadow(mx, G + 0.05, 0.9, 0.3);
    ctx.save();
    ctx.translate(mx * S, (G - (MAXIMO_SIZE * 44) / 48 + MAXIMO_SIZE / 2) * S);
    if (facing < 0) ctx.scale(-1, 1);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, -size / 2, -size / 2, size, size);
    ctx.restore();
    ctx.imageSmoothingEnabled = true;
  }

  function drawStack(now) {
    const pos = stackPositions();
    pos.forEach((p, i) => {
      const grow = easeOutBack(clamp((now - stack[i].born) / 250, 0, 1));
      drawDish(stack[i].dish, p.x, p.y, p.rot, grow);
    });
  }

  function drawStar(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const rr = i % 2 ? r * 0.35 : r;
      const a = (i * Math.PI) / 4;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
    ctx.fill();
  }

  function drawEffects() {
    for (const p of particles) {
      ctx.globalAlpha = 1 - p.life / p.max;
      if (p.round) {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, p.size * S, 0, Math.PI * 2);
        ctx.fill();
      } else {
        drawStar(p.x * S, p.y * S, p.size * S * 1.6, p.color);
      }
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const f of floaters) {
      ctx.globalAlpha = 1 - f.life / f.max;
      ctx.font = `700 ${Math.round(S * (f.big ? 0.6 : 0.42))}px Fredoka, system-ui, sans-serif`;
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#8b1e2b';
      ctx.strokeText(f.text, f.x * S, f.y * S);
      ctx.fillStyle = '#fff6c9';
      ctx.fillText(f.text, f.x * S, f.y * S);
    }
    ctx.globalAlpha = 1;
  }

  function drawSplats() {
    for (const s of splats) {
      const a = 1 - s.life / s.max;
      ctx.globalAlpha = a;
      ctx.fillStyle = '#b5652b';
      ctx.beginPath();
      ctx.ellipse(s.x * S, (G + 0.02) * S, 0.7 * S, 0.12 * S, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(s.x * S, (G - 0.05) * S);
      ctx.scale(1.35, 0.3);
      const size = DISH * S;
      ctx.drawImage(assets.dishes[s.dish], -size / 2, -size / 2, size, size);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  function render(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (bgCanvas) ctx.drawImage(bgCanvas, 0, 0, W, H);
    if (state === 'loading') return;

    // ground shadows tell you where things will land
    for (const f of falling) drawShadow(f.x, G + 0.05, 0.7, clamp(0.08 + 0.3 * (f.y / G), 0.08, 0.38));
    drawSplats();
    drawMaximo(now);
    drawStack(now);
    for (const f of falling) {
      if (f.kind === 'coal') drawCoal(f);
      else drawDish(f.dish, f.x, f.y, f.rot);
    }
    for (const d of debris) drawDish(d.dish, d.x, d.y, d.rot);
    drawEffects();
  }

  function drawSpriteCanvas(el, frames, speed, now) {
    if (!frames.length) return;
    const g = el.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, el.width, el.height);
    g.drawImage(frames[Math.floor(now / speed) % frames.length], 0, 0, el.width, el.height);
  }

  // ------------------------------------------------------------------
  // Background snow
  // ------------------------------------------------------------------
  const snowCanvas = $('snow');
  const snowCtx = snowCanvas.getContext('2d');
  let flakes = [];

  function sizeSnow() {
    snowCanvas.width = window.innerWidth * dpr;
    snowCanvas.height = window.innerHeight * dpr;
    if (!flakes.length) {
      flakes = range(110).map(() => ({
        x: rand(0, window.innerWidth), y: rand(0, window.innerHeight),
        r: rand(1, 3.2), s: rand(18, 55), phase: rand(0, 6.28), a: rand(0.35, 0.9),
      }));
    }
  }

  function drawSnow(dt, now) {
    const w = window.innerWidth, h = window.innerHeight;
    snowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    snowCtx.clearRect(0, 0, w, h);
    snowCtx.fillStyle = '#fff';
    for (const f of flakes) {
      f.y += f.s * dt;
      f.x += Math.sin(now / 1400 + f.phase) * 12 * dt;
      if (f.y > h + 5) { f.y = -5; f.x = rand(0, w); }
      snowCtx.globalAlpha = f.a;
      snowCtx.beginPath();
      snowCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      snowCtx.fill();
    }
    snowCtx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------
  // Win screen: dish wreath + confetti
  // ------------------------------------------------------------------
  const wreathCanvas = $('wreath');
  const wreathCtx = wreathCanvas.getContext('2d');
  const confCanvas = $('confetti');
  const confCtx = confCanvas.getContext('2d');
  const winMaximo = $('win-maximo');
  let confetti = [];
  let winStart = 0;
  let confettiOn = false;
  let rainCarry = 0;

  function sizeFx() {
    for (const c of [wreathCanvas, confCanvas]) {
      c.width = window.innerWidth * dpr;
      c.height = window.innerHeight * dpr;
    }
  }

  function showWin() {
    state = 'won';
    ui.win.classList.remove('hidden');
    sizeFx();
    winStart = performance.now();
    confettiOn = true;
    confetti = [];
    const w = window.innerWidth, h = window.innerHeight;
    confettiBurst(0, h, 160, -Math.PI / 3);
    confettiBurst(w, h, 160, (-2 * Math.PI) / 3);
    setTimeout(() => {
      if (state !== 'won') return;
      confettiBurst(w * 0.25, h, 90, -Math.PI / 2.4);
      confettiBurst(w * 0.75, h, 90, -Math.PI / 1.7);
    }, 700);
  }

  function stopConfetti() {
    confettiOn = false;
    confetti = [];
  }

  function confettiBurst(x, y, count, angle) {
    const power = Math.max(window.innerHeight, 500);
    for (let i = 0; i < count; i++) {
      const a = angle + rand(-0.35, 0.35);
      const v = rand(0.9, 1.6) * power;
      confetti.push(makeConfetto(x, y, Math.cos(a) * v, Math.sin(a) * v));
    }
  }

  function makeConfetto(x, y, vx, vy) {
    return {
      x, y, vx, vy,
      w: rand(6, 11), h: rand(9, 16),
      rot: rand(0, 6.28), vr: rand(-8, 8),
      tilt: rand(0, 6.28), vt: rand(4, 10),
      color: pick(CONFETTI_COLORS),
      round: Math.random() < 0.25,
    };
  }

  function updateConfetti(dt, now) {
    const w = window.innerWidth, h = window.innerHeight;
    if (confettiOn) {
      const rate = now - winStart < 5000 ? 90 : 30;
      rainCarry += rate * dt;
      while (rainCarry >= 1 && confetti.length < 900) {
        rainCarry -= 1;
        confetti.push(makeConfetto(rand(0, w), -20, rand(-40, 40), rand(40, 160)));
      }
    }
    for (const c of confetti) {
      c.vy += 900 * dt;
      c.vx *= 1 - 1.6 * dt;
      c.vy *= 1 - 1.6 * dt;
      if (c.vy > 230) c.vy = 230;
      c.x += (c.vx + Math.sin(c.tilt) * 30) * dt;
      c.y += c.vy * dt;
      c.rot += c.vr * dt;
      c.tilt += c.vt * dt;
    }
    confetti = confetti.filter((c) => c.y < h + 40 && c.x > -60 && c.x < w + 60);
  }

  function drawConfetti() {
    const w = window.innerWidth, h = window.innerHeight;
    confCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    confCtx.clearRect(0, 0, w, h);
    for (const c of confetti) {
      confCtx.save();
      confCtx.translate(c.x, c.y);
      confCtx.rotate(c.rot);
      confCtx.scale(1, Math.cos(c.tilt));
      confCtx.fillStyle = c.color;
      if (c.round) {
        confCtx.beginPath();
        confCtx.arc(0, 0, c.w / 2, 0, Math.PI * 2);
        confCtx.fill();
      } else {
        confCtx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
      }
      confCtx.restore();
    }
  }

  function drawWreath(now) {
    const w = window.innerWidth, h = window.innerHeight;
    const g = wreathCtx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const n = winDishes.length;
    if (!n) return;
    let size = clamp(Math.min(w, h) * (n <= 12 ? 0.17 : 0.12), 34, n <= 12 ? 150 : 104);
    const rx = w / 2 - size * 0.65;
    const ry = h / 2 - size * 0.65;
    const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    size = Math.min(size, (perimeter / n) * 1.05);
    const spin = ((now - winStart) / 1000) * 0.06;
    for (let i = 0; i < n; i++) {
      const appear = clamp((now - winStart - 300 - i * 120) / 450, 0, 1);
      if (appear <= 0) continue;
      const a = (i / n) * Math.PI * 2 + spin - Math.PI / 2;
      const x = w / 2 + Math.cos(a) * rx;
      const y = h / 2 + Math.sin(a) * ry + Math.sin(now / 500 + i) * 4;
      const s = size * easeOutBack(appear);
      g.save();
      g.translate(x, y);
      g.rotate(Math.sin(now / 700 + i) * 0.15);
      g.drawImage(assets.dishes[winDishes[i]], -s / 2, -s / 2, s, s);
      g.restore();
    }
  }

  // ------------------------------------------------------------------
  // Main loop
  // ------------------------------------------------------------------
  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (state === 'playing' || state === 'feasted' || state === 'over') update(dt, now);
    if (state !== 'paused') updateEffects(dt);
    drawSnow(dt, now);
    render(now);

    if (state === 'ready') drawSpriteCanvas($('start-maximo'), assets.idle, 160, now);
    if (state === 'won') {
      updateConfetti(dt, now);
      drawWreath(now);
      drawConfetti();
      drawSpriteCanvas(winMaximo, assets.jump, 120, now);
    }

    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------
  // Input
  // ------------------------------------------------------------------
  window.addEventListener('keydown', (e) => {
    if (KEYS_LEFT.includes(e.code) || KEYS_RIGHT.includes(e.code)) {
      e.preventDefault();
      if (KEYS_LEFT.includes(e.code)) held.left = true; else held.right = true;
      pointerX = null;
      if (state === 'ready') startGame();
      else if (state === 'paused') togglePause();
      return;
    }
    if (e.code === 'Space' || e.code === 'KeyP') {
      e.preventDefault();
      if (state === 'ready') startGame();
      else togglePause();
    } else if (e.code === 'Enter') {
      if (state === 'ready') startGame();
      else if (state === 'over' || state === 'won') toReady();
    }
  });

  window.addEventListener('keyup', (e) => {
    if (KEYS_LEFT.includes(e.code)) held.left = false;
    if (KEYS_RIGHT.includes(e.code)) held.right = false;
  });

  window.addEventListener('blur', () => { held.left = held.right = false; pointerX = null; });

  // Mouse / touch: hold and drag, Maximo walks towards your finger.
  const toWorldX = (clientX) => (clientX - canvas.getBoundingClientRect().left) / S;
  stage.addEventListener('pointerdown', (e) => {
    if (state !== 'playing') return;
    pointerX = toWorldX(e.clientX);
    stage.setPointerCapture?.(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (pointerX !== null) pointerX = toWorldX(e.clientX);
  });
  const release = () => { pointerX = null; };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  window.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

  ui.startBtn.addEventListener('click', startGame);
  $('retry-btn').addEventListener('click', toReady);
  $('again-btn').addEventListener('click', toReady);
  ui.pause.addEventListener('click', togglePause);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state === 'playing') togglePause();
  });

  window.addEventListener('resize', resize);

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  resize();
  mx = WW / 2;
  updateHud();
  requestAnimationFrame(frame);

  loadAssets((p) => { ui.loading.textContent = `Loading dishes… ${Math.round(p * 100)}%`; })
    .then(() => {
      ui.loading.classList.add('hidden');
      ui.startBtn.classList.remove('hidden');
      toReady();
    })
    .catch((err) => {
      ui.loading.textContent = `${err.message} — make sure the images sit next to catcher.html.`;
      console.error(err);
    });
})();
