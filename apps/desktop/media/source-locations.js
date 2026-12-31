// Match compiler locations and stack frames. Keep punctuation and all other
// output intact. A candidate only becomes interactive after the host finds it.
function outputLocations(text) {
  const locations = [];
  const quoted = String.raw`"([^"\r\n]+)"|'([^'\r\n]+)'`;
  // Stack frames and quoted diagnostics may enclose a location containing spaces.
  const framedPath = String.raw`(?:[^():"'\x60\r\n]|\([^():\r\n]*\))+`;
  const frame = String.raw`[("'\x60]((?:[a-z]:[\\/])?${framedPath})(?=:\d+(?::\d+)?[)"'\x60])`;
  // Keep balanced route groups and dynamic segments inside an unquoted filename.
  const barePath = String.raw`(?:[^\s:;=<>()\[\]{}"',]|\([^():\s]*\)|\[[^\[\]:\s]*\])+`;
  const token = String.raw`((?:file:\/\/\/?)?(?:[a-z]:[\\/])?${barePath})`;
  // V8 emits unquoted absolute paths, including spaces, in named and anonymous frames.
  const stack = String.raw`^[\t ]*at (?:[^\r\n]*? \(|(?:async )?)((?:file:\/\/|[a-z]:[\\/]|[\\/])[^\r\n]+?)(?=:\d+:\d+\)?[\t ]*\r?$)`;
  const diagnostic = String.raw`(?:^|[\s(\[{=])(?:${quoted}|${frame}|${token})`;
  const pattern = new RegExp(String.raw`(?:${diagnostic}|${stack}):(\d+)(?::(\d+))?(?=$|[\s:;)\]},"'\x60]|\.(?:\s|$))`,"gim");
  for (const match of text.matchAll(pattern)) {
    const [,doubleQuoted,singleQuoted,framed,bare,absolute,lineText,columnText] = match;
    const path = doubleQuoted ?? singleQuoted ?? framed ?? bare ?? absolute;
    const line = Number(lineText), column = columnText === undefined ? undefined : Number(columnText);
    if (path.length > 4096 || !Number.isSafeInteger(line) || line < 1 ||
        (column !== undefined && (!Number.isSafeInteger(column) || column < 1))) continue;
    const end = match.index + match[0].length;
    const length = path.length + (doubleQuoted || singleQuoted ? 2 : 0) + 1 + lineText.length + (columnText ? columnText.length+1 : 0);
    locations.push({start:end-length,end,path,line,column});
  }
  return locations;
}

function createOutputLinks(api) {
  let workspaceKey;
  const versions = new WeakMap();
  api.onMessage(message => {
    if (message.type === "location") workspaceKey = message.workspaceKey;
  });
  return async function render(container,text,folder,highlight) {
    const key = workspaceKey, version = (versions.get(container) || 0)+1;
    versions.set(container,version);
    function appendText(parent,start,end) {
      if (end<=start) return;
      if (!highlight || start>=highlight.end || end<=highlight.start) {
        parent.append(text.slice(start,end));
        return;
      }
      const left=Math.max(start,highlight.start), right=Math.min(end,highlight.end);
      const mark=document.createElement("mark");
      mark.textContent=text.slice(left,right);
      parent.append(text.slice(start,left),mark,text.slice(right,end));
    }
    const previous = container.textContent;
    if (highlight) {
      container.replaceChildren();
      appendText(container,0,text.length);
    } else if (previous && text.startsWith(previous)) container.append(text.slice(previous.length));
    else container.textContent = text;
    if (!key) return;
    const refs = outputLocations(text);
    if (folder) {
      for (const ref of refs) {
        if (!/^(?:[\\/]|[a-z]:|file:)/i.test(ref.path))
          ref.path = folder + "/" + ref.path.replace(/^\.[\\/]/,"");
      }
    }
    const paths = [...new Set(refs.map(ref => ref.path))];
    if (!paths.length) return;
    const resolved = new Map();
    const current = () => workspaceKey === key && versions.get(container) === version && container.isConnected && container.textContent === text;
    try {
      for (let start=0; start<paths.length; start+=128) {
        const pairs = await api.files({action:"resolveLocations",paths:paths.slice(start,start+128),workspaceKey:key});
        if (!current()) return;
        for (const [raw,path] of pairs) resolved.set(raw,path);
      }
    }
    catch { return; }
    if (!resolved.size) {
      if (!highlight) container.textContent = text;
      return;
    }
    const fragment = document.createDocumentFragment();
    const previousFocus = container.contains(document.activeElement) ? document.activeElement.dataset.offset : undefined;
    let offset = 0, restoreFocus;
    for (const ref of refs) {
      const path = resolved.get(ref.path);
      if (!path) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "source-location";
      appendText(button,ref.start,ref.end);
      button.title = "Open " + path + " at line " + ref.line + (ref.column ? ", column " + ref.column : "");
      button.setAttribute("aria-controls","sideFilePreview");
      button.dataset.offset = String(ref.start);
      button.onclick = () => button.dispatchEvent(new CustomEvent("open-source-location",{
        bubbles:true,detail:{workspaceKey:key,path,line:ref.line,column:ref.column}
      }));
      if (button.dataset.offset === previousFocus) restoreFocus = button;
      appendText(fragment,offset,ref.start);
      fragment.append(button);
      offset = ref.end;
    }
    appendText(fragment,offset,text.length);
    container.replaceChildren(fragment);
    if (restoreFocus && document.activeElement === document.body) restoreFocus.focus({preventScroll:true});
  };
}

const renderOutputLinks = typeof window !== "undefined" && createOutputLinks(window.codefactory);
if (typeof module !== "undefined") module.exports = {outputLocations};
