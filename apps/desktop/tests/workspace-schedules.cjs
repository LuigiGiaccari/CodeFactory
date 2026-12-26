const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const {once} = require("node:events");
const launchCandidate = require("./launch-candidate.cjs");
const {openTab,focusTab}=require("./conversation-tab.cjs");

module.exports = async function workspaceSchedules(executablePath) {
  const {withSession,preferenceStem,followupPreference}=await import("../../../packages/engine/sessions.js");
  const {scheduleFollowup,scheduledFollowup,editScheduledFollowup,cancelScheduledFollowup}=await import("../../../packages/engine/scheduled-followups.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"cf-workspace-schedules-"));
  const home=path.join(root,"profile"), desktop=path.join(home,"desktop");
  const workspace=path.join(root,"Workspace"), projectFolder=path.join(root,"Project files");
  const project={id:randomUUID(),name:"Delivery",folders:[projectFolder,path.join(root,"Disconnected")]};
  const projectHome=path.join(desktop,"projects",project.id);
  const calls=[];
  let holdReply,releaseReply;
  const server=http.createServer(async (request,response)=>{
    const body=[];
    for await (const chunk of request) body.push(chunk);
    calls.push(JSON.parse(Buffer.concat(body).toString()));
    if (holdReply) await holdReply;
    response.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({
      choices:[{message:{role:"assistant",content:"Scheduled review complete."},finish_reason:"stop"}]
    }));
  });
  let app;
  async function seed(scopeHome,folder,title,prompt,remaining,cron) {
    const sessionId=await withSession(scopeHome,folder,null,async (session,_root,save)=>{
      session.title=title;
      session.messages=[{role:"user",content:title},{role:"assistant",content:"Ready."}];
      await save();
      return session.sessionId;
    });
    const owner={workspace:folder,sessionId};
    // A completed turn with an empty composer otherwise starts a delayed
    // inline suggestion request, unrelated to scheduled dispatch.
    await followupPreference(scopeHome,{...owner,enabled:false});
    const schedule=await scheduleFollowup(scopeHome,{...owner,prompt,remaining,cron,intervalMinutes:cron ? undefined : 45,
      nextAt:Date.now()+86400000,model:"fixture"});
    return {owner,schedule,stem:await preferenceStem(scopeHome,folder,sessionId)};
  }
  try {
    await Promise.all([fs.mkdir(workspace),fs.mkdir(projectFolder),fs.mkdir(desktop,{recursive:true})]);
    const local=await seed(home,workspace,"Build review","Review the local build",2);
    const remote=await seed(projectHome,projectFolder,"Weekly release","Review release status",3);
    // Reproduce an overdue item while its conversation is closed.
    const overdue={...remote.schedule,nextAt:Date.now()-3600000};
    await fs.writeFile(remote.stem+".schedule",JSON.stringify({schedule:overdue}));
    await fs.writeFile(path.join(desktop,"settings.json"),JSON.stringify({
      workspace,projects:[project],selectedSessions:{[workspace]:local.owner.sessionId}
    }));
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const profile=path.join(home,"provider.json");
    await fs.writeFile(profile,JSON.stringify({version:1,connection:{baseURL:"http://127.0.0.1:"+server.address().port+"/v1",stream:false},
      models:[{id:"fixture",priceTier:"free"}],profiles:[{id:"default",pool:["fixture"],rules:[]}],defaultProfile:"default"}));
    const env={...process.env,CODEFACTORY_HOME:home,CODEFACTORY_PROFILE:profile};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await launchCandidate({executablePath,env,timeout:30000});
    const page=await app.firstWindow();
    await page.waitForFunction(id=>document.querySelector("#sessions")?.value===id,local.owner.sessionId);
    const launch=page.locator("#workspaceSchedules"), manager=page.locator("#workspaceSchedulesDialog");
    const badge=page.locator("#workspaceOverdue"), filter=manager.locator("#workspaceScheduleFilter");
    await badge.filter({hasText:/^1$/}).waitFor();
    assert.match(await badge.getAttribute("aria-label"),/1 overdue follow-up .*unavailable/);
    await badge.press("Enter");
    const rows=manager.locator("#workspaceScheduleList li"), first=rows.first();
    await first.filter({hasText:"Weekly release"}).waitFor();
    const original=await page.evaluate(()=>[innerWidth,innerHeight]);
    const resize=async size=>{
      await app.evaluate(({BrowserWindow},values)=>BrowserWindow.getAllWindows()[0].setContentSize(...values),size);
      await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,size);
    };
    await resize([520,590]);
    assert.ok(await manager.evaluate(dialog=>{
      const title=dialog.querySelector("h2").getBoundingClientRect();
      const close=dialog.querySelector("form[method=dialog] button").getBoundingClientRect();
      return close.right>dialog.getBoundingClientRect().right-40 && close.top<=title.bottom &&
        close.bottom>=title.top && dialog.scrollWidth<=dialog.clientWidth;
    }),"The close button stays beside the title on a narrow schedule");
    await resize(original);
    assert.equal(await filter.inputValue(),"overdue");
    assert.equal(await rows.count(),1);
    await first.getByRole("button",{name:"Snooze"}).waitFor();
    await first.getByRole("button",{name:"Run now"}).waitFor();
    assert.deepEqual(calls,[]);
    await filter.selectOption("all");
    await rows.nth(1).waitFor();
    assert.match(await first.locator(".agenda-readiness").innerText(),/^Overdue · (Ready|Busy|Chat closed)$/);
    assert.ok(await first.locator(".agenda-readiness").evaluate(el=>getComputedStyle(el,"::before").content.includes("⚠")));
    assert.equal(await rows.last().locator(".agenda-readiness").innerText(),"Ready");
    const days=manager.locator("#workspaceScheduleList h3");
    assert.equal(await days.count(),2,"Overdue and upcoming schedules have separate local date groups");
    assert.match(await days.first().textContent(),/^Overdue · /);
    assert.equal(await days.last().evaluate(day=>getComputedStyle(day).position),"sticky");
    assert.ok(await rows.last().locator("time").evaluate(time=>
      !time.textContent.includes("\n") && time.ariaLabel.endsWith(time.title)));
    assert.equal(await rows.last().locator(".agenda-meta small").count(),2);
    assert.ok(await rows.evaluateAll(items=>items.every(row=>{
      const bounds=selector=>row.querySelector(selector).getBoundingClientRect();
      const left=bounds(".agenda-details strong").left;
      return bounds(".agenda-readiness").top>=bounds("time").bottom &&
        left===bounds(".schedule-prompt").left && left===bounds(".agenda-meta small").left;
    })),"Readiness sits under the time and the title, message and project line up");
    const query=manager.locator("#workspaceScheduleQuery"), readiness=manager.locator("#workspaceScheduleReadiness");
    await query.fill("delivery release");
    assert.equal(await rows.count(),1);
    assert.match(await first.innerText(),/Weekly release/);
    await readiness.selectOption("ready");
    assert.equal(await rows.count(),0);
    await query.fill("");
    assert.match(await first.innerText(),/Build review/);
    await readiness.selectOption("all");
    await manager.locator("#workspaceScheduleProject").selectOption(project.id);
    assert.equal(await rows.count(),1);
    await manager.locator("#workspaceScheduleProject").selectOption("");
    await filter.selectOption("attention");
    await rows.nth(1).waitFor({state:"detached"});
    assert.equal(await rows.count(),1);
    assert.match(await first.innerText(),/Weekly release/);
    await filter.selectOption("all");
    await rows.nth(1).waitFor();
    // Hold one list read while a close event from the previous opening is queued.
    await app.evaluate((_,filename)=>{
      const files=process.getBuiltinModule("node:fs/promises"), read=files.readFile;
      const gate=new Promise(resolve=>{globalThis.resumeScheduleScan=()=>{files.readFile=read;resolve();};});
      files.readFile=async(file,...args)=>{
        if (file===filename) await gate;
        return read(file,...args);
      };
    },remote.stem+".schedule");
    try {
      await manager.evaluate(async dialog=>{
        const closed=new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
        dialog.querySelector('form[method="dialog"] button').click();
        document.getElementById("workspaceSchedules").click();
        await closed;
      });
    } finally { await app.evaluate(()=>{globalThis.resumeScheduleScan();delete globalThis.resumeScheduleScan;}); }
    await first.filter({hasText:"Weekly release"}).waitFor();
    assert.match(await first.innerText(),/Overdue[\s\S]+Delivery[\s\S]+3 runs remaining/);
    assert.equal(await first.locator("time").getAttribute("datetime"),new Date(overdue.nextAt).toISOString());
    await first.getByRole("button",{name:"Inspect without sending",exact:true}).waitFor();
    await first.getByRole("button",{name:"Run now",exact:true}).waitFor();
    const positions=await rows.evaluateAll(items=>items.map(row=>({
      due:row.querySelector("time").getBoundingClientRect().left,
      title:row.querySelector("strong").getBoundingClientRect().left,
      more:row.querySelector('[data-action="more"]').getBoundingClientRect().right
    })));
    assert.ok(positions.every(({due,title,more})=>due<title && Math.abs(more-positions[0].more)<1));
    assert.equal(await first.locator('[data-action="open"]').textContent(),"Inspect without sending");
    assert.ok(await rows.last().locator('[data-action="run"]').isHidden());
    await first.locator("time").focus();
    assert.match(await first.locator("time").getAttribute("aria-label"),/Overdue by .* · .+/);
    assert.equal(await rows.count(),2);
    await manager.getByText("Some schedules could not be checked").click();
    await manager.getByText(/Disconnected/).waitFor();
    assert.deepEqual(await scheduledFollowup(projectHome,remote.owner),overdue);
    await page.locator("#workspaceSchedulesDialog").press("Escape");
    const draft="Keep my local release draft.";
    await page.locator("#prompt").fill(draft);
    await launch.click();
    await first.filter({hasText:"Weekly release"}).waitFor();
    const snooze=first.getByRole("button",{name:"Snooze",exact:true});
    assert.ok(await rows.last().getByRole("button",{name:"Snooze",exact:true}).isHidden());
    await snooze.press("Enter");
    const choicesForTime=first.getByRole("group",{name:"Snooze until"});
    assert.equal(await choicesForTime.getByRole("button").count(),3);
    await choicesForTime.getByRole("button",{name:/^Tomorrow morning/}).waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(await scheduledFollowup(projectHome,remote.owner),overdue);
    const started=Date.now();
    await snooze.click();
    await choicesForTime.getByRole("button",{name:/^1 hour/}).click();
    await manager.getByText(/^Snoozed until/).waitFor();
    assert.ok(await badge.isHidden());
    await filter.selectOption("overdue");
    await manager.getByText(/^No overdue follow-ups/).waitFor();
    assert.equal(await rows.count(),0);
    await filter.selectOption("all");
    await rows.nth(1).waitFor();
    const deferred=await scheduledFollowup(projectHome,remote.owner);
    assert.ok(deferred.nextAt>=started+3600000 && deferred.nextAt<=Date.now()+3600000);
    assert.notEqual(deferred.id,overdue.id);
    assert.deepEqual(deferred,{...overdue,id:deferred.id,seriesId:overdue.id,nextAt:deferred.nextAt});
    assert.equal(await page.locator("#prompt").inputValue(),draft);
    assert.deepEqual(calls,[],"Snoozing must not send a prompt or consume an occurrence.");
    await first.locator('[data-action="more"]').click();
    await first.getByRole("button",{name:"Pause follow-up"}).click();
    await manager.locator("#workspaceScheduleStatus").filter({hasText:"Paused."}).waitFor();
    const paused=await scheduledFollowup(projectHome,remote.owner);
    assert.deepEqual(paused,{...deferred,id:paused.id,paused:true});
    await readiness.selectOption("paused");
    assert.equal(await rows.count(),1);
    await query.fill("release");
    await filter.selectOption("overdue");
    await manager.getByText("Paused follow-ups cannot be overdue.").waitFor();
    await manager.getByRole("button",{name:"Show all paused (1)",exact:true}).click();
    await first.waitFor();
    assert.equal(await query.inputValue(),"release");
    await query.fill("");
    await first.getByRole("button",{name:"Resume",exact:true}).click();
    await manager.locator("#workspaceResumeTimes").waitFor();
    assert.equal(await manager.locator("#workspaceSavedTime").innerText(),await manager.locator("#workspaceProposedTime").innerText());
    assert.match(await manager.locator("#workspaceSchedulePreview").innerText(),/fixture/);
    await manager.locator("#workspaceScheduleSave").click();
    await manager.locator("#workspaceScheduleStatus").filter({hasText:"Resumed."}).waitFor();
    const resumed=await scheduledFollowup(projectHome,remote.owner);
    assert.deepEqual(resumed,{...deferred,id:resumed.id});
    await readiness.selectOption("all");
    console.log("The agenda snoozed an overdue run without changing the saved message, model, remaining runs or interval.");
    // Another process can renew a pending follow-up without sending an IPC event.
    // Keep the keyboard on its exact time when the due-time rescan updates the row.
    const nearDue={...overdue,nextAt:Date.now()+2500}, renewed={...overdue,nextAt:Date.now()+60000};
    await fs.writeFile(remote.stem+".schedule",JSON.stringify({schedule:nearDue}));
    await manager.locator("#workspaceScheduleRefresh").click();
    const timeAt=nextAt=>first.locator('time[datetime="'+new Date(nextAt).toISOString()+'"]');
    await timeAt(nearDue.nextAt).waitFor();
    await manager.locator("#workspaceScheduleRefresh").press("Tab");
    await timeAt(nearDue.nextAt).focus();
    assert.ok(await timeAt(nearDue.nextAt).evaluate(time=>
      time.matches(":focus-visible") && getComputedStyle(time,"::after").content!=="none" && time.ariaLabel.endsWith(time.title)));
    await fs.writeFile(remote.stem+".schedule",JSON.stringify({schedule:renewed}));
    await timeAt(renewed.nextAt).waitFor();
    assert.ok(await timeAt(renewed.nextAt).evaluate(time=>document.activeElement===time));
    await first.getByRole("button",{name:"Edit follow-up"}).click();
    const message=manager.getByLabel("Message",{exact:true}), runs=manager.getByLabel("Runs remaining");
    const interval=manager.getByLabel("Interval",{exact:true});
    assert.match(await manager.locator("#workspaceSchedulePreview").innerText(),/ · 3 runs[\s\S]+Final run/);
    assert.equal(await message.inputValue(),renewed.prompt);
    const unsaved=page.locator("#scheduleUnsaved");
    await message.fill("Keep this edit.");
    await manager.locator("#workspaceScheduleBack").click();
    await unsaved.getByRole("button",{name:"Keep editing"}).click();
    assert.equal(await message.inputValue(),"Keep this edit.");
    await message.press("Escape");
    await unsaved.getByRole("button",{name:"Discard"}).click();
    await manager.waitFor({state:"hidden"});
    assert.deepEqual(await scheduledFollowup(projectHome,remote.owner),renewed);
    await launch.click();
    await first.getByRole("button",{name:"Edit follow-up"}).click();
    assert.equal(await message.inputValue(),renewed.prompt);
    await runs.fill("0");
    await manager.getByRole("button",{name:"Close scheduled follow-ups"}).click();
    await unsaved.getByRole("button",{name:"Save changes"}).click();
    assert.ok(await runs.evaluate(field=>!field.validity.valid));
    assert.equal(await runs.inputValue(),"0");
    await message.fill("Review the weekly release report.");
    await runs.fill("1");
    assert.ok(await interval.isDisabled());
    await runs.fill("4");
    await interval.fill("60");
    const next=await page.evaluate(()=>{
      const date=new Date(Date.now()+7*86400000);
      date.setHours(15,35,10,0);
      return new Date(+date-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
    });
    await manager.getByLabel("Next run (local time)").fill(next);
    await manager.locator("#workspaceScheduleBack").click();
    await unsaved.getByRole("button",{name:"Save changes"}).click();
    const row=rows.filter({hasText:"Weekly release"});
    await row.locator("time:not(.overdue)").waitFor();
    const edited=await scheduledFollowup(projectHome,remote.owner);
    assert.equal(edited.nextAt,new Date(next).getTime());
    assert.equal(edited.remaining,4);
    assert.equal(edited.intervalMinutes,60);
    assert.equal(edited.prompt,"Review the weekly release report.");
    assert.equal(edited.model,"fixture");
    assert.notEqual(edited.id,overdue.id);
    assert.equal(await page.locator("#sessions").inputValue(),local.owner.sessionId);
    const changeElsewhere=(snapshot,changes)=>editScheduledFollowup(projectHome,{...remote.owner,...snapshot,expected:snapshot,...changes});
    const save=manager.getByRole("button",{name:"Save changes"});
    await row.getByRole("button",{name:"Edit follow-up"}).click();
    await message.fill("Compare the published release notes.");
    const moved=await changeElsewhere(edited,{nextAt:edited.nextAt+1800001});
    await save.click();
    await row.getByText("Compare the published release notes.").waitFor();
    const combined=await scheduledFollowup(projectHome,remote.owner);
    assert.equal(combined.nextAt,moved.nextAt);
    assert.equal(combined.prompt,"Compare the published release notes.");
    await row.getByRole("button",{name:"Edit follow-up"}).click();
    await message.fill("Check the deployment guide.");
    await runs.fill("5");
    const overlap=await changeElsewhere(combined,{prompt:"Check the migration guide.",remaining:2,intervalMinutes:90});
    await save.click();
    const choices=manager.locator("#workspaceScheduleConflicts");
    const messageChoice=choices.getByRole("group",{name:"Message changed in both places"});
    await messageChoice.getByRole("radio",{name:/Keep mine.*Check the deployment guide/}).click();
    assert.ok(await save.isDisabled());
    await choices.getByRole("group",{name:"Runs remaining changed in both places"}).getByRole("radio",{name:/Use updated.*2/}).click();
    assert.equal(await interval.inputValue(),"90");
    const back=manager.locator("#workspaceScheduleBack");
    await back.click();
    await unsaved.getByRole("button",{name:"Keep editing"}).click();
    assert.equal(await message.inputValue(),"Check the deployment guide.");
    const movedAgain=await changeElsewhere(overlap,{nextAt:overlap.nextAt+3600002});
    await save.click();
    await row.getByText("Check the deployment guide.").waitFor();
    const resolved=await scheduledFollowup(projectHome,remote.owner);
    assert.equal(resolved.prompt,"Check the deployment guide.");
    assert.equal(resolved.remaining,2);
    assert.equal(resolved.nextAt,movedAgain.nextAt);
    assert.equal(resolved.intervalMinutes,90);
    // After accepting a concurrent edit, typing the previous value is a new edit.
    await row.getByRole("button",{name:"Edit follow-up"}).click();
    await message.fill("Review the build scripts.");
    const updated=await changeElsewhere(resolved,{prompt:"Review the deployment scripts."});
    await save.click();
    await messageChoice.getByRole("radio",{name:/Use updated.*Review the deployment scripts/}).click();
    assert.equal(await message.inputValue(),updated.prompt);
    await message.fill(resolved.prompt);
    await back.click();
    assert.ok(await unsaved.isVisible(),"Reverting to the older message must offer to save it.");
    await unsaved.getByRole("button",{name:"Keep editing"}).click();
    assert.equal(await message.inputValue(),resolved.prompt);
    await message.fill(updated.prompt);
    await back.click();
    assert.ok(await unsaved.isHidden(),"Matching the latest saved message needs no confirmation.");
    await row.getByText(updated.prompt).waitFor();
    assert.deepEqual(await scheduledFollowup(projectHome,remote.owner),updated);
    // Cancel and create a separate follow-up while a draft for the old one is open.
    await row.getByRole("button",{name:"Edit follow-up"}).click();
    await message.fill("Keep these unsaved notes.");
    await cancelScheduledFollowup(projectHome,remote.owner,updated.id,updated);
    const replacement=await scheduleFollowup(projectHome,{...remote.owner,...updated,prompt:"Start a new review."});
    await save.click();
    await manager.getByText(/original follow-up ended or was canceled/).waitFor();
    assert.equal(await message.inputValue(),"Keep these unsaved notes.");
    assert.ok(await save.isDisabled());
    await manager.getByRole("button",{name:"Back",exact:true}).click();
    assert.ok(await unsaved.locator("#scheduleApply").isDisabled());
    await unsaved.getByRole("button",{name:"Discard"}).click();
    await row.getByText("Start a new review.").waitFor();
    // Protect the displayed snapshot and offer recovery if another writer holds the sidecar.
    await fs.writeFile(remote.stem+".schedule.lock","");
    try {
      await row.getByRole("button",{name:"More actions for Weekly release"}).press("Enter");
      await row.getByRole("button",{name:"Cancel follow-up"}).press("Enter");
      assert.match(await manager.locator("#workspaceScheduleSummary").innerText(),/Delivery[\s\S]*Start a new review/);
      assert.ok(await manager.locator("#workspaceSchedulePauseInstead").isVisible());
      await manager.locator("#workspaceScheduleSave").click();
      await manager.locator("#workspaceScheduleStatus").filter({hasText:/being edited by another client/}).waitFor();
      assert.equal((await scheduledFollowup(projectHome,remote.owner)).id,replacement.id);
    } finally { await fs.unlink(remote.stem+".schedule.lock"); }
    await manager.locator("#workspaceScheduleSave").click();
    await row.waitFor({state:"detached"});
    assert.equal(await scheduledFollowup(projectHome,remote.owner),null);
    await rows.filter({hasText:"Build review"}).getByRole("button",{name:"More actions for Build review"}).click();
    await rows.filter({hasText:"Build review"}).getByRole("button",{name:"Cancel follow-up"}).click();
    await manager.locator("#workspaceScheduleSave").click();
    await manager.getByText(/No follow-ups found in available conversations/).waitFor();
    await page.waitForFunction(()=>document.querySelector("#manageSchedule").textContent==="Scheduled follow-up");
    await manager.getByRole("button",{name:"New follow-up"}).click();
    assert.equal(await page.locator("#prompt").inputValue(),draft);
    assert.equal(await page.locator("#sessions").inputValue(),local.owner.sessionId);
    await page.locator("#schedulePrompt").waitFor();
    await page.locator("#schedulePrompt").fill("Independent message");
    assert.equal(await page.locator("#prompt").inputValue(),draft);
    assert.ok(await page.locator("#cancelSchedule").isHidden());
    assert.deepEqual(calls,[],"Managing schedules must not deliver an overdue prompt.");
    await page.locator("#scheduleDialog").press("Escape");
    const later=await seed(projectHome,projectFolder,"Tomorrow's review","Check the next build. ".repeat(20),null,"0 9 * * 1-5");
    const custom="*/7 * 1,15 * 1-3";
    const coincident=await seed(projectHome,projectFolder,"Custom calendar","Check the rollout",2,custom);
    await fs.writeFile(coincident.stem+".schedule",JSON.stringify({schedule:{...coincident.schedule,nextAt:later.schedule.nextAt}}));
    await launch.click();
    await manager.locator(".agenda-stagger").click();
    const stagger=page.locator("#scheduleStagger");
    assert.equal(await stagger.locator("#staggerPlan li").count(),2);
    await stagger.getByRole("button",{name:"Cancel"}).click();
    assert.equal((await scheduledFollowup(projectHome,coincident.owner)).nextAt,later.schedule.nextAt);
    const future=rows.filter({hasText:"Tomorrow's review"});
    const preview=future.locator(".schedule-prompt");
    await future.locator(".agenda-readiness").filter({hasText:"Chat closed"}).waitFor();
    await future.getByRole("button",{name:"Show full message"}).waitFor();
    assert.ok(await preview.evaluate(el=>el.clientHeight<el.scrollHeight && getComputedStyle(el).overflowY==="clip"));
    await future.getByRole("button",{name:"Show full message"}).press("Enter");
    assert.ok(await preview.evaluate(el=>el.clientHeight>=el.scrollHeight));
    await future.getByRole("button",{name:"Show less"}).press("Enter");
    const customRow=rows.filter({hasText:"Custom calendar"});
    await customRow.getByText("Custom schedule").press("Enter");
    await customRow.getByText(custom,{exact:true}).waitFor();
    const weekdays=await page.evaluate(()=>"Weekdays at "+new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"}).format(new Date(2000,0,1,9)));
    await future.getByText(weekdays,{exact:true}).press("Enter");
    await future.getByText(later.schedule.cron,{exact:true}).waitFor();
    await future.getByRole("button",{name:"Edit follow-up"}).click();
    assert.ok(await interval.isHidden());
    assert.equal(await manager.locator("#workspaceScheduleTimeScope").inputValue(),"next");
    await manager.locator("#workspaceScheduleCron").getByText(weekdays,{exact:true}).press("Enter");
    await manager.locator("#workspaceScheduleCron").getByText(later.schedule.cron,{exact:true}).waitFor();
    await manager.getByRole("button",{name:"Back",exact:true}).click();
    const futureTab=await openTab(app,()=>future.getByRole("button",{name:"Open chat in new tab"}).click());
    await futureTab.waitForFunction(id=>document.querySelector("#sessions").value===id,later.owner.sessionId);
    await focusTab(app,page);
    assert.deepEqual(calls,[],"Opening a future item should only navigate.");
    assert.equal(await page.locator("#prompt").inputValue(),draft);
    const followup=await seed(projectHome,projectFolder,"Final review","Check the final release",2);
    await launch.click();
    const owner=rows.filter({hasText:"Final review"});
    await future.locator(".agenda-readiness").filter({hasText:"Ready"}).waitFor();
    const tabCount=app.context().pages().length;
    await future.getByRole("button",{name:"Open chat in existing tab"}).click();
    await futureTab.waitForFunction(()=>{
      const {active,current}=document.getElementById("openConversationTabs").dataset;
      return active===current;
    });
    assert.equal(app.context().pages().length,tabCount);
    await focusTab(app,page);
    await launch.click();
    await owner.getByRole("button",{name:"Open chat in new tab"}).waitFor();
    const due={...followup.schedule,nextAt:Date.now()-60000};
    await fs.writeFile(followup.stem+".schedule",JSON.stringify({schedule:due}));
    await owner.getByRole("button",{name:"Open chat in new tab"}).click();
    await manager.getByText(/This follow-up changed/).waitFor();
    assert.deepEqual(calls,[]);
    await owner.getByRole("button",{name:"Snooze",exact:true}).click();
    const changed={...due,nextAt:due.nextAt-60000};
    await fs.writeFile(followup.stem+".schedule",JSON.stringify({schedule:changed}));
    await owner.getByRole("button",{name:/^15 minutes/}).click();
    await manager.getByText(/schedule changed while you were editing/).waitFor();
    assert.deepEqual(await scheduledFollowup(projectHome,followup.owner),changed);
    const peer=await openTab(app,()=>owner.getByRole("button",{name:"Inspect without sending",exact:true}).click());
    await peer.waitForFunction(id=>document.querySelector("#sessions").value===id,followup.owner.sessionId);
    const held=peer.locator("#heldFollowup");
    await held.locator("summary").click();
    await held.getByText(due.prompt,{exact:true}).waitFor();
    const {heldForReview,...inspected}=await scheduledFollowup(projectHome,followup.owner);
    assert.equal(heldForReview,true);
    assert.deepEqual(inspected,changed,"Inspecting must preserve the occurrence's message, time and run count");
    assert.deepEqual(calls,[]);
    await peer.locator("#prompt").fill("My unsent review notes.");
    await held.getByRole("button",{name:"Run now",exact:true}).press("Enter");
    await peer.locator("#chat").getByText("Scheduled review complete.",{exact:true}).waitFor();
    assert.equal(calls.length,1);
    assert.ok(JSON.stringify(calls[0].messages).includes("Check the final release"));
    assert.equal((await scheduledFollowup(projectHome,followup.owner)).remaining,1);
    assert.equal(await peer.locator("#prompt").inputValue(),"My unsent review notes.");
    await focusTab(app,page);
    assert.equal(await page.locator("#prompt").inputValue(),draft);
    const direct=await seed(projectHome,projectFolder,"Midnight check","Run the midnight check",1);
    await fs.writeFile(direct.stem+".schedule",JSON.stringify({schedule:{...direct.schedule,nextAt:Date.now()-60000}}));
    await launch.click();
    const directRow=rows.filter({hasText:"Midnight check"});
    const directTab=await openTab(app,()=>directRow.getByRole("button",{name:"Run now",exact:true}).click());
    await directTab.locator("#chat").getByText("Scheduled review complete.",{exact:true}).waitFor();
    assert.equal(calls.length,2);
    assert.equal(await scheduledFollowup(projectHome,direct.owner),null);
    // An inactive tab can still be running a turn. Its follow-up becomes ready
    // again when the turn ends, without refreshing or starting the follow-up.
    await focusTab(app,futureTab);
    holdReply=new Promise(resolve=>{releaseReply=resolve;});
    await futureTab.locator("#prompt").fill("Check this separately from the scheduled follow-up.");
    await futureTab.locator("#send").click();
    await futureTab.waitForFunction(()=>!document.getElementById("cancel").disabled);
    await focusTab(app,page);
    await launch.click();
    await filter.selectOption("attention");
    await future.locator(".agenda-readiness").filter({hasText:"Busy"}).waitFor();
    releaseReply();
    await future.waitFor({state:"detached"});
    await filter.selectOption("all");
    await future.locator(".agenda-readiness").filter({hasText:"Ready"}).waitFor();
    assert.equal(calls.length,3,"Only the two explicit runs and the separate busy turn may reach the provider");
    assert.match(JSON.stringify(calls[2].messages),/Check this separately from the scheduled follow-up/);
    assert.deepEqual(await scheduledFollowup(projectHome,later.owner),later.schedule);
    await manager.press("Escape");
    console.log("Schedule readiness followed open, closed, busy and overdue chats without dispatching from the list.");
    console.log("Inspecting an overdue chat kept the occurrence and draft intact; Run now in either the chat or the agenda dispatched it once.");
    console.log("Workspace schedules lists closed and overdue chats, edits all four fields in another project's follow-up, and preserves the current draft and schedule model.");
  } finally {
    releaseReply?.();
    if (app) await app.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  }
};

if (require.main===module) module.exports(path.resolve(process.argv[2])).catch(error=>{
  console.error(error);
  process.exitCode=1;
});
