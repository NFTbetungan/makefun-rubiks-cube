// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
// Herbert Kociemba's two-phase algorithm, implemented from scratch in plain
// JavaScript: phase 1 reaches the subgroup <U, D, R2, L2, F2, B2> (all edges
// and corners oriented, the four middle-slice edges in the middle layer),
// phase 2 solves inside that subgroup with half turns on R/L/F/B only.
// The search is iterative-deepening with pruning tables and keeps the
// shortest solution it finds within a fixed, deterministic node budget
// (it counts nodes, never the clock, so two runs write identical bytes).
// One run reads /input/<id>/cube.txt (54-letter facelet strings, Kociemba
// order U R F D L B) and writes /output/<id>/solution.txt for each of the
// ten instances. No dependencies, no network, no clock reads.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cube
//
// A position is a cubie slot. Corners: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR,
// 5 DLF, 6 DBL, 7 DRB. Edges: 0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL,
// 7 DB, 8 FR, 9 FL, 10 BL, 11 BR. A cube is four arrays: cp (which corner
// cubie sits in each slot), co (its twist, 0..2), ep, eo (edge flip 0/1).
// A quarter turn is stored as: for each destination slot, the source slot
// whose cubie moves there, plus the orientation change that cubie picks up.

const FACES = 'URFDLB';
const faceIndex = (face, n) => 9 * FACES.indexOf(face) + n - 1; // facelet n (1..9) of a face

const CORNER_FACELETS = [
  [faceIndex('U', 9), faceIndex('R', 1), faceIndex('F', 3)],
  [faceIndex('U', 7), faceIndex('F', 1), faceIndex('L', 3)],
  [faceIndex('U', 1), faceIndex('L', 1), faceIndex('B', 3)],
  [faceIndex('U', 3), faceIndex('B', 1), faceIndex('R', 3)],
  [faceIndex('D', 3), faceIndex('F', 9), faceIndex('R', 7)],
  [faceIndex('D', 1), faceIndex('L', 9), faceIndex('F', 7)],
  [faceIndex('D', 7), faceIndex('B', 9), faceIndex('L', 7)],
  [faceIndex('D', 9), faceIndex('R', 9), faceIndex('B', 7)],
];
const EDGE_FACELETS = [
  [faceIndex('U', 6), faceIndex('R', 2)], [faceIndex('U', 8), faceIndex('F', 2)],
  [faceIndex('U', 4), faceIndex('L', 2)], [faceIndex('U', 2), faceIndex('B', 2)],
  [faceIndex('D', 6), faceIndex('R', 8)], [faceIndex('D', 2), faceIndex('F', 8)],
  [faceIndex('D', 4), faceIndex('L', 8)], [faceIndex('D', 8), faceIndex('B', 8)],
  [faceIndex('F', 6), faceIndex('R', 4)], [faceIndex('F', 4), faceIndex('L', 6)],
  [faceIndex('B', 6), faceIndex('L', 4)], [faceIndex('B', 4), faceIndex('R', 6)],
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns, in face order U R F D L B.
const QUARTER_TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Move numbers: face * 3 + power, power 0 = quarter, 1 = half, 2 = counter-quarter.
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  // Multiply by a quarter turn, corners only / edges only.
  turnCorners(q) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = q.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + q.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
  }
  turnEdges(q) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = q.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + q.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
  }

  // Apply move number m (a quarter turn repeated 1..3 times).
  applyMove(m) {
    const q = QUARTER_TURNS[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) {
      this.turnCorners(q);
      this.turnEdges(q);
    }
  }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) out[CORNER_FACELETS[i][(n + this.co[i]) % 3]] = CORNER_COLORS[this.cp[i]][n];
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) out[EDGE_FACELETS[i][(n + this.eo[i]) % 2]] = EDGE_COLORS[this.ep[i]][n];
    }
    return out.join('');
  }

  // The cube a 54-letter facelet string names, or null when it names no cube.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELETS[i][ori]] !== 'U' && s[CORNER_FACELETS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELETS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELETS[i][(ori + 2) % 3]];
      const j = CORNER_COLORS.findIndex((cc) => cc[0] === s[CORNER_FACELETS[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELETS[i][0]];
      const b = s[EDGE_FACELETS[i][1]];
      let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

// ---------------------------------------------------------------- coordinates
//
// A coordinate compresses part of a cube into one number so the search can
// look moves up in tables instead of moving cubies. Phase 1 tracks the
// corner twist (3^7 = 2187), the edge flip (2^11 = 2048) and the slice
// (which 4 of the 12 edge slots hold the middle-layer edges FR, FL, BL, BR:
// C(12,4) = 495). Phase 2 tracks the corner permutation of the six U/D
// corners, the edge permutation of the six U/D edges, and the permutation
// of the four middle edges, plus the corner parity.

const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const choose = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
// Rotate a[l..r] one step left / right (helpers for the permutation index).
const rotLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

// Corner twist as a base-3 number over the first seven corners (the eighth
// follows from the twist sum being 0 mod 3).
const twistOf = (cube) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + cube.co[i];
  return v;
};
const setTwist = (cube, v) => {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    cube.co[i] = v % 3;
    sum += cube.co[i];
    v = (v / 3) | 0;
  }
  cube.co[7] = (3 - (sum % 3)) % 3;
};
// Edge flip as a base-2 number over the first eleven edges.
const flipOf = (cube) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + cube.eo[i];
  return v;
};
const setFlip = (cube, v) => {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    cube.eo[i] = v % 2;
    sum += cube.eo[i];
    v = (v / 2) | 0;
  }
  cube.eo[11] = (2 - (sum % 2)) % 2;
};

