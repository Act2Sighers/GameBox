// PortionOut ステージ生成
//   node games/PortionOut/tools/gen.js          … 生成して index.html の STAGES を書き換える
//   node games/PortionOut/tools/gen.js --dry    … 書き換えずに結果だけ表示
//
// 作り方：
//   1. ランダムな盤面を、ランダムなくり抜きで空になるまで取る（＝必ず配り切れる手順がある）
//   2. 取った各回を注文に振り分ける全パターンから、比の数字が小さく綺麗なものを選ぶ
//   3. 探索で最少手数を求め、目安（par）と解答例にする
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HTML = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(HTML, 'utf8');
const engineSrc = html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const ctx = {};
vm.createContext(ctx);
vm.runInContext(engineSrc, ctx);
const E = ctx.Engine, U = E.U;

/* ---------- 乱数 ---------- */
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- ステージの設計 ---------- */
// k: 注文の数 / frac: 半端な量を使わないと配り切れない（注文2つのときに判定）
// fill: ブロックの密度 / cuts: [最少, 最多] / maxTerm: 比の各項の上限
const CONFIGS = [
  { title: '配り切る', W: 5, H: 3, fill: .62, shapes: ['i2h', 'o4'], k: 2, frac: false, cuts: [3, 4], maxTerm: 4,
    note: '箱が空になるまで取り、取った分を2つの注文に振り分けます。1回ごとの比は問いません。最後にどちらの注文も比どおりならクリアです。' },
  { title: '取り分を計算する', W: 6, H: 4, fill: .58, shapes: ['o4', 'i2v'], k: 2, frac: false, cuts: [4, 5], maxTerm: 5,
    note: '注文が2つなら、箱の中身の合計から、それぞれに入れるべき量が1通りに決まります。先に計算してから取り始めると迷いません。' },
  { title: '半マスのずれ', W: 7, H: 4, fill: .55, shapes: ['i3h'], k: 2, frac: true, cuts: [4, 6], maxTerm: 6,
    note: '行に残るブロックが偶数個だと、中央寄せで半マスずれます。この箱は、半端な量を取らないと配り切れません。' },
  { title: '1マスで2色', W: 6, H: 4, fill: .55, shapes: ['dot', 'i2h'], k: 2, frac: true, cuts: [5, 7], maxTerm: 6,
    note: 'ずれた行に1マスの型を当てると、隣り合う2色を半分ずつ取れます。' },
  { title: '三つの注文', W: 6, H: 4, fill: .6, shapes: ['o4', 'i2h'], k: 3, frac: false, cuts: [4, 6], maxTerm: 5,
    note: '注文が3つになると、取り分は1通りに決まりません。どう配るかを自分で決めます。' },
  { title: 'L字の向き', W: 7, H: 5, fill: .5, shapes: ['l3a', 'l3d'], k: 2, frac: true, cuts: [5, 7], maxTerm: 7,
    note: '2つのL字は向きが違うだけですが、空白の抱え方が変わります。' },
  { title: '空白を抱える', W: 7, H: 5, fill: .5, shapes: ['gaph', 'o4', 'dot'], k: 3, frac: true, cuts: [5, 7], maxTerm: 6,
    note: '両端だけの型は、真ん中の1マスを飛ばして取ります。型の中の空白は数えません。' },
  { title: 'T字', W: 7, H: 5, fill: .55, shapes: ['t4', 'i2v'], k: 2, frac: true, cuts: [5, 7], maxTerm: 8,
    note: '大きな型ほど一度に多く動きます。落ちたあとの中央寄せまで見越して当てる場所を選びます。' },
  { title: '縦と横', W: 7, H: 6, fill: .5, shapes: ['i3h', 'i3v', 'dot'], k: 3, frac: true, cuts: [6, 8], maxTerm: 7,
    note: '縦の型は列の高さを一度に削るので、上の行の並びを大きく変えます。' },
  { title: '仕上げ', W: 9, H: 6, fill: .45, shapes: ['plus', 'i3h', 'dot'], k: 3, frac: true, cuts: [6, 9], maxTerm: 9,
    note: '箱は9マス幅。ずれたブロックを抜くとさらに細かくずれるので、半マスより小さい端数も使います。' },
];

/* ---------- 1. ランダムに取り切る ---------- */
function randomGrid(cfg, R) {
  const g = [];
  for (let y = 0; y < cfg.H; y++) {
    const row = [];
    for (let x = 0; x < cfg.W; x++) row.push(R() < cfg.fill ? (R() < .5 ? 0 : 1) : -1);
    g.push(row);
  }
  return g;
}

