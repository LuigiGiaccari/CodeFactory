import { readFileSync } from "node:fs";

export const appMemoryGuide = readFileSync(new URL("./APP_MEMORY.md", import.meta.url), "utf8").trim();
