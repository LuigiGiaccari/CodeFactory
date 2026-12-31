const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const quality = require("../../../tests/quality-fixture.cjs");
const { clickTool } = require("./conversation-tools.cjs");

exports.verify = async function(frame,{workspace,home=process.env.CODEFACTORY_HOME,inlineRestart=false,attachForReview,followupCount,restartDesktop,checkpoint,selectSession=id=>frame.locator("#sessions").selectOption(id)}) {
  const {id,file} = await quality.seed(home,workspace);
  await frame.locator("#new").click();
  await frame.locator("#sessions option[value='"+id+"']").waitFor({state:"attached"});
  await selectSession(id);
  const rows = frame.locator("#chat article");
  await rows.last().getByText("Pending: validate catalog.csv against the sample rows.",{exact:true}).waitFor();
  // These are host replies, independent of the webview's animation frames.
  async function waitForHistory(step,check,value) {
    try { await frame.waitForFunction(check,value,{polling:100}); }
    catch (error) {
      const state=await frame.evaluate(()=>({
        rows:document.querySelectorAll("#chat article").length,
        savedControls:!document.querySelector("#conversationRef")?.hidden,
        recalling:!document.querySelector("#promptRecall")?.hidden,
        focus:document.activeElement?.id,visibility:document.visibilityState
      })).catch(()=>undefined);
      throw Error("Waiting for "+step+" "+JSON.stringify(state)+". "+error.message);
    }
  }
  const current = await rows.count();
  assert.ok(current>0 && current<quality.count);
  const field=frame.locator("#prompt");
  await field.fill("Unsent draft");
  const history=quality.messages().filter(entry=>entry.role==="user").reverse();
  for (const [arrow,expected] of [["ArrowUp",history[0].content],["ArrowUp",history[1].content],
      ["ArrowDown",history[0].content],["ArrowDown","Unsent draft"]]) {
    await field.press(arrow);
    await waitForHistory("prompt recall "+arrow,text=>document.getElementById("prompt").value===text,expected);
  }
  await field.fill("");
  await frame.locator("#earlier").click();
  await waitForHistory("earlier messages",count=>document.querySelectorAll("#chat article").length>count,current);
  if (inlineRestart) {
    const earlier=frame.locator('#chat article[data-role="user"]').first();
    const index=Number(await earlier.getAttribute("data-message-index"));
    const ordinal=quality.messages().slice(0,index+1).filter(m=>m.role==="user").length;
    const composer=frame.locator("#prompt");
    const sourceDraft="Compare the original catalog observations.", forkDraft="Check the alternate catalog result.";
    await composer.fill(sourceDraft);
    await earlier.getByRole("button",{name:"More prompt actions"}).click();
    await earlier.getByRole("button",{name:"Restart from here"}).click();
    await frame.locator("#forkKeep:enabled").waitFor();
    assert.equal(await frame.locator("#forkKeep").textContent(),"Open draft in new chat");
    assert.doesNotMatch(await frame.locator("#restartDialog").innerText(),/restore|keep files/i);
    assert.equal(await frame.locator("#restartTurn").inputValue(),String(ordinal));
    await frame.locator("#forkKeep").click();
    await frame.waitForFunction(text=>document.querySelector("#prompt").value===text,quality.messages()[index].content);
    const forkId=await frame.locator("#sessions").inputValue();
    assert.notEqual(forkId,id);
    await composer.fill(forkDraft);
    const origin=frame.locator("#restartOrigin");
    await frame.locator('[data-actions-for="'+id+'"]').click();
    await frame.locator("#sideNameAction").click();
    await frame.locator("#sideNameForm input").fill("Catalog evidence");
    await frame.locator("#sideNameSave").click();
    await frame.getByRole("button",{name:"Restarted from Catalog evidence · Turn "+ordinal,exact:true}).waitFor();
    await origin.press("Enter");
    await frame.locator('#chat article[data-message-index="'+index+'"]:focus .restart-point-label').waitFor();
    await frame.locator("#returnToRestart:enabled").waitFor();
    assert.equal(await frame.locator("#sessions").inputValue(),id);
    assert.equal(await composer.inputValue(),sourceDraft);
    await frame.locator("#returnToRestart").press("Enter");
    await origin.waitFor();
    assert.equal(await frame.locator("#sessions").inputValue(),forkId);
    assert.equal(await composer.inputValue(),forkDraft);
    await origin.click();
    await frame.locator("#returnToRestart:enabled").waitFor();
  }
  const throughTurn=quality.count/2-1;
  await clickTool(frame,"#restart");
  await frame.locator("#restartTurn option[value='"+throughTurn+"']").waitFor({state:"attached"});
  await frame.locator("#restartTurn").selectOption(String(throughTurn));
  if (inlineRestart) {
    await frame.getByRole("radio",{name:"Summarize in this chat",exact:true}).check();
    assert.ok(await frame.locator("#forkKeep").isHidden());
    assert.ok(await frame.locator("#restoreSelection").isHidden());
  }
  await frame.locator("#summarizeThrough").click();
  await waitForHistory("compaction through turn "+throughTurn,turn=>document.querySelector("#status").textContent==="Summarized through turn "+turn+".",throughTurn);
  const after = JSON.parse(await fs.readFile(file,"utf8"));
  assert.ok(after.historyParts.messages.length>1);
  assert.equal(after.compaction.strategy,"summary");
  assert.equal(after.compaction.covered,throughTurn*2);
  assert.match(after.compaction.summary,/comet manifest/);
  await checkpoint?.("Verified compacted long conversation");
  const chat = await rows.count();
  const draft = frame.locator("#prompt");
  if (attachForReview) await attachForReview();
  await draft.fill(quality.draft);
  await draft.evaluate(el=>el.setSelectionRange(2,7,"backward"));
  await frame.locator("#composer #improve").click();
  const review=frame.locator("#rewriteDialog[open]");
  await review.locator("#rewriteDiff ins").first().waitFor();
  await review.locator("#rewriteVersions summary").click();
  assert.equal(await review.locator("#originalPrompt").innerText(),quality.draft);
  assert.equal(await review.locator("#rewrittenPrompt").innerText(),quality.suggestion);
  assert.equal(await draft.inputValue(),quality.draft);
  await review.locator("#keepOriginal").click();
  assert.deepEqual(await draft.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection,el===document.activeElement]),
    [quality.draft,2,7,"backward",true]);
  await frame.locator("#composer #improve").click();
  await review.locator("#useRewrite").click();
  assert.equal(await draft.inputValue(),quality.suggestion);
  if (attachForReview) {
    await frame.getByRole("button",{name:"Remove rewrite-evidence.txt"}).click();
    await frame.waitForFunction(()=>!document.querySelector("#attachment").textContent.includes("rewrite-evidence.txt"));
  }
  assert.equal(await rows.count(),chat);
  const useFollowup=frame.locator("#useFollowup");
  const regenerate=frame.locator("#regenerateFollowup");
  const desktopPreview=frame.locator("#suggestionText");
  const isDesktop=await desktopPreview.count() > 0;
  const readSuggestion=()=>isDesktop ? desktopPreview.textContent() : draft.getAttribute("placeholder");
  async function waitForGenerated() {
    await frame.waitForFunction(text=>{
      const preview=document.getElementById("suggestionText");
      return (preview ? preview.textContent : document.getElementById("prompt").placeholder)===text;
    },quality.followup);
    await useFollowup.waitFor();
  }
  const meteredCalls=async()=>JSON.parse(await fs.readFile(file,"utf8")).ledger.length;
  async function reopen() {
    await frame.locator("#new").click();
    await frame.waitForFunction(()=>document.querySelector("#sessions").value==="");
    await selectSession(id);
    await regenerate.waitFor();
  }
  for (const action of ["type","tab","click"]) {
    if (action==="type") {
      const path=require("node:path"), directory=path.join(workspace,".codefactory","workflows");
      await fs.mkdir(directory,{recursive:true});
      await fs.writeFile(path.join(directory,"release-check.md"),"Review release $ARGUMENTS against the catalog.");
      const before=await meteredCalls();
      await draft.fill("/release-check v2");
      await frame.locator("#send").click();
      await frame.waitForFunction(()=>document.querySelector("#prompt").value==="Review release v2 against the catalog.");
      assert.equal(await meteredCalls(),before);
    }
    await draft.fill(quality.progress);
    await frame.locator("#send").click();
    await waitForGenerated();
    const preview=await readSuggestion();
    assert.equal(preview,quality.followup);
    if (isDesktop && action==="type") {
      assert.equal(await draft.getAttribute("placeholder"),"Ask a question or describe a change");
      assert.ok(await frame.locator("#suggestionCaption").isHidden());
      assert.equal(await useFollowup.getAttribute("aria-label"),"Use suggested follow-up in draft");
      assert.ok(await useFollowup.evaluate(button=>{
        const text=button.querySelector("#suggestionText").getBoundingClientRect();
        const key=button.querySelector("kbd").getBoundingClientRect();
        return key.width>0 && key.left>=text.right && key.top<text.bottom && key.bottom>text.top;
      }),"The Tab hint sits beside the full follow-up");
      assert.ok(await desktopPreview.isVisible());
      assert.ok((await desktopPreview.boundingBox()).y<(await draft.boundingBox()).y);
      assert.ok(await useFollowup.evaluate(node=>node.scrollHeight<=node.clientHeight+1),"The follow-up should fit in the suggestion button.");
      // Only a search hit from an older turn adds context to the follow-up.
      const origin=useFollowup.locator("#suggestionOrigin");
      assert.ok(await origin.isHidden());
      assert.equal(await origin.textContent(),"");
      assert.equal(await useFollowup.getAttribute("aria-describedby"),"suggestionOrigin suggestionText");
    }
    assert.equal(await draft.inputValue(),"");
    if (action==="type") {
      const before=await meteredCalls(),providerBefore=followupCount?.();
      await reopen();
      await useFollowup.waitFor();
      assert.equal(await readSuggestion(),preview);
      await draft.press("Escape");
      await useFollowup.waitFor({state:"hidden"});
      if (isDesktop) {
        await draft.fill("Type after dismissing");
        await draft.fill("");
        assert.ok(await useFollowup.isHidden());
        assert.ok(await frame.locator("#insertFollowup").isHidden());
      }
      await reopen();
      assert.equal(await useFollowup.isVisible(),false);
      assert.notEqual(await readSuggestion(),preview);
      // Wait past the automatic follow-up debounce to catch accidental calls on reopen.
      await new Promise(resolve=>setTimeout(resolve,900));
      assert.equal(await meteredCalls(),before);
      if (followupCount) assert.equal(followupCount(),providerBefore);
      await regenerate.click();
      await waitForGenerated();
      assert.equal(await readSuggestion(),preview);
      assert.equal(await meteredCalls(),before+1);
      if (followupCount) assert.equal(followupCount(),providerBefore+1);
    }
    const beforeAction=await rows.count();
    if (action==="type") {
      await draft.fill("Use my own prompt instead.");
      assert.notEqual(await readSuggestion(),preview);
      if (isDesktop) {
        const before=await meteredCalls(), insert=frame.locator("#insertFollowup");
        assert.equal(await insert.getAttribute("aria-label"),"Insert suggestion");
        assert.ok(await frame.locator("#suggestionRow").isHidden());
        assert.ok(await insert.evaluate(node=>node.nextElementSibling.id==="expandPrompt"));
        assert.ok((await insert.getAttribute("aria-description")).includes(preview));
        await insert.hover();
        const tip=frame.locator(".context-help.suggestion-preview");
        await tip.waitFor();
        assert.ok((await tip.textContent()).includes(preview));
        const box=await tip.boundingBox(), editor=await draft.boundingBox();
        assert.ok(box.y+box.height<=editor.y || box.y>=editor.y+editor.height);
        await draft.evaluate(el=>el.setSelectionRange(4,4));
        await insert.click();
        assert.equal(await draft.inputValue(),"Use "+preview+"my own prompt instead.");
        assert.ok(await insert.isHidden());
        await draft.fill("");
        assert.equal(await readSuggestion(),preview);
        assert.equal(await meteredCalls(),before);
      }
    } else {
      if (action==="tab") await draft.press("Tab");
      else await useFollowup.click();
      assert.equal(await draft.inputValue(),preview);
    }
    if (!isDesktop || action!=="type") {
      await useFollowup.waitFor({state:"hidden"});
      if (isDesktop) assert.equal(await frame.locator("#suggestionRow").isVisible(),false);
    }
    assert.equal(await rows.count(),beforeAction);
  }
  const completed=JSON.parse(await fs.readFile(file,"utf8"));
  assert.equal(completed.messages.length+completed.historyParts.messages.reduce((n,part)=>n+part.count,0),quality.count+6);
  assert.ok(completed.ledger.filter(row=>row.kind==="suggestion" && row.status==="success").length>=4);
  // This real archived conversation is too large to embed in an issue.
  const actions=frame.locator("#conversationActionsToggle");
  if (await actions.count()) await actions.click();
  await frame.locator("#troubleshoot").click();
  await frame.locator("#includeTranscript").check();
  await frame.locator("#description").fill("Report the catalog comparison.");
  if (isDesktop) {
    await frame.locator("#saveLocalReport").click();
    const reportPath=frame.locator("#reportDialog[open] #localReportPath");
    await reportPath.waitFor();
    const report=JSON.parse(await fs.readFile(await reportPath.textContent(),"utf8"));
    assert.equal(report.description,"Report the catalog comparison.");
    assert.ok(report.transcript.length);
    await frame.locator("#dismissReport").click();
  } else {
    await frame.locator("#reviewReportIssue").click();
    const issue=frame.locator("#issueDialog[open]");
    const files=issue.locator("#issueAttachmentFiles li");
    await files.filter({hasText:"diagnostics.json"}).waitFor();
    await files.filter({hasText:"conversation.txt"}).waitFor();
    assert.equal(await files.count(),2);
    const body=await issue.locator("#issueBody").inputValue();
    assert.ok(body.includes("Report the catalog comparison."));
    assert.ok(body.length<2000 && !body.includes(quality.constraint));
    await issue.locator("#cancelIssue").click();
  }
  await draft.fill("");
  await frame.locator("#new").click();
  await frame.waitForFunction(()=>{
    const preview=document.getElementById("suggestionText");
    return document.getElementById("sessions").value==="" &&
      (preview ? !!preview.textContent : document.getElementById("promptHint").textContent==="Tab to accept");
  });
  assert.equal(await useFollowup.isVisible(),isDesktop);
  assert.equal(await draft.inputValue(),"");
  const starter=await readSuggestion();
  if (isDesktop) {
    assert.notEqual(await draft.getAttribute("placeholder"),starter);
    assert.ok(await desktopPreview.isVisible());
    const editor=await draft.boundingBox(), suggestion=await desktopPreview.boundingBox();
    const toolbar=await frame.locator(".composer-actions").boundingBox();
    assert.ok(suggestion.y>=0 && suggestion.y+suggestion.height<=editor.y &&
      editor.y+editor.height<=toolbar.y,
      "The first suggestion stays above the draft, with the toolbar below the editor");
    assert.ok(await frame.locator("#starterHeading").isVisible());
    await draft.focus();
    assert.equal(await frame.locator(".context-help:popover-open").count(),0);
    assert.ok(await draft.evaluate(node=>node.getAttribute("aria-describedby").split(/\s+/)
      .some(id=>document.getElementById(id)?.textContent.includes("Escape to dismiss"))));
    await useFollowup.click();
    assert.ok(await draft.evaluate(node=>node===document.activeElement));
    assert.equal(await desktopPreview.isVisible(),false);
    assert.ok(await frame.locator("#starterHeading").isHidden());
  } else await draft.press("Tab");
  assert.equal(await draft.inputValue(),starter);
  await draft.fill("");
  if (restartDesktop) {
    await selectSession(id);
    await useFollowup.waitFor();
    const before=followupCount();
    const restored=await restartDesktop();
    await restored.locator("#useFollowup").waitFor();
    assert.equal(await restored.locator("#suggestionText").textContent(),quality.followup);
    await new Promise(resolve=>setTimeout(resolve,900));
    assert.equal(followupCount(),before);
    await restored.locator("#prompt").press("Escape");
    // Navigating away and back confirms that dismissal has reached the host before shutdown.
    await restored.locator("#new").click();
    await restored.waitForFunction(()=>document.querySelector("#sessions").value==="");
    await restored.locator('[data-session-id="'+id+'"]').click();
    await restored.locator("#regenerateFollowup").waitFor();
    assert.equal(await restored.locator("#useFollowup").isVisible(),false);
    const dismissed=await restartDesktop();
    await dismissed.locator("#regenerateFollowup").waitFor();
    assert.equal(await dismissed.locator("#useFollowup").isVisible(),false);
    await new Promise(resolve=>setTimeout(resolve,900));
    assert.equal(followupCount(),before);
  }
};
