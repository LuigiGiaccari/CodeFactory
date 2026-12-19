# CodeFactory 0.1.0

CodeFactory is a provider-neutral application that runs tool-using AI conversations in a desktop app, a terminal, and a VS Code or Cursor extension. All three clients share session, routing, tool, and storage behavior. This document defines the first release and how to verify it. It does not describe a shipped build.

## What goes where

| Location | Contents |
| --- | --- |
| Public source and release packages | Independently written agent engine, host integrations, configuration schema, generic routing logic, generated test fixtures, neutral artwork, and applicable dependency licenses. |
| User-selected private profile | Gateway URL, protocol, header configuration, credential references, model IDs and capabilities, routing profiles, ordered pools, classifier and fallback choices, budgets, and release channel settings. |
| OS credential store or process environment | Keys and access tokens. Profiles identify a credential by reference. Desktop and editor webviews never receive a resolved key. |
| User data directory outside any checkout | Conversations, global memory, workspace-specific memory, settings, and local state. Give each workspace a stable identifier and a separate namespace. |

Use the same profile contract for all three clients. Support an explicit profile path (proposed environment variable `CODEFACTORY_PROFILE`) and an optional external data directory (`CODEFACTORY_HOME`). A project cannot silently override the user's trusted profile, redirect a credential to a different host, or read another workspace's memory. A first launch without a profile should open setup or explain how to select a profile. Validate unknown model references, missing credentials, and empty route pools before sending a request. Preserve configured model IDs so saved selections work across restarts. Store user-written memory externally even when the workspace is itself a Git repository.

## Deliverables and acceptance

| Deliverable | What must work in the 0.1.0 package |
| --- | --- |
| Shared engine | Stream model output, call tools, apply approvals, cancel and retry, resume sessions, compact context, apply rules and hooks, route between configured models, and account for usage. Exercise file edits, shell tools, background processes, attachments, and external tool servers. |
| CLI | Interactive and noninteractive runs, pipeline input, structured output, meaningful exit codes, portable packaging, install, update and rollback where supported. Isolate temporary run files while preserving explicitly selected user state. |
| Desktop | Installable Windows application with project and conversation management, streamed chat, drafts, attachments, tool approvals, review of changes, worktrees, settings, and update/download/restart. Verify a fresh install and an upgrade. Include a Linux package and its update path in the platform matrix wherever the baseline ships them. |
| Editor extension | A VSIX that installs in both VS Code and Cursor. Exercise activation, panel and commands, streamed conversations, approvals, workspace edits, diagnostics, settings, managed memory, and update/reload. Exercise a remote extension host with a profile on the machine that sends the request. |
| Shared workflows | Compare ask, plan and execution behavior, conversation history/search, restart and recovery, model selection, routing fallbacks, and task worktrees in every client that supports them. |
| Product identity | Version all three products at 0.1.0. Assign distinct application, extension, command, package, update, and storage identifiers. A fresh install must coexist with other applications. Existing data can be imported from an explicitly selected external location without modifying the original. |
| Conversation accounting | Preserve a per-conversation cost ledger across restarts. Include model routing, retries, and tool turns. Distinguish provider-reported charges, estimates, and unavailable prices or usage. |
| Conversation bug reports | Save a private diagnostic report, optionally include a transcript, and allow the user to preview and file a GitHub issue from the conversation. |

## Work sequence

1. **Capture a behavioral baseline.** Keep the product inventory, reference packages, configuration, and observed results outside this repository. Record the platforms and entry points actually supported for each feature. Record behavioral observations with synthetic inputs. Do not copy source, tests, recordings, assets, commit history, or binaries into this project.
2. **Prove one session end to end.** Build a CLI that loads an external profile, streams a response from a local test endpoint, proposes one workspace edit, waits for approval, and resumes the saved session after restart. Repeat with a private profile on the authorized network.
3. **Implement routing and persistence.** Compare route selection against private reference cases for ordinary requests, failure and retry, missing capabilities, and exhausted budgets. Compare user and workspace memory across two workspaces and two processes. Preserve customer-specific choices in the external files.
4. **Build the two graphical hosts.** Reuse the new shared engine. Verify the Desktop installer and the VSIX in actual hosts, including file changes and restart behavior. Track outstanding features per host rather than assuming an engine test covers a UI.
5. **Package and exercise updates.** Build the three distributables from a fresh public checkout with Bun and Node, with no private profile present. Install them in isolated user directories, supply private configuration afterward, and test a version transition using a separate test channel. Exercise inaccessible manifests, downloads, and recovery. Identifiers for the new product require a one-time migration for existing installations.

## How to decide whether the port is ready

Run the same behavioral cases on the reference client and the independently built client using disposable workspaces. For deterministic checks, compare the selected model, tool arguments, approval decisions, edits, persisted state, exit status, and update outcome. Compare streaming and tool behavior rather than exact prose from live models. For each host and platform, record pass, fail, unsupported by the reference, or untested. Exclude the editor pipeline launcher, Grafana tracker, DevOps MCP integration, and CI Board from the migration and parity comparison. CLI pipeline input and structured output stay in scope.

Inspect the tracked files, Git history intended for publication, and unpacked release artifacts, including bundled JavaScript, dependency notices, source maps, archives and icons. Search for restricted names and deployment-specific values using a private denylist stored outside the repository. Use a disposable profile with unique sentinel values during packaging tests and verify no sentinel appears in the source or artifacts. Verify credentials and memory are absent from logs, diagnostics, and package contents. Check attribution and license obligations before selecting dependencies.

Public build verification and private integration verification are separate results. A build succeeds when clean source produces installable packages. Feature parity requires passing the reference cases with externally supplied settings on each applicable client.
