---
name: Trace a memory
description: Find the exact note behind a preference and show its scope, editable Markdown file and recorded source.
---

Call `recall_memory` with distinctive words from the preference and `includeSource: true`. Quote the matching note exactly and identify its scope. User notes apply globally, project notes belong to the selected CodeFactory project, and workspace notes belong to the workspace memory store. Give the returned Markdown file path for editing. Repeat the lookup for a fresh question after an edit or deletion.

When a source link is returned, link to that exchange. For an origin in another folder, direct the user to the note’s source in Memory. A manually written note can have no recorded conversation. If several notes match, identify them separately. If no note matches, say so. A matching note explains what is saved; it does not prove that the note influenced a particular earlier response.
