const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { monitorChatWindow } = require("../crash-monitor.cjs");

function fixture(t) {
  t.mock.timers.enable({apis:["setTimeout"]});
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  const reports = [];
  const monitor = monitorChatWindow(win.webContents, {record(report) { reports.push(report); return report; }});
  return {win, contents:win.webContents, monitor, reports};
}

test("a loaded chat whose controller never starts records one incident per navigation", t => {
  const {contents, monitor, reports} = fixture(t);
  contents.emit("did-finish-load");
  t.mock.timers.tick(5000);
  assert.deepEqual(reports, [{processType:"renderer",reason:"initialization-failed"}]);
  assert.equal(monitor.blank(), reports[0]);
  contents.emit("did-start-navigation", {isMainFrame:true,isSameDocument:false});
  contents.emit("did-finish-load");
  monitor.ready();
  t.mock.timers.tick(5000);
  assert.equal(reports.length, 1);
  contents.emit("render-process-gone", {}, {reason:"oom", exitCode:42});
  assert.deepEqual(reports[1], {processType:"renderer",reason:"oom",exitCode:42});
});

test("normal exits, aborted loads and failed subframes leave no pending incident", t => {
  const {contents, win, monitor, reports} = fixture(t);
  contents.emit("did-fail-load", {}, -105, "raw error", "private URL", false);
  contents.emit("did-fail-load", {}, -3, "aborted", "private URL", true);
  contents.emit("render-process-gone", {}, {reason:"clean-exit", exitCode:0});
  monitor.ready();
  contents.emit("did-start-navigation", {isMainFrame:false});
  contents.emit("did-start-navigation", {isMainFrame:true,isSameDocument:true});
  contents.emit("did-finish-load");
  t.mock.timers.tick(5000);
  monitor.stop();
  contents.emit("did-fail-load", {}, -2, "closing", "private URL", true);
  contents.emit("render-process-gone", {}, {reason:"killed",exitCode:1});
  assert.deepEqual(reports, []);
});

test("main-frame and manual blank-window reports omit navigation data", t => {
  const {contents, monitor, reports} = fixture(t);
  contents.emit("did-fail-load", {}, -6, "private text", "private URL", true);
  contents.emit("did-start-navigation", {isMainFrame:true,isSameDocument:false});
  monitor.ready();
  monitor.blank();
  monitor.blank();
  assert.deepEqual(reports, [
    {processType:"renderer",reason:"failed-to-load",exitCode:-6},
    {processType:"renderer",reason:"blank-window"},
  ]);
});

test("renderer loss during navigation upgrades the existing load failure", () => {
  const win = new EventEmitter();
  win.webContents = new EventEmitter();
  const writes = [];
  monitorChatWindow(win.webContents, {record(report, priorId) {
    writes.push({reason:report.reason, priorId});
    return {reportId:"original"};
  }});
  win.webContents.emit("did-fail-load", {}, -2, "could not load", "file", true);
  win.webContents.emit("render-process-gone", {}, {reason:"crashed",exitCode:1});
  win.webContents.emit("did-fail-load", {}, -2, "could not load", "file", true);
  assert.deepEqual(writes, [{reason:"failed-to-load",priorId:undefined},{reason:"crashed",priorId:"original"}]);
});
