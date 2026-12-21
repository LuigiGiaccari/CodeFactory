module.exports = async function verifyThemeWindows(app,page,selectSetting) {
  const opening = app.waitForEvent("window");
  await page.locator("#parallel").click();
  const peer = await opening;
  try {
    await peer.waitForFunction(() => document.getElementById("theme")?.value === "dark");
    await selectSetting(page,"#theme","light");
    const expectLight = () => peer.waitForFunction(() =>
      document.getElementById("theme")?.value === "light" &&
      getComputedStyle(document.body).backgroundColor === "rgb(251, 252, 252)");
    await expectLight();
    await peer.reload();
    await expectLight();
  } finally { await peer.close(); }
};
