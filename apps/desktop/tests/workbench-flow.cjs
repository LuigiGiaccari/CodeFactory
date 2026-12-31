const assert = require("node:assert/strict");

module.exports = async function verifyWorkbench(app, page) {
  const history = Array.from({length: 12}, (_, index) => index % 2
    ? {role: "assistant", text: "Run this command from the repository root.\n\n```sh\nnode --test apps/desktop/tests/workspace-files.test.cjs\n```"}
    : {role: "user", text: "How do I run the workspace file tests?"});
  await app.evaluate(({BrowserWindow}, history) => {
    const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith("/index.html"));
    window.webContents.send("codefactory:response", {type: "clear"});
    window.webContents.send("codefactory:response", {type: "resumed", history});
    window.webContents.send("codefactory:response", {type:"cost",cost:{
      currencies:[{currency:"USD",total:0.000632,estimated:0.000632,estimatedCalls:2}],budget:{currency:"USD",amount:5}
    }});
  }, history);
  await page.waitForFunction(() => document.querySelectorAll("#chat article").length === 12);

  const cost=page.locator("#editConversationBudget");
  assert.ok(await page.locator("#writingMenu").evaluate(menu=>{
    const buttons=[...menu.children].map(node=>node.id);
    return buttons.indexOf("usageFromWritingTools")<buttons.indexOf("sideLabel") &&
      menu.querySelector("#customizations use").getAttribute("href")!==menu.querySelector(".detail-option use").getAttribute("href");
  }),"Writing destinations precede settings and use distinct icons");
  assert.equal(await page.locator("#responseHeading").evaluate(node=>getComputedStyle(node,"::after").content),"none");
  assert.equal(await page.locator("#attachMenu > small:last-child kbd").textContent(),"Ctrl+V");
  await cost.filter({hasText:/Est\. < \$0[.,]001 \/ \$5/}).waitFor();
  assert.match(await cost.getAttribute("aria-description"),/USD 0[.,]000632 estimated/);
  assert.match(await cost.getAttribute("title"),/USD 0[.,]000632 estimated/);
  // Moving from two rows to one must leave Send clickable before the next paint.
  assert.ok(await page.locator(".composer-actions").evaluate(async toolbar=>{
    const previous=toolbar.style.width;
    try {
      toolbar.style.width="414px";
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      toolbar.style.width="580px";
      const send=toolbar.querySelector("#send"), rect=send.getBoundingClientRect();
      return send.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    } finally { toolbar.style.width=previous; }
  }),"The budget button cannot intercept Send while the toolbar unwraps");
  for (const width of [772,548,528,505,504,480,436,416]) assert.ok(await page.locator(".composer-actions").evaluate((toolbar,width)=>{
    const budget=toolbar.querySelector("#editConversationBudget"), context=toolbar.querySelector("#usageContextLabel");
    const gauge=toolbar.querySelector("#composerContextGauge");
    const saved=[toolbar.style.width,budget.textContent,context.textContent,gauge.hidden];
    try {
      toolbar.style.width=width+"px";
      budget.textContent="$0.805 / $5";
      context.textContent="~4%";
      gauge.hidden=false;
      const controls=["#mode","#models","#openInsights","#editConversationBudget","#send"]
        .map(id=>toolbar.querySelector(id).getBoundingClientRect());
      const model=toolbar.querySelector("#models");
      const permissions=toolbar.querySelector("#actPermissions");
      if (!permissions.hidden && permissions.querySelector(".permission-summary").clientWidth<=1) return false;
      const label=model.querySelector("#modelLabel");
      if (label.textContent==="Automatic model" && label.clientWidth && label.scrollWidth>label.clientWidth+1) return false;
      if (model.dataset.compact==="Auto" && !model.querySelector("#modelLabel").clientWidth) {
        const label=getComputedStyle(model,"::before"), style=getComputedStyle(model);
        const canvas=document.createElement("canvas").getContext("2d");
        canvas.font=label.font;
        const text=label.content.includes("Auto model") ? "Auto model" : "Auto";
        const icons=[...model.children].filter(icon=>icon.clientWidth);
        const occupied=icons.reduce((size,icon)=>{
          const css=getComputedStyle(icon);
          return size+icon.getBoundingClientRect().width+parseFloat(css.marginLeft)+parseFloat(css.marginRight);
        },0);
        if (occupied+icons.length*parseFloat(style.columnGap)+parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)+
            canvas.measureText(text).width>model.clientWidth+1) return false;
      }
      if (!context.getBoundingClientRect().width || context.scrollWidth>context.clientWidth+1) return false;
      if (width<=504) {
        const [mode,modelButton,usage,limit,send]=controls;
        return usage.width>0 && limit.width>0 && usage.right<=limit.left &&
          usage.bottom<=mode.top && limit.bottom<=send.top && mode.right<=modelButton.left &&
          modelButton.right<=send.left && toolbar.offsetHeight<=75 &&
          getComputedStyle(budget,"::before").content.includes("Budget");
      }
      return toolbar.offsetHeight<=41 && controls.every((rect,i)=>rect.width>0 &&
        (!i || controls[i-1].right<=rect.left+1) && Math.abs(rect.y+rect.height/2-controls[0].y-controls[0].height/2)<2);
    } finally { [toolbar.style.width,budget.textContent,context.textContent,gauge.hidden]=saved; }
  },width),"A "+width+" px toolbar keeps usage and budget legible beside or above Send");
  for (const [width, height] of [[1280,800], [1180,720], [760,560], [440,480]]) {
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
    const usage=await cost.boundingBox(), model=await page.locator("#models").boundingBox();
    assert.ok(await cost.evaluate(button=>{
      const text=document.createRange();
      text.selectNodeContents(button);
      return text.getClientRects().length===1 && button.scrollWidth<=button.clientWidth;
    }),"The full cost and limit stay together at "+width);
    assert.ok(width===440 ? usage.y+usage.height<=action.y :
      Math.abs(usage.y+usage.height/2-model.y-model.height/2)<1,"Usage row placement at "+width);
    assert.ok(await page.locator("#models").evaluate(button=>{
      const label=button.querySelector("#modelLabel");
      const permissions=document.getElementById("actPermissions");
      if (!button.querySelector(".ui-icon").clientWidth ||
        (!permissions.hidden && button.getBoundingClientRect().left-permissions.getBoundingClientRect().right<4)) return false;
      return label.clientWidth ? label.clientWidth>=label.scrollWidth : getComputedStyle(button,"::before").content.includes("Auto");
    }),"Automatic routing is readable at "+width);
    if (width===1280 || width===760) {
      // The sidebar retains its resized width, so the same window may have
      // room for the shortcut in one session and a compact Send in another.
      const shortcut=await page.locator(".composer-actions").evaluate(toolbar=>({
        available:toolbar.getBoundingClientRect().width/parseFloat(getComputedStyle(document.documentElement).fontSize),
        visible:toolbar.querySelector("#send kbd").offsetWidth>0
      }));
      assert.equal(shortcut.visible,shortcut.available>48,"Send shortcut at "+shortcut.available+"rem");
      const displayed=await page.locator("#modelLabel").evaluate(label=>{
        const saved=label.textContent, budget=document.querySelector("#editConversationBudget");
        try {
          label.textContent="Auto · workspace-model-for-settlement-reviews-and-cross-currency-invoice-reconciliation";
          const cost=budget.getBoundingClientRect(), send=document.querySelector("#send").getBoundingClientRect();
          return label.clientWidth>0 && label.clientWidth<label.scrollWidth && getComputedStyle(label).textOverflow==="ellipsis" &&
            label.getBoundingClientRect().right<=cost.left && Math.abs(cost.y+cost.height/2-send.y-send.height/2)<2;
        } finally { label.textContent=saved; }
      });
      assert.ok(displayed,"A long model label yields space to the budget and Send on one line at "+width);
    }
    for (const [trigger, menu] of [["#toolsToggle", "#toolsMenu"], ["#attachToggle", "#attachMenu"],
      ["#writingTools", "#writingMenu"], ["#conversationActionsToggle", "#conversationActionsMenu"]]) {
      await page.locator(trigger).focus();
      await page.keyboard.press("Enter");
      const bounds = await page.locator(menu).boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height);
      if (menu==="#attachMenu" || menu==="#writingMenu") {
        assert.ok(bounds.y+bounds.height<before.y,menu+" leaves the message visible at "+width);
      }
      const badRows = await page.locator(menu+" :is(button,label):visible").evaluateAll(rows=>rows.filter(row=>{
        const svg=row.querySelector(":scope > svg.ui-icon");
        return !svg || svg.getBoundingClientRect().width!==16 || svg.getAttribute("aria-hidden")!=="true" ||
          !document.querySelector(svg.querySelector("use").getAttribute("href")) || row.scrollWidth>row.clientWidth;
      }).map(row=>row.id || row.htmlFor));
      assert.deepEqual(badRows,[],menu+" should have consistent icons and readable labels at "+width);
      assert.equal(await page.locator(menu+" #cost").count(),0);
      if (menu==="#toolsMenu" && width===1280) {
        const picker=page.locator("#toolSectionPicker");
        assert.ok(await picker.isHidden(),"No section picker when every command fits");
        await page.locator(menu).evaluate(el=>el.style.maxHeight="190px");
        try {
          await picker.selectOption("conversationToolsHeading");
          await page.waitForFunction(()=>document.getElementById("toolSections").scrollTop>0);
          assert.equal(await picker.inputValue(),"conversationToolsHeading");
          await page.locator("#toolSections").evaluate(el=>el.scrollTop=0);
          await page.waitForFunction(()=>document.getElementById("toolSectionPicker").value==="workspaceToolsHeading");
        } finally { await page.locator(menu).evaluate(el=>el.style.removeProperty("max-height")); }
      }
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(menu).isVisible(), false);
    }
  }
  // Related conversations must stay distinguishable beyond the drawer breakpoint too.
  const suffixes = ["refunds","credits","taxes","fixtures"];
  const showTabs = (states=[]) => app.evaluate(({BrowserWindow},{suffixes,states})=>{
    const target = BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
    const tabs = suffixes.map((suffix,id)=>({id:id+1,title:"December invoice reconciliation — "+suffix,...states[id]}));
    target.webContents.send("codefactory:response",{type:"conversationTabs",tabs,current:4,active:4});
  },{suffixes,states});
  await showTabs();
  const tabs=page.locator("#openConversationTabs [role=tab]");
  await tabs.nth(3).getByText("fixtures",{exact:true}).waitFor();
  const statusTabs=page.locator("#openConversationTabs > :is(.draft-tab,.unread,.running)");
  assert.equal(await statusTabs.count(),0);
  assert.deepEqual(await tabs.locator(".tab-title").evaluateAll(items=>items.map(tab=>getComputedStyle(tab).fontWeight)),
    ["400","400","400","500"]);
  const dismiss = page.locator("#openConversationTabs .close-conversation-tab");
  assert.equal(await dismiss.count(),1,"Only the current tab keeps a persistent close control");
  assert.equal(await dismiss.getAttribute("aria-label"),"Close conversation tab");
  assert.equal((await dismiss.locator("svg").boundingBox()).width,14);
  for (const [index,suffix] of suffixes.entries()) {
    const tab=tabs.nth(index);
    assert.equal(await tab.getAttribute("aria-label"),"December invoice reconciliation — "+suffix);
    assert.ok(await tab.getByText(suffix,{exact:true}).evaluate(label=>label.clientWidth >= label.scrollWidth));
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,800));
  await page.waitForFunction(()=>innerWidth===1280);
  assert.deepEqual(await tabs.allInnerTexts(),suffixes);
  assert.equal(await tabs.nth(1).getAttribute("title"),"December invoice reconciliation — credits");
  await showTabs([{draft:true},{outcome:"complete",markedUnread:true},{running:true},{draft:true,unreadIndex:0}]);
  await page.locator('#openConversationTabs > .unread.draft-tab[data-id="4"]').waitFor();
  assert.equal(await statusTabs.count(),4);
  const visibleSymbols=()=>tabs.locator(".side-status-icon:visible").evaluateAll(icons=>icons.map(icon=>icon.dataset.status));
  assert.deepEqual(await visibleSymbols(),["draft","running","draft"]);
  assert.match(await tabs.nth(1).getAttribute("aria-label"),/Completed · Marked unread$/);
  assert.match(await tabs.nth(3).getAttribute("aria-label"),/Unsent draft · Unread reply$/);
  assert.deepEqual(await tabs.locator(".tab-title").evaluateAll(labels=>labels.map(label=>
    getComputedStyle(label,"::before").width==="6px")),[false,true,false,true]);
  await showTabs([{running:true,draft:true},{},{},{outcome:"complete",draft:true,unreadIndex:0}]);
  await tabs.nth(3).locator('[data-status="complete"] + [data-status="draft"]').waitFor();
  assert.deepEqual(await visibleSymbols(),["running","draft","draft"]);
  assert.match(await tabs.nth(3).getAttribute("aria-label"),/Completed · Unsent draft · Unread reply$/);
  await showTabs([{status:"Approval needed",running:true},{outcome:"failed"},{outcome:"cancelled"},{outcome:"complete",reviewed:true}]);
  await tabs.nth(0).locator('[data-status="waiting"]').waitFor();
  assert.deepEqual(await visibleSymbols(),["waiting","failed","stopped"]);
  assert.match(await tabs.nth(3).getAttribute("aria-label"),/Reviewed$/);
  await showTabs([{sessionId:"a",outcome:"complete",draft:true,folder:"C:/East/Harbor"},
    {sessionId:"b",outcome:"complete",folder:"C:/West/Harbor"},{},{}]);
  await tabs.nth(0).locator('[data-status="draft"]').waitFor();
  assert.equal(await page.locator('#openConversationTabs [aria-label*="Needs review"] + .close-background-tab + .review-marker').count(),2);
  await page.locator("#switchConversationTab").click();
  const picker=page.locator("#tabChoices");
  assert.equal(await picker.locator(".review-marker").count(),2);
  assert.equal(await picker.locator(".tab-choice-review").filter({hasText:"Needs review"}).count(),2);
  assert.equal(await picker.locator('[aria-label*="Needs review"] > .tab-choice-row').count(),2);
  assert.ok(await picker.locator(".tab-choice-row").first().locator('[data-status="draft"]').isVisible());
  assert.deepEqual(await picker.locator(".tab-choice-number").allTextContents(),["Tab 1","Tab 2","Tab 3","Tab 4"]);
  assert.equal(await picker.locator(".tab-choice-row strong").evaluateAll(nodes=>
    new Set(nodes.map(name=>name.getBoundingClientRect().left)).size),1);
  const searchBox=await page.locator("#tabQuery").boundingBox();
  const searchDrafts=page.locator("#findTabDrafts");
  assert.ok(await searchDrafts.isHidden());
  await page.locator("#tabQuery").fill("refunds");
  assert.ok(await searchDrafts.isVisible());
  assert.match(await searchDrafts.getAttribute("title"),/refunds/);
  assert.deepEqual(await page.locator("#tabQuery").boundingBox(),searchBox);
  assert.match(await picker.locator("mark").first().textContent(),/refunds/i);
  assert.equal(await picker.locator(".review-marker").count(),1);
  assert.equal(await page.locator("#tabFolderShort").textContent(),"East/Harbor");
  await page.locator("#tabFolderShort").click();
  assert.equal(await page.locator("#tabChoicePath").innerText(),"C:/East/Harbor");
  await page.locator("#copyTabFolder").click();
  await page.locator("#copyTabFolder").getByText("Copied",{exact:true}).waitFor();
  assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),"C:/East/Harbor");
  await page.locator("#tabQuery").focus();
  await page.keyboard.press("Escape");
  if (await picker.isVisible()) await page.keyboard.press("Escape");
  await showTabs();
  await statusTabs.first().waitFor({state:"detached"});
  const showPierTabs=current=>app.evaluate(({BrowserWindow},current)=>{
    const target=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
    target.setContentSize(740,570);
    const tabs=[
      {id:11,title:"Review the east pier instrument inventory",draft:true},
      {id:12,title:"Verify pier maintenance records"},
      {id:13,title:"New conversation"}
    ];
    target.webContents.send("codefactory:response",{type:"conversationTabs",tabs,current,active:current});
  },current);
  await showPierTabs(13);
  await page.waitForFunction(()=>innerWidth===740 && document.querySelector("#openConversationTabs").dataset.current==="13");
  const strip=page.locator("#openConversationTabs");
  await page.waitForFunction(()=>document.querySelectorAll("#openConversationTabs [data-short]").length===2);
  assert.deepEqual(await tabs.locator("[data-short]").evaluateAll(labels=>labels.map(label=>label.dataset.compact)),
    ["East pier inventory","Pier maintenance"]);
  assert.equal(await tabs.nth(1).getAttribute("title"),"Verify pier maintenance records");
  assert.ok(await strip.evaluate(bar=>{
    const active=bar.lastElementChild;
    const text=active.querySelector(".tab-title > :last-child");
    const close=active.querySelector(".close-conversation-tab").getBoundingClientRect();
    return active.offsetWidth<14*parseFloat(getComputedStyle(document.documentElement).fontSize) &&
      close.left-text.getBoundingClientRect().right<=10 &&
      text.clientWidth>=text.scrollWidth && text.getBoundingClientRect().right<=close.left &&
      close.right<=bar.getBoundingClientRect().right+1 && bar.scrollWidth<=bar.clientWidth;
  }),"At 740px the selected tab fits its full title without reserving extra space before Close");
  const widths=await tabs.evaluateAll(items=>items.map(tab=>tab.offsetWidth));
  await tabs.first().hover();
  await strip.locator(".close-background-tab").first().waitFor();
  assert.deepEqual(await tabs.evaluateAll(items=>items.map(tab=>tab.offsetWidth)),widths,
    "Revealing the background close button must not shift tab labels");
  // The earlier transcript test leaves a file preview in the shared strip.
  // At 560px the three chat tabs should fit when they have the strip to themselves.
  const preview=page.locator('#sideFileTabs [role=tab][data-pinned="false"]');
  if (await preview.count()) {
    await showPierTabs(11);
    await page.waitForFunction(()=>document.querySelector("#openConversationTabs").dataset.current==="11");
    for (const width of [480,500,540,560,580,800]) {
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,560),width);
      await page.waitForFunction(width=>innerWidth===width,width);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.ok(await strip.evaluate(bar=>{
        const hidden=bar.querySelectorAll(":scope > span[hidden]").length;
        const overflow=document.querySelector("#switchConversationTab .tab-overflow");
        return bar.scrollWidth<=bar.clientWidth && bar.querySelector('[aria-selected="true"]')?.offsetWidth>0 &&
          overflow.textContent===(hidden ? "+"+hidden : "") &&
          !!overflow.querySelector('[href="#cf-icon-tab-stack"]')===!!hidden;
      }),"Whole tabs and an accurate overflow count at "+width);
      assert.ok(await preview.isVisible());
      assert.ok(await dismiss.evaluate(button=>{
        const {left,top,width,height}=button.getBoundingClientRect();
        return width===28 && Array.from({length:28},(_,x)=>x+.5).every(x=>
          button.contains(document.elementFromPoint(left+x,top+height/2)));
      }),"The full 28px active-tab close button is reachable at "+width);
      if (width===560) {
        assert.ok(await page.locator("body > header.tab-names-chat").isVisible(),
          "The distinctive compact caption replaces the duplicate heading");
        assert.match(await tabs.first().getAttribute("title"),/Review the east pier instrument inventory/);
      }
    }
    await showPierTabs(13);
    await page.waitForFunction(()=>document.querySelector("#openConversationTabs").dataset.current==="13");
    await preview.click();
    await page.locator("#sideCloseFile").click();
    await preview.waitFor({state:"detached"});
  }
  assert.equal(await page.locator("#centralTabs [role=tab]").count(),3);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(560,560));
  await page.waitForFunction(()=>innerWidth===560 && document.querySelector('#openConversationTabs [data-id="12"] [data-short]'));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.ok(await tabs.nth(1).locator("[data-short]").evaluate(node=>{
    const measure=document.createElement("canvas").getContext("2d");
    measure.font=getComputedStyle(node).font;
    return /maintenance/i.test(node.dataset.short) &&
      measure.measureText(node.dataset.short).width<=node.getBoundingClientRect().width+1;
  }),"The compact maintenance caption is fully visible at 560 px");
  assert.ok(await strip.evaluate(bar=>bar.scrollWidth<=bar.clientWidth));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,900));
  await page.waitForFunction(()=>innerWidth===1440 && document.querySelector("#sideDivider").offsetWidth);
  await page.waitForFunction(()=>!document.querySelector("#openConversationTabs [data-short]"));
  assert.deepEqual(await tabs.allInnerTexts(),["Review the east pier instrument inventory",
    "Verify pier maintenance records","New conversation"]);
  assert.ok(await strip.locator(".tab-title > :last-child").evaluateAll(labels=>
    labels.every(label=>label.clientWidth>=label.scrollWidth)),"Extra space is available to background conversation titles");
  const search=page.locator("#sideSessionFilter"), divider=page.locator("#sideDivider");
  const sideWidth=()=>page.locator("#workspaceSidebar").evaluate(sidebar=>sidebar.offsetWidth);
  const initial=await sideWidth();
  const composer=await page.locator("#composer").boundingBox();
  assert.equal((await page.locator('#chat [data-role="assistant"]').first().boundingBox()).x,composer.x);
  await page.keyboard.press("Control+Shift+f");
  await search.waitFor();
  assert.equal(await sideWidth(),initial,"Opening search keeps the current chat width");
  assert.equal((await page.locator("#composer").boundingBox()).x,composer.x);
  await divider.press("ArrowRight");
  await search.press("Escape");
  assert.equal(await sideWidth(),initial,"Closing search restores the list width");
  await page.keyboard.press("Control+Shift+f");
  await search.waitFor();
  assert.equal(await sideWidth(),initial+16,"Manual search resizing is independent of the list width");
  await search.press("Escape");
  await page.evaluate(()=>localStorage.removeItem("codefactory.paneWidth.chatSearch"));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(960,720));
  await page.waitForFunction(()=>innerWidth===960);
  const savedWidth=await page.evaluate(()=>localStorage.getItem("codefactory.paneWidth.conversations"));
  await divider.press("Home");
  await page.mouse.move(400,200);
  await page.keyboard.press("Control+Shift+f");
  await page.locator("#sideSessionFilter").press("Escape");
  assert.ok(await page.locator("#sideViewPicker").evaluate(picker=>{
    const view=picker.getBoundingClientRect(), toggle=document.querySelector("#sideFilterToggle").getBoundingClientRect();
    return view.right<=toggle.left && Math.abs(view.top+view.height/2-toggle.top-toggle.height/2)<1;
  }),"View selector and search share one row in the compact sidebar");
  const {workspaceKey}=await page.evaluate(()=>window.codefactory.sidebarConversations());
  // The preceding transcript tests clear the selection. Resume a specific row
  // before publishing the fixture list instead of relying on a background refresh.
  const selected="layout-fixture";
  const sidebarSuffixes=["May totals","May refunds","June totals","June refunds"];
  await app.evaluate(({BrowserWindow},{workspaceKey,sidebarSuffixes,selected})=>{
    const target=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith("/index.html"));
    const updatedAt=new Date().toISOString();
    const sessions=sidebarSuffixes.map((suffix,index)=>({sessionId:index ? "related-"+index : selected,title:"Invoice reconciliation — "+suffix,updatedAt}));
    sessions.push({sessionId:"duplicate-a",title:"Invoice reconciliation — summary"},{sessionId:"duplicate-b",title:"Invoice reconciliation — summary"});
    target.webContents.send("codefactory:response",{type:"resumed",sessionId:selected,history:[]});
    target.webContents.send("codefactory:response",{type:"sidebarSessions",workspaceKey,sessions});
  },{workspaceKey,sidebarSuffixes,selected});
  for (const [index,suffix] of sidebarSuffixes.entries()) {
    const id=index ? "related-"+index : selected;
    const button=page.locator('#sideSessionList button[data-session-id="'+id+'"]');
    const tail=button.getByText(suffix,{exact:true});
    await tail.waitFor();
    assert.ok((await button.getAttribute("aria-label")).startsWith("Invoice reconciliation — "+suffix));
    assert.equal(await button.getAttribute("aria-current"),index ? null : "true");
    assert.ok(await tail.evaluate(label=>{
      const box=label.getBoundingClientRect(), title=label.parentElement.getBoundingClientRect();
      return label.clientWidth >= label.scrollWidth && box.right <= title.right+1 && box.bottom <= title.bottom+1;
    }),"The distinguishing words fit in the title for "+suffix);
  }
  for (const id of ["duplicate-a","duplicate-b"]) {
    const label=page.locator('#sideSessionList button[data-session-id="'+id+'"] .side-title');
    assert.equal(await label.textContent(),"Invoice reconciliation — summary");
    assert.equal(await label.locator(".side-title-prefix").count(),0);
  }
  const starts=await page.locator("#sideSessionList button[data-session-id] .side-title")
    .evaluateAll(titles=>titles.map(title=>title.getBoundingClientRect().left));
  assert.ok(Math.max(...starts)-Math.min(...starts)<1,"Selected and sibling conversations have aligned titles");
  const rows=page.locator("#sideSessionList button[data-session-id]");
  assert.equal(await rows.locator("time").count(),4);
  assert.ok(await rows.nth(1).locator("time").isHidden(),"A narrow row gives the title the space used by the timestamp");
  assert.ok(await rows.first().evaluate(row=>{
    const stamp=row.querySelector("time");
    return !stamp.offsetWidth && row.getAttribute("aria-description").includes(stamp.title);
  }),"The selected title can use the timestamp space while the full time remains in contextual help");
  const heights=await rows.evaluateAll(items=>items.map(row=>row.getBoundingClientRect().height));
  assert.ok(heights.every(height=>height===heights[0] && height===30),
    "Selected, related and duplicate titles all use one compact row");
  assert.equal(await rows.locator(".side-title-prefix:visible").count(),0,
    "The compact sidebar keeps the distinctive title visible on every row");
  assert.ok(await rows.evaluateAll(items=>{
    const states=[{outcome:"complete"},{outcome:"failed"},{outcome:"cancelled"},{outcome:"complete",hasDraft:true}];
    // Adding the last status may introduce a scrollbar. Compare the rows
    // at a single final width, after all status labels have been rendered.
    states.forEach((state,i)=>showSidebarStatus(items[i],{...state,updatedAt:new Date().toISOString()}));
    const eyes=states.map((state,i)=>{
      const row=items[i];
      const eye=row.querySelector(".side-review-marker").getBoundingClientRect();
      const title=row.querySelector(".side-title").getBoundingClientRect();
      const status=row.querySelector(".side-row-status").getBoundingClientRect();
      if (!eye.width || !status.width || title.right>eye.left || eye.right>status.left ||
          Math.abs(eye.top+eye.height/2-title.top-title.height/2)>1 || row.offsetHeight!==30) return NaN;
      if (state.outcome!=="complete" && !row.getAttribute("aria-description").includes("Needs review")) return NaN;
      return eye.left;
    });
    return Math.max(...eyes)-Math.min(...eyes)<1;
  }),"Review icons align and the full review hint is available on focus without clipping the state");
  await page.evaluate(saved=>{
    const key="codefactory.paneWidth.conversations";
    if (saved==null) localStorage.removeItem(key);
    else localStorage.setItem(key,saved);
  },savedWidth);
  await page.reload();
  console.log("The transcript scrolls independently, the composer stays visible, and all four menus fit at desktop and narrow window sizes.");
};
