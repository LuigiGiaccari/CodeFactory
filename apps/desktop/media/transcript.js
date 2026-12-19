// Convert only the formatting the desktop view supports. All message content
// enters the document as text, including HTML-looking source in code blocks.
function createDesktopTranscript(chat) {
  const brandmark = document.querySelector("#workspaceSidebar .side-brandmark");
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function inline(parent, text) {
    const tokens = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
    let start = 0;
    for (const match of text.matchAll(tokens)) {
      parent.append(text.slice(start, match.index));
      parent.append(match[1] === undefined
        ? element("strong", "", match[2])
        : element("code", "", match[1]));
      start = match.index + match[0].length;
    }
    parent.append(text.slice(start));
  }

  function codeBlock(body, language) {
    const block = element("div", "code-block");
    const bar = element("div", "code-toolbar");
    const copy = element("button", "copy-code", "Copy");
    copy.type = "button";
    copy.setAttribute("aria-label", "Copy code");
    const feedback = element("span", "copy-feedback");
    feedback.setAttribute("role", "status");
    const pre = element("pre");
    const code = element("code");
    let feedbackTimer;
    copy.addEventListener("click", async () => {
      clearTimeout(feedbackTimer);
      try {
        await window.codefactory.copyText(code.textContent);
        feedback.textContent = "Copied";
      } catch {
        feedback.textContent = "Copy failed";
      }
      feedbackTimer = setTimeout(() => { feedback.textContent = ""; }, 2200);
    });
    bar.append(element("span", "code-language", language || "Code"), feedback, copy);
    pre.append(code);
    block.append(bar, pre);
    body.append(block);
    return code;
  }

  function assistantWriter(body) {
    let paragraph, list, fence, code, preview;
    // Keep the unfinished line visible. Only completed lines are formatted,
    // so receiving a token never rebuilds earlier text or focused Copy buttons.
    let pending = "";

    function line(text, ending) {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
          fence = code = undefined;
        } else {
          code.append(text + ending);
        }
        return;
      }
      if (marker) {
        paragraph = list = undefined;
        fence = marker[1];
        code = codeBlock(body, marker[2].trim());
        return;
      }
      if (/^( {4}|\t)/.test(text) && !list && !paragraph) {
        if (!code) code = codeBlock(body, "");
        code.append(text.replace(/^( {4}|\t)/, "") + ending);
        return;
      }
      code = undefined;
      if (!text.trim()) {
        paragraph = list = undefined;
        return;
      }
      const heading = /^(#{1,6})\s+(.+)$/.exec(text);
      if (heading) {
        paragraph = list = undefined;
        const title = element("h" + Math.min(heading[1].length + 2, 6));
        inline(title, heading[2]);
        body.append(title);
        return;
      }
      const item = /^(?:[-*+] |(\d{1,9})[.)] )(.+)$/.exec(text);
      if (item) {
        paragraph = undefined;
        const kind = item[1] ? "ol" : "ul";
        if (list?.localName !== kind) {
          list = element(kind);
          if (item[1]) list.start = Number(item[1]);
          body.append(list);
        }
        const entry = element("li");
        inline(entry, item[2]);
        list.append(entry);
        return;
      }
      list = undefined;
      if (!paragraph) {
        paragraph = element("p");
        body.append(paragraph);
      }
      inline(paragraph, text);
      if (ending) paragraph.append(ending);
    }

    function append(text) {
      let start = 0;
      for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
        preview?.remove();
        preview = undefined;
        pending += text.slice(start, end);
        const crlf = pending.endsWith("\r");
        line(crlf ? pending.slice(0, -1) : pending, crlf ? "\r\n" : "\n");
        pending = "";
        start = end + 1;
      }
      const tail = text.slice(start);
      if (tail) {
        pending += tail;
        if (!preview) {
          preview = document.createTextNode("");
          (code || paragraph || body).append(preview);
        }
        preview.appendData(tail);
      }
    }

    function finish() {
      preview?.remove();
      preview = undefined;
      if (pending) line(pending, "");
      pending = "";
    }
    return { append, finish };
  }

  const atBottom = () => chat.scrollHeight - chat.clientHeight - chat.scrollTop <= 8;
  function row(label, text, prepend) {
    const user = label === "You";
    const follow = !prepend && (user || text || atBottom());
    const article = element("article", "chat-turn");
    article.dataset.role = user ? "user" : "assistant";
    const body = element("div", "turn-body");
    const author = element("b", "turn-author", label);
    if (!user && brandmark) author.prepend(brandmark.cloneNode(true));
    article.append(author, body);
    let writer;
    if (user) body.textContent = text;
    else {
      writer = assistantWriter(body);
      if (text) {
        writer.append(text);
        writer.finish();
      }
    }
    if (prepend) chat.prepend(article);
    else chat.append(article);
    if (follow) chat.scrollTop = chat.scrollHeight;
    return writer;
  }
  function update(writer, chunk) {
    const follow = atBottom();
    if (chunk === undefined) writer.finish();
    else writer.append(chunk);
    if (follow) chat.scrollTop = chat.scrollHeight;
  }
  return { row, update };
}
