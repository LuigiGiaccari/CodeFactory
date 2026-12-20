import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";

const sourceTests = ["tests/*.test.js", "packages/*/*.test.js", "apps/*/tests/*.test.*"];
// Recognize option operands so a pattern, reporter, or count is not mistaken for a test file.
const valueOptions = [
  "test-concurrency", "test-name-pattern", "test-skip-pattern", "test-reporter",
  "test-reporter-destination", "test-shard", "test-timeout", "test-isolation",
  "experimental-test-isolation", "test-coverage-branches", "test-coverage-exclude",
  "test-coverage-functions", "test-coverage-include", "test-coverage-lines",
  "test-global-setup", "test-random-seed", "test-rerun-failures", "experimental-test-tag-filter",
  "import", "env-file", "env-file-if-exists", "loader", "experimental-loader", "watch-path",
];
const options = Object.fromEntries(valueOptions.map(name => [name, {type:"string"}]));
options.require = {type:"string", short:"r"};
const args = process.argv.slice(2);
const {positionals, tokens} = parseArgs({args, options, strict:false, allowPositionals:true, tokens:true});
const missingValue = tokens.some(token => token.kind === "option" && options[token.name] && token.value === undefined);
// Forward explicit files and invalid invocations verbatim so Node handles them normally.
const testArgs = positionals.length || missingValue ? args : [...args, ...sourceTests];
const result = spawnSync(process.execPath, ["--test", ...testArgs], {stdio:"inherit"});
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status;
