---
name: diagnose-conversation-recovery
license: Apache-2.0
description: Diagnose CodeFactory conversations that lose turns, repeat provider work, forget compacted context, or fail to restore reviewed edits after interruption or restart.
---

# Diagnose conversation recovery

Reproduce the sequence with a temporary workspace, data home, and profile, following the matching test below. Keep the workspace and session ID when reopening the engine. Record the last completed action, what reached disk, and what the client observed after reopening.

| Symptom | Where to start | What to verify |
| --- | --- | --- |
| A turn disappears or a tool call repeats after cancellation | `packages/engine/sessions.js`, `tests/session-recovery.test.js` | Compare the stored messages with the next provider request. Match tool replies to the issuing assistant message because later batches can reuse call IDs. Repairing the provider view must preserve message indices used by history links. |
| A concurrent save fails or duplicates usage | `tests/session-recovery.test.js` | Hold the session writer or reproduce the Windows reader conflict from the fixture. Count provider requests and ledger entries. A successful write retry should persist the original result once. A failed write should leave the last committed journal readable. |
| Reopening a long chat loses constraints or unfinished work | `packages/engine/continuity.js`, `tests/conversation-continuity-stress.test.js`, `tests/checklist-continuity.test.js` | Exercise compaction and reopen with a fresh engine. Inspect the next provider packet for the original constraint, task, or tool evidence and follow its citation back to the recorded turn. |
| A reviewed restart is rejected or restores the wrong files | `packages/engine/restart.js`, `tests/restart.test.js` | Reproduce the change between preview and apply. Usage accounting alone should preserve the review. A new turn or changed restore inputs require a new review. Inspect every selected file after an interrupted multi-file restore. |

Run the relevant fixture from the repository root, for example `npm test -- tests/session-recovery.test.js`. The held-reader test exercises Windows file sharing and skips on other platforms. Report the first divergence between the journal, provider request, and client result, with the fixture that reproduces it.
