---
name: verify-desktop-interactions
license: Apache-2.0
description: Reproduce and verify CodeFactory Desktop interaction bugs involving focus, hit targets, stale selections, or refresh races in the installed Electron app.
---

# Verify a Desktop interaction

1. Trace the affected control from its visible label or DOM ID. The Desktop packager assembles the sidebar and workbench from `apps/desktop/media/` and copies shared chat controls and dialogs from `apps/editor/media/`. Check `apps/desktop/package.py` to find the source that ships. Follow calls through `apps/desktop/preload.cjs` to the main process when the action depends on host state.
2. Reproduce the user's gesture in the nearest scenario under `apps/desktop/tests/`. For a sidebar click lost on refresh, see `sidebar-flow.cjs`, which holds the pointer down while history updates, releases it, and checks the selected session ID. For keyboard search, see `conversation-search-keys.cjs`, which verifies the focused transcript match after a refresh during search. Use the affected window size for a clipped control or displaced hit target.
3. Wait for the state needed by the next action. Before sending in a reopened chat, wait for the intended session ID and an editable composer. For cancellation, wait for the new turn to start streaming. Assert the resulting turn, selected text, or focus in that same conversation. A generic enabled button can belong to the previous chat.
4. Run the installed app scenario in an interactive Windows session with Node.js 22+ and `CODEFACTORY_PLAYWRIGHT` pointing to the Playwright package directory. From the repository root, supply the executable path for a disposable installation built from the committed checkout.

   ```powershell
   $env:CODEFACTORY_QA_EXPECTED_COMMIT = git rev-parse HEAD
   node apps/desktop/tests/packaged.cjs "C:\path\to\candidate\CodeFactory.exe"
   ```

   The runner creates temporary workspaces and loopback providers, and checks the candidate build across relaunches. For a fresh build and installation, use the [local PR check procedure](../../../README.md#local-pull-request-checks). Record the tested commit, gesture and observed result.
