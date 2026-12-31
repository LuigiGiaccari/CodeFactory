// The same viewer is used by workspace tabs and confirmed external chat links.
function createDocumentPreview(container, sourceButton, onModeChange) {
  let display, sourceText, name;
  function showSource(source) {
    const rendered = !!display && !source;
    container.hidden = !rendered;
    sourceButton.hidden = !display || typeof sourceText !== "string";
    sourceButton.setAttribute("aria-pressed",String(source));
    container.replaceChildren();
    if (!rendered) return;
    if (display.kind === "markdown") {
      const article = document.createElement("article");
      article.className = "reply-markdown";
      markdownReply(article,{interactiveLinks:false,imageReference:(alt,target) => {
        let url;
        try { url = new URL(target,display.url); } catch { return alt; }
        if (url.protocol !== "cf-preview:" || url.host !== new URL(display.url).host) return alt;
        const image = document.createElement("img");
        image.loading = "lazy";
        image.alt = alt;
        image.src = url.href;
        return image;
      }}).append(sourceText,true);
      container.append(article);
    } else if (display.kind === "html") {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox","");
      frame.title = name;
      frame.src = display.url;
      container.append(frame);
    } else {
      const image = document.createElement("img");
      image.alt = name;
      image.onerror = () => { container.textContent = "Could not display this image."; };
      image.src = display.url;
      container.append(image);
    }
    container.scrollTop = 0;
  }
  sourceButton.onclick = () => {
    const source = !container.hidden;
    showSource(source);
    onModeChange?.(source);
  };
  return {
    set(result, path, source = false) {
      display = result?.display;
      name = path;
      sourceText = result?.text;
      showSource(typeof sourceText === "string" && source);
    },
    get visible() { return !container.hidden; },
  };
}
