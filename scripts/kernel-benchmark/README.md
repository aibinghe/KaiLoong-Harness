# Kernel benchmark entrypoints

Run from the Desktop workspace root. These commands keep their work and logs in a new output directory; they do not modify the installed Desktop application or daily conversation storage.

## Measured-usage replay

```sh
npm run bench:kernel -- --mode replay --output /tmp/fluxagent-ledger-check
```

This replays the sanitized usage facts from the completed 23-request engineering task through the current normalizer, event log and V2 repository. Each envelope is submitted twice, and each request receives repeated cumulative reports. A new Node process reloads the journal and must recover exactly 856,333 input, 784,256 cached and 40,750 output tokens. It makes **zero model calls**; its 91.58% is historical fixture data, not a fresh cache-performance result.

Use a fresh output directory on each run. The generated report is written to `report.json`. Temporary conversation storage is removed after verification.

## Live engineering regression

```sh
npm run bench:kernel:live -- --task invoice-fix --output /tmp/fluxagent-invoice-candidate
```

This uses the configured connection through native Electron credential protection. It sends real requests and consumes provider tokens. Pass `--model <provider-model-id>` to select a model for this run. The full approval policy enables shell execution and resolves to `danger-full-access`. The driver records the configured and effective profiles and disables delegation and MCP. Each task uses a separate synthetic workspace.

| Task | Independent checks |
| --- | --- |
| `invoice-fix` | Exact arithmetic, malformed inputs, discount limits and tax rounding. |
| `cursor-pagination` | Stable pagination after insertion and deletion, same-timestamp ordering, immutable input, canonical encoding and validation. The verifier reports each regression and behavior check separately. |
| `python-label-test-recovery` | A clean Python test launch, the same suite from a different working directory, a real failing test's exit code, and Unicode label index behavior. Requires `python3` and uses only the standard library. |
| `pytest-time-windows` | Real pytest collection and assertion failures, interval validation and clipping, input integrity, retained tests, and a failing assertion injected by the verifier. Requires `python3` and a dedicated pytest virtual environment. |

Results include the actual attempt records, tool results, runtime outcome, independent verification output, execution duration and token totals. `environment.json` includes the model, route fingerprint, reasoning settings and artifact hashes. The latest record for each physical attempt is counted once. Unknown or interrupted consumption remains explicit. A reopened repository and a fresh Node process must recover the same totals from the event log.

Each run has a 15-minute timeout and a 24-attempt limit. A reported pass requires completed work and successful independent verification. The launcher exits with status 1 for a failed run or a setup error.

## Compare macOS package kernels

```sh
node scripts/kernel-benchmark/run-package.mjs \
  --app /Applications/FluxAgent.app \
  --scratch /tmp/fluxagent-cursor-package \
  --output /tmp/fluxagent-cursor-run \
  --model deepseek-v4.1-flash --task cursor-pagination
```

Use fresh scratch and output paths for each signed package. The driver checks the macOS signature, extracts the package's own runtime modules and uses the local Electron runtime for both runs. `benchmark-package.json` in the scratch directory records the ASAR hash and benchmark driver hash. Use matching settings and review the observed protocol and request settings before comparing results. Provider cache behavior is observable in the usage records.

The pagination seed can also be verified locally with zero model calls. The initial verifier exits 1 with six regression groups passing and eight behavior groups failing. The seed also lacks the requested README.

```sh
seed=$(mktemp -d)
node --import tsx --input-type=module -e \
  'import { liveTasks } from "./scripts/kernel-benchmark/tasks.ts"; liveTasks["cursor-pagination"].prepare(process.argv[1])' "$seed"
node scripts/kernel-benchmark/verify-cursor.mjs "$seed"
```

Use the same seed command with `liveTasks["python-label-test-recovery"]` and verify it with `python3 scripts/kernel-benchmark/verify-python-labels.py "$seed"`. The initial launcher fails during import or discovery. Explicit discovery with the seed's source directory runs three tests and exposes two assertion failures. The external verifier tests root and foreign working directories and injects a failing assertion into a temporary copy.

For `pytest-time-windows`, export `FLUXAGENT_BENCH_PYTEST_PYTHON` with the absolute `bin/python` path in a dedicated POSIX virtual environment containing pytest. The runner copies that environment into each synthetic workspace so the task uses the same relative command in every run. The verifier independently launches the configured interpreter with a fresh native JUnit report. A clean seed fails collection with exit 2. Setting `pythonpath` to `src` exposes two failing assertions and one passing test. Keep the source of the dedicated environment and the model settings fixed when comparing packages.

## Live Workbench stop and restart

```sh
node scripts/kernel-benchmark/restart-workbench.mjs \
  --baseline /path/to/baseline/FluxAgent.app \
  --current /Applications/FluxAgent.app \
  --output /tmp/fluxagent-dispatch-restart \
  --model deepseek-v4.1-flash
```

Use signed macOS bundles and a new output directory. This runner uses Node's permission mode and the local Electron binary. The model uses the configured route and an isolated Workbench profile, with file tools restricted to the synthetic workspace. Each package runs twice in baseline, current, current, baseline order. Each phase has a 12-attempt limit and a three-minute execution budget.

The first request includes both stages of the dispatch rollup task. The driver runs the original decoder tests in an independent process after a successful edit. Once those tests pass, it uses Workbench's conversation stop on the next live model attempt. A new Electron process opens the same conversation and receives a short continuation request. The driver checks the restored original task, cancelled run, tool result identities, usage and file version before sending that request. Independent contract checks and the original project tests run after completion. The verifier processes use Node permissions with access to the fixture files.

`comparison.json` tracks individual outcomes and usage for both phases. The manifest records package and driver hashes. Each attempt preserves stop and resume reports, the model request records, and the independent test output. Optional `--baseline-extract` and `--current-extract` reuse existing benchmark extractions after verifying the signed ASAR fingerprint and the selected runtime module bytes.

## Live compaction and continuation

```sh
node scripts/kernel-benchmark/compact-workbench.mjs \
  --app /Applications/FluxAgent.app \
  --output /tmp/fluxagent-shard-compaction \
  --model deepseek-v4.1-flash
```

The benchmark uses a signed package runtime and a separate profile. The first phase diagnoses two failing Node tests and records a real command log. After six release-note turns, the driver copies the checkpoint. The first branch continues in the original process. The second branch restores the checkpoint under the same workspace path, compacts the conversation and then opens it in a new process. The verifier checks source changes, the original project tests, and whether the model reopens the initial failure log and runs the tests again.

The request probe records payload size and message counts at the provider adapter boundary. It records whether the first continuation contains the original tool message or the retained log source in the handoff. The probe retains these observations without writing credentials or the raw request. The command executor accepts one exact foreground test command with Node permissions. Pass `--extract` to reuse a verified benchmark extraction.

## Current coverage

- P0 measured-usage replay, four live engineering tasks, and Workbench restart and compaction scenarios are available.
- B1 workspace-guard prompt: stored under `tasks/`; its full independent verifier remains in the prior engineering artifact and has not yet been generalized here.
- B3 covers a real failing test, compaction, log lookup and repair compared against uninterrupted continuation. B4 covers a committed file edit, stopping a model attempt and opening the same conversation in a new process. B4 command coverage, B5/B6 drivers and multi-size resource baselines are in progress.
- Request accounting covers the main model and non-streamed context compaction, including compatibility and transport retries. Existing subagent progress statistics are still separate; per-attempt subagent coverage remains an outstanding P1 item.

Do not compare different task sizes or claim a replay as a live optimization gain. See `docs/plans/kernel-optimization.md` for the full acceptance plan.
