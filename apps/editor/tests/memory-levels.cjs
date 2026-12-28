const assert = require("node:assert/strict");

// Both installed clients host the same memory controls.
module.exports = async function checkMemoryLevels(page) {
  const memory=page.locator("#memoryDialog[open]");
  await memory.locator("#memoryApp summary").click();
  await memory.locator("#memoryGuide").filter({hasText:/Ask supports inspection/}).waitFor();
  const learning=memory.locator("#memoryLearning");
  const before=await learning.isChecked();
  await learning.setChecked(!before);
  await memory.locator("#memoryFields:not(:disabled)").waitFor();
  await learning.setChecked(before);
  await memory.locator("#memoryLessons").click();
  const lessons=page.locator("#lessonDialog[open]");
  const list=lessons.locator("#lessonList");
  const ids=()=>list.locator("option").evaluateAll(options=>options.map(option=>option.value));
  async function finish(action) {
    // The host may still be saving while the prior selection's details are visible.
    // An enabled fieldset means the response (including a storage error) was rendered.
    await lessons.locator("#lessonFields:not(:disabled)").waitFor();
    const error=await lessons.locator("#lessonStatus").textContent();
    assert.equal(error,"",action+" failed for "+(await list.inputValue())+": "+error);
  }
  await finish("Opening project lessons");
  const existing=await ids();
  await lessons.getByRole("button",{name:"Add correction"}).click();
  await lessons.getByLabel("Check or target").fill("fixture lint");
  await lessons.getByLabel("Observed error").fill("Missing lint configuration");
  await lessons.getByLabel("Confirmed remedy").fill("Configure the lint fixture");
  await lessons.getByRole("button",{name:"Save confirmed remedy"}).click();
  await finish("Saving correction");
  const lessonId=await list.inputValue();
  assert.ok(lessonId);
  assert.match(await lessons.locator("#lessonInfo").textContent(),/user-confirmed/);
  assert.match(await lessons.locator("#lessonEvidence").textContent(),/correction.*fixture lint/s);
  await lessons.getByRole("button",{name:"Correct remedy"}).click();
  await lessons.getByLabel("Confirmed remedy").fill("Restore the lint fixture configuration");
  await lessons.getByRole("button",{name:"Save confirmed remedy"}).click();
  await finish("Updating correction");
  assert.equal(await list.inputValue(),lessonId);
  assert.match(await lessons.locator("#lessonInfo").textContent(),/Restore the lint fixture configuration/);
  await lessons.getByRole("button",{name:"Forget lesson"}).click();
  await page.locator("#lessonConfirm[open]").getByText(/fixture lint/).waitFor();
  await page.locator("#lessonKeep").click();
  assert.equal(await list.inputValue(),lessonId);
  assert.match(await lessons.locator("#lessonInfo").textContent(),/Restore the lint fixture configuration/);
  await lessons.getByRole("button",{name:"Forget lesson"}).click();
  await page.locator("#lessonCommit").click();
  await finish("Forgetting lesson");
  const remaining=await ids();
  assert.ok(!remaining.includes(lessonId),"Forgotten lesson "+lessonId+" still present among "+remaining.join(", "));
  for (const id of existing) assert.ok(remaining.includes(id),"Forgetting the fixture also removed "+id);
  await lessons.getByRole("button",{name:"Close lessons"}).click();
  await memory.locator("#memoryLessons").click();
  await finish("Reopening project lessons");
  assert.ok(!(await ids()).includes(lessonId),"Forgotten lesson returned after reopening: "+lessonId);
  await lessons.getByRole("button",{name:"Close lessons"}).click();
};
