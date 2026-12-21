import test from "node:test";
import assert from "node:assert/strict";
import { clearDecisionRole } from "./decision-intent.js";

test("recognizes direct requests for a code change, technical plan or lookup", () => {
  assert.equal(clearDecisionRole("Could you please fix the off-by-one in the parser?"),"coder");
  assert.equal(clearDecisionRole("Refactor the option parser and add a regression test."),"coder");
  assert.equal(clearDecisionRole("Draft a staged database migration plan."),"planner");
  assert.equal(clearDecisionRole("Weigh the tradeoffs of the two partition strategies."),"planner");
  assert.equal(clearDecisionRole("What is the default timeout for the uploader?"),"smallWorker");
  assert.equal(clearDecisionRole("List the command-line options."),"smallWorker");
  assert.equal(clearDecisionRole("The log is attached. Return the revision number on its last line."),"smallWorker");
  assert.equal(clearDecisionRole("Fix the parser. Keep its public interface unchanged."),"coder");
});

test("leaves mixed, quoted, uncertain and multi-paragraph tasks to the selector", () => {
  for (const prompt of [
    "Implement the resolver and compare the alternatives.",
    "Fix this only if the service boundary is sound. Decide whether to redesign it first.",
    "List available flags or recommend a new command structure.",
    "The ticket says 'refactor the parser'. Is this a release blocker?",
    "Implement the parser.\n\nInvestigate the migration risks first.",
    "Summarize this ticket:\n  > Fix the parser.",
    "Display a table of names and explain the licensing implications.",
    "Follow event dispatch from the subscriber to the renderer and show the possible call paths.",
    "Why did this change?", "Tell me about the patch.", "implementation details?", "", null,
  ]) assert.equal(clearDecisionRole(prompt),undefined);
});
