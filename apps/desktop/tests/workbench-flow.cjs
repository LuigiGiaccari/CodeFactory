const assert = require("node:assert/strict");

module.exports = async function verifyWorkbench(app, page) {
  const history = Array.from({length: 12}, (_, index) => index % 2
    ? {role: "assistant", text: "Run this command from the repository root.\n\n```sh\nnode --test apps/desktop/tests/workspace-files.test.cjs\n```"}
    : {role: "user", text: "How do I run the workspace file tests?"});
  await app.evaluate(({BrowserWindow}, history) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/index.html"));
    window.webContents.send("codefactory:response", {type: "clear"});
    window.webContents.send("codefactory:response", {type: "resumed", history});
  }, history);
  await page.waitForFunction(() => document.querySelectorAll("#chat article").length === 12);

  for (const [width, height] of [[1180,720], [440,480]]) {
    await app.evaluate(({BrowserWindow}, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width,height]);
    await page.waitForFunction(width => innerWidth === width, width);
    const before = await page.locator("#composer").boundingBox();
    assert.ok(before.y > 0 && before.y + before.height <= height);
    const position = await page.locator("#chat").evaluate(chat => {
      chat.scrollTop = 0;
      return {scrollable: chat.scrollHeight > chat.clientHeight, pageScroll: document.documentElement.scrollHeight - innerHeight};
    });
    assert.ok(position.scrollable);
    assert.equal(position.pageScroll, 0);
    assert.deepEqual(await page.locator("#composer").boundingBox(), before);
    const action = await page.locator("#send").boundingBox();
    assert.ok(action.x >= 0 && action.x + action.width <= width && action.y + action.height <= height);
    for (const [trigger, menu] of [["#toolsToggle", "#toolsMenu"], ["#attachToggle", "#attachMenu"]]) {
      await page.locator(trigger).focus();
      await page.keyboard.press("Enter");
      const bounds = await page.locator(menu).boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(menu).isVisible(), false);
    }
  }
  // Related conversations must stay distinguishable at the narrow size.
  const suffixes = ["refunds","credits","taxes","fixtures"];
  await app.evaluate(({BrowserWindow},suffixes)=>{
    const target = BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
    const tabs = suffixes.map((suffix,id)=>({id:id+1,title:"December invoice reconciliation — "+suffix}));
    target.webContents.send("codefactory:response",{type:"conversationTabs",tabs,current:4,active:4});
  },suffixes);
  const tabs=page.locator("#openConversationTabs [role=tab]");
  await tabs.nth(3).getByText("fixtures",{exact:true}).waitFor();
  for (const [index,suffix] of suffixes.entries()) {
    const tab=tabs.nth(index);
    assert.equal(await tab.getAttribute("aria-label"),"December invoice reconciliation — "+suffix);
    assert.ok(await tab.getByText(suffix,{exact:true}).evaluate(label=>label.clientWidth >= label.scrollWidth));
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(960,720));
  await page.waitForFunction(()=>innerWidth===960);
  await page.keyboard.press("Control+Shift+f");
  await page.locator("#sideSessionFilter").press("Escape");
  const {workspaceKey}=await page.evaluate(()=>window.codefactory.sidebarConversations());
  const selected=await page.locator("#sessions").inputValue() || "new";
  await app.evaluate(({BrowserWindow},{workspaceKey,suffixes,selected})=>{
    const target=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
    const sessions=suffixes.map((suffix,index)=>({sessionId:index ? "related-"+index : selected,title:"December invoice reconciliation — "+suffix}));
    target.webContents.send("codefactory:response",{type:"sidebarSessions",workspaceKey,sessions});
  },{workspaceKey,suffixes,selected});
  for (const [index,suffix] of suffixes.entries()) {
    const id=index ? "related-"+index : selected;
    const button=page.locator('#sideSessionList button[data-session-id="'+id+'"]');
    const tail=button.getByText(suffix,{exact:true});
    await tail.waitFor();
    assert.ok((await button.getAttribute("aria-label")).startsWith("December invoice reconciliation — "+suffix));
    assert.equal(await button.getAttribute("aria-current"),index ? null : "true");
    assert.ok(await tail.evaluate(label=>{
      const box=label.getBoundingClientRect(), title=label.parentElement.getBoundingClientRect();
      return label.clientWidth >= label.scrollWidth && box.right <= title.right+1 && box.bottom <= title.bottom+1;
    }),"The distinguishing words fit in the title for "+suffix);
  }
  await page.reload();
  console.log("The transcript scrolls independently, the composer stays visible, and both menus fit at desktop and narrow window sizes.");
};