// A coordinate for a slice of the permutation: the cubies numbered lo..hi
// (corners or edges), encoded as a combination index (which of the first
// `slots` slots hold them) times (hi-lo+1)! plus a Lehmer index (their
// order). With fromEnd the slots are scanned from the end, which is how
// the middle-slice coordinate is defined.
function subPermCoord(isCorner, lo, hi, fromEnd, slots) {
  const span = hi - lo; // number of cubies minus one
  const blockSize = factorial(span + 1);
  const lastSlot = slots - 1;
  const field = isCorner ? 'cp' : 'ep';
  const order = new Array(span + 1).fill(0);
  return {
    size: choose(lastSlot + 1, span + 1) * blockSize,
    corners: isCorner,
    get(cube) {
      const perm = cube[field];
      for (let i = 0; i <= span; i++) order[i] = -1;
      let comb = 0;
      let seen = 0;
      if (fromEnd) {
        for (let j = lastSlot; j >= 0; j--) {
          if (lo <= perm[j] && perm[j] <= hi) {
            comb += choose(lastSlot - j, seen + 1);
            order[span - seen] = perm[j];
            seen++;
          }
        }
      } else {
        for (let j = 0; j <= lastSlot; j++) {
          if (lo <= perm[j] && perm[j] <= hi) {
            comb += choose(j, seen + 1);
            order[seen] = perm[j];
            seen++;
          }
        }
      }
      let lehmer = 0;
      for (let j = span; j >= 0; j--) {
        let k = 0;
        while (order[j] !== lo + j) {
          rotLeft(order, 0, j);
          k++;
        }
        lehmer = (j + 1) * lehmer + k;
      }
      return comb * blockSize + lehmer;
    },
    set(cube, index) {
      for (let i = 0; i <= span; i++) order[i] = i + lo;
      let b = index % blockSize;
      let a = (index / blockSize) | 0;
      const perm = cube[field];
      for (let i = 0; i <= lastSlot; i++) perm[i] = -1;
      for (let j = 1; j <= span; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotRight(order, 0, j);
          k--;
        }
      }
      let x = span;
      if (fromEnd) {
        for (let j = 0; j <= lastSlot; j++) {
          const c = choose(lastSlot - j, x + 1);
          if (a - c >= 0) {
            perm[j] = order[span - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = lastSlot; j >= 0; j--) {
          const c = choose(j, x + 1);
          if (a - c >= 0) {
            perm[j] = order[x];
            a -= c;
            x--;
          }
        }
      }
    },
  };
}

// The coordinates the search uses.
const COORDS = {
  twist: { size: 2187, get: twistOf, set: setTwist, corners: true },
  flip: { size: 2048, get: flipOf, set: setFlip, corners: false },
  // Positions of the four middle edges (FR, FL, BL, BR = 8..11), from the end.
  slice: subPermCoord(false, 8, 11, true, 12), // size 11880; slice = value / 24
  cornersUD: subPermCoord(true, 0, 5, false, 8), // size 20160
  // The six U/D edges among the eight U/D slots only: in phase 2 they never
  // leave those slots, so this coordinate has size C(8,6) * 6! = 20160.
  edgesUD: subPermCoord(false, 0, 5, false, 8), // size 20160
  edgesURtoUL: subPermCoord(false, 0, 2, false, 12), // size 1320
  edgesUBtoDF: subPermCoord(false, 3, 5, false, 12), // size 1320
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  }
  return s % 2;
};

