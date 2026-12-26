---
name: Manage background jobs
description: Check the status, latest output and exit code of a command running in this conversation.
---

Call `list_jobs` for this conversation and identify the requested command from its ID, command and arguments. Read `job_output` with that ID for the current state and latest output. For a status question, read immediately. If asked to wait, use waitSeconds for a bounded wait and check again as needed. Quote the relevant output, mention truncation if it affects the answer, and give the observed exit code or termination signal once available.

If the user asks to stop a specific job, use `cancel_job` when offered and then read its state again. A cancellation request can precede process termination. Resolve ambiguity before stopping a job. Inspection does not require starting or rerunning the command. Job IDs belong to their conversation. The **Background jobs** panel in the owning chat also shows its jobs and output.
