const assert = require("node:assert/strict");

module.exports = async function checkCompactDialog(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", {width:640,height:360,deviceScaleFactor:1,mobile:false});
    const dialog = page.locator(selector);
    await page.waitForFunction(()=>innerWidth===640 && innerHeight===360);
    const layout = await dialog.evaluate(element=>{
      const body=element.querySelector(".decision-body"), heading=element.querySelector(".decision-heading");
      const footer=element.querySelector(":scope > .tools");
      const bounds=()=>[heading,footer].map(node=>[node.getBoundingClientRect().top,node.getBoundingClientRect().bottom]);
      const before=bounds();
      body.scrollTop=body.scrollHeight;
      const after=bounds(), scrolled=body.scrollTop;
      body.scrollTop=0;
      return {before,after,scrolled,height:innerHeight};
    });
    assert.ok(layout.scrolled > 0, "The compact dialog has a scrollable body");
    assert.deepEqual(layout.before,layout.after,"Scrolling leaves the heading and actions in place");
    assert.ok(layout.before.every(([top,bottom])=>top>=0 && bottom<=layout.height),
      "Close and the entire action footer fit within the compact window");
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
  }
};
