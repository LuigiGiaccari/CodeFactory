const assert = require("node:assert/strict");

const prompt = "Check the two invoice fixtures independently.";
const questions = ["Verify the invoice date.", "Verify the invoice amount."];
const answers = ["The invoice date matches.", "The invoice amount matches."];
const done = "Both invoice checks passed.";

function completion(message) {
  return {choices:[{message:{role:"assistant",...message},finish_reason:message.tool_calls ? "tool_calls" : "stop"}],
    usage:{prompt_tokens:4,completion_tokens:2}};
}

module.exports = function subagentFixture() {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  return {
    async reply({messages}) {
      const task = messages.findLast(message => message.role === "user")?.content;
      if (task === prompt) {
        if (messages.at(-1).role === "tool") return completion({content:done});
        return completion({content:null,tool_calls:[{id:"invoice-checks",type:"function",
          function:{name:"investigate",arguments:JSON.stringify({questions})}}]});
      }
      const index = questions.indexOf(task);
      if (index >= 0) {
        await pending;
        return completion({content:answers[index]});
      }
    },

    async verify(page, {send, waitIdle, model}) {
      await page.locator("#new").click();
      await page.waitForFunction(() => !document.querySelector("#sessions").value);
      const tree = page.locator(".subagent-tree");
      const count = page.locator("#subagentCount");
      try {
        await send(page,prompt);
        await count.filter({hasText:"2 sub-agents running"}).click();
        for (const question of questions) {
          const summary = tree.locator("details.subagent > summary").filter({hasText:question});
          await summary.filter({hasText:model}).waitFor();
        }
      } finally { release(); }
      await page.locator("#chat").getByText(done,{exact:true}).waitFor();
      await waitIdle(page);
      await count.waitFor({state:"hidden"});
      const owner = await page.locator("#sessions").inputValue();
      await page.locator("#new").click();
      await page.waitForFunction(() => !document.querySelector("#sessions").value);
      assert.equal(await tree.count(),0);
      await page.locator("#sessions").selectOption(owner,{force:true});
      for (const [index,question] of questions.entries()) {
        const child = tree.locator("details.subagent").filter({has:page.locator("summary",{hasText:question})});
        const summary = child.locator(":scope > summary");
        await summary.waitFor();
        if (await child.getAttribute("open") === null) await summary.press("Enter");
        await child.getByText(answers[index],{exact:true}).waitFor();
        assert.ok(!(await child.innerText()).includes(answers[1-index]));
      }
    },
  };
};
