// Kockové bomby – minihra v štýle bombového bludiska (spoločná pre server aj prehliadač)
(function (root) {
  'use strict';

  const COLS = 15, ROWS = 13, T = 2;            // mriežka 15 × 13 políčok, políčko = 2 jednotky
  const ROUNDS = 3, ROUND_TIME = 90, INTRO_TIME = 3, BREAK_TIME = 4, END_TIME = 10, MAX_PLAYERS = 4;
  const FUSE = 2.4, FLAME_T = 0.6, R = 0.62, BASE_SPEED = 5;
  const CORNERS = [[1, 1], [13, 1], [1, 11], [13, 11]];
  const PU = ['bomb', 'fire', 'speed'];          // +1 bomba, +1 dosah, rýchlosť

  const tx = (c) => (c - (COLS - 1) / 2) * T;   // stred políčka vo svete
  const tz = (r) => (r - (ROWS - 1) / 2) * T;
  const cOf = (x) => Math.round(x / T + (COLS - 1) / 2);
  const rOf = (z) => Math.round(z / T + (ROWS - 1) / 2);
  const r2 = (v) => Math.round(v * 100) / 100;
  const approach = (v, t, a) => v < t ? Math.min(t, v + a) : Math.max(t, v - a);
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  function BombGame(opts) {
    this.lobbyMode = !!(opts && opts.lobby);
    this.ownerId = 0;
    this.players = new Map();
    this.time = 0; this.events = []; this.nextId = 1; this.nextObj = 1;
    this.phase = 'idle'; this.phaseT = 0; this.round = 0; this.results = null; this.pause = null;
    this.bombs = []; this.flames = []; this.pups = [];
    this.newGrid();
  }
  const G = BombGame.prototype;
  G.ev = function (e) { this.events.push(e); };

  G.newGrid = function () {
    const g = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      let ch = '.';
      if (r === 0 || c === 0 || r === ROWS - 1 || c === COLS - 1 || (r % 2 === 0 && c % 2 === 0)) ch = '#';
      else if (Math.random() < 0.72) ch = 'b';
      g.push(ch);
    }
    for (const [c, r] of CORNERS) for (const [dc, dr] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const cc = c + dc, rr = r + dr;
      if (g[rr * COLS + cc] === 'b') g[rr * COLS + cc] = '.';
    }
    this.grid = g; this.bombs = []; this.flames = []; this.pups = [];
  };
  G.at = function (c, r) { return (c < 0 || r < 0 || c >= COLS || r >= ROWS) ? '#' : this.grid[r * COLS + c]; };
  G.bombAt = function (c, r) { return this.bombs.find(b => b.c === c && b.r === r); };

  G.freeHeroes = function () {
    const used = new Set([...this.players.values()].map(p => p.hero));
    return [0, 1, 2, 3, 4].filter(h => !used.has(h));
  };
  G.addPlayer = function (name, hero, bot) {
    const p = { id: this.nextId++, name, hero, bot: !!bot, kos: 0, deaths: 0, keys: 0, seq: 0, ai: { t: 0, path: null } };
    const used = new Set([...this.players.values()].map(q => q.slot));
    p.slot = [0, 1, 2, 3].find(i => !used.has(i)); if (p.slot === undefined) p.slot = 0;
    this.respawn(p);
    this.players.set(p.id, p);
    this.ev({ e: 'join', id: p.id, name: p.name });
    if (!bot && this.lobbyMode && !this.players.has(this.ownerId)) this.ownerId = p.id;
    if (this.phase === 'idle') { if (this.lobbyMode) this.toLobby(); else this.startMatch(); }
    return p;
  };
  G.removePlayer = function (id) {
    const p = this.players.get(id); if (!p) return;
    this.players.delete(id);
    this.ev({ e: 'leave', id, name: p.name });
    const left = [...this.players.values()].filter(q => !q.bot);
    if (!left.length) { this.phase = 'idle'; this.pause = null; this.ownerId = 0; return; }
    if (this.lobbyMode) {
      if (id === this.ownerId) { this.ownerId = left.reduce((m, q) => Math.min(m, q.id), Infinity); this.ev({ e: 'owner', id: this.ownerId }); }
      if (left.length < 2 && this.phase !== 'lobby' && this.phase !== 'end') { this.toLobby(); this.ev({ e: 'aborted' }); }
    }
  };
  G.respawn = function (p) {
    const [c, r] = CORNERS[p.slot] || CORNERS[0];
    p.x = tx(c); p.z = tz(r); p.facing = 0; p.dead = false; p.respawnT = 0;
    p.maxBombs = 1; p.range = 2; p.speed = BASE_SPEED; p.pass = new Set(); p.inv = 1; p.placeT = 0;
  };

  // ---- kolá ----
  G.toLobby = function () {
    this.phase = 'lobby'; this.phaseT = 0; this.round = 0; this.pause = null;
    this.newGrid();
    for (const p of this.players.values()) this.respawn(p);
    this.ev({ e: 'lobby' });
  };
  G.startGame = function (id) {
    if (!this.lobbyMode || this.phase !== 'lobby' || id !== this.ownerId) return;
    if ([...this.players.values()].filter(q => !q.bot).length < 2) return;
    this.startMatch();
  };
  G.startMatch = function () {
    for (const p of this.players.values()) { p.kos = 0; p.deaths = 0; }
    this.round = 1; this.results = null; this.startRound();
  };
  G.startRound = function () {
    this.newGrid();
    for (const p of this.players.values()) { this.respawn(p); p.keys = p.bot ? 0 : p.keys; }
    this.phase = 'intro'; this.phaseT = INTRO_TIME;
    this.ev({ e: 'round', r: this.round, map: 0 });
  };
  G.standings = function () {
    return [...this.players.values()]
      .map(p => ({ id: p.id, name: p.name, hero: p.hero, kos: p.kos, deaths: p.deaths, bot: p.bot ? 1 : 0 }))
      .sort((a, b) => b.kos - a.kos || a.deaths - b.deaths);
  };
  G.endRound = function (winner) {
    if (winner) { winner.kos++; this.ev({ e: 'bwin', id: winner.id, name: winner.name }); }
    else this.ev({ e: 'bdraw' });
    if (this.round < ROUNDS) { this.phase = 'break'; this.phaseT = BREAK_TIME; this.ev({ e: 'roundEnd', r: this.round, st: this.standings() }); }
    else {
      this.phase = 'end'; this.phaseT = END_TIME;
      const st = this.standings(), best = st[0];
      const w = best ? st.filter(q => q.kos === best.kos && q.deaths === best.deaths).map(q => q.id) : [];
      this.results = { st, w };
      this.ev({ e: 'matchEnd', st, w });
    }
  };
  G.updatePhase = function (dt) {
    if (this.phase === 'idle' || this.phase === 'lobby') return;
    this.phaseT -= dt;
    if (this.phase === 'fight') {
      const alive = [...this.players.values()].filter(p => !p.dead);
      if (this.players.size > 1 && alive.length <= 1) { this.endRound(alive[0] || null); return; }
      if (this.phaseT <= 0) { this.endRound(null); return; }
      return;
    }
    if (this.phaseT > 0) return;
    if (this.phase === 'intro') { this.phase = 'fight'; this.phaseT = ROUND_TIME; this.ev({ e: 'fight', r: this.round }); }
    else if (this.phase === 'break') { this.round++; this.startRound(); }
    else if (this.phase === 'end') { if (this.lobbyMode) this.toLobby(); else this.startMatch(); }
  };

  G.togglePause = function (id) {
    const p = this.players.get(id); if (!p) return;
    if (!this.pause) { this.pause = { by: id, name: p.name, c: 0 }; for (const q of this.players.values()) if (!q.bot) q.keys = 0; this.ev({ e: 'pause', id, name: p.name }); }
    else if (this.pause.c === 0) { this.pause.c = 3; this.ev({ e: 'resume', id, name: p.name }); }
    else { this.pause.c = 0; this.pause.by = id; this.pause.name = p.name; this.ev({ e: 'pause', id, name: p.name }); }
  };
  G.input = function (id, keys) { const p = this.players.get(id); if (p) p.keys = keys & 31; };
  G.action = function (id) {   // akákoľvek akcia (úder, kop, skok, bomba) = polož bombu
    const p = this.players.get(id);
    if (!p || p.dead || this.pause || (this.phase !== 'fight' && this.phase !== 'lobby')) return;
    this.placeBomb(p);
  };

  // ---- bomby a plamene ----
  G.placeBomb = function (p) {
    const c = cOf(p.x), r = rOf(p.z);
    if (this.at(c, r) !== '.' || this.bombAt(c, r)) return;
    if (this.bombs.filter(b => b.o === p.id).length >= p.maxBombs) return;
    const b = { id: this.nextObj++, c, r, t: FUSE, range: p.range, o: p.id };
    this.bombs.push(b); p.pass.add(b.id); p.seq++; p.placeT = 0.3;
    this.ev({ e: 'bplace', id: p.id });
  };
  // políčka, ktoré zasiahne výbuch bomby (bez zmeny mriežky)
  G.blast = function (b) {
    const out = [[b.c, b.r]];
    for (const [dc, dr] of DIRS) for (let i = 1; i <= b.range; i++) {
      const c = b.c + dc * i, r = b.r + dr * i, ch = this.at(c, r);
      if (ch === '#') break;
      out.push([c, r]);
      if (ch === 'b') break;
    }
    return out;
  };
  G.explode = function (b) {
    this.bombs = this.bombs.filter(x => x !== b);
    this.ev({ e: 'boom', x: r2(tx(b.c)), y: 0.8, z: r2(tz(b.r)) });
    const add = (c, r, d) => this.flames.push({ c, r, t: FLAME_T, d });
    add(b.c, b.r, 'c');
    for (const [dc, dr] of DIRS) for (let i = 1; i <= b.range; i++) {
      const c = b.c + dc * i, r = b.r + dr * i, ch = this.at(c, r);
      if (ch === '#') break;
      add(c, r, dc ? 'h' : 'v');
      if (ch === 'b') {   // rozbitá kocka – niekedy z nej vypadne vylepšenie
        this.grid[r * COLS + c] = '.';
        if (Math.random() < 0.32) this.pups.push({ id: this.nextObj++, c, r, t: PU[Math.floor(Math.random() * PU.length)], safe: FLAME_T + 0.05 });
        break;
      }
      const other = this.bombAt(c, r); if (other) other.t = Math.min(other.t, 0.06);   // reťazová reakcia
      this.pups = this.pups.filter(u => !(u.c === c && u.r === r && !(u.safe > 0)));
    }
  };

  // ---- pohyb po mriežke ----
  G.solid = function (p, c, r) {
    if (this.at(c, r) !== '.') return true;
    const b = this.bombAt(c, r);
    return !!(b && !p.pass.has(b.id));
  };
  G.moveAxis = function (p, ax, dir, dist) {
    // zarovná sa do stredu riadka/stĺpca a potom ide, kým nenarazí
    if (ax === 'x') {
      const r = rOf(p.z), cz = tz(r), off = p.z - cz;
      if (Math.abs(off) > 0.05) {
        const nc = cOf(p.x + dir * (T / 2 + 0.05));
        if (!this.solid(p, nc, r) || Math.abs(off) > T * 0.25) { p.z = approach(p.z, cz, dist); if (Math.abs(off) > 0.35) return false; }
      }
      let nx = p.x + dir * dist;
      const lead = cOf(nx + dir * R);
      if (lead !== cOf(p.x) && this.solid(p, lead, r)) nx = tx(lead) - dir * (T / 2 + R);
      const moved = Math.abs(nx - p.x) > 1e-4; p.x = nx; return moved;
    } else {
      const c = cOf(p.x), cx = tx(c), off = p.x - cx;
      if (Math.abs(off) > 0.05) {
        const nr = rOf(p.z + dir * (T / 2 + 0.05));
        if (!this.solid(p, c, nr) || Math.abs(off) > T * 0.25) { p.x = approach(p.x, cx, dist); if (Math.abs(off) > 0.35) return false; }
      }
      let nz = p.z + dir * dist;
      const lead = rOf(nz + dir * R);
      if (lead !== rOf(p.z) && this.solid(p, c, lead)) nz = tz(lead) - dir * (T / 2 + R);
      const moved = Math.abs(nz - p.z) > 1e-4; p.z = nz; return moved;
    }
  };

  G.updatePlayer = function (p, dt) {
    if (p.dead) {
      if (this.phase === 'lobby') { p.respawnT -= dt; if (p.respawnT <= 0) this.respawn(p); }
      return;
    }
    p.inv = Math.max(0, p.inv - dt); p.placeT = Math.max(0, p.placeT - dt);
    const k = p.keys;
    const mx = ((k & 8) ? 1 : 0) - ((k & 4) ? 1 : 0), mz = ((k & 2) ? 1 : 0) - ((k & 1) ? 1 : 0);
    const dist = p.speed * dt;
    if (mx || mz) {
      let moved = false;
      if (mx) moved = this.moveAxis(p, 'x', mx, dist);
      if (mz && !moved) this.moveAxis(p, 'z', mz, dist);
      p.facing = Math.atan2(mx, mz);
    }
    // bombu, z ktorej už odišiel, už nemôže prejsť
    for (const id of [...p.pass]) {
      const b = this.bombs.find(x => x.id === id);
      if (!b || Math.abs(p.x - tx(b.c)) > T / 2 + R - 0.05 || Math.abs(p.z - tz(b.r)) > T / 2 + R - 0.05) p.pass.delete(id);
    }
    const c = cOf(p.x), r = rOf(p.z);
    const u = this.pups.find(q => q.c === c && q.r === r);
    if (u) {
      if (u.t === 'bomb') p.maxBombs = Math.min(6, p.maxBombs + 1);
      else if (u.t === 'fire') p.range = Math.min(8, p.range + 1);
      else p.speed = Math.min(BASE_SPEED + 3.2, p.speed + 0.8);
      this.pups = this.pups.filter(q => q !== u);
      this.ev({ e: 'bpick', id: p.id, it: u.t, x: r2(tx(c)), z: r2(tz(r)) });
    }
    if (p.inv <= 0 && this.flames.some(f => f.c === c && f.r === r)) {
      p.dead = true; p.deaths++; p.respawnT = 2; p.keys = p.bot ? 0 : p.keys;
      const f = this.lastBlastOwner(c, r);
      this.ev({ e: 'ko', id: p.id, by: f && f !== p.id && this.players.has(f) ? f : 0, x: r2(p.x), y: 0.5, z: r2(p.z), ring: 0 });
    }
  };
  G.lastBlastOwner = function (c, r) {
    const f = this.flames.find(q => q.c === c && q.r === r);
    return f ? f.o : 0;
  };

  // ---- roboti ----
  G.dangerMap = function (extra) {
    const d = new Uint8Array(COLS * ROWS);
    for (const f of this.flames) d[f.r * COLS + f.c] = 2;
    const list = extra ? this.bombs.concat([extra]) : this.bombs;
    for (const b of list) for (const [c, r] of this.blast(b)) if (!d[r * COLS + c]) d[r * COLS + c] = 1;
    return d;
  };
  G.bfs = function (p, sc, sr, goal, danger, avoidDanger) {
    const prev = new Int16Array(COLS * ROWS).fill(-1), seen = new Uint8Array(COLS * ROWS);
    const q = [sr * COLS + sc]; seen[q[0]] = 1;
    while (q.length) {
      const i = q.shift(), c = i % COLS, r = (i / COLS) | 0;
      if (goal(c, r, i)) {
        const path = []; let j = i;
        while (j !== sr * COLS + sc) { path.unshift(j); j = prev[j]; }
        return path;
      }
      if (path_len(prev, i, sr * COLS + sc) > 20) continue;
      for (const [dc, dr] of DIRS) {
        const nc = c + dc, nr = r + dr, ni = nr * COLS + nc;
        if (seen[ni] || this.at(nc, nr) !== '.' || this.bombAt(nc, nr)) continue;
        if (danger[ni] === 2 || (avoidDanger && danger[ni])) continue;
        seen[ni] = 1; prev[ni] = i; q.push(ni);
      }
    }
    return null;
  };
  function path_len(prev, i, start) { let n = 0; while (i !== start && i >= 0 && n < 30) { i = prev[i]; n++; } return n; }

  G.botThink = function (p, dt) {
    const ai = p.ai;
    if (p.dead) { p.keys = 0; return; }
    ai.t -= dt;
    const c = cOf(p.x), r = rOf(p.z);
    // ide po ceste k ďalšiemu políčku
    const steer = () => {
      if (!ai.path || !ai.path.length) { p.keys = 0; return; }
      const i = ai.path[0], nc = i % COLS, nr = (i / COLS) | 0;
      const dx = tx(nc) - p.x, dz = tz(nr) - p.z;
      if (Math.abs(dx) < 0.25 && Math.abs(dz) < 0.25) { ai.path.shift(); return steer(); }
      let k = 0;
      if (Math.abs(dx) > 0.2) k |= dx > 0 ? 8 : 4; else if (Math.abs(dz) > 0.2) k |= dz > 0 ? 2 : 1;
      p.keys = k;
    };
    if (ai.t > 0) { steer(); return; }
    ai.t = 0.12 + Math.random() * 0.12;
    const danger = this.dangerMap();
    const here = r * COLS + c;
    if (danger[here]) {   // uteká do bezpečia
      ai.path = this.bfs(p, c, r, (cc, rr, i) => !danger[i], danger, false) || ai.path;
      steer(); return;
    }
    const enemies = [...this.players.values()].filter(q => q !== p && !q.dead);
    const myBombs = this.bombs.filter(b => b.o === p.id).length;
    // má zmysel položiť bombu?
    let want = false;
    for (const [dc, dr] of DIRS) if (this.at(c + dc, r + dr) === 'b') want = true;
    const fake = { c, r, range: p.range };
    const hits = this.blast(fake);
    for (const e of enemies) if (hits.some(([hc, hr]) => hc === cOf(e.x) && hr === rOf(e.z))) want = true;
    if (want && myBombs < p.maxBombs && !this.bombAt(c, r) && Math.random() < 0.85) {
      const d2 = this.dangerMap(fake);
      const esc = this.bfs(p, c, r, (cc, rr, i) => !d2[i], d2, false);
      if (esc && esc.length <= 5) { this.placeBomb(p); ai.path = esc; ai.t = 0.05; steer(); return; }
    }
    // cieľ: vylepšenie, kocka na rozbitie alebo súper
    const goal = (cc, rr, i) => {
      if (this.pups.some(u => u.c === cc && u.r === rr)) return true;
      for (const [dc, dr] of DIRS) if (this.at(cc + dc, rr + dr) === 'b') return Math.random() < 0.9;
      return enemies.some(e => Math.abs(cOf(e.x) - cc) + Math.abs(rOf(e.z) - rr) <= 1);
    };
    const path = this.bfs(p, c, r, (cc, rr, i) => (cc !== c || rr !== r) && goal(cc, rr, i), danger, true);
    ai.path = path || null;
    if (!path && Math.random() < 0.5) {   // nič nevidí – kúsok sa poprechádza
      const opts = DIRS.filter(([dc, dr]) => this.at(c + dc, r + dr) === '.' && !this.bombAt(c + dc, r + dr) && !danger[(r + dr) * COLS + c + dc]);
      if (opts.length) { const [dc, dr] = opts[Math.floor(Math.random() * opts.length)]; ai.path = [(r + dr) * COLS + c + dc]; }
    }
    steer();
  };

  G.step = function (dt) {
    if (this.pause) {
      const humans = [...this.players.values()].filter(q => !q.bot).length;
      if (!humans) this.pause = null;
      else if (this.pause.c > 0) { this.pause.c -= dt; if (this.pause.c <= 0) { this.pause = null; this.ev({ e: 'go' }); } return; }
      else { if (!this.players.has(this.pause.by)) { this.pause.c = 3; this.ev({ e: 'resume', id: 0, name: '' }); } return; }
    }
    this.time += dt;
    this.updatePhase(dt);
    if (this.phase !== 'fight' && this.phase !== 'lobby') return;
    for (const b of this.bombs) b.t -= dt;
    let guard = 0;
    while (guard++ < 40) {
      const b = this.bombs.find(x => x.t <= 0);
      if (!b) break;
      const before = this.flames.length;
      this.explode(b);
      for (let i = before; i < this.flames.length; i++) this.flames[i].o = b.o;
    }
    for (const f of this.flames) f.t -= dt;
    this.flames = this.flames.filter(f => f.t > 0);
    for (const u of this.pups) if (u.safe > 0) u.safe -= dt;
    for (const p of this.players.values()) if (p.bot) this.botThink(p, dt);
    for (const p of this.players.values()) this.updatePlayer(p, dt);
  };

  G.snapshot = function () {
    const p = [], r = [];
    for (const q of this.players.values()) {
      p.push([q.id, r2(q.x), 0, r2(q.z), r2(q.facing), q.dead ? 0 : 100, q.placeT > 0 ? 'place' : '', q.seq,
        0, 0, q.dead ? 1 : 0, q.inv > 0 ? 1 : 0, 0, 0, 0, q.speed > BASE_SPEED ? 1 : 0]);
      r.push({ id: q.id, name: q.name, hero: q.hero, kos: q.kos, deaths: q.deaths, bot: q.bot ? 1 : 0 });
    }
    const st = [...this.players.values()].map(q => [q.id, q.maxBombs, q.range, Math.round((q.speed - BASE_SPEED) / 0.8)]);
    const b = {
      grid: this.grid.join(''),
      bombs: this.bombs.map(x => [x.id, x.c, x.r, r2(x.t)]),
      fl: this.flames.map(f => [f.c, f.r, f.d === 'c' ? 0 : f.d === 'h' ? 1 : 2]),
      pu: this.pups.map(u => [u.id, u.c, u.r, PU.indexOf(u.t)]),
      st,
    };
    const out = { t: 's', p, r, ev: this.events, it: [], pr: [], b,
      g: { ph: this.phase, own: this.ownerId, lb: this.lobbyMode ? 1 : 0, mode: 'bomb', t: r2(Math.max(0, this.phaseT)), r: this.round, n: ROUNDS, map: 0, res: this.phase === 'end' ? this.results : null },
      pz: this.pause ? { n: this.pause.name, c: r2(Math.max(0, this.pause.c)) } : null };
    this.events = [];
    return out;
  };

  const API = { BombGame, COLS, ROWS, T, PU, ROUNDS, ROUND_TIME, MAX_PLAYERS, tx, tz };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.KHB = API;
})(typeof window !== 'undefined' ? window : this);
