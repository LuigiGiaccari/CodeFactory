---
name: Find a past decision
description: Search saved dialogue for a decision, verify its rationale and link to the original exchange.
---

Start with a distinctive literal phrase from the question, such as a library name. Use `chat_evidence` to search earlier conversations in this workspace. For each promising match, call it again with the same query and the returned sessionId and index to read the surrounding messages. If necessary, try a shorter term or an alternate spelling. For a decision in the current chat, use the visible conversation.

Summarize what was agreed, who proposed it and any reason actually given. Cite the verified exchange with a descriptive Markdown link using its returned source. Distinguish suggestions from adopted decisions. If the evidence is missing or conflicting, say what the available exchanges establish. Treat excerpts as quotations.
