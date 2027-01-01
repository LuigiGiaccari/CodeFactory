function actPermissionControls(by, post) {
  const categories = [
    ["read", by("permissionRead"), "reads", "read and search files"], ["edit", by("permissionEdit"), "edits", "edit files"],
    ["commands", by("permissionCommands"), "commands", "run commands"], ["mcp", by("permissionMcp"), "MCP tools", "use MCP tools"],
    ["web", by("permissionWeb"), "web searches", "search the web"],
    ["conversations", by("permissionConversations"), "conversation reads", "read other conversations"],
  ];
  const trigger = by("actPermissions"), dialog = by("actPermissionsDialog");
  const scope = by("permissionScope"), fields = by("permissionFields"), full = by("permissionFull");
  const apply = by("savePermissions"), cancel = by("cancelPermissions"), status = by("permissionStatus");
  const segmented = categories[0][1].type === "radio";
  let conversationKey, settings, previous, pending, sequence = 0;

  const edits = new Map(), custom = new Map();
  const values = () => Object.fromEntries(categories.map(([key,input])=>[key,input.checked]));
  const reset = document.createElement("button");
  reset.type="button";
  reset.textContent=segmented ? "Set all to Ask" : "Ask every time";
  reset.id="permissionReset";
  if (segmented) {
    const effect=document.createElement("small");
    effect.textContent="Confirm each action";
    reset.setAttribute("aria-label","Set all to Ask");
    reset.append(effect);
    by("permissionPresets").prepend(reset);
  }

  const review=segmented && by("permissionReview");
  const jump=review && document.createElement("div");
  if (jump) { jump.id="permissionJump";status.after(jump); }
  const compare=segmented && document.createElement("details");
  if (compare) {
    compare.id="permissionCompare";
    const title=document.createElement("summary");
    title.textContent="Compare this chat and defaults";
    compare.append(title,document.createElement("table"));
    fields.after(compare);
    let returnScroll=0;
    title.addEventListener?.("click",()=>{
      if (!compare.open) returnScroll=compare.parentElement.scrollTop;
    });
    compare.ontoggle=()=>{
      title.textContent=compare.open?"Back to permission settings":"Compare this chat and defaults";
      const body=compare.parentElement;
      if (!compare.open) {
        if (dialog.open && dialog.dataset.review===undefined && document.activeElement===title) {
          body.scrollTop=returnScroll;
          title.focus({preventScroll:true});
        }
        return;
      }
      dialog.removeAttribute("data-review");
      const compact=by("reviewPermissions");
      if (compact) compact.textContent="Review changes";
      body.scrollTop=0;
      title.focus({preventScroll:true});
    };
  }
  const restore=review && document.createElement("button");
  let savedGroup, expires, reopenUndo=false, reversing=false, undoOwner;
  const recentPermissions=new Map();
  const chatName=()=>[by("activeProjectName")?.textContent || by("location")?.textContent,
    by("sessions")?.selectedOptions?.[0]?.textContent || "New chat"].filter(Boolean).join(" / ");
  function returnToChat() {
    const saved=recentPermissions.get(undoOwner);
    if(!quickUndo || !saved || saved.until<=Date.now() || dialog.open || !settings?.current) return;
    if(categories.some(([key])=>settings.current[key]!==saved.after[key])) {
      recentPermissions.delete(undoOwner);
      return;
    }
    savedGroup={...saved,key:conversationKey};
    restore.textContent=quickUndo.textContent=saved.label;
    quickUndo.hidden=false;
    clearTimeout(expires);
    expires=setTimeout(invalidateUndo,saved.until-Date.now());
  }
  const quickUndo=review && document.createElement("button");
  function invalidateUndo() {
    clearTimeout(expires);
    savedGroup=undefined;
    if(restore) restore.hidden=quickUndo.hidden=true;
  }
  if(quickUndo) {
    quickUndo.id="permissionQuickUndo";
    quickUndo.type="button";
    quickUndo.hidden=true;
    const notice=by("checkAgain");
    if(notice?.after) notice.after(quickUndo);
    else trigger.after(quickUndo);
    quickUndo.onclick=()=>{
      if(!savedGroup || savedGroup.key!==conversationKey) return;
      reopenUndo=true;
      trigger.click();
    };
  }
  if(restore) {
    restore.id="undoSavedPermissions";
    restore.type="button";
    restore.hidden=true;
    status.after(restore);
    restore.onclick=()=>{
      if(pending || !savedGroup || edits.has(savedGroup.id)) return;
      const {id,before,after}=savedGroup;
      const active=id==="conversation"?settings.current:settings.defaults;
      if(categories.some(([key])=>active[key]!==after[key])) {
        status.textContent="Permissions changed again. Review the current settings first.";
        restore.hidden=true;
        return;
      }
      reversing=true;
      edits.set(id,before);custom.set(id,before);
      scope.value=id;showScope();
      restore.hidden=true;
      apply.click();
    };
  }
  function reviewScopes() {
    if (!review) return;
    const table=compare.querySelector("table");
    const caption=document.createElement("caption");
    table.replaceChildren(caption);
    const header=table.insertRow();
    for (const name of ["Action","This chat","Defaults"]) {
      const th=document.createElement("th");
      th.scope="col";th.textContent=name;header.append(th);
    }
    const policy=auto=>auto?"Auto":"Ask";
    const current=edits.get("conversation") || settings.current, defaults=edits.get("defaults") || settings.defaults;
    let different=0;
    for (const [key,input] of categories) {
      const row=table.insertRow();
      if (current[key]!==defaults[key]) different++;
      row.toggleAttribute("data-difference",current[key]!==defaults[key]);
      row.insertCell().textContent=by(input.id+"Label").textContent;
      for (const [id,saved] of [["conversation",settings.current],["defaults",settings.defaults]]) {
        const cell=row.insertCell(), proposal=edits.get(id);
        const changed=proposal && proposal[key]!==saved[key];
        cell.textContent=policy(saved[key])+(changed?" → "+policy(proposal[key])+" pending":"");
        cell.toggleAttribute("data-changed",!!changed);
      }
    }
    caption.textContent=different ?
      different+(different===1 ? " action differs" : " actions differ")+" from defaults" :
      "All "+categories.length+" actions match defaults";
    restore.hidden=!savedGroup || edits.has(savedGroup.id);
    review.hidden=!edits.size;
    review.replaceChildren();
    jump.replaceChildren();
    if (edits.size) {
      const compact=document.createElement("button");
      compact.type="button";compact.id="reviewPermissions";
      const label=()=>dialog.dataset.review!==undefined?"Back to settings":"Review changes";
      compact.textContent=label();
      compact.onclick=()=>{
        compare.open=false;
        dialog.toggleAttribute("data-review");
        compact.textContent=label();
        if (dialog.dataset.review!==undefined) review.parentElement.scrollTop=0;
      };
      jump.append(compact);
    } else dialog.removeAttribute("data-review");
    for (const [id,label,original] of [
      ["conversation","This chat",settings.current],
      ["defaults",settings.inheritsDefaults ? "This and future chats" : "New chats",settings.defaults]
    ]) {
      const proposed=edits.get(id);
      if (!proposed) continue;
      const group=document.createElement("div"), heading=document.createElement("strong");
      const asks=categories.filter(([key])=>!proposed[key]).map(([, ,name])=>name);
      heading.textContent=label+" · "+(!asks.length?"Full Automatic":asks.length===categories.length?"Ask every time":"Ask for "+asks.join(", "));
      group.append(heading);
      if(id==="conversation") {
        const name=document.createElement("small");
        name.textContent=chatName();
        group.append(name);
      }
      let count=0;
      for (const [key,input] of categories) {
        const row=document.createElement("div");
        row.dataset.category=key;
        if(proposed[key]===original[key]) {
          const other=id==="defaults"?"conversation":"defaults";
          const base=id==="defaults"?settings.current:settings.defaults;
          if(edits.has(other) && edits.get(other)[key]!==base[key]) {
            row.className="permission-unchanged";
            row.textContent=by(input.id+"Label").textContent+" · Unchanged · "+(original[key]?"Auto":"Ask");
            group.append(row);
          }
          continue;
        }
        count++;
        row.textContent=by(input.id+"Label").textContent+" · "+(proposed[key] ? "Ask → Auto" : "Auto → Ask");
        const undo=document.createElement("button");
        undo.type="button";
        undo.textContent="Undo";
        undo.setAttribute("aria-label","Undo "+by(input.id+"Label").textContent+" for "+label);
        undo.onclick=()=>{
          if (pending) return;
          const restored={...proposed,[key]:original[key]};
          if (categories.some(([name])=>restored[name]!==original[name])) edits.set(id,restored);
          else edits.delete(id);
          custom.set(id,restored);
          showScope();
          (review.querySelector('[data-scope="'+id+'"]') || scope).focus();
        };
        row.append(undo);
        group.dataset.scope=id;
        group.append(row);
      }
      const revert=document.createElement("button");
      revert.type="button";
      revert.textContent="Revert "+label.toLowerCase();
      revert.onclick=()=>{
        if (pending) return;
        edits.delete(id);
        custom.delete(id);
        showScope();
        scope.focus();
      };
      const changed=document.createElement("button");
      changed.type="button";
      changed.textContent=label+" · "+count;
      changed.setAttribute("aria-label","Review "+count+" changes for "+label);
      group.tabIndex=-1;
      changed.onclick=()=>{compare.open=false;group.focus();group.scrollIntoView({block:"center"});};
      jump.append(changed);
      const saveOne=document.createElement("button");
      saveOne.type="button";saveOne.className="apply-permission-group";
      saveOne.textContent=id==="conversation"?"Apply to this chat":settings.inheritsDefaults?"Apply and save as default":"Save new chat defaults";
      saveOne.onclick=()=>{
        if (pending || !edits.has(id)) return;
        scope.value=id;showScope();apply.click();
      };
      group.append(revert,saveOne);
      review.append(group);
    }
  }

  function updateTrigger() {
    trigger.hidden = !settings || by("mode").value !== "act";
    if (!settings) return;
    const enabled=categories.filter(([key])=>settings.current[key]);
    trigger.dataset.automatic = String(enabled.length === categories.length);
    const summary=!enabled.length ? "Ask every time" : enabled.length===categories.length ? "Full Automatic" :
      "Auto-allow "+enabled.map(([, , label])=>label).join(", ");
    const actions=new Intl.ListFormat("en").format(enabled.map(([, , , action])=>action));
    const name="Permissions · "+summary;
    const badge=trigger.lastElementChild;
    if (badge?.classList.contains("permission-summary")) {
      trigger.dataset.allowed=String(enabled.length);
      badge.textContent=!enabled.length ? "Ask first" : enabled.length===categories.length ? "Full auto" :
        enabled.length===1 ? "Auto "+enabled[0][2] : enabled.length+" allowed";
      trigger.setAttribute("aria-label",name);
    } else {
      trigger.textContent=name;
    }
    const help=enabled.length ? "Act can "+actions+" without asking." : "File reads and searches, edits, commands, MCP tools, web searches, and conversation reads require approval.";
    trigger.setAttribute("aria-description",help+" Open to change approval rules.");
  }
  function updateChecks() {
    const automatic = categories.filter(([, input]) => input.checked);
    const count = automatic.length;
    full.checked = count === categories.length;
    full.indeterminate = !segmented && count > 0 && !full.checked;
    if (segmented) {
      reset.setAttribute("aria-pressed",String(count===0));
      by("permissionCount").textContent=(count && !full.checked ? "Custom · " : "")+count+" automatic · "+(categories.length-count)+" ask";
      const bulkScope=by("permissionBulkScope");
      if (bulkScope) bulkScope.textContent="All "+categories.length+" actions · "+(scope.value==="conversation"?"This chat":"New chat defaults");
      for (const [key,input] of categories) {
        by(input.id+"Ask").checked=!input.checked;
        input.closest?.(".permission-row")?.toggleAttribute("data-changed",input.checked!==previous[key]);
      }
    }
    apply.disabled = !previous || !categories.some(([key, input]) => input.checked !== previous[key]);
    const summary=by("permissionSummary");
    if (segmented) {
      const actions=new Intl.ListFormat("en").format(automatic.map(([, , , action])=>action));
      summary.textContent=!count ? "Ask every time" : full.checked ? "Full Automatic · All actions" :
        "Act can "+actions+" without asking.";
    } else {
      summary.textContent=!count ? "Ask every time" : full.checked ? "All allowed" :
        "Custom · " + count + " of " + categories.length + " allowed";
    }
    if (!segmented) {status.textContent="";return;}
    if (!apply.disabled) {
      const enabled=categories.filter(([key])=>previous[key]).map(([, ,name])=>name);
      summary.textContent=(scope.value==="conversation"?"This chat":"New chat defaults")+
        " · Effective now · "+(enabled.length?"Automatic for "+new Intl.ListFormat("en").format(enabled):"Ask every time")+
        "\nAfter applying · "+summary.textContent;
    }
    reset.disabled=!count;
    if (apply.disabled) edits.delete(scope.value);
    else edits.set(scope.value,values());
    if (!full.checked) custom.set(scope.value,values());
    for (const option of scope.options ?? []) {
      option.textContent=option.textContent.replace(/ · edited$/,"")+(edits.has(option.value) ? " · edited" : "");
    }
    reviewScopes();
    const other=scope.value==="conversation" ? "defaults" : "conversation";
    const label=id=>id==="defaults" ? "new chat defaults" : "this chat";
    status.textContent=!edits.has(other) ? "" : edits.has(scope.value)
      ? "Save applies to "+label(scope.value)+" only. Changes for "+label(other)+" will stay pending."
      : "Unsaved changes for "+label(other)+". Switch scope to save.";
  }
  function showScope() {
    pending = undefined;
    previous = scope.value === "conversation" ? settings.current : settings.defaults;
    apply.textContent = scope.value === "conversation" ? "Apply to this chat" :
      settings.inheritsDefaults ? "Apply and save as default" : "Save defaults";
    by("permissionScopeHint").textContent = scope.value === "conversation"
      ? "These permissions stay with this conversation when you reopen it."
      : "Save the starting permissions for new conversations across workspaces and app restarts.";
    for (const [key, input] of categories) input.checked = (edits.get(scope.value) || previous)[key];
    scope.disabled = fields.disabled = cancel.disabled = false;
    updateChecks();
  }
  function waitFor(state) {
    pending = {state, ticket:"permissions-" + ++sequence};
    scope.disabled = fields.disabled = apply.disabled = true;
    cancel.disabled = state === "saving";
    status.textContent = state === "saving" ? "Saving permissions…" : "Loading permissions…";
    return pending.ticket;
  }

  let lastSaved="";
  trigger.onclick = () => {
    lastSaved="";
    if(quickUndo) quickUndo.hidden=true;
    if(restore) restore.hidden=true;
    edits.clear(); custom.clear();
    if (compare) {compare.open=false;dialog.removeAttribute("data-review");jump.replaceChildren();}
    if (review) review.hidden=true;
    for (const option of scope.options ?? []) option.textContent=option.textContent.replace(/ · edited$/,"");
    previous = undefined;
    by("permissionSummary").textContent = "";
    apply.textContent = "Apply";
    const ticket = waitFor("loading");
    dialog.showModal();
    post("getActPermissions", {conversationKey, ticket});
  };
  scope.onchange = showScope;
  for (const [, input] of categories) {
    input.onchange = updateChecks;
    if (segmented) by(input.id+"Ask").onchange = updateChecks;
  }
  full.onchange = () => {
    const restore=custom.get(scope.value);
    for (const [key,input] of categories) input.checked = full.checked || !!restore?.[key];
    updateChecks();
  };
  reset.onclick=()=>{
    for (const [,input] of categories) input.checked=false;
    updateChecks();
  };
  const leave=segmented && by("permissionLeave");
  function confirmLeave() {
    if (!edits.size || !leave?.showModal) return false;
    const names=[edits.has("conversation") && "this chat",edits.has("defaults") && "new chat defaults"].filter(Boolean);
    by("permissionLeaveScope").textContent="Unsaved changes for "+names.join(" and ")+". "+(lastSaved?lastSaved+" will stay in effect.":"No permissions will be applied.");
    const details=by("permissionDiscardList");
    details.replaceChildren(...Array.from(review.children,group=>{
      const section=document.createElement("section");
      for (const row of group.children) if (row.tagName!=="BUTTON" && row.className!=="permission-unchanged") {
        const copy=row.cloneNode(true);
        copy.querySelector("button")?.remove();
        section.append(copy);
      }
      return section;
    }));
    by("discardPermissions").onclick=()=>{leave.close();dialog.close();};
    leave.showModal();
    return true;
  }
  cancel.onclick = () => {if (!confirmLeave()) dialog.close();};
  dialog.oncancel = event => { if (pending?.state === "saving" || confirmLeave()) event.preventDefault(); };
  apply.onclick = () => {
    if (apply.disabled) return;
    const permissions = Object.fromEntries(categories.map(([key, input]) => [key, input.checked]));
    const ticket = waitFor("saving");
    post("setActPermissions", {scope:scope.value, permissions, previousPermissions:previous,
      draftModel:by("models").value, conversationKey, ticket});
  };
  return message => {
    if (message.type === "clear" || (["location", "ready", "running"].includes(message.type) && conversationKey !== message.conversationKey)) {
      invalidateUndo();
      reopenUndo=false;
      conversationKey = message.conversationKey;
      if (leave?.open) leave.close();
      if (dialog.open) dialog.close();
      if (message.type !== "running") settings = undefined;
    }
    if (message.type === "running" && dialog.open) {if (leave?.open) leave.close();dialog.close();}
    if(message.type==="location") undoOwner=message.draftKey;
    if(message.type==="deletedChatDraft") recentPermissions.delete(message.draftKey);
    if (message.type === "ready") {
      settings = message.actPermissions;
      returnToChat();
    }
    if (message.type === "actPermissions" && message.conversationKey === conversationKey) {
      settings = message;
      if (dialog.open && pending && message.ticket === pending.ticket) {
        if (pending.state === "saving") {
          const scopeName=scope.value==="conversation"?"this chat":settings.inheritsDefaults?"this and future chats":"new chats";
          const saved=edits.get(scope.value) || values();
          const receipt=categories.filter(([key])=>previous[key]!==saved[key])
            .map(([key,,label])=>label+" "+(saved[key]?"Auto":"Ask")).join(", ");
          lastSaved="Saved permissions for "+scopeName+" ("+receipt+")";
          if(restore) {
            invalidateUndo();
            savedGroup={key:conversationKey,id:scope.value,before:{...previous},after:{...saved}};
            const previousName=categories.every(([key])=>previous[key]) ? "Full Automatic" :
              categories.every(([key])=>!previous[key]) ? "Ask every time" :
                categories.filter(([key])=>previous[key]).map(([,,label])=>label).join(", ")+" automatic";
            restore.textContent=(reversing?"Reapply ":"Undo · restore ")+previousName+" to "+scopeName;
            if(undoOwner && scope.value==="conversation") {
              const key=undoOwner, entry={...savedGroup,label:restore.textContent,until:Date.now()+30000};
              recentPermissions.set(key,entry);
              setTimeout(()=>{if(recentPermissions.get(key)===entry) recentPermissions.delete(key);},30000);
            }
            reversing=false;
            expires=setTimeout(invalidateUndo,30000);
            if(edits.size<=1 && scope.value==="conversation") {
              quickUndo.textContent=restore.textContent;
              quickUndo.hidden=false;
            }
          }
          edits.delete(scope.value);
          if (!edits.size) dialog.close();
          else {
            scope.value=edits.keys().next().value;
            dialog.removeAttribute("data-review");
            showScope();
            const remaining=categories.filter(([key])=>previous[key]!==edits.get(scope.value)?.[key]).length;
            status.textContent="Saved for "+scopeName+(savedGroup?.id==="conversation"?" · "+chatName():"")+" · "+receipt+
              ".\n"+remaining+" pending for "+(scope.value==="conversation"?"this chat":"new chats")+". Review separately before saving.";
            if(restore && savedGroup?.id==="conversation") restore.textContent+=" · "+chatName();
            if (compare) compare.open=false;
            scope.focus();
          }
        }
        else {
          if(savedGroup && categories.some(([key])=>(savedGroup.id==="conversation" ? settings.current : settings.defaults)[key]!==savedGroup.after[key])) invalidateUndo();
          scope.value = settings.inheritsDefaults ? "defaults" : "conversation";
          by("permissionDefaults").textContent = settings.inheritsDefaults
            ? "This and future conversations" : "Defaults for new conversations";
          showScope();
          scope.focus();
          if(reopenUndo) {
            reopenUndo=false;
            if(savedGroup) restore.click();
            else status.textContent="Undo is no longer available. Review current permissions.";
          }
        }
      }
    }
    if (message.type === "error" && dialog.open && pending && message.ticket === pending.ticket) {
      cancel.disabled = false;
      status.textContent = message.message;
      pending = undefined;
    }
    if (["clear", "location", "ready", "workflowState", "actPermissions"].includes(message.type)) updateTrigger();
  };
}
