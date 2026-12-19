// This bootstrap stays in the original portable installation. Finished updates
// become visible in a single rename, even while another CLI is running.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function launch() {
  const baseVersion = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version;
  const baseParts = baseVersion.split(/[-+]/, 1)[0].split(".").map(Number);
  const releases = fs.readdirSync(__dirname, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\.codefactory-version-(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(entry.name))
    .map(entry => ({ name: entry.name, parts: entry.name.slice(".codefactory-version-".length).split(".").map(Number) }));
  // A freshly extracted, newer base package can coexist with older updates.
  releases.push({name: "", parts: baseParts});
  releases.sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
  const main = path.join(__dirname, releases[0].name, "apps", "cli", "main.js");
  await import(pathToFileURL(main).href);
}
launch().catch(error => {
  console.error("CodeFactory could not start: " + error.message + ". Re-extract the portable ZIP or contact your administrator.");
  process.exitCode = 1;
});
