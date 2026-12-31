const assert = require("node:assert/strict");
const {setTimeout:delay} = require("node:timers/promises");
const { clickTool } = require("./conversation-tools.cjs");
const { afterRestore } = require("../../../tests/restart-fixture.cjs");

const first="Hold the build conversation open.";
const second="Check the tests while the build conversation is working.";
const note="The widget suite passed in the other conversation.";
const follow="What happened to the widget suite?";
const steer="Keep the build read-only.";
const queued="Record the build result next.";
const revised="Verify the settlement reference first.";
const pastedLog="\r\n"+Array.from({length:10},(_,i)=>"Receipt line "+i+"  ").join("\r\n")+"\r\n";
const side="Explain the side-only folder.";
const resume="Continue the main build discussion.";
const completion=content=>({choices:[{message:{role:"assistant",content},finish_reason:"stop"}],usage:{prompt_tokens:4,completion_tokens:2}});

exports.provider=function provider() {
  let release,overlap=false;
  const followups=[];
  return {
    followups,
    async reply(body) {
      const last=body.messages.at(-1);
      if (last.role==="tool" && last.tool_call_id==="parallel-search")
        return {choices:[{message:{role:"assistant",content:"Checking the test configuration.",tool_calls:[{id:"parallel-config",type:"function",
          function:{name:"search_workspace",arguments:JSON.stringify({query:"config",mode:"path"})}}]},finish_reason:"tool_calls"}]};
      if (last.role==="tool" && last.tool_call_id==="parallel-config") return completion("Test conversation finished.");
      if (last.role!=="user") return;
      if ([steer,revised+pastedLog,queued].includes(last.content)) followups.push(last.content);
      if (last.content===first || last.content===afterRestore(first)) {
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{release=null;reject(Error("The second conversation never reached the provider."));},25000);
          release=()=>{clearTimeout(timer);release=null;resolve();};
        });
        return completion("Build conversation finished.");
      }
      if (last.content===second) {
        assert.ok(release,"The build request must still be running when the second conversation arrives.");
        overlap=true; release();
        return {choices:[{message:{role:"assistant",content:"Checking the test files.",tool_calls:[{id:"parallel-search",type:"function",
          function:{name:"search_workspace",arguments:JSON.stringify({query:"tests",mode:"path"})}}]},finish_reason:"tool_calls"}]};
      }
      if (last.content===steer) return completion("Kept the build read-only.");
      if (last.content===revised+pastedLog) return completion("Settlement reference verified.");
      if (last.content===queued) return completion("Queued build result recorded.");
      if (last.content===side) return completion("Side-only folder explained.");
      if (last.content===resume) {
        assert.ok(!JSON.stringify(body.messages).toLowerCase().includes("side-only"));
        return completion("Main build discussion resumed.");
      }
      if (last.content.startsWith(follow)) {
        assert.ok(overlap && last.content.includes(note),"The recipient's next request must include the sent note.");
        return completion("Confirmed the widget suite passed.");
      }
    },
    async waitForBuild() {
      for (let i=0;i<80;i++) {
        if (release) return;
        await delay(100);
      }
      throw Error("The build conversation did not reach the provider.");
    },
  };
};

