# <img src="assets/brand/factory-c.png" alt="" width="40" height="40" align="center"> CodeFactory

CodeFactory provides a CLI, a Windows desktop app, and a VS Code extension. They share the same engine for routing, streaming, workspace file tools, edit approval, and session history. The clients load provider settings from a private file on the machine that makes the request.

CodeFactory is licensed under the [Apache License 2.0](LICENSE). The CLI, Desktop, and VS Code release packages each include a copy. Bundled third-party components retain their own licenses.

## Install and update

Download your package from [CodeFactory Releases](https://github.com/LuigiGiaccari/CodeFactory/releases/latest). If you already have 0.1.0, install the new package once using the instructions below. The built-in updater starts with 0.1.1.

| Client | Install the release | Check for future releases |
| --- | --- | --- |
| Windows Desktop | Extract the entire Desktop ZIP, close CodeFactory, and run the included `install.ps1`. | From 0.1.5 onward Desktop checks at startup and every four hours, then downloads and verifies available releases. Choose **Restart to update** to install and reopen, or quit normally to install on exit. |
| Portable CLI | Extract the CLI ZIP to a new folder. Use its `codefactory.cmd` on Windows or `codefactory` on Unix with Node.js 22+ on PATH. | Run `codefactory update` to check, then `codefactory update --install` to install. Unix installations require `/usr/bin/unzip` to apply an update. |
| VS Code | Use **Extensions: Install from VSIX…** and select the downloaded `.vsix` file. | Run **CodeFactory: Check for Updates** from the Command Palette and accept the installation prompt. |

Updates use the public GitHub release and verify the downloaded package's size and SHA-256 digest. Your provider profile and conversations remain in their external data directories.

Closing Desktop pauses running conversations. On the next launch, Desktop reopens each interrupted chat in its project and worktree and continues from its saved progress. Selecting **Stop** ends that turn. **Restart to update** uses the same recovery. If a detached background job is using the Windows installation, Desktop stays open and restarts automatically when the job finishes. Select **Cancel scheduled restart** to keep Desktop open.

The desktop window title shows the version, project and active folder. Open **Settings** to check for updates or change the appearance. **Help → About CodeFactory** shows the running version, source commit, platform, executable, desktop data folder and provider profile path. **Copy build info** copies these details, including the full commit.

To upgrade from Desktop 0.1.1–0.1.4, use **Check for updates**, approve the update, close all CodeFactory windows, and reopen Desktop after installation. Future releases use the restart action.

## Run locally

Use Node.js 22 or later. Set `CODEFACTORY_PROFILE` to an absolute path, or put `profile.json` in `%LOCALAPPDATA%/CodeFactory` on Windows or `$XDG_CONFIG_HOME/CodeFactory` on Unix (defaults to `~/.config/CodeFactory`). The profile can refer to an API key by environment variable name. Keep the key and private profile outside the checkout.

```sh
node apps/cli/main.js profiles
node apps/cli/main.js models
node apps/cli/main.js route
node apps/cli/main.js run --prompt "Describe this workspace" --json
node apps/cli/main.js chat
```

`route` displays the ordered candidates without sending a model request. Pass `--profile <lane>` to choose a routing profile or `--model <id>` to pin one model. In a terminal, chat streams the response and asks before writing a file by default. Pipeline callers can use `run --stdin --json` and explicitly allow edits with `--approve-edits`. Use `--no-tools` for conversation without workspace tools. Saved sessions are under the user data directory, keyed by workspace. Use `sessions` to list them and `--session <id>` to continue one.

Use `git diff | codefactory run --stdin --prompt "Find missing tests"` to send an instruction along with piped material. With `--stdin` alone, the pipe supplies the entire prompt.

Use `codefactory run --stdin --stream` to follow a batch run from CI. Each stdout line is a JSON object. `activity` events name the phase, model and current tool when applicable. `text` events carry answer fragments. The last event has `type: "result"` and a status of `succeeded`, `failed` or `cancelled`. A successful result includes the session ID, answer and cost. Errors also go to stderr and set a nonzero exit code. With `--output-schema`, the stream omits draft text and returns the validated JSON in the terminal event's `value` field.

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

Use `codefactory run --workspace . --prompt "Generate the reports" --artifacts-dir reports` to collect outputs for CI. The terminal JSON result lists new and content-changed files in `artifacts`, each with a workspace-relative `path`, byte `size`, and `sha256`. Combine it with `--stream` to receive progress and one final result. A run that fails after writing files can still report partial outputs. The snapshots compare regular files under the selected directory and skip symbolic links. Give concurrent runs separate output directories to distinguish their files.

### Choose and favorite models

For a single turn, type `Use <model name> to <task>` or `/model <id> <task>` in any chat client. Quote names containing spaces after `/model`. For example, `/model sample-model Review this change` sends the review and its tool follow-ups to that model. A failed pinned request reports the error. The next ordinary turn resumes the previous routing selection.

For a model-specific part of a larger task, ask the coordinator to consult that model, for example `Draft a plan and ask sample-model to review it`. The `consult_model` tool sends the worker a self-contained text task and returns its model ID and answer. Worker calls appear in conversation usage. When the coordinator omits the model, a router uses its worker rules and a pinned coordinator uses its own model. To choose a worker outside that selection, name it in your request.

To send separate messages, write “Say these things to different models” and list one `say <message> to <model>` per line. Each recipient gets its own consultation. If a name is missing from the catalog or matches several models, reply to the clarification with a full model ID to continue the batch.

In Desktop or VS Code, open **Automatic model** in the chat controls. Choose **Free** or **Paid** to narrow the list, then select a model for this conversation. The chat remembers your selection when you reopen it. Choose **Automatic model** in the picker to return to the routing profile. Focus a model to read its description in the narrow Desktop picker. Each row has a favorite star. Click the star to add or remove a favorite. Starred models appear first, and **Favorites** shows just those models. Favorites are shared by clients using the same CodeFactory user data directory. In Desktop, each row shows the price tier and usable input capacity. Focus or hover over a model to see its full ID.

To change which model a router tries first, open **Settings → Router settings** in Desktop or **Router settings** in the VS Code chat. In Desktop, the selected model has its own reorder controls. Open **Suggestion model** to change the model used for prompt improvements and follow-ups. Choose a routing preset, move your first choice to the top, arrange any preferred fallbacks, and choose **Save order**. The next automatic request on that preset tries the first eligible model in your list. Other models in the preset remain available if needed. A model you select explicitly in chat takes precedence.

To set the models for delegated work, select **Subagents** under **Choose models for**. Select the preferred worker and choose **Move to first**, then arrange its backups. **Save order** applies the changes to that routing preset.

For routine delegated lookups, Frontier prefers Haiku 5.5, Balanced prefers Kimi K2.6, and Auto Free prefers a compact Qwen. For implementation, diagnosis and evidence comparison, Frontier and Balanced prefer the configured large worker, or Kimi when the profile uses model families. A configured long-context worker can take over when shorter workers cannot fit the input. Worker selection is local and a saved worker order takes precedence. Eligibility still depends on the delegating model, input capacity, and allowed price tier. Auto Free uses only models identified as free in the catalog.

The **Routing profile** selector in Desktop and VS Code remembers your choice for each provider configuration file across chats and app restarts. If the provider removes that preset, select an available preset or **Default routing profile** to send again.

Each preset has its own order. Choose **Automatic** from the **Order** selector and save to return to its configured routing rules.

For a manual model-generated conversation summary, choose a concrete model in the picker before clicking **Compact context**, or run `codefactory compact --session <id> --model <id>`. This selection applies to that summary. A profile configured for basic compaction summarizes locally.

A routing preset can limit automatic use of a model by estimated input size. For example, `"automaticInputLimits": {"sample-model": 100000}` keeps that model eligible through 100,000 estimated input tokens. The router checks again as tool results add context. Selecting the model explicitly uses its configured provider limits.

The CLI shows the same descriptions, price tiers and stars with `codefactory models`. Use `models --tier free`, `models --tier paid` or `models --favorites` to narrow the list. Use `models --star <id>` or `models --unstar <id>` to change a favorite, then `run --model <id>` or `chat --model <id>` to use it.

In the private profile, a model can include a `displayName` and a brief `description`. Without a description, CodeFactory summarizes its configured capabilities. Search the model picker by name, ID, capability such as `images`, or words from the description. The active price or favorites filter still applies. A positive token rate, including a cache rate, marks a model as paid. All-zero rates mark it as free. For a model without rates, set `"priceTier": "free"` or `"priceTier": "paid"` if you know its tier. Models with neither rates nor a tier appear under **All** with **Price unknown**.

### Configure the Balanced and Frontier presets

Add `routerModels` to your private profile and map each role to a distinct ID in its `models` catalog. All three clients then offer the `balance` and `frontier` routing presets. For example, a local service might expose these IDs.

```json
{
  "routerModels": {
    "planner": "lab/planner",
    "coder": "lab/coder",
    "smallWorker": "lab/fast",
    "largeWorker": "lab/worker",
    "longContext": "lab/long"
  }
}
```

Select **frontier** in the routing profile picker or pass `--profile frontier` in the CLI. Frontier prefers the planner for design and review, and the coder for implementation. Balanced prefers the coder for both. In the generated presets the small worker has a 100,000-token automatic limit, and the long-context rule leads from 180,000 tokens when the designated model is eligible. Configure `promptCache` on individual model entries according to their gateway's protocol.

Existing named presets take precedence. To upgrade the coder in an existing `balance` preset, add `"previousBalancedCoders": ["lab/old-coder"]` inside `routerModels`. CodeFactory replaces those references in that preset when loading the profile. A fresh profile can omit `profiles` and choose `"defaultProfile": "balance"` or `"defaultProfile": "frontier"`.

#### Use a decision model for ambiguous Frontier tasks

Add `frontierDecision` to the private provider profile to offer a separate `frontier-decision` routing preset. The example uses the five roles already mapped by `routerModels`. If you maintain a custom named `frontier` preset, you can instead supply those same five role mappings inside `frontierDecision.roles`. The selector is a decision endpoint on the configured gateway and can be separate from the catalog of chat models.

```json
{
  "frontierDecision": {
    "model": "lab/decision-model",
    "path": "v1/decisions",
    "displayName": "Frontier with decision routing"
  }
}
```

Choose the new preset in Desktop or VS Code, or pass `--profile frontier-decision` to CLI `run` or `chat`. The regular Frontier preset and the configured default keep their original behavior. The endpoint path is relative to the connection base URL. It must accept a named `choice` question and return a selected choice and its probability.

An explicit model assignment wins for that operation. The engine can handle clear tasks locally when their intent agrees with the existing route. For ambiguous work, it filters candidates by capability and input size, then offers the selector a short task description and the eligible roles. Tool rounds reuse the operation’s choice while it remains eligible. Identical decisions share one call within a turn, with a maximum of four new decision calls per turn. The ordinary rules handle large-context workers, low-confidence replies and gateway outages. A rate-limited decision service observes its retry delay or a one-minute cooldown in the running engine.

The small worker has a ceiling of 100,000 estimated input tokens. Actual automatic dispatch also checks the serialized text and tool schemas with a conservative byte allowance, and excludes uncounted images. Requests can therefore move to another model below the estimated ceiling. Explicit assignments retain the target model’s own context limit.

The usage ledger records decision requests separately from completions. The selector receives a bounded task excerpt and coarse context size. Completion prompts retain their usual cacheable prefixes. The CLI’s `route` command and draft previews inspect the deterministic candidates locally. Use `run` or `chat` to exercise the live selector.

## Search and run a project test

Ask any client to find the code behind a failing test, reproduce the failure, fix it, and rerun the test. The shared engine searches for literal text or filenames. Text matches include the relative path and line number. Search skips hidden paths, symlinks, common build and dependency directories, and binary or oversized text files. In Git checkouts, Git must be on PATH so search can enumerate tracked and unignored files.

When a command needs approval, the client shows the workspace, executable, and literal arguments. Review them and choose whether to run it once. File changes proposed through the editor have their own permission. An approved program runs from the workspace with your OS permissions and can change files itself. Its exit status and up to 32 KiB of output go back to the model and into the conversation. Foreground commands have a two-minute limit. Windows uses Windows PowerShell to manage child processes and requires an explicit interpreter for scripts.

For a noninteractive CLI run, supply `--command-approvals <file>` with a JSON array in a file outside the workspace. Each matching entry authorizes one execution in that invocation. The following file permits the same test to run twice.

```json
[
  { "command": "node", "args": ["--test", "total.test.cjs"] },
  { "command": "node", "args": ["--test", "total.test.cjs"] }
]
```

A command approval file limits the run to its listed commands even when automatic command approval is enabled. To allow batch file edits, enable the Act edit permission or pass `--approve-edits` for that invocation.

Workspace search accepts a workspace-relative `folder` and a filename pattern such as `*.cpp` in `fileGlob`. Patterns apply recursively under the selected folder. Filename searches rank exact names and stems first. Text searches prioritize whole identifiers and qualified names within the scan limit.

### Project instructions and precise edits

CodeFactory runs up to four adjacent, automatically approved file reads or searches at once. Results stay in request order. Edits and operations requiring approval run in sequence. With automatic reads enabled, the next turn also tells the model which previously edited paths changed or disappeared on disk, including after a conversation resumes.

Put project instructions in `AGENTS.md` at the workspace root. Put directory-specific guidance in a nested `AGENTS.md`. The engine loads applicable guides as it works on a path. You can also give the CLI a relative path with `run --path src/parser.js`. For personal instructions, set `rules.userFiles` to an array of absolute paths outside the workspace in your private profile. Applicable instruction text is sent to the configured model. Set `rules.enabled` to `false` to disable instruction files, or change `rules.maxTokens` from its default of 4,000. With `--no-tools`, only configured personal instructions can load.

Open **Instructions** in Desktop or VS Code, or run `codefactory rules --workspace . --path src/parser.js`, to see the sources for a path. The list shows personal guides first, followed by project guides from the root to the nearest directory.

The model can read up to 256 lines at a time using 1-based inclusive line numbers. A range can return up to 512 KiB and scan up to 64 MiB from the start of the file. Targeted edits support UTF-8 files up to 8 MiB. For a targeted edit, it supplies the exact old and new text. A unique match produces a review showing the affected line, surrounding context, and removed and added text. You can inspect the complete proposed file before deciding. Ambiguous matches, a declined proposal, or a stale file leave the file untouched. Ask and Plan retain their existing restrictions.

## Conversation workflows

In Desktop, **Skills & agents → All fields** can match a name and a description together. Before a bulk change, check the source and individual entries you want to affect. **Undo switches** reverses recent batches in that tab, starting with the latest. An unchanged rescan keeps the last comparison available until you close the dialog.

In the Desktop composer, open **Options** and choose **Skills & agents**. In VS Code, choose **Skills & agents** in the composer. The **Skills** and **Agents** tabs show workspace and personal definitions, their sources, and the estimated tokens in each instruction body. Use the switches to enable individual definitions or a whole tab for the current workspace. Search by name or filter to **In this chat** or **Disabled**. The count beside **Apply to chat** includes selections on both tabs. Saved conversations remember their choices. Turning off a definition skips it until you enable it again.

Built-in skills load on demand when you ask about CodeFactory. Try “Which chats are open?”, “How do I schedule a weekday build check?”, “Why did we choose SQLite?”, “How did my background build finish?” or “Where is my preference for metric units saved?” Open-chat counts cover all Desktop windows or the current VS Code window. The CLI offers the four skills that work without a tab list.

When a turn loads skills, expand the **Loaded skill** or **Loaded skills** indicator to see their names and token estimates. In the CLI, use `codefactory skills list` or `codefactory agents list` to find resource IDs. For example, `codefactory skills off --id <id>` disables one skill and `codefactory agents on --all` enables all agents in the workspace.

Put agent instructions in `.codefactory/agents/reviewer.md` and skill instructions in `.codefactory/skills/review/SKILL.md`, or use the corresponding directories under `.agents`, `.github`, `.cline`, `.clinerules`, `.claude`, `.cursor`, or `.ai`. CodeFactory checks both the workspace and your home folder. Markdown definitions can start with frontmatter containing `name`, `description`, or `disabled: true`. The chosen bodies enter the conversation's model instructions, with its current mode, model, and permissions.

The picker accepts `.md` and `.mdc` files, and agent files named `.yaml` or `.yml` that contain a frontmatter header followed by Markdown instructions. It also recognizes descriptive `license`, `compatibility`, and `metadata` fields. Definitions that request unsupported settings such as `skills` or `modelId` show the field that prevents selection.

An agent can restrict its tools using an inline list such as `tools: [read, search, edit, execute]` or a YAML list with one tool per line. Use a family name or an exact CodeFactory tool name. The picker shows which tools the current mode makes available. Unknown tools are skipped. Tool-enabled conversations can always consult a model or delegate a scoped investigation. Investigators receive only the parent's permitted inspection tools, so an agent with `tools: []` can delegate text reasoning. Omitting `tools` keeps the conversation's usual tool set.

A turn starts with 12 rounds of tools by default. The allowance grows once to 32 when the agent uses an investigator to inspect files, reads a Git revision, or inspects a selected secondary repository. Read and search tools accept an optional `revision` such as `origin/stage`, in both primary and secondary repositories. They use local Git objects and return the resolved commit. A read-only investigator can make up to 24 reads across eight inspection rounds before summarizing its findings. Set `maxToolRounds` at the top level of the external profile to select a fixed parent allowance from 1 to 64. After the last round, CodeFactory asks the model to report the results and any unfinished work. Each new user turn starts with a fresh allowance.

If a selected secondary repository is checked out on a different branch and its search folder is missing, CodeFactory retries at the revision named in your request. It returns the resolved commit and, with read access, opens excerpts from up to two matching files. When a request mentions multiple revisions, the agent can specify the intended one on the search.

When a text answer reaches its output limit or the final answer stream breaks, CodeFactory can ask for the missing text with tools disabled. If a continuation fails before delivering new text, an automatic route can try another eligible model. Once part of a continuation has been shown, a further interruption saves the accumulated reply. A pinned conversation honors its model selection. Every attempt uses the conversation's spending budget.

If a provider reaches its output limit before delivering an answer or a complete tool call, CodeFactory discards the unfinished batch and requests smaller calls using the saved results. A committed workspace edit permits one additional repair later in the turn. When these repairs run out, an automatic route can continue through unused eligible models once each for that failure. A pinned conversation keeps its selected model. The same context, tool permissions and spending checks apply throughout recovery.

Act requests offering `write_file` start at the selected model's catalog output ceiling. When the profile omits a ceiling, CodeFactory requests up to 65,536 tokens. Both automatic routes and explicit picks respect the model's remaining context. For a priced model in the budget's currency, CodeFactory reserves the estimated input at the highest listed input or cache rate with a 10% token margin, then limits the requested output to the remaining conversation budget. If the next input and one output token would exceed the threshold, the usual budget approval runs before dispatch. Provider metering determines the final cost.

If a gateway cuts off early, recovery retains the requested allowance where it fits. At the model's ceiling, CodeFactory asks for smaller complete calls. Later tool-enabled requests to the same model can retain a successful recovery allowance. A new turn or steering correction restores the starting allowance for its mode and tools. Reports include the requested allowance when explicit and the observed output count when available.

For streaming completions, `connection.timeoutMs` limits the wait for the first model output and the gap between subsequent text, reasoning, refusal, or tool-call fragments. Heartbeats and usage updates do not extend that wait. JSON completions use the timeout for the whole request. Cancellation remains effective while a response is streaming.

Put reusable prompts in `.codefactory/workflows/<name>.md`. For example, the included `release-check.md` uses `$ARGUMENTS` for the release tag. Type `/workflows` in interactive chat to list procedures or `/release-check v1.2.3` to expand one. CLI, Desktop, and VS Code let you edit the expanded request before sending it. Only the invoked procedure enters the prompt. In the desktop and VS Code composers, type a slash and part of the name to see matching workflows. Enter previews the first match. Use the arrow keys to choose another. Review the expanded draft before sending it. Choose **Send as text** to submit an unrecognized command literally.

With memory enabled, the assistant can search for a phrase in earlier conversations in the same workspace and read the exchange around a match. Side questions, tool output, and unsent drafts are excluded. Open a cited message directly in Desktop or VS Code, or pass its link to `codefactory history --source <conversation-link> --workspace <dir>`.

When a targeted edit misses, CodeFactory suggests a nearby line range and identifies the first difference if it finds a similar passage. With automatic reads enabled, the feedback includes short excerpts of the expected and current lines. A write still requires a unique exact match.

### Act permissions

The mode selector uses blue for Ask, purple for Plan, and green for Act. A lightning bolt and an amber highlight on **Permissions · Full Automatic** show when all six Act permissions are enabled.

In Desktop or VS Code, choose **Act → Permissions**. A fresh chat opens with **This and future conversations** selected. Choose **Full Automatic** and **Apply** to remember that choice across workspaces and app restarts. Choose **Only this conversation** for a chat-specific override. After a chat has its own settings, the dialog opens on that scope. You can still select **Defaults for new conversations** to change how future chats start. Saved chats and their overrides retain their permissions when reopened.

| Allow without asking | What the model can do in Act |
| --- | --- |
| Read files and search | Read workspace files, search, query editor context, and recall enabled memory. |
| Edit files | Create, replace, and edit workspace files. |
| Run commands | Launch programs and background jobs on the workspace host. They start in the workspace and can read or write absolute paths on other drives with your operating-system permissions. |
| Use MCP tools | Start a configured MCP server and invoke its tools. |
| Search the web | Send a query to DuckDuckGo and return result titles, URLs, and snippets to the model. |

**Read other conversations** allows Act to read sent messages from a referenced Desktop chat. Enable it for this chat or in the defaults for new chats. Sending a prompt to another chat still asks for approval. Existing Full Automatic settings include conversation reads.

New installations enable **Read** only. **Full Automatic** selects all six permissions. Clear all six to ask every time. Choose **Apply** to save. With MCP set to ask, you review the server launch and each tool invocation separately. Commands and MCP servers run with your operating-system permissions.

To try built-in web search, ask an Act conversation to search the web for a topic. The approval shows the provider and the exact query before it leaves your machine. Search uses DuckDuckGo’s HTML results and requires no API key or MCP setup. Conversations and defaults saved before Web was added ask for approval until you explicitly enable automatic web searches.

The CLI uses the same settings. Use `permissions` to inspect them and `--auto-approve` to set the complete list for the selected scope. Use `all` for Full Automatic or `none` to ask every time.

```sh
codefactory permissions
codefactory permissions --auto-approve read,edit
codefactory permissions --workspace . --session <id> --auto-approve read,web
codefactory permissions --workspace . --session <id> --auto-approve none
```

### Connect Azure DevOps

Open **Settings → Azure DevOps** in Desktop or **Conversation actions → Azure DevOps** in VS Code. Enter your HTTPS collection URL (including the collection path for Azure DevOps Server), choose a sign-in method and save. **Test saved connection** checks the identity returned by the server. An optional default project and repository support chats outside an ADO checkout. In a checkout, the engine matches the Git remote to a saved connection. For multiple matches, name the connection, project and repository in your request.

**Personal access token** reads `AZURE_DEVOPS_PAT` by default on Windows or Linux. To use an existing variable with a different name, enter its name in **PAT environment variable**. Launch the client from an environment that has the token. **Windows integrated** uses the Windows account running CodeFactory. The connection uses the system's HTTPS trust and the configured REST API version (default 7.1). Settings are shared by clients using the same CodeFactory user data directory.

The CLI supports the same settings. For example, with your collection and project names:

```sh
codefactory ado save work --collection https://ado.example.invalid/tfs/Collection --auth pat --project ExampleProject
codefactory ado test work
codefactory ado list
```

Ask “Why did CI fail on the PR for my current branch?” or “Which active bugs are assigned to me?” Ask and Plan can inspect PRs, policy checks, work items, pipelines, builds, log ranges and test results. ADO results enter the active conversation and its configured model context. In Act you can create or update a PR, abandon or complete it, update a work item using its revision, recycle or restore it, upload and verify an attachment, download files to an existing workspace folder, or queue and manage builds. Each write, download or general REST call shows the target and details for approval. Noninteractive CLI runs decline these approvals. If a change has an uncertain outcome, inspect the server before retrying. Desktop's watched pull requests also accept ADO PR URLs.

### Manage MCP servers

In Desktop, open **Settings → MCP servers**. In VS Code, choose **MCP servers** beside **Choose profile**. The panel lists the local stdio servers in the selected provider profile, including ones you previously configured by hand.

Choose **Add server**, enter its name and executable, and add each argument separately. For a Node-based server, use `node` as the executable and the full path to its entry point as one argument. You can also set a timeout, add environment variables, or pass a named variable from the host environment. Choose **Save server** to make it available for the next Act turn.

Choose **Edit** to change an existing server. Stored literal environment values are masked and preserved when you edit other fields. Use **Disable** to keep a configuration for later and **Enable** to make it available again. Act permissions control approval for server launches and tool calls.

With a workspace open, choose **Test connection** beside a saved server. CodeFactory starts it in the current workspace, lists the names and descriptions of its tools, then disconnects. You can also test a disabled server. Testing leaves its enabled setting in place and does not invoke any tools.

The CLI reads the same top-level `mcpServers` object from the provider profile. Here is the configuration for a Node-based server.

```json
{
  "mcpServers": {
    "project-docs": {
      "command": "node",
      "args": ["/absolute/path/to/docs-server.mjs"]
    }
  }
}
```

In Act, ask the model to list the tools on `project-docs` or to use a named tool. CodeFactory communicates over standard input and output and closes the server at the end of the turn. Use `envFrom` to pass an existing environment variable to a server, for example `"envFrom": {"DOCS_TOKEN": "MY_DOCS_TOKEN"}`. Set `"disabled": true` to omit a server.

### Modes, plans and context

Choose **Ask** to explore a workspace, **Plan** to prepare Markdown, and **Act** to make approved changes. Ask and Plan offer read-only Git inspection alongside file reads and search. Plan can propose a private `PLAN.md` and companion files under `plan/`. Edits to project Markdown files such as `README.md` require approval. In Desktop, **View plan** shows the saved Markdown and counts completed checklist items. Choose **Edit plan** to change the text or check off a task. **Execute plan** reads the latest saved Markdown and begins an Act turn. A mode change alone sends no request.

Closing an edited plan or pressing **Esc** offers **Keep editing**, **Discard changes**, and **Save and close**. Reopening the plan after a reload restores its draft. If another window saved a newer version, **Review latest saved plan** shows it alongside your draft.

```sh
codefactory run --workspace . --mode ask --prompt "Where does this project parse input?"
codefactory mode --workspace . --session <id> --mode plan
codefactory run --workspace . --session <id> --prompt "Prepare a plan to improve the parser tests."
codefactory state --workspace . --session <id>
codefactory execute-plan --workspace . --session <id>
codefactory compact --workspace . --session <id>
```

In interactive chat, use `/ask`, `/plan`, `/act`, `/execute` or `/compact`. **Compact context** shortens the history sent to the model. It retains conversation evidence by message number, including goals, constraints, decisions, tool actions, results and open work. When a large tool result would crowd out the conversation, the model can receive a marked excerpt with the beginning and end of the output. The saved journal keeps the full original record and cost ledger. Automatic compaction budgets for instructions, tools and images, and can retry a context overflow. The external profile accepts `compaction.strategy` (`summary` or `basic`), `threshold` (a fraction), `inputTokens`, and an optional `summaryModel`. Provider-generated summaries are metered. Basic compaction and the fallback for a summary request too large for its model run locally.

To track tasks across compactions, use Markdown checkboxes in chat, such as `- [ ] Verify the parser`. Mark the same label `[x]` when you finish, or `[ ]` to reopen it. The handoff tracks up to 64 task states, prioritizes unfinished tasks, and points back to the original messages when the list exceeds the available space. It also retains short findings from recent investigators and model consultations.

### Restart and review file changes

To keep recent requirements verbatim after a long investigation, open **Restart or summarize…** in Desktop or **Restart or summarize from a message** in VS Code, select the last turn of the investigation, and choose **Summarize through this turn**. In the CLI use `codefactory compact --workspace . --session <id> --through-turn 8`. The next request uses the summary followed by the later turns. The saved conversation and its original message links remain available.

Choose **Restart or summarize…** in Desktop or **Restart or summarize from a message** in VS Code, select a user turn, and review the proposed file changes. **Restart and keep files** opens a new conversation with the earlier history and an editable draft. In VS Code, **Restart and restore reviewed files** also restores the recorded file contents and removes files that the conversation created during those turns. Changes made by shell commands are outside these checkpoints. A conflicting file or a turn without checkpoints still allows a conversation-only restart. Costs already incurred stay with the original session.

In Desktop, choose **Restart from here** on the saved prompt that started a main conversation turn. Use **Copy CodeFactory message link** to reference the selected prompt in another CodeFactory chat. **Save through this message and copy file link** writes a Markdown snapshot ending at that prompt. Paste its file link into Codex, Copilot or another app with access to the saved file. For the entire conversation, use **Share and export** in the sidebar. A bare conversation ID also works in a Desktop follow-up request.

To restart work that you later steered, choose that turn’s opening prompt. Side questions retain their place in the transcript. **Restart and keep files** is the default. To undo individual edits, select a filename to inspect its checkpoint diff, then check the files to restore or remove. The restart button shows how many files it will restore and remove. Files changed since the edit are marked in the list and stay untouched.

In the restarted chat, select the link beneath its title to open the original conversation at the chosen prompt. Use the return link to go back to the restarted chat. Each conversation keeps its own draft.

```sh
codefactory restart list --session <id>
codefactory restart preview --session <id> --turn 2
codefactory restart fork --session <id> --turn 2 --restore --revision <review-token>
```

### Background builds and tests

In Act, ask the agent to start a long build in the background and follow it to completion. It can start a job under the conversation's command permissions, inspect its output and exit status, or request cancellation. Each wait can last up to ten minutes. The same job appears in **Background jobs**. In Desktop, follow elapsed time and the age of the last output. **Stop turn** stops the conversation turn and leaves background jobs running. To stop a job, open **View jobs** and choose **Cancel job**. In Desktop, choose **Workspace** there to inspect jobs from other chats and open their output while keeping your current draft. On a wide display, the log opens beside the list. In a narrow window, use **Back** to return to the job list. Each row shows the local start time. Hover or focus the time for the full timestamp. Use **Find in output** to search the retained log, move between matches and check how much of the log is available. An observed command exit is included in the turn's work summary.

Open **Background jobs** in a saved Act conversation. Enter the executable and add one row per argument. A path containing spaces goes in a single row. Check the command preview and working directory, then choose **Review and start**. You can continue chatting, reopen the conversation, inspect the job's state and output, or cancel its process tree. Each job keeps a bounded 32 KiB view of stdout and stderr. For a finished Git workspace job, **Check tested changes** compares its starting commit and staged, unstaged and untracked file fingerprints with the current workspace. Older jobs and incomplete snapshots are labeled. A failed job offers **Compare with last pass** to see command arguments, working folders, revisions and the first differing diagnostic in the retained logs. Named actions match across conversations in that workspace. In the CLI, run `codefactory job evidence --session <id> --id <job>` or `codefactory job compare --session <id> --id <job>`. The CLI supports the same one-use command approvals as foreground commands.

Leave **Working folder in workspace** empty to run at the workspace root, or enter a relative folder such as packages/client. In Desktop, **Browse folders…** also lets you select the directory. The command review shows its full path.

To repeat a finished job, choose **Use this command again** in the Desktop job monitor or in **Background jobs**. The launcher restores its working folder, program and each argument, including empty arguments. You can edit them and choose **Review and start** for a fresh approval.

Choose **Find in output** in either Desktop view to search the selected job's saved output. **Search latest output** includes new lines from a running job and keeps the selected match when it is still available. Search refreshes automatically when the job finishes. A file location in a match opens the workspace file at the reported line and column. Use **Next match** for later occurrences and **Back to live output** to follow the job again. The log survives a restart and retains the first and last 512 KiB when output exceeds 1 MiB. Search identifies any omitted bytes. Jobs created by earlier versions can search the output they retained.

Select diagnostic lines in the live or searched output and choose **Ask about this output**. Desktop attaches a snapshot to your current draft with the command and its exit status when available. You can preview or remove the excerpt before sending.

In Desktop, the status beside the conversation title shows a running job’s elapsed time and its final status when it finishes. Select the status to follow output alongside the chat. The monitor lets you switch between that conversation’s jobs or cancel a running job while keeping the message box available.

```sh
codefactory job start --session <id> --command node --arg=--test
codefactory job list --session <id>
codefactory job output --session <id> --id <job-id>
codefactory job cancel --session <id> --id <job-id>
```

### Schedule a follow-up

Ask in a conversation, for example, “Check the build at 9 AM every weekday until I cancel,” or “Check progress in 15 minutes.” The agent's `cron_job` tool accepts five numeric cron fields in local time (for example, `0 9 * * 1-5`) or a delay and repeat interval. Calendar schedules can run until cancelled or for 1–10 occurrences. Ask “Run my scheduled job now” to queue its next occurrence, “When is my next run?” to inspect it, or “Cancel my scheduled job” to stop it. Keep the Desktop or VS Code chat open for dispatch. Reopening the chat delivers one overdue run and resumes the cron calendar at its next matching time.

In Desktop, open **Chats → Scheduled follow-ups** to see next run times and remaining runs across saved conversations. Expand a long message to read it in place. For recurring schedules, expand the recurrence label to see the exact local cron expression. Choose **Edit** beside a follow-up to change its message, next local run time, interval and remaining run count. **Open chat** opens the conversation in a new tab. If the follow-up is overdue, opening its chat holds that occurrence so you can read the conversation first. Choose **Run now** in the agenda or conversation to send it. Later runs resume at their scheduled interval. If another window edits the same follow-up, your edits to separate fields combine. When both edits change the same field, choose **Keep mine** or **Use updated** for that field. You can also cancel a follow-up here.

To find an upcoming occurrence in Desktop, search the agenda by local time, such as `08:30:05`, and choose **Any upcoming run**. Time search and conflict checks cover up to ten dates per series and three for schedules that repeat until canceled. For a fixed interval, **Shift series** previews a later start that avoids conflicts within that window. When staggering simultaneous starts, **Show moved** lists the old and new times even if your filter hides some of them.

Open **Tools → Scheduled follow-up** in Desktop or **Conversation actions → Scheduled follow-up** in VS Code. In a saved conversation, enter the message, choose a first run in local time, and select 1–10 runs spaced 1 minute to 30 days apart. For example, schedule “Check the build. Stop following up when it finishes.” The scheduled turn can cancel the remaining runs once that condition is met. It uses the selected model and routing profile, the conversation's current mode and its normal tool permissions.

The dialog copies the full composer draft. If it exceeds 8,000 characters, a counter shows how many to remove before scheduling. Editing the scheduled message preserves the original composer draft. Closing the dialog keeps the message, local time and recurrence for that conversation. Reopen it to schedule the follow-up or discard the draft.

The menu shows the next run and remaining count. Open it to see the message or choose **Cancel remaining runs**. Each conversation supports one schedule. Dispatch requires an open chat and waits for the current turn. Closing the chat preserves the schedule. Reopening it sends at most one overdue occurrence and spaces subsequent runs from that dispatch. Each occurrence counts when it starts, including one interrupted by a failure or shutdown.

### Concurrent conversations and messages

While a Desktop or VS Code turn is running, type a correction and choose **Steer task** to deliver it at the next agent boundary. Choose **Queue follow-up** to send it as a new turn after success. A stopped or failed turn leaves pending messages available for review. In an idle saved chat, select **Side question** to ask about the current work in read-only mode. The exchange remains visible in the transcript. Later model requests and compaction omit it. In the CLI, use `run --session <id> --side-question --prompt "Why was this test selected?"`.

In Desktop, the attachment menu offers **Queue follow-up with files**, **Queue follow-up with an image**, and **Queue follow-up with selected lines** during a turn. Select the file count on a queued follow-up to preview or remove saved attachments. Expand its prompt and open **Attach** to add files, an image, or selected lines before it sends. With **Add lines…**, choose a workspace file and use **Find next** to locate a passage in the numbered source. Highlight the passage or enter its first and last line, then choose **Add lines** to attach those complete lines. You can correct an invalid range in the same window. Choose **Move up** or **Move down** to change the follow-up’s place. **Edit** pauses the queue while you revise the text. You can also choose **Pause queue** at any time while follow-ups are waiting. Choose **Resume queue** when the prompts are ready to send in the displayed order.

In Ask, Plan and Act, the agent can delegate a scoped investigation or up to three independent repository questions per turn when a concise finding will save conversation context. It handles simple lookups directly. Each investigator can read and search the selected repositories under the conversation's read permissions. The parent receives the findings and sources. Workers share its cancellation signal and usage accounting. Delegation works with a single configured model.

In Desktop, select the running sub-agent count to find the delegating turn. Expand an investigation or consultation to see when it started, which model handled it, and its conversation. You can reopen the same exchange from saved history.

In Desktop, ask a chat to read another saved conversation by title or ID. For example, “Read the Release checklist chat and tell me which tests passed.” In Act mode you can also ask, “Send the Release checklist chat this prompt: Verify the Windows installer.” The review shows the destination and the exact message. Once approved, the recipient opens if needed and runs the prompt through its own follow-up queue, using its own model and permissions. You can keep typing in its draft while the prompt runs.

In Desktop, use **+** in the central tab strip to open another conversation. While a reply is streaming, you can also use **+** beside a project to start a chat in that project, or **New** in the Workspace sidebar to start a standalone chat. The new tab can send messages immediately. Selecting a saved chat while a turn is running opens or focuses its tab. **Stop** affects only the conversation where you press it. To switch chats during an approval, choose **Review later**. Return to the tab marked **Approval needed** to make your decision.

In VS Code, use **New Conversation Tab** to open another chat in the active editor group. Click a web link in chat to open it in your default browser. Shift+click to choose VS Code’s Simple Browser. In the CLI, start a separate `chat` or `run` process.

In Desktop and VS Code, click a file reference such as `src/main.js:42` to open that line. For paths with spaces, use a Markdown link such as `[Build notes](<docs/Build notes.md>)`. Both clients show the destination for confirmation before opening a file outside the workspace.

Open **Conversation messages** to send a note to another saved conversation in the same workspace. In Desktop, the inbox opens first. Choose **New message** or **Reply** to write, or **Continue draft** to finish a saved message. On its next user-initiated turn, the engine delivers up to eight unread notes as quoted context. Sending a note starts no model request. Use `message send --session <sender> --to <recipient> --text <message>` and `message inbox --session <recipient>` from the CLI.

### Conversation usage and account budget

In the Desktop usage dialog, **Spending** compares conversation charges with your threshold in the same currency. Choose **Edit threshold** to change it. The separate **Next request** meter shows how much context your draft would use.

Desktop shows the estimated share of usable context beside the model selector. Select **Next request** to see estimated input tokens, usable capacity, conversation cost, provider calls and total tokens. Expand **Tokens, context and models** for the context window and per-model totals. The **×** button and **Escape** close the dialog.

Open **Inference history** to inspect individual calls. In the chronological chart, the outline marks the selected call and **!** marks a failed call. Select a bar or use the arrow keys to see its model, status, duration, tokens and cost. The segments show uncached input, cache reads, cache writes and output. Hatching indicates unclassified tokens. In Desktop, the legend lists only categories present on the loaded page and stays fixed as you scroll. The selected call shows the source of its charge beside **Cost**. The range above the chart follows horizontal scrolling. Select the call number beside it to return to the selected bar.

Choose **Slowest**, **Most tokens** or **Most expensive** to rank calls across the entire conversation. Rankings include calls with a recorded value for the chosen measure and keep currencies separate. Filter by model or failed calls, then select a row to inspect that call. Open **History details** for timestamps and aggregate usage. Older calls without timing data show **Not recorded**. Select a model to inspect its calls and cache efficiency. CodeFactory shows which calls have usage data and uses profile prices when it estimates charges.

For Pliny connections, the same view shows the remaining account budget returned by the configured gateway. Choose **Refresh** to check it immediately. CodeFactory recognizes a Pliny credential environment-variable name or gateway hostname. For a custom gateway or credential name, set `"budgetProvider": "pliny"` inside the external profile’s `connection` object. Set it to `"none"` to disable the lookup.

### Long histories and prompt suggestions

To generate conversation titles, set `"conversationTitle": {"model": "<model-id>"}` at the top level of `profile.json`. Use a model ID from that profile’s `models` list. After the first reply, Desktop, VS Code and CLI use this model to name the conversation from the opening prompt. Title requests appear in conversation usage. If you omit the setting or the model cannot return a title, CodeFactory keeps its opening-prompt title. You can rename a conversation at any time.

While a turn runs, Desktop and VS Code show its current activity above the composer. Afterward, the transcript shows whether the turn finished, failed, or was cancelled, alongside its local date and time. Reopening the conversation shows the original recorded time. Turns saved before this feature have no recorded end time.

In Desktop, choose **Expand** or press **Ctrl+Shift+Enter** to give a long draft more writing space. **Esc** returns to the compact editor and keeps your selection and attachments. Use **Options** for prompt improvement, side questions, response detail and usage. The model control shows the draft’s estimated route. On narrow windows, open the control to see the full model name. Combine **Free** or **Paid** with **Favorites** and **Fits this draft** to narrow the results. **Clear filters** restores the full list. Choose **Fits this draft** to see models with enough known input capacity for the estimate and support for any attached images. If the prompt names a model, choose **Edit model in prompt** in the picker to select that name for editing. The estimate updates as the message changes, and final routing occurs when you send.

Large journals store completed portions in immutable segments under the private data directory. On resume, Desktop and VS Code display the latest page. Paging and transcript search can skip whole segments that contain only tool traffic. Older journals remain readable. Choose **Load earlier messages**, or use `history --session <id> --limit 50` and pass the returned `before` cursor to retrieve older entries.

A new chat starts with a local suggestion for its conversation mode. In Desktop, the workspace name and **Suggested first message** appear above the empty composer. Click the suggestion or press **Tab** in the message field to edit it before sending. Start typing to write your own message, or press **Esc** to dismiss the suggestion.

After a successful reply, Desktop and VS Code show a suggested follow-up as gray text in the empty message box. CodeFactory can use the latest exchange, earlier goals and remaining checks to suggest up to three related sentences. The hint identifies the model that wrote them. Reopening a conversation restores its saved suggestion or dismissal without a model call. Choose **Regenerate** for another suggestion. Choose **Use** in Desktop or **Use in draft** in VS Code, or press **Tab** in the empty message field to accept it.

Open **Router settings → Suggestion model** to choose a model specifically for suggestions and prompt improvements. The choice persists for the provider configuration. **Auto** honors the provider profile’s optional `suggestions.model`, then an explicit chat model. When routing automatically, CodeFactory uses the active preset’s eligible planning or coding models and respects saved routing priorities. The separate picker lets you try a stronger planner while keeping your usual model for replies.

Click the wand in the Desktop composer or choose **Improve prompt** to copyedit your draft or inline suggestion. Use **Cancel rewrite** to return to the original draft. Suggestions time out after one minute. The wand fixes spelling, grammar and style and uses Markdown where it improves readability. For a typed draft, compare the original and suggested text, then choose **Use rewrite** or **Keep original**. For a Desktop draft with a folded paste, **Improve instruction only** keeps the original evidence folded. Choose **Improve including pasted text** to rewrite the whole draft. Undo restores the previous text and folded pastes. Your attachments stay in the composer. Edit the text and choose **Send** when ready. Model-generated follow-ups and improvements appear in conversation costs. To turn off automatic suggestions for this chat, open **Tools** in Desktop or **Conversation actions** in VS Code and select **Inline suggestions: on**. The CLI can revise a draft with `suggest --session <id> --prompt "Investigate the remaining failure"`.

### App, project, and user memory

**App memory** is the [CodeFactory guide](packages/engine/APP_MEMORY.md) shipped with CLI, Desktop, and VS Code. Each task conversation gets the installed guide, including when private memory is off. Open **Memory → App memory** to read it, or run `codefactory memory app`.

**Project memory** includes notes and lessons learned from work. When a supported build or test fails, CodeFactory records the check, a short diagnostic, and local evidence. It marks a remedy **Verified** when an edit addresses the affected file and the same check passes on a subsequent run. A passing retry alone leaves the cause open. Terminal background jobs can supply evidence after the chat closes. Each related turn looks up lessons before the model chooses its first action. A matching failure can also surface a lesson before the next retry.

Open **Memory → Project lessons** to inspect the check and its evidence, correct a remedy, or forget the lesson. Clear **Automatically learn from project errors** to pause recording while retaining recall. Turning private memory off stops both. In named Desktop projects, lessons belong to that project and the affected folder. For standalone work, the repository or folder supplies the project scope.

To record an explicit correction from a conversation, send the following as its own message. Omit the final line to record an open issue. A remedy entered this way is labeled **User-confirmed**.

```text
Project correction: The packaged CLI is missing its template.
Target: Installed CLI template test
Confirmed fix: Add the template to the packaging manifest.
```

With memory enabled, CodeFactory learns during interactive turns. It saves project decisions and supported commands that actually passed. A named project shares decisions across its folders and recalls workflows in the folder where they ran. Standalone chats use workspace memory.

**Global memory is automatic.** A portable preference such as “I prefer metric units” can reach another project's next relevant turn after a single conversation. The model can also distill a reusable lesson into a short global or project note using evidence from the conversation. Notes are committed after the turn completes. No approval or separate extraction request is needed.

In Desktop, search **Memory** with separate words to find them anywhere in the same note, or use quotes for an exact phrase. **Next match** and **Previous match** select the text in the editor. When closing with unsaved edits, choose a note in the confirmation to inspect it, including notes outside the current filter.

Desktop and VS Code show the saved text with **View** and **Undo**. In **Memory**, select a note or scope and choose **Open Markdown file** to edit it directly. Desktop also lists the files in **Settings → Files**. The CLI prints the path with `codefactory memory path --scope user` or `codefactory memory path --scope workspace --workspace <dir>`. Global notes live in `memory/personal.md`, named-project notes in `memory/project.md` under that project’s private data directory, and workspace files in `memory/<workspace-key>.md`.

Edit the note text beneath its HTML comment, or delete the note. Each turn reads the current Markdown from disk. Existing JSON notes migrate automatically with their IDs and apply modes. A private index retains fingerprints so deleting an automatic note or its entire Markdown file keeps the same observation from being learned again. You can pause collection in **Memory** while retaining recall.

Open **Memory** to add, edit, search, or remove manual notes. In a Desktop project, choose the project-wide scope to share a note across its folders. Closing the dialog with unsaved edits lets you save them, discard them, or keep editing.

**When relevant** is the default for new and existing notes. CodeFactory looks for matching words in the current request and can leave memory empty. Choose **Always apply** for standing preferences. These notes take priority over other manual notes within the available memory budget. Open and resumed chats read the latest saved notes on each turn, so edits, removals, and changes to when a note applies take effect on the next turn. Explicit recall searches current notes by their text. Interactive CLI chat accepts `/remember <note>` and `/remember --workspace <note>`.

```sh
codefactory memory add --scope user --apply always --text "Use metric units."
codefactory memory edit --scope user --id <note-id> --apply relevant
codefactory memory add --workspace . --scope workspace --text "Run the parser test before editing."
codefactory memory list --workspace .
codefactory memory lessons --workspace .
codefactory memory correct --workspace . --id <lesson-id> --remedy "Add the template to the packaging manifest."
codefactory memory forget --workspace . --id <lesson-id>
```

Linked Git worktrees share workspace notes. To share them across independent clones, define `memory.sharedWorkspaces` in the private profile as an object mapping a group name to an array of trusted absolute repository paths. The optional `memory.maxTokens` accepts a token count, a percentage, or `"auto"`.

### Conversation import

```sh
codefactory import --workspace . --file transcript.md
codefactory import --workspace . --file history.json --list
codefactory import --workspace . --file history.json --task <id>
```

**Import conversation** opens a file picker. Supported inputs include Markdown with speaker headings, JSON or JSONL messages, structured text blocks, recorded chat activity, and multi-conversation task files. Choose a conversation for a multi-task file. For Markdown with a custom speaker, select its heading, pass `--speaker`, or configure `importing.assistantHeadings` in the private profile. The importer copies visible dialogue into the selected workspace's private history. It preserves available usage and charges, skips execution and approval records, and leaves the original file untouched. Repeating the import opens the same saved copy, including later turns.

### Task worktrees

Check in `.codefactory/actions.json` to offer setup and named commands in **Task worktrees**. For example:

```json
{
  "setup": {"command": "node", "args": ["scripts/setup.js"]},
  "actions": {
    "Build": {"command": "node", "args": ["scripts/build.js"]},
    "Test": {"command": "node", "args": ["--test"], "folder": "tests"}
  }
}
```

Select **Review and run action** to see the command and its working directory. After approval, the Jobs dialog shows output and exit status. Reopen **Task worktrees** to retry setup in that checkout. In the CLI, use `codefactory job actions --worktree <id>` to list commands and `codefactory job action --worktree <id> --title Setup` to run one. The result identifies the conversation and job for `job output`. This repository provides **Build CLI** and **Test** in its [project actions](.codefactory/actions.json).

Open **Worktrees** in a Git project to start a conversation in an isolated branch from the current commit or a selected local branch, commit or fetched remote-tracking ref. The CLI accepts the same selection with `--base`. Use **Use primary workspace** to return. Choose **Check branch overlap** to see other managed task branches touching the same paths and their saved chats. Branches with a shared starting commit show whether their original line ranges overlap. **Apply changes** stages the task's changes in the original checkout after checking for conflicts and overlapping local edits. **Remove worktree** retains unmerged commits on the branch and preserves the conversation. Discarding local files requires explicit confirmation. **Publish pull request** previews the GitHub destination and changes before committing and pushing.

```sh
codefactory worktree create --workspace . --title "Parser tests"
codefactory run --workspace . --worktree <id> --prompt "Inspect the parser tests."
codefactory worktree inspect --workspace . --id <id>
codefactory worktree apply --workspace . --id <id>
codefactory worktree remove --workspace . --id <id>
```

The private profile can set `worktrees.root`, `worktrees.baseRef` and `worktrees.branchPrefix`. The default branch prefix comes from the operating system username. Desktop and VS Code periodically check for clean, merged, idle managed worktrees. Set `worktrees.keepDays` to change the seven-day retention period or to `0` to turn cleanup off.

### Desktop sidebar

In **Chats → Projects → Watched pull requests**, choose **Pin a PR** to add a GitHub PR URL from any repository you can access. Each entry shows its head commit, checks and available run links. A new failure or merge conflict triggers one notification. If GitHub is unavailable, the last successful refresh time identifies the cached result.

A new project conversation can read the project's available folders. Edits and commands use the primary folder. The other folders keep their own scoped instructions. In **New multi-folder chat…**, choose the writable folder for edits and commands, then check the additional folders the chat may read. Saved conversations keep their original folder scope when reopened.

In the Workspace sidebar, choose **+** beside the **Projects** heading, or use **File → New Project…**. Name the project and select one or more folders. You can add folders later. Select the primary folder where you want to work. Click **+** beside the project name to start a project conversation. Right-click a project name, press Shift+F10 on its row, or choose **…** to open its actions. Choose **Folders…** to open, add, locate, or remove folders. Use **New chat** at the top of the sidebar for a conversation outside the project. It uses the current workspace and standalone history. The project lists conversations from all its folders, and opening a conversation restores its working folder. Choose **Search project chats…** to see highlighted results and match counts. Open a result and use the arrows to visit each occurrence, including repeated words in a message. **Back to search** returns you to the result with your filters intact.

Search the selected project's conversations by title or message text. Use **Search location** to search one folder and its worktrees, or choose a single worktree. The 60-result limit applies inside that location. A message match identifies its location and opens the conversation at the matching passage.

If a project folder moves, select **Locate folder…** beside its missing path and choose the new location. Its conversations, drafts and saved attachments follow it within that project.

To work in a standalone folder, use **File → Open Folder…** or choose a recent workspace from the header. On first use, choose a provider profile beside the message box. **File → Settings…** shows the active profile. The **Edit** menu provides clipboard and undo commands, **View** controls the sidebar and zoom, and **Help** shows the installed version and checks for updates.

In **Workspace**, expand **Pinned** for pinned conversations or **Recent** for the eight most recently updated unpinned chats across projects. Both remember whether you left them expanded. To organize chats, choose **+** beside **Custom sections**, name the section, then choose **Move to section** from a chat’s menu. Opening a filed chat restores its original folder and worktree.

Press **Ctrl+K** (**⌘K** on macOS) to jump to a project or saved chat anywhere in Desktop. Type a title, project, folder or worktree, use the arrow keys to select a result, and press **Enter**. Archived chats open in the archive reader.

Open **Saved filters** in Workspace to see **Waiting for my approval**. Choose **Create filter**, select a status and optionally a project, then save it with a name such as **Unread in Meshing**. Project filters follow where the chat is filed. Results update as chats change status.

The icon beside each title shows whether a chat is saved, open, running, waiting for input, completed, failed, stopped, or has an unsent draft. An eye marks a finished reply awaiting review. Hover or focus the row for its status and recorded model. Choose **Unread** for unread replies and chats you marked unread across projects. **Next unread** jumps to the reply. Green and red counts show lines added and removed across recorded edits.

Open **Tools → Review activity** to filter approvals, questions, failures, completed replies or running turns. **Ready for review** shows a workspace heading once for consecutive replies in that workspace. **Next decision** takes you to the next approval or question without answering it. Running turns are counted separately from items that need review. Choose **Mark reviewed** to clear a finished turn from this view.

Use the pencil beside a project to rename it. Open the menu beside a saved chat to rename it, copy its transcript, export it as Markdown, report a bug, pin or unpin it, or archive or delete it. After a turn finishes, you can also mark it reviewed. Search covers titles and saved messages, including older pages. After the first 60 hits, choose **Load more matches** to continue with the same query and scope. Select a highlighted snippet to jump to that message or select a matching title to resume at the latest reply.

In Desktop, the **Actions** menu beside **Tools** also lets you copy the original prompt. Choosing to remove a chat opens a dialog with **Cancel**, **Archive**, and **Delete permanently**. Open **Workspace → Archived chats** and choose **Restore** to return the conversation to the list. To find an archived conversation by title or message, press **Ctrl+Shift+F** and choose **Archived chats**. Open a message result and use **Previous** and **Next** (Shift+F3 and F3) to step through individual occurrences, including repeated text in one message and matches on another history page. **Restore conversation** returns it to Chats without replacing your active draft. Drafts created in a private secondary tab remain available in that tab. In VS Code, the chat header provides conversation actions and asks for confirmation before deletion.

Press **Ctrl+Shift+F** to search saved conversations. A phrase can span bold text or a link label in a formatted reply. Code and prompts retain their literal punctuation. Use the arrow keys to choose a result and **Enter** to open it at the highlighted words. Use **Previous** or **Next** to visit each occurrence, including repeated matches in one message, or **Back to search** to return to the selected result.

When you switch chats or restart Desktop, the transcript returns to the message and scroll position you were reading, including earlier history. If you left the chat at its end, it follows the latest reply. Selecting a search result takes you directly to that match.

Reopen a chat to continue its unsent message. Select **New** to return to an unsent first message in the current workspace.

**Files** opens the active workspace or task worktree. Expand a folder, use **Load more** for a large directory, and select a file for a read-only preview. Markdown, pictures and HTML documents open in the preview pane. Local file links in chat open on the right. Choose **Source** to read the markup or select lines. Links to a specific line open in source view. HTML previews show static content and can load stylesheets and pictures from the workspace. The tree marks edited and new files, including changes recorded in the current conversation. **Refresh** updates the open preview and keeps the expanded folders and reading position. Click a web link in a conversation to open it in **Browser** on the right. Shift+click to choose your default browser. The built-in browser supports back, forward and reload. Switching views keeps the page open. Each conversation tab has its own temporary browsing session. Browsing a page or previewing a file does not attach it to a model request.

Choose **Find file** in Files or press **Ctrl+P** to open **Quick Open**. With the search box empty, choose a recently opened file to restore its reading position in this workspace. Type a filename or workspace-relative path to search, or paste an absolute path from the workspace or a folder included in the chat. Each result shows its parent folder. Append a line or a line and column, such as `invoice-total.cjs:15` or `D:\project\src\main.js:42:3`. Use the arrow keys to select a result and Enter to open it.

Choose **Reveal in Files** in the preview to expand its parent folders and focus the file in the tree. In a multi-folder chat this selects the repository that owns the file.

Choose **Focus file** in a central preview to hide the side panes temporarily. Choose **Restore side panes** or press **Esc** to bring them back. In **File diffs**, choose **Expand diff** to see a changed-file column beside the patch when there is room. Drag the divider or focus it and use the left and right arrow keys to resize the column.

Use **Back in Files** and **Forward in Files** to revisit file selections, reading positions, or recorded turn diffs. Opening a new location after going back starts a new forward history for that workspace.

Chat and file tabs share the strip above the conversation. Chat tabs and the sidebar share status icons for drafts, running turns, decisions and completed replies. A separate dot marks unread messages. Search highlights the open chat with a teal edge and matching text in amber. A document icon marks a file. When a reply finishes in the background, its chat tab and its entry in **Chats** show an unread indicator. Viewing the reply clears the indicator. Choose **Pin** on a file preview to keep it open while you read other files. Pinned tabs also show a pin. The temporary tab uses italic text. Switch between tabs to return to each file’s selection and scroll position. Other files open in one reusable preview tab. Desktop remembers pinned files for each workspace. Rename or move a file or its parent in **Files** and the preview, pins, navigation history and Quick Open follow the new path. Attachments already in a draft keep the original snapshot. Use **Back to chat** or **Esc** to return to the conversation and draft.

Hover over the path in a file preview or focus it with the keyboard to read the full path when folders are shortened to an ellipsis. To read a file alongside the chat, select **Preview below tree** in the file preview. Long lines wrap in this view. Use **Wrap lines** in the preview toolbar to toggle wrapping. Line numbers and highlighted excerpts always refer to the original source. Drag the divider or focus it and use the up and down arrow keys to give the tree or code more room. Choose **Return preview to center** to read the file in its central tab again.

Choose **Find in files** to search workspace contents. To exclude a filename, prefix its pattern with `!`. For example, `*.js, !alerts.js` skips alerts.js. **Match case** is on by default. Turn it off to include other capitalizations, or enable **Whole word** to exclude partial words. Set **Folder** to a workspace-relative directory such as `src` and **Filename pattern** to a name or wildcard such as `*.ts`. Leave either field empty to broaden the search. Each file shows its match count. Collapse its group to skip the matching lines, or expand it to see each highlighted occurrence. Use the arrow keys to move the focus outline between result rows. Press **Enter** to preview a match, **F3** to advance within those results, or **Back to results** to return to the list. Choose **Ask about these lines** or **Add selected lines to message** to use the selection in a conversation.

In **Files**, right-click a file or folder to copy, move, rename or delete it. Review the project, working folder and affected paths in the dialog. For a copy or move, choose a different name if the destination already exists. **Move to Trash** shows the selected path and initially focuses **Cancel**.

Choose **Mark reviewed** on a complete text patch in **File diffs**. **Next unreviewed** skips reviewed files within the current filters. Review marks are stored locally for the repository, path, stage and exact patch. **Refresh file diffs** rechecks saved marks. Marking a patch reviewed leaves Git unchanged.

Open **File diffs** to review Git changes in the folder selected in **Files**. If the folder contains repositories, use **Git repository in this folder** to pick one. Discovery looks up to two levels down for Git directories and skips links and Git pointer files. In a multi-repository conversation, use the repository selector above the change list to switch folders. Filter by path or choose **Staged**, **Unstaged**, or **Untracked** to narrow the list. The counts show how many changes match each type. Select a file to see the old and new line numbers beside its patch. For files with several changes, **Previous** and **Next** (Alt+Up and Alt+Down) step through changes within the file. The change counter is separate from the file counter. Switching to **Raw patch** keeps the current change in view. Switching between files remembers the view mode and change position for each file, separately for staged and unstaged edits. Refresh returns to it when possible and reports when the nearest change has been selected instead. **Add change to message** attaches that hunk, including its path, line ranges, and added or removed lines. The review stays at that hunk, and **Added to draft** shows which changes you have collected. Remove the attachment in the composer to make the same hunk available again. If its lines change, refresh the diff to attach the new version. You can preview either snapshot in the composer before sending. Replaced lines highlight changed words and punctuation. Select a linked number in the **New** column to open that line in the working file. Choose **Back to diff** to resume at the same hunk. Choose **Raw patch** for the original Git output. In either view, **Find in diff** (Ctrl+F while focused in the diff) searches the patch text. Use Enter and Shift+Enter to step between matches.

In a multi-folder chat, choose **All chat folders** in **Quick Open** or **Find in files** to search across the repositories selected for that conversation. Results identify the repository, so you can distinguish files with the same relative path. You can preview and quote lines from a secondary repository with read-only access.

Use **F3** and **Shift+F3** to step through the matches across files. **Back to results** returns to the selected row in the same search.

The results report workspace search limits and files skipped for size. Choose **Search this file** in a text preview, or press **Ctrl+F** with the preview focused, to find matches in that file. Select a short phrase on one line first to fill in the search box. Choose **Back to workspace results** to recover the original query, filters, loaded matches and position after a search in one file. Press **F3** to continue from there. Press **Escape** to return to the same selection and scroll position. The search reads up to 8 MiB and reports the last complete line it checked. In a partial preview, **Previous lines** and **Next lines** move through the file using the displayed line numbers.

In a conversation, select a text file link or a reference such as `src/retry.js:42` to preview it on the right and keep your place in the chat. **Copy reply** keeps the original Markdown.

Desktop marks folded pastes in the draft with numbered labels. Hover over a label or move the caret inside it to preview the first line and identify the corresponding excerpt.

To quote code, highlight the characters in the numbered file preview and choose **Add selected lines to message**. The excerpt keeps its original spacing and line endings. To quote a web page, highlight the passage, right-click the highlighted text and choose **Add selection to conversation**. This creates a **Web selection** attachment containing only the selected page text. The command is available for regular page text, including text in frames. The desktop composer shows each attachment in the current draft, including the line range for selected code and a thumbnail for images. Select an attachment to preview it, or use its remove button to take it out of the draft. Choose **Undo** to return the most recently removed attachment to its original position.

Choose **Ask about these lines** to attach the highlighted code and move to the message box. An empty draft opens with a question you can edit. If you already wrote a question, you can continue editing it. When you send selected code with workspace tools enabled, CodeFactory includes applicable instructions from the selected file’s directory and its ancestors in the first completion request.

For newly sent attachments, expand the name beneath your Desktop message to inspect the submitted text or selection. The same receipt is available when you reopen the chat, even if the source file has changed. For images, the receipt identifies the image by name and dimensions.

Long text pasted into the Desktop composer appears as a word-count chip. Expand it to read the paste or remove it from the draft. Copying, reopening the draft, and sending use the original text. For a handoff, choose **Actions → Export conversation as Markdown** in Desktop. The file preserves visible turns, speaker order, and code fences and can be reopened through conversation import.

In Desktop, select multiple files from the attachment picker or drag text files and images from Explorer onto the composer. With three or more files and pasted excerpts in total, select the count in the composer to expand the list. Review or remove each attachment before sending. The composer lists any files it skipped and why.

Desktop checks attached text snapshots when you reopen the draft or return to the window. Choose **Review** in the change notice to inspect affected attachments, even when the list is collapsed. Your draft keeps the saved text until you update it. If an attached text file or selection has changed on disk, choose **Compare** to check the saved text against the current file. Compare highlights the first changed lines in both copies. Use **Previous** and **Next** for additional changes. Choose **Keep original** or **Update** for that attachment. Numbered labels distinguish multiple snapshots of the same lines.

Desktop also checks Git changes attached with **Add change to message**. Choose **Compare** and then **Keep snapshot** or **Replace**. If the change is missing, ambiguous or from an older draft without source details, use **Open File diffs** to select a change again. The original snapshot stays in the draft until you replace or remove it.

To share a screenshot, paste it into the message box with **Ctrl+V**. Select the thumbnail to preview it or remove it from the draft. You can send the image on its own or add a question. If the current model or routing profile cannot accept images, use **Choose image-capable model** beside the composer. The image reaches the model when you send the message.

Drag the right edge of the sidebar to resize it. You can also focus the divider and use the Left and Right arrow keys, Home, or End. Desktop remembers the width of each sidebar view separately. In a wide window, Workspace and Settings share the sidebar header when Files and Browser are on the right. Placing either tool on the left restores the icon rail. In a smaller window, choose a view using the labeled picker at the top of the sidebar. The sidebar toggle makes more room for chat. On narrow windows it opens the sidebar as a drawer.

The message box stays visible while you read the conversation. In Desktop, press **Enter** for a new line or **Ctrl+Enter** to send. Scroll up during a response to pause automatic scrolling, then choose **Jump to latest** to follow it again. Formatted replies support headings, lists, and **Copy** on fenced code blocks. For a Desktop diff block, choose **Wrap** to read long changed lines. Long blocks in Desktop start with a 12-line preview. Choose **Show all** to read the full block. **Copy** includes every line even when the block is collapsed. Open **Tools** in Desktop or **Conversation actions** in VS Code for background jobs, messages, instructions, memory, worktrees, restart, context compaction, and reports. When Desktop proposes a file edit, **Apply change** and **Decline** appear in the review window.

When an edit would replace an existing text file, the review window shows the old and new line numbers and highlights additions and removals. Use **Jump to change** to choose a block by its line ranges, **Previous change** or **Next change** to move one block, or **Full proposed file** to read the replacement. If the original cannot be compared, the window explains why.

Choose **Comment on this change** to leave a note on a specific block in the diff. Under **Request changes…**, select a drafted comment to reopen its block and edit the note. **Send feedback** sends your comments with the relevant file, line ranges, and excerpts, together with any feedback about the proposal as a whole. You can review the revised proposal before applying it. If you apply, close, or decline a review with unsent comments, you can keep reviewing, send feedback, or explicitly discard those comments and finish the selected action.

If the agent revises the same file during that turn, choose **Compare with previous proposal** to see how its proposed text changed after your feedback. The review shows your earlier comments and where their lines changed. Choose **Back to workspace comparison** to inspect what **Apply change** would write.

Press **Ctrl+Shift+P** to find Desktop actions by name or keyboard shortcut. Matches in action names and shortcuts appear above related actions. The first available match is selected. Try “File diffs”, “File browser”, “Web browser”, or “Open terminal in project root”, then press **Enter**. Search for **Writing tools**, **Skills & agents**, **Improve prompt**, **Response detail**, or **Usage** to reach the composer controls directly. When a draft contains folded text, the palette offers both rewrite choices. Unavailable actions explain what you need to open or select.

Type “attach” in the action palette to choose files or images for the current draft. **Choose file and lines…** opens a source file to select an excerpt. **Attach highlighted lines** stages the selection already shown in the file preview. Both actions are also available from the composer's **Attach** menu.

Desktop and VS Code group consecutive file reads and searches while a turn is running. Expand a group to see its files and queries. Command failures show a diagnostic line and exit status, with the command and captured output one click away. File rows open the patch recorded at that step. Manual approval requests show the action and record your decision. Long prompts fold in both clients, and scheduled prompts identify their source.

Successful turns fold under **Worked for…** when they finish. Stopped turns and unresolved failures stay open. Expanding the timeline restores the steps in order, including failed attempts followed by a successful retry. The final answer stays visible. New turns save this activity with the conversation.

In Desktop, expand **Work summary** inside the timeline for file review, source locations and delivery checks. Older replies keep their existing Work summary beneath the answer. Select a filename to inspect its recorded diff under **At this turn** in the Files pane. **Open current file** shows the current workspace file. **Ctrl+F** finds commands, arguments, changed paths, exit statuses and captured output and opens the matching entry.

When the agent starts a background job, its command and status appear in the conversation. Select the **Background job** status in the header to inspect its output. If a reply fails, select **Last reply failed** above the composer to return to that turn. Choose **Open output** on that entry to inspect the exact run in the job monitor. You can follow its output while the agent is still working and reopen it later from the chat.

**Delivery evidence** lists observed exit statuses for recognized test commands. Choose **Check branch PR and checks** to inspect the current checkout's GitHub pull request and the checks reported for its head commit. The view shows both local and remote commits when they differ and the time of the lookup. Refresh it for current results. The lookup uses GitHub CLI and a GitHub HTTPS origin.

Select a source reference such as `src/invoice.cjs:4:10` in command output or the background job monitor to open that workspace file at the reported line and column. The log stays available and your message draft is preserved.

In **Files**, select **Changed in this chat** to see which files have recorded edits across the conversation. Each path lists the turns that edited it. Select a turn to inspect its recorded change, or choose **Open current file** to read the workspace version.

Choose **Copy reply** beneath an answer to copy its original Markdown, including headings, lists, and code fences. Choose **Copy prompt** beneath any user message to copy the prompt with its original line breaks, including folded text. Attachments displayed separately stay out of the copy. Both actions work in saved conversations.

Wide result tables use the available chat width. Scroll inside a long table to keep column headings visible. Hover over the table or focus it with **Tab** to reveal **Expand** and **Copy table**. Press **Escape** to exit the expanded table. Choose **Copy for spreadsheet** to paste the header and cells into separate columns, or **Copy as Markdown** to keep the table's formatting and links.

In Desktop, choose **Drafts** in Chats or **Find drafts** in the command palette. Search unsent first messages, replies, filenames and workspace-relative attachment paths, or filter by project and folder. Matching attachments are highlighted. Files with the same name show distinguishing folders when available. Choose **Preview** to inspect the whole message and its attachment paths without switching chats. Choose **Back to drafts** to keep your place or **Resume in chat** to continue editing. The search and filters stay in the current tab. Older drafts without a timestamp show **Earlier draft**. Private drafts stay in their own tab until you save them.

Right-click a saved chat or a message search result and choose **Open in new tab**. You can also Ctrl+click, middle-click or press Ctrl+Enter on the result. If the conversation is already open, Code Factory focuses it. Your original tab keeps its draft and search.

Use **Up** and **Down** in the message field to recall earlier prompts from the current conversation. The recalled prompt is editable and sends as text. While browsing history, each entry remembers its edits and caret. Choose **Revert** to return just that entry to its sent text. In Desktop, expand the editor and press **Ctrl+F** to search the current draft. Use **Enter** or **Shift+Enter** to move between hits, **Alt+Enter** to edit the match, or **Escape** to restore your selection. **Return to draft** or Down past the newest prompt restores the draft you were typing, including its files, mentions, and folded pastes. Sending a recalled prompt also returns you to that draft. In Desktop, use **Ctrl+Tab** and **Ctrl+Shift+Tab** to move between open conversations. Press **Ctrl+Shift+A** or use **Search open tabs** on the tab strip to search across windows by conversation name, project, folder, worktree or status. Select a result to focus its original window. **Ctrl+Shift+T** or **Reopen closed chat** in the tab switcher restores a recently closed saved chat in this window. This also works for a saved first draft. Discarded text stays discarded. Unsent conversation tabs show the first line of the draft. Tabs with shared title prefixes can show just the distinguishing words. Hover over a tab or focus it with the keyboard to read its longer label. If a recorded turn fails or is cancelled, choose **Edit and retry** on that turn to recover its text. The retry dialog lists the attachments from the failed message. If an original attachment is unavailable, you can explicitly send without it. Retrying preserves the text and attachments of a newer draft. Switching conversations in the same window also restores their pending attachments.

After an interrupted main task, **Continue from saved progress** starts a new turn in the same conversation using its tool results and completed changes. The model or router in the picker handles the new turn. The current draft and its attachments stay in the composer. If the conversation has changed since the failure, reopen it to see its current state.

Failed provider requests leave a local diagnostic report even when an eligible backup finishes the task. Use **Open provider failure report** in Desktop or VS Code, or run `codefactory report --session <id> --last-failure` to print its path. The automatic report omits the transcript. Existing issue-reporting settings govern external publication.

To correct a folded paste, expand its preview and choose **Edit paste**. **Save** updates its text and word count in place. **Cancel** keeps the original paste.

When closing a secondary tab before its first send, choose **Save draft and close**. Reopen the **Draft** entry in **Chats** to recover the message, folded pastes and attachments. The same action saves unsent follow-ups in existing conversations.

The main desktop window remembers your selected conversation in each workspace, including **New conversation**. Switching back or restarting restores that selection, its draft text and private local copies of its unsent attachments. If a saved attachment is unavailable, choose **Reattach** or remove it before sending. Each additional conversation tab keeps its own selection and draft while it is open.

An unsent **New conversation** also remembers its mode and chosen model. If the model becomes unavailable, choose a replacement before sending.

### Selected code, images and editor diagnostics

In the Desktop or VS Code composer, type `@` followed by part of a filename or symbol. Choose a result by its workspace-relative path and inspect it in **Review attachments**. VS Code uses language-service symbols and includes unsaved editor text. Desktop lists matching identifier locations with their source lines.

To mark a visual issue, open a local page in Desktop’s **Browser**, choose **Annotate**, select a region, and add a comment. **Add to message** stages the crop, comment, viewport dimensions, and zoom together for review before sending.

The CLI accepts workspace-relative, inclusive line ranges and image files. Repeat either flag to attach more than one item.

```sh
codefactory run --workspace . --select src/main.ts:10-14 --image screenshot.png --prompt "Explain how the selected code produces the highlighted result."
```

In Desktop, open **Attach → Choose file and lines…** and pick a workspace file. If **Attach files…** skips an oversized workspace text file, choose **Choose lines from this file** beside its name to open the same preview. Other attached files stay in the draft. In the numbered preview, highlight the code or enter its first and last lines. Check the selection count and choose **Add selected lines to message** to attach up to 256 lines. To keep the excerpt while returning to the chat, choose **Back to chat**, then open **Attach** and check the path and line range under **Attach highlighted lines** before adding it. In VS Code, highlight the code and use **CodeFactory: Attach Selected Code** or the chat's **Attach selected code** button. The extension captures the exact selection, including unsaved edits within a workspace file. Both graphical clients let you choose an image, review the pending text and images, and remove individual items before sending.

Each message accepts up to eight attachments. Each selection can span up to 256 lines and 64 KiB. Static PNG, JPEG and WebP files can be up to 4 MiB each and 8 MiB together, with a limit of 32 megapixels and 16,384 pixels per side. Choose a route or model configured to accept images. The provider receives the pixels on that turn, including retries and tool follow-ups. Saved history retains the selected text and an image receipt with the filename and dimensions. Reattach the image to send its pixels on a later turn.

With workspace tools enabled and a vision-capable model available, the agent can use `view_image` to inspect a workspace screenshot produced by a test during the same run. The tool observes the current read permissions. Saved history records the relative path and dimensions.

In a trusted VS Code workspace, **Diagnostics and symbols** lets you inspect file or workspace problems, look up symbols, jump to definitions and references, and inspect hover text and incoming or outgoing calls. Choose a result to open its source or attach it to the conversation. These operations use the installed language providers. The assistant can also query them and receive newly reported diagnostics after an approved edit. CLI and Desktop support selected lines and images independently of an editor language service.

After an approved edit, VS Code compares diagnostics from before and after the write. It reports up to twelve new problems in the edited file and new errors in other workspace files that the language service has analyzed. Providers can report additional diagnostics later.

In Act mode, ask the assistant to rename a symbol and its references. The editor uses the installed language provider to find occurrences, then shows the path, position, original text, and replacement for each occurrence in a single preview. Choose **Apply** to commit the reviewed rename. Save dirty documents first. Renames support text edits in up to sixteen existing workspace files. **Restart from a message** can restore the affected files together.

### Draft context and turn activity

Open **Usage → Tokens, context and models**. Under **Next request**, expand **Estimated tokens by source** to see a local estimate for the current draft. It ranks the draft, individual attachments, earlier messages, tool output, instruction files, memory and tool definitions by their contribution. Adding or removing an attachment updates the list.

The **Response detail** dropdown controls subsequent replies. New installations start on **Compact**, which requests concise answers and reduces reasoning effort when the model supports it. **Model default** uses the profile's normal behavior. **Detailed** requests a fuller explanation. An existing saved choice still applies after upgrading.

In Desktop, **Compact** replies lead with the outcome and link to available reports. When a reply includes an introductory paragraph and a substantial supporting table or data block, select its link to read the details alongside the conversation. Long explanations can keep their opening and closing remarks in chat with a **Read full reply** link for the sections and lists in between. These reading views also work on reopened conversations. **Show in conversation** restores the original content inline, **Find in conversation** reveals matching details, and **Copy reply** copies the entire Markdown answer.

Desktop and VS Code estimate input tokens as you type. The estimate includes active conversation history, applicable instructions and memory, the draft and attachments, and the tools available in the selected mode. Routing and automatic compaction use the same estimate. Editing a draft computes the estimate locally. Provider token counts can differ.

During a turn, a short status shows when CodeFactory is thinking, using a tool, or waiting for approval. Expand **Thinking** to read progress notes. If a provider streams text before identifying whether it will call a tool, you can follow that text in the same disclosure. The final answer appears automatically in the transcript. Open **Usage → Last finished turn** for the model, total time, time to first output and tool-call count. Reopened conversations show the saved measurements there. Compacted conversations read the summary, the recent messages it needs, and previously accumulated costs. Earlier messages remain available through **Load earlier messages**.

### Costs and reports

**Next request** shows estimated input and usable capacity. **This conversation** groups cumulative tokens, calls and cost, including how many calls lack prices. Choose **Options → Usage** in Desktop or **Usage** beside the VS Code composer to inspect context occupancy, the model window, the auto-compaction threshold, and the estimated history size before and after the last compaction. Open the debug details to inspect individual calls, or copy or export a Markdown summary with the conversation’s per-call accounting.

Open **Usage** to search the three most recent model requests for the conversation. Expand a preview to inspect the model, operation, instructions, messages, or tool definitions. Search highlights matching text. Press **Enter** for the next occurrence or **Shift+Enter** for the previous one. Shortened sections are marked. The client keeps previews in memory and masks private content and image bytes.

The Desktop and VS Code prompt windows show the conversation's recorded cost and current spending limit, including before the first message. Select the cost to edit the currency and amount, or clear the amount for unlimited spending. The display updates as calls finish. Pending threshold edits survive live Usage updates. Save when the turn ends, or choose **Discard changes** to reload the saved values. A tilde or **Est.** marks estimates. Desktop abbreviates very small charges, such as **< USD 0.001**. Hover over the amount or focus it with the keyboard for the detailed cost. Charges in other currencies appear separately.

New conversations start with a USD 5 spending threshold. Existing conversations keep their saved setting. Once recorded charges in the selected currency reach the threshold, the next potentially paid call pauses. Confirm the displayed increase to continue. Calls already in flight can finish above the threshold, and charges with unknown prices remain visible in the ledger. CLI users can set the same threshold with `codefactory cost --session <id> --budget "USD 1.50"` and remove it with `--budget off`.

CodeFactory puts reusable instructions ahead of response detail and output-format requirements for both direct and routed models. It appends workspace change notices to the current request so earlier messages remain reusable. During a tool-using turn or a delegated investigation, the router can retain a successful fallback across reads while it remains eligible. An explicit model assignment takes priority, and automatic small-worker routing still enforces the limit of 100,000 estimated input tokens.

If a model's gateway accepts ephemeral cache markers on text content blocks, set `"promptCache": "content-blocks"` on its entry in your private profile. CodeFactory marks the reusable system instructions and the growing conversation or investigation history, including tool results. One-off operations such as generating a summary mark only their reusable instructions. Check **Usage** for the cache reads and writes reported by the provider.

Each session keeps a ledger for model requests, retries, tool turns, and model-assisted routing. All clients show reported charges, estimates, and calls whose cost is unknown. To estimate from token usage, set a model's `pricing` in the external profile, for example `{"currency":"USD","inputPerMillion":1,"outputPerMillion":2}`. Optional cache read and write rates use the same units. If a provider rejects streaming usage requests, set `connection.includeUsage` to `false`. A resumed conversation retains its original rates and charges.

```sh
node apps/cli/main.js cost --session <id> --json
node apps/cli/main.js report --session <id> --description "The reply stopped midway"
node apps/cli/main.js report --session <id> --description "The reply stopped midway" --github
```

In chat, use `/cost` or `/report`. The desktop and editor also provide conversation totals and a report dialog. Reports are saved in the external user data directory. They include the description, outcome, aggregate usage and diagnostic counts. In new sessions, the report's `providerFinishReasons` lists the latest turn's main completion calls in order. A value of `null` means the provider supplied no finish reason. An unrecognized value appears as `other`. The report’s `providerFailures` records recent provider failures in that turn, including failures from which the turn recovered. Each entry describes the fallback decision and the number of remaining candidates. Available transport details identify problems such as an interrupted stream or invalid JSON. Including user and assistant messages requires opting in. Review free text for sensitive information before sharing.

In Desktop, choose **Actions → Report a bug**. **Save local report** and **Cancel** stay in the footer while you scroll. Expand **Automatic issue filing** to review that conversation’s reporting preference. Saving a report shows the full file path. **Open JSON file** opens the saved report in your default JSON app. In VS Code, choose **Report a bug** in the chat header. For a saved chat it shows the latest recorded turn outcome, mode, and any available timing, tool count, or HTTP status. It offers guidance for authentication errors, rate limits, and provider outages. The local error details can help you describe an unexpected result. **Add fix request to draft** appends an editable request to investigate and test a fix in the current workspace. For a new chat, the button shows setup guidance and can open a blank GitHub issue without sharing the unsent draft.

In VS Code, choose **Review GitHub issue…** to inspect the title, body, and destination. **Create GitHub issue** files it using your signed-in GitHub CLI account. **Copy body and open GitHub form** copies the reviewed body and opens a blank form in your browser, where you can paste, edit, and submit it. If GitHub cannot confirm whether an issue was created, **Check issues on GitHub** opens the destination so you can look for the diagnostic ID. The default destination is the public CodeFactory repository. Set `reporting.githubRepository` in the private profile to use another repository. Noninteractive callers can run `issue-preview --report <id> --json`, review the result, then run `issue-create --report <id> --confirm <preview-id>`.

Large reports automatically open with a short issue body and separate attachment files. Choose **Prepare attachment files** to use the same format for a smaller report. CodeFactory prepares diagnostics and, if you selected **Include conversation text**, a separate transcript. It splits long files into numbered parts. Choose **Show in folder** (or **Save to computer…** in remote VS Code), open the GitHub form, and drag in the files you want to share. You can add your own logs and screenshots there too. **Create issue with summary only** sends the reviewed summary and lets you add files later in a comment. In the CLI, use `report --github --attachment-files` or `issue-preview --report <id> --attachment-files` to see the file paths.

To file future turn failures automatically, select **Automatically file future failures in this chat** and **Save reporting preference**. The destination is shown beside the setting. Automatic issues include the failure category, HTTP status when available, CodeFactory version, platform and diagnostic ID. Matching failures in the same chat and release reuse the issue. Reopen the report dialog to view the last automatic issue or turn filing off.

### Desktop crashes and blank chat windows

When a chat window crashes or fails to initialize, Desktop saves a local diagnostic report. If the window goes blank and the native menu still works, choose **Help → Report a Blank Chat Window…**. If the whole app disappears, the next launch checks whether the previous run ended cleanly. An unexpected shutdown can also follow a power loss or a forced stop, so Desktop labels its cause as unknown.

On restart, Desktop shows each saved report once. Closing the window keeps the report on this device. Choose **Keep locally** to save an optional note, or **Remind me in a week** to see the report again on the first launch after seven days. **Preview GitHub issue** shows the destination, title, and exact body. Only **Create GitHub issue** sends it, using your signed-in GitHub CLI account. Crash reports work without an open conversation and have their own confirmation even if automatic reporting is enabled for a chat.

Desktop keeps the 20 most recent reports under `desktop/crashes/reports` in the CodeFactory data directory. Diagnostics include the app version, platform, process, and failure reason. When available, they also include an exit code and CodeFactory stack locations. Chat text, commands, workspace paths, and raw memory dumps are excluded from automatic capture.

## Build and test

Run `npm test` from the repository root. It runs the source suites using synthetic profiles and a local provider, even when `dist` contains older worktrees. Package the clients with Python 3. On Windows, `py -3` can replace `python`.

Before building the Windows desktop ZIP, run `npm ci --prefix apps/desktop/packaging --ignore-scripts` from the repository root. The packager embeds the Factory C artwork in the staged `CodeFactory.exe` for File Explorer.

| Client | Build | Use |
| --- | --- | --- |
| CLI | `python scripts/package-cli.py` | Extract the CLI ZIP from `dist/` and run `codefactory` or `codefactory.cmd` with Node on PATH. |
| Editor | `python apps/editor/package.py` | Install the VSIX in `apps/editor/dist`, then run **CodeFactory: Open Chat** in a trusted workspace. |
| Desktop | `python apps/desktop/package.py --electron-dist <stock-electron-directory>` | Use the x64 Electron version pinned in `apps/desktop/package.json`. Extract the Windows zip in `apps/desktop/dist` and launch `application/CodeFactory.exe`. |

Both graphical clients can choose an external profile and workspace, stream or cancel a request, attach text, approve an edit, and resume a saved session. Desktop opens in dark mode on first launch. Use the **Theme** selector in the header to choose Dark or Light. Desktop remembers the choice, including for its edit review window. In an empty new Desktop chat, **Run a read-only workspace check** asks the configured provider for a documented test command using short local source excerpts. VS Code follows the editor theme. The broader migration and its parity criteria are in [the implementation scope](docs/implementation-scope.md).

## Local pull request checks

Run the full suite in an interactive Windows desktop session with Node.js 22+, Python 3.11+, Git, VS Code, the pinned x64 Electron distribution, and a local Playwright installation. Set `ELECTRON_DIST` to the stock runtime directory, `CODEFACTORY_PLAYWRIGHT` to the installed Playwright package directory, and `CODEFACTORY_VSCODE` to the VS Code executable. Run from a clean checkout of the commit under review.

```powershell
py -3 scripts/check-pr.py
# For an open PR, publish the results of the run with an authenticated GitHub CLI.
py -3 scripts/check-pr.py --pr <number> --publish
```

The command tests an archive of the commit and uses disposable settings, conversations, and loopback providers. Four GitHub statuses cover engine tests, the portable CLI, the installed Windows desktop app, and the installed VSIX in VS Code. Each package is also checked against the engine in the tested commit and scanned for the private test marker. The desktop and editor tests open isolated windows. Logs, package checksums, and a receipt are saved in `dist/pr-checks/<commit>/`.

The publishing mode verifies that the commit is the open PR head and contains its current base. A new push needs a fresh run. Maintainers can require the four `local/*` statuses listed in the PR template in the default branch's protection settings.

## GitHub Copilot for contributors

Select [Desktop Workflow Engineer](.github/agents/desktop-workflow-engineer.agent.md) to implement a Desktop change, or [Cross-client Regression Reviewer](.github/agents/cross-client-reviewer.agent.md) to trace how a diff affects the CLI, Desktop and VS Code. For example, ask the engineer to fix a sidebar refresh that steals focus, or ask the reviewer whether a change to turn events also reaches CLI streaming output.

Copilot can load these repository skills when a request matches their descriptions.

| Skill | Example request |
| --- | --- |
| [Diagnose conversation recovery](.github/skills/diagnose-conversation-recovery/SKILL.md) | Find out why a resumed conversation repeats a completed edit. |
| [Verify Desktop interactions](.github/skills/verify-desktop-interactions/SKILL.md) | Check that switching conversations preserves the intended draft in the installed app. |
| [Verify a packaged PR](.github/skills/verify-packaged-pr/SKILL.md) | Run the four acceptance checks for this PR and report the tested commit. |

## Structured CLI answers

`codefactory run --prompt "Count the failing tests" --output-schema result.schema.json` writes one validated JSON value to stdout. Supply a local JSON Schema up to 64 KiB. Draft-07 is the default. A schema can select 2020-12 with `$schema` and reuse definitions with local `$ref` pointers. Validation runs locally, including in the portable CLI.

Numbers in the schema and the answer must round-trip through the JavaScript number representation without changing their decimal value. Supply arbitrary-precision identifiers as strings. For example, this schema requires a nonnegative integer count.

```json
{"type":"object","properties":{"count":{"type":"integer","minimum":0}},"required":["count"],"additionalProperties":false}
```

If the final answer fails validation, CodeFactory sends the schema, validation error and redacted draft to the same model for one tool-free formatting attempt. The original turn's tools run once. A remaining validation failure writes the diagnostic to stderr, leaves stdout empty and exits with status 4. Costs for the formatting call appear in the conversation.

## Optional diff review

For code changed outside the chat, run `codefactory review --uncommitted`, `codefactory review --base <branch>`, or `codefactory review --commit <sha>`. Desktop and VS Code offer the same scopes under **Review Git changes**. The report links verified findings to files and lines and identifies changes the reviewer could only partially cover or had to skip. Use `--session <id>` to charge the review to an existing conversation.

In Desktop or VS Code, choose the changes to include before selecting **Run review**. Staged and unstaged edits to the same file have separate checkboxes. The local preview shows the estimated input tokens for the first request, partial coverage and exclusions. Verification can use another request. A review considers up to 40 selected changes and includes up to 32 hunks within the model's context limit. Clear the selection to focus on specific files. **Refresh** keeps unchanged checked patches and leaves new and changed patches unchecked. **Hunk review progress** shows completed hunks from successful batches in this conversation. Choose **Preview next unreviewed hunks** to continue. Changes to a patch invalidate its previous coverage. If a selected patch changes after preview, the review stops before sending it.

Use `--review-model <model-id>` with CLI `run`, `chat` or `execute-plan` to select a second model for an invocation. To enable review for all clients using a trusted external profile, add `"diffReview":{"model":"<model-id>"}` at its top level. Choose a concrete model from the profile.

Before completing an editing turn, CodeFactory sends the reviewer redacted excerpts of recorded edits. The reviewer can flag up to five possible defects. If it flags any, a separate tool-free verification call checks them against the same excerpts. The reply names the reviewer, reports coverage, and lists findings that survived verification. In Act mode with read permission, foreground commands also record bounded before-and-after Git workspace observations. The timeline identifies preexisting edits and possible concurrent changes. Shell observations are available for review and have no automatic restore action. The conversation ledger includes both calls when verification runs. When combined with `--output-schema`, the CLI writes review feedback to stderr.
