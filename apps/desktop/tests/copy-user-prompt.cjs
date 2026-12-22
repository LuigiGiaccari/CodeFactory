const assert = require("node:assert/strict");

module.exports = async function verifyCopyPrompt(page,emit,clipboard) {
  const first = "Original question";
  const second = "Follow-up with literal **markup**\r\n" + "  keep indentation\r\n".repeat(45);
  const section = "Attachment: report.txt\nConfidential sample";
  const attachments = {promptLength:second.length,sectionLengths:[section.length],imageNoteLength:0};
  await emit({type:"clear"},{type:"resumed",history:[{role:"user",index:3,text:second+"\n\n"+section,attachments}]},
    {type:"historyPage",prepend:true,entries:[{role:"user",index:1,text:first+"\n\nNotes sent by other conversations: fixture",promptLength:first.length}]});
  for (const [index,text] of [[3,second],[1,first]]) {
    const turn = page.locator('#chat [data-message-index="'+index+'"]');
    const disclosure=turn.locator(".prompt-disclosure");
    if (index===3) {
      assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
      assert.ok(await turn.locator(".prompt-tail").isHidden());
      await disclosure.press("Enter");
      assert.ok(await turn.locator(".prompt-tail").isVisible());
      await disclosure.press("Space");
      assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
    } else assert.equal(await disclosure.count(),0);
    const copy = turn.getByRole("button",{name:"Copy prompt",exact:true});
    await copy.focus();
    await copy.press("Enter");
    await turn.locator(".prompt-actions").getByText("Copied",{exact:true}).waitFor();
    assert.equal(await clipboard(),text);
  }
};
