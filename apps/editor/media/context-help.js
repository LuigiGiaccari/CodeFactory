// The accessible description is available even when the visual tooltip is closed.
(() => {
  const tip = document.createElement("div");
  tip.className = "context-help";
  tip.setAttribute("role", "tooltip");
  tip.popover = "manual";
  let owner, timer;
  const helpTarget = node => node instanceof Element ? node.closest("[aria-description]") : null;

  function close() {
    clearTimeout(timer);
    if (!owner) return;
    owner = undefined;
    changes.disconnect();
    sizes.disconnect();
    tip.hidePopover();
    tip.remove();
  }

  function position() {
    if (!owner) return;
    const box = owner.getBoundingClientRect();
    let message = owner.getAttribute("aria-description");
    if (!message || !box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) return close();
    // Desktop shortens related chats to their distinctive suffix. Show the
    // original title in visual help without duplicating the accessible name.
    const title = owner.id==="conversationTitle" ? owner : owner.querySelector(".side-title");
    if (title && (title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight ||
        title.querySelector(".side-title-prefix") || (title.dataset.caption && getComputedStyle(title,"::after").content!=="none") ||
        [...title.querySelectorAll(".title-words, .title-words > span")].some(part=>part.scrollWidth>part.clientWidth)))
      message = title.textContent+" · "+message;
    if (tip.textContent !== message) tip.textContent = message;
    const gap = 5, edge = 6;
    // Keep the entire suggestion readable outside the draft, even when
    // the expanded editor leaves more room below the text than above it.
    if (owner.id==="insertFollowup") {
      // Long desktop drafts dock this button in the attachment header.
      const editor=(owner.closest("#composer")?.querySelector(".prompt-editor") ||
        owner.closest(".prompt-editor") || owner).getBoundingClientRect();
      const above=editor.top-gap-edge, below=innerHeight-editor.bottom-gap-edge;
      tip.style.maxHeight=Math.max(above,below,48)+"px";
      tip.style.left=Math.max(edge,Math.min(innerWidth-edge,editor.right)-tip.offsetWidth)+"px";
      tip.style.top=Math.max(edge,above>=below ? editor.top-gap-tip.offsetHeight : editor.bottom+gap)+"px";
      return;
    }
    if (owner.id==="switchConversationTab") {
      const bottom=document.querySelector("body > header")?.getBoundingClientRect().bottom || 0;
      tip.style.left=Math.max(edge,Math.min(box.left,innerWidth-edge-tip.offsetWidth))+"px";
      tip.style.top=Math.max(bottom,box.bottom)+gap+"px";
      return;
    }
    // Keep neighboring chat rows clickable while a status tooltip is open.
    if (owner.matches(".side-session-list button[data-session-id], .attention-open") &&
        box.right + gap + tip.offsetWidth <= innerWidth - edge) {
      tip.style.left = box.right + gap + "px";
      tip.style.top = Math.max(edge,Math.min(box.top,innerHeight - edge - tip.offsetHeight)) + "px";
      return;
    }
    const left = Math.min(box.left, innerWidth - tip.offsetWidth - edge);
    const below = box.bottom + gap;
    const top = below + tip.offsetHeight <= innerHeight - edge ? below : box.top - tip.offsetHeight - gap;
    tip.style.left = Math.max(edge, left) + "px";
    tip.style.top = Math.max(edge, top) + "px";
  }
  const changes = new MutationObserver(position);
  const sizes = new ResizeObserver(position);

  function show(target) {
    clearTimeout(timer);
    if (!target?.isConnected || !target.getAttribute("aria-description") || target.id==="modelSearch" || (innerHeight<=600 && target.closest("#routerOrder"))) return close();
    if (target === owner) return;
    close();
    owner = target;
    tip.classList.toggle("suggestion-preview",owner.id==="insertFollowup");
    tip.style.maxHeight="";
    // Keep the tooltip in the same modal or menu as its control.
    (target.closest("dialog[open], :popover-open") || document.body).append(tip);
    tip.textContent = target.getAttribute("aria-description");
    tip.showPopover();
    changes.observe(target, {attributes:true, attributeFilter:["aria-description"]});
    sizes.observe(target);
    position();
  }

  document.addEventListener("pointerover", event => {
    if (event.pointerType === "touch") return;
    if (event.target === tip) return clearTimeout(timer);
    const target = helpTarget(event.target);
    if (owner && owner!==target && event.target.closest("button,input,select,textarea,a,summary")) close();
    if (!target || target === helpTarget(event.relatedTarget)) return;
    clearTimeout(timer);
    timer = setTimeout(() => show(target), 350);
  });
  document.addEventListener("pointerout", event => {
    if (event.pointerType === "touch") return;
    const target = helpTarget(event.target);
    if (event.target !== tip && (!target || target === helpTarget(event.relatedTarget))) return;
    if (event.relatedTarget === tip || (owner && owner.contains(event.relatedTarget))) return;
    clearTimeout(timer);
    // Allow time to cross the gap and read the bubble under the pointer.
    if (!owner?.matches(":focus-visible")) timer = setTimeout(close, 150);
  });
  document.addEventListener("focusin", event => {
    const target = helpTarget(event.target);
    if (!target?.matches(":focus-visible")) return close();
    // Focus can change while a menu is opening or closing. Chromium may
    // run microtasks before the popover transition has finished. Wait for
    // the next task and let another focus change cancel this request.
    clearTimeout(timer);
    timer=setTimeout(() => {
      if (target.matches(":focus-visible")) show(target);
    },0);
  });
  document.addEventListener("focusout", close);
  document.addEventListener("pointerdown", event => { if (event.target !== tip) close(); }, true);
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (owner && !owner.closest("dialog[data-dismiss-on-escape][open], [data-dismiss-on-escape]:popover-open")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    close();
  }, true);
  document.addEventListener("scroll", position, true);
  window.addEventListener("resize", position);
  window.addEventListener("blur", close);
})();
