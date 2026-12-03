// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
//
// One program answers all 10 instances of a set in a single run. Each puzzle.txt
// holds "<width> <height>", then one line of block lengths per row, then one per
// column ("0" for an empty line). The answer is /output/<id>/solution.txt: one
// line per row of '#' (filled) and '.' (empty).
//
// Method, in four layers:
//   1. Exact line solving. Every line is solved with a small automaton: states
//      are (blocks placed so far, length of the block currently open), and a
//      forward pass plus a backward pass over the line decide, for every cell,
//      whether it can be filled, empty, or both in some placement of the clue
//      that agrees with the cells already known. Cells forced one way are set.
//   2. Propagation. Solved lines mark the crossing lines dirty, so only lines
//      that can move are re-solved, until a fixed point (or a contradiction).
//   3. Probing. When propagation stalls, every unknown cell is tried both ways
//      on a copy with propagation; a value that contradicts is ruled out, the
//      other value's whole propagated consequence is adopted, and cells both
//      trials agree on are set. This repeats until a full pass moves nothing.
//   4. Depth-first search. If probing stalls too, branch on the first unknown
//      cell of the line with the fewest unknown cells, filled first, and
//      recurse with propagation at every node.
//
// Everything is budgeted by counted work (line solves and search nodes), never
// by the wall clock, so two runs on the same set write identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Reading a puzzle
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const { width, height } = puzzle;
  const out = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Line plans: the automaton of one clue, built once per line and reused.
// ---------------------------------------------------------------------------
//
// States are numbered so state 0 is "no block open, 0 blocks placed" and the
// last state is "all blocks placed, in the trailing gap". For block j the
// states (j, 0) .. (j, clue[j]) sit at base[j] .. base[j] + clue[j], where
// base[j] is the running total of (clue[t] + 1) over earlier blocks t < j.
// From a state, nextF / nextE give the state after a filled / empty cell,
// or -1 when that value cannot follow. A line may end in the trailing gap
// or the moment its last block completes (endAlt).

function buildPlan(clue) {
  const k = clue.length;
  const base = new Array(k);
  let s = 0;
  for (let j = 0; j < k; j++) {
    base[j] = s;
    s += clue[j] + 1;
  }
  const accept = s; // the "all blocks placed" state
  const S = s + 1;
  const nextF = new Int16Array(S).fill(-1);
  const nextE = new Int16Array(S).fill(-1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const b = base[j];
    nextE[b] = b; // gap cell: stay in the gap before block j
    if (len >= 1) nextF[b] = b + 1; // start block j
    for (let r = 1; r < len; r++) nextF[b + r] = b + r + 1; // grow block j
    // b + len: block j complete; an empty cell closes it and moves on.
    nextE[b + len] = j + 1 < k ? base[j + 1] : accept;
  }
  nextE[accept] = accept; // trailing gap: empty stays
  const endAlt = k > 0 ? base[k - 1] + clue[k - 1] : -1;
  return { S, accept, endAlt, nextF, nextE };
}

// ---------------------------------------------------------------------------
// One line, solved exactly.
// ---------------------------------------------------------------------------
//
// cells: the line's current values (UNKNOWN / FILLED / EMPTY).
// out:   receives the line's forced values (a cell both ways possible stays UNKNOWN).
// Returns false when no placement of the clue fits the known cells.
// scratch: { fwd, bwd } flat bitsets, sized (maxLen + 1) * maxStates, reused.