// ---------------------------------------------------------------- tables
//
// Move tables say where each coordinate goes under each of the 18 moves;
// pruning tables say, for a pair of coordinates, a lower bound on the moves
// still needed (built by breadth-first search from the solved pair). All
// are built once at startup from the definitions above, so the search is
// just array lookups.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE_FULL = 11880; // slice coordinate (slice1 * 24 + slice2)
const N_SLICE1 = 495; // which slots hold the middle edges
const N_SLICE2 = 24; // their order
const N_PERM_UD = 20160; // six U/D corners, or six U/D edges, permuted
const N_SMALL_PERM = 1320; // three edges permuted

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const P2_INDEX = new Int8Array(18).fill(-1);
for (let k = 0; k < MOVES2.length; k++) P2_INDEX[MOVES2[k]] = k;
// Whether a move flips the corner parity: every quarter turn cycles four
// corners (an odd permutation), so it flips; a half turn does not.
const PARITY_FLIP = new Uint8Array(18);
for (let m = 0; m < 18; m++) {
  PARITY_FLIP[m] = m % 3 !== 1 ? 1 : 0;
}

// After a move of face `last` (6 = no move yet), the faces that may follow:
// never the same face twice, and opposite faces only in the order U before
// D, R before L, F before B, so U D and D U are not both searched.
function allowedFaces(last) {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) out.push(face);
  }
  return out;
}
const NEXT_FACES = Array.from({ length: 7 }, (_, last) => allowedFaces(last));
// The same, as move numbers, for phase 1 (all 18 moves) and phase 2.
const NEXT1 = NEXT_FACES.map((faces) => {
  const moves = [];
  for (const f of faces) for (let p = 0; p < 3; p++) moves.push(f * 3 + p);
  return moves;
});
const NEXT2 = NEXT_FACES.map((faces) => {
  const moves = [];
  for (const f of faces) for (let p = 0; p < 3; p++) {
    const m = f * 3 + p;
    if (P2_INDEX[m] >= 0) moves.push(m);
  }
  return moves;
});

const T = {}; // the tables, built by buildTables()

// A move table for one coordinate: for each value, apply each quarter turn
// to a cube holding that value and read the value back. `moves` is the list
// of move numbers to tabulate (18 for most, the 10 phase-2 moves for the
// U/D-edge coordinate, which is only defined inside phase 2).
function buildMoveTable(coord, moves) {
  const table = new Int32Array(coord.size * moves.length);
  const cube = new Cube();
  for (let v = 0; v < coord.size; v++) {
    coord.set(cube, v);
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const face = QUARTER_TURNS[(m / 3) | 0];
      const steps = m % 3;
      for (let s = 0; s <= steps; s++) {
        if (coord.corners) cube.turnCorners(face);
        else cube.turnEdges(face);
      }
      table[v * moves.length + k] = coord.get(cube);
      // Undo the move by turning the same face (3 - steps) more times.
      for (let s = steps; s < 3; s++) {
        if (coord.corners) cube.turnCorners(face);
        else cube.turnEdges(face);
      }
    }
  }
  return table;
}

