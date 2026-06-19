/* ═══════════════════════════════════════════════════════════
   FC MOBILE — MINI MATCH
   The same arcade football engine as the desktop version, adapted
   for touch: a dynamic on-screen joystick controls the player
   nearest the ball, plus SCHUSS (shoot) and SPRINT buttons.
   Keyboard still works, so it also runs on desktop.
   ═══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  // ─── Canvas ──────────────────────────────────────────────
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width;    // 960 — internal pitch width
  const H = canvas.height;   // 600 — internal pitch height

  // ─── Field / goal geometry ───────────────────────────────
  const PAD = 34;
  const GOAL_H = 200;
  const GOAL_TOP = (H - GOAL_H) / 2;
  const GOAL_BOT = (H + GOAL_H) / 2;
  const PLAYER_R = 13;
  const BALL_R = 8;

  const WALL_L = PAD + BALL_R;
  const WALL_R = W - PAD - BALL_R;
  const WALL_T = PAD + BALL_R;
  const WALL_B = H - PAD - BALL_R;

  // ─── Tuning (units: pixels / second) ─────────────────────
  const USER_SPEED   = 205;
  const USER_SPRINT  = 290;
  const AI_SPEED     = 188;
  const AI_CHASE     = 205;
  const GK_SPEED     = 210;
  const ACCEL        = 11;
  const BALL_FRICTION = 0.85;
  const SHOT_POWER   = 640;
  const GK_CLEAR     = 540;
  const CONTROL_R    = PLAYER_R + BALL_R + 7;
  const GK_SAVE_R    = PLAYER_R + BALL_R + 14;
  const KICK_LOCK    = 0.20;

  const MATCH_SECONDS = 120;

  const HOME = 0; // user, attacks RIGHT (defends left goal)
  const AWAY = 1; // AI,  attacks LEFT  (defends right goal)
  const COLORS = {
    [HOME]: { fill: '#1e7bff', dark: '#0b4fb0', text: '#fff' },
    [AWAY]: { fill: '#ff3b5c', dark: '#b01430', text: '#fff' }
  };
  const TEAM_NAMES = { [HOME]: 'REISIG FC', [AWAY]: 'RIVALEN FC' };

  // ─── Math helpers ────────────────────────────────────────
  const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);
  const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
  const dist  = (ax, ay, bx, by) => Math.sqrt(dist2(ax, ay, bx, by));
  function norm(x, y) { const l = Math.hypot(x, y); return l > 1e-6 ? { x: x / l, y: y / l } : { x: 0, y: 0 }; }

  // ─── Formations (normalized; written for a team attacking RIGHT) ──
  const FORMATION = [
    { role: 'GK',  x: 0.05, y: 0.50 },
    { role: 'DEF', x: 0.26, y: 0.30 },
    { role: 'DEF', x: 0.26, y: 0.70 },
    { role: 'MID', x: 0.46, y: 0.50 },
    { role: 'ST',  x: 0.66, y: 0.50 }
  ];

  // ─── Game state ──────────────────────────────────────────
  let players = [];
  let ball = null;
  let score = { [HOME]: 0, [AWAY]: 0 };
  let timeLeft = MATCH_SECONDS;
  let state = 'menu';
  let celebrateT = 0;
  let activeId = null;
  let lastTs = 0;

  // ─── Input (keyboard + touch) ────────────────────────────
  const keys = Object.create(null);
  let kickQueued = false;
  let sprintHeld = false;
  // touch joystick: vec is a normalized direction (or {0,0} in the deadzone)
  const touch = { id: null, active: false, baseX: 0, baseY: 0, vec: { x: 0, y: 0 } };

  const MOVE_KEYS = new Set(['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd']);

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS.has(k) || k === ' ' || k === 'spacebar' || k === 'shift') e.preventDefault();
    if (k === ' ' || k === 'spacebar') {
      if (!keys['space']) kickQueued = true;
      keys['space'] = true;
      return;
    }
    keys[k] = true;
  }, { passive: false });

  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'spacebar') { keys['space'] = false; return; }
    keys[k] = false;
  });

  window.addEventListener('blur', () => {
    for (const k in keys) keys[k] = false;
    sprintHeld = false; touch.active = false; touch.id = null; touch.vec = { x: 0, y: 0 };
  });

  // Combined movement direction: joystick wins while it is being touched.
  function inputDir() {
    if (touch.active) return touch.vec;
    let x = 0, y = 0;
    if (keys['arrowleft'] || keys['a']) x -= 1;
    if (keys['arrowright'] || keys['d']) x += 1;
    if (keys['arrowup'] || keys['w']) y -= 1;
    if (keys['arrowdown'] || keys['s']) y += 1;
    return norm(x, y);
  }
  function isSprinting() { return keys['shift'] || sprintHeld; }

  // ─── Entity construction ─────────────────────────────────
  function makePlayer(team, slot, number) {
    return {
      team, role: slot.role, number, slot,
      x: 0, y: 0, vx: 0, vy: 0, shotCd: 0,
      fx: team === HOME ? 1 : -1, fy: 0
    };
  }

  function buildTeams() {
    players = [];
    let num = 1;
    for (let t = 0; t <= 1; t++) {
      FORMATION.forEach((slot) => players.push(makePlayer(t, slot, slot.role === 'GK' ? 1 : ++num)));
      num = 1;
    }
    ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, lock: 0, owner: null };
  }

  function slotPos(team, slot) {
    const margin = PAD + 6;
    const fx = team === HOME ? slot.x : (1 - slot.x);
    return { x: margin + fx * (W - margin * 2), y: margin + slot.y * (H - margin * 2) };
  }

  function resetPositions(kickoffTeam) {
    players.forEach((p) => {
      const pos = slotPos(p.team, p.slot);
      p.x = pos.x; p.y = pos.y; p.vx = 0; p.vy = 0;
      p.fx = p.team === HOME ? 1 : -1; p.fy = 0;
    });
    ball.x = W / 2; ball.y = H / 2; ball.vx = 0; ball.vy = 0; ball.lock = 0; ball.owner = null;
    const st = players.find((p) => p.team === kickoffTeam && p.role === 'ST');
    if (st) { st.x = W / 2 - (kickoffTeam === HOME ? 18 : -18); st.y = H / 2; }
  }

  function updateActive() {
    let best = null, bd = Infinity;
    players.forEach((p) => {
      if (p.team !== HOME || p.role === 'GK') return;
      const d = dist2(p.x, p.y, ball.x, ball.y);
      if (d < bd) { bd = d; best = p; }
    });
    activeId = best ? players.indexOf(best) : null;
  }

  function findOwner() {
    let best = null, bd = Infinity;
    for (const p of players) {
      let r;
      if (p.role === 'GK') {
        const towardOwn = p.team === HOME ? ball.vx < 40 : ball.vx > -40;
        if (!towardOwn) continue;
        r = GK_SAVE_R;
      } else {
        if (ball.lock > 0) continue;
        r = CONTROL_R;
      }
      const d = dist(p.x, p.y, ball.x, ball.y);
      if (d < r && d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function steer(p, tvx, tvy, dt) {
    const a = Math.min(1, ACCEL * dt);
    p.vx += (tvx - p.vx) * a;
    p.vy += (tvy - p.vy) * a;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.x = clamp(p.x, PAD - 10, W - PAD + 10);
    p.y = clamp(p.y, PAD - 4, H - PAD + 4);
    if (Math.abs(p.vx) > 5 || Math.abs(p.vy) > 5) {
      const f = norm(p.vx, p.vy); p.fx = f.x; p.fy = f.y;
    }
  }

  function targetGoalX(team) { return team === HOME ? W : 0; }

  function kick(p, dirx, diry, power) {
    const d = norm(dirx, diry);
    ball.x = p.x + d.x * (PLAYER_R + BALL_R + 2);
    ball.y = p.y + d.y * (PLAYER_R + BALL_R + 2);
    ball.vx = d.x * power;
    ball.vy = d.y * power;
    ball.lock = KICK_LOCK;
    ball.owner = null;
  }

  // ─── AI for a single player ──────────────────────────────
  function updateAI(p, owner, dt) {
    if (p.role === 'GK') {
      const gline = p.team === HOME ? PAD : W - PAD;
      const aimBx = ball.x + ball.vx * 0.08;
      const aimBy = ball.y + ball.vy * 0.08;
      const d = norm(aimBx - gline, aimBy - H / 2);
      let tx = gline + d.x * 30;
      let ty = H / 2 + d.y * 58;
      const near = dist(p.x, p.y, ball.x, ball.y) < 80;
      if (owner !== p && near && ball.owner == null) { tx = aimBx; ty = aimBy; }
      tx = p.team === HOME ? clamp(tx, PAD - 6, PAD + 80) : clamp(tx, W - PAD - 80, W - PAD + 6);
      ty = clamp(ty, GOAL_TOP + 8, GOAL_BOT - 8);
      const dir = norm(tx - p.x, ty - p.y);
      steer(p, dir.x * GK_SPEED, dir.y * GK_SPEED, dt);
      if (owner === p) {
        const goalx = targetGoalX(p.team);
        const aimY = H / 2 + (Math.random() - 0.5) * 140;
        kick(p, goalx - p.x, (aimY - p.y) * 0.5, GK_CLEAR);
      }
      return;
    }

    const toGoalX = targetGoalX(p.team);

    if (owner === p) {
      const goalY = H / 2 + (Math.random() - 0.5) * (GOAL_H - 60);
      const dGoal = dist(p.x, p.y, toGoalX, H / 2);
      const dir = norm(toGoalX - p.x, goalY - p.y);
      steer(p, dir.x * AI_SPEED, dir.y * AI_SPEED, dt);
      if (dGoal < 235 && p.shotCd <= 0) {
        const corner = Math.random() < 0.5 ? GOAL_TOP + 22 : GOAL_BOT - 22;
        const aimY = corner + (Math.random() - 0.5) * 40;
        const aim = norm(toGoalX - p.x, aimY - p.y);
        kick(p, aim.x, aim.y, SHOT_POWER * 0.85);
        p.shotCd = 0.55;
      }
      return;
    }

    let nearestMate = null, nd = Infinity;
    players.forEach((q) => {
      if (q.team !== p.team || q.role === 'GK') return;
      const d = dist2(q.x, q.y, ball.x, ball.y);
      if (d < nd) { nd = d; nearestMate = q; }
    });
    const ownerIsEnemy = owner && owner.team !== p.team;
    const chase = (nearestMate === p) && (owner == null || ownerIsEnemy);

    if (chase) {
      const dir = norm(ball.x - p.x, ball.y - p.y);
      steer(p, dir.x * AI_CHASE, dir.y * AI_CHASE, dt);
    } else {
      const base = slotPos(p.team, p.slot);
      const pull = p.role === 'ST' ? 0.45 : (p.role === 'MID' ? 0.32 : 0.18);
      const tx = base.x + (ball.x - base.x) * pull;
      const ty = base.y + (ball.y - base.y) * pull;
      const dir = norm(tx - p.x, ty - p.y);
      const dd = dist(p.x, p.y, tx, ty);
      const sp = Math.min(AI_SPEED, dd * 4);
      steer(p, dir.x * sp, dir.y * sp, dt);
    }
  }

  // ─── User-controlled active player ───────────────────────
  function updateUser(p, owner, dt) {
    const dir = inputDir();
    const sp = isSprinting() ? USER_SPRINT : USER_SPEED;
    steer(p, dir.x * sp, dir.y * sp, dt);

    if (kickQueued && owner === p) {
      const toGoalX = targetGoalX(p.team);
      const inFinalThird = p.team === HOME ? p.x > W * 0.55 : p.x < W * 0.45;
      // Aim from the current stick/key direction; fall back to facing.
      const aiming = (dir.x !== 0 || dir.y !== 0);
      const ax = aiming ? dir.x : p.fx;
      const ay = aiming ? dir.y : p.fy;
      if (inFinalThird) {
        const horiz = toGoalX - p.x;        // always on target horizontally
        const vert = ay * Math.abs(horiz) * 0.85; // up/down picks the corner
        kick(p, horiz, vert, SHOT_POWER);
      } else {
        kick(p, ax, ay, SHOT_POWER * 0.9);
      }
    }
  }

  function separate() {
    const minD = PLAYER_R * 2 - 2;
    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const a = players[i], b = players[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d > 0 && d < minD) {
          const push = (minD - d) / 2;
          const n = { x: dx / d, y: dy / d };
          a.x -= n.x * push; a.y -= n.y * push;
          b.x += n.x * push; b.y += n.y * push;
        }
      }
    }
  }

  function updateBall(owner, dt) {
    if (ball.lock > 0) ball.lock -= dt;

    if (owner && ball.lock <= 0) {
      ball.owner = owner;
      ball.x = owner.x + owner.fx * (PLAYER_R + BALL_R + 1);
      ball.y = owner.y + owner.fy * (PLAYER_R + BALL_R + 1);
      ball.vx = owner.vx; ball.vy = owner.vy;
    } else {
      ball.owner = null;
      const f = Math.pow(BALL_FRICTION, dt);
      ball.vx *= f; ball.vy *= f;
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;

      const inMouth = ball.y > GOAL_TOP && ball.y < GOAL_BOT;
      if (ball.x <= WALL_L) {
        if (inMouth) { onGoal(AWAY); return; }
        ball.x = WALL_L; ball.vx = Math.abs(ball.vx) * 0.55;
      } else if (ball.x >= WALL_R) {
        if (inMouth) { onGoal(HOME); return; }
        ball.x = WALL_R; ball.vx = -Math.abs(ball.vx) * 0.55;
      }
      if (ball.y <= WALL_T) { ball.y = WALL_T; ball.vy = Math.abs(ball.vy) * 0.6; }
      else if (ball.y >= WALL_B) { ball.y = WALL_B; ball.vy = -Math.abs(ball.vy) * 0.6; }
    }
  }

  let lastScorer = HOME;
  function onGoal(team) {
    score[team]++;
    lastScorer = team;
    document.getElementById('scoreHome').textContent = score[HOME];
    document.getElementById('scoreAway').textContent = score[AWAY];
    state = 'celebrate';
    celebrateT = 1.5;
    document.getElementById('goalWord').textContent = 'TOOOR!';
    document.getElementById('goalBy').textContent = TEAM_NAMES[team];
    document.getElementById('overlayGoal').classList.remove('is-hidden');
  }

  function fmtClock(s) {
    s = Math.max(0, Math.ceil(s));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function updateClockUI() {
    const el = document.getElementById('clock');
    el.textContent = fmtClock(timeLeft);
    el.classList.toggle('is-low', timeLeft <= 15);
  }

  function endMatch() {
    state = 'end';
    document.getElementById('endResult').textContent = score[HOME] + ' : ' + score[AWAY];
    let label, team;
    if (score[HOME] > score[AWAY]) { label = 'SIEG'; team = TEAM_NAMES[HOME] + ' gewinnt'; }
    else if (score[AWAY] > score[HOME]) { label = 'NIEDERLAGE'; team = TEAM_NAMES[AWAY] + ' gewinnt'; }
    else { label = 'UNENTSCHIEDEN'; team = 'Kein Sieger'; }
    document.getElementById('endLabel').textContent = label;
    document.getElementById('endTeam').textContent = team;
    document.getElementById('overlayEnd').classList.remove('is-hidden');
  }

  function update(dt) {
    if (state === 'celebrate') {
      celebrateT -= dt;
      if (celebrateT <= 0) {
        document.getElementById('overlayGoal').classList.add('is-hidden');
        const concede = lastScorer === HOME ? AWAY : HOME;
        resetPositions(concede);
        kickQueued = false;
        state = 'play';
      }
      return;
    }
    if (state !== 'play') return;

    timeLeft -= dt;
    updateClockUI();
    if (timeLeft <= 0) { timeLeft = 0; updateClockUI(); endMatch(); return; }

    updateActive();
    const owner = findOwner();

    players.forEach((p, i) => {
      if (p.shotCd > 0) p.shotCd -= dt;
      if (i === activeId) updateUser(p, owner, dt);
      else updateAI(p, owner, dt);
    });

    separate();
    updateBall(owner, dt);

    kickQueued = false;
  }

  // ─── Rendering ───────────────────────────────────────────
  function drawPitch() {
    const stripes = 10;
    const sw = W / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#1f8f43' : '#1c8540';
      ctx.fillRect(i * sw, 0, sw + 1, H);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(PAD, PAD, W - PAD * 2, H - PAD * 2);
    ctx.beginPath(); ctx.moveTo(W / 2, PAD); ctx.lineTo(W / 2, H - PAD); ctx.stroke();
    ctx.beginPath(); ctx.arc(W / 2, H / 2, 66, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath(); ctx.arc(W / 2, H / 2, 4, 0, Math.PI * 2); ctx.fill();

    const boxH = 280, boxW = 110, byTop = (H - boxH) / 2;
    ctx.strokeRect(PAD, byTop, boxW, boxH);
    ctx.strokeRect(W - PAD - boxW, byTop, boxW, boxH);
    const sbH = 150, sbW = 46, sbTop = (H - sbH) / 2;
    ctx.strokeRect(PAD, sbTop, sbW, sbH);
    ctx.strokeRect(W - PAD - sbW, sbTop, sbW, sbH);

    drawGoal(true); drawGoal(false);
  }

  function drawGoal(left) {
    const depth = 22;
    const x0 = left ? PAD - depth : W - PAD;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(x0, GOAL_TOP, depth, GOAL_H);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (let gx = x0; gx <= x0 + depth; gx += 6) { ctx.beginPath(); ctx.moveTo(gx, GOAL_TOP); ctx.lineTo(gx, GOAL_BOT); ctx.stroke(); }
    for (let gy = GOAL_TOP; gy <= GOAL_BOT; gy += 8) { ctx.beginPath(); ctx.moveTo(x0, gy); ctx.lineTo(x0 + depth, gy); ctx.stroke(); }
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4;
    const px = left ? PAD : W - PAD;
    ctx.beginPath(); ctx.moveTo(px, GOAL_TOP); ctx.lineTo(px, GOAL_BOT); ctx.stroke();
    ctx.restore();
  }

  function drawPlayer(p, isActive) {
    const c = COLORS[p.team];
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath(); ctx.ellipse(p.x, p.y + PLAYER_R - 2, PLAYER_R, PLAYER_R * 0.5, 0, 0, Math.PI * 2); ctx.fill();

    if (isActive) {
      ctx.strokeStyle = '#16e08a'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 6, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#16e08a';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - PLAYER_R - 12);
      ctx.lineTo(p.x - 6, p.y - PLAYER_R - 21);
      ctx.lineTo(p.x + 6, p.y - PLAYER_R - 21);
      ctx.closePath(); ctx.fill();
    }

    const grad = ctx.createLinearGradient(p.x, p.y - PLAYER_R, p.x, p.y + PLAYER_R);
    grad.addColorStop(0, c.fill); grad.addColorStop(1, c.dark);
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.stroke();

    if (p.role === 'GK') {
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R - 4, 0, Math.PI * 2); ctx.fill();
    }

    ctx.fillStyle = c.text;
    ctx.font = '700 12px Oswald, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(p.number), p.x, p.y + 0.5);
  }

  function drawBall() {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(ball.x, ball.y + BALL_R - 1, BALL_R, BALL_R * 0.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#222';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, 2.4, 0, Math.PI * 2); ctx.fill();
  }

  function render() {
    drawPitch();
    const sorted = players.map((p, i) => ({ p, i })).sort((a, b) => a.p.y - b.p.y);
    sorted.forEach(({ p, i }) => drawPlayer(p, i === activeId && state === 'play'));
    drawBall();
  }

  function frame(ts) {
    if (!lastTs) lastTs = ts;
    let dt = (ts - lastTs) / 1000;
    lastTs = ts;
    if (dt > 0.05) dt = 0.05;
    update(dt);
    render();
    requestAnimationFrame(frame);
  }

  // ─── Match control ───────────────────────────────────────
  function startMatch() {
    score[HOME] = 0; score[AWAY] = 0;
    timeLeft = MATCH_SECONDS;
    document.getElementById('scoreHome').textContent = '0';
    document.getElementById('scoreAway').textContent = '0';
    updateClockUI();
    buildTeams();
    resetPositions(HOME);
    document.getElementById('overlayMenu').classList.add('is-hidden');
    document.getElementById('overlayEnd').classList.add('is-hidden');
    document.getElementById('overlayGoal').classList.add('is-hidden');
    kickQueued = false;
    state = 'play';
  }

  document.getElementById('btnStart').addEventListener('click', startMatch);
  document.getElementById('btnReplay').addEventListener('click', startMatch);

  // ─── Touch controls wiring ───────────────────────────────
  (function wireTouch() {
    const JOY_R = 55;       // px (screen space) for full deflection
    const DEAD = 11;        // px deadzone
    const joyZone = document.getElementById('joyZone');
    const joyBase = document.getElementById('joyBase');
    const joyThumb = document.getElementById('joyThumb');
    const btnShoot = document.getElementById('btnShoot');
    const btnSprint = document.getElementById('btnSprint');

    function placeThumb(tx, ty) {
      joyThumb.style.transform = `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px))`;
    }

    joyZone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      touch.id = e.pointerId;
      touch.active = true;
      touch.baseX = e.clientX; touch.baseY = e.clientY;
      touch.vec = { x: 0, y: 0 };
      joyBase.style.left = e.clientX + 'px';
      joyBase.style.top = e.clientY + 'px';
      joyBase.classList.add('is-on');
      placeThumb(0, 0);
      try { joyZone.setPointerCapture(e.pointerId); } catch (_) {}
    });

    joyZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== touch.id) return;
      e.preventDefault();
      const dx = e.clientX - touch.baseX;
      const dy = e.clientY - touch.baseY;
      const len = Math.hypot(dx, dy);
      const cl = Math.min(len, JOY_R);
      const ang = Math.atan2(dy, dx);
      placeThumb(Math.cos(ang) * cl, Math.sin(ang) * cl);
      touch.vec = len < DEAD ? { x: 0, y: 0 } : norm(dx, dy);
    });

    function endJoy(e) {
      if (e.pointerId !== touch.id) return;
      touch.active = false; touch.id = null; touch.vec = { x: 0, y: 0 };
      joyBase.classList.remove('is-on');
    }
    joyZone.addEventListener('pointerup', endJoy);
    joyZone.addEventListener('pointercancel', endJoy);

    btnShoot.addEventListener('pointerdown', (e) => { e.preventDefault(); kickQueued = true; });
    const sprintOn  = (e) => { e.preventDefault(); sprintHeld = true; };
    const sprintOff = () => { sprintHeld = false; };
    btnSprint.addEventListener('pointerdown', sprintOn);
    btnSprint.addEventListener('pointerup', sprintOff);
    btnSprint.addEventListener('pointercancel', sprintOff);
    btnSprint.addEventListener('pointerleave', sprintOff);

    // Stop the page from scrolling/zooming on stray touches.
    document.addEventListener('touchmove', (e) => { if (state === 'play') e.preventDefault(); }, { passive: false });
  })();

  // Boot.
  buildTeams();
  resetPositions(HOME);
  updateClockUI();
  requestAnimationFrame(frame);
})();
