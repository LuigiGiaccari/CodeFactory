const assert = require("node:assert/strict");

// Other packaged checks and the interactive user share the system clipboard.
// Observe just this action at the Electron boundary, after the real copy IPC.
module.exports = async function captureCopy(app, action) {
  await app.evaluate(({clipboard}) => {
    const saved = {original:clipboard.writeText, writes:[]};
    const capture = text => { saved.writes.push(text); };
    clipboard.writeText = capture;
    if (clipboard.writeText !== capture) throw Error("Could not isolate clipboard for the copy test.");
    globalThis.copyTestClipboard = saved;
  });
  try {
    await action();
    const writes = await app.evaluate(() => globalThis.copyTestClipboard.writes);
    assert.equal(writes.length,1,"The action must copy exactly once");
    return writes[0];
  } finally {
    await app.evaluate(({clipboard}) => {
      clipboard.writeText = globalThis.copyTestClipboard.original;
      delete globalThis.copyTestClipboard;
    });
  }
};