// A pruning table by breadth-first search: table[i] is the fewest moves
// from state i to state 0, following `moves`, where next(i, m) is the state
// after move m. Unreachable states stay 255 (they do not occur here).
function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (let k = 0; k < moves.length; k++) {
        const j = next(i, moves[k]);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

function buildTables() {
  if (T.ready) return;
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Coordinates that move with all 18 turns.
  T.twistMove = buildMoveTable(COORDS.twist, all18);
  T.flipMove = buildMoveTable(COORDS.flip, all18);
  T.sliceMove = buildMoveTable(COORDS.slice, all18);
  T.cornersUDMove = buildMoveTable(COORDS.cornersUD, all18);
  T.urToULMove = buildMoveTable(COORDS.edgesURtoUL, all18);
  T.ubToDFMove = buildMoveTable(COORDS.edgesUBtoDF, all18);
  // The U/D-edge coordinate is only defined inside phase 2 (its six edges
  // stay in the eight U/D slots there), so tabulate phase-2 moves only.
  T.edgesUDMove = buildMoveTable(COORDS.edgesUD, MOVES2);

  // The slice coordinate splits as slice1 * 24 + slice2; the two halves
  // move independently of each other in the sense below.
  T.slice1Move = new Int16Array(N_SLICE1 * 18);
  for (let s = 0; s < N_SLICE1; s++) {
    for (let m = 0; m < 18; m++) T.slice1Move[s * 18 + m] = (T.sliceMove[s * 24 * 18 + m] / 24) | 0;
  }
  // Inside phase 2 the middle edges stay in the middle layer, so slice1 is
  // 0 and the slice coordinate is just slice2; tabulate its phase-2 moves.
  T.slice2Move = new Int8Array(N_SLICE2 * MOVES2.length);
  for (let s = 0; s < N_SLICE2; s++) {
    for (let k = 0; k < MOVES2.length; k++) T.slice2Move[s * MOVES2.length + k] = T.sliceMove[s * 18 + MOVES2[k]] % 24;
  }

  // Merging the two three-edge coordinates into the six-edge one: for each
  // pair of values under 336 (the phase-2 range of each), place the three
  // edges of each on one cube and read the six-edge coordinate back.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.edgesURtoUL.set(a, x);
      COORDS.edgesUBtoDF.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORDS.edgesUD.get(b);
    }
  }

  // Phase-1 pruning: (slice1, flip) and (slice1, twist) lower bounds.
  T.pruneSliceFlip = buildPruningTable(N_SLICE1 * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flipMove[flip * 18 + m] * N_SLICE1 + T.slice1Move[slice * 18 + m];
  });
  T.pruneSliceTwist = buildPruningTable(N_SLICE1 * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twistMove[twist * 18 + m] * N_SLICE1 + T.slice1Move[slice * 18 + m];
  });
  // A third phase-1 bound: the twist and flip coordinates together.
  T.pruneTwistFlip = buildPruningTable(N_TWIST * N_FLIP, all18, (i, m) => {
    const flip = i % N_FLIP;
    const twist = (i / N_FLIP) | 0;
    return T.twistMove[twist * 18 + m] * N_FLIP + T.flipMove[flip * 18 + m];
  });
  // Phase-2 pruning: (slice2, edgesUD, parity) and (slice2, cornersUD, parity).
  // The table layout is ((coordinate * 24 + slice2) * 2 + parity).
  const p2nextEdges = (i, m) => {
    const parity = i % 2;
    const slice2 = ((i / 2) | 0) % N_SLICE2;
    const c = (i / (2 * N_SLICE2)) | 0;
    const k = P2_INDEX[m];
    return (T.edgesUDMove[c * MOVES2.length + k] * N_SLICE2 + T.slice2Move[slice2 * MOVES2.length + k]) * 2 + (parity ^ PARITY_FLIP[m]);
  };
  const p2nextCorners = (i, m) => {
    const parity = i % 2;
    const slice2 = ((i / 2) | 0) % N_SLICE2;
    const c = (i / (2 * N_SLICE2)) | 0;
    const k = P2_INDEX[m];
    return (T.cornersUDMove[c * 18 + m] * N_SLICE2 + T.slice2Move[slice2 * MOVES2.length + k]) * 2 + (parity ^ PARITY_FLIP[m]);
  };
  T.pruneEdgesUD = buildPruningTable(N_SLICE2 * N_PERM_UD * 2, MOVES2, p2nextEdges);
  T.pruneCornersUD = buildPruningTable(N_SLICE2 * N_PERM_UD * 2, MOVES2, p2nextCorners);
  T.ready = true;
}

