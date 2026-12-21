// Build transcript markup exclusively from DOM nodes and text. Commit complete
// lines as they arrive so streaming never redraws previously readable blocks.
function markdownReply(body) {
  let list, fence, paragraph, preview;

  function appendText(node,text) {
    let start = 0;
    for (const match of text.matchAll(/`[^`\n]*`|!?\[([^\[\]\n]+)\]\((codefactory:\/\/chat\/[^()\s]+)\)/gi)) {
      if (!match[1] || match[0][0] === "!") continue;
      const citation = conversationCitation(match[1],match[2]);
      if (!citation) continue;
      node.append(text.slice(start,match.index),citation);
      start = match.index+match[0].length;
    }
    node.append(text.slice(start));
  }

  function codeBlock(language) {
    const block = document.createElement("div");
    block.className = "reply-code";
    const bar = document.createElement("div");
    const caption = document.createElement("span");
    caption.textContent = language || "Code";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy";
    copy.setAttribute("aria-label", "Copy code");
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    pre.append(code);
    bar.append(caption, copy);
    block.append(bar, pre);
    body.append(block);
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        copy.textContent = "Copied";
      } catch {
        // Embedded webviews can restrict the asynchronous clipboard API.
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        copy.textContent = document.execCommand("copy") ? "Copied" : "Code selected";
      }
      setTimeout(() => { copy.textContent = "Copy"; }, 1800);
    };
    return code;
  }

  function line(text, ending) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence) {
      if (marker && marker[1][0] === fence.marker[0] &&
          marker[1].length >= fence.marker.length && !marker[2].trim()) {
        fence = undefined;
      } else {
        fence.code.append(document.createTextNode(text + ending));
      }
      return;
    }
    if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      list = paragraph = undefined;
      fence = { marker: marker[1], code: codeBlock(marker[2].trim().split(/\s+/, 1)[0]) };
      return;
    }
    const heading = /^ {0,3}(#{1,6})(?:\s+|$)(.*)$/.exec(text);
    const item = /^ {0,3}(?:([-+*])|(\d{1,9})[.)])[ \t]+(.*)$/.exec(text);
    if (item) {
      paragraph = undefined;
      const kind = item[1] ? "ul" : "ol";
      if (!list || list.localName !== kind) {
        list = document.createElement(kind);
        if (kind === "ol") list.start = Number(item[2]);
        body.append(list);
      }
      const entry = document.createElement("li");
      appendText(entry,item[3]);
      list.append(entry);
    } else if (heading) {
      paragraph = list = undefined;
      const title = document.createElement("h" + heading[1].length);
      appendText(title,heading[2].replace(/\s+#+\s*$/, ""));
      body.append(title);
    } else if (!text.trim()) {
      paragraph = list = undefined;
    } else {
      list = undefined;
      if (!paragraph) {
        paragraph = document.createElement("span");
        paragraph.className = "reply-paragraph";
        body.append(paragraph);
      } else {
        paragraph.append("\n");
      }
      appendText(paragraph,text);
    }
  }

  return {
    append(chunk, finished = false) {
      // The final line may be a partial fence or heading. Keep it visible
      // while it streams, then classify it when the end of the line is known.
      if (preview && !finished && !chunk.includes("\n")) {
        preview.firstChild.appendData(chunk);
        return;
      }
      if (preview) {
        chunk = preview.textContent + chunk;
        preview.remove();
        preview = undefined;
      }
      const lines = chunk.split("\n");
      const partial = lines.pop();
      for (const raw of lines) {
        if (raw.endsWith("\r")) line(raw.slice(0, -1), "\r\n");
        else line(raw, "\n");
      }
      if (!partial) return;
      if (finished) {
        line(partial, "");
      } else {
        preview = document.createElement("span");
        preview.textContent = partial;
        (fence?.code || body).append(preview);
      }
    },
  };
}
