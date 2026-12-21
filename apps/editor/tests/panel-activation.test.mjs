import assert from "node:assert/strict";
import test from "node:test";
import {revealPanel} from "../panel-activation.cjs";

function fakePanel() {
  const views=new Set(), disposals=new Set();
  function subscribe(listeners,listener) {
    listeners.add(listener);
    return {dispose:()=>listeners.delete(listener)};
  }
  const panel={active:false,reveals:0,
    onDidChangeViewState:listener=>subscribe(views,listener),
    onDidDispose:listener=>subscribe(disposals,listener),
    reveal(){this.reveals++;},
    change(active) {
      this.active=active;
      for (const listener of views) listener({webviewPanel:this});
    },
    close(){for (const listener of disposals) listener();},
    listeners:()=>views.size+disposals.size,
  };
  return panel;
}

test("overlapping reveals wait for the requested chat panel to become active",async()=>{
  const target=fakePanel(),other=fakePanel();
  const opened=[];
  const first=Promise.resolve(revealPanel(target)).then(()=>opened.push("first"));
  const second=Promise.resolve(revealPanel(target)).then(()=>opened.push("second"));
  target.change(false);
  other.change(true);
  await Promise.resolve();
  assert.deepEqual(opened,[]);
  assert.equal(target.reveals,1);
  target.change(true);
  await Promise.all([first,second]);
  assert.deepEqual(opened,["first","second"]);
  assert.equal(target.listeners(),0);
  await revealPanel(target);
  assert.equal(target.reveals,2);
  assert.equal(target.listeners(),0);
});

test("a reveal can activate synchronously or fail without leaving listeners",async()=>{
  const panel=fakePanel();
  panel.reveal=()=>panel.change(true);
  await revealPanel(panel);
  assert.equal(panel.listeners(),0);
  panel.change(false);
  panel.reveal=()=>{throw Error("reveal failed");};
  await assert.rejects(async()=>revealPanel(panel),/reveal failed/);
  assert.equal(panel.listeners(),0);
});

test("disposing a panel or timing out settles every pending reveal and allows a retry",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const closed=fakePanel(),stalled=fakePanel();
  const first=assert.rejects(async()=>revealPanel(closed),/closed/i);
  const second=assert.rejects(async()=>revealPanel(closed),/closed/i);
  closed.close();
  await Promise.all([first,second]);
  assert.equal(closed.listeners(),0);
  const timeout=assert.rejects(async()=>revealPanel(stalled),/timed out/i);
  t.mock.timers.tick(10000);
  await timeout;
  assert.equal(stalled.listeners(),0);
  const retry=revealPanel(stalled);
  stalled.change(true);
  await retry;
  assert.equal(stalled.reveals,2);
});
