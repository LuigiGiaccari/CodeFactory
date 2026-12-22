const test = require("node:test");
const assert = require("node:assert/strict");
const {existsSync} = require("node:fs");
const {dismissStartupWarning} = require("./installed-ui.cjs");

test("the ready editor clears only the stale startup toast before clicking Send", async t => {
  const playwright = process.env.CODEFACTORY_PLAYWRIGHT;
  if (!playwright) return t.skip("Set CODEFACTORY_PLAYWRIGHT to run the browser fixture.");
  const {chromium} = require(playwright);
  const executablePath = chromium.executablePath();
  if (!existsSync(executablePath)) return t.skip("The Playwright Chromium browser is not installed.");
  const browser = await chromium.launch({executablePath});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  const message = "Extension host did not start in 10 seconds, that might be a problem.";
  function toast(id, text, action) {
    return `<div class="notification-toast" id="${id}">
      <div>${text}</div><button>${action}</button>
      <div role="toolbar" aria-label="Notification Actions">
        <button aria-label="Clear Notification (Del)" onclick="this.closest('.notification-toast').remove()">×</button>
      </div></div>`;
  }
  await page.setContent(`<style>
    #send, #startup {position:fixed; right:0; bottom:0}
    #startup {background:white}
    .notification-toast:not(:hover) [role=toolbar] {visibility:hidden}
    </style>
    <button id="send" onclick="this.textContent='Sent'">Send</button>
    <div class="notifications-toasts">
      ${toast("unrelated", "Reload the window to finish installing an extension.", "Reload Window")}
      ${toast("different-action", message, "Show Logs")}
      ${toast("startup", message, "Reload Window")}
    </div>
    <dialog open>${toast("outside", message, "Reload Window")}</dialog>`);
  const send = page.getByRole("button", {name:"Send", exact:true});
  await assert.rejects(send.click({timeout:300}), /intercepts pointer events|Timeout/);
  await dismissStartupWarning(page);
  await dismissStartupWarning(page);
  await send.click();
  assert.equal(await page.locator("#send").textContent(), "Sent");
  assert.deepEqual(await page.locator(".notification-toast").evaluateAll(rows => rows.map(row => row.id)),
    ["unrelated", "different-action", "outside"]);
});
