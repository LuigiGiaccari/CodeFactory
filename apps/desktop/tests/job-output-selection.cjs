const assert = require("node:assert/strict");

// A historical match can cross several text nodes including the search highlight.
exports.selectText = async function selectText(region,text) {
  await region.focus();
  await region.evaluate((element,text)=>{
    const start=element.textContent.indexOf(text);
    if (start<0) throw Error("The requested output is missing.");
    const end=start+text.length, range=document.createRange();
    const nodes=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
    let node, offset=0;
    while ((node=nodes.nextNode())) {
      const next=offset+node.length;
      if (start>=offset && start<next) range.setStart(node,start-offset);
      if (end>offset && end<=next) {range.setEnd(node,end-offset); break;}
      offset=next;
    }
    if (range.toString()!==text) throw Error("Incomplete output selection.");
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  },text);
};

exports.review = async function review(page,command,result,text) {
  const chip=page.locator("#attachment .attachment-chip").filter({hasText:"Job output"});
  await chip.locator(".attachment-open").click();
  const expected=command+" · "+result+"\n\n"+text;
  await page.waitForFunction(value=>document.getElementById("attachmentText").textContent===value,expected);
  assert.equal(await page.locator("#attachmentText").textContent(),expected);
  await page.locator("#closeAttachments").click();
  return chip;
};
