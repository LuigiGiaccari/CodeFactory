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
  await lessons.getByRole("button",{name:"Add correction"}).click();
  await lessons.getByLabel("Check or target").fill("fixture lint");
  await lessons.getByLabel("Observed error").fill("Missing lint configuration");
  await lessons.getByLabel("Confirmed remedy").fill("Configure the lint fixture");
  await lessons.getByRole("button",{name:"Save confirmed remedy"}).click();
  await lessons.locator("#lessonInfo").filter({hasText:/user-confirmed/}).waitFor();
  assert.match(await lessons.locator("#lessonEvidence").textContent(),/correction.*fixture lint/s);
  await lessons.getByRole("button",{name:"Correct remedy"}).click();
  await lessons.getByLabel("Confirmed remedy").fill("Restore the lint fixture configuration");
  await lessons.getByRole("button",{name:"Save confirmed remedy"}).click();
  await lessons.locator("#lessonInfo").filter({hasText:/Restore the lint fixture configuration/}).waitFor();
  await lessons.getByRole("button",{name:"Forget lesson"}).click();
  await lessons.locator("#lessonList option").filter({hasText:"fixture lint"}).waitFor({state:"detached"});
  await lessons.getByRole("button",{name:"Close lessons"}).click();
};
