const assert = require("node:assert/strict");

const prompt = "Compare the selected swatch constant with the attached sample.";
const answer = "Received the selected swatch and the two-pixel image.";
const imageOnlyAnswer = "Received the screenshot without a caption.";
const selected = "const swatch = 'copper';";
const outside = "PRIVATE_UNSELECTED_SENTINEL";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGOQ0DFPchQFAAQMATT9UoyDAAAAAElFTkSuQmCC","base64");
function reply(body) {
  const content=body.messages.at(-1)?.content;
  if (Array.isArray(content) && content[0]?.text === "Image: swatch.png (2×1)") {
    assert.deepEqual(content.slice(1), [{type:"image_url",image_url:{url:"data:image/png;base64,"+png.toString("base64")}}]);
    return {choices:[{message:{role:"assistant",content:imageOnlyAnswer},finish_reason:"stop"}]};
  }
  if (!Array.isArray(content) || !content.some(part=>part.type==="text" && part.text.includes(prompt))) return;
  const text=content.filter(part=>part.type==="text").map(part=>part.text).join("\n");
  assert.ok(text.includes(selected) && !text.includes(outside));
  assert.deepEqual(content.filter(part=>part.type==="image_url").map(part=>part.image_url.url),
    ["data:image/png;base64,"+png.toString("base64")]);
  return {choices:[{message:{role:"assistant",content:answer},finish_reason:"stop"}],usage:{prompt_tokens:120,completion_tokens:10}};
}
module.exports={prompt,answer,imageOnlyAnswer,selected,outside,png,reply};
