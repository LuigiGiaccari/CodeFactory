// Consume rejected destinations, images and inline code as whole tokens so
// their contents never become separate links.
const conversationLinkPatterns = [
    /\\(?<escaped>[!-/:-@[-`{-~])/.source,
    /(?<!`)(?<ticks>`+)(?!`)(?<literal>.+?)(?<!`)\k<ticks>(?!`)/.source,
    /(?<image>!?)\[(?<label>[^\[\]\n]*)\]\((?<destination><[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)(?:[ \t]+["'][^"']*["'])?\)/.source,
    /(?<angle><[^<>\n]+>)/.source,
    /(?<![\p{L}\d_@./])(?<bare>(?:codefactory:\/\/chat\/|https?:\/\/(?:\[[0-9a-f:.]+\])?|www\.(?=[\w-]+\.))[^\s<>"'`[\]]*)/u.source,
];
const conversationPathPattern = /(?<![^\s("'“‘])(?=[\p{L}\p{N}_@%~+.-]*(?:[/\\:]|#L\d|\.[\p{L}\p{N}]))(?<path>(?:file:\/\/\/(?:[a-z]:\/)?|[a-z]:[/\\]|\/|\.\/)?[\p{L}\p{N}_@%~+.-]+(?:[/\\][\p{L}\p{N}_@%~+.-]+)*(?:(?::|#L)[1-9]\d*)?)(?=$|[.\s,!?;)"'’”])/u.source;

function conversationLinkTarget({destination, angle, bare}) {
  if (destination) return destination.replace(/^<|>$/g, "");
  if (angle) return angle.slice(1, -1);
  if (!bare) return;
  let target = bare.replace(/[.,!?;:]+$/, "");
  const extraClosers = target.split(")").length - target.split("(").length;
  if (extraClosers > 0) {
    const trailing = /\)+$/.exec(target);
    if (trailing) target = target.slice(0, -Math.min(extraClosers, trailing[0].length));
  }
  return target;
}

function conversationWebURL(destination) {
  if (/^www\.[\w-]+\./i.test(destination)) destination = "https://" + destination;
  if (!destination || !/^https?:\/\//i.test(destination) || destination.length > 8192 || /[\\\s\p{Cc}]/u.test(destination)) return;
  let url;
  try { url = new URL(destination); } catch { return; }
  if (!url.hostname || url.username || url.password) return;
  return url.href;
}

function conversationWebLink(destination) {
  const href = conversationWebURL(destination);
  if (!href) return;
  const link = document.createElement("a");
  link.href = href;
  link.title = href + "\nShift+click to choose a browser";
  link.rel = "noopener noreferrer";
  link.onclick = event => {
    event.preventDefault();
    link.dispatchEvent(new CustomEvent("open-chat-link", {bubbles:true,detail:{url:href, choose:event.shiftKey}}));
  };
  link.onauxclick = event => { if (event.button === 1) link.onclick(event); };
  return link;
}

const promptLinks = new RegExp([...conversationLinkPatterns,conversationPathPattern].join("|"), "giu");
function conversationFileTarget(destination, implicit) {
  if (!destination || destination.length > 4096) return;
  const uri = /^file:\/\/\//i.test(destination);
  let name = destination;
  if (!implicit && !uri) {
    try { name = decodeURIComponent(name); } catch { return; }
  }
  const suffix = /(?::|#L)([1-9]\d*)$/.exec(name);
  const line = suffix ? Number(suffix[1]) : undefined;
  if (line && (!Number.isSafeInteger(line) || line > Number.MAX_SAFE_INTEGER - 128)) return;
  const path = (suffix ? name.slice(0,suffix.index) : name).replaceAll("\\","/");
  const absolute = uri || /^(?:[a-z]:)?\//i.test(path);
  const local = path.replace(/^file:\/\/\//i,"").replace(/^\/?(?:[a-z]:)?\//i,"").replace(/^\.\//,"");
  if (path.startsWith("//") || !local || /[:<>"|?*#\p{Cc}]/u.test(local) ||
      local.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) return;
  if (implicit && (!/^[\p{L}\p{N}_@%~+. ()/[\]-]+$/u.test(local) ||
      local.split("/").some(part=>part.trim()!==part) ||
      (!absolute && !line && !path.includes("/") && !/^[\p{L}\p{N}_. -]+\.\p{L}[\p{L}\p{N}_-]*$/u.test(local)))) return;
  return {path,line,absolute};
}

function conversationFileControl(label, target) {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "reply-file";
  control.textContent = label;
  control.title = "Open " + target.path + (target.line ? " at line " + target.line : "");
  control.onclick = () => control.dispatchEvent(new CustomEvent("open-chat-file",{bubbles:true,detail:target}));
  return control;
}

let nextPromptId=0;
function foldPrompt(article,body,text) {
  article.querySelector(".prompt-disclosure")?.remove();
  if (text.length<=1200 && text.split(/\r\n?|\n/,12).length<12) return;
  // Keep the text nodes (including live links) searchable and selectable.
  // Use source offsets so folding never changes the text copied from the turn.
  let cut=text.slice(0,420).match(/^(?:[^\r\n]*(?:\r\n?|\n|$)){1,5}/)[0].trimEnd().length;
  if (cut===420) {
    const lastSpace=text.slice(0,cut).search(/\s+\S*$/u);
    if (lastSpace>0) cut=lastSpace;
    else if (/[\uD800-\uDBFF]/.test(text[cut-1])) cut--;
  }
  const tail=document.createElement("span");
  tail.className="prompt-tail";
  let offset=0;
  for (const node of [...body.childNodes]) {
    const end=offset+node.textContent.length;
    if (offset>=cut) tail.append(node);
    else if (end>cut && node.nodeType===Node.TEXT_NODE) tail.append(node.splitText(cut-offset));
    else if (end>cut && offset>0) tail.append(node);
    offset=end;
  }
  if (!tail.textContent) return;
  tail.id="transcript-prompt-tail-"+ ++nextPromptId;
  const toggle=document.createElement("button");
  toggle.className="prompt-disclosure";
  toggle.type="button";
  toggle.setAttribute("aria-controls",tail.id);
  function setExpanded(expanded) {
    tail.hidden=!expanded;
    toggle.setAttribute("aria-expanded",String(expanded));
    toggle.textContent=expanded ? "Show less" : "Show full prompt";
  }
  toggle.onclick=()=>setExpanded(tail.hidden);
  tail.addEventListener("reveal-prompt",()=>setExpanded(true));
  body.append(tail);
  body.after(toggle);
  setExpanded(false);
}

function showConversationPrompt(body, text, fileReference, article) {
  body.replaceChildren();
  let start = 0, offset = 0, fence;
  if (fileReference || /(?:https?|codefactory):\/\/|www\./i.test(text)) {
    for (const line of text.split(/(?<=\n)/)) {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      } else if (marker) {
        fence = marker[1];
      } else if (!/^(?: {4}|\t)/.test(line)) {
        for (const match of line.matchAll(promptLinks)) {
          if (match.groups.image) continue;
          const {bare,path,literal} = match.groups;
          const target = conversationLinkTarget(match.groups) ?? path?.replace(/[.]+$/,"") ?? literal;
          // Keep the prompt verbatim, including Markdown punctuation, for selection and copying.
          const label = bare || path ? target : match[0];
          const link = conversationWebLink(literal ? undefined : target) ||
            (!literal && conversationCitationLocation(target) && conversationCitation(label,target)) ||
            (target && fileReference?.(label,target,!!(path || literal || match.groups.angle)));
          if (!link) continue;
          const at = offset + match.index;
          link.textContent = label;
          body.append(text.slice(start, at), link);
          start = at + label.length;
        }
      }
      offset += line.length;
    }
  }
  body.append(text.slice(start));
  if (article) foldPrompt(article,body,text);
}

function conversationCitationLocation(target) {
  const found = /^codefactory:\/\/chat\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\/(0|[1-9]\d*))?$/i.exec(target);
  if (!found || (found[2] !== undefined && !Number.isSafeInteger(Number(found[2])+1))) return;
  return {sessionId:found[1].toLowerCase(),...(found[2] !== undefined && {focusIndex:Number(found[2])})};
}

// Append model output through DOM APIs. The current line is provisional until
// its newline arrives; completed blocks and their keyboard focus stay intact.
function markdownReply(body, { fileReference, imageReference, codeBlock = editorCodeBlock, tableControls, decorateCell, headingOffset = 0, interactiveLinks = true, sourceBlock,
    element = name => document.createElement(name), webLink = conversationWebLink, citation = (label,target)=>conversationCitation(label,target) } = {}) {
  const tokens = new RegExp([
    ...conversationLinkPatterns,
    /(?<marks>\*{1,3}|~~|(?<![\p{L}\d_])_{1,3})(?!\s)(?<content>.+?)(?<!\s)\k<marks>(?![\p{L}\d_])/u.source,
    conversationPathPattern,
  ].join("|"), "giu");

  let sourceLine=0;
  function inline(parent, text, depth = 0, links = interactiveLinks) {
    if (depth >= 8) { parent.append(text); return; }
    let start = 0;
    for (const match of text.matchAll(tokens)) {
      parent.append(text.slice(start, match.index));
      const {escaped, ticks, literal, image, label, angle, bare, marks, content, path} = match.groups;
      const raw = match[0];
      if (escaped) parent.append(escaped);
      else if (ticks) {
        const code = element("code");
        const value = /^ .+ $/.test(literal) && literal.trim() ? literal.slice(1, -1) : literal;
        code.append((links && fileReference?.(value, value, true)) || value);
        parent.append(code);
      } else if (label !== undefined) {
        const target = conversationLinkTarget(match.groups);
        const anchor = links && !image && webLink(target);
        if (image && imageReference) parent.append(imageReference(label,target) || raw);
        else if (anchor) { inline(anchor, label, depth + 1, false); parent.append(anchor); }
        else if (links && !image) {
          parent.append(citation(label, target) || fileReference?.(label, target, false) || raw);
        } else if (!interactiveLinks && !image) inline(parent, label, depth + 1, false);
        else parent.append(raw);
      } else if (angle || bare) {
        const target = conversationLinkTarget(match.groups);
        const anchor = links && (webLink(target) || (conversationCitationLocation(target) && citation(target,target)));
        if (anchor) {
          anchor.textContent = target;
          parent.append(anchor, bare ? bare.slice(target.length) : "");
        } else parent.append((links && angle && fileReference?.(target,target,true)) || raw);
      } else if (marks) {
        const node = element(marks === "~~" ? "del" : marks.length === 1 ? "em" : "strong");
        if (marks.length === 3) {
          const italic = element("em");
          inline(italic, content, depth + 1, links);
          node.append(italic);
        } else inline(node, content, depth + 1, links);
        parent.append(node);
      } else {
        const target = path.replace(/[.]+$/,"");
        const ref = links && fileReference?.(target,target,true);
        if (ref) parent.append(ref,path.slice(target.length));
        else parent.append(raw);
      }
      start = match.index + raw.length;
    }
    parent.append(text.slice(start));
  }

  function cells(text, keepEscapes=false) {
    const row = text.trim();
    const values = [];
    let field = "";
    for (let index = row.startsWith("|") ? 1 : 0; index < row.length; index++) {
      const character = row[index];
      if (character === "\\" && index + 1 < row.length) {
        const next = row[++index];
        field += !keepEscapes && next === "|" ? "|" : "\\" + next;
      } else if (character === "|") {
        values.push(field.trim());
        field = "";
        if (index === row.length - 1) return values;
      } else field += character;
    }
    values.push(field.trim());
    return values;
  }

  // Some replies arrive with spaces in place of table newlines. Recover only
  // complete, pipe-bounded rows whose widths agree with the delimiter row.
  function foldedTable(text) {
    const end = text.trimEnd().length - 1;
    if (text[end] !== "|") return;
    const boundary = /\|[ \t]+(?=\|[ \t]*:?-+:?[ \t]*\|)/.exec(text);
    if (!boundary) return;
    const pipes = [];
    for (const token of text.matchAll(/\\.|(\|)/g)) {
      if (token[1]) pipes.push(token.index);
    }
    const width = pipes.indexOf(boundary.index);
    const stride = width + 1; // Each row has an opening and a closing pipe.
    if (width < 1 || pipes.at(-1) !== end || pipes.length < 3 * stride || pipes.length % stride) return;
    const prefix = text.slice(0, pipes[0]);
    if (prefix && !/[ \t]$/.test(prefix)) return;
    const rows = [];
    for (let start = 0; start < pipes.length; start += stride) {
      if (start && !/^[ \t]+$/.test(text.slice(pipes[start - 1] + 1, pipes[start]))) return;
      rows.push(text.slice(pipes[start], pipes[start + width] + 1));
    }
    if (!cells(rows[1]).every(value => /^:?-+:?$/.test(value))) return;
    return {prefix:prefix.trimEnd(), rows};
  }

  function tableRow(container, tag, values, alignments) {
    const row = element("tr");
    container.append(row);
    for (const [index, alignment] of alignments.entries()) {
      const cell = element(tag);
      if (tag === "th") cell.scope = "col";
      if (alignment && alignment!=="left") cell.className = "align-" + alignment;
      inline(cell, values[index] || "");
      if (tag === "td" && decorateCell) decorateCell(cell,container.parentElement.tHead.rows[0].cells[index]);
      if (tag==="td" && /^[(+−-]?[\p{Sc}]?\s*\d[\d,.'\u202f]*(?:%|\))?$/u.test(cell.textContent))
        cell.dataset.numeric=alignment || "auto";
      row.append(cell);
    }
  }

  function blocks(container, depth = 0) {
    let paragraph, headerCandidate, table, quote, fence, indentedCode, hardBreak;
    const lists = [];

    function paragraphLine(text, ending) {
      const previousLength = paragraph?.childNodes.length;
      if (!paragraph) {
        paragraph = element("p");
        container.append(paragraph);
      } else {
        paragraph.append(hardBreak ? element("br") : " ");
      }
      headerCandidate = text.includes("|") ? {text, ending, previousLength} : undefined;
      hardBreak = /(?: {2,}|(?<!\\)\\)$/.test(text);
      sourceBlock?.(paragraph,sourceLine);
      inline(paragraph, hardBreak ? text.replace(/(?: {2,}|\\)$/, "") : text);
    }

    function line(text, ending) {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
      if (fence) {
        if (marker && marker[1][0] === fence.marker[0] && marker[1].length >= fence.marker.length && !marker[2].trim()) fence = undefined;
        else fence.code.appendLine(text + ending);
        return;
      }
      const quoted = /^ {0,3}>[ \t]?(.*)$/.exec(text);
      if (quoted && depth < 8) {
        if (!quote) {
          const block = element("blockquote");
          container.append(block);
          quote = blocks(block, depth + 1);
        }
        quote.line(quoted[1], ending);
        paragraph = headerCandidate = table = indentedCode = undefined;
        lists.length = 0;
        return;
      }
      quote = undefined;
      if (table) {
        if (text.includes("|") && !marker) {
          tableRow(table.body, "td", cells(text), table.alignments);
          table.source?.push(text + ending);
          return;
        }
        table = undefined;
      }
      if (headerCandidate && text.includes("-") && /^\s*[:|\s-]+\s*$/.test(text)) {
        const dividers = cells(text), headers = cells(headerCandidate.text);
        if (dividers.length === headers.length && dividers.every(value => /^:?-{1,}:?$/.test(value))) {
          const wrapper = element("div"), grid = element("table"), head = element("thead");
          wrapper.className = "reply-table";
          wrapper.tabIndex = 0;
          wrapper.setAttribute("role", "region");
          wrapper.setAttribute("aria-label", "Table");
          table = {body:element("tbody"), alignments:dividers.map(value => value.endsWith(":") ? (value.startsWith(":") ? "center" : "right") : value.startsWith(":") ? "left" : "")};
          tableRow(head, "th", headers, table.alignments);
          grid.append(head, table.body);
          wrapper.append(grid);
          if (tableControls) {
            const source = [headerCandidate.text + headerCandidate.ending, text + ending];
            table.source = source;
            // Keep the source header, alignment row and each retained row's
            // exact delimiters, escaping and line endings for Markdown copy.
            wrapper.append(tableControls(grid, (rows,columns,numbers=false) => {
              const lines=rows ? [source[0],source[1],...rows.map((row,i)=>{
                const line=source[Number(row.dataset?.sourceRow ?? row.sectionRowIndex)+2];
                // An unterminated last source line may be moved above another row by sorting.
                return i<rows.length-1 && !/[\r\n]$/.test(line) ? line+(source[0].match(/[\r\n]+$/)?.[0] || "\n") : line;
              })] : source;
              if (!columns) return lines.join("");
              return lines.map((line,index)=>{
                const fields=cells(line,true);
                const row=rows?.[index-2];
                const number=index===0 ? "Source row" : index===1 ? "---" : Number(row?.dataset?.sourceRow ?? row?.sectionRowIndex)+1;
                return "| "+(numbers ? number+" | " : "")+columns.map(i=>fields[i] ?? "").join(" | ")+" |"+(line.match(/[\r\n]+$/)?.[0] || "");
              }).join("");
            }));
          }
          if (headerCandidate.previousLength) {
            while (paragraph.childNodes.length > headerCandidate.previousLength)
              paragraph.removeChild(paragraph.childNodes[paragraph.childNodes.length-1]);
            container.append(wrapper);
          } else paragraph.replaceWith(wrapper);
          paragraph = headerCandidate = undefined;
          return;
        }
      }
      headerCandidate = undefined;
      const underline = paragraph && /^ {0,3}(=+|-+)[ \t]*$/.exec(text);
      if (underline) {
        const level = underline[1][0] === "=" ? 1 : 2;
        const title = element("h" + Math.min(level + headingOffset, 6));
        for (const child of Array.from(paragraph.childNodes)) title.append(child);
        sourceBlock?.(title,sourceLine,paragraph);
        paragraph.replaceWith(title);
        paragraph = undefined;
        return;
      }
      if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
        paragraph = indentedCode = undefined;
        lists.length = 0;
        fence = {marker:marker[1], code:codeBlock(container, marker[2].trim().split(/\s+/, 1)[0])};
        return;
      }
      if (!text.trim()) {
        paragraph = indentedCode = undefined;
        return;
      }
      if (/^( {4}|\t)/.test(text) && !lists.length && !paragraph) {
        indentedCode ||= codeBlock(container, "");
        indentedCode.appendLine(text.replace(/^( {4}|\t)/, "") + ending);
        return;
      }
      indentedCode = undefined;
      const heading = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(text);
      const divider = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(text);
      if (heading || divider) {
        paragraph = undefined;
        lists.length = 0;
        if (divider) container.append(element("hr"));
        else {
          const title = element("h" + Math.min(heading[1].length + headingOffset, 6));
          inline(title, heading[2].replace(/\s+#+\s*$/, ""));
          sourceBlock?.(title,sourceLine);
          container.append(title);
        }
        return;
      }
      const item = /^( *)(?:([-+*])|(\d{1,9})[.)])[ \t]+(.+)$/.exec(text);
      if (item) {
        paragraph = undefined;
        const indent = item[1].length, kind = item[2] ? "ul" : "ol";
        while (lists.length && lists.at(-1).indent > indent) lists.pop();
        if (lists.at(-1)?.indent === indent && lists.at(-1).kind !== kind) lists.pop();
        if (lists.at(-1)?.indent !== indent) {
          const list = element(kind);
          if (kind === "ol" && item[3] !== "1") list.start = Number(item[3]);
          (lists.at(-1)?.entry || container).append(list);
          lists.push({indent, kind, list});
        }
        const level = lists.at(-1), entry = element("li");
        level.entry = entry;
        level.list.append(entry);
        const task = /^\[([ xX])\]\s+(.*)$/.exec(item[4]);
        if (task) {
          const check = element("input");
          check.type = "checkbox";
          check.disabled = true;
          check.checked = task[1] !== " ";
          check.setAttribute("aria-label", task[2]);
          entry.className = "reply-task";
          entry.append(check, " ");
        }
        sourceBlock?.(entry,sourceLine);
        inline(entry, task ? task[2] : item[4]);
        return;
      }
      if (lists.length && text.length - text.trimStart().length > lists.at(-1).indent) {
        lists.at(-1).entry.append(" ");
        sourceBlock?.(lists.at(-1).entry,sourceLine);
        inline(lists.at(-1).entry, text.trimStart());
        return;
      }
      lists.length = 0;
      const folded = foldedTable(text);
      if (folded) {
        const newline = ending || "\n";
        if (folded.prefix) paragraphLine(folded.prefix, newline);
        paragraphLine(folded.rows[0], newline);
        for (let index = 1; index < folded.rows.length; index++)
          line(folded.rows[index], index === folded.rows.length - 1 ? ending : newline);
        return;
      }
      paragraphLine(text, ending);
    }
    return {line, previewTarget:() => fence?.code.node || indentedCode?.node || paragraph || container};
  }

  const root = blocks(body);
  let pending = "", preview;
  return {
    append(chunk, finished = false) {
      let start = 0;
      for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
        preview?.remove();
        preview = undefined;
        pending += chunk.slice(start, end);
        const crlf = pending.endsWith("\r");
        sourceLine++;
        root.line(crlf ? pending.slice(0, -1) : pending, crlf ? "\r\n" : "\n");
        pending = "";
        start = end + 1;
      }
      const tail = chunk.slice(start);
      pending += tail;
      if (finished) {
        preview?.remove();
        preview = undefined;
        if (pending) { sourceLine++; root.line(pending, ""); }
        pending = "";
      } else if (tail) {
        if (!preview) {
          preview = document.createTextNode("");
          root.previewTarget().append(preview);
        }
        preview.appendData(tail);
      }
    },
  };
}

function editorCodeBlock(container, language) {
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
  container.append(block);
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
  return {node:code, appendLine:text => code.append(text)};
}

// Use the same block and inline grammar in the packaged host without building a browser
// document. Search only adjacent text within one rendered paragraph, cell, list item or
// code block; keep other blocks for snippet context.
function replySearchBlocks(source,tableRows) {
  class TextNode {
    childNodes = [];
    dataset = {};
    constructor(tag) { this.tag = tag; }
    append(...children) {
      for (const child of children) {
        if (typeof child !== "string") child.parent = this;
        this.childNodes.push(child);
      }
    }
    replaceWith(other) {
      const siblings = this.parent.childNodes;
      siblings[siblings.indexOf(this)] = other;
      other.parent = this.parent;
    }
    removeChild(child) { this.childNodes.splice(this.childNodes.lastIndexOf(child),1); }
    setAttribute() {} // Accessibility metadata is not message content.
    get textContent() { return this.childNodes.map(child=>typeof child === "string" ? child : child.textContent).join(""); }
    set textContent(text) { this.childNodes = [text]; }
  }
  const element = tag=>new TextNode(tag), root=element("body");
  markdownReply(root,{element,webLink:target=>conversationWebURL(target) && element("a"),
    citation:(label,target)=>conversationCitationLocation(target) && label,
    fileReference:(label,target,implicit)=>conversationFileTarget(target,implicit) && label,
    codeBlock(parent) {
      const node=element("pre");
      parent.append(node);
      return {node,appendLine:text=>node.append(text)};
    },
  }).append(source,true);
  const blocks=[];
  let previous;
  function collect(node, block) {
    if (typeof node === "string") {
      if (!node) return;
      if (previous !== block) {
        if (tableRows && block.tag==="td") {
          const row=block.parent, head=row.parent.parent.childNodes[0].childNodes[0];
          tableRows[blocks.length]=row;
          const labels=tableRows.labels??=[];
          labels[blocks.length]=head.childNodes[row.childNodes.indexOf(block)]?.textContent;
        }
        blocks.push("");
      }
      blocks[blocks.length-1]+=node;
      previous=block;
      return;
    }
    if (/^(p|li|h[1-6]|pre|th|td)$/.test(node.tag)) block=node;
    for (const child of node.childNodes) collect(child,block);
  }
  collect(root,root);
  return blocks;
}

if (typeof module !== "undefined") module.exports = {replySearchBlocks};