function randomClear(cfg, grid, R) {
  let b = E.makeBoard(cfg.W, cfg.H, grid);
  E.settle(b);
  const steps = [];
  while (!E.isEmpty(b)) {
    if (steps.length >= cfg.cuts[1]) return null;
    const cands = [];
    for (const m of E.allPlacements(b, cfg.shapes)) {
      const got = E.measure(b, m.shape, m.px, m.py);
      const t = got[0] + got[1];
      if (t > 0) cands.push({ m, got, w: Math.pow(t / U, 2) });
    }
    let sum = cands.reduce((s, c) => s + c.w, 0), r = R() * sum, pick = cands[cands.length - 1];
    for (const c of cands) { r -= c.w; if (r <= 0) { pick = c; break; } }
    const res = E.applyCut(b, pick.m.shape, pick.m.px, pick.m.py);
    steps.push({ s: pick.m.s, px: pick.m.px, py: pick.m.py, got: pick.got });
    b = res.board;
  }
  return steps;
}

/* ---------- 2. 注文への振り分け ---------- */
const isFrac = v => v % U !== 0;

function bestAssignment(cfg, steps) {
  const n = steps.length, k = cfg.k;
  let best = null;
  const total = Math.pow(k, n);
  for (let code = 0; code < total; code++) {
    const as = [], sums = [];
    for (let i = 0; i < k; i++) sums.push([0, 0]);
    let c = code;
    for (let i = 0; i < n; i++) { const o = c % k; c = (c - o) / k; as.push(o); sums[o][0] += steps[i].got[0]; sums[o][1] += steps[i].got[1]; }
    // 先頭の注文から順に使われる形だけを見る（入れ替えの重複を省く）
    let ok = true, seen = 0;
    for (let i = 0; i < n; i++) { if (as[i] > seen) { ok = false; break; } if (as[i] === seen) seen++; }
    if (!ok || seen !== k) continue;
    const ratios = sums.map(s => E.reduceRatio(s[0], s[1]));
    if (ratios.some(r => r[0] === 0 || r[1] === 0)) continue;           // 単色の注文は作らない
    if (ratios.some(r => r[0] > cfg.maxTerm || r[1] > cfg.maxTerm)) continue;
    const keys = ratios.map(r => r[0] + ':' + r[1]);
    if (new Set(keys).size !== k) continue;                              // 同じ比の注文は作らない
    const frac = sums.some(s => isFrac(s[0]) || isFrac(s[1]));
    if (cfg.frac !== frac) continue;
    // 1:1 ばかりにならないよう、比の数字の大きさと散らばりで採点
    const score = ratios.reduce((s, r) => s + r[0] + r[1], 0) + (keys.includes('1:1') ? 3 : 0);
    if (!best || score < best.score) best = { score, as, ratios, sums };
  }
  return best;
}

/* ---------- 3. 最少手数の探索 ---------- */
// 注文2つ：取り分が決まっているので、どの注文も目標量を超えたら打ち切り
// 注文3つ：各注文の「比を満たすのに最低限要る量」の合計が箱の残りを超えたら打ち切り
function minSolve(cfg, grid, ratios, targets, maxDepth, budget) {
  const b0 = E.makeBoard(cfg.W, cfg.H, grid);
  E.settle(b0);
  const k = ratios.length;
  const maxCells = Math.max(...cfg.shapes.map(key => E.shape(key).cells.length));
  let nodes = 0;
  const OVER = {};

  function feasible(bins, b) {
    if (targets) return bins.every((s, i) => s[0] <= targets[i][0] && s[1] <= targets[i][1]);
    const rem = E.countColors(b);
    let needA = 0, needB = 0;
    for (let i = 0; i < k; i++) {
      const [p, q] = ratios[i], [a, bb] = bins[i];
      const t = Math.max(a / p, bb / q);
      needA += t * p - a; needB += t * q - bb;
    }
    return needA <= rem[0] + 1e-6 && needB <= rem[1] + 1e-6;
  }

  function rec(b, bins, depth, limit, pathOut, seen) {
    if (++nodes > budget) throw OVER;
    if (E.isEmpty(b)) return bins.every((s, i) => E.matches(s, ratios[i]));
    if (depth >= limit) return false;
    // 1回で取れるのは最大でも型のマス数ぶん。残り面積から必要な手数の下限が分かる
    const rem = E.countColors(b);
    if (depth + Math.ceil((rem[0] + rem[1]) / (maxCells * U)) > limit) return false;
    const key = E.boardKey(b) + '|' + bins.map(s => s.join(',')).join(';');
    const prev = seen.get(key);
    if (prev !== undefined && prev <= depth) return false;
    seen.set(key, depth);
    const cands = [];
    for (const m of E.allPlacements(b, cfg.shapes)) {
      const got = E.measure(b, m.shape, m.px, m.py);
      if (got[0] + got[1] > 0) cands.push({ m, got });
    }
    cands.sort((p, q) => (q.got[0] + q.got[1]) - (p.got[0] + p.got[1]));  // 多く取る手から
    for (const { m, got } of cands) {
      let nb = null;
      for (let o = 0; o < k; o++) {
        const bins2 = bins.map(s => s.slice());
        bins2[o][0] += got[0]; bins2[o][1] += got[1];
        if (!nb) nb = E.applyCut(b, m.shape, m.px, m.py).board;
        if (!feasible(bins2, nb)) continue;
        pathOut.push({ s: m.s, px: m.px, py: m.py, o });
        if (rec(nb, bins2, depth + 1, limit, pathOut, seen)) return true;
        pathOut.pop();
      }
    }
    return false;
  }

  for (let limit = 1; limit <= maxDepth; limit++) {
    const p = [];
    try {
      if (rec(b0, ratios.map(() => [0, 0]), 0, limit, p, new Map())) return { len: limit, path: p, nodes };
    } catch (e) { if (e === OVER) return { len: -1, nodes }; throw e; }
  }
  return { len: 0, nodes };
}

