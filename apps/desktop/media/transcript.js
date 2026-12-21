// Convert only the formatting the desktop view supports. All message content
// enters the document as text, including HTML-looking source in code blocks.
function createDesktopTranscript(chat, openRestart) {
  const brandmark = document.querySelector("#workspaceSidebar .side-brandmark");
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function fileReference(label, target, requireLine) {
    let ref = target;
    if (!requireLine) {
      try { ref = decodeURIComponent(ref); }
      catch { return; }
    }
    const suffix = /(?::|#L)([1-9]\d*)$/.exec(ref);
    if (requireLine && !suffix) return;
    const line = suffix ? Number(suffix[1]) : undefined;
    if (suffix && (!Number.isSafeInteger(line) || line > Number.MAX_SAFE_INTEGER - 128)) return;
    const path = (suffix ? ref.slice(0,suffix.index) : ref).replaceAll("\\","/").replace(/^\.\//,"");
    if (requireLine && (!/^[\p{L}\p{N}_.@+~ ()/-]+$/u.test(path) || !/[\p{L}_]/u.test(path))) return;
    if (!path || path.length > 32768 || /[\\:<>"|?*#\p{Cc}]/u.test(path) ||
        path.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"))
      return;
    const control = element("button","reply-file",label);
    control.type = "button";
    control.title = "Open " + path + (line ? " at line " + line : "") + " in Files";
    control.setAttribute("aria-controls","sidePreviewPane");
    control.onclick = () => control.dispatchEvent(new CustomEvent("open-workspace-file",{bubbles:true,detail:{path,line}}));
    return control;
  }

  function inline(parent, text) {
    // Keep an unsupported Markdown destination together so a URL or an absolute
    // path cannot produce a clickable substring. Never assign a destination to href.
    const tokens = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(!?)\[([^\[\]\n]+)\]\((<[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)\)|(?<![^\s("'“‘])((?:\.[/\\])?[\p{L}\p{N}_.-]+(?:[/\\][\p{L}\p{N}_.-]+)*:[1-9]\d*)(?=$|[\s.,!?;)"'’”])/gu;
    let start = 0;
    for (const match of text.matchAll(tokens)) {
      parent.append(text.slice(start, match.index));
      if (match[1] !== undefined) {
        const code = element("code");
        code.append(fileReference(match[1],match[1],true) || match[1]);
        parent.append(code);
      } else if (match[2] !== undefined) {
        const strong = element("strong");
        inline(strong,match[2]);
        parent.append(strong);
      } else if (match[4] !== undefined) {
        const target = match[5].replace(/^<|>$/g,"");
        parent.append((!match[3] && (conversationCitation(match[4],target) || fileReference(match[4],target,false))) || match[0]);
      } else {
        parent.append(fileReference(match[6],match[6],true) || match[0]);
      }
      start = match.index + match[0].length;
    }
    parent.append(text.slice(start));
  }

  function copyControl(label, description, readText) {
    const copy = element("button", "transcript-copy", label);
    copy.type = "button";
    copy.title = description;
    copy.setAttribute("aria-label", description);
    const feedback = element("span", "copy-feedback");
    feedback.setAttribute("role", "status");
    let feedbackTimer;
    copy.addEventListener("click", async () => {
      clearTimeout(feedbackTimer);
      try {
        await window.codefactory.copyText(readText());
        feedback.textContent = "Copied";
      } catch {
        feedback.textContent = "Copy failed";
      }
      feedbackTimer = setTimeout(() => { feedback.textContent = ""; }, 2200);
    });
    return [copy, feedback];
  }

  function codeBlock(body, language) {
    const block = element("div", "code-block");
    const bar = element("div", "code-toolbar");
    const pre = element("pre");
    const code = element("code");
    const [copy, feedback] = copyControl("Copy", "Copy code", () => code.textContent);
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

  function deliverySection(commands) {
    const group = element("section","delivery-evidence");
    const tests = commands.filter(({command,args}) => {
      const executable = command.split(/[\\/]/).at(-1).toLowerCase().replace(/\.(exe|cmd)$/,"");
      if (executable === "node") return args[0] === "--test";
      if (["python","python3","py"].includes(executable)) return args[0] === "-m" && ["pytest","unittest"].includes(args[1]);
      if (["pytest","ctest","vitest","jest"].includes(executable)) return true;
      if (["npm","pnpm","yarn","bun","cargo","go","dotnet"].includes(executable))
        return args[0] === "test" || (args[0] === "run" && args[1] === "test");
      return false;
    });
    const observed = tests.map(test => test.timedOut ? "timed out" : test.cancelled ? "cancelled" :
      Number.isInteger(test.exitCode) ? "exit "+test.exitCode : "exit unconfirmed");
    group.append(element("h4","","Delivery evidence"),element("p","delivery-tests",tests.length
      ? "Test command results in order: "+observed.join(", ") : "No recognized test command result recorded for this turn."));
    const refresh = element("button","work-path","Check branch PR and checks");
    refresh.type = "button";
    const remote = element("div","delivery-remote");
    remote.setAttribute("role","status");
    refresh.onclick = async () => {
      refresh.disabled = true;
      remote.textContent = "Checking the current branch…";
      try {
        const evidence = await window.codefactory.deliveryEvidence();
        const lines = [];
        if (evidence.branch) lines.push("Current branch "+evidence.branch+" · "+(evidence.localHead || "no commits"));
        if (evidence.number) {
          lines.push(evidence.repository+" #"+evidence.number+" · "+evidence.state, "PR head "+evidence.head);
          if (evidence.head !== evidence.localHead) lines.push("The PR head differs from the local checkout.");
          for (const check of evidence.checks) lines.push(check.name+" · "+check.state);
          if (evidence.totalChecks > evidence.checks.length) lines.push("Showing "+evidence.checks.length+" of "+evidence.totalChecks+" checks.");
          if (!evidence.totalChecks && !evidence.notice) lines.push("No checks reported for this head.");
        }
        if (evidence.notice) lines.push(evidence.notice);
        if (evidence.checkedAt) lines.push("Checked "+new Date(evidence.checkedAt).toLocaleString());
        remote.textContent = lines.join("\n");
      } catch { remote.textContent = "Branch evidence unavailable. Refresh to try again."; }
      finally { refresh.disabled = false; refresh.textContent = "Refresh branch PR and checks"; }
    };
    group.append(refresh,remote);
    return group;
  }

  function workSummary(article, work) {
    const {files,commands}=work;
    const parts=[];
    if (files.length) parts.push(files.length + (files.length === 1 ? " file changed" : " files changed"));
    if (commands.length) parts.push(commands.length + (commands.length === 1 ? " command" : " commands"));
    const panel=element("details","turn-work");
    const summary=element("summary");
    summary.append(element("strong","",parts.length ? "Work summary" : "Delivery evidence"), element("span","work-count",parts.join(" · ")));
    panel.append(summary);
    panel.addEventListener("toggle",()=>{
      if (!panel.open || panel.childElementCount > 1) return;
      const body=element("div","work-body");
      body.append(deliverySection(commands));
      for (const file of files) {
        const path = element("button","work-path",file.path);
        path.type = "button";
        path.setAttribute("aria-controls","sideTurnReview");
        path.title = "View recorded change in Files";
        path.onclick = () => path.dispatchEvent(new CustomEvent("open-turn-file",{bubbles:true,detail:file}));
        body.append(path);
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
        if (command.jobId) {
          const open=element("button","work-path","Open output");
          open.type="button";
          open.dataset.openJob=command.jobId;
          open.setAttribute("aria-controls","jobMonitorPanel");
          heading.append(open);
        }
        body.append(heading);
        for (const stream of ["stdout","stderr"]) {
          if (!command[stream]) continue;
          const output = element("pre","work-output");
          body.append(element("div","work-stream",command.combinedOutput ? "Combined output" : stream),output);
          void renderOutputLinks(output,command[stream]);
        }
        if (command.truncated) body.append(element("div","work-stream","Output truncated"));
      }
      panel.append(body);
    });
    article.append(panel);
  }

  const restartLauncher = document.getElementById("restart");
  function restartUnavailable() { return restartLauncher.hidden || restartLauncher.disabled; }
  function setUserIndex(article,index) {
    article.dataset.messageIndex = String(index);
    if (article.dataset.restartable === "false") return;
    const restart = element("button","restart-from-here","Restart from here");
    restart.type = "button";
    restart.setAttribute("aria-haspopup","dialog");
    restart.setAttribute("aria-controls","restartDialog");
    restart.disabled = restartUnavailable();
    restart.onclick = () => openRestart(index);
    article.querySelector(".turn-author").append(restart);
  }
  function syncRestart() {
    for (const button of chat.querySelectorAll(".restart-from-here")) button.disabled = restartUnavailable();
  }

  function showUserTurn(article,text,attachments) {
    const body = article.querySelector(".turn-body");
    const promptLength = attachments?.promptLength, lengths = attachments?.sectionLengths;
    if (!Array.isArray(lengths) || !lengths.length || lengths.length > 8 ||
        !Number.isSafeInteger(promptLength) || promptLength < 0 ||
        !Number.isSafeInteger(attachments.imageNoteLength) || attachments.imageNoteLength < 0) {
      body.textContent = text;
      return;
    }
    let end = promptLength;
    const panels = [];
    for (const length of lengths) {
      const start = end ? end + 2 : 0;
      end = start + length;
      if (!Number.isSafeInteger(length) || length < 1 || end > text.length - attachments.imageNoteLength ||
          (start && text.slice(start-2,start) !== "\n\n")) {
        body.textContent = text;
        return;
      }
      const section = text.slice(start,end);
      const lineBreak = section.indexOf("\n");
      const panel = element("details","sent-attachment");
      const localHeading = attachments.headings?.[panels.length];
      const heading = typeof localHeading==="string" ? localHeading : (lineBreak < 0 ? section : section.slice(0,lineBreak));
      const contents = lineBreak < 0 ? "Image bytes were supplied for this turn only." : section.slice(lineBreak+1);
      panel.append(element("summary","",heading),element("pre","",contents));
      panels.push(panel);
    }
    // Keep any delivered conversation notes after the user's original prompt.
    body.textContent = text.slice(0,promptLength) + text.slice(end,text.length-attachments.imageNoteLength);
    article.append(...panels);
  }

  function row(label, text, prepend, index, work, attachments, restartable=true) {
    const user = label === "You";
    const article = element("article", "chat-turn");
    article.dataset.role = user ? "user" : "assistant";
    if (Number.isSafeInteger(index)) article.dataset.messageIndex = String(index);
    const body = element("div", "turn-body");
    const author = element("b", "turn-author", label);
    if (!user && brandmark) author.prepend(brandmark.cloneNode(true));
    article.append(author, body);
    let writer;
    if (user) {
      if (!restartable) article.dataset.restartable = "false";
      showUserTurn(article,text,attachments);
      if (restartable && Number.isSafeInteger(index)) setUserIndex(article,index);
    } else {
      const markdown = assistantWriter(body);
      // The rendered DOM drops Markdown delimiters and contains UI labels.
      // Preserve the original stream, including its line endings, for copying.
      let source = "";
      writer = {
        append(chunk) {
          source += chunk;
          markdown.append(chunk);
        },
        finish(summary, replyIndex) {
          markdown.finish();
          if (Number.isSafeInteger(replyIndex)) article.dataset.messageIndex = String(replyIndex);
          if (summary || (source && Number.isSafeInteger(replyIndex))) workSummary(article, summary || {files:[],commands:[]});
          if (source) {
            const actions = element("div", "reply-actions");
            actions.append(...copyControl("Copy reply", "Copy reply as Markdown", () => source));
            article.append(actions);
          }
        }
      };
      if (text) {
        writer.append(text);
        writer.finish(work,index);
      }
    }
    if (prepend) chat.prepend(article);
    else chat.append(article);
    return writer;
  }
  return {row,setUserIndex,syncRestart,showUserTurn};
}
