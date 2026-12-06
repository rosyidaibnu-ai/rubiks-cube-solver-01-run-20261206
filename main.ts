// Rubik's Cube solver — Kociemba's two-phase algorithm, implemented from
// scratch for this bounty. The cubie model and the 18 moves follow the
// competition's own specification (the kit's generator/subject/cube.mjs:
// faces U, R, F, D, L, B; Kociemba facelet order). The search — coordinates,
// pruning tables, IDA* — is written here.
//
// Strategy: a two-phase search that keeps looking for SHORTER solutions
// (the house baseline stops at its first solution of at most 22 moves),
// over many views of the cube: the cube itself, its inverse, and the cube
// rotated so each of its six faces is on top (each rotation changes the
// phase-1 axis, so the searches are independent lotteries; the shortest
// solution over all views wins). Every budget is a fixed node count, never
// the clock, so two executions write identical bytes.
//
// Input:  /input/<id>/cube.txt (54-letter facelet string, Kociemba order)
// Output: /output/<id>/solution.txt (moves separated by spaces, half-turn
// metric). One wall budget of 60 s for the whole set of 10 cubes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model. Corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR
// DF DL DB FR FL BL BR. A move is face*3+power: power 0 quarter turn, 1 half
// turn, 2 counter-quarter turn. Faces U R F D L B.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
// The six quarter turns as cubie permutations and orientation deltas.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const ID_STATE = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// Compose two moves: apply A, then B. With (S, apply A) as
// cp'[to] = S.cp[A.cp[to]], the composition is (A then B).cp[to] =
// A.cp[B.cp[to]], orientations adding the same way.
function composeMove(A, B) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = A.cp[B.cp[i]]; co[i] = (A.co[B.cp[i]] + B.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = A.ep[B.ep[i]]; eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
// The 18 moves: MOVE[face*3+power].
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let cur = ID_STATE;
  for (let p = 0; p < 3; p++) { cur = composeMove(cur, QUARTER[f]); MOVE[f * 3 + p] = cur; }
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase 2 moves only: U U2 U' D D2 D' R2 L2 F2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Apply move m to a cubie state in place.
function applyMove(st, m) {
  const M = MOVE[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = st.cp[M.cp[i]]; co[i] = (st.co[M.cp[i]] + M.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = st.ep[M.ep[i]]; eo[i] = (st.eo[M.ep[i]] + M.eo[i]) % 2; }
  st.cp = cp; st.co = co; st.ep = ep; st.eo = eo;
}
function cloneState(st) {
  return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() };
}
function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// Facelet tables (competition spec: Kociemba order, faces U, R, F, D, L, B).
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const st = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    st.cp[i] = j;
    st.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    st.ep[i] = j;
    st.eo[i] = o;
  }
  if (toFacelets(st) !== s) return null;
  return st;
}

function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates. twist: base-3 of co[0..6] (2187). flip: base-2 of eo[0..10]
// (2048). slice: colex rank of the 4 positions holding slice edges FR FL BL
// BR (495; the solved cube ranks 494). cornerPerm / edgePermUD: Lehmer code
// (40320 each). slicePerm: Lehmer code of the 4 slice edges (24).
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function binom(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function permRank(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function permUnrank(r, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (r / f) | 0;
    r %= f;
    p[i] = avail.splice(c, 1)[0];
  }
  return p;
}
function combRank(pos) { // pos sorted ascending, length 4
  return binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4);
}
function combUnrank(r) {
  const pos = new Array(4);
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (binom(n + 1, k) <= r) n++;
    pos[k - 1] = n;
    r -= binom(n, k);
  }
  return pos;
}
function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let v = 0; for (let i = 0; i < 11; i++) v = v * 2 + eo[i]; return v; }
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return combRank(pos);
}
const SLICE_SOLVED = 494; // combRank([8,9,10,11])

