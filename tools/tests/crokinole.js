'use strict';
// Crokinole: the round board, its rings, pegs, ditch and 20 hole run on the shared table
// physics in www/lib/cue.js; the rules (must-hit, the open-board 15 rule, the 20, the
// shooting line, difference scoring, first to 100) live in the engine and are checked here.
module.exports = function (T) {
  const { ok, head, fs, path, vm, ROOT } = T;
  function testCrokinole() {
    head('Crokinole');
    const t0 = Date.now();
    const file = path.join(ROOT, 'www/games/crokinole/index.html');
    ok(fs.existsSync(file), 'the Crokinole page exists');
    if (!fs.existsSync(file)) return;
    const html = fs.readFileSync(file, 'utf8');
    const sandbox = { self: {}, module: { exports: {} }, console };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'www/lib/cue.js'), 'utf8'), sandbox, { filename: 'cue.js' });
    const m = html.match(/\/\* ==== ENGINE START ==== \*\/([\s\S]*?)\/\* ==== ENGINE END ==== \*\//);
    ok(!!m, 'the Crokinole page has an engine block');
    if (!m) return;
    vm.runInContext(m[1], sandbox, { filename: 'crokinole-engine.js' });
    const Cue = sandbox.self.ChoganCue, E = sandbox.module.exports(Cue);
    const lcg = (seed) => { let x = seed >>> 0 || 1; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; };
    const near = (a, b, e) => Math.abs(a - b) <= (e || 1e-6);

    // The board: eight pegs on the 15 line, nothing on it, twelve discs a side, bottom first
    const B = E.board();
    ok(E.PEGS.length === 8 && E.PEGS.every((p) => near(Math.hypot(p.x, p.y), E.R15)), 'eight pegs stand on the 15 line');
    ok(E.R15 < E.R10 && E.R10 < E.R5 && E.R5 < E.R_EDGE && E.RD > E.R_HOLE * 0.8, 'the rings run 15 inside 10 inside 5 inside the edge, and a disc is about the size of the hole');
    ok(B.b.length === 0 && B.left[0] === 12 && B.left[1] === 12 && B.turn === 0 && B.score[0] === 0 && B.round === 1, 'a new game: empty board, twelve discs each, the bottom side first');

    // The quarter: the disc stays wholly inside its side's quarter, and u reads back from a point
    let inside = true, round = true;
    for (let t = 0; t < 2; t++) for (let u = -1; u <= 1.0001; u += 0.25) {
      const p = E.at(t, u), a = Math.atan2(p.y, p.x), off = Math.abs(Math.atan2(Math.sin(a - E.HOME[t]), Math.cos(a - E.HOME[t])));
      if (off > Math.PI / 4 + 1e-9 || !near(Math.hypot(p.x, p.y), E.R5)) inside = false;
      if (!near(E.uOf(t, p.x, p.y), u, 1e-9)) round = false;
    }
    ok(inside && round, 'every spot on a quarter keeps the disc\'s centre inside it (half the disc may go over the quarter line), on the shooting line, and a finger there reads back the same spot');
    ok(near(Math.abs(Math.atan2(E.at(0, 1).y, E.at(0, 1).x) - E.HOME[0]), Math.PI / 4), 'at the end of its quarter the disc sits centred on the quarter line');
    // the pegs stand 22.5 degrees off the quarter lines: a clear lane from the middle of each quarter into the 20
    const lane = E.ray(E.board(), E.at(0, 0).x, E.at(0, 0).y, -Math.PI / 2);
    ok(E.PEGS.every((p) => near(((Math.atan2(p.y, p.x) - Math.PI / 8) / (Math.PI / 4)) % 1, 0, 1e-9) || near(Math.abs(((Math.atan2(p.y, p.x) - Math.PI / 8) / (Math.PI / 4)) % 1), 1, 1e-9)) && !lane.peg,
      'the pegs are turned 22.5 degrees, so a shot straight from the middle of a quarter meets no peg');
    ok(E.at(0, 0).y > 0 && E.at(1, 0).y < 0, 'side 0 shoots from the bottom, side 1 from the top');

    // a board holding these discs: [side, x, y]
    const only = (list, turn) => {
      const M = E.board();
      list.forEach((d) => { const id = M.next++; M.side[id] = d[0]; M.b.push({ id: id, x: d[1], y: d[2], vx: 0, vy: 0, inPlay: true, r: E.RD, m: 1 }); });
      if (turn !== undefined) M.turn = turn;
      return M;
    };
    const blocker = only([[1, E.at(0, 0).x, E.at(0, 0).y - 3]]);
    ok(!E.canPlace(blocker, 0) && E.canPlace(blocker, 0.6) && E.shoot(blocker, 0, -Math.PI / 2, 0.5) === null, 'a disc cannot be shot from a spot another disc covers');
    ok(Math.abs(E.freeU(blocker, 0)) > 0.05 && E.canPlace(blocker, E.freeU(blocker, 0)), 'freeU finds the nearest open spot');

    // the middle of a quarter (u = 0) aimed at the 20 runs clear of every peg (checked here, so the shots below mean what they say)
    const p5 = E.at(0, 0), toMid = Math.atan2(-p5.y, -p5.x);
    const clear = E.PEGS.every((P) => {
      const dx = Math.cos(toMid), dy = Math.sin(toMid), ox = P.x - p5.x, oy = P.y - p5.y, along = ox * dx + oy * dy;
      return Math.sqrt(Math.max(0, ox * ox + oy * oy - along * along)) > E.RD + E.RP + 1;
    });
    ok(clear, 'the line from the middle of a quarter to the 20 passes every peg');

    // The disc grabbed and moved: along the line is a slide, out past the line is a shot.
    // Walked a step at a time, like a finger, and the first answer stands (as on the page).
    const walk = (t, u, deg, inward, dist) => {
      const p = E.at(t, u), rx = p.x / E.R5, ry = p.y / E.R5, a = deg * Math.PI / 180;
      const o = (inward ? -1 : 1) * Math.cos(a), s = Math.sin(a);
      for (let d = 0.5; d <= dist; d += 0.5) {
        const g = E.gesture(t, u, (rx * o - ry * s) * d, (ry * o + rx * s) * d);
        if (g) return g;
      }
      return null;
    };
    let gOk = true;
    const gBad = [];
    for (const t of [0, 1]) for (const u of [-0.9, 0, 0.9]) {
      const cases = [[90, false, 30, 'slide', 'straight along the line'], [-90, false, 30, 'slide', 'along the other way'],
        [60, false, 30, 'slide', 'along, drifting 30 degrees out'], [-60, false, 30, 'slide', 'along the other way, drifting out'],
        [60, true, 30, 'slide', 'along, drifting 30 degrees in'], [0, true, 30, 'slide', 'a pull inward'],
        [0, false, 30, 'aim', 'straight back'], [45, false, 30, 'aim', 'a 45-degree cut shot'], [-50, false, 30, 'aim', 'a 50-degree cut the other way'],
        [0, false, 5, null, 'a 5-unit wiggle out'], [90, false, 7, null, 'a 7-unit wiggle along']];
      for (const [deg, inward, dist, want, what] of cases) {
        const got = walk(t, u, deg, inward, dist);
        if (got !== want) { gOk = false; gBad.push('side ' + t + ' u=' + u + ' ' + what + ': ' + got); }
      }
    }
    ok(gOk, 'grabbing the disc: a slide along the line (even drifting 30 degrees) moves it, a pull back or a cut shot up to 50 degrees aims, a small wiggle waits' + (gBad.length ? ' (' + gBad.join('; ') + ')' : ''));

    // The 20: a shot that slides to rest at the middle drops in and counts at once
    let M = E.board();
    let s = E.run(E.shoot(M, 0, toMid, E.powerFor(E.R5)));
    let ev = E.settle(M, s);
    ok(ev.twenties[0] === 1 && M.tw[0] === 1 && M.b.length === 0 && !ev.foul && !ev.short && E.points(M)[0] === 20, 'a disc that slides into the hole is a 20 for its side, at once');
    ok(M.turn === 1 && M.left[0] === 11 && M.left[1] === 12, 'the turn passes and the shooter has one disc fewer');
    // ... but a full-power shot skims over it and runs on into the ditch
    M = E.board();
    s = E.run(E.shoot(M, 0, toMid, 1));
    ev = E.settle(M, s);
    ok(ev.twenties[0] === 0 && s.out.length === 1 && M.b.length === 0 && M.gutter.length === 1, 'a full-power shot skims over the hole and falls into the ditch on the far side');

    // The open board: a disc that stops short of the 15 ring comes off
    M = E.board();
    s = E.run(E.shoot(M, 0, toMid, E.powerFor(40)));
    ev = E.settle(M, s);
    ok(ev.open && ev.short && M.b.length === 0, 'on an empty board a disc that stops short of the 15 ring comes off');
    M = E.board();
    s = E.run(E.shoot(M, 0, toMid, E.powerFor(E.R5 - 20)));
    ev = E.settle(M, s);
    ok(!ev.short && M.b.length === 1 && E.zone(M.b[0]) === 15, 'one that reaches the 15 ring stays and scores 15');

    // Must hit: with one of theirs on the board, a shot that touches none of theirs comes off,
    // with every disc of the shooter's it moved; one that reaches theirs through our own is fair
    const dx = Math.cos(toMid), dy = Math.sin(toMid);
    const along = (d) => [p5.x + dx * d, p5.y + dy * d];
    M = only([[1, -60, -60], [0].concat(along(30))]);
    s = E.run(E.shoot(M, 0, toMid, 0.7));
    ev = E.settle(M, s);
    ok(ev.foul && !ev.hitOpp && E.onBoard(M, 0) === 0 && E.onBoard(M, 1) === 1, 'a shot that misses all of theirs comes off, and takes the disc of ours it moved with it');
    M = only([[0].concat(along(30)), [1].concat(along(45))]);
    s = E.run(E.shoot(M, 0, toMid, 0.7));
    ev = E.settle(M, s);
    ok(!ev.foul && ev.hitOpp, 'a shot that reaches theirs through our own disc is a fair hit');
    M = only([[1].concat(along(40))]);
    s = E.run(E.shoot(M, 0, toMid, 0.9));
    ev = E.settle(M, s);
    ok(!ev.foul && ev.hitOpp && s.touched[s.cid], 'a straight hit on their disc is fair');
    // a foul's own 20 does not count
    M = only([[1, -90, 60]]);
    s = E.run(E.shoot(M, 0, toMid, E.powerFor(E.R5)));
    ev = E.settle(M, s);
    ok(ev.foul && M.tw[0] === 0 && E.points(M)[0] === 0, 'a 20 made with a foul shot does not count');

    // Scoring: wholly inside a ring scores it; touching a line scores the lower ring
    const z = (r) => E.zone({ x: r, y: 0 });
    // (the painted lines have width: touching any of the paint is touching the line)
    ok(z(10) === 15 && z(E.R15 - E.RD - E.LW15 / 2) === 15 && z(E.R15 - E.RD - E.LW15 / 2 + 0.1) === 10 && z(60) === 10 && z(E.R10 - E.RD - E.LW10 / 2 + 0.1) === 5 && z(100) === 5 && z(E.R5 - E.RD - E.LW5 / 2 + 0.1) === 0,
      'a disc scores the ring it lies wholly inside, and one touching a line\'s paint scores the lower ring');
    // on the open board, touching the 15 line's paint is enough, but only just
    ok(E.reaches15({ x: E.R15 + E.RD + E.LW15 / 2 - 0.05, y: 0 }) && !E.reaches15({ x: E.R15 + E.RD + E.LW15 / 2 + 0.1, y: 0 }), 'on an open board a disc touching the paint of the 15 line has reached it');
    // a disc resting ON the shooting line is out, not just one wholly outside it
    M = only([[1, E.R5 - E.RD + 1, 0], [1].concat(along(40))]);
    s = E.shoot(M, 0, toMid, 0.3);
    E.run(s); ev = E.settle(M, s);
    ok(M.b.every((b) => Math.hypot(b.x, b.y) + E.RD <= E.R5 - E.LW5 / 2) && M.gutter.some((g) => near(g.a, 0, 0.05)), 'a disc resting on the shooting line comes off');
    // the 20 skims: a disc moving at medium speed crosses the hole's middle without dropping
    M = only([[1, dx * (2 * E.RD + 6), dy * (2 * E.RD + 6)]]);
    s = E.run(E.shoot(M, 0, toMid, E.powerFor(E.R5 + 100)));
    ev = E.settle(M, s);
    ok(ev.twenties[0] === 0 && ev.hitOpp, 'a firm shot rides over the hole to hit a disc beyond it, instead of dropping in');
    // ... and one hanging over the hole's edge, hit square, leaves the shot disc on the hole: it drops, and the hit counts
    M = only([[1, dx * (2 * E.RD + 1), dy * (2 * E.RD + 1)]]);
    s = E.run(E.shoot(M, 0, toMid, E.powerFor(E.R5 + 100)));
    ev = E.settle(M, s);
    ok(ev.twenties[0] === 1 && ev.hitOpp && !ev.foul, 'hitting a disc and dropping into the 20 in the same moment is a fair hit and a 20');
    // power: a gentle climb over most of the pull, a steep smash at the end
    let mono = true; for (let q = 0; q < 1; q += 0.01) if (!(E.curve(q + 0.01) > E.curve(q))) mono = false;
    ok(mono && E.curve(0) === 0 && near(E.curve(1), 1) && near(E.qOf(E.curve(0.37)), 0.37, 1e-4), 'the power climbs with the pull, all the way to full, and reads back');
    ok(E.qOf(E.powerFor(E.R5)) < 0.55 && E.qOf(E.powerFor(E.R5 + E.R_EDGE)) < 0.75, 'a shot to the middle needs about half the pull, to the far ditch three quarters: the rest is smash');
    // every shot wobbles a little, never much
    const wr = lcg(7); let wMax = 0, pMax = 0;
    for (let i = 0; i < 2000; i++) { const w = E.wobble(1, 0.5, wr); wMax = Math.max(wMax, Math.abs(w.angle - 1)); pMax = Math.max(pMax, Math.abs(w.power / 0.5 - 1)); }
    ok(wMax > 0 && wMax <= 3 * E.WOBBLE_AIM + 1e-9 && pMax <= 3 * E.WOBBLE_POW + 1e-9, 'every shot leaves the hand a little off in aim, under 1.5 degrees');
    // disc faces: grippier or slipperier, two clusters, never more than 9% apart, and a slippery disc slides farther
    const fr = lcg(11); let lo = 0, hi = 0, mid = 0, fMin = 2, fMax = 0;
    for (let i = 0; i < 4000; i++) { const f = E.face(fr); fMin = Math.min(fMin, f); fMax = Math.max(fMax, f); if (f < 1 - E.FACE_STEP + E.FACE_SPREAD + 1e-9) lo++; else if (f > 1 + E.FACE_STEP - E.FACE_SPREAD - 1e-9) hi++; else mid++; }
    ok(mid === 0 && lo > 1700 && hi > 1700 && fMax - fMin <= 2 * (E.FACE_STEP + E.FACE_SPREAD) + 1e-9 && fMax - fMin > 0.08, 'a disc lands grippy or slippery (about half each, nothing in between), at most 9% apart');
    const slideWith = (f) => { const N = E.board(), sh = E.run(E.shoot(N, 0, -Math.PI / 2, 0.08, f)); const b = sh.balls[0]; return sh.pegHits ? -1 : Math.hypot(b.x - E.at(0, 0).x, b.y - E.at(0, 0).y); };
    const dSlip = slideWith(0.955), dPlain = slideWith(1), dGrip = slideWith(1.045);
    ok(dSlip > dPlain && dPlain > dGrip && dSlip / dGrip < 1.15, 'a slippery disc slides a little farther than a plain one, a grippy one a little shorter (' + dGrip.toFixed(1) + ' / ' + dPlain.toFixed(1) + ' / ' + dSlip.toFixed(1) + ')');
    // faces are saved, and a save from before faces still loads (as plain discs)
    const FM = E.board(); FM.b.push({ id: 1, x: 10, y: 0, vx: 0, vy: 0, inPlay: true, r: E.RD, m: 1 }); FM.side[1] = 0; FM.fr[1] = 1.04; FM.next = 2; FM.shots = 1;
    const snap = E.snapshot(FM), backF = E.restore(JSON.parse(JSON.stringify(snap)));
    const old = JSON.parse(JSON.stringify(snap)); old.b = old.b.map((q) => q.slice(0, 4));
    const back2 = E.restore(old);
    ok(backF && near(backF.fr[1], 1.04) && back2 && back2.fr[1] === 1, 'a disc\'s face is saved; an older save without faces loads with plain discs');
    // cancelling: a pull back onto the disc, or one aimed out over your own edge, shoots nothing
    ok(E.cancels(0, 0, -Math.PI / 2, 0.02) && E.cancels(0, 0, Math.PI / 2, 0.6) && !E.cancels(0, 0, -Math.PI / 2, 0.4) && !E.cancels(0, 0, -Math.PI / 2 + 1.2, 0.4),
      'a pull let go on the disc, or aimed off your own edge, cancels; a cut shot across the board does not');
    // a disc left wholly outside the shooting line comes off
    // (theirs sits just past the line, short of the ditch; any shot settles the board)
    M = only([[1, E.R5 + E.RD + 2, 0], [1].concat(along(40))]);
    s = E.shoot(M, 0, toMid, 0.9);
    E.run(s); ev = E.settle(M, s);
    ok(!ev.foul && M.b.every((b) => Math.hypot(b.x, b.y) - E.RD <= E.R5) && M.gutter.some((g) => near(g.a, 0, 0.05)), 'a disc left wholly outside the shooting line comes off, into the ditch');

    // Rounds: only the winner scores, the difference; the first shooter alternates
    M = only([[0, 10, 0], [0, 60, 0], [1, 100, 0]]);
    M.left = [0, 0]; M.tw = [1, 0];
    let rec = E.endRound(M);
    ok(rec && rec.p[0] === 45 && rec.p[1] === 5 && rec.add[0] === 40 && rec.add[1] === 0 && M.score[0] === 40 && M.score[1] === 0, 'the round goes to the higher total and it scores the difference (45 - 5 = 40)');
    ok(M.round === 2 && M.first === 1 && M.turn === 1 && M.b.length === 0 && M.left[0] === 12 && M.tw[0] === 0, 'the next round starts clean, and the other side shoots first');
    M = only([[0, 10, 0], [1, 12, 30]]);
    M.left = [0, 0];
    rec = E.endRound(M);
    ok(rec.winner === -1 && M.score[0] === 0 && M.score[1] === 0, 'a tied round scores nothing');
    M = only([[0, 10, 0]]); M.left = [0, 0]; M.score = [90, 50];
    rec = E.endRound(M);
    ok(M.over && M.winner === 0 && M.score[0] === 105, 'first to 100 wins');
    ok(E.endRound(E.board()) === null, 'a round with discs still to shoot has not ended');

    // Saves
    M = only([[0, 10, 0], [1, 50, -20]]);
    M.left = [8, 9]; M.tw = [1, 0]; M.score = [12, 30]; M.round = 3; M.shots = 7; M.gutter = [{ side: 1, a: 1.2 }];
    const back = E.restore(JSON.parse(JSON.stringify(E.snapshot(M))));
    ok(back && back.b.length === 2 && E.sideOf(back, back.b[1].id) === 1 && back.left[1] === 9 && back.score[1] === 30 && back.round === 3 && back.gutter[0].side === 1 && E.points(back)[0] === E.points(M)[0],
      'a save round-trips: discs, sides, discs left, 20s, scores, round and ditch');
    const bad = JSON.parse(JSON.stringify(E.snapshot(M)));
    bad.b[0][1] = 500;
    ok(E.restore(bad) === null && E.restore(null) === null && E.restore({}) === null, 'a broken save is refused, not half-loaded');

    // The bot: every level picks a spot it may shoot from, and does not foul an easy hit
    const R = lcg(7);
    let legal = true, fouls = 0;
    ['easy', 'medium', 'hard'].forEach((lv) => {
      for (let k = 0; k < 3; k++) {
        const N = only([[0, -30 + k * 20, -70], [0, 50, 20]], 1);
        const c = E.choose(N, lv, R);
        if (!E.canPlace(N, c.u)) legal = false;
        const sh = E.shoot(N, c.u, c.angle, c.power);
        E.run(sh);
        if (E.settle(N, sh).foul) fouls++;
      }
    });
    ok(legal, 'the bot always shoots from an open spot on its quarter');
    ok(fouls <= 2, 'the bot rarely misses a disc in plain view (' + fouls + ' fouls in 9 shots)');
    // a whole easy game, bot against bot, ends
    let G = E.board(), shots = 0;
    while (!G.over && shots < 600) {
      const c = E.choose(G, 'easy', R), sh = E.shoot(G, E.canPlace(G, c.u) ? c.u : E.freeU(G, c.u), c.angle, c.power);
      if (!sh) break;
      E.run(sh); E.settle(G, sh); E.endRound(G); shots++;
    }
    ok(G.over && (G.winner === 0 || G.winner === 1 || G.draw), 'a game of bot against bot plays to the end (' + shots + ' shots, ' + G.rounds.length + ' rounds, ' + G.score.join('-') + ')');
    ok(Date.now() - t0 < 120000, 'the Crokinole checks finish in under two minutes (' + (Date.now() - t0) + ' ms)');
  }
  return { testCrokinole };
};