// ---------------------------------------------------------------- the search
//
// Iterative deepening over the phase-1 depth: for each phase-1 length d1,
// every phase-1 path of that length that reaches the subgroup is followed
// by a phase-2 search for the shortest completion. The best (shortest)
// solution found within the node budget wins. The budget counts search
// nodes, never the clock, so the program is deterministic.

const MAX_LEN = 22;
const NODES_PER_CUBE = 40000000;

function solveCube(cube, nodeLimit) {
  buildTables();
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const sliceFull0 = COORDS.slice.get(cube);
  const slice0 = (sliceFull0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const corners0 = COORDS.cornersUD.get(cube);
  const urToUL0 = COORDS.edgesURtoUL.get(cube);
  const ubToDF0 = COORDS.edgesUBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = MAX_LEN + 1;
  let spent = 0;
  let stop = false;

  const bound1 = (flip, twist, slice) =>
    Math.max(
      T.pruneSliceFlip[flip * N_SLICE1 + slice],
      T.pruneSliceTwist[twist * N_SLICE1 + slice],
      T.pruneTwistFlip[twist * N_FLIP + flip],
    );
  const bound2 = (edgesUD, cornersUD, slice2, parity) =>
    Math.max(
      T.pruneEdgesUD[(edgesUD * N_SLICE2 + slice2) * 2 + parity],
      T.pruneCornersUD[(cornersUD * N_SLICE2 + slice2) * 2 + parity],
    );

  function phase2(depth, togo, edgesUD, cornersUD, slice2, parity, lastFace) {
    if (++spent > nodeLimit) {
      stop = true;
      return false;
    }
    const b = bound2(edgesUD, cornersUD, slice2, parity);
    if (togo === 0) return b === 0;
    if (b > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const pk = P2_INDEX[m];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.edgesUDMove[edgesUD * MOVES2.length + pk],
          T.cornersUDMove[cornersUD * 18 + m],
          T.slice2Move[slice2 * MOVES2.length + pk],
          parity ^ PARITY_FLIP[m],
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let cornersUD = corners0;
    let sliceFull = sliceFull0;
    let parity = parity0;
    let urToUL = urToUL0;
    let ubToDF = ubToDF0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      cornersUD = T.cornersUDMove[cornersUD * 18 + m];
      sliceFull = T.sliceMove[sliceFull * 18 + m];
      parity ^= PARITY_FLIP[m];
      urToUL = T.urToULMove[urToUL * 18 + m];
      ubToDF = T.ubToDFMove[ubToDF * 18 + m];
    }
    const edgesUD = T.merge[urToUL * 336 + ubToDF];
    if (edgesUD < 0) return;
    // Inside the subgroup slice1 is 0, so the full slice coordinate is slice2.
    const slice2 = sliceFull;
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = bound2(edgesUD, cornersUD, slice2, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edgesUD, cornersUD, slice2, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, lastFace) {
    if (++spent > nodeLimit) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup, and not a phase-1 path whose last move is itself a
      // phase-2 move (that solution is found again with a shorter phase 1).
      if (bound1(flip, twist, slice) === 0 && (depth === 0 || P2_INDEX[path[depth - 1]] < 0)) {
        startPhase2(depth);
      }
      return;
    }
    if (bound1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flipMove[flip * 18 + m],
        T.twistMove[twist * 18 + m],
        T.slice1Move[slice * 18 + m],
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent };
}

// ---------------------------------------------------------------- the driver

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves } = solveCube(cube, NODES_PER_CUBE);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
