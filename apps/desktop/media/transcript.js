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

  function workSummary(article, work) {
    const {files,commands}=work;
    const parts=[];
    if (files.length) parts.push(files.length + (files.length === 1 ? " file changed" : " files changed"));
    if (commands.length) parts.push(commands.length + (commands.length === 1 ? " command" : " commands"));
    if (!parts.length) return;
    const panel=element("details","turn-work");
    const summary=element("summary");
    summary.append(element("strong","","Work summary"), element("span","work-count",parts.join(" · ")));
    panel.append(summary);
    panel.addEventListener("toggle",()=>{
      if (!panel.open || panel.childElementCount > 1) return;
      const body=element("div","work-body");
      for (const file of files) {
        body.append(element("h4","work-path",file.path));
        for (const diff of file.diffs) {
          const pre=element("pre","work-diff");
          for (const line of diff.split("\n")) {
            const style=line.startsWith("+") ? "work-add" : line.startsWith("-") ? "work-remove" : "";
            pre.append(element("span",style,line + "\n"));
          }
          body.append(pre);
        }
      }
      for (const command of commands) {
        // Commands are launched without a shell. Quote empty or ambiguous
        // arguments individually so their original boundaries remain visible.
        const argv=[command.command,...command.args].map(arg=>/^[\w./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg));
        const heading=element("h4","work-command");
        const status=command.terminationSignal ? "Signal " + command.terminationSignal :
          Number.isInteger(command.exitCode) ? "Exit " + command.exitCode : "Exit code unavailable";
        const outcome=[command.cancelled && "Cancelled",command.timedOut && "Timed out",status].filter(Boolean).join(" · ");
        heading.append(element("code","",argv.join(" ")),element("span","work-exit",outcome));
        body.append(heading);
        for (const stream of ["stdout","stderr"]) {
          if (command[stream]) body.append(element("div","work-stream",stream),element("pre","work-output",command[stream]));
        }
        if (command.truncated) body.append(element("div","work-stream","Output truncated"));
      }
      panel.append(body);
    });
    article.append(panel);
  }

  function row(label, text, prepend, index, work) {
    const user = label === "You";
    const article = element("article", "chat-turn");
    article.dataset.role = user ? "user" : "assistant";
    if (Number.isSafeInteger(index)) article.dataset.messageIndex = String(index);
    const body = element("div", "turn-body");
    const author = element("b", "turn-author", label);
    if (!user && brandmark) author.prepend(brandmark.cloneNode(true));
    article.append(author, body);
    let writer;
    if (user) body.textContent = text;
    else {
      const markdown = assistantWriter(body);
      writer = {append:markdown.append,finish(summary,replyIndex) {
        markdown.finish();
        if (Number.isSafeInteger(replyIndex)) article.dataset.messageIndex=String(replyIndex);
        if (summary) workSummary(article,summary);
      }};
      if (text) {
        writer.append(text);
        writer.finish(work,index);
      }
    }
    if (prepend) chat.prepend(article);
    else chat.append(article);
    return writer;
  }
  return { row };
}