// ---------------------------------------------------------------------------
// Move tables, built from representative cubes / permutation composition.
// ---------------------------------------------------------------------------
let twistMove, flipMove, sliceMove, cornerPermMove, edgePermMove, slicePermMove;
function buildMoveTables() {
  twistMove = new Uint16Array(2187 * 18);
  flipMove = new Uint16Array(2048 * 18);
  sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    let x = t;
    const co = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x / 3) | 0; }
    let s = 0;
    for (let i = 0; i < 7; i++) s += co[i];
    co[7] = (3 - (s % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: co.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(st, m);
      twistMove[t * 18 + m] = twistOf(st.co);
    }
  }
  for (let v = 0; v < 2048; v++) {
    let x = v;
    const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 10; i >= 0; i--) { eo[i] = x % 2; x = (x / 2) | 0; }
    let s = 0;
    for (let i = 0; i < 11; i++) s += eo[i];
    eo[11] = s % 2;
    for (let m = 0; m < 18; m++) {
      const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: eo.slice() };
      applyMove(st, m);
      flipMove[v * 18 + m] = flipOf(st.eo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = combUnrank(s);
    const inSlice = new Set(pos);
    const ep = new Array(12);
    let ni = 0;
    const nonSlice = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
    for (let i = 0; i < 12; i++) if (!inSlice.has(i)) ep[i] = nonSlice[ni++];
    // Fix parity: the edge permutation must be even (corners are identity).
    let inv = 0;
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (ep[j] < ep[i]) inv++;
    if (inv % 2 === 1) {
      let a = -1, b = -1;
      for (let i = 0; i < 12; i++) if (!inSlice.has(i)) { if (a < 0) a = i; else { b = i; break; } }
      const tmp = ep[a]; ep[a] = ep[b]; ep[b] = tmp;
    }
    for (let m = 0; m < 18; m++) {
      const st = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: ep.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(st, m);
      sliceMove[s * 18 + m] = sliceOf(st.ep);
    }
  }
  cornerPermMove = new Uint16Array(40320 * 10);
  edgePermMove = new Uint16Array(40320 * 10);
  slicePermMove = new Uint8Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const p = permUnrank(c, 8);
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const p2 = new Array(8);
      for (let i = 0; i < 8; i++) p2[i] = p[MOVE[m].cp[i]];
      cornerPermMove[c * 10 + k] = permRank(p2, 8);
      const q2 = new Array(8);
      for (let i = 0; i < 8; i++) q2[i] = p[MOVE[m].ep[i]];
      edgePermMove[c * 10 + k] = permRank(q2, 8);
    }
  }
  for (let s = 0; s < 24; s++) {
    const p = permUnrank(s, 4);
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const p2 = new Array(4);
      for (let i = 0; i < 4; i++) p2[i] = p[MOVE[m].ep[8 + i] - 8];
      slicePermMove[s * 10 + k] = permRank(p2, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables by breadth-first search from the solved state.
// sliceTwistPrun[s*2187+t], sliceFlipPrun[s*2048+f],
// cornerSlicePrun[cp*24+sp], edgeSlicePrun[ep*24+sp]. Values are the minimum
// moves to the goal in that coordinate pair, -1 when unreachable.
// ---------------------------------------------------------------------------
let sliceTwistPrun, sliceFlipPrun, cornerSlicePrun, edgeSlicePrun;
function buildPruningTables() {
  sliceTwistPrun = new Int8Array(495 * 2187).fill(-1);
  {
    const q = new Int32Array(495 * 2187);
    let head = 0, tail = 0;
    q[tail++] = SLICE_SOLVED * 2187;
    sliceTwistPrun[SLICE_SOLVED * 2187] = 0;
    while (head < tail) {
      const idx = q[head++];
      const d = sliceTwistPrun[idx];
      const s = (idx / 2187) | 0;
      const t = idx % 2187;
      const base = s * 18;
      for (let m = 0; m < 18; m++) {
        const nidx = sliceMove[base + m] * 2187 + twistMove[t * 18 + m];
        if (sliceTwistPrun[nidx] === -1) { sliceTwistPrun[nidx] = d + 1; q[tail++] = nidx; }
      }
    }
  }
  sliceFlipPrun = new Int8Array(495 * 2048).fill(-1);
  {
    const q = new Int32Array(495 * 2048);
    let head = 0, tail = 0;
    q[tail++] = SLICE_SOLVED * 2048;
    sliceFlipPrun[SLICE_SOLVED * 2048] = 0;
    while (head < tail) {
      const idx = q[head++];
      const d = sliceFlipPrun[idx];
      const s = (idx / 2048) | 0;
      const v = idx % 2048;
      const base = s * 18;
      for (let m = 0; m < 18; m++) {
        const nidx = sliceMove[base + m] * 2048 + flipMove[v * 18 + m];
        if (sliceFlipPrun[nidx] === -1) { sliceFlipPrun[nidx] = d + 1; q[tail++] = nidx; }
      }
    }
  }
  cornerSlicePrun = new Int8Array(40320 * 24).fill(-1);
  {
    const q = new Int32Array(40320 * 24);
    let head = 0, tail = 0;
    q[tail++] = 0;
    cornerSlicePrun[0] = 0;
    while (head < tail) {
      const idx = q[head++];
      const d = cornerSlicePrun[idx];
      const cp = (idx / 24) | 0;
      const sp = idx % 24;
      for (let k = 0; k < 10; k++) {
        const nidx = cornerPermMove[cp * 10 + k] * 24 + slicePermMove[sp * 10 + k];
        if (cornerSlicePrun[nidx] === -1) { cornerSlicePrun[nidx] = d + 1; q[tail++] = nidx; }
      }
    }
  }
  edgeSlicePrun = new Int8Array(40320 * 24).fill(-1);
  {
    const q = new Int32Array(40320 * 24);
    let head = 0, tail = 0;
    q[tail++] = 0;
    edgeSlicePrun[0] = 0;
    while (head < tail) {
      const idx = q[head++];
      const d = edgeSlicePrun[idx];
      const ep = (idx / 24) | 0;
      const sp = idx % 24;
      for (let k = 0; k < 10; k++) {
        const nidx = edgePermMove[ep * 10 + k] * 24 + slicePermMove[sp * 10 + k];
        if (edgeSlicePrun[nidx] === -1) { edgeSlicePrun[nidx] = d + 1; q[tail++] = nidx; }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// IDA* search. Fixed node budgets keep the work — and therefore the output —
// identical on every execution.
// ---------------------------------------------------------------------------
const P1_MAX_SOLUTIONS = 100;
const P1_EXTRA_SOLUTIONS = 60;
const P1_EXTRA2_SOLUTIONS = 30;
const P2_ATTEMPT_NODES = 2000000;
const P2_RETRY_NODES = 4000000;
const VARIANT_NODE_BUDGET = 8000000;

function h1(t, f, s) {
  const a = sliceTwistPrun[s * 2187 + t];
  const b = sliceFlipPrun[s * 2048 + f];
  return Math.max(a < 0 ? 0 : a, b < 0 ? 0 : b);
}
function h2(cp, ep, sp) {
  const a = cornerSlicePrun[cp * 24 + sp];
  const b = edgeSlicePrun[ep * 24 + sp];
  return Math.max(a < 0 ? 0 : a, b < 0 ? 0 : b);
}

// Phase 1: collect up to maxSols minimal-length paths to G1 (IDA*).
// Returns { sols, minDepth }. The DFS explores the 18 moves in MOVE_ORDER,
// which solveVariant rotates per variant: the first solutions found differ
// per variant, so the candidate pool is genuinely diverse.
let MOVE_ORDER = [...Array(18).keys()];
function phase1(t0, f0, s0, budget, maxSols) {
  const sols = [];
  const path = new Int8Array(24);
  let bound = h1(t0, f0, s0);
  let aborted = false;
  let minDepth = bound;
  const dfs = (t, f, s, depth, prevFace) => {
    if (aborted) return Infinity;
    budget.n++;
    if (budget.n > budget.limit) { aborted = true; return Infinity; }
    const h = h1(t, f, s);
    const fv = depth + h;
    if (fv > bound) return fv;
    if (h === 0) {
      sols.push(Array.from(path.slice(0, depth)));
      if (sols.length >= maxSols) aborted = true;
      return Infinity;
    }
    let minNext = Infinity;
    for (let mi = 0; mi < 18; mi++) {
      const m = MOVE_ORDER[mi];
      if (((m / 3) | 0) === prevFace) continue;
      path[depth] = m;
      const r = dfs(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m], depth + 1, (m / 3) | 0);
      if (r < minNext) minNext = r;
      if (aborted) return minNext;
    }
    return minNext;
  };
  for (let round = 0; round < 6 && sols.length === 0 && !aborted; round++) {
    const minNext = dfs(t0, f0, s0, 0, -1);
    if (minNext === Infinity || aborted) break;
    bound = minNext;
  }
  minDepth = bound;
  return { sols, minDepth };
}

// Phase 1 at one fixed depth: collect up to maxSols paths of exactly that
// length to G1 (a longer phase 1 can give a much shorter phase 2). Stops
// once the shared budget passes stopAt.
function phase1AtDepth(t0, f0, s0, budget, depth, maxSols, stopAt) {
  const sols = [];
  const path = new Int8Array(24);
  let aborted = false;
  const dfs = (t, f, s, d, prevFace) => {
    if (aborted) return;
    budget.n++;
    if (budget.n > budget.limit || budget.n > stopAt) { aborted = true; return; }
    const h = h1(t, f, s);
    if (d + h > depth) return;
    if (h === 0) {
      if (d === depth) sols.push(Array.from(path.slice(0, d)));
      if (sols.length >= maxSols) aborted = true;
      return;
    }
    if (d === depth) return;
    for (let mi = 0; mi < 18; mi++) {
      const m = MOVE_ORDER[mi];
      if (((m / 3) | 0) === prevFace) continue;
      path[d] = m;
      dfs(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m], d + 1, (m / 3) | 0);
      if (aborted) return;
    }
  };
  dfs(t0, f0, s0, 0, -1);
  return sols;
}

// Phase 2: minimal completion inside G1, at most maxDepth long, within a
// per-attempt node cap. Returns one move array or null.
function phase2(cp0, ep0, sp0, budget, maxDepth, attemptLimit) {
  let solution = null;
  const path = new Int8Array(24);
  let bound = h2(cp0, ep0, sp0);
  if (bound > maxDepth) return null;
  let aborted = false;
  const startNodes = budget.n;
  const dfs = (cp, ep, sp, depth, prevFace) => {
    if (aborted) return Infinity;
    budget.n++;
    if (budget.n > budget.limit || budget.n - startNodes > attemptLimit) { aborted = true; return Infinity; }
    const h = h2(cp, ep, sp);
    const fv = depth + h;
    if (fv > bound) return fv;
    if (h === 0) {
      solution = Array.from(path.slice(0, depth));
      aborted = true;
      return Infinity;
    }
    let minNext = Infinity;
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      if (((m / 3) | 0) === prevFace) continue;
      path[depth] = m;
      const r = dfs(cornerPermMove[cp * 10 + k], edgePermMove[ep * 10 + k], slicePermMove[sp * 10 + k], depth + 1, (m / 3) | 0);
      if (r < minNext) minNext = r;
      if (aborted) return minNext;
    }
    return minNext;
  };
  for (let round = 0; round < 10 && !solution && !aborted; round++) {
    if (bound > maxDepth) break;
    const minNext = dfs(cp0, ep0, sp0, 0, -1);
    if (minNext === Infinity || aborted) break;
    bound = minNext;
  }
  return solution;
}

let VARIANT_IDX = 0;
function solveVariant(facelets, nodeLimit) {
  const vi = VARIANT_IDX++;
  const rot = (vi * 7) % 18;
  MOVE_ORDER = [...Array(18).keys()].map((_, i) => (i + rot) % 18);
  const st = fromFacelets(facelets);
  if (!st) return null;
  const budget = { n: 0, limit: nodeLimit };
  const t0 = twistOf(st.co), f0 = flipOf(st.eo), s0 = sliceOf(st.ep);
  const p1 = phase1(t0, f0, s0, budget, P1_MAX_SOLUTIONS);
  if (p1.sols.length === 0) return null;
  let candidates = p1.sols.slice();
  // A longer phase 1 often buys a much shorter phase 2; collect some at
  // one and two moves past the minimum, but keep most of the budget for
  // phase 2.
  if (budget.n < 250000) {
    const extra = phase1AtDepth(t0, f0, s0, budget, p1.minDepth + 1, P1_EXTRA_SOLUTIONS, nodeLimit / 2);
    candidates = candidates.concat(extra);
  }
  if (budget.n < nodeLimit / 3) {
    const extra2 = phase1AtDepth(t0, f0, s0, budget, p1.minDepth + 2, P1_EXTRA2_SOLUTIONS, (nodeLimit * 2) / 3);
    candidates = candidates.concat(extra2);
  }
  // Rank candidates by their phase-2 lower bound: the most promising first,
  // so a good total is found early and tightens the cap for the rest.
  const scored = [];
  for (const sol of candidates) {
    const g = cloneState(st);
    for (const m of sol) applyMove(g, m);
    const cp = permRank(g.cp, 8);
    const ep = permRank(g.ep.slice(0, 8), 8);
    const sp = permRank([g.ep[8] - 8, g.ep[9] - 8, g.ep[10] - 8, g.ep[11] - 8], 4);
    scored.push({ sol, cp, ep, sp, h: h2(cp, ep, sp) });
  }
  scored.sort((a, b) => (a.sol.length + a.h) - (b.sol.length + b.h));
  let best = null;
  let bestLen = Infinity;
  const tryCandidate = (cand, cap, attemptNodes) => {
    if (budget.n >= budget.limit) return;
    if (cand.sol.length + cand.h >= bestLen) return; // cannot improve
    if (cap < cand.h) return;
    const p2 = phase2(cand.cp, cand.ep, cand.sp, budget, cap, attemptNodes);
    if (p2) {
      const total = cand.sol.concat(p2);
      if (total.length < bestLen) { best = total; bestLen = total.length; }
    }
  };
  for (const cand of scored.slice(0, 16)) {
    if (budget.n >= budget.limit) break;
    const cap = best === null ? 18 : bestLen - cand.sol.length - 1;
    tryCandidate(cand, cap, P2_ATTEMPT_NODES);
    if (bestLen <= 16) break;
  }
  // A long best can still be shortened: spend the remaining budget on the
  // next most promising candidates with a cap one under the current best.
  if (best && bestLen > 16) {
    for (const cand of scored.slice(16, 40)) {
      if (budget.n >= budget.limit) break;
      const cap = bestLen - cand.sol.length - 1;
      tryCandidate(cand, cap, P2_ATTEMPT_NODES);
      if (bestLen <= 16) break;
    }
  }
  // No completion yet: the G1 states were all hard — retry the most
  // promising few with a much larger per-attempt budget.
  if (!best) {
    for (const cand of scored.slice(0, 3)) {
      if (budget.n >= budget.limit) break;
      const p2 = phase2(cand.cp, cand.ep, cand.sp, budget, 18, P2_RETRY_NODES);
      if (p2) {
        const total = cand.sol.concat(p2);
        if (!best || total.length < bestLen) { best = total; bestLen = total.length; }
        if (bestLen <= 18) break;
      }
    }
  }
  if (!best) return null;
  // Verify by replaying: never emit a solution that does not solve the cube.
  const v = cloneState(st);
  for (const m of best) applyMove(v, m);
  if (!isSolved(v)) return null;
  return best;
}

// ---------------------------------------------------------------------------
// Variants: the same cube seen from other axes, and its inverse. Two-phase
// lengths differ per variant, so the shortest over all of them wins. A
// rotated variant is the cube's facelet string under a proper 3D rotation
// (positions permuted, colours renamed to the faces they rotated to); its
// moves map back through the inverse face map. The inverse variant solves
// the inverse cube and inverts the move list.
// ---------------------------------------------------------------------------
function faceletXYZ(face, r, c) {
  switch (face) {
    case 'U': return [c - 1, 1, r - 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'F': return [c - 1, 1 - r, 1];
    case 'B': return [1 - c, 1 - r, -1];
    case 'R': return [1, 1 - r, 1 - c];
    default: return [-1, 1 - r, c - 1]; // L
  }
}
// (row, col) of a 3D point on a given face.
function rowColForFace(face, x, y, z) {
  switch (face) {
    case 'U': return [z + 1, x + 1];
    case 'D': return [1 - z, x + 1];
    case 'F': return [1 - y, x + 1];
    case 'B': return [1 - y, 1 - x];
    case 'R': return [1 - y, 1 - z];
    default: return [1 - y, z + 1]; // L
  }
}
const FACE_NORMAL = { U: [0, 1, 0], D: [0, -1, 0], F: [0, 0, 1], B: [0, 0, -1], R: [1, 0, 0], L: [-1, 0, 0] };
function faceFromNormal(n) {
  if (n[1] === 1) return 'U';
  if (n[1] === -1) return 'D';
  if (n[2] === 1) return 'F';
  if (n[2] === -1) return 'B';
  if (n[0] === 1) return 'R';
  return 'L';
}
function applyRot(R, v) {
  return [
    R[0][0] * v[0] + R[0][1] * v[1] + R[0][2] * v[2],
    R[1][0] * v[0] + R[1][1] * v[1] + R[1][2] * v[2],
    R[2][0] * v[0] + R[2][1] * v[1] + R[2][2] * v[2],
  ];
}
// Rotations that bring each face to the top: F, R, D, B, L (identity is U).
const ROT_F = [[1, 0, 0], [0, 0, 1], [0, -1, 0]];
const ROT_R = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
const ROT_D = [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
const ROT_B = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
const ROT_L = [[0, 1, 0], [-1, 0, 0], [0, 0, 1]];
const ROTATIONS = [ROT_F, ROT_R, ROT_D, ROT_B, ROT_L];

function rotateFacelets(s, R) {
  const out = new Array(54);
  const faceMap = {};
  for (const L of Object.keys(FACE_NORMAL)) faceMap[L] = faceFromNormal(applyRot(R, FACE_NORMAL[L]));
  for (let fi = 0; fi < 6; fi++) {
    const face = FACES[fi];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      // A facelet is a position plus the face it sits on: rotate both.
      const p = applyRot(R, faceletXYZ(face, r, c));
      const nf = faceFromNormal(applyRot(R, FACE_NORMAL[face]));
      const [nr, nc] = rowColForFace(nf, p[0], p[1], p[2]);
      out[9 * FACES.indexOf(nf) + nr * 3 + nc] = faceMap[s[9 * fi + r * 3 + c]];
    }
  }
  return { str: out.join(''), faceMap };
}
function inverseState(st) {
  const inv = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) { inv.cp[st.cp[i]] = i; inv.co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[st.ep[i]] = i; inv.eo[st.ep[i]] = st.eo[i]; }
  return inv;
}
// Invert one move number: quarter <-> counter-quarter, half stays.
function invertMove(m) {
  const p = m % 3;
  return p === 1 ? m : m + (p === 0 ? 2 : -2);
}

function solveCube(facelets) {
  const st = fromFacelets(facelets);
  if (!st) return '';
  const variants = [{ facelets, kind: 'id' }];
  for (const R of ROTATIONS) {
    const { str, faceMap } = rotateFacelets(facelets, R);
    const inv = {};
    for (const k of Object.keys(faceMap)) inv[faceMap[k]] = k;
    variants.push({ facelets: str, kind: 'rot', invMap: inv });
    // The inverse of the rotated cube: another independent view.
    variants.push({ facelets: toFacelets(inverseState(fromFacelets(str))), kind: 'rotinv', invMap: inv });
  }
  variants.push({ facelets: toFacelets(inverseState(st)), kind: 'inv' });
  let best = null;
  for (const v of variants) {
    if (best && best.length <= 16) break;
    const moves = solveVariant(v.facelets, VARIANT_NODE_BUDGET);
    if (!moves) continue;
    let mapped;
    if (v.kind === 'id') mapped = moves;
    else if (v.kind === 'rot') {
      mapped = moves.map((m) => {
        const face = FACES[(m / 3) | 0];
        return FACES.indexOf(v.invMap[face]) * 3 + (m % 3);
      });
    } else if (v.kind === 'rotinv') {
      const inverted = moves.slice().reverse().map(invertMove);
      mapped = inverted.map((m) => {
        const face = FACES[(m / 3) | 0];
        return FACES.indexOf(v.invMap[face]) * 3 + (m % 3);
      });
    } else {
      mapped = moves.slice().reverse().map(invertMove);
    }
    const chk = cloneState(st);
    for (const m of mapped) applyMove(chk, m);
    if (!isSolved(chk)) continue;
    if (!best || mapped.length < best.length) best = mapped;
  }
  if (!best) return '';
  return best.map(moveName).join(' ');
}

// ---------------------------------------------------------------------------
// Main: solve every instance in the input directory.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
buildMoveTables();
buildPruningTables();
for (const id of readdirSync(I).sort()) {
  let sol = '';
  try {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    sol = solveCube(facelets);
  } catch {
    sol = '';
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol ? sol + '\n' : '\n');
}
