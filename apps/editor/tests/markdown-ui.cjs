const assert = require("node:assert/strict");

module.exports = async function verifyMarkdown(frame, desktop) {
  const result = await frame.evaluate(desktop => {
    const source = [
      "## Build summary", "",
      "**Ready** with *emphasis*, ~~superseded~~ and `_literal_`.", "",
      "> Follow the **steps** below.", "",
      "3. Build",
      "   - [x] Compile",
      "   - [ ] Test",
      "", "4. Ship", "",
      "| Component | Notes | Count |",
      "| --- | :---: | ---: |",
      "| CLI | A\\|B | **2** |", "",
      "[Read the guide](https://example.test/guide) or see https://example.test/a_(b).",
      "Visit <https://example.test/help>.", "",
      "[unsupported](command:unavailable) [credentials](https://name@example.test/) ![diagram](https://example.test/figure.png) <img alt='literal'>", "",
      "    indented", "",
      "~~~js", "a < b && b > c;", "~~~", "", "---", "",
      "More details", "------------", "",
      "Two lines  ", "with a hard break.", "",
      "See src/lib.js:9.",
    ].join("\r\n");

    function render(streaming) {
      const area = document.createElement("section");
      let write, finish, body;
      if (desktop) {
        const transcript = createDesktopTranscript(area, () => {});
        const writer = transcript.row("CodeFactory", streaming ? "" : source);
        body = area.querySelector(".turn-body");
        if (streaming) {
          write = chunk => writer.append(chunk);
          finish = () => writer.finish();
        }
      } else {
        body = area;
        const writer = markdownReply(body);
        if (!streaming) writer.append(source, true);
        write = chunk => writer.append(chunk);
        finish = () => writer.append("", true);
      }
      if (!streaming) return body;
      // Break all delimiters, links, fences and CRLF across packet boundaries.
      const newline = source.indexOf("\n") + 1;
      write(source.slice(0, newline));
      const heading = body.firstElementChild;
      for (const character of source.slice(newline)) write(character);
      finish();
      if (body.firstElementChild !== heading) throw Error("A completed heading was redrawn.");
      return body;
    }

    const body = render(true);
    const links = Array.from(body.querySelectorAll("a"), link => [link.textContent, link.href]);
    let opened;
    if (desktop) {
      body.addEventListener("open-chat-link", event => { opened = event.detail; });
      body.querySelector("a")?.click();
    }
    return {
      identical:body.innerHTML === render(false).innerHTML,
      headings:Array.from(body.querySelectorAll("h2,h4"), node => node.textContent),
      breaks:body.querySelectorAll("p br").length,
      rich:["p strong","p em","p del","p code","blockquote strong"].map(selector => body.querySelector(selector)?.textContent),
      ordered:body.querySelector("ol")?.start,
      tasks:Array.from(body.querySelectorAll("ol > li > ul input"), input => [input.checked,input.disabled]),
      headers:Array.from(body.querySelectorAll("thead th"), cell => [cell.scope,cell.textContent]),
      cells:Array.from(body.querySelectorAll("tbody td"), cell => [cell.textContent,cell.className]),
      rule:body.querySelectorAll("hr").length,
      code:Array.from(body.querySelectorAll("pre code"), node => node.textContent),
      literal:body.textContent.includes("<img alt='literal'>"),
      images:body.querySelectorAll("img").length,
      file:body.querySelector("[data-reply-path]")?.textContent,
      uncheckedFileActions:body.querySelectorAll(".reply-file").length,
      links, opened,
    };
  }, desktop);
  assert.equal(result.identical,true);
  assert.deepEqual(result.headings,["Build summary","More details"]);
  assert.equal(result.breaks,1);
  assert.deepEqual(result.rich,["Ready","emphasis","superseded","_literal_","steps"]);
  assert.equal(result.ordered,3);
  assert.deepEqual(result.tasks,[[true,true],[false,true]]);
  assert.deepEqual(result.headers,[["col","Component"],["col","Notes"],["col","Count"]]);
  assert.deepEqual(result.cells,[["CLI",""],["A|B","align-center"],["2","align-right"]]);
  assert.equal(result.rule,1);
  assert.deepEqual(result.code,["indented\r\n","a < b && b > c;\r\n"]);
  assert.equal(result.images,0);
  assert.equal(result.literal,true);
  assert.deepEqual(result.links,[
    ["Read the guide","https://example.test/guide"],
    ["https://example.test/a_(b)","https://example.test/a_(b)"],
    ["https://example.test/help","https://example.test/help"],
  ]);
  if (desktop) {
    assert.equal(result.opened,"https://example.test/guide");
    assert.equal(result.file,"src/lib.js:9");
    assert.equal(result.uncheckedFileActions,0);
  }
};
