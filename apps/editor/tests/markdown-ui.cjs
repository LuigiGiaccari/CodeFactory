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
      "Component report follows.", "| Component | Notes | Count |",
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
      "", "`| A | B | |---|---| | 1 | 2 |`",
      "", "Widths differ: | A | B | |---|---| | 1 | 2 | 3 |",
      "", "Git .git bloat — ~34.7 GB total across 9 repos (still valid for git gc): " +
      "| Repo | .git total | Pack | Loose | |---|---|---|---| " +
      "| GPUSurfer | 9.32 GB | 730.88 | 0 | | Nexus | 8.45 GB | 427.82 | 0 | " +
      "| PRIME | 4.83 GB | 4.57 | 0 | | AlphaWrap | 4.66 GB | 63.89 | 0 | " +
      "| FFI | 2.95 GB | 241.04 | 0 | | Magik | 2.34 GB | 3.61 | 19.86 | " +
      "| HexCore | 2.07 GB | 18.31 | 182.31 | | SizeField | 0.12 GB | 82.51 | 2.47 | " +
      "| PlinyCode | 0.06 GB | 42.11 | 766.32 |",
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
    body.addEventListener("open-chat-link", event => { opened = event.detail; });
    body.querySelector("a")?.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true, shiftKey:true}));
    const tables = body.querySelectorAll("table");
    return {
      identical:body.innerHTML === render(false).innerHTML,
      headings:Array.from(body.querySelectorAll("h2,h4"), node => node.textContent),
      breaks:body.querySelectorAll("p br").length,
      rich:["p strong","p em","p del","p code","blockquote strong"].map(selector => body.querySelector(selector)?.textContent),
      ordered:body.querySelector("ol")?.start,
      tasks:Array.from(body.querySelectorAll("ol > li > ul input"), input => [input.checked,input.disabled]),
      tables:tables.length,
      intros:Array.from(tables, table => table.parentElement.previousElementSibling?.textContent),
      headers:Array.from(tables[0].querySelectorAll("thead th"), cell => [cell.scope,cell.textContent]),
      cells:Array.from(tables[0].querySelectorAll("tbody td"), cell => [cell.textContent,cell.className]),
      repoRows:Array.from(tables[1]?.rows || [], row => Array.from(row.cells, cell => cell.textContent)),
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
  assert.equal(result.tables,2);
  assert.deepEqual(result.intros,["Component report follows.","Git .git bloat — ~34.7 GB total across 9 repos (still valid for git gc):"]);
  assert.deepEqual(result.headers,[["col","Component"],["col","Notes"],["col","Count"]]);
  assert.deepEqual(result.cells,[["CLI",""],["A|B","align-center"],["2","align-right"]]);
  assert.deepEqual(result.repoRows,[
    ["Repo",".git total","Pack","Loose"],["GPUSurfer","9.32 GB","730.88","0"],
    ["Nexus","8.45 GB","427.82","0"],["PRIME","4.83 GB","4.57","0"],
    ["AlphaWrap","4.66 GB","63.89","0"],["FFI","2.95 GB","241.04","0"],
    ["Magik","2.34 GB","3.61","19.86"],["HexCore","2.07 GB","18.31","182.31"],
    ["SizeField","0.12 GB","82.51","2.47"],["PlinyCode","0.06 GB","42.11","766.32"],
  ]);
  assert.equal(result.rule,1);
  assert.deepEqual(result.code,["indented\r\n","a < b && b > c;\r\n"]);
  assert.equal(result.images,0);
  assert.equal(result.literal,true);
  assert.deepEqual(result.links,[
    ["Read the guide","https://example.test/guide"],
    ["https://example.test/a_(b)","https://example.test/a_(b)"],
    ["https://example.test/help","https://example.test/help"],
  ]);
  assert.deepEqual(result.opened,{url:"https://example.test/guide", choose:true});
  if (desktop) {
    assert.equal(result.file,"src/lib.js:9");
    assert.equal(result.uncheckedFileActions,0);
  }
};