/* ---------- 生成 ---------- */
function generate(cfg, idx) {
  const R = rng(1000 + idx * 7919);
  let best = null;
  for (let trial = 0; trial < 4000; trial++) {
    const grid = randomGrid(cfg, R);
    const cnt = grid.flat().filter(c => c >= 0).length;
    if (cnt < cfg.W * cfg.H * cfg.fill * .85) continue;
    // 両色がそれなりにあること
    const a = grid.flat().filter(c => c === 0).length;
    if (a < cnt * .3 || a > cnt * .7) continue;
    const steps = randomClear(cfg, grid, R);
    if (!steps || steps.length < cfg.cuts[0]) continue;
    const asg = bestAssignment(cfg, steps);
    if (!asg) continue;
    const cand = { grid, steps, asg };
    if (!best || asg.score < best.asg.score) best = cand;
    if (trial > 400 && best) break;
  }
  if (!best) throw new Error('stage ' + (idx + 1) + ': no candidate');
  const { grid, steps, asg } = best;
  const targets = cfg.k === 2 ? asg.sums : null;
  const sol = minSolve(cfg, grid, asg.ratios, targets, steps.length, 3e6);
  let par = steps.length, solution = steps.map((s, i) => ({ s: s.s, px: s.px, py: s.py, o: asg.as[i] }));
  if (sol.len > 0 && sol.len < par) { par = sol.len; solution = sol.path; }
  return {
    stage: {
      id: idx + 1, title: cfg.title, note: cfg.note, W: cfg.W, H: cfg.H, grid,
      shapes: cfg.shapes, orders: asg.ratios, par, solution,
    },
    info: { gen: steps.length, search: sol.len, nodes: sol.nodes, sums: asg.sums.map(s => s.map(v => v / U)) },
  };
}

/* ---------- 検証：解答例が本当に解けるか ---------- */
function verify(st) {
  let b = E.makeBoard(st.W, st.H, st.grid);
  E.settle(b);
  const bins = st.orders.map(() => [0, 0]);
  for (const m of st.solution) {
    const r = E.applyCut(b, E.shape(st.shapes[m.s]), m.px, m.py);
    if (r.got[0] + r.got[1] === 0) return false;
    bins[m.o][0] += r.got[0]; bins[m.o][1] += r.got[1];
    b = r.board;
  }
  return E.isEmpty(b) && bins.every((s, i) => E.matches(s, st.orders[i]));
}

const stages = [];
CONFIGS.forEach((cfg, i) => {
  const t0 = Date.now();
  const { stage, info } = generate(cfg, i);
  if (!verify(stage)) throw new Error('stage ' + stage.id + ' failed verification');
  stages.push(stage);
  console.log(`#${stage.id} ${stage.title}  orders=${stage.orders.map(r => r.join(':')).join(' / ')}` +
    `  par=${stage.par} (gen ${info.gen}, search ${info.search}, ${info.nodes} nodes)  shares=${JSON.stringify(info.sums)}  ${Date.now() - t0}ms`);
});

if (!process.argv.includes('--dry')) {
  const out = html.replace(/<script id="stages">[\s\S]*?<\/script>/,
    '<script id="stages">var STAGES = ' + JSON.stringify(stages) + ';</script>');
  fs.writeFileSync(HTML, out);
  console.log('wrote', HTML);
}
