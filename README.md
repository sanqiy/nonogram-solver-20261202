# Nonogram Solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/sanqiy/nonogram-solver-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/sanqiy/nonogram-solver-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver built for make.fun's
[Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202)
bounty ($150 in USDC).

One program, `main.ts`, answers all 10 instances of a set in a single run
(Node 22, no dependencies, no network). Each instance's `puzzle.txt` holds the
width and height, then the block lengths of every row and every column; the
program writes `/output/<id>/solution.txt` with `#` for filled cells and `.`
for empty ones.

## How it solves

1. **Exact line solving.** Each line is solved with a small automaton whose
   states are (blocks placed so far, length of the block currently open). A
   forward pass plus a backward pass decide, for every cell, whether it can be
   filled, empty, or both in some placement of the clue that agrees with the
   cells already known. Forced cells are set.
2. **Propagation.** Solved lines mark the crossing lines dirty, so only lines
   that can move are re-solved, until a fixed point (or a contradiction).
3. **Probing.** When propagation stalls, every unknown cell is tried both
   ways on a copy with propagation; a value that contradicts is ruled out,
   the other value's whole propagated consequence is adopted, and cells both
   trials agree on are set. This repeats until a full pass moves nothing.
4. **Depth-first search.** If probing stalls too, the solver branches on the
   first unknown cell of the line with the fewest unknown cells, filled
   first, and recurses with propagation at every node.

Everything is budgeted by counted work (line solves and search nodes), never
by the wall clock, so two runs on the same set write identical bytes. If a
puzzle's budget runs out, it is still answered with a valid-format grid
(unknown cells written empty), so every instance is always answered.

## Practice-set results

On the kit's practice set the solver scores **600,000 / 1,000,000**
(solves i001–i006; the four 60–70-a-side puzzles stay unsolved) in about
12 seconds for the whole set — against 200,000 for the house baseline
(line-guess 1.0.0), which solves i001 and i003.

## Run it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see `LICENSE`.
