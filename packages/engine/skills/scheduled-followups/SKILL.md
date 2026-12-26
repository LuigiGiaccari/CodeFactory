---
name: Scheduled follow-ups
description: Set up a cron job or a one-time follow-up in a CodeFactory conversation.
---

A CodeFactory schedule sends a text prompt as a new turn in its owning conversation. Desktop or VS Code delivers it while that chat is open and idle, with its normal permissions. On reopening, one overdue occurrence can run. Attachments stay in the composer.

When asked how scheduling works, explain it without creating a job. For example, the user can ask “Every weekday at 9 am, check the build status in this chat.” For manual setup, open **Tools → Scheduled follow-up** in Desktop or **Conversation actions → Scheduled follow-up** in VS Code. Enter the message and next local run time, choose the frequency, then select **Schedule**. Desktop’s **Schedules** view also lets the user inspect, edit, pause or resume existing schedules.

When the user requests a schedule, use the offered `cron_job` tool. Set `action` to `schedule` and give it the prompt to run. For weekdays at 09:00 use `cron: "0 9 * * 1-5"`. The five numeric fields are minute, hour, day of month, month and day of week in the host’s local time. Cron repeats until cancelled unless the user specifies 1–10 runs.

For a one-time reminder in 20 minutes, use `delayMinutes: 20`. For three checks ten minutes apart starting ten minutes from now, use `delayMinutes: 10, intervalMinutes: 10, runs: 3`. Each conversation can hold one schedule. Inspect with `status`, queue the next occurrence with `run_now`, or cancel with `cancel` as requested. Confirm creation using the returned schedule and next run time.