exports.verify=async function verify(sender,{openSecond,probe}) {
  const {recipient,close,focusSender,focusRecipient}=await openSecond();
  const send=async (frame,text)=>{
    await frame.locator("#prompt").fill(text);
    await frame.locator("#send").click();
  };
  const reply=(frame,text)=>frame.waitForFunction(value=>
    !document.querySelector("#send").disabled && document.querySelector("#chat > article:last-child > :is(.turn-body,.reply-markdown)")?.textContent===value,text);
  try {
    await focusSender();
    await sender.locator("#prompt").fill(first);
    const estimate=sender.locator("#contextEstimate, #composer #usageContextLabel").filter({hasText:/\d/});
    await estimate.waitFor();
    assert.match(await estimate.innerText(),/\d/);
    await sender.locator("#send").click();
    await probe.waitForBuild();
    await sender.locator("#turnActivity").filter({hasText:"Thinking…"}).waitFor();
    await sender.locator("#prompt").fill(steer);
    await sender.locator("#steerTurn").click();
    await sender.locator("#pendingTurns").getByText("Steering pending · "+steer).waitFor();
    await sender.locator("#prompt").fill(queued);
    await sender.locator("#queueTurn").click();
    const managed = await sender.locator("#pauseFollowups").count();
    const composerDraft = "Keep this independent draft.";
    if (managed) {
      const extra = "Double-check the settlement reference, using the original receipt and the retained build report to confirm the amount matches the final ledger.";
      await sender.locator("#prompt").fill(extra);
      await sender.locator("#prompt").evaluate((input,text)=>{
        input.setSelectionRange(input.value.length,input.value.length);
        const data=new DataTransfer();
        data.setData("text/plain",text);
        input.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
      },pastedLog);
      await sender.locator("#pastedText summary").waitFor();
      await sender.locator("#queueTurn").click();
      const row = sender.locator("#pendingTurns li").filter({hasText:extra});
      await row.locator(".queue-summary").press("Enter");
      assert.equal(await row.locator(".queue-preview").textContent(),extra+pastedLog);
      await row.getByRole("button",{name:"Move up"}).press("Enter");
      await row.getByRole("button",{name:"Edit",exact:true}).click();
      const editor=sender.getByRole("textbox",{name:"Edit queued follow-up"});
      await editor.evaluate((input,end)=>{input.focus();input.setSelectionRange(0,end);},extra.length);
      await editor.pressSequentially(revised);
      await sender.locator("#prompt").fill(composerDraft);
    } else {
      await sender.locator("#pendingTurns").getByText("Queued · "+queued).waitFor();
      await sender.locator("#prompt").fill(composerDraft);
    }
    await focusRecipient();
    assert.equal(await recipient.locator("#prompt").inputValue(),"");
    await send(recipient,second);
    await reply(recipient,"Test conversation finished.");
    const thinking = recipient.locator("#chat .turn-thinking");
    const verifyThinking = async () => {
      const timeline = recipient.locator("#chat .activity-timeline").last();
      const summary = timeline.locator(":scope > summary");
      await summary.waitFor();
      assert.match(await summary.innerText(),/Worked for/);
      assert.equal(await timeline.getAttribute("open"),null);
      await summary.press("Enter");
      assert.deepEqual(await timeline.locator(".activity-update").allTextContents(),
        ["Checking the test files.","Checking the test configuration."]);
      assert.deepEqual(await timeline.locator(".activity-steps details > summary").allTextContents(),["1 search","1 search"]);
      const note = thinking.getByText("Checking the test files.",{exact:true});
      await thinking.waitFor();
      assert.equal(await note.isVisible(),false);
      await thinking.locator("summary").press("Enter");
      assert.equal(await note.isVisible(),true);
      assert.equal(await thinking.getByText("Checking the test configuration.",{exact:true}).isVisible(),true);
      await thinking.locator("summary").press("Space");
      assert.equal(await note.isVisible(),false);
      await summary.press("Enter");
    };
    await verifyThinking();
    await focusSender();
    if (managed) {
      await sender.waitForFunction(()=>document.querySelector("#cancel").disabled &&
        document.querySelector("#steerTurn").hidden);
      assert.equal(await sender.locator("#pendingTurns li").count(),2);
      assert.equal(await sender.locator("#followupQueueState").innerText(),"Paused");
      await sender.getByRole("textbox",{name:"Edit queued follow-up"}).press("Control+Enter");
      assert.equal(await sender.locator("#pendingTurns .queue-preview").first().textContent(),revised+pastedLog);
      await sender.locator("#pauseFollowups").click();
      // Desktop drains two turns in sequence. Check the first reply as soon
      // as it appears, while the second turn can still have Send disabled.
      await sender.locator("#chat").getByText("Settlement reference verified.",{exact:true}).waitFor();
    }
    await reply(sender,"Queued build result recorded.");
    assert.deepEqual(probe.followups,managed ? [steer,revised+pastedLog,queued] : [steer,queued]);
    assert.equal(await sender.locator("#prompt").inputValue(),composerDraft);
    const senderId=await sender.locator("#sessions").inputValue();
    for (const [frame,count,focus] of [[sender,0,focusSender],[recipient,2,focusRecipient]]) {
      await focus();
      assert.equal(await frame.locator("#turnActivity").textContent(),"");
      await frame.locator("#openInsights").click();
      try {
        const history=frame.locator("#usageInferenceDetails");
        if (await history.getAttribute("open")===null) await history.locator(":scope > summary").click();
        const stats=history.locator("#inferenceHistoryStats");
        if (await stats.count() && await stats.getAttribute("open")===null) await stats.locator(":scope > summary").click();
        const completed=history.locator("#insightLastTurn").filter({hasText:/completed/i});
        await completed.waitFor();
        const summary=await completed.innerText();
        assert.match(summary,/\bsample\b/i);
        assert.match(summary,new RegExp("\\b"+count+" tool calls?\\b","i"));
        assert.match(summary,/first (?:text|token|output)/i);
      } finally { await frame.locator("#closeInsights").click(); }
    }
    const recipientId=await recipient.locator("#sessions").inputValue();
    assert.ok(recipientId && senderId && recipientId!==senderId);
    await focusSender();
    await clickTool(sender,"#mail");
    const newMessage=sender.locator("#newMail");
    if (await newMessage.isVisible()) {
      assert.ok(await sender.locator("#mailText").isHidden());
      await newMessage.click();
      assert.equal(await sender.locator("#mailHeading").innerText(),"New message");
      assert.ok(await sender.locator("#refreshMail").isHidden());
      assert.ok(await sender.locator("#inbox").isHidden());
      assert.ok(await sender.locator("#sendMail").isVisible());
    }
    assert.equal(await sender.locator("#recipient").inputValue(),"");
    assert.ok(await sender.locator("#sendMail").isDisabled());
    await sender.locator("#recipient").selectOption(recipientId);
    await sender.locator("#mailText").fill(note);
    if (managed) {
      await sender.locator("#recipient").selectOption("");
      assert.equal(await sender.locator("#mailText").inputValue(),"");
      await sender.locator("#recipient").selectOption(recipientId);
      assert.equal(await sender.locator("#recipient").inputValue(),recipientId);
      assert.equal(await sender.locator("#mailText").inputValue(),note);
    }
    await sender.locator("#sendMail").click();
    await sender.locator("#mailDialog").getByText("Message sent.",{exact:true}).waitFor();
    await sender.locator("#closeMail").click();
    await focusRecipient();
    await clickTool(recipient,"#mail");
    await recipient.locator("#inbox").getByText(note,{exact:false}).waitFor();
    const address=recipient.locator("#recipient"), text=recipient.locator("#mailText");
    const compose=recipient.locator("#newMail");
    const separateComposer=await compose.isVisible();
    if (separateComposer) await compose.click();
    await text.fill("Draft for another conversation");
    assert.ok(await recipient.locator("#sendMail").isDisabled());
    const respond=recipient.locator("#inbox article").filter({hasText:note}).getByRole("button",{name:/^Reply to /});
    if (separateComposer) {
      assert.equal(await compose.innerText(),"Back to inbox");
      await compose.click();
      assert.equal(await compose.innerText(),"Continue draft · No recipient · "+"Draft for another conversation".slice(0,22));
      assert.ok(await recipient.locator("#refreshMail").isVisible());
      assert.ok(await text.isHidden());
    }
    await respond.press("Enter");
    assert.equal(await address.inputValue(),senderId);
    assert.equal(await recipient.evaluate(()=>document.activeElement.id),"mailText");
    assert.equal(await text.inputValue(),"");
    await text.fill("é".repeat(2048));
    assert.ok(await recipient.locator("#sendMail").isEnabled());
    await text.fill("é".repeat(2049));
    assert.ok(await recipient.locator("#sendMail").isDisabled());
    assert.match(await recipient.locator("#mailLimit").textContent(),/4098/);
    await text.fill("Draft reply to the sender");
    await address.selectOption("");
    assert.equal(await text.inputValue(),"Draft for another conversation");
    if (separateComposer) {
      await compose.click();
      await recipient.locator("#mailSentToggle").click();
      assert.equal(await recipient.locator("#mailSentToggle").getAttribute("aria-pressed"),"true");
      assert.ok(await recipient.locator(".mail-subject").isVisible());
      await recipient.locator("#mailInboxToggle").click();
      assert.equal(await text.inputValue(),"Draft for another conversation");
    }
    const resumeReply=recipient.locator("#inbox article").filter({hasText:note}).getByRole("button",{name:/^Continue reply to /});
    assert.match(await resumeReply.innerText(),/Reply draft/);
    await resumeReply.click();
    assert.equal(await text.inputValue(),"Draft reply to the sender");
    await text.press("Escape");
    await clickTool(recipient,"#mail");
    await resumeReply.waitFor();
    assert.equal(await address.inputValue(),senderId);
    assert.equal(await text.inputValue(),"Draft reply to the sender");
    await recipient.locator("#closeMail").click();
    const switchWriter=async id=>{
      await recipient.locator("#sessions").selectOption(id,{force:true});
      await recipient.waitForFunction(value=>document.querySelector("#sessions").value===value &&
        document.querySelector("#status").textContent.includes("Conversation selected"),id);
      await clickTool(recipient,"#mail");
      await recipient.waitForFunction(()=>!document.querySelector("#refreshMail").disabled);
    };
    if (managed) {
      // Release the sender's saved chat before opening it in the recipient tab.
      await focusSender();
      await sender.locator("#new").click();
      await sender.waitForFunction(()=>!document.querySelector("#sessions").value && !document.querySelector("#prompt").readOnly);
      await focusRecipient();
    }
    await switchWriter(senderId);
    assert.equal(await text.inputValue(),"");
    await recipient.locator("#closeMail").click();
    await switchWriter(recipientId);
    assert.equal(await address.inputValue(),senderId);
    assert.equal(await text.inputValue(),"Draft reply to the sender");
    if (await recipient.locator("#newMail").isVisible()) await resumeReply.click();
    await address.selectOption("");
    assert.equal(await text.inputValue(),"Draft for another conversation");
    await recipient.locator("#closeMail").click();
    await send(recipient,follow);
    await reply(recipient,"Confirmed the widget suite passed.");
    await require("./conversation-tools.cjs").openWritingTools(recipient);
    await recipient.locator("#sideQuestion").check();
    if (await recipient.locator("#writingMenu").isVisible()) {
      assert.equal(await recipient.locator("#sideQuestionNote").innerText(),"Read-only · omitted from later turns");
      const icon=await recipient.locator("#sideLabel .ui-icon use").getAttribute("href");
      await recipient.locator("#sideQuestion").press("Escape");
      const indicator=recipient.locator(".side-question-indicator");
      assert.equal(await indicator.innerText(),"Side question");
      assert.equal(await indicator.locator("use").getAttribute("href"),icon);
    }
    await send(recipient,side);
    await reply(recipient,"Side-only folder explained.");
    // Desktop groups short-reply metadata in a heading. VS Code uses a direct author label.
    const author=recipient.locator("#chat > article:last-child").locator(":scope > b, :scope > .reply-heading > .turn-author");
    assert.match(await author.innerText(),/Side question/);
    await send(recipient,resume);
    await reply(recipient,"Main build discussion resumed.");
    await recipient.locator("#sessions").selectOption(recipientId,{force:true});
    await recipient.waitForFunction(()=>document.querySelector("#status").textContent.includes("Conversation selected"));
    await verifyThinking();
  } finally { await close(); }
};
