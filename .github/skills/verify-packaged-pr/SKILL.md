---
name: verify-packaged-pr
license: Apache-2.0
description: Run or diagnose CodeFactory's packaged Windows acceptance checks for a pull request, including the portable CLI, installed Desktop and VSIX, and missing local/* statuses.
---

# Verify a packaged pull request

1. Identify the commit under review and use a clean checkout. The [acceptance runner](../../../scripts/check-pr.py) builds a Git archive of `HEAD`. With `--pr`, it also requires the open PR's head to equal local `HEAD` and contain the current base commit.
2. Use an interactive Windows session with Node.js 22+, Python 3.11+, Git, and the runtimes specified in [Local pull request checks](../../../README.md#local-pull-request-checks). Set `ELECTRON_DIST` to the extracted, pinned x64 Electron directory, `CODEFACTORY_PLAYWRIGHT` to the installed Playwright package directory, and `CODEFACTORY_VSCODE` to the VS Code executable. If the Windows environment is unavailable, run `npm test` where supported, report that source-suite result, and identify the packaged checks that remain outstanding.
3. From the repository root, run `py -3 scripts/check-pr.py` for local verification. Add `--pr <number>` to verify the PR identity using authenticated GitHub CLI. When publishing commit statuses is in scope, run `py -3 scripts/check-pr.py --pr <number> --publish`. This runs all four groups and posts their results as they finish.
4. Open the run directory printed by the runner, under `dist/pr-checks/<commit>/<run-id>/`. Use the failing group's log to identify the first failed command. Check `results.json` for the tested commit, group outcomes and package checksums. A new head requires a fresh run.
5. For a merge-readiness check, read back the current PR head and confirm `local/engine`, `local/cli`, `local/desktop-windows` and `local/vscode` each report success on that SHA. Report any missing or failing context alongside the local evidence.
