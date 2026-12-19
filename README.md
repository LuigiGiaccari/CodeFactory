# CodeFactory

CodeFactory 0.1.0 provides a CLI, a Windows desktop app, and a VS Code extension. They share the same engine for routing, streaming, workspace file tools, edit approval, and session history. The clients load provider settings from a private file on the machine that makes the request.

## Run locally

Use Node.js 22 or later. Set `CODEFACTORY_PROFILE` to an absolute path, or put `profile.json` in `%LOCALAPPDATA%/CodeFactory` on Windows or `$XDG_CONFIG_HOME/CodeFactory` on Unix (defaults to `~/.config/CodeFactory`). The profile can refer to an API key by environment variable name. Keep the key and private profile outside the checkout.

```sh
node apps/cli/main.js profiles
node apps/cli/main.js models
node apps/cli/main.js route
node apps/cli/main.js run --prompt "Describe this workspace" --json
node apps/cli/main.js chat
```

`route` displays the ordered candidates without sending a model request. Pass `--profile <lane>` to choose a routing profile or `--model <id>` to pin one model. In a terminal, chat streams the response and asks before writing a file. Pipeline callers can use `run --stdin --json` and explicitly allow edits with `--approve-edits`. Use `--no-tools` for conversation without workspace file access. Saved sessions are under the user data directory, keyed by workspace. Use `sessions` to list them and `--session <id>` to continue one.

A minimal external profile for a local service can use this shape. Replace the sample model ID with one the service accepts.

```json
{
  "version": 1,
  "connection": { "baseURL": "http://127.0.0.1:8080/v1" },
  "models": [{ "id": "sample-model" }],
  "defaultProfile": "standard",
  "profiles": [{ "id": "standard", "pool": ["sample-model"], "rules": [] }]
}
```

For a remote service, use HTTPS and set `connection.apiKeyEnv` to your credential variable name. Streamed OpenAI-compatible chat completions and non-streaming JSON responses are supported. The provider connection uses the system trust store where the runtime supports it.

## Search and run a project test

Ask any client to find the code behind a failing test, reproduce the failure, fix it, and rerun the test. The shared engine searches for literal text or filenames. Text matches include the relative path and line number. Search skips hidden paths, symlinks, common build and dependency directories, and binary or oversized text files. In Git checkouts, Git must be on PATH so search can enumerate tracked and unignored files.

Before each command, the client shows the workspace, executable, and literal arguments. Review them and choose whether to run it once. File changes proposed through the editor have their own approval. An approved program runs from the workspace with your OS permissions and can change files itself. Its exit status and up to 32 KiB of output go back to the model and into the conversation. Foreground commands have a two-minute limit. Windows uses Windows PowerShell to manage child processes and requires an explicit interpreter for scripts.

For a noninteractive CLI run, supply `--command-approvals <file>` with a JSON array in a file outside the workspace. Each matching entry authorizes one execution in that invocation. To run the same test before and after a repair, supply two entries:

```json
[
  { "command": "node", "args": ["--test", "total.test.cjs"] },
  { "command": "node", "args": ["--test", "total.test.cjs"] }
]
```

Batch file edits also require `--approve-edits`. Use `--no-tools` for conversation without workspace access or command execution.

## Conversation costs and bug reports

Each session keeps a ledger for model requests, retries, tool turns, and model-assisted routing. All clients show reported charges, estimates, and calls whose cost is unknown. To estimate from token usage, set a model's `pricing` in the external profile, for example `{"currency":"USD","inputPerMillion":1,"outputPerMillion":2}`. Optional cache read and write rates use the same units. If a provider rejects streaming usage requests, set `connection.includeUsage` to `false`. A resumed conversation retains its original rates and charges.

```sh
node apps/cli/main.js cost --session <id> --json
node apps/cli/main.js report --session <id> --description "The reply stopped midway"
node apps/cli/main.js report --session <id> --description "The reply stopped midway" --github
```

In chat, use `/cost` or `/report`. The desktop and editor also provide conversation totals and a report dialog. Reports are saved in the external user data directory. They include the description, outcome, aggregate usage and diagnostic counts. Including user and assistant messages requires opting in. Review free text for sensitive information before sharing.

To file a GitHub issue, sign in with GitHub CLI. Review the exact title, body, and destination before choosing **Create GitHub issue**. The default destination is the public project repository. Override it with `reporting.githubRepository` in the private profile to use a private repository. Noninteractive callers can run `issue-preview --report <id> --json`, review the result, then run `issue-create --report <id> --confirm <preview-id>`.

## Build and test

Run `node --test` from the repository root. The tests use synthetic profiles and a local provider. Package the clients with Python 3. On Windows, `py -3` can replace `python`.

| Client | Build | Use |
| --- | --- | --- |
| CLI | `python scripts/package-cli.py` | Extract `dist/CodeFactory-CLI-0.1.0.zip` and run `codefactory` or `codefactory.cmd` with Node on PATH. |
| Editor | `python apps/editor/package.py` | Install the VSIX in `apps/editor/dist`, then run **CodeFactory: Open Chat** in a trusted workspace. |
| Desktop | `python apps/desktop/package.py --electron-dist <stock-electron-directory>` | Use the x64 Electron version pinned in `apps/desktop/package.json`. Extract the Windows zip in `apps/desktop/dist` and launch `application/CodeFactory.exe`. |

Both graphical clients can choose an external profile and workspace, stream or cancel a request, attach text, approve an edit, and resume a saved session. Desktop opens in dark mode on first launch. Use the **Theme** selector in the header to choose Dark or Light. Desktop remembers the choice, including for its edit review window. VS Code follows the editor theme. The broader migration and its parity criteria are in [the implementation scope](docs/implementation-scope.md).

## Local pull request checks

Run the full suite in an interactive Windows desktop session with Node.js 22+, Python 3.11+, Git, VS Code, the pinned x64 Electron distribution, and a local Playwright installation. Set `ELECTRON_DIST` to the stock runtime directory, `CODEFACTORY_PLAYWRIGHT` to the installed Playwright package directory, and `CODEFACTORY_VSCODE` to the VS Code executable. Run from a clean checkout of the commit under review.

```powershell
py -3 scripts/check-pr.py
# For an open PR, publish the results of the run with an authenticated GitHub CLI.
py -3 scripts/check-pr.py --pr <number> --publish
```

The command tests an archive of the commit and uses disposable settings, conversations, and loopback providers. Four GitHub statuses cover engine tests, the portable CLI, the installed Windows desktop app, and the installed VSIX in VS Code. Each package is also checked against the engine in the tested commit and scanned for the private test marker. The desktop and editor tests open isolated windows. Logs, package checksums, and a receipt are saved in `dist/pr-checks/<commit>/`.

The publishing mode verifies that the commit is the open PR head and contains its current base. A new push needs a fresh run. Maintainers can require the four `local/*` statuses listed in the PR template in the default branch's protection settings.
