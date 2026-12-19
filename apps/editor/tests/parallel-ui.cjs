const assert = require("node:assert/strict");
const {setTimeout:delay} = require("node:timers/promises");

const first="Hold the build conversation open.";
const second="Check the tests while the build conversation is working.";
const note="The widget suite passed in the other conversation.";
const follow="What happened to the widget suite?";
const completion=content=>({choices:[{message:{role:"assistant",content},finish_reason:"stop"}],usage:{prompt_tokens:4,completion_tokens:2}});

exports.provider=function provider() {
  let release,overlap=false;
  return {
    async reply(body) {
      const last=body.messages.at(-1);
      if (last.role==="tool" && last.tool_call_id==="parallel-search")
        return completion("Test conversation finished.");
      if (last.role!=="user") return;
      if (last.content===first) {
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{release=null;reject(Error("The second conversation never reached the provider."));},25000);
          release=()=>{clearTimeout(timer);release=null;resolve();};
        });
        return completion("Build conversation finished.");
      }
      if (last.content===second) {
        assert.ok(release,"The build request must still be running when the second conversation arrives.");
        overlap=true; release();
        return {choices:[{message:{role:"assistant",tool_calls:[{id:"parallel-search",type:"function",
          function:{name:"search_workspace",arguments:JSON.stringify({query:"tests",mode:"path"})}}]},finish_reason:"tool_calls"}]};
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
  const {recipient,close}=await openSecond();
  const send=async (frame,text)=>{
    await frame.locator("#prompt").fill(text);
    await frame.locator("#send").click();
  };
  const reply=(frame,text)=>frame.waitForFunction(value=>
    !document.querySelector("#send").disabled && document.querySelector("#chat article:last-child span")?.textContent===value,text);
  try {
    await sender.locator("#prompt").fill(first);
    const estimate=sender.locator("#contextEstimate").filter({hasText:/estimated input tokens/i});
    await estimate.waitFor();
    assert.match(await estimate.innerText(),/\d/);
    await sender.locator("#send").click();
    await probe.waitForBuild();
    await sender.locator("#turnActivity").filter({hasText:/generating an answer/i}).waitFor();
    await send(recipient,second);
    await Promise.all([reply(sender,"Build conversation finished."),reply(recipient,"Test conversation finished.")]);
    for (const [frame,count] of [[sender,0],[recipient,1]]) {
      const completed=frame.locator("#turnActivity").filter({hasText:/completed/i});
      await completed.waitFor();
      const summary=await completed.innerText();
      assert.match(summary,/\bsample\b/i);
      assert.match(summary,new RegExp("\\b"+count+" tool calls?\\b","i"));
      assert.match(summary,/first (?:text|token|output)/i);
    }
    const recipientId=await recipient.locator("#sessions").inputValue();
    assert.ok(recipientId && recipientId!==await sender.locator("#sessions").inputValue());
    await sender.locator("#moreActions").click();
    await sender.locator("#mail").click();
    await sender.locator("#recipient").selectOption(recipientId);
    await sender.locator("#mailText").fill(note);
    await sender.locator("#sendMail").click();
    await sender.locator("#mailDialog").getByText("Message sent.",{exact:true}).waitFor();
    await sender.locator("#closeMail").click();
    await recipient.locator("#moreActions").click();
    await recipient.locator("#mail").click();
    await recipient.locator("#inbox").getByText(note,{exact:false}).waitFor();
    await recipient.locator("#closeMail").click();
    await send(recipient,follow);
    await reply(recipient,"Confirmed the widget suite passed.");
  } finally { await close(); }
};
