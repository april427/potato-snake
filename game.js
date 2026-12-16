(() => {
  'use strict';

  // ------------------------------------------------------------------
  // Settings — tweak freely
  // ------------------------------------------------------------------
  const CONFIG = {
    DISH_COUNT: 32,           // dishes/s1.png … s32.png (the pool dishes are picked from)
    DISHES_TO_WIN: 24,        // eat this many to get Merry Christmas + confetti
    RANDOM_ORDER: true,       // true = dishes are picked at random from the pool; false = s1, s2, s3 …
    GRID_LANDSCAPE: [20, 14], // [cols, rows] on wide screens
    GRID_PORTRAIT: [12, 18],  // [cols, rows] on tall (phone) screens
    START_TICK_MS: 180,       // ms per step at the start (higher = slower)
    MIN_TICK_MS: 100,         // fastest speed
    SPEEDUP_PER_DISH: 2.5,    // ms faster per dish eaten
    WRAP_WALLS: true,         // true = walk off one edge, appear on the other
    SELF_COLLISION: true,     // false = Maximo can walk through the dish train
  };

  const N = CONFIG.DISH_COUNT;
  const GOAL = Math.min(CONFIG.DISHES_TO_WIN, N);
  const DIRS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };
  const KEYMAP = {
    ArrowUp: 'up', KeyW: 'up',
    ArrowDown: 'down', KeyS: 'down',
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
  };
  const YUMS = ['Yum!', 'Nom nom!', 'Tasty!', 'Mmm!', 'Delicious!', 'So good!'];
  const SPARK_COLORS = ['#f5c542', '#ffffff', '#d7263d', '#7ee081', '#ffd6e0'];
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
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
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

  // Downscale big dish photos once, so drawing them every frame is cheap and smooth.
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
  const assets = { front: [], back: [], idle: [], jump: [], dishes: [] };

  async function loadAssets(onProgress) {
    const jobs = [
      ...range(6).map((i) => ['front', i, `frames/spud/walk_${i}.png`]),
      ...range(6).map((i) => ['back', i, `frames/spud_back/walk_${i}.png`]),
      ...range(6).map((i) => ['idle', i, `frames/spud/idle_${i}.png`]),
      ...range(5).map((i) => ['jump', i, `frames/spud/jump_${i}.png`]),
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
    last: $('last'),
    lastImg: $('last-img'),
    win: $('win'),
    winSub: $('win-sub'),
  };
  $('dish-total').textContent = GOAL;
  ui.winSub.textContent = `Maximo ate ${GOAL} dishes!`;

  // ------------------------------------------------------------------
  // Game state
  // ------------------------------------------------------------------
  let COLS = 20, ROWS = 14;
  let cell = 32, W = 0, H = 0, dpr = 1;
  let boardCanvas = null;

  let state = 'loading'; // loading | ready | playing | paused | over | feasted | won
  let snake = [];        // grid cells, head first
  let fromPos = [];      // where each segment was at the previous step (for smooth motion)
  let trail = [];        // dishes following Maximo: trail[i] sits at snake[i + 1]
  let dir = DIRS.right;
  let queue = [];        // buffered turns
  let food = null;       // { x, y, dish, born }
  let order = [];
  let eaten = 0;
  let tickMs = CONFIG.START_TICK_MS;
  let acc = 0;
  let particles = [];
  let floaters = [];

  function chooseGrid() {
    [COLS, ROWS] = window.innerHeight > window.innerWidth * 1.1
      ? CONFIG.GRID_PORTRAIT
      : CONFIG.GRID_LANDSCAPE;
  }

  function reset() {
    chooseGrid();
    resize();
    const start = { x: Math.floor(COLS / 2) - 2, y: Math.floor(ROWS / 2) };
    snake = [start];
    fromPos = [{ ...start }];
    trail = [];
    dir = DIRS.right;
    queue = [];
    order = (CONFIG.RANDOM_ORDER ? shuffle(range(N)) : range(N)).slice(0, GOAL);
    eaten = 0;
    tickMs = CONFIG.START_TICK_MS;
    acc = 0;
    particles = [];
    floaters = [];
    ui.lastImg.removeAttribute('src');
    spawnFood();
    updateHud();
  }

  function spawnFood() {
    if (eaten >= GOAL) { food = null; return; }
    const occupied = new Set(snake.map((p) => p.x + ',' + p.y));
    const head = snake[0];
    const free = [];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (!occupied.has(x + ',' + y)) free.push({ x, y });
      }
    }
    // Prefer spots that are not right in front of Maximo's nose.
    const far = free.filter((p) => Math.abs(p.x - head.x) + Math.abs(p.y - head.y) >= 4);
    const spot = pick(far.length ? far : free);
    food = { ...spot, dish: order[eaten], born: performance.now() };
  }

  function updateHud() {
    ui.count.textContent = `${eaten} / ${GOAL}`;
    ui.barFill.style.width = `${(eaten / GOAL) * 100}%`;
  }

  function showOverlay(name) {
    for (const key of ['start', 'pause', 'over']) ui[key].classList.toggle('hidden', key !== name);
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

  function startGame(d) {
    if (state !== 'ready') return;
    dir = d;
    queue = [];
    acc = 0;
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

  function gameOver(msg) {
    state = 'over';
    ui.overMsg.innerHTML = `${msg}<br>Maximo collected <b>${eaten} / ${GOAL}</b> dishes.`;
    stage.classList.remove('shake');
    void stage.offsetWidth; // restart animation
    stage.classList.add('shake');
    setTimeout(() => showOverlay('over'), 450);
  }

  function feastComplete() {
    state = 'feasted';
    setTimeout(showWin, 900);
  }

  // ------------------------------------------------------------------
  // Simulation step
  // ------------------------------------------------------------------
  function tick() {
    if (queue.length) dir = queue.shift();
    const head = snake[0];
    let nx = head.x + dir.x;
    let ny = head.y + dir.y;

    if (CONFIG.WRAP_WALLS) {
      nx = (nx + COLS) % COLS;
      ny = (ny + ROWS) % ROWS;
    } else if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) {
      fromPos = snake.map((p) => ({ ...p }));
      gameOver('Maximo bumped into the wall!');
      return;
    }

    const willEat = food && nx === food.x && ny === food.y;
    if (CONFIG.SELF_COLLISION) {
      // The tail end moves out of the way this step, unless Maximo is growing.
      const limit = willEat ? snake.length : snake.length - 1;
      for (let i = 1; i < limit; i++) {
        if (snake[i].x === nx && snake[i].y === ny) {
          fromPos = snake.map((p) => ({ ...p }));
          gameOver(`Maximo tripped over dish s${trail[i - 1].dish + 1}!`);
          return;
        }
      }
    }

    const prev = snake.map((p) => ({ ...p }));
    snake.unshift({ x: nx, y: ny });

    if (willEat) {
      // Grow: body stays put, the new dish appears right behind Maximo.
      trail.unshift({ dish: food.dish, born: performance.now() });
      fromPos = snake.map((p, i) => (i === 0 ? prev[0] : { ...p }));
      eaten++;
      tickMs = Math.max(CONFIG.MIN_TICK_MS, tickMs - CONFIG.SPEEDUP_PER_DISH);
      onEat(food);
      spawnFood();
      if (eaten >= GOAL) feastComplete();
    } else {
      snake.pop();
      fromPos = prev;
    }
  }

  function onEat(f) {
    const px = (f.x + 0.5) * cell, py = (f.y + 0.5) * cell;
    for (let i = 0; i < 18; i++) {
      const a = rand(0, Math.PI * 2), v = rand(60, 240);
      particles.push({
        x: px, y: py, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60,
        life: 0, max: rand(0.45, 0.9), size: rand(2, 5), color: pick(SPARK_COLORS),
      });
    }
    floaters.push({ x: px, y: py - cell * 0.4, text: pick(YUMS), life: 0, max: 0.9 });
    updateHud();
    ui.lastImg.src = dishSrc(f.dish);
    ui.last.classList.remove('pop');
    void ui.last.offsetWidth;
    ui.last.classList.add('pop');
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
    cell = Math.max(14, Math.floor(Math.min(availW / COLS, availH / ROWS)));
    W = cell * COLS;
    H = cell * ROWS;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    buildBoard();
    sizeFx();
    sizeSnow();
  }

  function buildBoard() {
    boardCanvas = document.createElement('canvas');
    boardCanvas.width = W * dpr;
    boardCanvas.height = H * dpr;
    const g = boardCanvas.getContext('2d');
    g.scale(dpr, dpr);
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        g.fillStyle = (x + y) % 2 ? '#1d5637' : '#22623f';
        g.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    const vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.38)');
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);
  }

  // Interpolate between two grid cells, handling wrap-around so Maximo slides in from the edge.
  function lerpCell(a, b, t) {
    let ax = a.x, ay = a.y;
    if (b.x - ax > 1) ax += COLS; else if (ax - b.x > 1) ax -= COLS;
    if (b.y - ay > 1) ay += ROWS; else if (ay - b.y > 1) ay -= ROWS;
    return {
      x: (ax + (b.x - ax) * t + 0.5) * cell,
      y: (ay + (b.y - ay) * t + 0.5) * cell,
    };
  }

  function drawShadow(x, y, w) {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath();
    ctx.ellipse(x, y, w / 2, w / 6, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawFood(now) {
    if (!food) return;
    const x = (food.x + 0.5) * cell, y = (food.y + 0.5) * cell;
    const appear = easeOutBack(clamp((now - food.born) / 350, 0, 1));
    const pulse = 1 + Math.sin(now / 220) * 0.07;
    const size = cell * 1.25 * appear * pulse;

    const glow = ctx.createRadialGradient(x, y, 0, x, y, cell * 1.1);
    glow.addColorStop(0, 'rgba(255,220,120,0.55)');
    glow.addColorStop(1, 'rgba(255,220,120,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, cell * 1.1, 0, Math.PI * 2);
    ctx.fill();

    // little twinkles around the dish
    for (let i = 0; i < 4; i++) {
      const a = now / 900 + (i * Math.PI) / 2;
      const r = cell * 0.75;
      const s = (Math.sin(now / 180 + i * 1.7) + 1) * 0.5 * cell * 0.09 * appear;
      drawStar(x + Math.cos(a) * r, y + Math.sin(a) * r, s, '#fff6c9');
    }

    drawShadow(x, y + size * 0.38, size * 0.75);
    ctx.drawImage(assets.dishes[food.dish], x - size / 2, y - size / 2, size, size);
  }

  function drawStar(x, y, r, color) {
    if (r <= 0) return;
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

  function drawTrail(t, now) {
    for (let i = trail.length - 1; i >= 0; i--) {
      const seg = i + 1;
      const p = lerpCell(fromPos[seg] || snake[seg], snake[seg], t);
      const grow = easeOutBack(clamp((now - trail[i].born) / 300, 0, 1));
      const size = cell * 1.12 * grow;
      const wobble = Math.sin(now / 260 + i * 0.9) * 0.12;
      const bob = Math.sin(now / 180 + i * 0.9) * cell * 0.04;
      drawShadow(p.x, p.y + cell * 0.38, size * 0.7);
      ctx.save();
      ctx.translate(p.x, p.y + bob);
      ctx.rotate(wobble);
      ctx.drawImage(assets.dishes[trail[i].dish], -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }

  function drawHead(t, now) {
    const p = lerpCell(fromPos[0] || snake[0], snake[0], t);
    let frames, speed;
    if (state === 'feasted') { frames = assets.jump; speed = 110; }
    else if (state === 'playing') { frames = dir === DIRS.up ? assets.back : assets.front; speed = 85; }
    else { frames = dir === DIRS.up ? assets.back : assets.idle; speed = 160; }
    const img = frames[Math.floor(now / speed) % frames.length];
    const size = cell * 1.9;

    drawShadow(p.x, p.y + cell * 0.42, cell * 0.8);
    ctx.save();
    ctx.translate(p.x, p.y - cell * 0.2);
    if (dir === DIRS.left) ctx.scale(-1, 1);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, -size / 2, -size / 2, size, size);
    ctx.restore();
    ctx.imageSmoothingEnabled = true;
  }

  function updateParticles(dt) {
    for (const p of particles) {
      p.life += dt;
      p.vy += 320 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    particles = particles.filter((p) => p.life < p.max);
    for (const f of floaters) { f.life += dt; f.y -= 40 * dt; }
    floaters = floaters.filter((f) => f.life < f.max);
  }

  function drawParticles() {
    for (const p of particles) {
      ctx.globalAlpha = 1 - p.life / p.max;
      drawStar(p.x, p.y, p.size * 1.6, p.color);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(cell * 0.55)}px Fredoka, system-ui, sans-serif`;
    ctx.lineJoin = 'round';
    for (const f of floaters) {
      ctx.globalAlpha = 1 - f.life / f.max;
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#8b1e2b';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = '#fff6c9';
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;
  }

  function render(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (boardCanvas) ctx.drawImage(boardCanvas, 0, 0, W, H);
    if (state === 'loading') return;
    const t = state === 'playing' || state === 'paused' ? clamp(acc / tickMs, 0, 1) : 1;
    drawFood(now);
    drawTrail(t, now);
    drawHead(t, now);
    drawParticles();
  }

  function drawMaximoCanvas(el, frames, speed, now) {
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
  const winMaximo = $('win-spud');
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
      // steady rain from the top, heavier in the first few seconds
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
      if (c.vy > 230) c.vy = 230; // flutter instead of falling like a rock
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
    g.imageSmoothingEnabled = true;
    // The wreath shows the dishes Maximo ate this round, in the order he ate them.
    const n = order.length;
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
      g.drawImage(assets.dishes[order[i]], -s / 2, -s / 2, s, s);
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

    if (state === 'playing') {
      acc += dt * 1000;
      while (acc >= tickMs && state === 'playing') {
        acc -= tickMs;
        tick();
      }
    }

    updateParticles(dt);
    drawSnow(dt, now);
    render(now);

    if (state === 'ready') drawMaximoCanvas($('start-spud'), assets.idle, 160, now);
    if (state === 'won') {
      updateConfetti(dt, now);
      drawWreath(now);
      drawConfetti();
      drawMaximoCanvas(winMaximo, assets.jump, 120, now);
    }

    requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------
  // Input
  // ------------------------------------------------------------------
  function steer(name) {
    const d = DIRS[name];
    if (state === 'ready') { startGame(d); return; }
    if (state === 'paused') togglePause();
    if (state !== 'playing') return;
    const last = queue.length ? queue[queue.length - 1] : dir;
    if (d === last) return;
    if (d.x === -last.x && d.y === -last.y && snake.length > 1) return; // no U-turns into yourself
    if (queue.length < 3) queue.push(d);
  }

  window.addEventListener('keydown', (e) => {
    const name = KEYMAP[e.code];
    if (name) {
      e.preventDefault();
      steer(name);
      return;
    }
    if (e.code === 'Space' || e.code === 'KeyP') {
      e.preventDefault();
      if (state === 'ready') startGame(DIRS.right);
      else togglePause();
    } else if (e.code === 'Enter') {
      if (state === 'ready') startGame(DIRS.right);
      else if (state === 'over' || state === 'won') toReady();
    }
  });

  // Swipe controls: fire as soon as the finger has moved far enough.
  let touchStart = null;
  window.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    touchStart = { x: t.clientX, y: t.clientY };
  }, { passive: true });

  window.addEventListener('touchmove', (e) => {
    e.preventDefault();
    if (!touchStart) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStart.x, dy = t.clientY - touchStart.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 22) return;
    steer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'));
    touchStart = { x: t.clientX, y: t.clientY };
  }, { passive: false });

  window.addEventListener('touchend', () => { touchStart = null; });

  ui.startBtn.addEventListener('click', () => startGame(DIRS.right));
  $('retry-btn').addEventListener('click', toReady);
  $('again-btn').addEventListener('click', toReady);
  ui.pause.addEventListener('click', togglePause);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state === 'playing') togglePause();
  });

  window.addEventListener('resize', () => {
    resize();
    // keep particles roughly in the right place; they're short-lived anyway
  });

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  chooseGrid();
  resize();
  requestAnimationFrame(frame);

  loadAssets((p) => { ui.loading.textContent = `Loading dishes… ${Math.round(p * 100)}%`; })
    .then(() => {
      ui.loading.classList.add('hidden');
      ui.startBtn.classList.remove('hidden');
      toReady();
    })
    .catch((err) => {
      ui.loading.textContent = `${err.message} — make sure the images sit next to index.html.`;
      console.error(err);
    });
})();
