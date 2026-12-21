import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { parseArgs } from "node:util";

const sharedTests = ["tests/*.test.js", "packages/*/*.test.js"];
const appTests = app => `apps/${app}/tests/*.test.*`;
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
const lane = args[0];
const acceptance = lane === "--suite=engine" || lane === "--suite=cli";
if (acceptance) args.shift();
const {values, positionals, tokens} = parseArgs({args, options, strict:false, allowPositionals:true, tokens:true});
const sourceTests = lane === "--suite=cli" ? [appTests("cli")] :
  [...sharedTests, appTests(lane === "--suite=engine" ? "!(cli)" : "*")];
const missingValue = tokens.some(token => token.kind === "option" && options[token.name] && token.value === undefined);
// Forward explicit files and invalid invocations verbatim so Node handles them normally.
const testArgs = positionals.length || missingValue ? args : [...args, ...sourceTests];
// Windows acceptance tests also launch Git, CLI and PowerShell subprocesses.
const concurrency = acceptance && values["test-concurrency"] === undefined
  ? [`--test-concurrency=${Math.max(1, Math.min(8, availableParallelism() - 1))}`] : [];
const result = spawnSync(process.execPath, ["--test", ...concurrency, ...testArgs], {stdio:"inherit"});
if (result.error) throw result.error;
if (result.signal) process.kill(process.pid, result.signal);
else process.exitCode = result.status;