function solveLine(cells, plan, out, scratch) {
  const L = cells.length;
  const { S, accept, endAlt, nextF, nextE } = plan;
  const fwd = scratch.fwd;
  const bwd = scratch.bwd;
  const span = (L + 1) * S;
  fwd.fill(0, 0, span);
  fwd[0] = 1; // state 0 before the first cell
  for (let i = 0; i < L; i++) {
    const from = i * S;
    const to = (i + 1) * S;
    const c = cells[i];
    const allowF = c !== EMPTY;
    const allowE = c !== FILLED;
    for (let s = 0; s < S; s++) {
      if (!fwd[from + s]) continue;
      if (allowE) {
        const ns = nextE[s];
        if (ns >= 0) fwd[to + ns] = 1;
      }
      if (allowF) {
        const ns = nextF[s];
        if (ns >= 0) fwd[to + ns] = 1;
      }
    }
  }
  if (!fwd[L * S + accept] && (endAlt < 0 || !fwd[L * S + endAlt])) return false;
  bwd.fill(0, 0, span);
  bwd[L * S + accept] = 1;
  if (endAlt >= 0) bwd[L * S + endAlt] = 1;
  for (let i = L - 1; i >= 0; i--) {
    const at = i * S;
    const after = (i + 1) * S;
    const c = cells[i];
    const allowF = c !== EMPTY;
    const allowE = c !== FILLED;
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (allowE) {
        const ns = nextE[s];
        if (ns >= 0 && bwd[after + ns]) ok = true;
      }
      if (!ok && allowF) {
        const ns = nextF[s];
        if (ns >= 0 && bwd[after + ns]) ok = true;
      }
      bwd[at + s] = ok ? 1 : 0;
    }
  }
  for (let i = 0; i < L; i++) {
    const from = i * S;
    const after = (i + 1) * S;
    // A cell already known only offers its own value; an unknown cell both.
    const tryF = cells[i] !== EMPTY;
    const tryE = cells[i] !== FILLED;
    let canF = false;
    let canE = false;
    for (let s = 0; s < S; s++) {
      if (!fwd[from + s]) continue;
      if (tryF && !canF) {
        const ns = nextF[s];
        if (ns >= 0 && bwd[after + ns]) canF = true;
      }
      if (tryE && !canE) {
        const ns = nextE[s];
        if (ns >= 0 && bwd[after + ns]) canE = true;
      }
      if (canF && canE) break;
    }
    if (!canF && !canE) return false;
    out[i] = canF && canE ? UNKNOWN : canF ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point.
// ---------------------------------------------------------------------------

function makeContext(puzzle) {
  const { width: W, height: H } = puzzle;
  const rowPlans = puzzle.rows.map(buildPlan);
  const colPlans = puzzle.cols.map(buildPlan);
  let maxS = 1;
  let maxL = 1;
  for (const p of rowPlans) {
    if (p.S > maxS) maxS = p.S;
    if (W > maxL) maxL = W;
  }
  for (const p of colPlans) {
    if (p.S > maxS) maxS = p.S;
    if (H > maxL) maxL = H;
  }
  return {
    puzzle,
    rowPlans,
    colPlans,
    scratch: {
      fwd: new Uint8Array((maxL + 1) * maxS),
      bwd: new Uint8Array((maxL + 1) * maxS),
    },
    rowBuf: new Int8Array(W),
    rowOut: new Int8Array(W),
    colBuf: new Int8Array(H),
    colOut: new Int8Array(H),
    rowDirty: new Uint8Array(H),
    colDirty: new Uint8Array(W),
    // Counted work, in line solves. Budgets are set per puzzle by the driver.
    work: 0,
    nodes: 0,
    found: null,
    out: false,
  };
}

// Propagate line solving until nothing moves. grid is changed in place.
// `limit` caps the line solves this call may spend (counted from ctx.work);
// the call returns 'over' when it runs out. dirtyRows / dirtyCols seed the
// queues (null means every line); lines a change touches join as it goes.
// Returns 'solved', 'stuck', 'contradiction', or 'over'.
function propagate(ctx, grid, limit, dirtyRows, dirtyCols) {
  const { puzzle, rowPlans, colPlans, scratch } = ctx;
  const { width: W, height: H } = puzzle;
  const rowDirty = dirtyRows ?? ctx.rowDirty;
  const colDirty = dirtyCols ?? ctx.colDirty;
  if (!dirtyRows) rowDirty.fill(1);
  if (!dirtyCols) colDirty.fill(1);
  const cap = ctx.work + limit;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        ctx.rowBuf[x] = grid[y * W + x];
        if (ctx.rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++ctx.work > cap) return 'over';
      if (!solveLine(ctx.rowBuf, rowPlans[y], ctx.rowOut, scratch)) {
        return 'contradiction';
      }
      for (let x = 0; x < W; x++) {
        if (ctx.rowOut[x] !== ctx.rowBuf[x]) {
          grid[y * W + x] = ctx.rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        ctx.colBuf[y] = grid[y * W + x];
        if (ctx.colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++ctx.work > cap) return 'over';
      if (!solveLine(ctx.colBuf, colPlans[x], ctx.colOut, scratch)) {
        return 'contradiction';
      }
      for (let y = 0; y < H; y++) {
        if (ctx.colOut[y] !== ctx.colBuf[y]) {
          grid[y * W + x] = ctx.colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyAll(ctx, grid) ? 'solved' : 'contradiction';
}

// A full grid satisfies every clue: recompute each line's blocks and compare.
function verifyAll(ctx, grid) {
  const { puzzle } = ctx;
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const blocksOf = (get, n) => {
    const out = [];
    let run = 0;
    for (let i = 0; i < n; i++) {
      if (get(i) === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < H; y++) {
    if (!same(blocksOf((x) => grid[y * W + x], W), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!same(blocksOf((y) => grid[y * W + x], H), cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Probing: try every unknown cell both ways.
// ---------------------------------------------------------------------------

// How much of the puzzle's counted-work budget is still unspent.
function workLeft(ctx) {
  return Math.max(0, ctx.workLimit - ctx.work);
}

// One trial: the grid with `cell` set to `value`, propagated from just that
// cell's row and column. A trial that spends its own small cap returns 'over'
// with a partial grid: every cell it did set is still forced, so that grid
// stays usable for agreement, just never proof of a contradiction.
// Returns { grid, status }.
function trial(ctx, grid, cell, value) {
  const g = grid.slice();
  g[cell] = value;
  const { width: W, height: H } = ctx.puzzle;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const status = propagate(ctx, g, Math.min(workLeft(ctx), 5000), dr, dc);
  return { grid: g, status };
}

// Probe `grid` in place until a full pass moves nothing.
// Returns 'solved', 'stuck', 'contradiction', or 'over' (budget spent).
function probe(ctx, grid) {
  let status = propagate(ctx, grid, workLeft(ctx));
  if (status !== 'stuck') return status;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const a = trial(ctx, grid, cell, FILLED);
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      const b = trial(ctx, grid, cell, EMPTY);
      if (b.status === 'solved') {
        grid.set(b.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') {
        return 'contradiction';
      }
      let changed = false;
      if (a.status === 'contradiction') {
        // Filled contradicts: the cell is empty, with everything that follows.
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        // Neither contradicts: keep the cells both trials agree on. Both
        // grids are sound partial assignments, so agreement is forced.
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const st = propagate(ctx, grid, workLeft(ctx));
          if (st !== 'stuck') return st;
        }
      }
      if (changed) moved = true;
      if (ctx.work > ctx.workLimit) return 'over';
    }
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Depth-first search over propagation.
// ---------------------------------------------------------------------------

// The branch cell: the first unknown cell of the line (row or column) with
// the fewest unknown cells. Deterministic, and it attacks the tightest line.
function branchCell(ctx, grid) {
  const { width: W, height: H } = ctx.puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// `dirty` seeds the first propagation with only the branch cell's lines
// (null at the root: every line). The grid passed in is already propagated
// to a fixed point except for that cell, so this stays complete.
function search(ctx, grid, depth, dirty) {
  // Depth is capped only against runaway recursion: a solution path on the
  // biggest puzzles needs thousands of branching decisions, because each
  // one sets few cells when propagation is weak.
  if (ctx.out || ctx.found || depth > 10000) return;
  ctx.nodes++;
  if (ctx.nodes > ctx.nodeLimit) {
    ctx.out = true;
    return;
  }
  const status = propagate(ctx, grid, workLeft(ctx), dirty?.rows, dirty?.cols);
  if (status === 'over') {
    ctx.out = true;
    return;
  }
  if (status === 'contradiction') return;
  if (status === 'solved') {
    ctx.found = grid;
    return;
  }
  const cell = branchCell(ctx, grid);
  if (cell < 0) return;
  const { width: W, height: H } = ctx.puzzle;
  for (const v of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[cell] = v;
    // Fresh dirty flags per branch: propagate consumes the ones it is given.
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    search(ctx, next, depth + 1, { rows: dr, cols: dc });
    if (ctx.out || ctx.found) return;
  }
}

// Solve one puzzle. Returns { grid, solved, work, nodes, probeWork }.
// Budgets are counted work, never the clock, so runs are deterministic.
function solvePuzzle(puzzle, budgets) {
  const ctx = makeContext(puzzle);
  ctx.workLimit = budgets.work;
  ctx.nodeLimit = budgets.nodes;
  ctx.nodes = 0;
  ctx.found = null;
  ctx.out = false;
  const grid = new Int8Array(puzzle.width * puzzle.height);
  let status = propagate(ctx, grid, workLeft(ctx));
  const workAfterProp = ctx.work;
  if (status === 'solved') {
    return { grid, solved: true, work: ctx.work, nodes: 0, probeWork: 0 };
  }
  if (status === 'contradiction' || status === 'over') {
    return { grid, solved: false, work: ctx.work, nodes: 0, probeWork: 0 };
  }
  status = probe(ctx, grid);
  const probeWork = ctx.work - workAfterProp;
  if (status === 'solved') return { grid, solved: true, work: ctx.work, nodes: 0, probeWork };
  if (status === 'contradiction' || status === 'over') {
    return { grid, solved: false, work: ctx.work, nodes: 0, probeWork };
  }
  search(ctx, grid, 0, null);
  if (ctx.found) return { grid: ctx.found, solved: true, work: ctx.work, nodes: ctx.nodes, probeWork };
  return { grid, solved: false, work: ctx.work, nodes: ctx.nodes, probeWork };
}

// ---------------------------------------------------------------------------
// Driver: every instance in /input, one answer file each in /output.
// ---------------------------------------------------------------------------

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work budgets per puzzle, by size. The big tier (60 to 70 a side) is kept on
// a short leash: its lines barely constrain anything, so probing and search
// spend a lot and find nothing there, and the set's one 60 s wall is shared.
// Small and medium puzzles solve far inside their budgets.
function budgetsFor(puzzle) {
  const cells = puzzle.width * puzzle.height;
  if (cells <= 900) return { work: 120000, nodes: 8000 };
  if (cells <= 2600) return { work: 200000, nodes: 8000 };
  return { work: 50000, nodes: 3000 };
}

for (const id of readdirSync(INPUT).sort()) {
  let puzzle;
  try {
    puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  } catch {
    continue;
  }
  const result = solvePuzzle(puzzle, budgetsFor(puzzle));
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, result.grid));
}
