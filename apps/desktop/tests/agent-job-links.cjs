const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

const prompt="Run both fixture invoice checks in the background.", done="Both invoice checks were started.";
function tools(calls) {
  return {role:"assistant",content:null,tool_calls:calls.map(([id,name,args])=>({
    id,type:"function",function:{name,arguments:JSON.stringify(args)}
  }))};
}
exports.reply=({messages})=>{
  if (messages.findLast(message=>message.role==="user")?.content!==prompt) return;
  const last=messages.at(-1);
  let message;
  if (last.role==="user") message=tools(["first","second"].map(label=>[label,"start_job",{
    command:"node",args:["job-links.cjs",label,"long-argument-".repeat(18)]
  }]));
  else if (last.tool_call_id==="second")
    message=tools([["wait","job_output",{id:JSON.parse(messages.find(item=>item.tool_call_id==="first").content).id,waitSeconds:60}]]);
  else message={role:"assistant",content:done};
  return {choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}],usage:{prompt_tokens:12,completion_tokens:6}};
};
exports.verify=async ({app,page,workspace,openReview,send,waitIdle})=>{
  const file=path.join(workspace,"job-links.cjs"), release=path.join(workspace,"finish-job-links");
  await fs.writeFile(file,[
    "const fs=require('node:fs'), name=process.argv[2];",
    // Both checks print the same report. The second continues past the
    // diagnostic so switching jobs must discard the first job's highlight.
    "console.log('Checking invoice group first');",
    "const timer=setInterval(()=>{if(fs.existsSync('finish-job-links')){",
    "  clearInterval(timer);",
    "  console.log('Checking expected subtotal\\nexpected subtotal\\nFinished first');",
    "  if(name==='first') process.exitCode=3;",
    "  else console.log('Checking invoice group second\\nFinished second');",
    "}},100);",
    "setTimeout(()=>process.exit(2),65000).unref();",
  ].join("\n"));
  try {
    await page.locator("#new").click();
    await page.waitForFunction(()=>!document.getElementById("sessions").value);
    const approve=async review=>review.getByRole("button",{name:"Run once"}).click();
    const firstApproval=await openReview(app,()=>send(page,prompt));
    const secondApproval=await openReview(app,()=>approve(firstApproval));
    await approve(secondApproval);
    const card=name=>page.locator(".turn-job").filter({hasText:"job-links.cjs "+name});
    const first=card("first"), second=card("second"), panel=page.locator("#jobMonitorPanel");
    await second.getByText("Running",{exact:true}).waitFor();
    await page.locator("#turnActivity[data-elapsed]").filter({hasText:"Checking background job output"}).waitFor();
    await page.locator("#turnJobsHint").filter({hasText:"2 jobs running"}).waitFor();
    const disclosure=first.getByRole("button",{name:"Background job command"});
    const command=first.locator("code");
    const compact=await first.boundingBox();
    assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
    const toggle=page.locator("#jobMonitorToggle");
    assert.equal(await toggle.getAttribute("aria-label"),"Background jobs · 2 running");
    assert.ok((await first.locator(".turn-job-preview").innerText()).endsWith("…first …"));
    assert.ok((await second.locator(".turn-job-preview").innerText()).includes("second"));
    assert.ok(await command.isHidden());
    assert.ok(compact.height<50);
    await disclosure.press("Enter");
    assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
    assert.equal(await second.locator(".turn-job-toggle").getAttribute("aria-expanded"),"false");
    assert.ok((await first.boundingBox()).height>compact.height);
    assert.equal(await command.innerText(),"node job-links.cjs first "+"long-argument-".repeat(18));
    assert.equal(await command.locator("span").nth(1).textContent(),"job-links.cjs",
      "Keep a hyphenated target intact while displaying a long command");
    assert.ok(await first.locator(".turn-job-preview").isVisible());
    assert.equal(await require("./capture-copy.cjs")(app,async()=>{
      await first.getByRole("button",{name:"Copy command"}).click();
      await first.getByText("Copied",{exact:true}).waitFor();
    }),await command.innerText());
    assert.ok(await command.evaluate(el=>el.scrollWidth<=el.clientWidth && getComputedStyle(el).userSelect==="text"));
    await disclosure.press("Space");
    assert.equal((await first.boundingBox()).height,compact.height);
    const stopTurn=page.getByRole("button",{name:"Stop turn",exact:true});
    const stopHelp=page.getByRole("tooltip").filter({hasText:"Background jobs will keep running."});
    await stopTurn.hover();
    await stopHelp.waitFor();
    await page.keyboard.press("Escape");
    await stopHelp.waitFor({state:"hidden"});
    await stopTurn.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await stopHelp.waitFor();
    assert.ok(await stopTurn.evaluate(button=>button===document.activeElement));
    await page.keyboard.press("Escape");
    const firstId=await first.getAttribute("data-job");
    await first.getByRole("button",{name:"Open output"}).press("Enter");
    await panel.locator("#jobMonitorOutput").filter({hasText:"Checking invoice group first"}).waitFor();
    assert.equal(await panel.locator("#jobMonitorSelect").inputValue(),firstId);
    await panel.locator("#jobMonitorTiming").filter({hasText:/elapsed · Last output \d+s ago/}).waitFor();
    await fs.writeFile(release,"finish");
    await page.getByText(done,{exact:true}).waitFor();
    await first.getByText("Failed · exit 3",{exact:true}).waitFor();
    await second.getByText("Passed",{exact:true}).waitFor();
    await waitIdle(page);
    await page.locator("#turnJobsHint").waitFor({state:"hidden"});
    assert.equal(await page.locator("#turnActivity").getAttribute("data-elapsed"),null);
    const owner=await page.locator("#sessions").inputValue();
    await page.locator("#new").click();
    await panel.waitFor({state:"hidden"});
    assert.equal(await page.locator(".turn-job").count(),0);
    await page.locator('[data-session-id="'+owner+'"]').click();
    await second.getByText("Passed",{exact:true}).waitFor();
    assert.equal(await toggle.getAttribute("data-state"),"failed");
    assert.equal(await toggle.getAttribute("aria-label"),"Background jobs · 1 failed · 1 passed");
    const size=await app.evaluate(({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0], before=win.getContentSize();
      win.setContentSize(500,540);
      return before;
    });
    try {
      await page.waitForFunction(()=>innerWidth===500 && innerHeight===540);
      assert.equal(await toggle.innerText(),"2 jobs · 1 failed");
      assert.ok(await toggle.evaluate(el=>!el.closest("[inert]")),"A focused chat must not leave the jobs button behind the narrow search drawer");
      assert.ok((await page.locator("body > header").boundingBox()).height<80);
      await toggle.press("Enter");
      await panel.locator("#jobMonitorOutput").filter({hasText:"Finished first"}).waitFor();
      assert.equal(await panel.locator("#jobMonitorSelect").inputValue(),firstId);
      assert.match(await panel.locator("#jobMonitorSelect option:checked").textContent(),/…first …/);
      assert.ok(await panel.locator("#jobMonitorCommand").isHidden());
      const bounds=await panel.boundingBox(), out=await panel.locator("#jobMonitorOutput").boundingBox();
      assert.ok(out.y+35<=bounds.y+bounds.height,"At least two output lines fit on open");
      const output=panel.locator("#jobMonitorOutput");
      const diagnostic=output.locator("mark");
      assert.equal(await diagnostic.textContent(),"expected subtotal");
      assert.ok(await diagnostic.evaluate(mark=>mark.previousSibling.textContent.endsWith("Checking expected subtotal\n")));
      await panel.locator("#jobMonitorSelect").selectOption(await second.getAttribute("data-job"));
      await output.filter({hasText:"Finished second"}).waitFor();
      assert.equal(await diagnostic.count(),0);
      await page.locator("#jobMonitorClose").press("Enter");
    } finally {
      await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),size);
    }
    const summary=page.locator(".turn-work").last();
    const folded = summary.locator("xpath=ancestor::details[contains(@class,'activity-timeline') and not(@open)]");
    if (await folded.count()) await folded.locator(":scope > summary").click();
    await summary.locator("summary").click();
    await summary.getByRole("button",{name:"Open output"}).click();
    await panel.locator("#jobMonitorOutput").filter({hasText:"Finished first"}).waitFor();
    assert.equal(await panel.locator("#jobMonitorSelect").inputValue(),firstId);
    await page.locator("#jobMonitorClose").click();
    assert.ok(await summary.getByRole("button",{name:"Open output"}).evaluate(link=>link===document.activeElement));
  } finally {
    await fs.writeFile(release,"finish");
  }
};
