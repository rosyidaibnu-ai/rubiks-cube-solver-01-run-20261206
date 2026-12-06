# rubiks-cube-solver-01-run-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rosyidaibnu-ai/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/rosyidaibnu-ai/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver written from scratch for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty: Kociemba's two-phase algorithm (cubie model, twist/flip/slice and corner/edge permutation coordinates, pruning tables, IDA*) that keeps searching for shorter solutions instead of stopping at the first one, over twelve views of the cube — the cube itself, its inverse, and the cube rotated so each of its six faces is on top, each rotation changing the phase-1 axis. Every budget is a fixed node count, never the clock, so two runs write identical bytes.

Local practice grade (kit `grade-local`, practice set drawn from drand round 34540713): **670,673 / 1,000,000** — average solution 19.8 moves over the 10 cubes, all solved, both executions identical, 7.8 s of the 60 s wall budget. The house baseline (make.fun's two-phase 1.0.0) grades **585,405** on the same set.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/cube.txt` (54-letter facelet string, Kociemba order) for each instance and writes `/output/<id>/solution.txt` (moves separated by spaces, half-turn metric). Node 22 runs it as-is; no dependencies, no network.
