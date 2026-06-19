/* ═══════════════════════════════════════════════════════════
   FC DESKTOP — MINI MATCH
   A small arcade football game (top-down) playable with the
   keyboard. You control the outfield player closest to the ball;
   the rest of your team and the opponents are AI-controlled.
   ═══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  // ─── Canvas ──────────────────────────────────────────────
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width;    // 960 — internal pitch width
  const H = canvas.height;   // 600 — internal pitch height

  // ─── Field / goal geometry ───────────────────────────────
  const PAD = 34;                       // border between wall and touchline visuals
  const GOAL_H = 200;                   // goal mouth height
  const GOAL_TOP = (H - GOAL_H) / 2;
  const GOAL_BOT = (H + GOAL_H) / 2;
  const PLAYER_R = 13;
  const BALL_R = 8;

  // Walls = touchlines (ball bounces off these except inside the goal mouth)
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
  const ACCEL        = 11;     // velocity smoothing toward target
  const BALL_FRICTION = 0.85;  // per-second damping factor base
  const SHOT_POWER   = 640;
  const CLEAR_POWER  = 500;
  const GK_CLEAR     = 540;
  const CONTROL_R    = PLAYER_R + BALL_R + 7;  // dribble/possession radius
  const GK_SAVE_R    = PLAYER_R + BALL_R + 14; // keepers reach a bit further
  const KICK_LOCK    = 0.20;   // seconds the ball flies freely after a kick

  const MATCH_SECONDS = 120;

  // Team constants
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
  // role: 'GK' | 'DEF' | 'MID' | 'ST'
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
  let state = 'menu'; // menu | play | celebrate | end
  let celebrateT = 0;
  let activeId = null;
  let lastTs = 0;

  // ─── Input ───────────────────────────────────────────────
  const keys = Object.create(null);
  let kickQueued = false;

  const MOVE_KEYS = new Set([
    'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'
  ]);

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (MOVE_KEYS.has(k) || k === ' ' || k === 'spacebar' || k === 'shift') {
      e.preventDefault();
    }
    if (k === ' ' || k === 'spacebar') {
      if (!keys['space']) kickQueued = true; // edge-triggered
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

  // Clear keys when the window loses focus so movement never sticks.
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

  function inputDir() {
    let x = 0, y = 0;
    if (keys['arrowleft'] || keys['a']) x -= 1;
    if (keys['arrowright'] || keys['d']) x += 1;
    if (keys['arrowup'] || keys['w']) y -= 1;
    if (keys['arrowdown'] || keys['s']) y += 1;
    return norm(x, y);
  }

  // ─── Entity construction ─────────────────────────────────
  function makePlayer(team, slot, number) {
    return {
      team, role: slot.role, number,
      slot,                 // normalized formation slot (for this team's attack dir)
      x: 0, y: 0, vx: 0, vy: 0,
      shotCd: 0, // seconds until this player may shoot again
      fx: team === HOME ? 1 : -1, fy: 0 // facing direction
    };
  }

  function buildTeams() {
    players = [];
    let num = 1;
    for (let t = 0; t <= 1; t++) {
      FORMATION.forEach((slot) => {
        players.push(makePlayer(t, slot, slot.role === 'GK' ? 1 : ++num));
      });
      num = 1;
    }
    ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, lock: 0, owner: null };
  }

  // Convert a normalized formation slot to a pitch position for a team.
  // HOME attacks right (slot used as-is across full width but kept on own half-ish);
  // AWAY attacks left (mirror horizontally).
  function slotPos(team, slot) {
    const margin = PAD + 6;
    const fx = team === HOME ? slot.x : (1 - slot.x);
    const x = margin + fx * (W - margin * 2);
    const y = margin + slot.y * (H - margin * 2);
    return { x, y };
  }

  // Place everyone at their formation slot for kickoff.
  // `kickoffTeam` gets the ball and one striker placed at the centre.
  function resetPositions(kickoffTeam) {
    players.forEach((p) => {
      const pos = slotPos(p.team, p.slot);
      p.x = pos.x; p.y = pos.y; p.vx = 0; p.vy = 0;
      p.fx = p.team === HOME ? 1 : -1; p.fy = 0;
    });
    ball.x = W / 2; ball.y = H / 2; ball.vx = 0; ball.vy = 0; ball.lock = 0; ball.owner = null;

    // Pull the kickoff team's striker to the ball.
    const st = players.find((p) => p.team === kickoffTeam && p.role === 'ST');
    if (st) { st.x = W / 2 - (kickoffTeam === HOME ? 18 : -18); st.y = H / 2; }
  }

  // ─── Active player (user controls outfield player nearest ball) ──
  function updateActive() {
    let best = null, bd = Infinity;
    players.forEach((p) => {
      if (p.team !== HOME || p.role === 'GK') return;
      const d = dist2(p.x, p.y, ball.x, ball.y);
      if (d < bd) { bd = d; best = p; }
    });
    activeId = best ? players.indexOf(best) : null;
  }

  // ─── Possession: nearest qualifying player owns the ball ─────
  // Outfielders need the ball loose (lock expired) and within CONTROL_R.
  // Keepers reach further and can pluck a shot mid-flight, but only when
  // the ball is heading toward the goal they defend (or nearly still).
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

  // ─── Movement helper: ease velocity toward a target velocity ──
  function steer(p, tvx, tvy, dt) {
    const a = Math.min(1, ACCEL * dt);
    p.vx += (tvx - p.vx) * a;
    p.vy += (tvy - p.vy) * a;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    // keep players on the pitch (small overshoot lets keepers reach the line)
    p.x = clamp(p.x, PAD - 10, W - PAD + 10);
    p.y = clamp(p.y, PAD - 4, H - PAD + 4);
    if (Math.abs(p.vx) > 5 || Math.abs(p.vy) > 5) {
      const f = norm(p.vx, p.vy); p.fx = f.x; p.fy = f.y;
    }
  }

  function ownGoalX(team)  { return team === HOME ? 0 : W; }     // x of goal you defend
  function targetGoalX(team) { return team === HOME ? W : 0; }   // x of goal you attack

  // ─── Kick the ball from a player ─────────────────────────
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
    // Goalkeepers: hold the line, track the ball's vertical position.
    if (p.role === 'GK') {
      // Stand on the angle between the ball and the goal centre so the
      // keeper covers the shooting lane, anticipating ball movement.
      const gline = p.team === HOME ? PAD : W - PAD;
      const aimBx = ball.x + ball.vx * 0.08;
      const aimBy = ball.y + ball.vy * 0.08;
      const d = norm(aimBx - gline, aimBy - H / 2);
      let tx = gline + d.x * 30;
      let ty = H / 2 + d.y * 58;
      // Rush out to smother a genuinely loose ball close to goal.
      const near = dist(p.x, p.y, ball.x, ball.y) < 80;
      if (owner !== p && near && ball.owner == null) {
        tx = aimBx; ty = aimBy;
      }
      tx = p.team === HOME ? clamp(tx, PAD - 6, PAD + 80) : clamp(tx, W - PAD - 80, W - PAD + 6);
      ty = clamp(ty, GOAL_TOP + 8, GOAL_BOT - 8);
      const dir = norm(tx - p.x, ty - p.y);
      steer(p, dir.x * GK_SPEED, dir.y * GK_SPEED, dt);
      if (owner === p) {
        // Clear the ball upfield toward the centre (avoid caroms into own net).
        const goalx = targetGoalX(p.team);
        const aimY = H / 2 + (Math.random() - 0.5) * 140;
        kick(p, goalx - p.x, (aimY - p.y) * 0.5, GK_CLEAR);
      }
      return;
    }

    const toGoalX = targetGoalX(p.team);

    if (owner === p) {
      // Carrier: drive toward the opponent goal, shoot when in range.
      const goalY = H / 2 + (Math.random() - 0.5) * (GOAL_H - 60);
      const dGoal = dist(p.x, p.y, toGoalX, H / 2);
      const dir = norm(toGoalX - p.x, goalY - p.y);
      steer(p, dir.x * AI_SPEED, dir.y * AI_SPEED, dt);
      // Take a deliberate shot from range (rate-limited by shotCd),
      // aiming for the corners so a static keeper can be beaten.
      if (dGoal < 235 && p.shotCd <= 0) {
        const corner = Math.random() < 0.5 ? GOAL_TOP + 22 : GOAL_BOT - 22;
        const aimY = corner + (Math.random() - 0.5) * 40;
        const aim = norm(toGoalX - p.x, aimY - p.y);
        kick(p, aim.x, aim.y, SHOT_POWER * 0.85);
        p.shotCd = 0.55;
      }
      return;
    }

    // Decide whether this player should chase the loose ball.
    // Only the nearest teammate to the ball chases; others hold shape.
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
      // Hold a dynamic formation slot that shifts with the ball.
      const base = slotPos(p.team, p.slot);
      const pull = p.role === 'ST' ? 0.45 : (p.role === 'MID' ? 0.32 : 0.18);
      const tx = base.x + (ball.x - base.x) * pull;
      const ty = base.y + (ball.y - base.y) * pull;
      const dir = norm(tx - p.x, ty - p.y);
      const dd = dist(p.x, p.y, tx, ty);
      const sp = Math.min(AI_SPEED, dd * 4); // ease to a stop at the slot
      steer(p, dir.x * sp, dir.y * sp, dt);
    }
  }

  // ─── User-controlled active player ───────────────────────
  function updateUser(p, owner, dt) {
    const dir = inputDir();
    const sprint = keys['shift'];
    const sp = sprint ? USER_SPRINT : USER_SPEED;
    steer(p, dir.x * sp, dir.y * sp, dt);

    if (kickQueued && owner === p) {
      const toGoalX = targetGoalX(p.team);
      const inFinalThird = p.team === HOME ? p.x > W * 0.55 : p.x < W * 0.45;
      if (inFinalThird) {
        // Shoot: always on target horizontally; the corner is chosen by the
        // direction you're facing (flick up/down before pressing to aim).
        const horiz = toGoalX - p.x;
        const vert = p.fy * Math.abs(horiz) * 0.85;
        kick(p, horiz, vert, SHOT_POWER);
      } else {
        // Pass / clear in the direction you're facing.
        kick(p, p.fx, p.fy, SHOT_POWER * 0.9);
      }
    }
  }

  // ─── Separate overlapping players (light push) ───────────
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

  // ─── Ball physics ────────────────────────────────────────
  function updateBall(owner, dt) {
    if (ball.lock > 0) ball.lock -= dt;

    if (owner && ball.lock <= 0) {
      // Dribble: glue ball just ahead of the owner in their facing dir.
      ball.owner = owner;
      ball.x = owner.x + owner.fx * (PLAYER_R + BALL_R + 1);
      ball.y = owner.y + owner.fy * (PLAYER_R + BALL_R + 1);
      ball.vx = owner.vx;
      ball.vy = owner.vy;
    } else {
      ball.owner = null;
      // Friction
      const f = Math.pow(BALL_FRICTION, dt);
      ball.vx *= f; ball.vy *= f;
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;

      // Goal detection (before wall bounce on left/right).
      const inMouth = ball.y > GOAL_TOP && ball.y < GOAL_BOT;
      if (ball.x <= WALL_L) {
        if (inMouth) { onGoal(AWAY); return; }      // ball in left net → AWAY scores
        ball.x = WALL_L; ball.vx = Math.abs(ball.vx) * 0.55;
      } else if (ball.x >= WALL_R) {
        if (inMouth) { onGoal(HOME); return; }       // ball in right net → HOME scores
        ball.x = WALL_R; ball.vx = -Math.abs(ball.vx) * 0.55;
      }
      // Top / bottom walls always bounce.
      if (ball.y <= WALL_T) { ball.y = WALL_T; ball.vy = Math.abs(ball.vy) * 0.6; }
      else if (ball.y >= WALL_B) { ball.y = WALL_B; ball.vy = -Math.abs(ball.vy) * 0.6; }
    }
  }

  // ─── Goal! ───────────────────────────────────────────────
  let lastScorer = HOME;
  function onGoal(team) {
    score[team]++;
    lastScorer = team;
    document.getElementById('scoreHome').textContent = score[HOME];
    document.getElementById('scoreAway').textContent = score[AWAY];
    state = 'celebrate';
    celebrateT = 1.5;

    const ov = document.getElementById('overlayGoal');
    document.getElementById('goalWord').textContent = 'TOOOR!';
    document.getElementById('goalBy').textContent = TEAM_NAMES[team];
    ov.classList.remove('is-hidden');
  }

  // ─── Match clock ─────────────────────────────────────────
  function fmtClock(s) {
    s = Math.max(0, Math.ceil(s));
    const m = Math.floor(s / 60);
    const ss = s % 60;
    return String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
  }
  function updateClockUI() {
    const el = document.getElementById('clock');
    el.textContent = fmtClock(timeLeft);
    el.classList.toggle('is-low', timeLeft <= 15);
  }

  // ─── End of match ────────────────────────────────────────
  function endMatch() {
    state = 'end';
    const ov = document.getElementById('overlayEnd');
    document.getElementById('endResult').textContent = score[HOME] + ' : ' + score[AWAY];
    let label, team;
    if (score[HOME] > score[AWAY]) { label = 'SIEG'; team = TEAM_NAMES[HOME] + ' gewinnt'; }
    else if (score[AWAY] > score[HOME]) { label = 'NIEDERLAGE'; team = TEAM_NAMES[AWAY] + ' gewinnt'; }
    else { label = 'UNENTSCHIEDEN'; team = 'Kein Sieger'; }
    document.getElementById('endLabel').textContent = label;
    document.getElementById('endTeam').textContent = team;
    ov.classList.remove('is-hidden');
  }

  // ─── Main update ─────────────────────────────────────────
  function update(dt) {
    if (state === 'celebrate') {
      celebrateT -= dt;
      if (celebrateT <= 0) {
        document.getElementById('overlayGoal').classList.add('is-hidden');
        // Conceding team kicks off.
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

    kickQueued = false; // consume the edge each frame
  }

  // ─── Rendering ───────────────────────────────────────────
  function drawPitch() {
    // Grass with mowing stripes.
    const stripes = 10;
    const sw = W / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#1f8f43' : '#1c8540';
      ctx.fillRect(i * sw, 0, sw + 1, H);
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 3;

    // Outer boundary
    ctx.strokeRect(PAD, PAD, W - PAD * 2, H - PAD * 2);

    // Halfway line
    ctx.beginPath();
    ctx.moveTo(W / 2, PAD); ctx.lineTo(W / 2, H - PAD); ctx.stroke();

    // Centre circle + spot
    ctx.beginPath(); ctx.arc(W / 2, H / 2, 66, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath(); ctx.arc(W / 2, H / 2, 4, 0, Math.PI * 2); ctx.fill();

    // Penalty boxes
    const boxH = 280, boxW = 110;
    const byTop = (H - boxH) / 2;
    ctx.strokeRect(PAD, byTop, boxW, boxH);
    ctx.strokeRect(W - PAD - boxW, byTop, boxW, boxH);
    // Six-yard boxes
    const sbH = 150, sbW = 46;
    const sbTop = (H - sbH) / 2;
    ctx.strokeRect(PAD, sbTop, sbW, sbH);
    ctx.strokeRect(W - PAD - sbW, sbTop, sbW, sbH);

    // Goals (nets)
    drawGoal(true);
    drawGoal(false);
  }

  function drawGoal(left) {
    const depth = 22;
    const x0 = left ? PAD - depth : W - PAD;
    ctx.save();
    // Net background
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(x0, GOAL_TOP, depth, GOAL_H);
    // Net grid
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (let gx = x0; gx <= x0 + depth; gx += 6) {
      ctx.beginPath(); ctx.moveTo(gx, GOAL_TOP); ctx.lineTo(gx, GOAL_BOT); ctx.stroke();
    }
    for (let gy = GOAL_TOP; gy <= GOAL_BOT; gy += 8) {
      ctx.beginPath(); ctx.moveTo(x0, gy); ctx.lineTo(x0 + depth, gy); ctx.stroke();
    }
    // Posts
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    const px = left ? PAD : W - PAD;
    ctx.beginPath();
    ctx.moveTo(px, GOAL_TOP); ctx.lineTo(px, GOAL_BOT); ctx.stroke();
    ctx.restore();
  }

  function drawPlayer(p, isActive) {
    const c = COLORS[p.team];
    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath(); ctx.ellipse(p.x, p.y + PLAYER_R - 2, PLAYER_R, PLAYER_R * 0.5, 0, 0, Math.PI * 2); ctx.fill();

    // Active highlight ring
    if (isActive) {
      ctx.strokeStyle = '#16e08a';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 6, 0, Math.PI * 2); ctx.stroke();
      // chevron above
      ctx.fillStyle = '#16e08a';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - PLAYER_R - 12);
      ctx.lineTo(p.x - 6, p.y - PLAYER_R - 21);
      ctx.lineTo(p.x + 6, p.y - PLAYER_R - 21);
      ctx.closePath(); ctx.fill();
    }

    // Body
    const grad = ctx.createLinearGradient(p.x, p.y - PLAYER_R, p.x, p.y + PLAYER_R);
    grad.addColorStop(0, c.fill); grad.addColorStop(1, c.dark);
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.stroke();

    // GK marker
    if (p.role === 'GK') {
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R - 4, 0, Math.PI * 2); ctx.fill();
    }

    // Number
    ctx.fillStyle = c.text;
    ctx.font = '700 12px Oswald, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(p.number), p.x, p.y + 0.5);
  }

  function drawBall() {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(ball.x, ball.y + BALL_R - 1, BALL_R, BALL_R * 0.5, 0, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.stroke();
    // pentagon dot
    ctx.fillStyle = '#222';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, 2.4, 0, Math.PI * 2); ctx.fill();
  }

  function render() {
    drawPitch();
    // Draw players sorted by y for a touch of depth.
    const sorted = players.map((p, i) => ({ p, i })).sort((a, b) => a.p.y - b.p.y);
    sorted.forEach(({ p, i }) => drawPlayer(p, i === activeId && state === 'play'));
    drawBall();
  }

  // ─── Loop ────────────────────────────────────────────────
  function frame(ts) {
    if (!lastTs) lastTs = ts;
    let dt = (ts - lastTs) / 1000;
    lastTs = ts;
    if (dt > 0.05) dt = 0.05; // clamp big gaps (tab switch)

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
    resetPositions(HOME); // home kicks off
    document.getElementById('overlayMenu').classList.add('is-hidden');
    document.getElementById('overlayEnd').classList.add('is-hidden');
    document.getElementById('overlayGoal').classList.add('is-hidden');
    kickQueued = false;
    state = 'play';
  }

  document.getElementById('btnStart').addEventListener('click', startMatch);
  document.getElementById('btnReplay').addEventListener('click', startMatch);

  // Boot: build a static scene behind the menu, then run the loop.
  buildTeams();
  resetPositions(HOME);
  updateClockUI();
  requestAnimationFrame(frame);
})();
