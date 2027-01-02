const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {longModel}=require("../../../tests/model-picker-fixture.cjs");

module.exports=async function verifyComposer(app,page,workspace,requests) {
  assert.ok(await page.locator("#sideAttentionReview").isHidden(),"Empty Chats hides conversation activity");
  assert.ok(await page.locator("#workspaceProjectTools").getByRole("button",{name:"New project",exact:true}).isVisible(),
    "New project is reachable beside the Projects heading");
  const prompt=page.locator("#prompt"),expand=page.locator("#expandPrompt"),model=page.locator("#models");
  const starters=page.locator("#starterActions");
  await starters.waitFor();
  assert.ok(await starters.evaluate(node=>node.getBoundingClientRect().top>=document.getElementById("composer").getBoundingClientRect().bottom));
  assert.equal(await page.locator("#starterHeading > strong").textContent(),"What should we work on?");
  assert.equal(await page.locator("#starter > #suggestionRow").count(),1);
  assert.equal(await starters.locator("button svg[aria-hidden=true]").count(),4);
  assert.ok(await starters.locator("button").evaluateAll(buttons=>buttons.every(button=>
    Math.abs(button.offsetWidth-buttons[0].offsetWidth)<=1 && button.offsetTop===buttons[0].offsetTop &&
    button.offsetHeight===buttons[0].offsetHeight && button.offsetHeight>=32 &&
    getComputedStyle(button).borderTopStyle==="solid" && getComputedStyle(button).whiteSpace==="nowrap")));
  assert.ok(await starters.evaluate(node=>{
    const composer=document.getElementById("composer").getBoundingClientRect();
    return Math.abs(node.firstElementChild.getBoundingClientRect().left-composer.left)<1 &&
      Math.abs(node.lastElementChild.getBoundingClientRect().right-composer.right)<1;
  }),"The four actions span the editable draft");
  const countBefore=requests.length;
  for (const title of ["Explain project","Review changes","Draft a test request"]) {
    const button=starters.getByRole("button",{name:title,exact:true});
    const message=await button.getAttribute("data-starter");
    await button.click();
    assert.equal(await prompt.inputValue(),message);
    assert.ok(await prompt.evaluate(node=>document.activeElement===node && node.selectionStart===node.value.length));
    assert.ok(await starters.isHidden());
    await prompt.fill("");
  }
  assert.equal(requests.length,countBefore,"Starter buttons fill a draft without sending");
  await require("./folded-paste-and-model-filters.cjs")(page);
  const original=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getContentSize());
  const resize=async size=>{
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),size);
    await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,size);
  };
  const screenshot=async name=>{
    const dir=process.env.CODEFACTORY_QA_SCREENSHOT_DIR;
    if (dir) {
      await fs.mkdir(dir,{recursive:true});
      await page.screenshot({path:path.join(dir,name+".png")});
    }
  };
  const choose=async id=>page.locator('[data-model="'+id+'"] .model-choice').click();
  const sample=[
    "Review the changes to the conversation search.",
    "",
    "Check how a returning user can find an unfinished draft.",
    "Compare the results when the draft contains a filename and when it contains a sentence.",
    "",
    "Keep the original conversation and its attachments available.",
    "Include a short verification checklist for the desktop app.",
  ].join("\n");
  const file=path.join(workspace,"search-notes.txt");
  await fs.writeFile(file,"Keep the original conversation and its attachments available.");
  await page.locator("#attachToggle").click();
  await app.evaluate(({dialog},file)=>{
    const original=dialog.showOpenDialog;
    dialog.showOpenDialog=async()=>{dialog.showOpenDialog=original;return {canceled:false,filePaths:[file]};};
  },file);
  await page.locator("#attach").click();
  const attachment=page.getByRole("button",{name:"Preview search-notes.txt",exact:true});
  await attachment.waitFor();
  const requestCount=requests.length;
  try {
    await prompt.fill(sample);
    await model.filter({hasText:"Auto · sample"}).waitFor();
    for (const width of [580,600]) {
      await resize([width,620]);
      assert.ok(await model.evaluate(button=>{
        const label=button.querySelector("#modelLabel"), arrow=button.querySelector(".disclosure-arrow");
        return label.clientWidth>0 && label.scrollWidth<=label.clientWidth+1 &&
          arrow.getBoundingClientRect().left-label.getBoundingClientRect().right>=4;
      }),"The automatic model name stays readable at "+width);
    }
    await resize([460,480]);
    const text="/model sample review "+"word ".repeat(35);
    await prompt.fill(text);
    await model.filter({hasText:"Draft · sample"}).waitFor();
    const layout=()=>page.evaluate(()=>["#prompt","#models","#send"].map(id=>{
      const {x,y,width,height}=document.querySelector(id).getBoundingClientRect();
      return [x,y,width,height];
    }));
    const initial=await layout();
    const longDraft="/model "+longModel+" review "+"word ".repeat(20);
    await prompt.fill(longDraft);
    await prompt.evaluate(el=>el.setSelectionRange(el.value.length-6,el.value.length,"backward"));
    assert.deepEqual(await layout(),initial,"Starting another estimate displaced the composer");
    await model.filter({hasText:longModel}).waitFor();
    assert.equal(await model.getAttribute("aria-busy"),"false");
    assert.equal(await model.evaluate(el=>getComputedStyle(el,"::before").content.includes("Draft model")),true);
    assert.deepEqual(await layout(),initial,"A long routed model changed the composer geometry");
    assert.deepEqual(await prompt.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection,el===document.activeElement]),
      [longDraft,longDraft.length-6,longDraft.length,"backward",true]);
    assert.equal(await page.locator("#models").evaluate(el=>el.value),"");
    await prompt.fill("  /model quick-edit review the draft");
    await model.click();
    await page.getByRole("button",{name:"Edit model in prompt"}).click();
    await page.waitForFunction(()=>{
      const el=document.querySelector("#prompt");
      return document.activeElement===el && el.value.slice(el.selectionStart,el.selectionEnd)==="quick-edit";
    });
    await prompt.fill(sample);
    await model.filter({hasText:"Auto · sample"}).waitFor();
    await resize([1180,720]);
    await model.click();
    const expectedRow = page.locator('#modelList [data-expected="true"]');
    assert.equal(await expectedRow.getAttribute("data-model"),"sample");
    assert.equal(await expectedRow.locator(".model-choice").getAttribute("aria-pressed"),"false");
    assert.ok(await expectedRow.locator(".model-expected").isVisible());
    assert.equal(await expectedRow.locator(".model-expected").innerText(),"Likely model");
    assert.ok(await page.locator("#expectedModel").isHidden());
    assert.equal(await page.locator("#modelAutomatic").getAttribute("aria-pressed"),"true");
    await choose("quick-edit");
    await page.waitForFunction(()=>document.querySelector("#models").title==="Expected model · Quick edit");
    assert.equal(await prompt.inputValue(),sample);
    await model.click();
    assert.equal(await expectedRow.count(),0);
    await choose("unpriced");
    const overBudgetDraft = "Review the draft. ".repeat(4000);
    await prompt.fill(overBudgetDraft);
    await model.filter({hasText:"Model context exceeded"}).waitFor();
    await page.locator("#sendLabel").filter({hasText:"Resolve limit"}).waitFor();
    await prompt.press("Control+Enter");
    await page.locator("#insightsDialog[open] #draftReduction").waitFor();
    assert.equal(await prompt.inputValue(),overBudgetDraft);
    await page.locator("#closeInsights").click();
    const usage = page.getByRole("button",{name:"Next request · Over context limit. View conversation usage"});
    await usage.press("Enter");
    await page.locator("#insightsDialog[open] #insightContext").filter({hasText:/~[\d,]+ \/ [\d,]+ tokens/}).waitFor();
    assert.match(await page.locator("#usageContextShare").innerText(),/% · Over context limit/);
    assert.equal(await page.locator("#usageContextMeter").evaluate(el=>el.value),1);
    assert.ok(await page.locator("#conversationSpending #usageEditThreshold").isVisible());
    assert.match(await page.locator("#conversationOverview").innerText(),/tokens across 0 calls/);
    assert.ok(await page.locator("#conversationOverview #copySummary").isVisible());
    const meterTops = () => page.locator("#usageMeters dl").evaluateAll(items=>items.map(item=>item.getBoundingClientRect().top));
    const wide = await meterTops();
    assert.equal(wide[0],wide[1]);
    await resize([460,480]);
    const narrow = await meterTops();
    assert.ok(narrow[0]<narrow[1]);
    const summary=page.locator("#summaryToggle");
    assert.ok(await page.locator("#copySummary").isHidden());
    await summary.press("Enter");
    await page.locator("#summaryMenu #copySummary").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await summary.isVisible() && await page.locator("#copySummary").isHidden());
    await resize([1180,720]);
    await page.locator("#conversationOverview > .usage-exports #copySummary").waitFor();
    await page.locator("#closeInsights").click();
    assert.ok(await usage.evaluate(button=>button===document.activeElement));
    await model.click();
    await page.getByRole("button",{name:"Show models that fit"}).click();
    const fit = page.getByRole("button",{name:"Fits this draft",exact:true});
    assert.equal(await fit.getAttribute("aria-pressed"),"true");
    assert.ok(await page.locator("#modelRouteAction").isHidden());
    assert.match(await page.locator("#expectedModel").textContent(),/usable input/);
    const choices = page.locator("#modelList .model-row");
    assert.deepEqual(await choices.evaluateAll(rows=>rows.map(row=>row.dataset.model)),["quick-edit"]);
    const capacity = await page.evaluate(()=>new Intl.NumberFormat().format(28672));
    assert.equal(await choices.locator(".model-limit").textContent(),capacity+" tokens");
    assert.equal((await choices.locator(".model-unit").boundingBox()).width,1);
    assert.equal(await choices.locator(".model-fit").count(),0);
    assert.match(await choices.locator(".model-room").textContent(),/left$/);
    assert.deepEqual(await page.locator("#modelColumns > span").allTextContents(),["Model","Price","Usable context tokens"]);
    assert.equal(await page.locator("#modelColumns .model-context-unit").innerText(),"tokens");
    assert.match(await page.locator("#modelKeys").textContent(),/Tab to a model for limits/);
    await page.locator("#modelLimitHeading").click();
    await page.locator(".model-results #modelCollapse").waitFor();
    const sampleInput=page.locator("#sampleInput");
    assert.ok(await sampleInput.isHidden());
    await page.locator("#modelSampleHeading").click();
    assert.equal(await sampleInput.inputValue(),"");
    assert.match(await sampleInput.getAttribute("placeholder"),/^e\.g\./);
    await sampleInput.fill("0");
    assert.match(await page.locator("#sampleStatus").innerText(),/Enter the sample reply length/);
    const sampleHeading=page.locator("#modelSampleHeading");
    assert.equal(await sampleHeading.innerText(),"Sample cost");
    await sampleHeading.click();
    await sampleHeading.filter({hasText:"Sample cost · Incomplete"}).waitFor();
    await sampleHeading.click();
    await page.locator("#sampleOutput").fill("1300");
    await sampleHeading.click();
    await sampleHeading.filter({hasText:"Sample cost · 0 in · "+(1300).toLocaleString()+" out"}).waitFor();
    await page.locator(".model-calculator #resetSample").click();
    assert.equal(await sampleInput.inputValue(),"");
    await sampleHeading.click();
    await sampleInput.fill("");
    await page.locator("#modelSampleHeading").click();
    await page.locator("#modelLimitHeading").click();
    const choice = choices.locator(".model-choice");
    const capacityDescription=await choice.getAttribute("aria-description");
    assert.match(capacityDescription,/^quick-edit · Total context .+ · Reply reserve .+ · Usable input /);
    assert.ok(capacityDescription.endsWith(capacity));
    assert.equal(await choice.getAttribute("title"),capacityDescription);
    assert.ok(await choices.locator(".model-id").isHidden());
    const beforeFocus=await choice.boundingBox();
    const clickY=beforeFocus.y+beforeFocus.height/2;
    await choice.focus();
    const capacityDetail=page.locator("#modelCapacityDetail");
    const expectedDetail="Quick edit · "+capacityDescription.slice("quick-edit · ".length);
    assert.equal(await capacityDetail.textContent(),expectedDetail);
    const focused=await choice.boundingBox();
    assert.ok(focused.y<=clickY && focused.y+focused.height>=clickY,"focusing a model kept it under the pointer");
    assert.equal(await choices.locator(".model-id").innerText(),"quick-edit");
    assert.ok(await choices.locator(".model-id").isVisible());
    await page.locator("#modelSearch").focus();
    assert.equal(await capacityDetail.textContent(),expectedDetail,"The capacity stays attributed after focus leaves the model");
    await choice.focus();
    assert.match(await page.locator("#modelDraftEstimate").innerText(),/Draft · ~.+ tokens/);
    await page.getByRole("button",{name:"Clear filters",exact:true}).click();
    await page.locator('[data-model="sample"] .model-limit').filter({hasText:"Limit unknown"}).waitFor();
    assert.ok(await page.locator("#modelDraftEstimate").evaluate(node=>node.getBoundingClientRect().bottom<=document.querySelector("#modelColumns").getBoundingClientRect().top));
    await page.locator('[data-model="unpriced"] .model-fit').filter({hasText:"Draft too large"}).waitFor();
    const priced = page.locator('[data-model="sample"] .model-choice');
    const free=page.locator('[data-model="quick-edit"]');
    assert.equal(await free.locator(".model-free").textContent(),"Free");
    assert.deepEqual(await free.locator(".model-price[data-tier=free] .model-rate span").allTextContents(),["0","0"],
      "Confirmed free rates line up with the In and Out headings");
    assert.equal(await priced.locator(".model-price").getAttribute("title"),"USD 1 / 2 input / output per million tokens");
    assert.match(await priced.locator(".model-draft-cost").textContent(),/USD .+ input/);
    const replyEstimate=page.locator("#replyEstimate");
    await replyEstimate.fill("1000");
    assert.match(await priced.locator(".model-total-cost").innerText(),/USD 0[.,]002 output .* total/);
    assert.match(await page.locator('[data-model="unpriced"] .model-total-cost').innerText(),/unknown/);
    await replyEstimate.fill("");
    assert.equal(await priced.locator(".model-total-cost").count(),0);
    for (const size of [[460,480],[1180,720]]) {
      await resize(size);
      assert.ok(await page.locator("#modelDialog").evaluate(dialog=>
        dialog.scrollHeight===dialog.clientHeight && dialog.querySelector(".model-footer").getBoundingClientRect().bottom<=dialog.getBoundingClientRect().bottom),
      "Only the model list scrolls, keeping the footer visible");
      const edges = await page.locator("#modelColumns > span").evaluateAll(cells=>cells.slice(1).map(cell=>cell.getBoundingClientRect().right));
      const rateEdges = cells=>cells.map(cell=>cell.getBoundingClientRect().right);
      const header = await page.locator("#modelColumns .model-rate span").evaluateAll(rateEdges);
      const rates = await priced.locator(".model-rate span").evaluateAll(rateEdges);
      assert.equal(rates.length,2);
      rates.forEach((value,i)=>assert.ok(Math.abs(value-header[i])<=1,"Input and output rates align independently"));
      const positions = await choices.evaluateAll(rows=>rows.map(row=>
        [".model-price",".model-capacity"].map(selector=>row.querySelector(selector).getBoundingClientRect().right)));
      for (const columns of positions) columns.forEach((value,i)=>assert.ok(Math.abs(value-edges[i])<=1,"Model columns must align with their headings"));
      if (size[0] < 520) {
        assert.deepEqual(await page.locator("#modelColumns .model-rate span:visible").allTextContents(),["In","Out"]);
        assert.equal(await page.locator("#modelColumns .model-prices .model-rate-caption").innerText(),"USD per 1M tokens");
        assert.ok(await choices.evaluateAll(rows=>rows.every(row=>{
          const columns=Array.from(row.querySelector(".model-choice").children,cell=>cell.getBoundingClientRect());
          return columns.every((cell,i)=>!i || columns[i-1].right<=cell.left) &&
            Math.max(...columns.map(c=>c.top)) < Math.min(...columns.map(c=>c.bottom));
        })),"Model, price and capacity share a row without overlapping");
        const first=choices.first();
        await page.locator("#modelSearch").focus();
        assert.ok(await first.locator(".model-description").isHidden());
        assert.ok((await priced.locator(".model-rate").boundingBox()).width>40,"Rates are legible before focusing a model");
        assert.deepEqual(await priced.locator(".model-rate span").allTextContents(),["1","2"]);
        assert.equal(await priced.locator(".model-rate-units").textContent(),"USD 1 in · 2 out / 1M tokens");
        await priced.focus();
        assert.equal((await priced.locator(".model-rate-units").boundingBox()).width,1,"Rate units remain accessible but appear only in the heading");
        assert.ok(await page.locator('[data-model="sample"] .model-star').isVisible());
        await first.locator(".model-choice").focus();
        assert.ok(await first.locator(".model-description").isVisible());
        assert.ok(await choices.evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth+1)));
      }
    }
    await fit.click();
    await choose("quick-edit");
    await page.waitForFunction(()=>document.querySelector("#models").title==="Expected model · Quick edit");
    assert.equal(await prompt.inputValue(),overBudgetDraft);
    assert.ok(await attachment.isVisible());
    await model.click();
    await page.locator("#modelAutomatic").click();
    await prompt.fill("  /model unavailable-id check the search");
    await model.filter({hasText:"Model estimate unavailable"}).waitFor();
    await model.click();
    await page.getByRole("button",{name:"Edit model in prompt"}).click();
    assert.equal(await prompt.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),"unavailable-id");
    await page.keyboard.insertText("quick-edit");
    assert.equal(await prompt.inputValue(),"  /model quick-edit check the search");
    await page.waitForFunction(()=>document.querySelector("#models").title==="Expected model · Quick edit");
    await model.click();
    await page.getByRole("button",{name:"Edit model in prompt"}).click();
    assert.equal(await prompt.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),"quick-edit");
    const ports="port PORT transport port report";
    await prompt.fill(ports);
    await prompt.evaluate(el=>el.setSelectionRange(0,4));
    await prompt.press("Control+h");
    assert.equal(await page.locator("#promptQuery").inputValue(),"port");
    const queryBox=await page.locator("#promptQuery").boundingBox(), replacementBox=await page.locator("#promptReplacement").boundingBox();
    assert.ok(Math.abs((await page.locator("#promptFind").boundingBox()).x-(await page.locator("#composer").boundingBox()).x)<1,
      "Draft search and the composer share their leading edge");
    assert.ok(Math.abs(queryBox.x-replacementBox.x)<1 && Math.abs(queryBox.width-replacementBox.width)<1);
    assert.equal(await page.locator("#promptReplaceToggle").getAttribute("aria-expanded"),"true");
    await page.locator("#promptWord").check();
    await page.locator("#promptCase").check();
    await page.locator("#promptReplacement").fill("port");
    assert.equal(await page.locator("#promptReplaceAll").innerText(),"No changes");
    assert.ok(await page.locator("#promptReplaceAll").isDisabled());
    await page.locator("#promptReplacement").fill("");
    assert.ok(await page.locator("#promptReplaceAll").isDisabled());
    assert.ok(await page.locator("#promptReplace").isDisabled());
    await page.locator("#promptDelete").check();
    await page.locator("#promptQuery").fill("absent");
    assert.equal(await page.locator("#promptPreview").textContent(),"Preview 0 deletions");
    assert.ok(await page.locator("#promptPreview").isDisabled());
    await page.locator("#promptQuery").fill("report");
    assert.equal(await page.locator("#promptPreview").textContent(),"Preview 1 deletion");
    await page.locator("#promptQuery").fill("port");
    assert.equal(await page.locator("#promptReplace").textContent(),"Delete one");
    assert.equal(await page.locator("#promptPreview").textContent(),"Preview 2 deletions");
    assert.equal(await page.locator("#promptReplaceAll").textContent(),"Delete all (2)");
    await page.locator("#promptPreview").click();
    assert.ok(await page.locator("#promptReplaceAll").isVisible());
    assert.equal(await prompt.inputValue(),ports);
    await page.locator("#promptPreview").click();
    await page.locator("#promptReplacement").fill("socket");
    assert.equal(await page.locator("#promptPreview").textContent(),"Preview");
    assert.equal(await page.locator("#promptReplace").textContent(),"Replace match");
    await page.locator("#promptPreview").click();
    assert.equal(await page.locator("#promptChanges input").count(),2);
    await page.locator("#promptChanges input").first().uncheck();
    await page.locator("#promptCase").uncheck();
    await page.locator("#promptCase").check();
    await page.locator("#promptSkipped").click();
    assert.equal(await page.locator("#promptChanges input").count(),1);
    assert.ok(!await page.locator("#promptChanges input").first().isChecked());
    await page.locator("#promptSelected").click();
    assert.equal(await page.locator("#promptChanges input").count(),1);
    assert.ok(await page.locator("#promptChanges input").first().isChecked());
    await page.locator("#promptSelected").click();
    await page.locator("#promptReplaceAll").click();
    assert.equal(await prompt.inputValue(),"port PORT transport socket report");
    assert.match(await page.locator("#promptReplaceStatus").innerText(),/1 occurrence.*1 skipped/);
    await page.locator("#promptUndoReplace").click();
    assert.ok(!await page.locator("#promptChanges input").first().isChecked());
    await page.keyboard.press("Escape");
    assert.equal(await expand.getAttribute("aria-expanded"),"false");
    assert.deepEqual(await prompt.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[ports,0,4]);
    await prompt.press("Control+h");
    await page.locator("#promptSelection").check();
    await page.locator("#promptReplacement").fill("socket");
    await page.locator("#promptReplaceAll").click();
    assert.equal(await prompt.inputValue(),"socket PORT transport port report");
    await page.locator("#promptUndoReplace").click();
    await page.keyboard.press("Escape");
    assert.deepEqual(await prompt.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[ports,0,4]);
    await prompt.fill("port port port");
    await prompt.press("Control+h");
    await page.locator("#promptQuery").fill("port");
    await page.locator("#promptReplacement").fill("socket");
    if (await page.locator("#promptChanges").isHidden()) await page.locator("#promptPreview").click();
    const changes=page.locator("#promptChanges input");
    await changes.nth(1).uncheck();
    await page.locator("#promptReplace").click();
    assert.equal(await prompt.inputValue(),"socket port port");
    assert.equal(await page.locator("#promptMatchCount").innerText(),"2 of 2");
    assert.ok(!await changes.first().isChecked());
    await page.locator("#promptUndoReplace").click();
    assert.ok(!await changes.nth(1).isChecked());
    await page.keyboard.press("Escape");
    await prompt.fill(sample);
    for (const [width,height] of [[1180,720],[460,480]]) {
      await resize([width,height]);
      await model.filter({hasText:"Auto · sample"}).waitFor();
      const docked=await prompt.boundingBox();
      const selection=[7,32,"backward"];
      await prompt.evaluate((el,selection)=>{el.focus();el.setSelectionRange(...selection);},selection);
      if (width>500) await screenshot("composer-docked");
      await prompt.press("Control+Shift+Enter");
      assert.equal(await expand.getAttribute("aria-expanded"),"true");
      const expanded=await prompt.boundingBox(),send=await page.locator("#send").boundingBox();
      const collapse=await expand.boundingBox();
      assert.ok(expanded.x+expanded.width<=collapse.x && expanded.y<collapse.y+collapse.height,
        "Expanded text starts alongside Collapse in its own column");
      await screenshot(width>500 ? "composer-expanded" : "composer-expanded-narrow");
      assert.ok(expanded.height>docked.height*1.6,"Expanded editor at "+width+" × "+height+" grew from "+docked.height+" to "+expanded.height);
      assert.ok(send.x>=0 && send.x+send.width<=width && send.y+send.height<=height);
      assert.ok(await attachment.isVisible());
      const query=page.locator("#promptQuery"), match=page.locator("#promptMatchCount");
      await prompt.press("Control+f");
      assert.equal(await query.inputValue(),sample.slice(selection[0],selection[1]));
      assert.ok(await query.isVisible());
      assert.ok(await page.locator("#transcriptFind").isHidden());
      await query.fill("DRAFT");
      assert.equal(await match.innerText(),"1 of 2");
      await query.press("Shift+Enter");
      assert.equal(await match.innerText(),"2 of 2");
      assert.equal(await page.locator("#promptFindHighlight mark").innerText(),"draft");
      const other=page.locator("#promptFindHighlight > span");
      assert.equal(await other.count(),1);
      assert.equal(await other.evaluate(node=>getComputedStyle(node).textDecorationLine),"underline");
      assert.equal(await page.locator("#promptFindHighlight").textContent(),sample+"\n");
      await page.locator("#promptNext").click();
      assert.equal(await match.innerText(),"1 of 2");
      await page.keyboard.press("Escape");
      assert.equal(await expand.getAttribute("aria-expanded"),"true");
      assert.deepEqual(await prompt.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection,
        el===document.activeElement]),[...selection,true]);
      await prompt.press("Control+f");
      await query.fill("draft");
      await query.press("Enter");
      await page.locator("#promptEditMatch").click();
      assert.equal(await prompt.evaluate(el=>el.selectionStart),sample.lastIndexOf("draft"));
      assert.equal(await prompt.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),"draft");
      await prompt.press("Control+h");
      const replacement=page.locator("#promptReplacement"), replaceAll=page.locator("#promptReplaceAll");
      assert.equal(await query.inputValue(),"draft");
      await replacement.fill("$1 text");
      await replacement.press("Enter");
      assert.equal(await prompt.inputValue(),sample.replace("draft","$1 text"));
      assert.equal(await match.innerText(),"1 of 1");
      await page.locator("#promptUndoReplace").click();
      assert.equal(await prompt.inputValue(),sample);
      if (width===460) {
        assert.ok(await replaceAll.isHidden(),"Compact mode groups bulk actions inside Preview");
        const preview=await page.locator("#promptPreview").boundingBox();
        const single=await page.locator("#promptReplace").boundingBox();
        const field=await replacement.boundingBox();
        assert.ok(preview.y>=field.y+field.height && Math.abs(preview.y-single.y)<1,
          "The compact action pair stays below the replacement field");
        await page.locator("#promptPreview").click();
        assert.equal(await page.locator("#promptChanges input").count(),2);
      }
      assert.ok(await replaceAll.isVisible());
      assert.equal(await replaceAll.innerText(),"Replace all (2)");
      await replaceAll.click();
      assert.equal(await prompt.inputValue(),sample.replaceAll("draft","$1 text"));
      assert.equal(await match.innerText(),"No matches");
      await page.keyboard.press("Control+z");
      assert.equal(await prompt.inputValue(),sample);
      await page.keyboard.press("Escape");
      assert.equal(await query.isVisible(),false);
      await prompt.evaluate((el,selection)=>el.setSelectionRange(...selection),selection);
      await page.locator("#writingTools").click();
      await page.getByLabel("Response detail").selectOption("detailed");
      await page.locator("#writingTools").press("Escape");
      assert.equal(await page.locator("#writingMenu").isVisible(),false);
      assert.equal(await expand.getAttribute("aria-expanded"),"true");
      await prompt.press("Escape");
      assert.equal(await expand.getAttribute("aria-expanded"),"false");
      assert.deepEqual(await prompt.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection,
        el===document.activeElement]),[sample,...selection,true]);
      assert.ok(await attachment.isVisible());
    }
    assert.equal(requests.length,requestCount,"Draft estimates, model choices and editor controls must be local");
    await page.locator("#writingTools").click();
    await page.getByLabel("Response detail").selectOption("default");
    await page.locator("#writingMenu").getByRole("button",{name:"Usage",exact:true}).click();
    await page.locator("#insightsDialog[open]").waitFor();
    await page.locator("#closeInsights").click();
    console.log("Expanded and collapsed the same prompt with its selection and attachment at two sizes; local model previews, override, unavailable and over-budget states passed.");
  } finally {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),original);
  }
  // Only reset the draft for the next scenario after success. On failure a
  // modal may still be open, and clicking behind it hides the original error.
  await prompt.fill("");
  await page.getByRole("button",{name:"Remove search-notes.txt",exact:true}).click();
};
