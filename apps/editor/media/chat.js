function adoControls(by,post,confirmDiscard) {
  const button=by("adoSettings"),dialog=by("adoDialog"),saved=by("adoSaved"),status=by("adoStatus"),form=by("adoForm");
  const inputs={name:"adoName",collection:"adoCollection",auth:"adoAuth",patEnv:"adoPatEnv",project:"adoProject",repository:"adoRepository",version:"adoVersion"};
  const initial={auth:"pat",patEnv:"AZURE_DEVOPS_PAT",version:"7.1"};
  let rows=[],conversationKey,ticket,sequence=0,selection="",ready=false,running=false;
  let baseline, lastField, removedName;
  const undo=by("adoUndoDefaults");
  const repositoryFields=["adoCollection","adoProject","adoRepository"].map(by);
  const touched=new Set();
  function requiredFields() {
    const hint=by("adoRequired");
    if (!hint) return;
    const missing=[];
    const name=by("adoName").value.trim();
    if (!name || (!saved.value && rows.some(row=>row.name===name))) missing.push("Name");
    try {
      const url=new URL(collection.value);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash)
        missing.push("Collection URL");
    } catch {missing.push("Collection URL");}
    if (by("adoAuth").value==="pat" && !/^[a-z_]\w{0,127}$/i.test(token.value.trim())) missing.push("PAT variable name");
    if (!by("adoVersion").value.trim()) missing.push("API version");
    const fields=[
      ["Name",by("adoName"),"Choose a different connection name."],
      ["Collection URL",collection,"Use an HTTP or HTTPS address without credentials, query or fragment."],
      ["PAT variable name",token,"Enter a variable name with letters, digits or underscores, starting with a letter or underscore."],
      ["API version",by("adoVersion"),"Enter the REST API version."]
    ];
    for (const [label,field,reason] of fields) {
      const problem=by(field.id+"Problem");
      if (!problem) continue;
      const invalid=missing.includes(label), empty=!field.value.trim();
      field.previousElementSibling.querySelector(".ado-required").hidden=field.disabled;
      const show=invalid && touched.has(field);
      if (show) field.setAttribute("aria-invalid","true");
      else field.removeAttribute("aria-invalid");
      problem.textContent=show && !empty ? reason : "";
      problem.hidden=!problem.textContent;
    }
    // Retain links across focus changes so validating the previous field never cancels a click.
    if (!hint.childElementCount) {
      hint.append(document.createElement("span"));
      for (const [label,field] of fields) {
        const link=document.createElement("button");
        link.type="button";
        link.textContent=label;
        link.onclick=()=>{
          if (field.closest("details")) by("adoDefaults").open=true;
          field.focus();
        };
        hint.append(link);
      }
    }
    const hasInvalid=fields.some(([label,field])=>missing.includes(label) && field.value.trim());
    const heading=hasInvalid ? "Check" : "Missing";
    if (hint.firstChild.textContent!==heading) hint.firstChild.textContent=heading;
    fields.forEach(([label],i)=>{hint.children[i+1].hidden=!missing.includes(label);});
    hint.hidden=!missing.length;
  }
  function updateStatus() {
    requiredFields();
    status.textContent=baseline && snapshot()!==baseline ? "Unsaved changes" : "";
  }
  form.addEventListener("input",event=>{
    if (event.target===saved) return;
    if (repositoryFields.includes(event.target)) undo.hidden=true;
    updateStatus();
  });
  const snapshot=()=>JSON.stringify(Object.values(inputs).map(id=>by(id).value));
  const collection=by("adoCollection"), token=by("adoPatEnv");
  if (by("adoRequired")) {
    const validate=event=>{touched.add(event.target);requiredFields();};
    form.addEventListener("focusout",validate);
    form.addEventListener("invalid",validate,true);
    form.addEventListener("submit",()=>{
      for (const id of Object.values(inputs)) touched.add(by(id));
      requiredFields();
    },true);
  }
  let projectBase="", confirmedBase="", confirmedName="", afterSave, reviewedProject="";
  function reviewProject(project,repo) {
    if (!baseline || !repo) return;
    const [,base,,,savedProject,savedRepo]=JSON.parse(baseline);
    const key=JSON.stringify([project,repo]);
    if (project===savedProject.trim() || repo!==savedRepo.trim() || destination(base)!==destination(collection.value) || reviewedProject===key) return;
    collectionHint.hidden=false;
    collectionHint.append("Repository "+repo+" came from "+(savedProject||"the previous defaults")+". ");
    for (const clear of [true,false]) {
      const button=document.createElement("button");
      button.type="button";
      button.textContent=clear ? "Clear repository" : "Keep "+repo+" for "+(project || "this connection");
      button.onclick=()=>{
        if (clear) by("adoRepository").value="";
        else reviewedProject=key;
        showHints();updateStatus();by("adoDefaults").open=true;by("adoRepository").focus();
      };
      collectionHint.append(button);
    }
  }
  const nameHint=by("adoNameHint");
  function destination(text) {
    try {
      const url=new URL(text);
      return url.origin+url.pathname.replace(/\/+$/,"");
    } catch {return "";}
  }
  function checkName() {
    const name=by("adoName").value.trim();
    const normalize=s=>s.toLowerCase().replace(/\s+/g,"");
    const near=!saved.value && rows.find(row=>row.name!==name && normalize(row.name)===normalize(name));
    const key=JSON.stringify([name,destination(collection.value)]);
    nameHint.hidden=!near || confirmedName===key;
    if (nameHint.hidden) return;
    const keep=document.createElement("button");
    keep.type="button";
    keep.textContent="Keep distinct names";
    keep.onclick=()=>{confirmedName=key;checkName();by("adoName").focus();};
    nameHint.replaceChildren("Similar names · "+near.name+" → "+destination(near.collection)+" · "+name+" → "+
      (destination(collection.value)||"new collection")+". Try adding the project to the name. ",keep);
  }
  by("adoName").oninput=checkName;
  function projectOrigin() {
    try {
      const url=new URL(collection.value);
      return url.hostname==="dev.azure.com" ? url.origin+"/"+url.pathname.split("/")[1].toLowerCase() : url.origin;
    } catch {return "";}
  }
  const collectionHint=by("adoCollectionHint"),tokenHint=by("adoTokenHint");
  function showHints() {
    requiredFields();
    checkName();
    collectionHint.hidden=tokenHint.hidden=true;
    tokenHint.replaceChildren();
    collectionHint.replaceChildren();
    const name=token.value.trim();
    if (!token.disabled && !/^[a-z_]\w{0,127}$/i.test(name)) {
      tokenHint.hidden=false;
      tokenHint.append("Enter the variable name only, without shell syntax or a token value. ");
      const match=/^(?:\$env:|\$\{env:|\$|%)([a-z_]\w{0,63})[%}]?$/i.exec(name);
      if (match) {
        const use=document.createElement("button");
        use.type="button";
        use.textContent="Use "+match[1];
        use.onclick=()=>{token.value=match[1];updateStatus();showHints();token.focus();};
        tokenHint.append(use);
      }
    }
    let url;
    try {url=new URL(collection.value);} catch {return;}
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
    const path=url.pathname.split("/").filter(Boolean);
    const git=path.findIndex(part=>/^_(git|workitems|boards|backlogs|build|release|wiki|testplans|queries|sprints|dashboards)$/i.test(part));
    const page=git>=1 && path[git].toLowerCase()!=="_git";
    if (git<1 || !page && !path[git+1]) {
      const next=destination(collection.value), [project,repo]=repositoryFields.slice(1).map(field=>field.value.trim());
      if (!confirmedBase || next===confirmedBase || !project && !repo) return reviewProject(project,repo);
      collectionHint.hidden=false;
      collectionHint.append("From "+confirmedBase+" · Project "+(project||"unset")+" · Repository "+(repo||"unset")+". ");
      for (const clear of [false,true]) {
        const choose=document.createElement("button");
        choose.type="button";
        choose.textContent=clear ? "Clear defaults" : "Keep for "+next;
        choose.onclick=()=>{
          if (clear) by("adoProject").value=by("adoRepository").value="";
          confirmedBase=next;
          projectBase=projectOrigin();
          updateStatus();
          showHints();
          collection.focus();
        };
        collectionHint.append(choose);
      }
      return;
    }
    let project,repo;
    try {
      project=decodeURIComponent(path[git-1]);
      repo=page ? "" : decodeURIComponent(path[git+1]);
    } catch {return;}
    const shortCloudLink=url.hostname==="dev.azure.com" && git===1;
    const base=url.origin+(shortCloudLink ? "/"+path[0] : git===1 ? "" : "/"+path.slice(0,git-1).join("/"));
    if (shortCloudLink) {
      project=by("adoProject").value.trim();
      if (!project || projectBase!==projectOrigin()) {
        collectionHint.hidden=false;
        const enter=document.createElement("button");
        enter.type="button";
        enter.textContent="Enter project";
        enter.onclick=()=>{by("adoDefaults").open=true;by("adoProject").focus();};
        collectionHint.append("This link has an organization but no project. Enter the project for "+repo+" or paste its full repository URL. ",enter);
        if (project) {
          const confirm=document.createElement("button");
          confirm.type="button";
          confirm.textContent="Confirm "+project+" for "+base;
          confirm.onclick=()=>{projectBase=projectOrigin();showHints();collectionHint.querySelector("button")?.focus();};
          collectionHint.append(confirm);
        }
        return;
      }
    }
    collectionHint.hidden=false;
    const use=document.createElement("button");
    use.type="button";
    use.textContent=page ? "Use project and clear repository" : "Use repository defaults";
    use.onclick=()=>{
      const previous=repositoryFields.map(field=>field.value);
      const origin=projectBase, oldBase=confirmedBase;
      undo.onclick=()=>{
        projectBase=origin;
        confirmedBase=oldBase;
        repositoryFields.forEach((field,index)=>field.value=previous[index]);
        undo.hidden=true;
        updateStatus();
        showHints();
        collection.focus();
      };
      undo.hidden=false;
      collection.value=confirmedBase=base;
      projectBase=projectOrigin();
      by("adoProject").value=project;
      by("adoRepository").value=repo;
      by("adoDefaults").open=true;
      updateStatus();
      showHints();
      by("adoRepository").focus();
    };
    collectionHint.append("Collection · "+base+" · Project · "+project+" · Repository · "+(repo || "clear")+" ",use);
    if (page) {
      const only=document.createElement("button");
      only.type="button";
      only.textContent="Use collection only";
      only.onclick=()=>{
        // Keep the existing confirmation guard for carrying defaults across collections.
        confirmedBase ||= baseline && destination(JSON.parse(baseline)[1]);
        collection.value=base;
        by("adoDefaults").open=true;
        updateStatus();
        showHints();
        collection.focus();
      };
      collectionHint.append(" ",only);
    }
  }
  collection.oninput=token.oninput=showHints;
  by("adoProject").oninput=by("adoRepository").oninput=event=>{
    if (event.target===by("adoProject")) projectBase=projectOrigin();
    confirmedBase ||= destination(collection.value);
    showHints();
  };
  form.addEventListener("focusin",event=>{
    if (Object.values(inputs).includes(event.target.id)) lastField=event.target;
  });
  function leave(action) {
    if (!baseline || by("adoFields").disabled || baseline===snapshot()) return action();
    const focus=lastField || collection;
    focus.focus();
    const before=JSON.parse(baseline);
    const labels=["Name","Collection","Sign-in","PAT variable","Project","Repository","API version"];
    const changes=labels.flatMap((label,i)=>{
      const value=by(Object.values(inputs)[i]).value;
      if (before[i]===value) return [];
      if (i===2) {
        const method=v=>v==="windows" ? "Windows integrated" : "Personal access token";
        return [label+" · "+method(before[i])+" → "+method(value)];
      }
      if (![1,4,5,6].includes(i)) return [label];
      const show=v=>(i===1 ? destination(v) : v.trim()) || "unset";
      return [label+" · "+show(before[i])+" → "+show(value)];
    });
    if ([1,4,5].some(i=>before[i]!==by(Object.values(inputs)[i]).value)) {
      const [base,project,repo]=repositoryFields.map(field=>field.value.trim());
      changes.push("Target · "+[destination(base),project || "No default project",repo || "No default repository"].join(" / ")+
        (repo && repo===before[5] ? " (repository kept)" : ""));
    }
    confirmDiscard(dialog,"Unsaved changes to "+(by("adoName").value.trim()||"new connection")+" · "+changes.join(", "),action,
      "Discard changes",()=>{
        form.requestSubmit();
        if (by("adoFields").disabled) afterSave=action;
      });
  }
  function select(name) {
    touched.clear();
    const row=rows.find(c=>c.name===name) || initial;
    for (const [k,id] of Object.entries(inputs)) by(id).value=row[k] || "";
    saved.value=row.name || "";
    by("adoName").readOnly=!!row.name;
    by("adoRemove").disabled=by("adoTest").disabled=!row.name;
    by("adoPatEnv").disabled=row.auth==="windows";
    lastField=undefined;
    undo.hidden=true;
    baseline=snapshot();
    reviewedProject="";
    confirmedBase=destination(collection.value);
    confirmedName="";
    projectBase=projectOrigin();
    showHints();
  }
  function send(type,extra={}) {
    ticket="ado-settings-"+(++sequence);
    by("adoFields").disabled=true;
    status.textContent="";
    removedName=type==="removeAdoConnection" ? extra.entry.name : undefined;
    post(type,{conversationKey,ticket,...extra});
  }
  button.onclick=()=>{afterSave=undefined;dialog.showModal();selection="";send("getAdoSettings");};
  by("adoClose").onclick=()=>leave(()=>dialog.close());
  dialog.oncancel=event=>{event.preventDefault();by("adoClose").click();};
  saved.onchange=()=>{
    const target=saved.value;
    saved.value=by("adoName").readOnly ? by("adoName").value : "";
    leave(()=>{select(target);status.textContent="";});
  };
  by("adoAuth").onchange=()=>{token.disabled=by("adoAuth").value==="windows";showHints();};
  by("adoTest").onclick=()=>{selection=saved.value;send("testAdoConnection",{name:selection});};
  by("adoRemove").onclick=()=>{
    const name=saved.value;
    const warning=baseline!==snapshot() ? " Unsaved changes to this connection will also be lost." : "";
    confirmDiscard(dialog,"Remove the saved connection “"+name+"”?"+warning,()=>{
      selection="";
      send("removeAdoConnection",{entry:{name}});
    },"Remove connection");
  };
  form.onsubmit=event=>{
    event.preventDefault();
    showHints();
    if (!tokenHint.hidden) {token.focus();return;}
    if (!nameHint.hidden) {nameHint.querySelector("button").focus();return;}
    if (!collectionHint.hidden) {
      collectionHint.querySelector("button").focus();
      status.textContent="Check the organization and project before saving this repository link.";
      return;
    }
    const entry=Object.fromEntries(Object.entries(inputs).map(([k,id])=>[k,by(id).value.trim()]));
    if (entry.auth==="windows" && !/^[a-z_]\w{0,127}$/i.test(entry.patEnv)) delete entry.patEnv;
    const existing=rows.find(row=>row.name===entry.name);
    if (!saved.value && existing) {
      status.textContent="“"+entry.name+"” already points to "+existing.collection+
        ". Choose another name, or select the saved connection to update it.";
      by("adoName").focus();
      by("adoName").select();
      return;
    }
    selection=entry.name;
    send("saveAdoSettings",{entry:{...entry,createOnly:!saved.value}});
  };
  return message=>{
    if (message.type==="clear" || (["location","ready","running"].includes(message.type) && conversationKey!==message.conversationKey)) {
      conversationKey=message.conversationKey;
      if (message.type!=="running") ready=false;
      if (dialog.open) dialog.close();
    }
    if (message.type==="ready") ready=true;
    if (message.type==="running") running=true;
    if (message.type==="finished") running=false;
    button.disabled=!ready || running;
    if (typeof message.ticket!=="string" || !message.ticket.startsWith("ado-settings-")) return false;
    if (dialog.open && ticket===message.ticket) {
      const resume=afterSave;
      afterSave=undefined;
      by("adoFields").disabled=false;
      if (message.type==="adoSettings" && message.conversationKey===conversationKey) {
        rows=message.rows;
        saved.replaceChildren(new Option("New connection",""),...rows.map(row=>new Option(row.name,row.name)));
        // Testing a saved connection should leave unsaved fields intact.
        if (message.test && baseline!==snapshot()) saved.value=selection;
        else select(selection || rows[0]?.name);
        status.textContent=message.test ? "Signed in as "+message.test.identity+(snapshot()!==baseline ? " · Unsaved changes" : "")
          : removedName ? "Removed connection “"+removedName+"”." : message.saved ? "Saved." : "";
        if (message.saved) resume?.();
      } else status.textContent=message.message || "Could not load connections.";
    }
    return true;
  };
}

function customizationControls(by,post,estimateDraft,desktop) {
  const button=by("customizations"), dialog=by("customizationsDialog"), rows=by("resourceRows");
  const status=by("customizationsStatus"), apply=by("saveCustomizations"), refresh=by("refreshCustomizations");
  const bulk=by("toggleResourceGroup"), fields=by("resourceFields");
  const query=by("resourceFilter"), filter=by("resourceStatusFilter");
  const kinds={skill:by("showSkills"),agent:by("showAgents")};
  let key, enabled=false, locked=false, loaded=false, saving=false, kind="skill", catalog=[];
  let chosenAgent="", chosenSkills=new Set(), restoreFocus;
  let scan=0, preserveChoices=false, rescanSummary="", originalChoices, changes=[], previewId;
  const tabFilters=new Map();
  let undoStack=[], nextUndo, changedAt="";
  const lastSwitch=()=>undoStack.findLast(batch=>batch.kind===kind);
  function resourceTerms() {
    const value=query.value.trim().toLocaleLowerCase();
    if (!desktop || by("resourceSearchScope").value!=="all") return value ? [value] : [];
    return Array.from(value.matchAll(/"([^"]+)"|([^\s"]+)/g),match=>match[1] || match[2]);
  }
  const snapshot=()=>JSON.stringify([chosenAgent,...[...chosenSkills].sort()]);
  const pending=()=>originalChoices!==undefined && originalChoices!==snapshot();
  function instructionChanges(pre,previous,item) {
    const lines=text=>text ? text.split(/\r?\n/) : [];
    const before=previous?.instructions, after=item.missing ? undefined : item.instructions;
    pre.replaceChildren();
    if (previous && !item.missing) {
      for (const [field,label] of [["name","Name"],["source","Source"],["description","Description"],["tools","Tools"]]) {
        if (JSON.stringify(previous[field])!==JSON.stringify(item[field]))
          pre.append(label+" · "+(previous[field] || "None")+" → "+(item[field] || "None")+"\n");
      }
    }
    const old=lines(before), fresh=lines(after);
    const removed=line=>"- "+line, added=line=>"+ "+line;
    if (before===after) {
      pre.append("Instruction text unchanged.");
      return;
    }
    // Bound comparison cost for unusually long files. A complete replacement
    // remains inspectable even when a line-by-line alignment is impractical.
    if (old.length*fresh.length>250000 || !old.length || !fresh.length) {
      pre.append([...old.map(removed),...fresh.map(added)].join("\n"));
      return;
    }
    const width=fresh.length+1, common=new Uint32Array((old.length+1)*width);
    for (let i=old.length-1;i>=0;i--) for(let j=fresh.length-1;j>=0;j--) {
      const k=i*width+j;
      common[k]=old[i]===fresh[j] ? 1+common[k+width+1] : Math.max(common[k+1],common[k+width]);
    }
    let i=0,j=0, inChange=false;
    const headings=[];
    for (const line of fresh) headings.push(/^#{1,6}\s+/.test(line) ? line : headings.at(-1));
    function goToLine(index,link) {
      const header=by("resourcePreviewName"), title=header.textContent;
      const previous=[...pre.childNodes], top=pre.scrollTop;
      const back=document.createElement("button");
      back.type="button";
      back.textContent="Back to changes";
      back.onclick=()=>{
        header.textContent=title;
        pre.replaceChildren(...previous);
        pre.scrollTop=top;
        link.focus({preventScroll:true});
      };
      header.replaceChildren(item.source+" · Line "+(index+1)+" ",back);
      const active=document.createElement("mark");
      active.textContent=fresh[index] || " ";
      pre.replaceChildren(fresh.slice(0,index).join("\n")+(index ? "\n" : ""),active,"\n"+fresh.slice(index+1).join("\n"));
      active.scrollIntoView({block:"center"});
      pre.tabIndex=0;
      pre.focus({preventScroll:true});
    }
    while (i<old.length || j<fresh.length) {
      const k=i*width+j;
      if (old[i]===fresh[j]) {i++;j++;inChange=false;continue;}
      if (!inChange) {
        const index=Math.min(j,fresh.length-1);
        const link=document.createElement("button");
        link.type="button";
        link.textContent=(headings[index] ? headings[index]+" · " : "")+"Open line "+(index+1);
        link.onclick=()=>goToLine(index,link);
        pre.append(link,"\n");
        inChange=true;
      }
      const deletion=j===fresh.length || (i<old.length && common[k+width]>=common[k+1]);
      pre.append((deletion ? removed(old[i++]) : added(fresh[j++]))+"\n");
    }
  }
  function visitResource(item) {
    const back=by("resourceReturn"), scope=by("resourceSearchScope");
    const saved={kind,query:query.value,status:filter.value,scope:scope.value,scroll:rows.scrollTop};
    by("resourceLeave").close();
    back.hidden=false;
    back.onclick=()=>{
      kinds[saved.kind].click();
      query.value=saved.query;
      filter.value=saved.status;
      scope.value=saved.scope;
      scope.onchange();
      rows.scrollTop=saved.scroll;
      back.hidden=true;
      query.focus();
    };
    kinds[item.kind].click();
    filter.value="all";
    query.value=item.name;
    scope.value="name";
    scope.onchange();
    const target=[...rows.querySelectorAll(".resource-row")].find(row=>row.dataset.id===item.id);
    target?.querySelector("summary")?.focus();
  }
  function appliedChoices() {
    return new Set(JSON.parse(originalChoices || '[""]').filter(Boolean));
  }
  function tokenImpact(selection) {
    return catalog.filter(item=>available(item) && selection(item)).reduce((sum,item)=>sum+item.tokens,0);
  }
  function chatImpact() {
    const before=appliedChoices(), total=tokenImpact(isSelected), delta=total-tokenImpact(item=>before.has(item.id));
    if (!Number.isFinite(delta)) return "Token estimate unavailable";
    return "~"+total.toLocaleString()+" tokens in chat ("+(delta>0 ? "+" : "")+delta.toLocaleString()+")";
  }
  function compareCopies(copies) {
    const list=by("resourceReviewList");
    reviewResources("Compare copies",copies.map(item=>({item})));
    const impact=by("resourceImpact"),toggle=document.createElement("button"),total=document.createElement("span");
    impact.hidden=false;
    toggle.type="button";
    toggle.textContent="Differences";
    const update=()=>{
      const count=tokenImpact(item=>copies.includes(item) && isSelected(item));
      total.textContent=(Number.isFinite(count) ? "~"+count.toLocaleString()+" tokens from these copies" : "Estimate unavailable")+" · "+chatImpact();
    };
    update();
    impact.replaceChildren(toggle," ",total);
    let diff=false;
    const bodies=[];
    toggle.onclick=()=>{
      diff=!diff;
      toggle.textContent=diff ? "Full text" : "Differences";
      for (const [index,body] of bodies.entries()) {
        const item=copies[index],other=copies[index ? 0 : 1];
        body.replaceChildren();
        if (diff && item.instructions && other?.instructions) {
          const a=item.instructions.split(/\r?\n/), b=other.instructions.split(/\r?\n/);
          let start=0,end=a.length,stop=b.length;
          while (start<Math.min(end,stop) && a[start]===b[start]) start++;
          while (end>start && stop>start && a[end-1]===b[stop-1]) {end--;stop--;}
          if (start) body.append("… "+start+" common lines\n");
          const current=a.slice(start,end).join("\n");
          if (!current) body.append(start===stop ? "Identical instructions" : "No lines here");
          for (const part of changedWords(b.slice(start,stop).join("\n"),current)) {
            if (part.same) body.append(part.same);
            if (part.value) {
              const mark=document.createElement("mark");
              mark.textContent=part.value;
              mark.style.textDecoration="underline";
              body.append(mark);
            }
          }
          if (end<a.length) body.append("\n… "+(a.length-end)+" common lines");
        } else body.textContent=item.instructions || "No instructions available for comparison.";
        body.scrollTop=0;
      }
    };
    list.className="resource-copies";
    list.replaceChildren();
    for (const item of copies) {
      const row=document.createElement("div"), label=document.createElement("label");
      const use=document.createElement("input"), body=document.createElement("pre");
      use.type=kind==="agent" ? "radio" : "checkbox";
      use.name="compareResource";
      use.checked=isSelected(item);
      use.disabled=!!item.onDemand || !available(item) && !use.checked;
      use.onchange=()=>{
        if (kind==="agent") chosenAgent=item.id;
        else if (use.checked) chosenSkills.add(item.id);
        else chosenSkills.delete(item.id);
        checkChoices();
        render();
        update();
      };
      bodies.push(body);
      label.append(use,["Use "+item.scope,item.source,tokens(item)].join(" · "));
      body.textContent=item.instructions || "No instructions available for comparison.";
      row.append(label,body);
      list.append(row);
    }
  }
  function highlightInstructions(pre,text) {
    const terms=resourceTerms(), nav=by("resourceNavigation");
    if (!terms.length || by("resourceSearchScope").value!=="all") return;
    pre.replaceChildren();
    appendSearchHighlights(pre,text,new RegExp(terms.map(RegExp.escape).join("|"),"giu"));
    const hits=pre.querySelectorAll("mark");
    if (!hits.length) return;
    let index=0;
    const position=document.createElement("span");
    nav.hidden=false;
    nav.replaceChildren(position);
    function move(step) {
      hits[index].removeAttribute("aria-current");
      index=(index+step+hits.length)%hits.length;
      position.textContent=(index+1)+" of "+hits.length;
      hits[index].setAttribute("aria-current","true");
      hits[index].scrollIntoView({block:"nearest"});
    }
    for (const step of [-1,1]) {
      const next=document.createElement("button");
      next.type="button";
      next.textContent=step>0 ? "Next match" : "Previous match";
      next.onclick=()=>move(step);
      nav.append(next);
    }
    move(0);
  }
  function reviewResources(title,entries,action,accept) {
    const review=by("resourceReview"), list=by("resourceReviewList"), button=by("resourceAccept");
    list.className="";
    by("resourceNavigation").hidden=true;
    by("resourceReviewHeading").textContent=title;
    previewId=undefined;
    by("resourcePreview").hidden=by("resourcePreviewName").hidden=true;
    const include=new Map(), impactLabel=by("resourceImpact");
    impactLabel.hidden=!accept;
    const applied=appliedChoices(), terms=title.includes("matching") ? resourceTerms() : [];
    const scope=by("resourceSearchScope").value, nameMatch=item=>terms.every(t=>item.name.toLocaleLowerCase().includes(t));
    const narrow=document.createElement("button"), impact=document.createElement("span");
    const omitted=new Map(),groups=[],matchRows=new Map();
    const excluded=document.createElement("details"),excludedLabel=document.createElement("summary");
    excluded.append(excludedLabel);
    narrow.type="button";
    narrow.hidden=!terms.length || !entries.some(({item})=>!nameMatch(item));
    narrow.textContent="Name matches only";
    narrow.onclick=()=>{
      const restore=omitted.size>0;
      for (const {item} of entries) if (!nameMatch(item)) {
        const pick=include.get(item.id);
        if (!restore) omitted.set(item.id,pick.checked);
        pick.checked=restore && omitted.get(item.id);
        pick.disabled=!restore;
        pick.onchange();
      }
      if (restore) omitted.clear();
      for (const [id,row] of matchRows) (omitted.has(id) ? excluded : list).append(row);
      if (restore) excluded.remove();
      else {
        excludedLabel.textContent=omitted.size+" excluded · matched outside the name";
        list.append(excluded);
      }
      narrow.textContent=restore ? "Name matches only" : "Include other matches";
      updateCount();
    };
    impactLabel.replaceChildren(impact," ",narrow);
    const updateCount=()=>{
      const active=entries.filter(({item})=>include.get(item.id)?.checked);
      const eligible=entries.length-omitted.size;
      for (const {pick,subset,caption,scope} of groups) {
        const boxes=subset.filter(input=>!input.disabled), checked=boxes.filter(input=>input.checked).length;
        pick.disabled=!boxes.length;
        pick.checked=checked>0 && checked===boxes.length;
        pick.indeterminate=checked>0 && checked<boxes.length;
        caption.textContent=" "+scope+" ("+checked+"/"+boxes.length+") ";
      }
      by("resourceReviewHeading").textContent=title.replace(/matching \(\d+\)/,"matching ("+active.length+")");
      button.disabled=!active.length;
      button.textContent=action+" ("+active.length+")";
      const selected=predicate=>active.filter(({item})=>predicate(item)).length;
      impact.textContent=(terms.length ? "“"+query.value.trim()+"” · " : "")+active.length+" of "+eligible+
        " switches · "+selected(item=>applied.has(item.id))+" applied · "+selected(isSelected)+" proposed for this chat";
    };
    let activeButton;
    list.hidden=!accept && entries.length===1 && !entries[0].change;
    list.replaceChildren();
    for (const {item,change,previous} of entries) {
      const row=document.createElement("div"), name=document.createElement(isSelected(item) ? "strong" : "span");
      name.textContent=[change,item.name,item.onDemand ? "Built-in · On demand" : item.scope,item.source].filter(Boolean).join(" · ");
      if (accept) {
        const label=document.createElement("label"), pick=document.createElement("input");
        pick.type="checkbox";
        pick.checked=true;
        pick.onchange=updateCount;
        include.set(item.id,pick);
        matchRows.set(item.id,row);
        label.append(pick," ",name);
        row.append(label);
        if (applied.has(item.id) || isSelected(item)) row.append(" · "+(applied.has(item.id) ?
          isSelected(item) ? "Applied and proposed" : "Applied only" : "Pending addition")+
          (action==="Disable" ? " · will be inactive" : ""));
        for (const term of terms) {
          const source=Object.entries({name:item.name,source:item.source,description:item.summary || item.description,instructions:item.instructions})
            .find(([key,value])=>(scope==="all" || scope===key) && value?.toLocaleLowerCase().includes(term));
          if (!source) continue;
          const [field,value]=source,index=value.toLocaleLowerCase().indexOf(term);
          const excerpt=document.createElement("small");
          excerpt.style.display="block";
          excerpt.append(field+" · "+(index>32 ? "…" : ""));
          appendSearchHighlights(excerpt,value.slice(Math.max(index-32,0),index+term.length+52),new RegExp(RegExp.escape(term),"giu"));
          row.append(excerpt);
        }
      } else row.append(name);
      if (!accept && !item.missing) {
        const open=document.createElement("button");
        open.type="button";
        open.textContent="Read instructions";
        open.onclick=()=>{
          by("resourceNavigation").hidden=true;
          activeButton?.setAttribute("aria-pressed","false");
          activeButton=open;
          open.setAttribute("aria-pressed","true");
          by("resourcePreviewName").hidden=false;
          by("resourcePreviewName").textContent=[item.name,item.scope,item.source].join(" · ");
          previewId=item.id;
          const pre=by("resourcePreview");
          pre.hidden=false; pre.textContent="Loading…";
          post("previewCustomization",{conversationKey:key,scan:++scan,id:item.id,kind:item.kind,revision:item.revision});
        };
        row.append(" ",open);
      }
      if (!accept && change && (previous?.instructions || item.instructions)) {
        const compare=document.createElement("button");
        compare.type="button";
        compare.textContent="Changed lines";
        compare.onclick=()=>{
          previewId=undefined;
          by("resourceNavigation").hidden=true;
          activeButton?.setAttribute("aria-pressed","false");
          activeButton=compare;
          compare.setAttribute("aria-pressed","true");
          by("resourcePreviewName").hidden=false;
          by("resourcePreviewName").textContent=[item.name,item.scope,item.source].join(" · ")+" · − Removed / + Added";
          const pre=by("resourcePreview");
          pre.hidden=false;
          instructionChanges(pre,previous,item);
          pre.scrollTop=0;
          pre.scrollIntoView({block:"nearest"});
        };
        row.append(" ",compare);
      }
      list.append(row);
    }
    button.hidden=!accept;
    if (accept) {
      const scopes=new Set(entries.map(({item})=>item.scope));
      if (scopes.size>1) {
        const controls=document.createElement("div");
        for (const scope of scopes) {
          const label=document.createElement("label"), pick=document.createElement("input");
          const subset=entries.filter(({item})=>item.scope===scope).map(({item})=>include.get(item.id));
          pick.type="checkbox";
          pick.checked=true;
          pick.onchange=()=>{ for (const row of subset) if (!row.disabled) row.checked=pick.checked; updateCount(); };
          const caption=document.createElement("span");
          groups.push({pick,subset,caption,scope});
          label.append(pick,caption);
          controls.append(label);
        }
        list.prepend(controls);
      }
      updateCount();
    }
    button.onclick=()=>{
      const ids=[...include].filter(([,pick])=>pick.checked).map(([id])=>id);
      if (accept && ids.length) {review.close(); accept(ids);}
    };
    review.showModal();
    if (!accept && entries.length===1 && !entries[0].item.missing) list.querySelector("button")?.click();
  }
  function showAvailability(matches,enabled) {
    const button=by(enabled ? "resourceEnable" : "resourceDisable");
    const affected=matches.filter(item=>!item.disabled && available(item)!==enabled);
    button.hidden=!affected.length;
    const label=(enabled ? "Enable" : "Disable")+" matching ("+affected.length+")";
    button.textContent=label;
    button.onclick=()=>confirmSwitches(label,affected,enabled);
  }
  function confirmSwitches(label,affected,enabled) {
    reviewResources(label+" in this workspace?",affected.map(item=>({item})),enabled ? "Enable" : "Disable",
      ids=>setAvailability(enabled,undefined,ids,true));
  }
  const available=item=>!item.disabled && item.enabled!==false;
  const tokens=item=>Number.isFinite(item.tokens) ? "~"+item.tokens.toLocaleString()+" tokens" : "Token estimate unavailable";
  function summarize(selection) {
    const count=Number(!!selection?.agent)+(selection?.skills?.length || 0);
    actionLabel(button).textContent=count ? "Skills & agents ("+count+")" : "Skills & agents";
    button.dataset.active=String(count>0);
  }
  function scanning(value) {
    saving=value;
    apply.disabled=value || !loaded;
    fields.disabled=value || !loaded;
    refresh.disabled=value;
  }
  function catalogRequest(type,extra={}) {
    scanning(true);
    post(type,{conversationKey:key,scan:++scan,model:by("models").value,profile:by("presets").value,
      sideQuestion:by("sideQuestion").checked,includeSummary:desktop,includeInstructions:desktop,...extra});
  }
  function request(preserve) {
    preserveChoices=preserve;
    loaded=false;
    restoreFocus=undefined;
    rows.replaceChildren();
    by("resourceCount").textContent="";
    by("resourceSelected").textContent="";
    if (desktop) {
      by("resourceChatTokens").textContent="";
      delete by("resourceSelected").dataset.active;
    }
    status.textContent="Scanning for skills and agents…";
    catalogRequest("getCustomizations");
  }
  button.onclick=()=>{
    dialog.showModal();
    catalog=[];
    query.value="";
    filter.value="all";
    rescanSummary="";
    originalChoices=undefined; changes=[];
    if (desktop) {
      tabFilters.clear();
      undoStack=[]; nextUndo=undefined;
      by("resourceReturn").hidden=true;
      by("resourcePending").onclick=leave;
      by("resourceUndo").hidden=true;
      by("resourceClear").onclick=()=>{
        query.value="";
        filter.value="all";
        by("resourceSearchScope").value="name";
        by("resourceSearchScope").onchange();
        query.focus();
      };
      by("resourceUndo").onclick=()=>{
        const batch=lastSwitch();
        if (batch) setAvailability(!batch.enabled,undefined,batch.ids);
      };
      by("resourceSearchScope").value="name";
      by("resourceSearchScope").onchange=()=>{
        query.placeholder=by("resourceSearchScope").value==="name" ? "Filter by name" : "Search instructions";
        query.setAttribute("aria-label",query.placeholder);
        filterChanged();
      };
      query.placeholder="Filter by name";
      query.setAttribute("aria-label",query.placeholder);
      by("resourceChanges").onclick=()=>reviewResources("Last changes · "+changedAt,changes);
      by("resourceInactive").onclick=()=>{
        const first=catalog.find(item=>isSelected(item) && !available(item));
        if (!first) return;
        kinds[first.kind].click();
        query.value="";
        filter.value="inactive";
        filterChanged();
        rows.querySelector("summary")?.focus();
      };
      by("resourceKeep").onclick=()=>by("resourceLeave").close();
      by("resourceDiscard").onclick=()=>{by("resourceLeave").close();dialog.close();};
      by("resourceApply").onclick=()=>{by("resourceLeave").close();apply.click();};
    }
    request(false);
  };
  refresh.onclick=()=>request(loaded || preserveChoices);
  function leave() {
    if (!desktop || !pending()) return dialog.close();
    const [agent,...skills]=JSON.parse(originalChoices);
    const was=item=>item.kind==="agent" ? item.id===agent : skills.includes(item.id);
    const list=by("resourceChoiceList");
    list.replaceChildren();
    by("resourceLeaveImpact").textContent=chatImpact();
    const duplicates=new Map();
    for (const item of catalog) if (item.kind==="skill" && isSelected(item)) {
      if (!duplicates.has(item.name)) duplicates.set(item.name,[]);
      duplicates.get(item.name).push(item);
    }
    for (const [name,copies] of duplicates) {
      if (copies.length<2 || !copies.some(item=>!was(item))) continue;
      const group=document.createElement("li");
      group.textContent=name+" · All selected copies load their own instructions. Keep all or choose one. ";
      for (const copy of copies) {
        const only=document.createElement("button");
        only.type="button";
        only.textContent="Use "+copy.scope+" only";
        only.title=copy.source;
        only.onclick=()=>{
          for (const item of copies) if (item!==copy) chosenSkills.delete(item.id);
          render();
          checkChoices();
          if (!pending()) by("resourceLeave").close();
          else leave();
        };
        group.append(only);
      }
      list.append(group);
    }
    for (const item of catalog) {
      if (was(item)===isSelected(item)) continue;
      const li=document.createElement("li");
      li.textContent=[isSelected(item) ? "Add" : "Remove",item.name,item.scope,item.source,
        available(item) ? "active" : "inactive",tokens(item)].filter(Boolean).join(" · ");
      const visit=document.createElement("button");
      visit.type="button";
      visit.textContent="Show row";
      visit.onclick=()=>visitResource(item);
      const undo=document.createElement("button");
      undo.type="button";
      undo.textContent="Undo choice";
      undo.onclick=()=>{
        if (item.kind==="agent") chosenAgent=agent;
        else if (was(item)) chosenSkills.add(item.id);
        else chosenSkills.delete(item.id);
        render();
        checkChoices();
        if (!pending()) {by("resourceLeave").close();query.focus();return;}
        leave();
        list.querySelector("button")?.focus();
      };
      li.append(" ",visit," ",undo);
      list.append(li);
    }
    by("resourceApply").disabled=apply.disabled;
    if (!by("resourceLeave").open) by("resourceLeave").showModal();
  }
  by("cancelCustomizations").onclick=leave;
  if (desktop) {
    dialog.oncancel=event=>{event.preventDefault();leave();};
    dialog.onclose=()=>{
      by("resourceLeave").close();
      by("resourceReview").close();
      catalog=[];
      changes=[];
      by("resourceReviewList").replaceChildren();
      by("resourcePreview").textContent="";
      rows.replaceChildren();
    };
  }
  apply.onclick=()=>{
    if (!loaded || locked || apply.disabled) return;
    if (desktop && !pending()) { dialog.close(); return; }
    scanning(true);
    post("setCustomizations",{conversationKey:key,selection:{agent:chosenAgent,skills:[...chosenSkills]}});
  };
  function setAvailability(checked,id,ids,remember=false) {
    if (!loaded || locked || saving) return;
    nextUndo=undoStack.slice();
    const individual=desktop && id && catalog.find(item=>item.id===id);
    if (remember || individual) {
      nextUndo.push({kind,ids:individual ? [id] : ids,enabled:checked,query:query.value.trim(),
        name:individual && [individual.name,individual.scope,individual.source].join(" · ")});
      nextUndo=nextUndo.slice(-12);
    } else if (ids) nextUndo=nextUndo.filter(batch=>batch!==lastSwitch());
    restoreFocus=id ?? "all";
    status.textContent="Saving workspace availability…";
    catalogRequest("setCustomizationEnabled",{kind,enabled:checked,...(id && {id}),...(ids && {ids}),
      ...(ids && !remember && {expectedEnabled:!checked})});
  }
  bulk.onchange=()=>{
    if (!desktop) return setAvailability(bulk.checked);
    const enabled=bulk.checked;
    const affected=catalog.filter(item=>item.kind===kind && !item.disabled && available(item)!==enabled);
    render(); // Keep the switch in its saved state until the user confirms.
    if (affected.length) confirmSwitches((enabled ? "Enable" : "Disable")+" all "+kind+"s",affected,enabled);
  };
  function updateResourceCounts() {
    // When skills load on demand there is no manual selection column to count.
    const automatic=kind==="skill" && !pending() && !chosenAgent && !chosenSkills.size &&
      catalog.some(item=>item.kind==="skill" && item.onDemand && available(item)) &&
      catalog.every(item=>item.kind!=="skill" || item.onDemand || !available(item));
    by("resourceSelected").textContent=automatic ? "Skills load when needed" :
      (chosenSkills.size+Number(!!chosenAgent))+" selected";
    by("resourceActive").hidden=automatic;
    by("resourceChatTokens").textContent=automatic ? "0 tokens" : chatTokenCount;
  }
  let chatTokenCount="";
  function checkChoices() {
    const invalid=catalog.filter(item=>item.disabled && (item.id===chosenAgent || chosenSkills.has(item.id)));
    apply.disabled=saving || !loaded || invalid.length>0;
    by("resourceSelected").textContent=(chosenSkills.size+Number(!!chosenAgent))+" selected";
    if (desktop) {
      // Workspace switches are saved immediately. Only count changes to the chat selection.
      const [agent,...skills]=JSON.parse(originalChoices ?? snapshot());
      const initial=new Set(skills);
      let changes=Number(agent!==chosenAgent);
      for (const id of chosenSkills) if (!initial.has(id)) changes++;
      for (const id of initial) if (!chosenSkills.has(id)) changes++;
      apply.textContent=changes ? "Apply changes ("+changes+")" : "Done";
      apply.dataset.pending=String(changes>0);
      if (!changes) apply.disabled=saving || !loaded;
      // Disabled selections are remembered but do not load into the conversation.
      const selected=catalog.filter(item=>isSelected(item) && available(item));
      by("resourceSelected").dataset.active=String(selected.length>0);
      const breakdown=chosenSkills.size+" skill"+(chosenSkills.size===1 ? "" : "s")+" · "+Number(!!chosenAgent)+" agent"+(chosenAgent ? "" : "s");
      const applied=appliedChoices();
      by("resourceActive").textContent=(pending() ? " · "+applied.size+" applied · "+(chosenSkills.size+Number(!!chosenAgent))+" proposed" : "")+" · "+selected.length+" active"+(chosenSkills.size||chosenAgent ? " · "+breakdown : "");
      by("resourcePending").hidden=!pending();
      const inactive=catalog.filter(item=>isSelected(item) && !available(item));
      by("resourceInactive").hidden=!inactive.length;
      const counts=[];
      for (const [type,tab] of Object.entries(kinds)) {
        const n=inactive.filter(item=>item.kind===type).length;
        if (n) {
          tab.dataset.inactive=String(n);
          counts.push(n+" inactive "+type+(n===1 ? "" : "s"));
        } else delete tab.dataset.inactive;
      }
      by("resourceInactive").textContent="Review "+counts.join(" · ");
      const total=selected.reduce((sum,item)=>sum+item.tokens,0);
      chatTokenCount=Number.isFinite(total)
        ? (total ? "~"+total.toLocaleString() : "0")+" tokens in chat"
        : "Token estimate unavailable";
      updateResourceCounts();
    }
    status.textContent=[rescanSummary,invalid.length ? "Unavailable selections: "+invalid.map(item=>item.name).join(", ")+
      ". Change or clear these choices before applying." : ""].filter(Boolean).join(" ");
  }
  function updateCatalog(items,reportChanges) {
    const previous=new Map(catalog.map(item=>[item.id,item]));
    const next=new Set(items.map(item=>item.id));
    if (reportChanges) {
      const added=items.filter(item=>!previous.has(item.id) || previous.get(item.id).missing).length;
      const removed=catalog.filter(item=>!item.missing && !next.has(item.id)).length;
      const lastChanges=changes;
      changes=[];
      const removedItems=catalog.filter(old=>!old.missing && !next.has(old.id));
      const addedItems=items.filter(item=>!previous.has(item.id));
      const same=(a,b)=>a.kind===b.kind && a.scope===b.scope && a.name===b.name &&
        a.instructions && a.instructions===b.instructions;
      const moved=new Set();
      for (const item of items) {
        const old=previous.get(item.id);
        if (!old || old.missing) {
          const candidates=removedItems.filter(entry=>same(entry,item));
          if (!old && candidates.length===1 && addedItems.filter(entry=>same(entry,item)).length===1) {
            moved.add(candidates[0].id);
            changes.push({item,previous:candidates[0],change:"Moved"});
          } else changes.push({item,change:"Added"});
        }
        else if (item.revision!==old.revision || item.description!==old.description || item.tokens!==old.tokens)
          changes.push({item,previous:old,change:"Modified · "+tokens(old)+" → "+tokens(item)});
      }
      for (const old of removedItems) if (!moved.has(old.id))
        changes.push({item:{...old,missing:true},previous:old,change:"Removed"});
      const moveCount=moved.size;
      rescanSummary="Rescan complete. "+(added-moveCount)+" added, "+(removed-moveCount)+" removed, "+
        (changes.length-added-removed+moveCount)+" modified."+(moveCount ? " "+moveCount+" moved." : "");
      if (!changes.length) changes=lastChanges;
      else changedAt=new Date().toLocaleString();
      const current=new Map(items.map(item=>[item.id,item]));
      const expected=new Map();
      for (const batch of undoStack.toReversed()) {
        const {ids,enabled}=batch;
        batch.ids=ids.filter(id=>{
          const item=current.get(id), old=previous.get(id);
          if (!item || !old || item.disabled || item.kind!==old.kind || item.revision!==old.revision ||
              (expected.get(id) ?? available(item))!==enabled) return false;
          expected.set(id,!enabled);
          return true;
        });
        if (batch.ids.length<ids.length) rescanSummary+=" Undo available for "+batch.ids.length+" of "+ids.length+" switches. Others changed or are unavailable.";
      }
      undoStack=undoStack.filter(batch=>batch.ids.length);
    }
    catalog=[...items];
    for (const id of [chosenAgent,...chosenSkills]) {
      if (!id || next.has(id)) continue;
      const old=previous.get(id);
      catalog.push({id,kind:id===chosenAgent ? "agent" : "skill",name:old?.name || id,source:old?.source || id,
        disabled:true,missing:true,problem:"File no longer available."});
    }
  }
  for (const [type,tab] of Object.entries(kinds)) tab.onclick=()=>{
    if (desktop && type!==kind) {
      const field=by("resourceSearchScope");
      tabFilters.set(kind,{query:query.value,status:filter.value,field:field.value});
      const saved=tabFilters.get(type);
      query.value=saved?.query || "";
      filter.value=saved?.status || "all";
      field.value=saved?.field || "name";
      query.placeholder=field.value==="name" ? "Filter by name" : "Search instructions";
      query.setAttribute("aria-label",query.placeholder);
    }
    kind=type;
    for (const [name,control] of Object.entries(kinds)) control.setAttribute("aria-pressed",String(name===type));
    rows.scrollTop=0;
    restoreFocus=undefined;
    if (loaded) render();
  };
  function filterChanged() {
    rows.scrollTop=0;
    if (loaded) render();
  }
  query.oninput=filter.onchange=filterChanged;
  const isSelected=item=>!item.onDemand && (item.kind==="agent" ? chosenAgent===item.id : chosenSkills.has(item.id));
  function selectionChanged() {
    checkChoices();
    if (filter.value==="selected" || filter.value==="inactive") {
      render();
      filter.focus();
    }
  }
  function rowFor(item,origin) {
    const row=document.createElement("div"), details=document.createElement("details"), title=document.createElement("summary");
    row.className="resource-row";
    row.dataset.id=item.id;
    const size=document.createElement("small");
    size.className="resource-meta";
    const terms=resourceTerms(), pattern=desktop && terms.length ? new RegExp(terms.map(RegExp.escape).join("|"),"giu") : null;
    if (pattern && by("resourceSearchScope").value==="all") appendSearchHighlights(title,item.name,pattern);
    else title.append(item.name);
    const label=origin ? item.name+" ("+origin+")" : item.name;
    if (origin) {
      const badge=document.createElement("small");
      badge.className="resource-origin";
      badge.textContent=origin;
      title.append(badge);
    }
    if (desktop) {
      if (!available(item)) {
        const state=document.createElement("small");
        state.className="resource-off";
        state.textContent="Off";
        title.append(state);
      }
      size.className+=" resource-tokens";
      size.textContent=Number.isFinite(item.tokens) ? "~"+item.tokens.toLocaleString() : "—";
      size.title=tokens(item);
      size.setAttribute("aria-label",size.title);
    } else {
      size.textContent=tokens(item);
      title.append(size);
    }
    const description=document.createElement("p"), source=document.createElement("p");
    const restriction=item.effectiveTools && "Available tools in this mode: "+(item.effectiveTools.join(", ") || "none")+
      ". Delegated investigations share this agent’s inspection limits.";
    description.textContent=[item.problem || item.description,restriction].filter(Boolean).join(" ");
    source.className="resource-meta";
    source.textContent=item.source;
    details.append(title,description,source);
    if (desktop && !item.instructions && by("resourceSearchScope").value==="all") {
      const limited=document.createElement("small");
      limited.textContent="Metadata only";
      title.append(limited);
    }
    if (desktop && !item.missing && item.revision) {
      const read=document.createElement("button");
      read.type="button";
      read.textContent="Read instructions";
      read.onclick=()=>reviewResources("Instructions",[{item}]);
      details.append(read);
      const copies=catalog.filter(other=>other.kind===kind && other.name===item.name && !other.missing);
      if (copies.length>1) {
        const compare=document.createElement("button");
        compare.type="button";
        compare.textContent="Compare copies";
        compare.onclick=()=>compareCopies(copies);
        details.append(compare);
      }
    }
    if (desktop && query.value.trim() && by("resourceSearchScope").value!=="name") {
      const value=item.summary || item.description || "";
      if (!item.problem) description.textContent=[value,restriction].filter(Boolean).join(" ");
      const parts=by("resourceSearchScope").value;
      if (parts==="all") {
        const lines=item.instructions?.split(/\r?\n/) || [];
        for (const line of new Set(terms.map(term=>lines.find(text=>text.toLocaleLowerCase().includes(term))))) {
          if (!line || value.includes(line)) continue;
          const excerpt=document.createElement("p");
          appendSearchHighlights(excerpt,line,pattern);
          details.append(excerpt);
          details.open=true;
        }
      }
      for (const el of [description,source]) {
        if ((parts==="source" && el===description) || (parts==="description" && el===source)) continue;
        if (!terms.some(term=>el.textContent.toLocaleLowerCase().includes(term))) continue;
        const text=el.textContent;
        el.replaceChildren();
        appendSearchHighlights(el,text,pattern);
        details.open=true;
      }
    }

    const pick=document.createElement("input"), toggle=document.createElement("input");
    pick.type=kind==="skill" ? "checkbox" : "radio";
    if (kind==="agent") pick.name="conversationAgent";
    pick.checked=isSelected(item);
    pick.disabled=!available(item) && (kind==="agent" || !pick.checked);
    pick.setAttribute("aria-label","Use "+label+" in this chat");
    pick.onchange=()=>{
      if (kind==="agent") chosenAgent=item.id;
      else if (pick.checked) chosenSkills.add(item.id);
      else chosenSkills.delete(item.id);
      if (!available(item)) pick.disabled=!pick.checked;
      selectionChanged();
    };
    toggle.type="checkbox";
    toggle.className="resource-switch";
    toggle.setAttribute("role","switch");
    toggle.setAttribute("aria-label","Enable "+label+" in this workspace");
    toggle.checked=available(item);
    toggle.disabled=Boolean(item.disabled);
    toggle.onchange=()=>setAvailability(toggle.checked,item.id);
    // On desktop, keep the tab order aligned with Workspace then This chat.
    const usage=item.onDemand ? document.createElement("small") : pick;
    if (item.onDemand) {
      usage.textContent=desktop && !available(item) ? "Off" : "On demand";
      if (desktop && available(item)) {
        usage.className="resource-on-demand";
        usage.setAttribute("aria-label",item.name+" · On demand");
      }
      usage.title=available(item) ? "Loaded only when needed. This skill does not count toward your chat selections." :
        "Enable this built-in skill in the workspace to make it available on demand.";
    }
    if (desktop) row.append(details,size,toggle,usage);
    else row.append(details,usage,toggle);
    rows.append(row);
    if (restoreFocus===item.id) toggle.focus();
  }
  function render() {
    const items=catalog.filter(item=>item.kind===kind);
    by("resourceBulkName").textContent=desktop ? "Workspace" : "All "+kind+"s";
    const usable=items.filter(item=>!item.disabled), active=usable.filter(available);
    const total=active.reduce((sum,item)=>sum+item.tokens,0);
    const count=items.filter(item=>!item.missing).length;
    by("resourceCount").textContent=active.length+" of "+(desktop ? usable.length : count)+" enabled"+
      (desktop && count>usable.length ? " · "+(count-usable.length)+" unavailable" : "")+
      (Number.isFinite(total) ? " · ~"+total.toLocaleString()+" tokens available" : "");
    const nameQuery=query.value.trim().toLocaleLowerCase();
    const filtered=!!nameQuery || filter.value!=="all";
    const field=desktop ? by("resourceSearchScope").value : "name";
    const terms=resourceTerms();
    const matches=item=>{
      const fields={name:item.name,source:item.source,description:item.summary || item.description,instructions:item.instructions};
      const values=Object.entries(fields).filter(([key])=>field==="all" || field===key).map(([,s])=>(s || "").toLocaleLowerCase());
      return terms.every(term=>values.some(value=>value.includes(term)));
    };
    const shown=items.filter(item=>matches(item) &&
      (filter.value==="selected" ? isSelected(item) : filter.value==="disabled" ? !available(item) :
        filter.value==="inactive" ? isSelected(item) && !available(item) : true));
    if (desktop) {
      const onDemand=kind==="skill" && shown.length>0 && shown.every(item=>item.onDemand && available(item));
      updateResourceCounts();
      by("resourcePolicy").hidden=onDemand;
      by("resourcePolicy").textContent="In chat";
      if (onDemand) by("resourceCount").textContent+=filtered ? " · Shown on demand" : " · On demand";
      rows.classList.toggle("all-on-demand",onDemand);
      const limited=items.filter(item=>!item.instructions).length;
      if (field==="all" && limited) by("resourceCount").textContent+=" · "+limited+" metadata only";
      by("resourceClear").hidden=!filtered;
      if (filtered) {
        const visible=shown.filter(item=>!item.disabled);
        by("resourceCount").textContent+=" · "+visible.length+" shown";
      }
      const batch=lastSwitch();
      by("resourceUndo").hidden=!batch;
      by("resourceUndo").textContent=batch?.name ? "Undo · "+batch.name : "Undo switches ("+(batch?.ids.length || 0)+")"+(batch?.query ? " · "+batch.query.slice(0,30) : "");
      by("resourceUndo").title=by("resourceUndo").textContent;
      by("resourceChanges").textContent="Review changes ("+changes.length+")";
      by("resourceChanges").title="Last changes · "+changedAt;
      by("resourceChanges").hidden=!changes.length;
      showAvailability(filtered ? shown : [],true);
      showAvailability(filtered ? shown : [],false);
    }
    bulk.disabled=usable.length===0 || filtered;
    bulk.title=filtered ? "Clear the filters to change availability for all "+kind+"s." : "";
    bulk.checked=active.length>0 && active.length===usable.length;
    bulk.indeterminate=active.length>0 && active.length<usable.length;
    bulk.setAttribute("aria-label","Enable all "+kind+"s in this workspace");
    const scroll=rows.scrollTop;
    rows.replaceChildren();
    const showGeneric=kind==="agent" && "generic agent".includes(nameQuery) &&
      (filter.value==="all" || (filter.value==="selected" && !chosenAgent || filter.value==="inactive" && !!chosenAgent));
    if (showGeneric) {
      const row=document.createElement("label"), pick=document.createElement("input"), label=document.createElement("span");
      row.className="resource-row";
      label.textContent="Generic agent";
      pick.type="radio";
      pick.name="conversationAgent";
      pick.checked=!chosenAgent;
      pick.onchange=()=>{chosenAgent="";selectionChanged();};
      row.append(label,pick);
      rows.append(row);
    }
    const names=new Map(),origins=new Map();
    for (const item of items) {
      names.set(item.name,(names.get(item.name) || 0)+1);
      const key=item.scope+":"+item.name;
      origins.set(key,(origins.get(key) || 0)+1);
    }
    for (const [scope,name] of [["workspace","Workspace"],["personal","Personal"],["builtin","Built-in"],[undefined,"Unavailable"]]) {
      const group=shown.filter(item=>item.scope===scope);
      if (field==="all" && terms.length) {
        const nameHits=item=>terms.filter(term=>item.name.toLocaleLowerCase().includes(term)).length;
        group.sort((a,b)=>nameHits(b)-nameHits(a));
      }
      if (!group.length) continue;
      const heading=document.createElement("h3");
      heading.textContent=name+" "+kind+"s";
      rows.append(heading);
      for (const item of group) {
        const origin=desktop && names.get(item.name)>1 ? name+
          (origins.get(scope+":"+item.name)>1 ? " · "+item.source : "") : "";
        rowFor(item,origin);
      }
    }
    if (!shown.length && (!showGeneric || (!items.length && !filtered))) {
      const empty=document.createElement("p");
      empty.textContent=filtered && items.length ? "No "+kind+"s match these filters." : kind==="skill" ? "No skills found. Add .codefactory/skills/<name>/SKILL.md in this workspace." :
        "No custom agents found. Add .codefactory/agents/<name>.md in this workspace.";
      rows.append(empty);
    }
    rows.scrollTop=scroll;
    if (restoreFocus==="all") bulk.focus();
    restoreFocus=undefined;
  }
  return {
    lock(value) { locked=value; button.disabled=value || !enabled; if (value && dialog.open) dialog.close(); },
    receive(message) {
      if (message.type==="clear") {
        key=undefined;
        enabled=false;
        button.disabled=true;
        if (dialog.open) dialog.close();
        summarize();
      } else if (message.type==="ready") {
        if (key!==message.conversationKey && dialog.open) dialog.close();
        key=message.conversationKey;
        enabled=message.canChooseCustomizations;
        button.disabled=locked || !enabled;
        summarize(message.customizations);
      } else if (key && key===message.conversationKey) {
        if (message.scan!==undefined && message.scan!==scan) return;
        if (message.type==="customizations") {
          if (message.availabilityChanged) {
            undoStack=nextUndo || [];
            nextUndo=undefined;
            estimateDraft();
          } else if (!preserveChoices) undoStack=[];
          if (!dialog.open) return;
          if (!message.availabilityChanged && !preserveChoices) {
            chosenAgent=message.selection?.agent || "";
            chosenSkills=new Set(message.selection?.skills || []);
            originalChoices=snapshot();
          }
          updateCatalog(message.items,preserveChoices && !message.availabilityChanged);
          loaded=true;
          scanning(false);
          render();
          checkChoices();
        } else if (desktop && by("resourceReview").open && previewId &&
                   ["customizationPreview","customizationsError"].includes(message.type)) {
          const pre=by("resourcePreview");
          pre.textContent=message.error || message.text || "No instructions available.";
          pre.scrollTop=0; pre.scrollIntoView({block:"nearest"});
          if (!message.error && message.text) highlightInstructions(pre,message.text);
        } else if (message.type==="customizationsSaved") {
          summarize(message.selection);
          if (dialog.open) dialog.close();
          estimateDraft();
        } else if (message.type==="customizationsError" && dialog.open) {
          scanning(false);
          if (loaded) {render();checkChoices();}
          status.textContent=message.error;
        }
      }
    }
  };
}

// A citation opens only a saved message in the current workspace. The host
// validates the session and journal index when it receives the resume request.
function conversationCitation(label,target) {
  const location = conversationCitationLocation(target);
  if (!location) return;
  const link = document.createElement("button");
  link.type = "button";
  link.className = "chat-citation";
  link.textContent = label;
  link.title = "Open cited conversation message";
  link.onclick = () => link.dispatchEvent(new CustomEvent("open-chat-citation",{bubbles:true,
    detail:location}));
  return link;
}

(() => {
  const editor = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;
  const transport = editor || window.codefactory;
  const by = (id) => document.getElementById(id);
  const post = (type, rest = {}) => transport.postMessage({ type, ...rest });
  const savedActions = ["copyPrompt","renameChat","exportChat","deleteChat"];
  const workflow = workflowUI(by,post);
  const plans = planControls(by,post,readDraft,saveDraft);
  const context = attachmentControls(by,post,{read:readDraft,save:saveDraft,text:()=>composerText(),recalling:isRecalling,
    offset:at=>pastes ? pastes.sourceOffset(at) : at,select:selectDraftRange,refresh:updateSend});
  const insights = conversationInsights(by,post,estimateDraft,!editor,text=>{
    if (prompt.readOnly || prompt.disabled || isRecalling()) return "Return to an editable draft to add this finding.";
    const addition=(prompt.value ? "\n\n" : "")+text;
    if (composerText().length+addition.length>(pastes?.limit ?? prompt.maxLength))
      return "This finding would exceed the draft limit. Try omitting the diff.";
    const at=prompt.value.length;
    context.links?.remember(at,at);
    prompt.setRangeText(addition,at,at,"end");
    prompt.dispatchEvent(new Event("input",{bubbles:true}));
  },{read:readDraft,save:saveDraft});
  const budgetLine = by("providerBudgetInline"), budgetDetails = by("providerBudgetDetails");
  const budgetText = by("providerBudgetText"), budgetRefresh = by("refreshProviderBudget");
  const dollars = new Intl.NumberFormat(undefined,{style:"currency",currency:"USD"});
  budgetRefresh.onclick = () => {
    budgetRefresh.disabled = true;
    budgetText.textContent = "Refreshing Pliny budget…";
    post("refreshProviderBudget");
  };
  function showProviderBudget(budget) {
    budgetRefresh.disabled = false;
    if (budgetLine.hidden) return;
    if (budget.state === "available") {
      budgetText.textContent = "Pliny budget: "+dollars.format(budget.remaining)+" left of "+dollars.format(budget.limit)+" per "+budget.period;
      if (budget.blocked) budgetText.textContent += " · blocked";
      budgetDetails.textContent = budgetText.textContent+" · "+dollars.format(budget.used)+" spent";
    } else {
      budgetText.textContent = budget.state === "none" ? "No Pliny spending budget applies" : "Pliny budget unavailable";
      budgetDetails.textContent = [budgetText.textContent,budget.message].filter(Boolean).join(" · ");
    }
    budgetDetails.textContent += " · Checked "+new Date(budget.checkedAt).toLocaleTimeString();
    budgetText.title = budgetDetails.textContent;
    budgetDetails.hidden = false;
  }
  const actions = conversationActions(by,post,mailDraftStorage(editor));
  const prompt = by("prompt");
  const pastes = !editor && by("pastedText") ? compactPasteControls(prompt,by("pastedText"),by("status"),by) : undefined;
  const composerText = () => pastes ? pastes.text() : prompt.value;
  let workflowTicket=0, workflowInput, expandedWorkflow;
  const workflowPicker=projectWorkflowPicker(by,post,outgoingText,()=>reportingKey,
    command=>expandWorkflow(command),text=>submit(text,true),!editor && by("workflowPreview"));
  function expandWorkflow(command) {
    if (by("send").disabled) return;
    workflowInput=outgoingText();
    post("expandWorkflow",{ticket:++workflowTicket,conversationKey:reportingKey,prompt:command});
  }
  function selectDraftRange(start,end) {
    if (pastes?.hasPastes()) pastes.selectSource(start,end);
    else prompt.setSelectionRange(start,end);
  }
  function outgoingText() {
    const text=composerText();
    return pastes?.hasPastes() ? text : text.trim();
  }
  function exceedsMessageLimit(text) {
    if (text.length<=200000) return false;
    status.textContent="Shorten the message to 200,000 characters before sending.";
    return true;
  }
  function setComposer(text,ranges) {
    if (pastes) pastes.restore(text,ranges);
    else prompt.value=text;
  }
  // The attachment store and persisted composer continue to belong to the
  // parked draft. History is an editable text-only preview.
  let recall, recallTicket=0, resumedHistoryKey;
  // A resumed transcript can accept history requests before the host finishes
  // loading the session list and model settings. Keep other actions gated on ready.
  function hasPromptHistory() {
    return savedSession || (resumedHistoryKey!==undefined && resumedHistoryKey===reportingKey);
  }
  function isRecalling() { return recall?.index>=0; }
  function recallState() {
    return {text:composerText(),pastes:pastes?.metadata(),caret:prompt.selectionStart,sideQuestion:by("sideQuestion").checked};
  }
  function updateRecallEdit() {
    const edited=isRecalling() && composerText()!==recall.prompts[recall.index].original;
    by("promptRecallEdited").hidden=!edited;
    by("revertRecalledPrompt").hidden=!edited;
    if (!editor) by("swapPromptVersion").hidden=!isRecalling() || !recall.prompts[recall.index].alternative;
    if (pastes) {
      by("insertRecalledPrompt").disabled=!isRecalling() || !prompt.value.trim();
      const parked=recall?.draft;
      const preview=by("recallDestination");
      preview.hidden=!isRecalling() || !parked?.text;
      if (!preview.hidden) {
        const {text,sourceCaret:at}=parked;
        const {prefix,suffix}=recallBreaks(parked,composerText());
        preview.textContent="Insert at · "+(at>36 ? "…" : "")+text.slice(Math.max(0,at-36),at)+
          (prefix ? "↵" : "")+"[recalled text]"+(suffix ? "↵" : "")+text.slice(at,at+36)+(text.length>at+36 ? "…" : "");
      }
    }
  }
  function describeRecall() {
    const active=isRecalling();
    by("promptRecall").hidden=!active;
    showInterruptedRecall();
    updateRecallEdit();
    if (!active) return;
    if (historyPicker) {
      by("historyPosition").textContent=historyPicker.position(recall);
      const number=recall.prompts[recall.index].number;
      by("recalledTurn").textContent=number ? "Recalled turn "+number : "Recalled prompt";
    }
    const files=attachedItems.map(item=>item.label || item.name);
    by("promptRecallDetail").textContent=files.length
      ? "Your draft keeps "+files.join(", ")+"."
      : "Your draft will return after sending.";
  }
  function displayRecall({text,pastes:ranges,caret,sideQuestion=false}) {
    setComposer(text,ranges);
    caret ??= prompt.value.length;
    prompt.setSelectionRange(caret,caret);
    by("sideQuestion").checked=sideQuestion;
    describeRecall();
    suggestions.invalidate();
    workflowInput=expandedWorkflow=undefined;
    workflowPicker.close();
    estimateDraft();
  }
  // Keep history edits out of both sent prompts and the ordinary draft. A
  // secondary tab writes only on explicit Save. Persist just the edited turns.
  const interruptedRecalls=new Map(), savedEdits=new Map();
  const editPrefix="codefactory.savedPrompt.", recoveryPrefix="codefactory.recoverPrompt.";
  const discardedEdits=new Map();
  function rememberDiscard(record) {
    const stack=discardedEdits.get(draftKey) || [];
    stack.push(record);
    if (stack.length>10) stack.shift();
    discardedEdits.set(draftKey,stack);
  }
  const editedPrompt=item=>item?.state && (item.state.text!==item.original || item.alternative?.text!==undefined && item.alternative.text!==item.original);
  const editedTurns=entry=>entry?.prompts.filter(editedPrompt) || [];
  function loadSavedEdits(key) {
    if (editor || !key || interruptedRecalls.has(key)) return;
    const raw=localStorage.getItem(editPrefix+key);
    const recovery=sessionStorage.getItem(recoveryPrefix+key);
    if (!recovery && (!raw || transport.secondary)) return;
    try {
      const recovered=recovery && JSON.parse(recovery);
      const prompts=recovered ? recovered.turns : JSON.parse(raw);
      if (!Array.isArray(prompts) || !prompts.length || !prompts.every(item=>typeof item?.state?.text==="string" &&
          typeof item.original==="string" && Number.isSafeInteger(item.messageIndex))) return;
      interruptedRecalls.set(key,{prompts,index:0,before:prompts.at(-1).messageIndex});
      if (raw && (!recovered || recovered.saved===raw)) savedEdits.set(key,raw);
    } catch { /* Leave a damaged handoff untouched. */ }
  }
  function recoverEdits(key) {
    if (editor || !key || sessionStorage.getItem(recoveryPrefix+"enabled")!=="1") return;
    const turns=editedTurns(interruptedRecalls.get(key));
    try {
      if (turns.length) sessionStorage.setItem(recoveryPrefix+key,JSON.stringify({turns,saved:savedEdits.get(key)}));
      else sessionStorage.removeItem(recoveryPrefix+key);
    } catch {
      status.textContent="Recovery storage is full. Save your prompt edits in Drafts before reloading.";
    }
  }
  function forgetEdits(key) {
    interruptedRecalls.delete(key);
    sessionStorage.removeItem(recoveryPrefix+key);
    if (savedEdits.has(key) && savedEdits.get(key)===localStorage.getItem(editPrefix+key))
      localStorage.removeItem(editPrefix+key);
    savedEdits.delete(key);
  }
  function showInterruptedRecall() {
    if (editor) return;
    loadSavedEdits(draftKey);
    const count=editedTurns(interruptedRecalls.get(draftKey)).length;
    const undo=by("undoDiscardRecall"), latest=discardedEdits.get(draftKey)?.at(-1);
    undo.hidden=!latest || isRecalling();
    if (latest) undo.textContent="Undo discard · "+latest.label;
    by("savedRecall").hidden=isRecalling() || !count;
    by("savedRecallCount").textContent=count===1 ? "Unsent prompt edit" : count+" unsent prompt edits";
    by("discardRecall").textContent=count>1 ? "Discard all edits" : "Discard edit";
  }
  function keepRecallEdit(capture=true) {
    if (editor || !draftKey || !savedSession || !recall) return;
    if (capture && isRecalling()) recall.prompts[recall.index].state=recallState();
    const index=editedPrompt(recall.prompts[recall.index]) ? recall.index : recall.prompts.findIndex(editedPrompt);
    if (index>=0) {
      interruptedRecalls.set(draftKey,{prompts:recall.prompts,before:recall.before,index});
      recoverEdits(draftKey);
    }
    else forgetEdits(draftKey);
  }
  function resumeEdit(index) {
    const saved=interruptedRecalls.get(draftKey);
    if (!saved || !savedSession || prompt.readOnly || prompt.disabled) return false;
    index??=saved.index;
    if (!editedPrompt(saved.prompts[index])) return false;
    if (!isRecalling()) {
      recall={prompts:saved.prompts,before:saved.before,index:-1};
      parkForRecall();
    }
    showRecalledPrompt(index);
    prompt.focus();
    return true;
  }
  if (!editor) {
    const recovery=by("recoverPromptEdits"), undoDiscard=by("undoDiscardRecall");
    recovery.checked=sessionStorage.getItem(recoveryPrefix+"enabled")==="1";
    recovery.onchange=()=>{
      if (recovery.checked) {
        sessionStorage.setItem(recoveryPrefix+"enabled","1");
        for (const key of interruptedRecalls.keys()) recoverEdits(key);
      } else {
        for (let i=sessionStorage.length-1;i>=0;i--) {
          const key=sessionStorage.key(i);
          if (key?.startsWith(recoveryPrefix)) sessionStorage.removeItem(key);
        }
      }
    };
    prompt.addEventListener("select",()=>{
      if (isRecalling() && recovery.checked) keepRecallEdit();
    });
    by("discardRecall").onclick=()=>{
      const entry=interruptedRecalls.get(draftKey);
      if (!entry) return;
      rememberDiscard({entry,saved:savedEdits.get(draftKey),label:editedTurns(entry).length+" prompt edit"+(editedTurns(entry).length===1 ? "" : "s")});
      recall=undefined;
      forgetEdits(draftKey);
      showInterruptedRecall();
      prompt.focus();
    };
    undoDiscard.onclick=()=>{
      const stack=discardedEdits.get(draftKey);
      if (!stack?.length || isRecalling()) return;
      const {entry,saved,after}=stack.pop();
      if (!stack.length) discardedEdits.delete(draftKey);
      const current=interruptedRecalls.get(draftKey);
      if (current) {
        // Retain every newer edit, including another edit of the same turn.
        const prompts=new Map(current.prompts.map(item=>[item.messageIndex,item]));
        for (const item of entry.prompts)
          if (!prompts.has(item.messageIndex) || (editedPrompt(item) && !editedPrompt(prompts.get(item.messageIndex)))) prompts.set(item.messageIndex,item);
        entry.prompts=[...prompts.values()].sort((a,b)=>b.messageIndex-a.messageIndex);
        entry.before=entry.prompts.at(-1)?.messageIndex;
        entry.index=entry.prompts.findIndex(editedPrompt);
      }
      interruptedRecalls.set(draftKey,entry);
      if (saved && localStorage.getItem(editPrefix+draftKey)===(after ?? null)) {
        localStorage.setItem(editPrefix+draftKey,saved);
        savedEdits.set(draftKey,saved);
      }
      recall=undefined;
      recoverEdits(draftKey);
      showInterruptedRecall();
      by("resumeRecall").focus();
    };
    by("resumeRecall").onclick=()=>{
      const turns=interruptedRecalls.get(draftKey)?.prompts || [];
      const choices=turns.map((item,index)=>({item,index})).filter(({item})=>editedPrompt(item));
      if (choices.length<2) return resumeEdit();
      const picker=by("resumeTurnsDialog");
      choices.sort((a,b)=>(b.item.edited || 0)-(a.item.edited || 0));
      const texts=choices.map(({item})=>item.state.text.trim().replace(/\s+/g," "));
      let start=0;
      while (start<texts[0].length && texts.every(text=>text[start]===texts[0][start])) start++;
      start=start>36 ? Math.max(0,start-12) : 0;
      by("resumeTurnList").replaceChildren(...choices.map(({item,index},i)=>{
        const row=document.createElement("div"), choice=document.createElement("button"), text=texts[i];
        const turn="Turn "+(item.number ?? index+1);
        choice.type="button";
        choice.textContent=turn+" · "+(start ? "…" : "")+(text.slice(start,start+84) || "Empty edit")+(text.length>start+84 ? "…" : "");
        choice.onclick=()=>{picker.close();resumeEdit(index);};
        row.onmouseenter=()=>{
          by("turnPreview").textContent=item.state.text || "Empty edit";
          by("turnPreview").scrollTop=0;
        };
        row.addEventListener("focusin",row.onmouseenter);
        const discard=document.createElement("button");
        discard.type="button";
        discard.className="turn-discard";
        discard.textContent="Discard";
        discard.setAttribute("aria-label","Discard edit for "+turn);
        discard.onclick=()=>{
          const entry=interruptedRecalls.get(draftKey);
          if (entry?.prompts[index]!==item) return;
          const saved=savedEdits.get(draftKey);
          const copy={...item};
          removeStoredTurn(item);
          entry.index=entry.prompts.findIndex(editedPrompt);
          recall=undefined;
          rememberDiscard({label:turn,entry:{prompts:[copy],index:0,before:copy.messageIndex},saved,after:savedEdits.get(draftKey)});
          recoverEdits(draftKey);
          picker.close();
          showInterruptedRecall();
          undoDiscard.focus();
        };
        row.append(choice,discard);
        return row;
      }));
      picker.showModal();
    };
    // A first-message draft has a ready composer before it has a saved session.
    const composerReady=key=>key===draftKey && !awaitingDraftReady;
    window.promptEdits={
      list() {
        keepRecallEdit();
        for (let i=0;i<sessionStorage.length;i++) {
          const key=sessionStorage.key(i);
          if (key?.startsWith(recoveryPrefix) && key!==recoveryPrefix+"enabled") loadSavedEdits(key.slice(recoveryPrefix.length));
        }
        if (!transport.secondary) for (let i=0;i<localStorage.length;i++) {
          const key=localStorage.key(i);
          if (key?.startsWith(editPrefix)) loadSavedEdits(key.slice(editPrefix.length));
        }
        const rows=[];
        for (const [key,entry] of interruptedRecalls) {
          const copies=savedEdits.get(key)===localStorage.getItem(editPrefix+key) ? JSON.parse(savedEdits.get(key) || "[]") : [];
          entry.prompts.forEach((item,index)=>{
            if (editedPrompt(item)) rows.push({key,index,messageIndex:item.messageIndex,edited:item.edited,
              number:item.number,text:item.state.text,alternate:item.alternative?.text,original:item.original,
              saved:copies.some(copy=>copy.messageIndex===item.messageIndex && copy.state.text===item.state.text &&
                copy.alternative?.text===item.alternative?.text)});
          });
        }
        return rows;
      },
      check(key) {
        const previous=localStorage.getItem(editPrefix+key);
        if (previous && previous!==savedEdits.get(key)) throw Error("This chat already has saved prompt edits. Keep editing to preserve both versions.");
        return previous;
      },
      save(key,messageIndex) {
        const previous=this.check(key);
        const turns=editedTurns(interruptedRecalls.get(key)).filter(item=>messageIndex===undefined || item.messageIndex===messageIndex);
        if (!turns.length) throw Error("This edit is unavailable. Reopen Drafts.");
        const merged=new Map(JSON.parse(previous || "[]").map(item=>[item.messageIndex,item]));
        for (const turn of turns) merged.set(turn.messageIndex,turn);
        const raw=JSON.stringify([...merged.values()].sort((a,b)=>b.messageIndex-a.messageIndex));
        localStorage.setItem(editPrefix+key,raw);
        savedEdits.set(key,raw);
        recoverEdits(key);
        document.dispatchEvent(new Event("private-draft-saved"));
      },
      composerReady,
      ready:key=>savedSession && composerReady(key),
      resume:(key,index)=>composerReady(key) && resumeEdit(index)
    };
  }
  function finishEditedTurn() {
    if (editor || !isRecalling()) return;
    removeStoredTurn(recall.prompts[recall.index]);
    keepRecallEdit(false);
  }
  function removeStoredTurn(item) {
    item.state=undefined;
    delete item.alternative;
    // A reverted or used turn must not reappear after a restart. Remove it
    // from an explicit handoff without saving other edits made since then.
    const raw=savedEdits.get(draftKey);
    if (raw && raw===localStorage.getItem(editPrefix+draftKey)) {
      const remaining=JSON.parse(raw).filter(turn=>turn.messageIndex!==item.messageIndex);
      if (remaining.length) {
        const updated=JSON.stringify(remaining);
        localStorage.setItem(editPrefix+draftKey,updated);
        savedEdits.set(draftKey,updated);
      } else {
        localStorage.removeItem(editPrefix+draftKey);
        savedEdits.delete(draftKey);
      }
    }
  }
  function restoreParkedDraft() {
    historyPicker?.dismiss();
    const preview=recall;
    recall=undefined;
    if (!preview || preview.index<0) return false;
    displayRecall(preview.draft);
    return true;
  }
  by("restoreRecalledDraft").onclick=()=>{keepRecallEdit();restoreParkedDraft();prompt.focus();};
  if (pastes) by("insertRecalledPrompt").onclick=()=>insertRecall(false);
  function recallBreaks(draft,text) {
    const at=draft.sourceCaret;
    return {
      prefix:at && draft.text[at-1]!=="\n" && !text.startsWith("\n") ? "\n" : "",
      suffix:at<draft.text.length && draft.text[at]!=="\n" && !text.endsWith("\n") ? "\n" : ""
    };
  }
  function consumeRecalledEdit() {
    const item=recall.prompts[recall.index];
    if (!item.alternative) return finishEditedTurn();
    const key=draftKey, state=recallState(), alternative=item.alternative, {prompts,before,index}=recall;
    const saved=savedEdits.get(key);
    item.state=alternative;
    delete item.alternative;
    // Keep an explicitly saved alternative available across restarts without
    // publishing any newer, private edits into the main tab.
    if (saved && localStorage.getItem(editPrefix+key)===saved) {
      const turns=JSON.parse(saved);
      const turn=turns.find(t=>t.messageIndex===item.messageIndex);
      if (turn?.alternative && [turn.state,turn.alternative].some(entry=>entry.text===alternative.text)) {
        if (turn.alternative.text===alternative.text) turn.state=turn.alternative;
        delete turn.alternative;
        const updated=JSON.stringify(turns);
        localStorage.setItem(editPrefix+key,updated);
        savedEdits.set(key,updated);
      }
    }
    keepRecallEdit(false);
    const after=savedEdits.get(key);
    return ()=>{
      if (draftKey!==key || item.state!==alternative || item.alternative) return;
      item.state=state;
      item.alternative=alternative;
      if (saved && saved!==after && localStorage.getItem(editPrefix+key)===after) {
        localStorage.setItem(editPrefix+key,saved);
        savedEdits.set(key,saved);
      }
      interruptedRecalls.set(key,{prompts,before,index});
      recoverEdits(key);
      showInterruptedRecall();
    };
  }
  function insertRecall(sent,previewText,operation) {
    if (!isRecalling() || prompt.readOnly || prompt.disabled) return;
    const text=(previewText ?? (sent ? recall.prompts[recall.index].original : composerText())).replace(/\r\n?/g,"\n"), draft=recall.draft;
    // Work out the insertion before leaving history. An over-limit edit
    // must keep both versions available so the user can shorten it.
    const selection=operation?.replace && draft.selection;
    const at=selection ? selection.from : draft.sourceCaret;
    const {prefix,suffix}=selection ? {prefix:"",suffix:""} : recallBreaks(draft,text);
    const length=selection ? selection.text.length : 0;
    const item=recall.prompts[recall.index];
    const value=prefix+text+suffix;
    if (draft.text.length-length+value.length>pastes.limit) {
      status.textContent="Shorten the recalled text to fit the 200,000 character draft limit.";
      prompt.focus();
      return;
    }
    const restoreVersions=sent ? keepRecallEdit() : consumeRecalledEdit();
    restoreParkedDraft();
    selectDraftRange(at,at);
    const start=prompt.selectionStart;
    pastes.replaceMatches([{start,source:at}],length,value,context.links,{start:draft.caret,end:draft.caret+length,scroll:draft.scroll,restoreVersions});
    by("undoRecallInsert").hidden=false;
    const receipt=by("historyInsertSource");
    receipt.hidden=false;
    const kind=operation?.source==="reply" ? "Reply" : text===item.original ? "Sent prompt" : "Unsent edit";
    receipt.textContent=kind+" · #"+item.number;
    receipt.onclick=()=>{
      by("historySourceTitle").textContent="Source · Turn #"+item.number;
      by("historySourceQuestion").textContent=item.original;
      by("historySourceHeading").textContent=kind;
      by("historySourceValue").textContent=text;
      by("historySourceDialog").showModal();
    };
    const end=start+prefix.length+text.length;
    prompt.focus();
    prompt.setSelectionRange(operation?.edit ? start+prefix.length : end,end);
  }
  by("revertRecalledPrompt").onclick=()=>{
    if (!isRecalling()) return;
    recall.ticket=undefined;
    const item=recall.prompts[recall.index];
    finishEditedTurn();
    item.state=undefined;
    displayRecall({text:item.original,sideQuestion:by("sideQuestion").checked});
    prompt.focus();
  };
  if (!editor) by("swapPromptVersion").onclick=()=>{
    if (!isRecalling()) return;
    const item=recall.prompts[recall.index];
    if (!item.alternative) return;
    const next=item.alternative;
    item.alternative=recallState();
    item.state=next;
    displayRecall({...next,sideQuestion:!!(next.sideQuestion || by("sideQuestion").checked)});
    keepRecallEdit();
    prompt.focus();
  };
  function showRecalledPrompt(index) {
    if (isRecalling()) recall.prompts[recall.index].state=recallState();
    recall.index=index;
    // ArrowDown can pass the newest entry and return to it with ArrowUp.
    // Keep edits local to this browse session, separate from the parked draft.
    if (index<0) {
      keepRecallEdit();
      displayRecall(recall.draft);
      if (!recall.prompts.some(editedPrompt)) recall=undefined;
      return;
    }
    const {state,original}=recall.prompts[index];
    displayRecall({...state,text:state?.text ?? original,sideQuestion:!!(state?.sideQuestion || recall.draft?.sideQuestion)});
  }
  function requestOlderPrompts(scan) {
    recall.ticket=++recallTicket;
    post("promptHistory",{conversationKey:reportingKey,ticket:recall.ticket,before:scan ? scan.before : recall.before,
      ...(scan && {replyQuery:scan.query,...(scan.allWords && {allWords:true}),...(scan.across && {across:true}),...(scan.wholeWord && {wholeWord:true})})});
  }
  function parkForRecall() {
    const saved=interruptedRecalls.get(draftKey);
    recall ??= {prompts:saved?.prompts || [],before:saved?.before,index:-1};
    if (isRecalling()) return;
    recall.draft=recallState();
    if (pastes) {
      // Never split a folded label or unlink a file mention at the caret.
      const [left,right]=pastes.selection();
      const offset=pastes.sourceOffset(left);
      recall.draft.sourceCaret=context.links.afterMention(offset);
      const finish=pastes.sourceOffset(right);
      // Selections spanning folded content or a file token stay insertion-only.
      if (left<right && left===prompt.selectionStart && right===prompt.selectionEnd &&
          recall.draft.text.slice(offset,finish)===prompt.value.slice(left,right) &&
          ![...context.links.offsets()].some(([item,at])=>at!==null && at<finish && at+item.token.length>offset))
        recall.draft.selection={from:offset,text:recall.draft.text.slice(offset,finish)};
      recall.draft.scroll=prompt.scrollTop;
    }
  }
  const historyPicker=!pastes || typeof createPromptHistory!=="function" ? undefined : createPromptHistory(by,{
    start() {
      if (!hasPromptHistory() || prompt.readOnly || prompt.disabled || recall?.ticket) return false;
      parkForRecall();
      if (isRecalling()) recall.prompts[recall.index].state=recallState();
      return true;
    },
    read:()=>recall, load:requestOlderPrompts, key:()=>draftKey,
    quote(text,index,both,reference,replaceSelected=false) {
      if (both) {
        if (recall?.index<0) parkForRecall();
        const draft=recall?.draft;
        if (!draft) return;
        const at=draft.sourceCaret, excerpt=text.replace(/^/gm,"> ");
        const {prefix,suffix}=recallBreaks(draft,excerpt);
        const value=prefix+excerpt+suffix;
        if (draft.text.length+value.length>pastes.limit) {
          status.textContent="This exchange exceeds the draft limit. Quote a shorter passage.";
          return;
        }
        keepRecallEdit();
        restoreParkedDraft();
        selectDraftRange(at,at);
        const start=prompt.selectionStart;
        pastes.replaceMatches([{start,source:at}],0,value,context.links,{start:draft.caret,end:draft.caret,scroll:draft.scroll});
        prompt.focus();
        prompt.setSelectionRange(start+value.length,start+value.length);
        return;
      }
      keepRecallEdit();
      const draft=recall?.draft;
      restoreParkedDraft();
      const target=replaceSelected && draft?.selection;
      if (draft) selectDraftRange(draft.sourceCaret,target ? target.from+target.text.length : draft.sourceCaret);
      pastes.addQuote(text,index,reference,draft && {links:context.links,scroll:draft.scroll,replace:target?.text});
    },
    showInChat(index,onReveal) {
      return goToReadingPosition({index,offset:12,promptOpen:true,onReveal});
    },
    exchange(index,ticket) { post("promptExchange",{conversationKey:reportingKey,index,ticket,includeIndex:true}); },
    finish(index,insert) {
      if (!recall) return;
      recall.ticket=undefined;
      if (index!==undefined && !prompt.readOnly && !prompt.disabled) {
        showRecalledPrompt(index);
        if (insert==="fresh") {
          const item=recall.prompts[index];
          const current=recallState(), other=item.alternative;
          const replace=keep=>{
            if (recall?.prompts[recall.index]!==item) return;
            item.alternative=keep;
            displayRecall({text:item.original,sideQuestion:current.sideQuestion});
            prompt.focus();
          };
          if (current.text!==item.original && other && other.text!==item.original && current.text!==other.text) {
            const confirm=by("restartEditDialog");
            by("restartCurrent").textContent=current.text;
            by("restartOther").textContent=other.text;
            confirm.returnValue="";
            confirm.onclose=()=>{
              if (confirm.returnValue==="current") replace(other);
              else if (confirm.returnValue==="other") replace(current);
            };
            confirm.showModal();
            return;
          }
          replace(current.text===item.original && other ? other : current);
        } else if (insert) insertRecall(insert==="sent" || ["reply","sent"].includes(insert.source),insert.text,insert);
      } else if (isRecalling()) describeRecall();
      else if (!recall.prompts.some(editedPrompt)) recall=undefined;
      prompt.focus();
    }
  });
  function atPromptEdge(older,caret) {
    const edge=older ? 0 : prompt.value.length;
    if (caret===edge || recall?.index>=0 && caret===prompt.value.length) return true;
    const selection=window.getSelection?.();
    if (!selection?.modify) return !(older ? prompt.value.slice(0,caret) : prompt.value.slice(caret)).includes("\n");
    // Native line boundaries account for soft wrapping, font metrics and the
    // current editor width. Leave ordinary vertical cursor movement intact.
    const scroll=prompt.scrollTop;
    selection.modify("move",older ? "backward" : "forward","lineboundary");
    const atEdge=prompt.selectionStart===edge;
    prompt.setSelectionRange(caret,caret);
    prompt.scrollTop=scroll;
    return atEdge;
  }
  prompt.form.addEventListener("keydown",event=>{
    if (event.target!==prompt || event.defaultPrevented || !hasPromptHistory() || prompt.readOnly || prompt.disabled ||
        event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
        !["ArrowUp","ArrowDown"].includes(event.key) || prompt.selectionStart!==prompt.selectionEnd ||
        !by("mentionPicker").hidden || !by("workflowPicker").hidden) return;
    const older=event.key==="ArrowUp";
    if (!isRecalling() && !recall?.ticket && !older) return;
    const caret=prompt.selectionStart;
    if (!atPromptEdge(older,caret)) return;
    event.preventDefault();
    stepRecall(older);
  });
  prompt.addEventListener("insert-snapshot-change",event=>{
    if (!pastes || isRecalling() || prompt.disabled || prompt.readOnly) return;
    const at=context.links.afterMention(pastes.sourceOffset(pastes.selection()[0]));
    const text=event.detail.text, draft={...recallState(),sourceCaret:at};
    const {prefix,suffix}=recallBreaks(draft,text);
    const value=prefix+text+suffix;
    if (draft.text.length+value.length>pastes.limit) {
      status.textContent="This change exceeds the draft limit.";
      return;
    }
    event.detail.done();
    const scroll=prompt.scrollTop;
    selectDraftRange(at,at);
    const start=prompt.selectionStart;
    pastes.replaceMatches([{start,source:at}],0,value,context.links,{start:draft.caret,end:draft.caret,scroll});
    prompt.focus();
    prompt.setSelectionRange(start+value.length,start+value.length);
  });
  prompt.addEventListener("recall-previous-prompt",event=>{
    if (!hasPromptHistory() || prompt.readOnly || prompt.disabled) {
      status.textContent="Open a conversation with a previous prompt first.";
      return;
    }
    prompt.focus();
    const {from,to}=event.detail;
    prompt.setSelectionRange(from,to);
    stepRecall(true);
  });
  function stepRecall(older) {
    parkForRecall();
    if (!older && recall.ticket) {
      // Reversing direction cancels the outstanding step.
      recall.ticket=undefined;
      if (recall.index<0) recall=undefined;
      return;
    }
    if (recall.ticket) return;
    if (older && recall.index+1===recall.prompts.length) {
      if (recall.before!==null) requestOlderPrompts();
      return;
    }
    showRecalledPrompt(recall.index+(older ? 1 : -1));
  }
  const suggestions = suggestionControls(by,post,composerText,setComposer,pastes,context.links);
  let modelOwner, modelTicket = 0, pendingModel;
  function persistModel(model,onlyIfUnset=false) {
    pendingModel = ++modelTicket;
    post("setConversationModel",{conversationKey:modelOwner,model,ticket:pendingModel,onlyIfUnset});
  }
  const models = modelPicker(by, post, () => {
    const model = by("models").value;
    if (modelOwner && modelOwner === reportingKey) persistModel(model);
    else if (draftKey) saveDraft(draftKey+".model",model);
    estimateDraft();
  }, !editor);
  const permissions = actPermissionControls(by, post);
  const customizations = customizationControls(by,post,estimateDraft,!editor);
  const discardDialog = by("settingsDiscardDialog");
  let discardOwner;
  function confirmDiscard(owner, heading, discard, action="Discard changes", save) {
    by("settingsOrderReview").hidden=true;
    const submit=by("settingsSaveClose");
    submit.hidden=!save;
    submit.textContent=owner===by("routerDialog") ? by("routerSave").textContent+" and close" : "Save and close";
    submit.onclick=()=>{discardDialog.close();if (owner.open) save?.();};
    by("settingsDiscard").textContent=action;
    discardOwner = owner;
    by("settingsDiscardHeading").textContent = heading;
    by("settingsKeepEditing").onclick = () => discardDialog.close();
    by("settingsDiscard").onclick = () => {
      discardDialog.close();
      if (owner.open) discard();
    };
    discardDialog.showModal();
  }
  for (const owner of [by("mcpDialog"), by("routerDialog"), by("adoDialog")]) {
    owner.addEventListener("close", () => {
      if (discardOwner === owner && !owner.open && discardDialog.open) discardDialog.close();
    });
  }
  const adoSettings = adoControls(by,post,confirmDiscard);
  const mcpSettings = mcpServerControls(by, post, estimateDraft, confirmDiscard, !editor);
  // Read only the saved configuration when the desktop settings page opens.
  // A separate ticket keeps the two editors and their unsaved form state untouched.
  const settingsDialog=!editor && by("settingsDialog");
  let summarySequence=0;
  if (settingsDialog) settingsDialog.addEventListener("toggle",()=>{
    summarySequence++;
    if (!settingsDialog.open) return;
    for (const kind of ["mcp","ado"]) {
      by(kind+"Summary").textContent="";
      if (!by(kind+"Settings").disabled && reportingKey)
        post(kind==="ado" ? "getAdoSettings" : "getMcpSettings",{
          conversationKey:reportingKey,ticket:"settings-count-"+kind+"-"+summarySequence});
    }
  });
  const routerSettings = routerSettingsControls(by, post, estimateDraft, confirmDiscard, !editor);
  let before;
  by("earlier").onclick=()=>{by("earlier").disabled=true;post("historyPage",{before,conversationKey:reportingKey});};
  const chat = by("chat"),
    status = by("status");
  if (editor) chat.addEventListener("open-chat-link",event=>post("openConversationLink",event.detail));
  let selectedPreset = "", missingPreset = false, savingPreset = false;
  let presetLabels = new Map(), defaultRoutingProfile;
  const transcript = editor ? undefined : window.createDesktopTranscript?.(chat,actions.openRestart,insights.replyDetail);
  const transcriptFind = editor ? undefined : window.createTranscriptFind?.(chat,{pastes,links:context.links,readingAnchor,offerReturn});
  const fileReference = transcript?.fileReference || ((label,destination,implicit) => {
    const target = conversationFileTarget(destination,implicit);
    if (target) return conversationFileControl(label,target);
  });
  if (editor) chat.addEventListener("open-chat-file",event=>post("openConversationFile",{...event.detail,workspaceKey}));
  const agents = subagentInspector(chat,by("subagentCount"),(start,id)=>
    post("subagentConversation",{conversationKey:reportingKey,start,id}),fileReference);
  let schedule, reservedSchedule;
  let scheduleDraft = "", editingSchedule, savingScheduleEdit=false, scheduleFormRevision;
  const scheduleFields=["schedulePrompt","scheduleAt","scheduleFrequency","scheduleCount","scheduleInterval","scheduleUnit","scheduleTimeScope"];
  let newScheduleSuffix=".scheduleNew", reviewingKeptSchedule=false;
  const scheduleSuffix=()=>editingSchedule ? ".scheduleEdit" : newScheduleSuffix;
  function savedScheduleForm(key,suffix) {
    if (!key) return;
    try { return JSON.parse(readDraft(key+suffix,true) || "null"); } catch { return null; }
  }
  function removeScheduleForm(key,suffix,revision) {
    if (revision && savedScheduleForm(key,suffix)?.revision===revision) saveDraft(key+suffix,"",true);
  }
  function showScheduleDraft(dirty) {
    const label=by("scheduleDraftStatus");
    label.hidden=!dirty;
    label.textContent=dirty ? (editingSchedule ? "Unsaved changes to this schedule" : "Draft · not scheduled") : "";
    by("discardScheduleDraft").hidden=!dirty || !!editingSchedule;
    if (!editor) by("dismissSchedule").textContent=dirty && !editingSchedule ? "Keep draft" : "Close";
  }
  function keepScheduleForm() {
    if (!draftKey) return;
    const values=Object.fromEntries(scheduleFields.map(id=>[id,by(id).value]));
    if (!editor && by("scheduleEnd")?.value) values.scheduleEnd=by("scheduleEnd").value;
    if (!editor && by("scheduleInterval").dataset.exactMinutes)
      values.exactMinutes=by("scheduleInterval").dataset.exactMinutes;
    scheduleFormRevision=crypto.randomUUID();
    saveDraft(draftKey+scheduleSuffix(),JSON.stringify({values,expected:editingSchedule,revision:scheduleFormRevision}),true);
    showScheduleDraft(true);
  }
  const defaultScheduleHelp=by("saveSchedule").ariaDescription;
  function updateScheduleDraft(text) {
    scheduleDraft = text;
    const excess = text.length - 8000;
    by("scheduleLength").textContent = text && !text.trim() ? "Message is empty · Enter text to schedule." : excess > 0
      ? "Shorten by " + excess.toLocaleString() + (excess === 1 ? " character" : " characters") + " to schedule (8,000 maximum)."
      : text.length.toLocaleString() + " of 8,000 characters";
    by("schedulePrompt").setAttribute("aria-invalid",String(excess > 0 || !!text && !text.trim()));
    by("saveSchedule").disabled = excess > 0 || !text.trim() || savingScheduleEdit || (reviewingKeptSchedule && !!schedule) ||
      (!editor && (by("saveSchedule").dataset.pendingReferences==="true" || by("saveSchedule").dataset.invalidInterval==="true" || by("scheduleEnd")?.validity?.customError || by("scheduleEnd")?.dataset.checking==="true")) ||
      Boolean(editingSchedule && !matchesSchedule(editingSchedule,schedule));
  }
  if (!editor) window.syncScheduleSave=()=>updateScheduleDraft(by("schedulePrompt").value);
  by("schedulePrompt").oninput = event => { updateScheduleDraft(event.target.value); keepScheduleForm(); };
  function matchesSchedule(previous,item) {
    return !!item && previous.id===item.id && previous.remaining===item.remaining && previous.nextAt===item.nextAt;
  }
  function localScheduleTime(time) {
    const date=new Date(time);
    return new Date(time-date.getTimezoneOffset()*60000).toISOString().slice(0,19);
  }
  function scheduleInstant() {
    const at=by("scheduleAt").value;
    // Keep precision and the original side of a daylight-saving overlap when editing.
    if (editingSchedule && [at,at+":00"].includes(localScheduleTime(editingSchedule.nextAt))) return editingSchedule.nextAt;
    const date=new Date(at);
    // A spring-forward gap is normalized to a different wall-clock time by Date.
    const wallTime=date.getTime()-date.getTimezoneOffset()*60000;
    return wallTime===Date.parse(at+"Z") ? date.getTime() : NaN;
  }
  function calendarSchedule() {
    const frequency=by("scheduleFrequency").value;
    if (editor || editingSchedule || !["weekdays","weekly"].includes(frequency)) return;
    const date=new Date(scheduleInstant());
    if (!Number.isFinite(date.getTime())) return;
    const weekly=frequency==="weekly", weekday=date.getDay();
    if (!weekly && (weekday===0 || weekday===6)) date.setDate(date.getDate()+(weekday===6 ? 2 : 1));
    return {start:date.getTime(),cron:date.getMinutes()+" "+date.getHours()+" * * "+(weekly ? weekday : "1-5"),
      hint:(weekly ? "Every "+date.toLocaleDateString(undefined,{weekday:"long"}) : "Monday to Friday")+
        " at "+date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})+" local time."+
        (date.getTime()!==scheduleInstant() ? " First run moves to Monday." : "")+
        (date.getSeconds() ? " Following runs start on the minute." : "")};
  }
  if (!editor && window.desktopSchedulePreview) {
    for (const [value,name] of [["weekdays","Weekdays"],["weekly","Weekly on selected day"]])
      by("scheduleFrequency").add(new Option(name,value));
  }
  function drawSchedulePreview() {
    const preset=calendarSchedule();
    const repeat=by("scheduleFrequency").value==="repeat" || !!preset;
    const open=by("scheduleFrequency").value==="open" && !!editingSchedule?.cron;
    by("scheduleRecurrence").hidden=!repeat;
    by("scheduleCount").disabled=!repeat;
    by("scheduleInterval").disabled=!repeat || !!editingSchedule?.cron || !!preset;
    if (!editor && window.desktopSchedulePreview) {
      for (const name of ["scheduleInterval","scheduleUnit"]) by(name).closest("label").hidden=!!preset;
    }
    const unit=Number(by("scheduleUnit").value)||1;
    by("scheduleUnit").disabled=by("scheduleInterval").disabled;
    by("scheduleInterval").max=String(43200/unit);
    const count=repeat ? Number(by("scheduleCount").value) : 1;
    const minutes=repeat ? Number(by("scheduleInterval").value)*unit : 0;
    const start=scheduleInstant();
    if (!editor && window.desktopSchedulePreview) {
      const scope=by("scheduleTimeScope");
      scope.parentElement.hidden=!(repeat || open) || !window.canRetimeSeries(editingSchedule?.cron);
      window.desktopSchedulePreview(by("schedulePreview"),{
        changeRecurringTime:!scope.parentElement.hidden && scope.value==="series",
        model:editingSchedule ? editingSchedule.model : by("models").value,
        profile:editingSchedule ? editingSchedule.profile : by("presets").value,
        cron:preset?.cron || editingSchedule?.cron,remaining:open ? null : count,hint:preset?.hint,
        intervalMinutes:window.scheduleMinutes(by("scheduleInterval"),by("scheduleUnit")),nextAt:preset?.start ?? start,paused:editingSchedule?.paused,
      });
      return;
    }
    if ((repeat || open) && editingSchedule?.cron) {
      by("schedulePreview").textContent="Following runs use cron "+editingSchedule.cron+" (local time)"+(open ? " until cancelled." : ".");
      return;
    }
    const valid=Number.isFinite(start) && (!repeat || (Number.isInteger(count) && count>=2 && count<=10 &&
      Number.isInteger(minutes) && minutes>=1 && minutes<=43200));
    const times=valid ? Array.from({length:count},(_,i)=>new Date(start+i*minutes*60000).toLocaleString()) : [];
    by("schedulePreview").textContent=times.length ? (repeat ? "Planned local runs · " : "Runs once · ")+times.join(" · ") : "";
  }
  const changeScheduleTime=()=>{drawSchedulePreview();keepScheduleForm();};
  by("scheduleFrequency").onchange=changeScheduleTime;
  by("scheduleTimeScope").onchange=changeScheduleTime;
  by("scheduleUnit").onchange=changeScheduleTime;
  for (const id of ["scheduleCount","scheduleAt","scheduleInterval"]) by(id).oninput=changeScheduleTime;
  function fillScheduleForm(item,draft) {
    scheduleFormRevision=draft?.revision;
    if (!editor && by("scheduleEnd")?.setCustomValidity) {
      by("scheduleEnd").value=draft?.values?.scheduleEnd || "";
      by("scheduleEnd").setCustomValidity("");
      by("scheduleCount").readOnly=false;
    }
    updateScheduleDraft(item ? item.prompt : reviewingKeptSchedule ? "" : composerText());
    by("schedulePrompt").value=scheduleDraft;
    const suggested=!editor && Number(by("manageSchedule").dataset.suggestedAt);
    by("scheduleAt").value=localScheduleTime(item?.nextAt ?? (suggested || Math.ceil((Date.now()+20*60000)/60000)*60000));
    by("scheduleUntilCancelled").hidden=by("scheduleUntilCancelled").disabled=!item?.cron;
    by("scheduleTimeScope").value="next";
    by("scheduleFrequency").value=item?.remaining===null ? "open" : item?.remaining>1 ? "repeat" : "once";
    by("scheduleCount").value=item?.remaining>1 ? item.remaining : 2;
    delete by("scheduleInterval").dataset.exactMinutes;
    by("scheduleInterval").value=item?.intervalMinutes ?? 20;
    by("scheduleUnit").value="1";
    if (!editor && window.desktopSchedulePreview) {
      for (const option of by("scheduleFrequency").options) if (["weekdays","weekly"].includes(option.value))
        option.hidden=option.disabled=!!item;
      if (item?.intervalMinutes) window.setScheduleDuration(by("scheduleInterval"),by("scheduleUnit"),item.intervalMinutes);
    }
    if (draft) {
      for (const id of scheduleFields) if (draft.values[id]!==undefined) by(id).value=draft.values[id];
      delete by("scheduleInterval").dataset.exactMinutes;
      if (draft.values.exactMinutes) by("scheduleInterval").dataset.exactMinutes=draft.values.exactMinutes;
      updateScheduleDraft(by("schedulePrompt").value);
    }
    if (!editor) window.prepareScheduleMessage?.(scheduleDraft,!item && !draft && !reviewingKeptSchedule ? pastes?.metadata() : "");
    showScheduleDraft(!!draft);
    drawSchedulePreview();
  }
  function drawSchedule(item) {
    if (schedule && !item && !editingSchedule) fillScheduleForm(null,savedScheduleForm(draftKey,newScheduleSuffix));
    schedule = item;
    by("heldFollowup").hidden=!schedule?.heldForReview;
    by("heldFollowupPrompt").textContent=schedule?.heldForReview ? schedule.prompt : "";
    by("runDueFollowup").disabled=false;
    const inspecting=reviewingKeptSchedule && !!item && !editingSchedule;
    by("scheduleForm").hidden = !!item && !editingSchedule && !inspecting;
    if (inspecting) {
      by("scheduleStatus").textContent="This chat already has a schedule. You can keep editing this draft until the current follow-up finishes.";
      updateScheduleDraft(scheduleDraft);
    }
    by("cancelSchedule").hidden = !item || !!editingSchedule || inspecting;
    by("editSchedule").hidden = !item || !!editingSchedule || inspecting;
    by("cancelScheduleEdit").hidden = !editingSchedule;
    by("cancelScheduleEdit").disabled=savingScheduleEdit;
    by("saveSchedule").textContent=editingSchedule ? "Save changes" : "Schedule";
    if (editingSchedule) {
      updateScheduleDraft(scheduleDraft);
      const stale="The schedule changed while you were editing. Cancel edit to review its latest details.";
      if (!matchesSchedule(editingSchedule,item)) by("scheduleStatus").textContent=stale;
      else if (by("scheduleStatus").textContent===stale) by("scheduleStatus").textContent="";
    }
    const summary = item ? (item.paused ? "Paused · " : "")+new Date(item.nextAt).toLocaleString()+" · "+(item.remaining===null ? "until cancelled" : item.remaining+" remaining") : "";
    by("scheduledDetails").hidden=!!editingSchedule;
    const recurrence = item?.cron ? " · cron "+item.cron+" (local time)" : item?.remaining>1 ?
      " · every "+(!editor && window.scheduleDuration ? window.scheduleDuration(item.intervalMinutes) : item.intervalMinutes+" min") : "";
    by("scheduledDetails").textContent = item ? item.prompt+" — "+summary+recurrence : "";
    if (!editor) {
      if (item?.cron && !editingSchedule && window.showCalendarSummary)
        window.showCalendarSummary(by("scheduledDetails"),item,item.prompt+" — "+summary);
      by("manageSchedule").dataset.hasSchedule=String(!!item);
      const state=by("scheduleSavedState");
      state.hidden=!item || !!editingSchedule;
      state.textContent=item?.paused ? "Paused" : "Scheduled";
    }
    actionLabel(by("manageSchedule")).textContent = summary ? "Scheduled follow-up · "+summary : "Scheduled follow-up";
  }
  by("runDueFollowup").onclick = () => {
    if (!schedule?.heldForReview) return;
    by("runDueFollowup").disabled=true;
    const {id,nextAt,remaining}=schedule;
    post("runDueFollowup",{conversationKey:reportingKey,expected:{id,nextAt,remaining}});
    prompt.focus();
  };
  by("manageSchedule").onclick = () => {
    if (!editor) {
      const destination=by("scheduleDestination");
      destination.textContent=destination.title=by("conversationTitle").textContent;
    }
    by("scheduleStatus").textContent = "";
    const requested=!editor && by("manageSchedule").dataset.scheduleSuffix;
    newScheduleSuffix=requested && /^\.scheduleNew(?:\.[a-f0-9-]{36})?$/.test(requested) ? requested : ".scheduleNew";
    reviewingKeptSchedule=!!requested;
    const edit=!requested && savedScheduleForm(draftKey,".scheduleEdit");
    editingSchedule=edit?.expected;
    fillScheduleForm(editingSchedule,edit || savedScheduleForm(draftKey,newScheduleSuffix));
    drawSchedule(schedule);
    by("scheduleDialog").showModal();
    if (!editor) by("schedulePrompt").scrollTop=0;
    post("getSchedule",{conversationKey:reportingKey});
  };
  by("editSchedule").onclick = () => {
    if (!schedule) return;
    editingSchedule=schedule;
    by("scheduleStatus").textContent="";
    fillScheduleForm(schedule);
    drawSchedule(schedule);
    by("schedulePrompt").focus();
  };
  by("cancelScheduleEdit").onclick = () => {
    removeScheduleForm(draftKey,".scheduleEdit",scheduleFormRevision);
    editingSchedule=undefined;
    by("scheduleStatus").textContent="";
    fillScheduleForm(null,savedScheduleForm(draftKey,newScheduleSuffix));
    drawSchedule(schedule);
    by(schedule ? "editSchedule" : "schedulePrompt").focus();
  };
  by("discardScheduleDraft").onclick=()=>{
    removeScheduleForm(draftKey,newScheduleSuffix,scheduleFormRevision);
    fillScheduleForm();
    by("scheduleStatus").textContent="";
    by("schedulePrompt").focus();
  };
  by("scheduleForm").onsubmit = event => {
    event.preventDefault();
    if (by("saveSchedule").disabled) return;
    if (!editingSchedule && (missingPreset || savingPreset)) {
      by("scheduleStatus").textContent = savingPreset ? "Wait for the routing profile to finish saving." : "Choose an available routing profile before scheduling.";
      return;
    }
    by("scheduleStatus").textContent = "";
    const repeat=by("scheduleFrequency").value==="repeat";
    const preset=calendarSchedule();
    const nextAt=preset?.start ?? scheduleInstant();
    if (!Number.isFinite(nextAt)) {
      by("scheduleStatus").textContent="Choose a valid local time. That time is unavailable in your time zone.";
      by("scheduleAt").focus();
      return;
    }
    const fields={conversationKey:reportingKey,draftRevision:scheduleFormRevision,
      prompt:scheduleDraft,remaining:by("scheduleFrequency").value==="open" && editingSchedule?.cron ? null : (repeat || preset) ? Number(by("scheduleCount").value) : 1,
      ...(preset && {cron:preset.cron}),
      ...(repeat && !editingSchedule?.cron && {intervalMinutes:!editor && window.scheduleMinutes ?
        window.scheduleMinutes(by("scheduleInterval"),by("scheduleUnit")) :
        Number(by("scheduleInterval").value)*(Number(by("scheduleUnit").value)||1)}),nextAt};
    if (editingSchedule) {
      const {id,nextAt,remaining}=editingSchedule;
      savingScheduleEdit=true;
      by("scheduleForm").inert=true;
      by("saveSchedule").disabled=true;
      by("cancelScheduleEdit").disabled=true;
      const recurring=!editor && editingSchedule.cron && by("scheduleTimeScope").value==="series" && fields.remaining!==1;
      post("editSchedule",{...fields,...(recurring && {changeRecurringTime:true}),expected:{id,nextAt,remaining}});
    } else {
      by("scheduleForm").inert=true;
      post("createSchedule",{...fields,model:by("models").value,profile:by("presets").value});
    }
  };
  by("cancelSchedule").onclick = () => {
    if (schedule) post("cancelSchedule",{conversationKey:reportingKey,id:schedule.id});
  };
  by("closeSchedule").onclick = () => by("scheduleDialog").close();
  chat.addEventListener("open-chat-citation",event => {
    if (!locked && workspaceKey) post(editor ? "resume" : "openConversationReference",{...event.detail,workspaceKey});
  });
  let runningKey, activeSide = false, savedSession = false, held = true, waiting = [], replyHasText = false;
  let queueRevision = 0, activeFollowup, runFileScope, checkingRevision, retryAfterPreset;
  const desktopQueue = editor ? undefined : window.createDesktopFollowupQueue?.(by,{
    readDraft,saveDraft,getItems:() => waiting,setItems:items => { waiting = items; writeWaiting(); },
    resume:() => { held = false; writeWaiting(); startNext(false); },sendNext:() => startNext(true),
    currentText:outgoingText,
    fileScope:()=>draftKey?.endsWith(".new") ? runFileScope : draftKey,
    queueWithFiles(item) {
      if (isRecalling() || item.text!==outgoingText() || waiting.length>=20 || exceedsMessageLimit(item.text)) return false;
      waiting.push(item);
      if (waiting.length===1) held=false;
      writeWaiting();
      setComposer(""); prompt.oninput();
      return true;
    },
    continueQueue:()=>startNext(false)
  });
  by("sideQuestion").onchange = () => {
    if (!editor && draftKey && !isRecalling()) saveDraft(draftKey+".sideQuestion",by("sideQuestion").checked ? "1" : "");
    updateSend();
    estimateDraft();
  };
  if (!editor) by("sideTurn").onclick=()=>{
    by("sideQuestion").checked=false;
    by("sideQuestion").onchange();
    prompt.focus();
  };
  function writeWaiting() {
    queueRevision++;
    if (draftKey) saveDraft(draftKey+".pending",waiting.length ? JSON.stringify(waiting) : "");
    drawWaiting();
  }
  function drawWaiting() {
    by("sideLabel").hidden = !savedSession || locked;
    if (historyPicker) by("browsePrompts").hidden=!savedSession || locked;
    by("steerTurn").hidden = !runningKey || activeSide;
    by("queueTurn").hidden = !runningKey;
    by("queueTurn").disabled = by("steerTurn").disabled = !prompt.value.trim() || waiting.length >= 20;
    if (desktopQueue) {
      desktopQueue.render({revision:queueRevision,busy:locked || !!runningKey,held,runningKey,canSend:!draftBlocked(),
        canQueue:!by("queueTurn").disabled});
      return;
    }
    const list = by("pendingTurns");
    list.hidden = !waiting.length;
    list.replaceChildren(...waiting.map((item,index) => {
      const li = document.createElement("li"), label = document.createElement("span");
      const liveSteer = item.kind==="steer" && !!runningKey && item.turnKey===runningKey;
      const state = liveSteer ? "Steering pending" : held ? "Held" : "Queued";
      label.textContent = state + " · " + item.text.slice(0,120);
      label.title = item.text;
      li.append(label);
      function action(text,click) {
        const button = document.createElement("button");
        button.type = "button"; button.textContent = text; button.onclick = click; li.append(button);
      }
      if (!locked && index===0) action("Send next",() => startNext(true));
      if (!liveSteer) action("Remove",() => { waiting = waiting.filter(other => other.id!==item.id); writeWaiting(); });
      return li;
    }));
  }
  function enqueueInput(kind) {
    const text = outgoingText();
    if (!runningKey || !text.trim() || waiting.length>=20 || kind==="steer" && activeSide || exceedsMessageLimit(text)) return;
    const item = {id:crypto.randomUUID(),kind,text,turnKey:runningKey};
    waiting.push(item);
    if (waiting.length===1) held = false;
    writeWaiting();
    if (kind==="steer") post("steer",{conversationKey:runningKey,id:item.id,text});
    if (!restoreParkedDraft()) {setComposer(""); prompt.oninput();}
  }
  by("steerTurn").onclick = () => enqueueInput("steer");
  by("queueTurn").onclick = () => enqueueInput("queue");
  function startNext(explicit) {
    if (locked || runningKey || !waiting.length || checkingRevision!==undefined || desktopQueue?.editing || !explicit && (held || desktopQueue?.paused)) return;
    if (desktopQueue && !explicit && savingPreset) {
      // Attachment validation can finish before the new profile is saved.
      retryAfterPreset=queueRevision;
      return;
    }
    if (desktopQueue && draftBlocked()) {
      held = true;
      drawWaiting();
      return;
    }
    const item = waiting[0];
    if (!explicit && item.kind==="steer") return;
    const queueFiles=item.attachments?.length ? {id:item.id,scope:item.fileScope,items:item.attachments} : undefined;
    if (queueFiles) {
      const model=by("models").value, profile=by("presets").value, revision=queueRevision;
      const queueChanged=()=>item!==waiting[0] || revision!==queueRevision;
      const routeChanged=()=>model!==by("models").value || profile!==by("presets").value;
      checkingRevision=revision;
      transport.queueFiles({action:"check",queueId:item.id,scope:item.fileScope,items:item.attachments,prompt:item.text,model,profile})
        .then(()=>{
          if (!queueChanged() && !routeChanged() && !locked && !runningKey && !desktopQueue?.editing &&
              (explicit || !held && !desktopQueue?.paused))
            sendItem(item,queueFiles);
        }).catch(error=>{
          if (queueChanged() || routeChanged()) return;
          held=true;
          item.problem=error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"");
          by("status").textContent=item.problem;
          writeWaiting();
        }).finally(()=>{
          checkingRevision=undefined;
          // Neither a success nor an error validates a different route. Only
          // automatic queues may retry without another explicit Send next.
          if (queueChanged() || !explicit && routeChanged()) startNext(false);
          else if (routeChanged()) {
            held=true;
            by("status").textContent="The model or profile changed. Choose Send next again to check the attachments.";
            drawWaiting();
          }
        });
      return;
    }
    sendItem(item);
  }
  function sendItem(item,queueFiles) {
    if (submit(item.text,false,{queued:true,queueFiles,forwardedPrompt:item.forwardedPrompt})) {
      activeFollowup = item;
      waiting.shift();
      held = false;
      writeWaiting();
    } else if (desktopQueue) {
      // Another window can take this chat while attachments are checked.
      // Keep the item and expose Resume queue just as for a blocked start.
      held=true;
      drawWaiting();
    }
  }
  // Returning to a saved passage can split an existing gap into two.
  const historyGaps=new Map();
  function addHistoryGap(target,index,gapBefore) {
    if (target && gapBefore != null) {
      const historyGap = document.createElement("button");
      historyGaps.set(index,historyGap);
      historyGap.type = "button";
      historyGap.className = "history-gap";
      historyGap.textContent = "Load messages between these turns";
      historyGap.dataset.before = gapBefore;
      historyGap.onclick = () => {
        if (historyGap.getAttribute("aria-busy") === "true" || pendingReadingPage?.gapAfter===index) return;
        historyGap.setAttribute("aria-busy","true");
        post("historyPage",{before:Number(historyGap.dataset.before),gapAfter:index,conversationKey:reportingKey});
      };
      target.after(historyGap);
    }
  }
  function fillHistoryGap(gapAfter,entries,cursor) {
    const gap=historyGaps.get(gapAfter), next=gap.nextSibling;
    for (const entry of entries) {
      if (entry.index<=gapAfter) continue;
      row(entry.role==="user"?"You":"CodeFactory",entry.text,false,entry.index,entry.work,entry);
      chat.insertBefore(chat.lastElementChild,next);
    }
    if (cursor==null || cursor<=gapAfter+1) {
      if (document.activeElement===gap) gap.previousElementSibling?.focus({preventScroll:true});
      gap.remove();
      historyGaps.delete(gapAfter);
    } else {
      gap.dataset.before=cursor;
      gap.removeAttribute("aria-busy");
    }
  }
  function focusHistoryMessage(index,gapBefore,sessionId,sourceTurn) {
    const target = chat.querySelector('article[data-message-index="'+index+'"]');
    if (!target) return;
    addHistoryGap(target,index,gapBefore);
    groupThinkingRows();
    const thinking = target.closest(".turn-thinking");
    if (thinking) thinking.open = true;
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"center"});
    target.dispatchEvent(new CustomEvent("focus-search-result",{bubbles:true,detail:{sessionId,index,sourceTurn}}));
  }
  let reply,
    draftKey,
    locked = false;
  let setupIncomplete = !editor && !!by("setupActions");
  let imageRoutes, imageEstimate, checkedImageDraft = false, imageNames = [], hasMissingAttachments = false, hasTextAttachments = false;
  let attachedItems=[], failedAttachments=null;
  // IDs identify immutable picked snapshots, including two selections from the same file.
  const retryAvailable=ref=>attachedItems.some(item=>item.id===ref.id && item.kind!=="missing");
  function retryFiles() {return failedAttachments?.filter(retryAvailable) || [];}
  function showRetryAttachments() {
    const list=by("retryAttachments"), items=failedAttachments || [];
    list.replaceChildren(...items.map(ref=>{
      const li=document.createElement("li");
      li.textContent=(ref.label || ref.name)+(retryAvailable(ref) ? "" : " · unavailable");
      return li;
    }));
    list.hidden=!items.length;
    by("retryAttachmentSummary").textContent=failedAttachments===null ? "This older failure has no saved attachment list." :
      items.length ? "Attachments from the failed message" : "The failed message had no attachments.";
    by("retryOmitField").hidden=failedAttachments!==null && items.every(retryAvailable);
    by("retryOmit").checked=false;
  }
  const imagePastePending = editor ? undefined : window.createImagePaste?.(by,updateSend);
  function draftText() {
    return by("retryDialog").open ? by("retryText").value : composerText();
  }
  function composerUnavailable() {
    return locked || setupIncomplete || awaitingDraftReady || prompt.readOnly;
  }
  let peerConversationRunning = false;
  function draftBlocked(requestedModel) {
    const waitingForModel = by("draftModelNotice")?.hidden === false;
    return peerConversationRunning || composerUnavailable() || missingPreset || savingPreset ||
      (waitingForModel && !requestedModel);
  }
  function updateSend() {
    drawWaiting();
    if (!editor && by("welcomeCheck")) by("welcomeCheck").hidden=setupIncomplete || !!savedSession || !!locked ||
      !!prompt.value.trim() || !!attachedItems.length || !draftKey || draftBlocked();
    // Ordinary drafts can use the picker immediately. For possible directives
    // only the engine decides whether the text names a model or is an ordinary instruction.
    const retry=by("retryDialog").open;
    const draftFiles=!isRecalling();
    const hasImages=retry ? retryFiles().some(item=>item.kind==="image") : draftFiles && imageNames.length>0;
    const needsEstimate = hasImages && /^\s*(?:\/model|(?:please\s+)?use)(?:\s|$)/i.test(draftText());
    const requested = needsEstimate && imageEstimate?.requestedModel;
    const blocked = draftBlocked(requested);
    by("executePlan").disabled = locked || peerConversationRunning || missingPreset || savingPreset;
    const checking = needsEstimate && !imageEstimate;
    const unknown = needsEstimate && imageEstimate?.unavailable;
    const model = requested || by("models").value;
    const incompatible = hasImages && imageRoutes && !checking && !unknown &&
      !(model ? imageRoutes.models.includes(model) : imageRoutes.profiles.includes(by("presets").value));
    if (!editor) document.documentElement?.toggleAttribute?.("data-image-warning",!!imageRoutes &&
      !(model ? imageRoutes.models.includes(model) : imageRoutes.profiles.includes(by("presets").value)));
    if (!editor) document.documentElement?.toggleAttribute?.("data-profile-images",!!imageRoutes?.models.length);
    const warning = by("imageCompatibility");
    if (!needsEstimate) checkedImageDraft=false;
    else if (imageEstimate) checkedImageDraft=true;
    warning?.setAttribute("aria-busy",String(!!checking));
    if (warning && !(checking && checkedImageDraft)) {
      warning.hidden = !(incompatible || unknown || checking);
      if (!warning.hidden) {
        by("imageCompatibilityHint").textContent = checking ? "Checking image compatibility…"
          : unknown ? "Could not check the model in this draft. Check the model name or edit the request."
          : requested ? "The model named in this draft cannot accept images. Change the model name or remove the images."
          : imageRoutes.models.length ? (model ? "This model" : "This routing profile") + " cannot accept images."
          : "This provider profile has no image-capable model. Change the provider profile in Settings or remove the images.";
        by("chooseImageModel").hidden = !incompatible || !!requested || !imageRoutes?.models.length;
      }
    }
    const needsAttachmentMessage = draftFiles && !editor && hasTextAttachments && !imageNames.length && !draftText().trim();
    const hint = by("attachmentMessageHint");
    if (hint) {
      hint.hidden = !needsAttachmentMessage || locked;
      hint.textContent = hint.hidden ? "" : hint.dataset.change ?
        "What should I check in "+(hint.dataset.changeFilename ? "this change?" : "the attached changes?") :
        "Add a message to send the attached text.";
    }
    suggestions.updateButtons(blocked);
    by("send").disabled = blocked || needsAttachmentMessage || draftFiles && (context.links?.blocked() || hasMissingAttachments) ||
      !!imagePastePending?.() || incompatible || !!checking || !!unknown || (hasImages && !imageRoutes);
    if (retry) {
      by("sendRetry").disabled = blocked || (!draftText().trim() && (editor || !hasImages)) ||
        (!by("retryOmitField").hidden && !by("retryOmit").checked) ||
        !!incompatible || !!checking || !!unknown || (hasImages && !imageRoutes);
      by("retrySendStatus").textContent=warning && !warning.hidden ? by("imageCompatibilityHint").textContent : "";
    }
  }
  const retryButton=by("editRetry"), retryFallback=retryButton.parentElement;
  let resumableFailureIndex;
  let failedMessage="", failedIndex="", failedSide=false, outgoingRow;
  let submittedDraft;
  function placeRetry() {
    const canRetry=!!failedMessage || !!failedAttachments?.length;
    let target=canRetry && outgoingRow?.isConnected ? outgoingRow : null;
    if (!target && canRetry && /^\d+$/.test(failedIndex)) {
      target=chat.querySelector('article[data-message-index="'+failedIndex+'"]');
    }
    const parent=target || retryFallback;
    if (parent && retryButton.parentElement!==parent) parent.append(retryButton);
    retryButton.hidden=!canRetry;
  }
  function readDraft(key,shared=false) {
    if (editor) return editor.getState()?.[key] || "";
    const storage=transport.secondary && !shared ? sessionStorage : localStorage;
    return storage.getItem("codefactory.draft."+key) || "";
  }
  function saveDraft(key,text,shared=false) {
    if (!key) return;
    if (editor) {
      const state={...editor.getState()};
      if (text) state[key]=text;
      else delete state[key];
      editor.setState(state);
    } else {
      const storage=transport.secondary && !shared ? sessionStorage : localStorage;
      if (text) storage.setItem("codefactory.draft."+key,text);
      else storage.removeItem("codefactory.draft."+key);
    }
  }
  let awaitingDraftReady = false, currentLocation, workspaceKey;
  let firstDraftKey,firstDraftVisible;
  function syncFirstDraftVisibility() {
    if (!firstDraftKey || firstDraftKey!==draftKey || locked) return;
    const visible=!!composerText().trim() || !!(imageNames.length || hasMissingAttachments || hasTextAttachments);
    if (visible===firstDraftVisible) return;
    firstDraftVisible=visible;
    post("firstDraftVisibility",{conversationKey:currentLocation,visible});
  }
  function saveComposer(key) {
    if (!key) return;
    saveDraft(key,composerText());
    if (!editor) saveDraft(key+".sideQuestion",by("sideQuestion").checked ? "1" : "");
    if (pastes) saveDraft(key+".pastes",pastes.metadata());
  }
  const closeTabDialog=by("closeConversationTabDialog");
  function setTabClosing(pending) {
    for (const button of closeTabDialog.querySelectorAll("button")) button.disabled=pending;
    closeTabDialog.oncancel=pending ? event=>event.preventDefault() : null;
  }
  if (closeTabDialog) {
    const requestClose=async save=>{
      if (save && closeTabDialog.dataset.savedOnly==="true") {
        if (privateDraftGuard.hasPending()) {
          by("closeConversationTabStatus").textContent="The drafts changed. Review them before closing.";
          return privateDraftGuard.describeClose(true);
        }
        post("closeConversationTab");
        return;
      }
      const sessionId=by("sessions").value;
      if (!save && !sessionId) {closeTabDialog.close();post("closeConversationTab");return;}
      if (save && imagePastePending?.()) {
        by("closeConversationTabStatus").textContent="Wait for the pasted image to finish attaching.";
        return;
      }
      if (save && closeTabDialog.dataset.active==="true" && sessionId && (readDraft(draftKey,true).trim() || readDraft(draftKey+".pending",true))) {
        by("closeConversationTabStatus").textContent="This conversation already has a draft in the main tab. Keep editing to preserve both drafts.";
        return;
      }
      if (save) {keepRecallEdit();restoreParkedDraft();}
      const composer=save ? {text:composerText(),sideQuestion:readDraft(draftKey+".sideQuestion"),pastes:pastes?.metadata() || "",mentions:readDraft(draftKey+".mentions"),
        model:readDraft(draftKey+".model"),pending:readDraft(draftKey+".pending"),queuePaused:readDraft(draftKey+".queuePaused"),
        queueEdit:readDraft(draftKey+".queueEdit")} : undefined;
      setTabClosing(true);
      by("closeConversationTabStatus").textContent=save ? "Saving draft…" : "Closing…";
      if (save) {
        try {
          const key=draftKey;
          const edits=new Set(privateDraftGuard.edits().map(row=>row.key)), parked=privateDraftGuard.keys();
          if (edits.size || parked.length) {
            for (const editedKey of edits) window.promptEdits.check(editedKey);
            const destinations=[...parked];
            if (closeTabDialog.dataset.active==="true" && sessionId) destinations.push(key);
            if (destinations.length) await privateDraftGuard.check(destinations);
            if (key!==draftKey) throw Error("The drafts changed. Review them before closing.");
          }
          for (const editedKey of edits) window.promptEdits.save(editedKey);
          for (const parkedKey of parked) await privateDraftGuard.save(parkedKey);
          if (key!==draftKey || privateDraftGuard.keys().length) throw Error("The drafts changed. Review them before closing.");
          if (closeTabDialog.dataset.active==="false") {
            post("closeConversationTab");
            return;
          }
        } catch (error) {
          setTabClosing(false);
          by("closeConversationTabStatus").textContent=error.message;
          return;
        }
      }
      post("closeSavedConversationTab",{sessionId,conversationKey:currentLocation,composer,
        discardQueue:save ? undefined : waiting.filter(item=>item.attachments?.length).map(item=>item.id)});
    };
    by("saveCloseConversationTab").onclick=()=>requestClose(true);
    by("confirmCloseConversationTab").onclick=()=>requestClose(false);
  }
  function selectDraft(location) {
    workspaceKey = location.workspaceKey;
    if (currentLocation !== location.conversationKey || draftKey !== location.draftKey) clearDraftEstimate();
    if (currentLocation !== location.conversationKey) {
      awaitingDraftReady = true;
      modelOwner = pendingModel = undefined;
    }
    currentLocation = location.conversationKey;
    updateSend();
    if (draftKey===location.draftKey) return placeRetry();
    // Older versions saved a single draft per workspace. Give it to the
    // unsent conversation once, since its original session is unknown.
    const newKey=location.workspaceKey+".new";
    const legacy=readDraft(location.workspaceKey);
    if (legacy && !readDraft(newKey)) saveDraft(newKey,legacy);
    if (legacy) saveDraft(location.workspaceKey,"");
    if (draftKey && location.firstWorkspace && !readDraft(location.draftKey)) {
      saveComposer(location.draftKey);
      saveDraft(location.draftKey+".mentions",readDraft(draftKey+".mentions"));
      saveDraft(draftKey+".mentions","");
      saveDraft(draftKey,"");
      saveDraft(draftKey+".pastes","");
      if (!readDraft(location.draftKey+".model")) {
        saveDraft(location.draftKey+".model",readDraft(draftKey+".model"));
        saveDraft(draftKey+".model","");
      }
      post("adoptSetupAttachments",{draftKey:location.draftKey});
    }
    if (draftKey && location.adoptFrom===draftKey) {
      saveComposer(location.draftKey);
      saveDraft(location.draftKey+".mentions",readDraft(draftKey+".mentions"));
      saveDraft(draftKey+".mentions","");
      saveDraft(draftKey,"");
      saveDraft(draftKey+".pastes","");
      saveDraft(location.draftKey+".model",readDraft(draftKey+".model"));
      saveDraft(draftKey+".model","");
      saveDraft(location.draftKey+".failed",failedMessage);
      saveDraft(location.draftKey+".failedAttachments",failedAttachments===null ? "" : JSON.stringify(failedAttachments));
      saveDraft(draftKey+".failedAttachments","");
      saveDraft(location.draftKey+".failedSide",failedSide ? "1" : "");
      saveDraft(draftKey+".failedSide","");
      saveDraft(draftKey+".failed","");
      saveDraft(location.draftKey+".failedIndex",failedIndex);
      saveDraft(draftKey+".failedIndex","");
    } else {
      setComposer(readDraft(location.draftKey),readDraft(location.draftKey+".pastes"));
      failedMessage=readDraft(location.draftKey+".failed");
      try {failedAttachments=JSON.parse(readDraft(location.draftKey+".failedAttachments") || "null");}
      catch {failedAttachments=null;}
      if (!Array.isArray(failedAttachments)) failedAttachments=null;
      failedSide=readDraft(location.draftKey+".failedSide")==="1";
      failedIndex=readDraft(location.draftKey+".failedIndex");
    }
    if (location.adoptFrom === draftKey && waiting.length) {
      saveDraft(draftKey+".pending","");
      saveDraft(location.draftKey+".pending",JSON.stringify(waiting));
    } else {
      try { waiting=JSON.parse(readDraft(location.draftKey+".pending") || "[]"); } catch { waiting=[]; }
      if (!Array.isArray(waiting)) waiting=[];
      if (desktopQueue) waiting = waiting.filter(item => item && typeof item.id === "string" &&
        typeof item.text === "string" && item.text.trim()).map(item => ({...item,kind:"queue"}));
      held=true;
    }
    desktopQueue?.selectScope(location.draftKey,location.adoptFrom);
    queueRevision++;
    draftKey=location.draftKey;
    insights.selectDetail?.(draftKey,location.adoptFrom);
    if (!editor) by("sideQuestion").checked=readDraft(draftKey+".sideQuestion")==="1";
    showInterruptedRecall();
    context.links?.load(draftKey);
    drawWaiting();
    placeRetry();
  }
  const jumpLatest = by("jumpLatest");
  const awayFromLatest = () => chat.scrollHeight - chat.clientHeight - chat.scrollTop > 32;
  // An open tab keeps its own place, including the decision to follow the end.
  // On first visit, resume the last position saved for this project and chat.
  const readingPositions=new Map(), readingReturns=new Map();
  const readingReturn=transcript && by("readingReturn");
  let pendingReadingPage, followOnReady;
  function savedReadingPosition() {
    if (!transcript || !draftKey) return;
    if (readingPositions.has(draftKey)) return readingPositions.get(draftKey);
    try {
      const anchor=JSON.parse(readDraft(draftKey+".reading",true) || "null");
      if (Number.isSafeInteger(anchor?.index) && anchor.index>=0 && Number.isFinite(anchor.offset)) return anchor;
    } catch { /* An unreadable position should not prevent opening a chat. */ }
  }
  function storeReadingPosition(anchor) {
    readingPositions.set(draftKey,anchor);
    const tabs=by("openConversationTabs").dataset;
    if (tabs.active!==tabs.current) return;
    try {
      saveDraft(draftKey+".reading",anchor ? JSON.stringify(anchor) : "",true);
    } catch { /* Retain the tab's in-memory position if local storage is full. */ }
  }
  function readingAnchor() {
    if (!transcript || !draftKey || !savedSession || !chat.clientHeight || pendingReadingPage) return;
    const top=chat.getBoundingClientRect().top;
    for (const article of chat.querySelectorAll("article[data-message-index]")) {
      const thinking=article.closest(".turn-thinking");
      const visible=thinking && !thinking.open ? thinking : article;
      const bounds=visible.getBoundingClientRect();
      if (bounds.height && bounds.bottom>top) {
        return {index:Number(article.dataset.messageIndex),offset:bounds.top-top,
          thinkingOpen:!!thinking?.open,promptOpen:!!article.querySelector('.prompt-disclosure[aria-expanded="true"]')};
      }
    }
  }
  function rememberReadingPosition() {
    if (!transcript || !draftKey || !savedSession || !chat.clientHeight || pendingReadingPage) return;
    if (!awayFromLatest()) return storeReadingPosition(null);
    const anchor=readingAnchor();
    if (anchor) storeReadingPosition(anchor);
  }
  function offerReturn(anchor) {
    if (!anchor) return;
    readingReturns.set(draftKey,anchor);
    readingReturn.hidden=false;
  }
  function dismissReturn() {
    bookmarks?.clearHighlight();
    readingReturns.delete(draftKey);
    readingReturn.hidden=true;
    chat.focus({preventScroll:true});
  }
  function restoreReadingPosition(anchor) {
    const article=chat.querySelector('article[data-message-index="'+anchor.index+'"]');
    if (!article) return false;
    const thinking=article.closest(".turn-thinking");
    if (thinking && anchor.thinkingOpen) thinking.open=true;
    if (anchor.promptOpen) article.querySelector('.prompt-disclosure[aria-expanded="false"]')?.click();
    const target=thinking && !thinking.open ? thinking : article;
    chat.scrollTop+=target.getBoundingClientRect().top-chat.getBoundingClientRect().top-anchor.offset;
    transcript?.alignTableRow?.();
    anchor.onReveal?.(article);
    return true;
  }
  function goToReadingPosition(anchor,returning=false) {
    if (restoreReadingPosition(anchor)) {
      if (returning) dismissReturn();
      return true;
    }
    // Load only one bounded page around the saved message, even if it is
    // thousands of messages away or inside a previously unloaded gap.
    const [gapAfter,gap]=[...historyGaps].find(([index,button])=>
      index<anchor.index && anchor.index<Number(button.dataset.before)) || [];
    const cursor=gap ? Number(gap.dataset.before) : before;
    if (cursor==null || anchor.index>=cursor) {
      if (returning) dismissReturn();
      return;
    }
    if (pendingReadingPage || gap?.getAttribute("aria-busy")==="true") return;
    if (locked) {
      if (returning) status.textContent="Return to earlier messages when the turn finishes.";
      return;
    }
    pendingReadingPage={anchor,cursor,gapAfter,returning,top:chat.scrollTop};
    by("earlier").disabled=true;
    post("historyPage",{conversationKey:reportingKey,before:Math.min(cursor,anchor.index+24),readingIndex:anchor.index});
    return true;
  }
  const showLatest = () => {
    chat.scrollTop = chat.scrollHeight;
    jumpLatest.hidden = true;
  };
  chat.onscroll = () => { jumpLatest.hidden = !awayFromLatest(); };
  function showPassage(index,onReveal) {
    transcriptFind?.close(false);
    bookmarks?.clearHighlight();
    const previous=readingAnchor();
    if (goToReadingPosition({index,offset:12,thinkingOpen:true,onReveal})) offerReturn(previous);
    else status.textContent=locked ? "Open earlier messages when the turn finishes." : "This passage is unavailable. Try again after loading finishes.";
    chat.focus({preventScroll:true});
  }
  const bookmarks=transcript && window.createPassageBookmarks?.({by,chat,status,goTo:showPassage});
  if (transcript) {
    // Opening the attachment list can shrink the viewport without a scroll
    // event. Follow only if the previous viewport was at the very end.
    if (typeof ResizeObserver==="function") {
      let previousWidth=chat.clientWidth;
      let previousHeight=chat.clientHeight;
      new ResizeObserver(()=>{
        const height=chat.clientHeight, old=previousHeight;
        const resized=previousWidth!==chat.clientWidth;
        previousWidth=chat.clientWidth;
        previousHeight=height;
        if (!height || !old || (!resized && height===old)) return;
        const selection=window.getSelection();
        const selecting=selection && !selection.isCollapsed && chat.contains(selection.anchorNode);
        if (height<old && !selecting && !pendingReadingPage && chat.scrollHeight-chat.scrollTop-old<=2)
          showLatest();
        else jumpLatest.hidden=!awayFromLatest();
        if (!selecting && !pendingReadingPage && resized) transcript.alignTableRow?.();
      }).observe(chat);
    }
    pastes?.enableQuotes(chat,showPassage,bookmarks);
    chat.addEventListener("scrollend",rememberReadingPosition);
    window.addEventListener("pagehide",rememberReadingPosition);
    by("dismissReadingReturn").onclick=dismissReturn;
    by("backToReading").onclick=()=>{
      const anchor=readingReturns.get(draftKey);
      if (!anchor) return;
      transcriptFind?.close(false);
      goToReadingPosition(anchor,true);
    };
  }
  jumpLatest.onclick = () => {
    offerReturn(readingAnchor());
    showLatest();
    chat.focus({preventScroll:true});
  };
  let estimateTimer, ticket = 0, submittedAt, turn;
  const clock = () => performance.now();
  const estimateText = editor ? by("contextEstimate") : null;
  const estimateControl = estimateText ?? by("openInsights");
  if (!editor) by("modelRouteAction").onclick = () => {
    if (!imageEstimate) return;
    if (imageEstimate.modelDirectiveRange) {
      const full = composerText(), offset = full.length - full.trimStart().length;
      const [start,end] = imageEstimate.modelDirectiveRange;
      by("modelDialog").close();
      prompt.focus();
      selectDraftRange(start + offset,end + offset);
    } else if (imageEstimate.overBudget) {
      const fitFilter = by("modelFitFilter");
      if (fitFilter.getAttribute("aria-pressed") !== "true") fitFilter.click();
      by("modelSearch").focus();
    }
  };
  function showDraftEstimate(visible) {
    if (!editor) models.setRoute(undefined,visible);
    if (estimateText) {
      if (!visible) { estimateText.textContent=""; estimateText.title=""; }
      else if (!estimateText.textContent) estimateText.textContent="Estimating input…";
    }
  }
  function clearDraftEstimate() {
    ++ticket;
    clearTimeout(estimateTimer);
    imageEstimate=undefined;
    checkedImageDraft=false;
    models.setDraft(undefined);
    showDraftEstimate(false);
    insights.estimate(undefined);
  }
  function estimateDraft() {
    const current = ++ticket;
    imageEstimate=undefined;
    models.setDraft(undefined);
    updateSend();
    if (estimateTimer) clearTimeout(estimateTimer);
    const retry=by("retryDialog").open;
    const contextOnly = !draftText().trim() && !(retry ? retryFiles().some(item=>item.kind==="image") : !isRecalling() && imageNames.length);
    const blocked = missingPreset || savingPreset || !draftKey || (!retry && !isRecalling() && hasMissingAttachments);
    const visible = !blocked && !locked && !contextOnly && !by("retryDialog").open;
    showDraftEstimate(visible);
    estimateControl.setAttribute("aria-busy",String(visible));
    if (blocked) { insights.estimate(undefined); context.attachmentCosts?.(); return; }
    if (locked) return;
    estimateTimer = setTimeout(() => post("estimateContext",{...insights.detailOverride?.(),ticket:current,prompt:draftText(),sideQuestion:retry ? failedSide : by("sideQuestion").checked,
      ...(retry ? {retryAttachments:retryFiles()} : isRecalling() && {recalled:true}),
      model:by("models").value,profile:by("presets").value,contextOnly}),300);
  }
  function showPresets(presets,selected) {
    selectedPreset = selected;
    savingPreset = false;
    missingPreset = !!selected && !presets.includes(selected);
    const picker = by("presets"), notice = by("routingPresetNotice");
    const resolved=!editor && defaultRoutingProfile && presets.includes(defaultRoutingProfile);
    const label=id=>presetLabels.get(id) || id;
    const normalized=id=>label(id).trim().toLowerCase();
    const simpleDefault=resolved && normalized(defaultRoutingProfile)==="default";
    const defaultLabel=!resolved ? "Default routing profile" : simpleDefault ? "Default" : "Default · "+label(defaultRoutingProfile);
    picker.replaceChildren(new Option(defaultLabel,""));
    picker.title=resolved ? (selected ? "Pinned to "+selected : "Follows the provider default · "+defaultRoutingProfile) : "";
    for (const id of presets) {
      const duplicate=!editor && (normalized(id)===defaultLabel.toLowerCase() ||
        presets.some(other=>other!==id && normalized(other)===normalized(id)));
      const caption=simpleDefault && id===defaultRoutingProfile ? "Pin to "+id :
        duplicate ? label(id)+" · "+id : label(id);
      const option=new Option(caption,id);
      option.title=id;
      picker.add(option);
    }
    if (missingPreset) {
      const option = new Option(selected+" (unavailable)",selected);
      option.disabled = true;
      picker.add(option);
    }
    picker.value = selected;
    picker.disabled = locked;
    notice.hidden = !missingPreset;
    notice.textContent = missingPreset ? (editor ? "Choose a routing profile" : "Choose a routing profile in Settings")+
      " before sending. The saved preset “"+selected+"” is unavailable." : "";
  }
  by("presets").onchange = () => {
    savingPreset = true;
    by("presets").disabled = true;
    estimateDraft();
    post("setRoutingPreset",{conversationKey:reportingKey,preset:by("presets").value,previousPreset:selectedPreset});
  };
  function showMetrics(metrics, firstShownMs, userIndex) {
    const seconds = ms => (ms/1000).toFixed(2)+" s";
    const outcome = {complete:"Completed",failed:editor ? "Failed" : "Last reply failed",cancelled:"Cancelled"}[metrics.outcome];
    const first = firstShownMs != null ? "first text shown in "+seconds(firstShownMs)
      : metrics.firstTextMs != null ? "first output in "+seconds(metrics.firstTextMs) : "";
    by("insightLastTurn").textContent = [outcome,metrics.model,seconds(metrics.elapsedMs)+" total",first,
      metrics.toolCalls+" tool call"+(metrics.toolCalls===1?"":"s")].filter(Boolean).join(" · ");
    const activity = by("turnActivity");
    activity.textContent = metrics.outcome === "complete" ? "" : outcome || "";
    if (editor || metrics.outcome !== "failed" || (!Number.isSafeInteger(userIndex) && !failedMessage)) return;
    const jump = document.createElement("button");
    jump.type = "button";
    jump.textContent = outcome;
    jump.title = "Go to the failed turn";
    jump.setAttribute("aria-controls","chat");
    jump.onclick = () => {
      if (by("expandPrompt").getAttribute("aria-expanded") === "true") by("expandPrompt").click();
      const article = Number.isSafeInteger(userIndex) && chat.querySelector('article[data-message-index="'+userIndex+'"]');
      if (article && !article.contains(retryButton)) {
        focusHistoryMessage(userIndex,undefined,by("sessions").value);
      } else if (Number.isSafeInteger(userIndex) && !article && by("sessions").value) {
        post("resume",{workspaceKey,sessionId:by("sessions").value,focusIndex:userIndex});
      } else if (!retryButton.hidden) {
        retryButton.focus();
        retryButton.scrollIntoView({block:"center"});
      }
    };
    activity.replaceChildren(jump);
  }
  function showPhase(event) {
    const tools = {search_workspace:"Searching files",web_search:"Searching the web",read_file:"Reading a file",
      write_file:"Writing a file",replace_text:"Editing a file",run_command:"Running a command",
      start_job:"Starting a background job",job_output:"Checking background job output",list_jobs:"Checking background jobs",
      cancel_job:"Cancelling a background job",review_git_changes:"Reviewing Git changes",list_directory:"Listing files",
      read_image:"Inspecting an image",apply_patch:"Applying a patch",ask_user:"Waiting for your answer",
      investigate:"Investigating a task",consult_model:"Consulting another model",cron_job:"Managing a scheduled job",
      list_mcp_tools:"Listing MCP tools",use_mcp_tool:"Using an MCP tool",
      editor_context:"Checking editor context",recall_memory:"Reading memory",save_memory:"Saving memory"};
    const labels = {preparing:"Preparing context",classification:"Choosing a model",compaction:"Compacting context",
      approval:"Waiting for approval",question:"Waiting for your answer",generation:event.retry?"Retrying with the model":"Thinking…",
      writing:"Writing reply…",naming:"Naming conversation…",tool:Object.hasOwn(tools,event.tool) ? tools[event.tool]
        : typeof event.tool === "string" && event.tool ? "Using "+event.tool.replaceAll("_"," ") : "Running a tool"};
    const label = labels[event.phase] || "Working…";
    if (by("turnActivity").textContent !== label) by("turnActivity").textContent = label;
    return label;
  }
  function showLoadedSkills(skills=[]) {
    const details=by("loadedSkills");
    details.open=false;
    details.hidden=skills.length===0;
    by("loadedSkillsSummary").textContent=skills.length===1 ? "Loaded skill · "+skills[0].name :
      skills.length ? "Loaded "+skills.length+" skills" : "";
    by("loadedSkillsList").replaceChildren(...skills.map(skill=>{
      const item=document.createElement("li");
      item.textContent=skill.name+" · ~"+skill.tokens.toLocaleString()+" tokens";
      return item;
    }));
  }
  // Keep the journal index on each article so search, citations and paging
  // can still target one step within a turn.
  function markThinking(article,index) {
    if (Number.isSafeInteger(index)) article.dataset.messageIndex = String(index);
    article.dataset.thinking = "true";
  }
  function groupThinkingRows() {
    let group;
    for (const node of [...chat.children]) {
      if (node.className === "turn-thinking") {
        if (!group) { group = node; continue; }
        // Filling a history gap can bring two existing groups together.
        group.open ||= node.open;
        const focused = node.firstElementChild === document.activeElement;
        group.append(...node.querySelectorAll(":scope > article"));
        node.remove();
        if (focused) group.firstElementChild.focus({preventScroll:true});
      } else if (node.dataset?.thinking) {
        if (!group) {
          group = document.createElement("details");
          group.className = "turn-thinking";
          const summary = document.createElement("summary");
          summary.textContent = "Thinking";
          group.append(summary);
          node.before(group);
        }
        group.append(node);
      } else group = undefined;
    }
  }
  const endTime = new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"medium"});
  function showTurnEnd(article, end, outcome=end?.memoryOutcome) {
    const label = {complete:"Finished",failed:"Failed",cancelled:"Cancelled"}[end?.outcome];
    if (!label || typeof end.endedAt !== "string") return;
    const date = new Date(end.endedAt);
    if (!Number.isFinite(date.getTime())) return;
    if (outcome?.summary) {
      const receipt = document.createElement("div");
      receipt.className = "memory-outcome";
      receipt.textContent = outcome.summary;
      for (const [index,note] of outcome.notes.entries()) {
        const view = document.createElement("button");
        view.type = "button";
        view.textContent = "View "+(note.scope==="user" ? "global" : "project")+" note"+
          (outcome.notes.length>1 ? " "+(index+1) : "");
        view.onclick = ()=>workflow({type:"viewSavedNote",id:note.id,conversationKey:reportingKey});
        receipt.append(" ",view);
      }
      article.append(receipt);
    }
    if (transcript && article.dataset.role === "assistant") {
      transcript.showReplyEnd(article, label, date, endTime.format(date));
      return;
    }
    const time = document.createElement("time");
    time.dateTime = date.toISOString();
    time.className = "turn-end";
    time.textContent = label+" · "+endTime.format(date);
    article.append(time);
  }
  function showPromptStamp(article, stamp) {
    if (!stamp || !article) return;
    const author = article.querySelector(".turn-author") || article.firstElementChild;
    const time = document.createElement("time");
    const date = new Date(stamp.sentAt);
    if (!Number.isFinite(date.getTime())) return;
    time.dateTime = stamp.sentAt;
    time.className = "prompt-stamp";
    time.textContent = date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"});
    time.title = endTime.format(date);
    if (stamp.scheduled && author.firstChild?.nodeType === Node.TEXT_NODE) author.firstChild.textContent = "Scheduled follow-up";
    author.append(time);
  }
  function row(label, text, prepend=false,index,work,{sideQuestion,steering,attachments,promptLength,thinking,turnEnd,memoryOutcome,subagents,promptStamp}={}) {
    if (transcript) {
      const result = transcript.row(label, text, prepend, thinking ? undefined : index, work, attachments,!sideQuestion && !steering,promptLength);
      const article = prepend ? chat.firstElementChild : chat.lastElementChild;
      showPromptStamp(article,promptStamp);
      for (const agent of subagents || []) agents.show(article,agent,index);
      if (thinking) markThinking(article,index);
      if (sideQuestion) article?.querySelector(".turn-author")?.append(" · Side question");
      showTurnEnd(article,turnEnd,memoryOutcome);
      if (work?.timeline?.length) showRecordedActivity(article,work,turnEnd);
      return result;
    }
    const article = document.createElement("article");
    if (Number.isSafeInteger(index)) article.dataset.messageIndex=String(index);
    const title = document.createElement("b");
    title.textContent = label + (sideQuestion ? " · Side question" : "");
    const body = document.createElement(label === "You" ? "span" : "div");
    let renderer;
    article.append(title, body);
    if (label === "You") showConversationPrompt(body,text || "",fileReference,article);
    else {
      body.className = "reply-markdown";
      renderer = markdownReply(body,{fileReference});
      if (text) renderer.append(text, true);
    }
    showPromptStamp(article,promptStamp);
    for (const agent of subagents || []) agents.show(article,agent,index);
    showTurnEnd(article,turnEnd,memoryOutcome);
    if (work?.timeline?.length) showRecordedActivity(article,work,turnEnd);
    if (thinking) markThinking(article,index);
    if (prepend) chat.prepend(article);
    else chat.append(article);
    return renderer;
  }
  let pendingArticle;
  function liveTimeline() {
    if (!turn.timeline) {
      turn.timeline = createWorkTimeline();
      // The provisional reply may move into a disclosure or be replaced on
      // steering. A sibling stays visible throughout those transitions.
      chat.lastElementChild.before(turn.timeline.panel);
    }
    return turn.timeline;
  }
  function revealPendingAnswer() {
    if (!pendingArticle) return;
    const article = pendingArticle;
    pendingArticle = undefined;
    const group = article.parentElement;
    const focused = group.firstElementChild === document.activeElement;
    delete article.dataset.thinking;
    group.after(article);
    if (group.childElementCount === 1) {
      group.remove();
      if (focused) { article.tabIndex = -1; article.focus({preventScroll:true}); }
    }
    if (turn) turn.firstShownMs ??= clock()-turn.start;
  }
  function finishReply(work, index, end) {
    if (!reply) return;
    const follow = !awayFromLatest();
    revealPendingAnswer();
    if (transcript) reply.finish(work,index);
    else reply.append("", true);
    showTurnEnd(chat.lastElementChild,end);
    reply = undefined;
    if (follow) showLatest();
  }
  function lock(value) {
    locked = value;
    if (value) workflowPicker.close();
    if (value) by("turnActivity").dataset.running = "true";
    else delete by("turnActivity").dataset.running;
    customizations.lock(value);
    for (const gap of historyGaps.values()) gap.disabled = value;
    for (const id of [
      ...savedActions,
      "setup",
      "attach",
      "attachImage","attachSelection","editorContext",
      "presets",
      "models","actPermissions","responseDetail",
      "sessions",
      "chooseWorkspace",
      "send","editRetry","continueFailedTask","openProviderReport",
      ...(editor ? ["report"] : []),
      "reportFailure",
      "mode","memory","trees","importChat","compact","executePlan","showPlan","rules","restart","earlier",
    ])
      by(id).disabled = value;
    if (editor) by("new").disabled = value;
    transcript?.syncRestart();
    (by("attachmentChips") || by("reviewAttachments")).disabled = value;
    by("cancel").disabled = !value;
    updateSend();
  }
  const receive = (m) => {
    if (!m || typeof m !== "object") return;
    if(!editor && by("testGuide")) {
      if(m.type==="workspaceCheckPreview") showGuide(m);
      if(m.type==="clear") resetGuide();
      if(m.type==="finished" && testGuide?.sent) {
        testGuide.failed=m.outcome==="failed";
        by("checkAgain").hidden=false;
        by("checkAgain").textContent=testGuide.failed ? "Review local findings or retry explanation" : "Review local findings";
      }
    }
    if (m.type==="clear") {rememberReadingPosition();pendingReadingPage=followOnReady=undefined;}
    if (!editor && m.type === "conversationTabs" && peerConversationRunning !== m.peerRunning) {
      peerConversationRunning = m.peerRunning === true;
      by("peerConversationStatus").hidden = !peerConversationRunning;
      updateSend();
    }
    if (m.type==="usageChanged" && m.conversationKey===runningKey && m.queueFileScope) {
      runFileScope=m.queueFileScope;
      drawWaiting();
    }
    if (m.type==="promptExchange") {
      if (m.conversationKey===reportingKey) historyPicker?.receiveExchange(m);
      return;
    }
    if (m.type==="promptHistory") {
      if (!recall?.ticket || m.ticket!==recall.ticket || m.conversationKey!==reportingKey) return;
      recall.ticket=undefined;
      if (m.error) {
        if (historyPicker?.isOpen()) historyPicker.refresh(m.error);
        else status.textContent=m.error;
        return;
      }
      if (m.replySnippets) return historyPicker?.receiveReplyPage(m);
      recall.before=m.before;
      recall.prompts.push(...m.prompts.map((text,i)=>({original:text.replace(/\r\n?/g,"\n"),
        messageIndex:m.messageIndexes?.[i],number:m.promptNumbers?.[i]})));
      if (historyPicker?.isOpen()) historyPicker.refresh();
      else if (m.prompts.length) showRecalledPrompt(recall.index+1);
      else if (recall.index<0) recall=undefined;
      return;
    }
    if (m.type==="clear" || ["location","ready"].includes(m.type) && m.conversationKey!==reportingKey)
      keepRecallEdit();
    if (["clear","running","mentionAttached"].includes(m.type) ||
        m.type==="attached" && (m.removedId || m.replacedId || m.restoredId) ||
        ["location","ready"].includes(m.type) && m.conversationKey!==reportingKey) restoreParkedDraft();
    if (m.type==="workflowChoices") { workflowPicker.receive(m); return; }
    if (m.type==="workflowPreview") { workflowPicker.receivePreview(m); return; }
    if (m.type==="workflowDraft") {
      if (m.ticket!==workflowTicket || m.conversationKey!==reportingKey || workflowInput!==outgoingText() || locked) return;
      const input=workflowInput;
      workflowInput=undefined;
      if (m.error) status.textContent=m.error;
      else if (!m.result) workflowPicker.unmatched(input);
      else if (m.result.names) workflowPicker.showAll(m.result.names);
      else {
        setComposer(m.result.draft);
        prompt.oninput();
        expandedWorkflow=outgoingText();
        workflowPicker.close();
        status.textContent="Expanded "+m.result.source+". Review the draft, then send.";
        prompt.focus();
      }
      return;
    }
    insights.receive(m);
    customizations.receive(m);
    if (m.type === "clear" || m.type === "ready") {
      resumedHistoryKey=undefined;
      budgetLine.hidden = !m.hasProviderBudget;
      budgetDetails.hidden = true;
      budgetText.textContent = m.hasProviderBudget ? "Checking Pliny budget…" : "";
      budgetText.title = "";
      budgetRefresh.disabled = Boolean(m.hasProviderBudget);
    } else if (m.type === "providerBudget") showProviderBudget(m.budget);
    if (m.conversationKey && ["location","ready","running"].includes(m.type)) {
      if (m.conversationKey!==reportingKey) workflowPicker.close();
      const firstLocation = !reportingKey && m.type === "location";
      reportingKey = m.conversationKey;
      if (firstLocation && by("reportDialog").open) loadDiagnostics();
    }
    if (!editor && m.type === "peerPrompt") {
      const accept = (m.draftKey === draftKey && savedSession || runningKey && m.draftKey === runFileScope) &&
        Date.now() < m.expires && waiting.length < 20 && !exceedsMessageLimit(m.prompt);
      if (!accept) { post("peerPromptResult",{id:m.id,queued:false}); return; }
      const previousHeld = held;
      waiting.push({id:m.id,kind:"queue",text:m.prompt,forwardedPrompt:true});
      if (waiting.length === 1) held = false;
      try { writeWaiting(); }
      catch {
        waiting.pop();
        held = previousHeld;
        post("peerPromptResult",{id:m.id,queued:false});
        return;
      }
      post("peerPromptResult",{id:m.id,queued:true});
      startNext(false);
      return;
    }
    if (m.type === "scheduleDue" && m.conversationKey === reportingKey && savedSession && !runningKey && !composerUnavailable() && !by("renameChatDialog").open &&
        !by("rewriteDialog").open && !by("reportDialog").open && !by("issueDialog").open) {
      reservedSchedule = {key:m.conversationKey,id:m.id};
      lock(true);
      post("takeScheduled",{conversationKey:m.conversationKey,id:m.id});
    } else if (m.type === "scheduleReleased" && reservedSchedule?.key === m.conversationKey && reservedSchedule?.id === m.id) {
      reservedSchedule = undefined;
      lock(false);
      startNext(false);
    }
    if (m.type === "scheduleState" && m.conversationKey === reportingKey) drawSchedule(m.item);
    if (m.type === "scheduleCommitted") {
      const suffix=m.edit ? ".scheduleEdit" : newScheduleSuffix;
      removeScheduleForm(m.draftKey,suffix,m.draftRevision);
      if (m.draftKey===draftKey && scheduleFormRevision===m.draftRevision) showScheduleDraft(false);
      if (m.conversationKey===reportingKey) by("scheduleForm").inert=false;
    }
    if (m.type === "scheduleEdited" && m.conversationKey===reportingKey && editingSchedule && matchesSchedule(editingSchedule,m.expected)) {
      savingScheduleEdit=false;
      editingSchedule=undefined;
      fillScheduleForm();
      drawSchedule(m.item);
      by("scheduleStatus").textContent="Schedule updated.";
      if (by("scheduleDialog").open) by("editSchedule").focus();
    }
    if (m.type === "scheduleError" && m.conversationKey === reportingKey) {
      by("scheduleForm").inert=false;
      if (editingSchedule && matchesSchedule(editingSchedule,m.expected)) {
        savingScheduleEdit=false;
        by("cancelScheduleEdit").disabled=false;
        updateScheduleDraft(scheduleDraft);
      }
      (by("scheduleDialog").open ? by("scheduleStatus") : status).textContent = m.message;
    }
    if (settingsDialog && typeof m.ticket==="string" && m.ticket.startsWith("settings-count-")) {
      const kind=m.type==="adoSettings" ? "ado" : "mcp";
      const items=kind==="ado" ? m.rows : m.servers;
      if (settingsDialog.open && m.conversationKey===reportingKey &&
          m.ticket==="settings-count-"+kind+"-"+summarySequence && Array.isArray(items))
        by(kind+"Summary").textContent=items.length ? items.length+" configured" : "None configured";
      return;
    }
    if (adoSettings(m) || routerSettings(m) || mcpSettings(m) || plans(m)) return;
    workflow(m);
    permissions(m);
    context(m);
    actions.receive(m);
    suggestions.receive(m);
    if (m.type === "ready" || (m.type === "conversationList" && m.conversationKey === reportingKey)) {
      by("sessions").replaceChildren(new Option("Conversations", ""));
      for (const s of m.sessions) by("sessions").add(new Option(s.title || s.sessionId, s.sessionId));
      if (m.sessionId) by("sessions").value = m.sessionId;
    }
    let restoredModel;
    if (m.type === "ready") {
      awaitingDraftReady = false;
      modelOwner = (m.hasJobSession || m.sessionId) ? m.conversationKey : undefined;
      const localModel = draftKey ? readDraft(draftKey+".model") : "";
      restoredModel = pendingModel ? by("models").value : m.conversationModel ?? localModel;
      if (modelOwner && !pendingModel && m.conversationModel === undefined && localModel &&
          m.modelCatalog.some(item=>item.id === localModel)) persistModel(localModel,true);
      if (draftKey && m.conversationModel !== undefined) saveDraft(draftKey+".model","");
    } else if (m.type === "conversationModel" && m.conversationKey === modelOwner && m.ticket === pendingModel) {
      pendingModel = undefined;
      restoredModel = m.model ?? (draftKey ? readDraft(draftKey+".model") : "");
      if (draftKey && !m.error) saveDraft(draftKey+".model","");
      if (m.error) status.textContent = m.error;
    }
    models.receive(m,restoredModel);
    if (m.type === "conversationModel" && restoredModel !== undefined) estimateDraft();
    if (m.type === "attached" || m.type === "clear") {
      if (m.type === "clear") imageRoutes = undefined;
      const items = m.items || [];
      attachedItems=items;
      describeRecall();
      if (by("retryDialog").open) showRetryAttachments();
      imageNames = items.filter(item => item.kind === "image").map(item => item.name);
      hasMissingAttachments = items.some(item => item.kind === "missing");
      hasTextAttachments = items.some(item => item.kind === "text" || item.kind === "selection");
      if (m.type==="attached" && m.draftKey===draftKey) syncFirstDraftVisibility();
      const attachmentNote=by("scheduleAttachmentNote");
      attachmentNote.hidden=!items.length;
      const compact=by("scheduleFilesKept");
      if (compact) {
        compact.hidden=!items.length;
        compact.textContent="Text only · "+items.length+" attachment"+(items.length===1?" stays":"s stay")+" in the draft";
      }
      const staged=items.length===1 ? items[0].label || items[0].name : items.length+" attachments";
      attachmentNote.textContent=items.length ? "This follow-up sends only the message text. Your draft keeps "+staged+"." : "";
      by("saveSchedule").ariaDescription=attachmentNote.textContent || defaultScheduleHelp;
      by("schedulePrompt").setAttribute("aria-describedby",items.length ? "scheduleLength scheduleAttachmentNote" : "scheduleLength");
    }
    if (["workflowState","attached","memories"].includes(m.type)) estimateDraft();
    if (m.type === "contextEstimate" && m.ticket===ticket && !locked) {
      imageEstimate = m;
      context.attachmentCosts?.(m.breakdown);
      updateSend();
      insights.estimate(m);
      estimateControl.setAttribute("aria-busy","false");
      if (editor ? estimateText.textContent : !by("expectedModel").hidden) {
        models.setDraft(m,!isRecalling() && imageNames.length > 0);
        if (!editor) models.setRoute(m,true);
      }
      if (estimateText?.textContent) {
        estimateText.textContent=m.unavailable ? "Context estimate unavailable" : m.estimatedTokens.toLocaleString()+" estimated input tokens"+
          (m.overBudget?" · exceeds available model context":"");
        estimateText.title=estimateText.textContent+(Number.isFinite(m.toolTokens) && Number.isFinite(m.imageTokens) ?
          ". Includes "+m.toolTokens+" tool-definition tokens and "+m.imageTokens+" image tokens." : "");
      }
    }
    if (m.type === "workflowState" && m.conversationKey === reportingKey) {
      resumableFailureIndex = m.state?.resumableFailureIndex;
      by("continueFailedTask").hidden = !!testGuide?.sent || !Number.isSafeInteger(resumableFailureIndex);
      by("openProviderReport").hidden = !m.state?.lastProviderReportId;
    }
    if (m.type === "workflowState" && !locked && m.state?.lastTurn)
      showMetrics(m.state.lastTurn,undefined,m.state.lastFailedTurnIndex);
    if (m.type === "newDraftSettled" && !editor) {
      prompt.readOnly = false;
      updateSend();
    } else if (m.type === "desktopSetup" && !editor) {
      setupIncomplete = !m.profileName || !m.workspace;
      updateSend();
    } else if (m.type === "ready") {
      savedSession = !!m.sessionId;
      if (!editor && !isRecalling()) by("sideQuestion").checked=!!(savedSession && draftKey && readDraft(draftKey+".sideQuestion")==="1");
      if (!editor) document.dispatchEvent(new CustomEvent("draft-ready",{detail:draftKey}));
      bookmarks?.select(savedSession ? draftKey : undefined);
      const firstDraft=!editor && !transport.secondary && m.sessions.find(row=>row.sessionId===m.sessionId && row.firstDraft);
      firstDraftKey=firstDraft ? draftKey : undefined;
      firstDraftVisible=firstDraft && !firstDraft.firstDraftEmpty;
      syncFirstDraftVisibility();
      by("manageSchedule").hidden = !savedSession;
      // Resuming can render user messages before the restart scope is ready.
      transcript?.syncRestart();
      presetLabels = new Map(Object.entries(m.presetLabels ?? {}));
      defaultRoutingProfile=m.defaultRoutingProfile;
      showPresets(m.presets,m.selectedPreset ?? "");
      imageRoutes = m.imageRoutes;
      if (editor) by("report").hidden = !m.sessionId;
      for (const id of savedActions) by(id).hidden = !savedSession;
      by("conversationRef").hidden = !savedSession;
      by("conversationRef").textContent = savedSession ? "#" + m.sessionId.slice(0,8) : "";
      by("conversationRef").title = m.sessionId || "";
      by("compact").hidden = !m.sessionId;
      estimateDraft();
      if (followOnReady) {
        const {key,top}=followOnReady;
        followOnReady=undefined;
        // The saved chat controls change the transcript height on ready.
        // Keep the latest message in view unless the reader has moved.
        requestAnimationFrame(()=>{
          if (reportingKey===key && Math.abs(chat.scrollTop-top)<2) showLatest();
        });
      }
    } else if (m.type === "routingPreset" && m.conversationKey === reportingKey) {
      const retry=retryAfterPreset===queueRevision;
      retryAfterPreset=undefined;
      showPresets(m.presets,m.preset);
      if (m.error) {
        status.textContent = m.error;
        if (retry || checkingRevision===queueRevision) {
          // A failed save can restore the old profile while its check is
          // still pending. Invalidate that check before it can send.
          held=true;
          writeWaiting();
        }
      }
      estimateDraft();
      if (retry && !m.error) startNext(false);
    } else if (m.type === "location") {
      transcript?.setWorkspace(m.workspaceKey);
      by("location").textContent = m.workspace;
      if (m.savedComposer) {
        const {text,pastes,mentions,model,id,pending,queuePaused,queueEdit,sideQuestion}=m.savedComposer;
        try {
          for (const [suffix,value] of [["",text],[".pastes",pastes],[".mentions",mentions],[".model",model],[".sideQuestion",sideQuestion]])
            saveDraft(m.draftKey+suffix,value);
          if (pending!==undefined) for (const [suffix,value] of [[".pending",pending],[".queuePaused",queuePaused],[".queueEdit",queueEdit]])
            saveDraft(m.draftKey+suffix,value);
          if (!transport.secondary) post("adoptSavedTabComposer",{draftKey:m.draftKey,id});
        } catch {
          selectDraft(m);
          setComposer(text,pastes);
          status.textContent="The saved draft is open. Local storage is full; its saved copy is retained.";
          return;
        }
      }
      selectDraft(m);
      estimateDraft();
    } else if (m.type==="closeTabFailed" && closeTabDialog) {
      setTabClosing(false);
      by("closeConversationTabStatus").textContent=m.message;
      by("saveCloseConversationTab").focus();
    } else if (m.type === "running") {
      reservedSchedule = undefined;
      if (m.scheduledPrompt || m.executingPlan) {
        row("You",m.scheduledPrompt || "Execute the reviewed plan.");
        outgoingRow = chat.lastElementChild;
      }
      runningKey = m.conversationKey;
      runFileScope=undefined;
      showLoadedSkills();
      activeSide = m.sideQuestion === true;
      replyHasText = false;
      by("reportFailure").hidden = true;
      by("openIssue").hidden = true;
      lastProblem = lastIssueUrl = "";
      lock(true);
      estimateDraft();
      turn = {start:submittedAt ?? clock(),toolCalls:0};
      submittedAt = undefined;
      const follow = !awayFromLatest();
      reply = row("CodeFactory", "",false,undefined,undefined,{sideQuestion:activeSide});
      if (follow) showLatest();
      status.textContent = "";
      showPhase({phase:"preparing"});
    } else if (m.type === "subagentUpdate" && m.conversationKey === runningKey && outgoingRow?.isConnected) {
      agents.show(outgoingRow,m.agent,undefined,true);
    } else if (m.type === "subagentConversation" && m.conversationKey === reportingKey) {
      agents.receive(m);
    } else if (m.type === "agentJobStarted" && m.conversationKey === runningKey && transcript) {
      if (outgoingRow?.isConnected && !outgoingRow.hasAttribute("data-message-index"))
        outgoingRow.dataset.messageIndex=String(m.job.turnStart);
      if (chat.lastElementChild?.dataset.role==="assistant")
        chat.lastElementChild.dataset.jobTurn=String(m.job.turnStart);
    } else if (m.type === "promptStamp" && m.conversationKey === runningKey) {
      showPromptStamp(outgoingRow,m.stamp);
    } else if (m.type === "sentAttachments" && outgoingRow?.isConnected && transcript) {
      outgoingRow.dataset.messageIndex=String(m.index);
      transcript.showUserTurn(outgoingRow,m.text,m.attachments);
    } else if (m.type === "skillsLoaded" && turn && m.conversationKey===runningKey) {
      showLoadedSkills(m.skills);
    } else if (m.type === "turnActivity" && turn) {
      turn.writing = false;
      turn.model = m.model;
      turn.toolCalls = m.toolCalls;
      const label = showPhase(m);
      if (turn.timeline || m.phase === "tool" || m.phase === "approval") {
        const follow = !awayFromLatest();
        liveTimeline().status(label,m.phase === "approval");
        if (follow) showLatest();
      }
    } else if (m.type === "workStep" && turn && runningKey === m.conversationKey) {
      const follow = !awayFromLatest();
      const timeline = liveTimeline();
      if (m.pending) timeline.waitForApproval(m.pending);
      if (m.event) timeline.add(m.event,m.evidence);
      if (follow) showLatest();
    } else if (m.type === "toolCommentary" && runningKey === m.conversationKey && replyHasText) {
      // A completion can stream text before it declares a tool call. Once the
      // round is known, keep that preamble out of the subsequent answer.
      const article = pendingArticle || chat.lastElementChild;
      pendingArticle = undefined;
      finishReply();
      markThinking(article,m.index);
      groupThinkingRows();
      reply = row("CodeFactory","",false,undefined,undefined,{sideQuestion:activeSide});
      replyHasText = false;
    } else if (m.type === "answerConfirmed" && runningKey===m.conversationKey && pendingArticle) {
      const follow = !awayFromLatest();
      revealPendingAnswer();
      showPhase({phase:"writing"});
      if (follow) showLatest();
    } else if (m.type === "steeringReceived" && runningKey===m.conversationKey) {
      if (replyHasText) finishReply();
      else chat.lastElementChild?.remove();
      for (const item of m.items) {
        waiting = waiting.filter(other => other.id!==item.id);
        row("You",item.text,false,undefined,undefined,{steering:true});
      }
      reply = row("CodeFactory","");
      replyHasText = false;
      writeWaiting();
    } else if (m.type === "runSettled" && runningKey===m.conversationKey) {
      runningKey = undefined;
      activeFollowup = undefined;
      if (m.outcome !== "complete" || waiting.some(item => item.kind==="steer")) held = true;
      for (const item of waiting) item.kind = "queue";
      writeWaiting();
      startNext(false);
      if (by("reportDialog").open) loadDiagnostics();
    } else if (m.type === "delta") {
      if (m.text) replyHasText = true;
      const follow = !awayFromLatest();
      if (reply && m.text && m.pendingToolDecision && !pendingArticle) {
        // Keep ambiguous streamed text available on demand until the provider
        // identifies the round. Move the same article out if it is the answer.
        pendingArticle = chat.lastElementChild;
        markThinking(pendingArticle);
        groupThinkingRows();
      } else if (!m.pendingToolDecision) revealPendingAnswer();
      reply?.append(m.text);
      if (follow) showLatest();
      if (turn && m.text && !turn.writing && (!pendingArticle || pendingArticle.parentElement.open)) {
        turn.firstShownMs ??= clock()-turn.start;
        turn.writing = true;
        showPhase({phase:"writing",model:turn.model});
      }
    } else if (m.type === "finished") {
      agents.reset();
      submittedDraft=undefined;
      by("turnActivity").textContent = m.outcome === "cancelled" ? "Cancelled" : "";
      by("reportFailure").hidden = m.outcome !== "failed" || !by("sessions").value;
      finishReply(m.work,m.replyIndex,m);
      if (turn?.timeline) {
        const follow = !awayFromLatest();
        placeWorkTimeline(chat.lastElementChild,turn.timeline.panel);
        turn.timeline.finish(m.outcome,m.metrics?.elapsedMs ?? clock()-turn.start);
        groupThinkingRows();
        if (follow) showLatest();
      } else if (m.work?.timeline?.length) showRecordedActivity(chat.lastElementChild,m.work,m);
      if (outgoingRow?.isConnected && Number.isSafeInteger(m.userMessageIndex)) {
        if (activeSide) outgoingRow.dataset.messageIndex=String(m.userMessageIndex);
        else transcript?.setUserIndex(outgoingRow,m.userMessageIndex);
      }
      lock(false);
      status.textContent = "";
      if (turn) showMetrics({...turn,...m.metrics,outcome:m.outcome,elapsedMs:clock()-turn.start},turn.firstShownMs,m.userMessageIndex);
      turn = undefined;
      estimateDraft();
      if (chat.childElementCount>120) post("historyPage");
    } else if (m.type === "deletedChatDraft") {
      bookmarks?.removeChat(m.draftKey);
      forgetEdits(m.draftKey);
      discardedEdits.delete(m.draftKey);
      if (!editor) localStorage.removeItem(editPrefix+m.draftKey);
      if (!editor) for (const key of Object.keys(localStorage)) {
        if (key.startsWith("codefactory.draft."+m.draftKey+".scheduleNew.")) localStorage.removeItem(key);
      }
      readingPositions.delete(m.draftKey);
      readingReturns.delete(m.draftKey);
      // The clear event follows deletion and must not resave the old position.
      if (draftKey===m.draftKey) savedSession=false;
      for (const suffix of ["",".sideQuestion",".responseDetail",".failed",".failedSide",".failedIndex",".failedAttachments",".plan",".pastes",".mentions",".model",".pending",".queuePaused",".queueEdit",".scheduleNew",".scheduleEdit",".reading"]) {
        saveDraft(m.draftKey+suffix,"");
        if (!editor && transport.secondary) localStorage.removeItem("codefactory.draft."+m.draftKey+suffix);
      }
    } else if (m.type === "clear") {
      bookmarks?.select();
      transcriptFind?.close(false);
      agents.reset();
      submittedDraft=undefined;
      if (reservedSchedule) { reservedSchedule = undefined; lock(false); }
      editingSchedule=undefined;
      reviewingKeptSchedule=false;
      savingScheduleEdit=false;
      by("scheduleForm").inert=false;
      drawSchedule(null);
      by("manageSchedule").hidden = true;
      if (by("scheduleDialog").open) by("scheduleDialog").close();
      runningKey=undefined; savedSession=false; by("sideQuestion").checked=false;
      resumableFailureIndex = undefined;
      by("continueFailedTask").hidden = by("openProviderReport").hidden = true;
      showLoadedSkills();
      activeFollowup = undefined;
      if (desktopQueue) { awaitingDraftReady = true; drawWaiting(); }
      by("insightLastTurn").textContent = "None recorded";
      lastProblem = lastIssueUrl = reportingKey = "";
      workflowPicker.close();
      by("reportFailure").hidden = true;
      outgoingRow=undefined;
      if (retryFallback && retryButton.parentElement!==retryFallback) retryFallback.append(retryButton);
      retryButton.hidden=true;
      chat.replaceChildren();
      pendingArticle = undefined;
      historyGaps.clear();
      if (readingReturn) readingReturn.hidden=true;
      jumpLatest.hidden = true;
      before=null;by("earlier").hidden=true;
      reply = undefined;
      turn = submittedAt = undefined;
      delete by("turnActivity").dataset.running;
      by("turnActivity").textContent = "";
      clearDraftEstimate();
      updateSend();
      for (const id of ["reportDialog","issueDialog","retryDialog","renameChatDialog"]) if (by(id).open) by(id).close();
      status.textContent = "";
      by("attachment").textContent = "";
      by("sessions").value = "";
      if (editor) by("report").hidden = true;
      for (const id of savedActions) by(id).hidden = true;
      by("conversationRef").hidden = true;
      by("conversationRef").textContent = by("conversationRef").title = "";
      by("compact").hidden = true;
      by("showReport").hidden = true;
      by("openLocalReport").hidden = by("localReportResult").hidden = true;
      by("localReportPath").textContent = "";
      savedReport=savingReport=undefined;
      by("reportChanges").hidden=true;
      reportStatus("");
      by("saveLocalReport").disabled = by("reviewReportIssue").disabled = false;
      if (editor) by("previewIssue").hidden = true;
      by("openIssue").hidden = true;
      by("cost").textContent = "";
    } else if (m.type === "resumed") {
      if (m.sessionId && draftKey===workspaceKey+"."+m.sessionId) resumedHistoryKey=reportingKey;
      for (const entry of m.history || []) row(entry.role === "user" ? "You" : "CodeFactory", entry.text,false,entry.index,entry.work,entry);
      if (!Number.isSafeInteger(m.focusIndex)) groupThinkingRows();
      placeRetry();
      showLatest();
      before=m.before;by("earlier").hidden=before==null;by("earlier").disabled=false;
      const selected = "Conversation selected. The next message will continue it.";
      if (window.showDesktopConfirmation) window.showDesktopConfirmation(status, selected, "resume");
      else status.textContent = selected;
      if (Number.isSafeInteger(m.focusIndex)) focusHistoryMessage(m.focusIndex,m.gapBefore,m.sessionId,m.sourceTurn);
      else {
        const anchor=savedReadingPosition();
        if (anchor) goToReadingPosition(anchor);
        else if (transcript) followOnReady={key:reportingKey,top:chat.scrollTop};
      }
      if (readingReturn) readingReturn.hidden=!readingReturns.has(draftKey);
      if (m.returnedToRestart) prompt.focus({preventScroll:true});
      by("sessions").value = m.sessionId;
      if (editor) by("report").hidden = false;
    } else if (m.type === "historyPageError") {
      if (m.conversationKey!==reportingKey) return;
      pendingReadingPage=undefined;
      by("earlier").disabled=locked;
      for (const gap of historyGaps.values()) gap.removeAttribute("aria-busy");
      transcriptFind?.failed(m.message);
      status.textContent=m.message;
    } else if (m.type === "historyPage") {
      if (m.conversationKey!==undefined && m.conversationKey!==reportingKey) return;
      if (Number.isSafeInteger(m.readingIndex)) {
        const pending=pendingReadingPage;
        pendingReadingPage=undefined;
        by("earlier").disabled=locked;
        if (!pending || locked || Math.abs(chat.scrollTop-pending.top)>2 || pending.anchor.index!==m.readingIndex ||
            (pending.returning && pending.anchor!==readingReturns.get(draftKey)) ||
            !m.entries.some(entry=>entry.index===m.readingIndex)) return;
        const {gapAfter,cursor}=pending;
        const last=m.entries.at(-1).index;
        if (gapAfter!=null) {
          if (Number(historyGaps.get(gapAfter)?.dataset.before)!==cursor) return;
          fillHistoryGap(gapAfter,m.entries,m.before);
        } else {
          if (before!==cursor) return;
          for (const entry of [...m.entries].reverse())
            row(entry.role==="user"?"You":"CodeFactory",entry.text,true,entry.index,entry.work,entry);
          before=m.before;by("earlier").hidden=before==null;
        }
        addHistoryGap(chat.querySelector('article[data-message-index="'+last+'"]'),last,last+1<cursor ? cursor : null);
        groupThinkingRows();
        placeRetry();
        restoreReadingPosition(pending.anchor);
        if (pending.returning) dismissReturn();
        return;
      }
      if (m.gapAfter != null) {
        if (!historyGaps.has(m.gapAfter)) return;
        fillHistoryGap(m.gapAfter,m.entries,m.before);
        groupThinkingRows();
        placeRetry();
        return;
      }
      // The next prompt may already be visible while the previous turn's
      // automatic refresh is in flight. Its completion requests a fresh page.
      if (!m.prepend && (locked || awayFromLatest())) return;
      const height=chat.scrollHeight;
      const previousTop=chat.scrollTop;
      const retryFocused=document.activeElement===retryButton;
      if (!m.prepend) { chat.replaceChildren(); historyGaps.clear(); }
      for (const entry of m.prepend?[...m.entries].reverse():m.entries)
        row(entry.role==="user"?"You":"CodeFactory",entry.text,m.prepend,entry.index,entry.work,entry);
      groupThinkingRows();
      placeRetry();
      if (retryFocused) retryButton.focus({preventScroll:true});
      if (m.prepend) chat.scrollTop = previousTop + chat.scrollHeight - height;
      else showLatest();
      before=m.before;by("earlier").hidden=before==null;by("earlier").disabled=false;
    } else if (m.type === "cost") {
      by("cost").textContent = "Conversation cost: " + m.cost.display;
    } else if (m.type==="reportTranscript" && m.conversationKey===reportingKey && m.ticket===transcriptTicket &&
        by("reportDialog").open && by("includeTranscript").checked) {
      if (m.error) {
        by("reportTranscriptSize").textContent=m.error;
        return;
      }
      const previous=transcriptRevision;
      transcriptRevision=m.revision;
      localMessages=m.transcript || [];
      const recent=!previous && reportHistory.get(reportKey())?.[0];
      const resume=recent?.includeTranscript && recent.selection;
      const changed=(previous || (resume && recent.revision)) && (previous || recent.revision)!==transcriptRevision;
      if(changed) rangeChoice=priorPicks=undefined;
      if (changed || (resume && recent.count<localMessages.length)) {
        by("reportPicks").replaceChildren();
        reportScope.value="pick";
        by("reportCheckedOnly").checked=false;
        by("reportPickFind").value="";
        selectionChanged=!!changed;
        if (!changed) {
          const saved=new Set(recent.selection.split(","));
          reportScope.onchange();
          for (const box of by("reportPicks").querySelectorAll("input")) box.checked=saved.has(box.value);
        }
      }
      if (!previous || previous!==transcriptRevision) {
        by("reportFrom").max=by("reportTo").max=by("reportTo").value=String(localMessages.length);
        by("reportFrom").value="1";
      }
      reportScope.disabled=false;
      reportScope.onchange();
    } else if (m.type === "reported" && m.conversationKey === reportingKey) {
      lastIssueUrl = "";
      reportStatus("");
      by("saveLocalReport").disabled = by("reviewReportIssue").disabled = false;
      by("localReportPath").textContent = m.path;
      if (savingReport) {
        savedReport={...savingReport,path:m.path,when:new Date().toLocaleString()};
        reportHistory.set(savedReport.key,[savedReport,...(reportHistory.get(savedReport.key)||[])].slice(0,10));
        renderReports(savedReport.key);
        savingReport=undefined;
        if (reportDrafts.get(savedReport.key)?.trim()===savedReport.description) reportDrafts.delete(savedReport.key);
      }
      reportChanges();
      by("dismissReport").textContent = "Close";
      by("localReportResult").hidden = by("showReport").hidden = false;
      by("openLocalReport").hidden=!editor;
      if (editor) by("previewIssue").hidden = false;
      by("openIssue").hidden = true;
    } else if (m.type === "reportError" && m.conversationKey === reportingKey) {
      savingReport=undefined;
      by("saveLocalReport").disabled = by("reviewReportIssue").disabled = false;
      reportChanges();
      reportStatus(m.message);
    } else if (m.type === "troubleshooting" && m.conversationKey === reportingKey && by("reportDialog").open) {
      showDiagnostics(m);
    } else if (m.type === "issueReporting" && m.conversationKey === reportingKey) {
      const checkbox = by("automaticIssues");
      if (m.error) {
        checkbox.checked = reportingEnabled;
        checkbox.disabled = !checkbox.dataset.repository;
        by("issueReportingScope").textContent = m.error;
        by("saveIssueReporting").disabled = true;
        return;
      }
      checkbox.dataset.repository = m.repository;
      by("lastAutomaticIssue").hidden = !m.lastUrl;
      checkbox.disabled = false;
      checkbox.checked = reportingEnabled = m.enabled;
      by("saveIssueReporting").disabled = true;
      by("issueReportingScope").textContent = "Automatic issues go to " + m.repository + " and include the failure category, HTTP status when available, CodeFactory version, and platform. Matching failures share one issue.";
    } else if (m.type === "automaticIssue") {
      if (m.url) {
        lastIssueUrl = m.url;
        by("openIssue").hidden = false;
        status.textContent = "Filed automatically on GitHub: " + m.url;
      } else status.textContent = m.error;
    } else if (m.type === "issuePreview" && editor && m.conversationKey === reportingKey) {
      if (by("reportDialog").open) by("reportDialog").close();
      by("issueTitle").value = m.title;
      by("issueBody").value = m.body;
      by("issueDestination").textContent = "Repository: " + m.repository;
      reviewedReportId = m.previewId;
      showIssueAttachments(m);
      issueButtons(false,m.uncertain);
      by("issuePublishStatus").textContent = m.uncertain ? "Check the repository for this diagnostic ID before submitting another issue." :
        m.attachments?.length ? "The issue body contains a summary. The files are ready to attach in GitHub." :
        "Create the issue here, or copy the reviewed body and paste it into GitHub’s issue form.";
      if (!by("issueDialog").open) by("issueDialog").showModal();
    } else if (m.type === "issuePublishError" && m.conversationKey === reportingKey) {
      issueButtons(false,m.uncertain);
      by("issuePublishStatus").textContent = m.message;
    } else if (m.type === "issueFormStatus" && m.conversationKey === reportingKey) {
      by("issuePublishStatus").textContent = m.message;
    } else if (m.type === "issuePublished") {
      if (by("issueDialog").open && m.conversationKey === reportingKey) {
        publishedPreview = m.url;
        by("issuePublishStatus").textContent = "Created "+m.url+(by("issueAttachmentSection").hidden ? "" :
          ". Open the created issue to attach files in a comment.");
        by("prepareIssueAttachments").hidden = true;
        by("publishIssue").disabled = true;
        by("cancelIssue").disabled = by("browserIssue").disabled = false;
        by("cancelIssue").textContent = "Close";
        by("browserIssue").textContent = "Open created issue";
      }
      lastIssueUrl = m.url;
      status.textContent = m.url;
      by("openIssue").hidden = false;
      if (editor) by("previewIssue").hidden = true;
    } else if (m.type === "sendFailed") {
      lastProblem = m.problem || "";
      if (activeFollowup && activeFollowup.text === m.prompt) {
        // Keep this follow-up and its own snapshots together on retry.
        waiting.unshift({...activeFollowup,problem:m.problem});
        activeFollowup = undefined;
        held = true;
        writeWaiting();
        return;
      }
      failedSide=m.sideQuestion===true;
      failedMessage=m.prompt;
      failedAttachments=m.attachments ?? null;
      failedIndex=Number.isSafeInteger(m.index) ? String(m.index) : "";
      if (draftKey) {
        saveDraft(draftKey+".failed",failedMessage);
        saveDraft(draftKey+".failedAttachments",failedAttachments===null ? "" : JSON.stringify(failedAttachments));
        saveDraft(draftKey+".failedSide",failedSide ? "1" : "");
        saveDraft(draftKey+".failedIndex",failedIndex);
      }
      placeRetry();
      // Only a rejection before the journal accepted the message restores the draft.
      // Recorded failures and cancellations remain accessible through Edit and retry.
      if (!Number.isSafeInteger(m.index) && submittedDraft && !prompt.value) {
        setComposer(submittedDraft.text,submittedDraft.pastes);
        context.links?.restore(submittedDraft.mentions);
        by("sideQuestion").checked=failedSide;
        prompt.oninput();
      }
    } else if (m.type === "error") {
      if (!m.background) {
        for (const gap of historyGaps.values()) gap.removeAttribute("aria-busy");
        finishReply();
        if (turn) {
          turn = undefined;
          by("turnActivity").textContent = "";
        }
        lock(false);
      }
      status.textContent = m.message;
    }
  };
  if (editor) window.addEventListener("message", (e) => receive(e.data));
  else transport.onMessage(receive);
  for (const id of [
    "setup",
    "attach",
    "chooseWorkspace",
    "cancel",
    "showReport",
    "openIssue",
  ])
    by(id).onclick = () => post(id);
  if (editor) by("previewIssue").onclick = () => post("previewIssue");
  by("openLocalReport").onclick = () => {
    reportStatus("");
    post("showReport",{conversationKey:reportingKey});
  };
  function openDraft(project) {
    if (editor) return post("new");
    if (prompt.readOnly) return;
    // The host may still be saving the selection and loading the next draft.
    // Typing here would otherwise update the conversation being left.
    if (!locked) {
      prompt.readOnly = true;
      updateSend();
    }
    const navigation = locked ? {workspaceKey,openInTab:true} : {workspaceKey};
    if (project) post("openProject",{...project,newChat:true,...navigation});
    else post("new",navigation);
  }
  by("new").onclick = () => openDraft();
  if (!editor) by("new").addEventListener("projectDraft",event => openDraft(event.detail));
  function issueButtons(busy,uncertain) {
    publishedPreview = undefined;
    by("cancelIssue").textContent = "Cancel";
    by("cancelIssue").disabled = by("browserIssue").disabled = busy;
    by("publishIssue").disabled = busy || !!uncertain;
    by("prepareIssueAttachments").disabled = busy || !!uncertain;
    by("browserIssue").textContent = uncertain ? "Check issues on GitHub" : by("issueAttachmentSection").hidden
      ? "Copy body and open GitHub form" : "Copy summary and attach files on GitHub";
  }
  function showIssueAttachments({attachments=[],attachmentAction,previewId,conversationKey}) {
    const list=by("issueAttachmentFiles");
    list.replaceChildren();
    by("issueAttachmentSection").hidden=!attachments.length;
    by("prepareIssueAttachments").hidden=!!attachments.length;
    by("publishIssue").textContent=attachments.length ? "Create issue with summary only" : "Create GitHub issue";
    const actions=attachments.length ? ["browserIssue","publishIssue","cancelIssue"] : ["publishIssue","browserIssue","cancelIssue"];
    by("issueActions").replaceChildren(...actions.map(by));
    for (const {name,bytes} of attachments) {
      const row=document.createElement("li"), label=document.createElement("span"), button=document.createElement("button");
      label.textContent=name+" ("+bytes.toLocaleString()+" bytes) ";
      button.type="button";
      button.textContent=attachmentAction || "Show in folder";
      button.setAttribute("aria-label",button.textContent+" — "+name);
      button.onclick=()=>post("showIssueAttachment",{conversationKey,previewId,name});
      row.append(label,button);
      list.append(row);
    }
  }
  by("prepareIssueAttachments").onclick = () => {
    issueButtons(true,false);
    by("issuePublishStatus").textContent="Preparing report files…";
    post("prepareIssueAttachments",{conversationKey:reportingKey,previewId:reviewedReportId});
  };
  by("issueDialog").oncancel = event => {
    if (by("cancelIssue").disabled) event.preventDefault();
    else post("cancelIssue");
  };
  by("cancelIssue").onclick = () => {
    by("issueDialog").close();
    post("cancelIssue");
  };
  by("publishIssue").onclick = () => {
    issueButtons(true,false);
    by("issuePublishStatus").textContent = "Creating GitHub issue…";
    post("publishIssue", { confirmed: true, conversationKey:reportingKey, previewId:reviewedReportId });
  };
  by("browserIssue").onclick = () => publishedPreview ? post("openIssue",{expectedUrl:publishedPreview}) :
    post("openReviewedIssueForm",{conversationKey:reportingKey,previewId:reviewedReportId});
  let reportingKey = "", lastProblem = "", lastIssueUrl = "", reportingEnabled = false, draftRepository, publishedPreview, reviewedReportId;
  const reportDrafts=new Map(), reportHistory=new Map();
  let localMessages=[], included=[], previewText="", previewIndex=0;
  const reportScope=by("reportScope"), reportFind=by("reportFind");
  function findTranscript(step=0) {
    const term=reportFind.value.toLowerCase(), text=previewText.toLowerCase(), panel=by("reportTranscriptText");
    const hits=[];
    by("reportLocate").hidden=true;
    if (term && included.length) for(let i=text.indexOf(term);i>=0;i=text.indexOf(term,i+term.length)) hits.push(i);
    const n=hits.length;
    by("reportHits").textContent=term && !n ? (included.length?"No matches in selected JSON":
      reportScope.value==="range"?"Fix the range to search the preview.":"Select a message to search the preview."):"";
    by("reportFindAll").hidden=!term || !!n || !included.length || reportScope.value!=="pick";
    by("reportPrev").disabled=by("reportNext").disabled=n<2;
    if (!n) {panel.textContent=previewText;return;}
    previewIndex=step?(previewIndex+n+step)%n:0;
    by("reportHits").textContent=(previewIndex+1)+" of "+n;
    const i=hits[previewIndex], mark=document.createElement("mark");
    if (reportScope.value==="pick") {
      // Only a new JSON array item can start with this unescaped sequence.
      const offset=previewText.slice(0,i+1).split("\n  {").length-2;
      const source=included[offset];
      if (source!==undefined) {
        const jump=by("reportLocate");
        jump.hidden=false;jump.textContent="Go to message "+(source+1);
        jump.onclick=()=>inspectPicks(source);
      }
    }
    mark.textContent=previewText.slice(i,i+term.length);
    panel.replaceChildren(previewText.slice(0,i),mark,previewText.slice(i+term.length));
    mark.scrollIntoView({block:"nearest"});
  }
  by("reportPrev").onclick=()=>findTranscript(-1);
  by("reportNext").onclick=()=>findTranscript(1);
  reportFind.oninput=()=>findTranscript();
  reportFind.onkeydown=e=>{
    if (e.key==="Enter") {e.preventDefault();findTranscript(e.shiftKey?-1:1);}
  };
  by("reportDialog").addEventListener("keydown",event=>{
    if (event.ctrlKey && event.key.toLowerCase()==="f" && !by("reportTranscriptPreview").hidden) {
      event.preventDefault();by("reportTranscriptPreview").open=true;reportFind.focus();reportFind.select();
    }
  });
  let selectionChanged=false, restoreReportFilter;
  function inspectPicks(source) {
    const field=by("reportPickFind"), only=by("reportCheckedOnly");
    if (restoreReportFilter) {
      [field.value,only.checked]=restoreReportFilter;
      restoreReportFilter=undefined;
      filterPicks();field.focus();return;
    }
    if (field.value || !only.checked) restoreReportFilter=[field.value,only.checked];
    field.value="";only.checked=true;
    by("reportTranscriptPreview").open=true;
    filterPicks();
    const box=source===undefined ? by("reportPicks").querySelector("input:checked") : by("reportPicks").children[source]?.firstChild;
    box?.focus();box?.scrollIntoView({block:"center"});
  }
  by("reportFindAll").onclick=()=>{
    by("reportCheckedOnly").checked=false;
    by("reportExact").checked=false;
    by("reportPickFind").value=reportFind.value;
    restoreReportFilter=undefined;
    filterPicks();
    by("reportPickFind").focus();
  };
  function nextReportSummary() {
    const summary=by("reportNextSave");
    if(!summary) return;
    const include=by("includeTranscript").checked, outside=Number(by("reportHiddenSelection").dataset.count || 0);
    summary.textContent=include ? "Next save · "+included.length+(included.length===1?" message":" messages")+(outside?" · "+outside+" hidden":"") : "Next save · no conversation text";
  }
  by("reportShowChecked").onclick=()=>inspectPicks();
  by("reportShowEligible").onclick=()=>{by("reportCheckedOnly").checked=false;filterPicks();by("reportPickFind").focus();};
  function showHiddenChoices(n=0) {
    const link=by("reportHiddenSelection");
    if (!link) return;
    link.hidden=!by("includeTranscript").checked || !(n || restoreReportFilter);
    link.dataset.count=String(n);
    nextReportSummary();
    link.textContent=restoreReportFilter?"Return to filter":n+" selected outside search";
    link.onclick=()=>inspectPicks();
  }
  function filterPicks() {
    const term=by("reportPickFind").value.trim().toLowerCase(), only=by("reportCheckedOnly").checked;
    const exact=by("reportExact").checked;
    function position(text) {
      const lower=text.toLowerCase();
      let i=lower.indexOf(term);
      if(!exact || !term) return i;
      while(i>=0 && ((/^\d/.test(term) && /\d/.test(lower[i-1])) ||
        (/\d$/.test(term) && /\d/.test(lower[i+term.length])))) i=lower.indexOf(term,i+1);
      return i;
    }
    let visible=0, hidden=0;
    Array.from(by("reportPicks").children).forEach((row,i)=>{
      const m=localMessages[i], start=position(m.text);
      const match=/^#\d+$/.test(term) ? Number(term.slice(1))===i+1 : start>=0 || position(i+1+" "+m.role)>=0;
      row.hidden=!match || (only && !row.firstChild.checked);
      if (row.hidden && row.firstChild.checked) hidden++;
      if (!row.hidden) {
        visible++;
        const offset=Math.max(0,start-28), end=offset+Math.max(80,term.length+40);
        const toggle=row.querySelector("button");
        const expanded=toggle.getAttribute("aria-expanded")==="true";
        toggle.hidden=!expanded && !offset && end>=m.text.length;
        toggle.textContent=expanded?"Collapse":"Full text";
        row.lastChild.textContent=" "+(i+1)+" · "+m.role+" · "+(expanded?m.text:(offset?"…":"")+m.text.slice(offset,end)+(end<m.text.length?"…":""));
      }
    });
    by("reportVisible").textContent=visible+" shown";
    by("reportPickEmpty").hidden=!!visible;
    by("reportPickHint").textContent=only?"No selected messages match.":"No messages match.";
    by("reportShowEligible").hidden=!only;
    by("reportShowChecked").hidden=!hidden;
    showHiddenChoices(hidden);
  }
  by("reportExact").onchange=by("reportPickFind").oninput=by("reportCheckedOnly").onchange=()=>{restoreReportFilter=undefined;filterPicks();};
  by("reportSwap").onclick=()=>{
    const from=by("reportFrom"),to=by("reportTo");
    [from.value,to.value]=[to.value,from.value];
    selectTranscript();
  };
  let rangeChoice, priorPicks;
  function setReportPicks(indices) {
    const chosen=new Set(indices);
    reportScope.value="pick";
    by("reportPickFind").value="";
    by("reportCheckedOnly").checked=false;
    reportScope.onchange();
    for(const box of by("reportPicks").querySelectorAll("input")) box.checked=chosen.has(Number(box.value));
    selectTranscript();
  }
  by("reportUseRange").onclick=()=>{
    priorPicks=Array.from(by("reportPicks").querySelectorAll("input:checked"),b=>Number(b.value));
    const selection=rangeChoice;
    rangeChoice=undefined;
    setReportPicks(selection);
    const first=by("reportPicks").children[selection[0]]?.firstChild;
    first?.focus();first?.scrollIntoView({block:"nearest"});
  };
  by("reportPriorPicks").onclick=()=>{
    const selection=priorPicks;
    priorPicks=undefined;
    setReportPicks(selection);
  };
  function reportRangeTools(mode,chosen) {
    const endpoints=by("reportEndpoints"), extend=by("reportExtend");
    endpoints.hidden=mode!=="range" || !included.length;
    if(mode==="range") {
      rangeChoice=included.length?included:undefined;
      if(included.length) {
        const first=included[0],last=included.at(-1);
        const turn=i=>localMessages.slice(0,i+1).filter(m=>m.role==="user").length;
        const label=i=>(i+1)+" · "+localMessages[i].role+" · turn "+turn(i);
        endpoints.querySelector("span").textContent=label(first)+" → "+label(last);
        const start=localMessages.findLastIndex((m,i)=>i<=first && m.role==="user");
        const next=localMessages.findIndex((m,i)=>i>last && m.role==="user");
        const from=start<0?first:start, to=next<0?localMessages.length:next;
        extend.hidden=from===first && to===last+1;
        extend.textContent="Complete exchanges · "+(from+1)+"–"+to+" ("+(to-from)+" messages)";
        extend.onclick=()=>{by("reportFrom").value=from+1;by("reportTo").value=to;selectTranscript();};
      }
    }
    const use=by("reportUseRange"), undo=by("reportPriorPicks");
    use.hidden=!rangeChoice || (mode!=="pick" && mode!=="range");
    if(rangeChoice) {
      const first=rangeChoice[0]+1, last=rangeChoice.at(-1)+1;
      const picks=[...chosen].map(i=>i+1).join(", ");
      use.textContent=(chosen.size?"Replace picks "+picks+" with ":"Refine ")+(first===last?"message "+first:"range "+first+"–"+last);
    }
    undo.hidden=mode!=="pick" || !priorPicks?.length;
    by("reportSelectionTools").hidden=use.hidden && undo.hidden;
  }
  function selectTranscript() {
    const mode=reportScope.value, picks=by("reportPicks"), n=localMessages.length;
    picks.hidden=by("reportPickTools").hidden=mode!=="pick";
    if (!picks.hidden) filterPicks();
    else {restoreReportFilter=undefined;by("reportPickEmpty").hidden=true;showHiddenChoices();}
    by("reportRange").hidden=mode!=="range";
    const from=by("reportFrom"),to=by("reportTo");
    from.disabled=to.disabled=mode!=="range";
    const start=from.valueAsNumber, end=to.valueAsNumber;
    const last=Math.max(0,localMessages.findLastIndex(m=>m.role==="user"));
    const chosen=new Set(Array.from(picks.querySelectorAll("input:checked"),input=>Number(input.value)));
    included=localMessages.map((_,i)=>i).filter(i=>mode==="all" || (mode==="last" && i>=last) ||
      (mode==="range" && from.validity.valid && to.validity.valid && i+1>=start && i+1<=end) ||
      (mode==="pick" && chosen.has(i)));
    reportRangeTools(mode,chosen);
    const reverse=mode==="range" && start>end;
    by("reportSwap").hidden=!reverse;
    if (included.length) selectionChanged=false;
    by("reportValidation").textContent=included.length?"":reverse?"First message must come before the last.":mode==="range"?
      "Enter whole message numbers from 1 to "+n+".":selectionChanged?"Conversation changed. Choose messages again.":"Choose at least one message.";
    const source=by("reportSource");
    by("reportSourceRow").hidden=mode!=="pick" || !included.length;
    if(mode==="pick") {
      source.replaceChildren(new Option("Jump to a selected message…",""),...included.map((i,n)=>
        new Option("Item "+(n+1)+" · Message "+(i+1)+" · "+localMessages[i].role,i)));
      source.onchange=()=>{
        if(source.value==="") return;
        const i=Number(source.value);
        if(restoreReportFilter) inspectPicks();
        inspectPicks(i);
        source.value="";
      };
    }
    previewText=JSON.stringify(included.map(i=>localMessages[i]),null,2);
    by("reportTranscriptSize").textContent="Local transcript · "+included.length+(included.length===1?" message":" messages")+(mode==="all"?"":" of "+n)+" · "+
      new TextEncoder().encode(previewText).length.toLocaleString()+" bytes of JSON";
    findTranscript();reportChanges();
  }
  by("reportPicks").onchange=by("reportFrom").oninput=by("reportTo").oninput=selectTranscript;
  reportScope.onchange=()=>{
    if (reportScope.value==="pick" && !by("reportPicks").childElementCount)
      by("reportPicks").replaceChildren(...localMessages.map((m,i)=>{
        const row=document.createElement("label"), box=document.createElement("input");
        box.type="checkbox";box.value=String(i);
        const toggle=document.createElement("button");
        toggle.type="button";toggle.className="report-expand";
        toggle.setAttribute("aria-expanded","false");
        toggle.onclick=()=>{toggle.setAttribute("aria-expanded",String(toggle.getAttribute("aria-expanded")!=="true"));filterPicks();};
        row.append(box,toggle,document.createTextNode(""));return row;
      }));
    selectTranscript();
  };
  function renderReports(key) {
    const entries=reportHistory.get(key) || [];
    by("reportHistory").hidden=!entries.length;
    by("reportVersions").replaceChildren(...entries.map(entry=>{
      const button=document.createElement("button");
      button.type="button";
      button.textContent="Open · "+entry.when+" · "+(entry.includeTranscript?entry.scope+" · "+entry.count+" messages":"No conversation")+
        " · "+entry.path.split(/[\\/]/).pop().replace(/\.json$/i,"").slice(-10)+" · "+entry.description.slice(0,86);
      button.title=entry.path;
      button.onclick=()=>post("showReport",{conversationKey:reportingKey,previousPath:entry.path});
      return button;
    }));
  }
  by("reportRestore").onclick=()=>by("discardReportDescription").onclick();
  let savedReport,savingReport,transcriptTicket=0,transcriptRevision;
  const reportKey=()=>draftKey || reportingKey;
  function reportChanges() {
    nextReportSummary();
    by("saveLocalReport").disabled=by("reviewReportIssue").disabled=!!savingReport ||
      (by("includeTranscript").checked && (reportScope.disabled || !transcriptRevision || !included.length));
    const key=reportKey(), description=by("description").value.trim();
    const saved=savedReport?.key===key?savedReport:undefined;
    const changes=[];
    if (saved && saved.description!==description) changes.push("description");
    if (saved && (saved.includeTranscript!==by("includeTranscript").checked ||
      (saved.includeTranscript && (saved.revision!==transcriptRevision || saved.selection!==included.join(","))))) changes.push("conversation text");
    const link=by("reportSavedLink");
    if (link) {
      link.hidden=!saved;
      if (saved) link.textContent=(changes.length?"Open previous JSON":"Open saved JSON")+" · "+(saved.includeTranscript?saved.count+" messages":"No conversation text");
    }
    by("reportCompare").hidden=!saved || saved.description===description;
    by("reportSavedText").textContent="Saved · "+(saved?.description || "");
    by("reportCurrentText").textContent="Draft · "+description;
    const delta=by("reportDelta");
    delta.hidden=true;
    if(saved?.includeTranscript && saved.revision===transcriptRevision && by("includeTranscript").checked &&
      saved.selection!==included.join(",") && !reportScope.disabled) {
      const before=new Set(saved.selection.split(",").map(Number)), after=new Set(included);
      const diff=(a,b)=>Array.from(a).filter(i=>!b.has(i)).map(i=>i+1).join(", ");
      const added=diff(after,before), removed=diff(before,after);
      delta.querySelector("span").textContent=[added && "Added "+added,removed && "Removed "+removed].filter(Boolean).join(" · ");
      delta.hidden=false;
      by("reportRestoreSelection").onclick=()=>setReportPicks(before);
    }
    const status=by("reportChanges");
    status.hidden=!saved;
    status.textContent=saved ? (changes.length?"Unsaved report changes · "+changes.join(", ")+". ":"")+
      "Saved JSON "+(saved.includeTranscript?"includes":"excludes")+" conversation text." : "";
    by("saveLocalReport").textContent=changes.length?"Save updated report":"Save local report";
    by("openLocalReport").textContent=changes.length?"Open previous JSON file":"Open JSON file";
    by("discardReportDescription").hidden=!key || !reportDrafts.has(key);
  }
  by("description").oninput=()=>{
    const key=reportKey(), value=by("description").value;
    if (key && value.trim()) reportDrafts.set(key,value);
    else reportDrafts.delete(key);
    reportChanges();
  };
  by("discardReportDescription").onclick=()=>{
    reportDrafts.delete(reportKey());
    by("description").value=savedReport?.key===reportKey()?savedReport.description:"";
    reportChanges();
    by("description").focus();
  };
  function resetReportPreview() {
    transcriptTicket++;
    transcriptRevision=undefined;
    previewText="";included=[];localMessages=[];restoreReportFilter=undefined;
    rangeChoice=priorPicks=undefined;
    by("reportExact").checked=false;
    by("reportEndpoints").hidden=by("reportSelectionTools").hidden=by("reportDelta").hidden=true;
    by("reportPickEmpty").hidden=by("reportLocate").hidden=true;
    showHiddenChoices();
    by("reportPicks").replaceChildren();reportScope.value="all";
    selectionChanged=reportScope.disabled=by("reportCheckedOnly").checked=false;
    by("reportPickFind").value=by("reportValidation").textContent="";
    by("reportPickTools").hidden=by("reportSwap").hidden=true;
    by("reportRange").hidden=by("reportPicks").hidden=true;
    by("reportFrom").disabled=by("reportTo").disabled=true;
    by("reportHits").textContent="";
    by("includeTranscript").checked=false;
    by("reportTranscriptPreview").hidden=true;
    by("reportTranscriptText").textContent="";
  }
  by("reportDialog").addEventListener("close",()=>{
    resetReportPreview();reportFind.value="";
    by("reportHistory").open=by("reportCompare").open=false;
  });
  by("includeTranscript").onchange=()=>{
    const enabled=by("includeTranscript").checked;
    transcriptTicket++;
    by("reportTranscriptPreview").hidden=!enabled;
    showHiddenChoices();
    if (enabled) {
      reportScope.disabled=true;
      by("reportTranscriptText").textContent="";
      by("reportTranscriptPreview").open=true;
      by("reportTranscriptSize").textContent="Preparing local preview…";
      post("previewReportTranscript",{conversationKey:reportingKey,ticket:transcriptTicket});
    }
    reportChanges();
  };
  function reportOptions(saved) {
    by("savedReportOptions").hidden = by("saveLocalReport").hidden = !saved;
    by("reviewReportIssue").hidden = !editor || !saved;
  }
  function reportStatus(message) {
    by("localReportStatus").textContent = message;
    by("localReportStatus").hidden = !message;
  }
  function showDiagnostics({diagnostics,workspaceSelected,providerReady,repository,error}) {
    reportOptions(!!diagnostics);
    draftRepository = !diagnostics && repository;
    by("openDraftIssueForm").hidden = !draftRepository;
    if (draftRepository) by("openDraftIssueForm").textContent = "Open blank issue on "+repository;
    const summary = by("diagnosticSummary"), guidance = by("diagnosticGuidance");
    if (error) { summary.textContent = "Diagnostics unavailable"; guidance.textContent = error; return; }
    if (!diagnostics) {
      summary.textContent = !providerReady ? "Provider profile unavailable" : !workspaceSelected ? "No workspace selected" : "Unsent conversation";
      guidance.textContent = !providerReady ? "Choose a provider profile to start the chat." : !workspaceSelected ? "Choose a workspace to start the chat." : "Send the first message to record turn diagnostics.";
      if (draftRepository) guidance.textContent += " The blank GitHub form opens without your draft or diagnostics.";
      return;
    }
    const {outcome,mode,failure,elapsedMs,toolCalls} = diagnostics;
    const label = {complete:"Latest turn completed",failed:"Latest turn failed",cancelled:"Latest turn cancelled",
      in_progress:"Latest recorded turn is unfinished",unrecorded:"No turn outcome recorded"}[outcome];
    summary.textContent = [label,mode && "Mode: "+mode,failure?.httpStatus && "HTTP "+failure.httpStatus,
      elapsedMs != null && (elapsedMs/1000).toFixed(1)+" s",toolCalls != null && toolCalls+" tool call"+(toolCalls===1 ? "" : "s")].filter(Boolean).join(" · ");
    const code = failure?.httpStatus;
    guidance.textContent = code === 401 || code === 403 ? "Check the account and credentials for the selected provider profile." :
      code === 429 ? "Check the provider’s rate or usage limit before retrying." :
      code >= 500 ? "The provider returned a server error. Retry the request or select another configured model." :
      outcome === "cancelled" ? "Review any completed tool actions before sending the next message." :
      outcome === "in_progress" ? "Check for an active turn in another window before retrying." :
      editor ? "Describe what you expected and what happened. Conversation text is optional." : "";
    if (outcome === "failed" && !by("description").value.trim())
      by("description").value = (failure?.type === "provider" ? "Provider request failed" : "Conversation turn failed")+(code ? " (HTTP "+code+")" : "")+".";
    post("issueReporting",{conversationKey:reportingKey});
  }
  function loadDiagnostics() {
    draftRepository = undefined;
    reportOptions(false);
    by("openDraftIssueForm").hidden = true;
    by("draftFix").disabled = locked;
    by("diagnosticSummary").textContent = locked ? "Turn in progress" : "Loading conversation diagnostics…";
    by("diagnosticGuidance").textContent = locked ? "Close this panel to follow or stop the turn. Diagnostics update when it finishes." : "";
    if (!locked && reportingKey) post("troubleshooting",{conversationKey:reportingKey});
  }
  const displayedTitle = () => editor ? by("sessions").selectedOptions[0]?.text : by("conversationTitle").textContent;
  for (const id of ["copyPrompt","deleteChat"]) by(id).onclick = () => post(id,{conversationKey:reportingKey});
  by("exportChat").onclick = () => post("exportChat",{conversationKey:reportingKey,title:displayedTitle()});
  const renameDialog = by("renameChatDialog"), renameTitle = by("renameChatTitle");
  let renameKey;
  by("renameChat").onclick = () => {
    renameKey = reportingKey;
    renameTitle.value = displayedTitle() || "";
    renameTitle.setCustomValidity("");
    renameDialog.showModal();
    renameTitle.select();
  };
  renameTitle.oninput = () => renameTitle.setCustomValidity("");
  by("cancelChatRename").onclick = () => renameDialog.close();
  by("renameChatForm").onsubmit = event => {
    event.preventDefault();
    const title = renameTitle.value.trim();
    if (!title || title.length > 100 || /[\p{Cc}]/u.test(title)) {
      renameTitle.setCustomValidity("Enter a title of 1 to 100 characters on one line.");
      return renameTitle.reportValidity();
    }
    renameDialog.close();
    post("renameChat",{conversationKey:renameKey,title});
  };
  by("openDraftIssueForm").onclick = () => post("openDraftIssueForm",{conversationKey:reportingKey,repository:draftRepository});
  by("reportFailure").onclick = by("troubleshoot").onclick = () => {
    by("reportForm").reset();
    by("dismissReport").textContent = "Cancel";
    if (!by("saveLocalReport").disabled) reportStatus("");
    resetReportPreview();
    renderReports(reportKey());
    by("description").value = reportDrafts.get(reportKey()) ?? (savedReport?.key===reportKey()?savedReport.description:"");
    reportChanges();
    by("localErrorDetails").hidden = !lastProblem;
    by("localErrorDetails").open = false;
    by("localErrorText").textContent = lastProblem;
    by("automaticIssues").disabled = true;
    delete by("automaticIssues").dataset.repository;
    by("lastAutomaticIssue").hidden = true;
    by("saveIssueReporting").disabled = true;
    by("issueReportingScope").textContent = "Loading GitHub reporting settings…";
    by("reportDialog").showModal();
    loadDiagnostics();
    by("description").focus();
  };
  if (editor) by("report").onclick = by("troubleshoot").onclick;
  by("dismissReport").onclick = () => by("reportDialog").close();
  by("automaticIssues").onchange = e => {
    by("saveIssueReporting").disabled = e.target.checked === reportingEnabled;
  };
  by("lastAutomaticIssue").onclick = () => post("issueReporting",{conversationKey:reportingKey,openLast:true});
  by("saveIssueReporting").onclick = () => {
    const checkbox = by("automaticIssues");
    by("saveIssueReporting").disabled = checkbox.disabled = true;
    post("issueReporting",{conversationKey:reportingKey,repository:checkbox.dataset.repository,enabled:checkbox.checked});
  };
  by("draftFix").onclick = () => {
    if (!by("description").reportValidity()) return;
    const problem = by("description").value.trim();
    if (!problem) return;
    const request = "Investigate this conversation problem: " + problem + (lastIssueUrl ? "\nGitHub issue: " + lastIssueUrl : "") +
      "\nIdentify the cause. If the affected source is in this workspace, implement the fix and run a test that verifies it.";
    const draft = [composerText(),request].filter(Boolean).join("\n\n");
    if (draft.length > 200000) {
      by("diagnosticGuidance").textContent = "Shorten the current draft before adding a fix request."; return;
    }
    by("reportDialog").close();
    setComposer(draft);
    prompt.oninput();
    prompt.focus();
  };
  by("reportForm").onsubmit = (e) => {
    e.preventDefault();
    const description = by("description").value.trim();
    if (!description || by("saveLocalReport").hidden || by("saveLocalReport").disabled) return;
    const includeTranscript=by("includeTranscript").checked;
    if (includeTranscript && !transcriptRevision) return reportStatus("Wait for the local transcript preview or uncheck conversation text.");
    if (includeTranscript && !included.length) return reportStatus("Choose at least one message or uncheck conversation text.");
    savingReport={key:reportKey(),description,includeTranscript,scope:reportScope.selectedOptions?.[0]?.text || reportScope.value,count:included.length,revision:transcriptRevision,selection:included.join(",")};
    by("saveLocalReport").disabled = by("reviewReportIssue").disabled = true;
    reportStatus("Saving local report…");
    post("report", { description, includeTranscript,...(includeTranscript && {transcriptRevision,transcriptIndices:included}),
      conversationKey:reportingKey, reviewIssue:!!editor && e.submitter?.id === "reviewReportIssue" });
  };
  by("sessions").onchange = (e) => {
    if (e.target.value) post("resume", { sessionId: e.target.value });
  };
  prompt.oninput = event => {
    if (isRecalling()) recall.ticket=undefined;
    else {recall=undefined;context.links?.sync();}
    submittedDraft=undefined;
    workflowInput=expandedWorkflow=undefined;
    if (!locked && !event?.submitting) workflowPicker.refresh();
    else workflowPicker.close();
    suggestions.invalidate(!event?.submitting && !isRecalling());
    if (isRecalling()) {
      recall.prompts[recall.index].edited=Date.now();
      if (!editor && by("recoverPromptEdits").checked) keepRecallEdit();
      updateRecallEdit();estimateDraft();return;
    }
    saveComposer(draftKey);
    if (!event?.submitting) syncFirstDraftVisibility();
    if (!editor && draftKey) document.dispatchEvent(new CustomEvent("draft-input",{detail:{draftKey,hasText:!!prompt.value.trim()}}));
    estimateDraft();
  };
  function submit(text,clearComposer,{queued=false,queueFiles,forwardedPrompt,resumeFailedTurn,retryAttachments,workspaceCheck=false}={}) {
    const retry=retryAttachments!==undefined;
    const useDraft = !workspaceCheck && !queued && resumeFailedTurn === undefined && !retry;
    const recalled=useDraft && isRecalling();
    const images=retry ? retryAttachments.filter(item=>item.kind==="image").map(item=>item.name) : recalled ? [] : imageNames;
    if ((!text.trim() && (editor || !images.length)) || exceedsMessageLimit(text) || missingPreset || savingPreset ||
        (retry ? by("sendRetry").disabled : useDraft ? by("send").disabled : draftBlocked())) return false;
    if (!editor && useDraft && !recalled && by("send").dataset.resolveLimit==="true") {
      by("draftLargest").click();
      return false;
    }
    if(!workspaceCheck && !editor && by("testGuide")) resetGuide();
    const sideQuestion = retry ? failedSide : useDraft && savedSession && by("sideQuestion").checked;
    if (useDraft && sideQuestion) by("sideQuestion").checked=false;
    submittedAt = clock();
    row("You", text || images.map(name => "Image: "+name).join("\n"),false,undefined,undefined,{sideQuestion,promptLength:text.length});
    outgoingRow=chat.lastElementChild;
    showLatest();
    failedMessage="";
    failedAttachments=null;
    failedIndex="";
    failedSide=false;
    if (draftKey) {
      saveDraft(draftKey+".failed","");
      saveDraft(draftKey+".failedAttachments","");
      saveDraft(draftKey+".failedSide","");
      saveDraft(draftKey+".failedIndex","");
    }
    placeRetry();
    if (recalled) {
      submittedDraft=undefined;
      finishEditedTurn();
      restoreParkedDraft();
    } else if (clearComposer) {
      const draft={text:composerText(),pastes:pastes?.metadata(),mentions:context.links?.take()};
      setComposer("");
      prompt.oninput({submitting:true});
      submittedDraft=draft;
    }
    lock(true);
    post("run", { ...insights.detailOverride?.(),prompt: text, conversationKey:reportingKey, model: by("models").value, profile: by("presets").value,...(workspaceCheck && {workspaceCheck:true,check:workspaceCheck}),...(sideQuestion && {sideQuestion}),...(queued && {queued}),...(forwardedPrompt && {forwardedPrompt:true}),
      ...(recalled && {recalled}),...(queueFiles && {queueFiles}),...(retry && {retryAttachments,keepDraftAttachmentIds:context.links?.attachmentIds() || []}),...(resumeFailedTurn !== undefined && {resumeFailedTurn}) });
    return true;
  }
  prompt.form.onsubmit = (e) => {
    e.preventDefault();
    const text=outgoingText();
    if (text!==expandedWorkflow && /^\/(?:[\w-]+(?:\s|$)|$)/.test(text) && !/^\/model(?:\s|$)/.test(text)) {
      expandWorkflow(text==="/" ? "/workflows" : text);
    } else submit(text,true);
  };
  let testGuide, pendingGuide, scanNumber=0;
  const guideChoices=new Map();
  const guidePath=x=>x.name+":"+x.startLine;
  const guideKey=x=>JSON.stringify([guidePath(x),x.text]);
  const guideInput=()=>({guide:by("guideName").value.trim(),line:by("guideLine").valueAsNumber || undefined});
  const guideLocation=({guide,line})=>guide ? guide+(line?":"+line:"") : "standard sources";
  function guideNotice(text="",label,action) {
    const advice=by("guideAdvice");
    advice.hidden=!text;
    advice.textContent=text;
    if(label) {
      const button=document.createElement("button");
      button.type="button";button.textContent=label;button.onclick=action;advice.append(button);
    }
  }
  function askGuide() {
    if(!testGuide || locked || draftBlocked() || !by("testGuide").open) return;
    if(submit(by("guideQuestion").textContent,false,{workspaceCheck:{token:testGuide.token,indices:[...testGuide.selected]}})) {
      testGuide.sent=true;
      by("checkAgain").hidden=true;
      by("testGuide").close();
    }
  }
  function resetGuide() {
    testGuide=pendingGuide=undefined;
    guideChoices.clear();guideNotice();
    by("testGuide").close();
    by("checkAgain").hidden=true;
    by("guideList").replaceChildren();
    by("guideSources").replaceChildren();
  }
  function showGuide(data) {
    const status=by("guideStatus"), send=by("guideSend");
    if(!pendingGuide || pendingGuide.scan!==data.scan) return;
    const {source,verify}=pendingGuide;
    pendingGuide=undefined;
    by("guideFind").disabled=by("guideLine").disabled=by("guideName").disabled=false;
    const list=by("guideList");
    list.inert=false;
    if(!by("testGuide").open) return;
    if(data.error) {
      status.textContent=data.error;
      if(testGuide) testGuide.invalid=true;
      guideNotice((verify?"Source changed. ":"")+(testGuide?"Previous preview · "+guideLocation(testGuide.source):"Scan again to continue."),
        data.nearest?"Scan line "+data.nearest:"",()=>{by("guideLine").value=data.nearest;by("guideFind").click();});
      return;
    }
    const {excerpts,sources}=data, groups=new Map();
    const previous=testGuide;
    const same=(x,y)=>guideKey(x)===guideKey(y) && previous.headings[guidePath(x)]===data.headings[guidePath(y)];
    const changed=previous?[...previous.selected].map(i=>previous.excerpts[i]).filter(x=>!excerpts.some(y=>same(x,y))):[];
    if(verify && previous && !changed.length) {
      previous.token=data.token;
      previous.selected=new Set([...previous.selected].map(i=>excerpts.findIndex(y=>same(previous.excerpts[i],y))));
      previous.excerpts=excerpts;
      send.disabled=false;
      askGuide();
      return;
    }
    data.source=source;
    testGuide=data;
    const missing=source.guide && !sources.find(s=>s.name===source.guide && (!s.status || s.status.startsWith("Partial")));
    let blocked=missing || changed.length>0;
    const approve=()=>{blocked=false;guideNotice();update();};
    if(missing) guideNotice(source.guide+" unavailable. Results come from other files.","Use other sources",approve);
    else if(changed.length) guideNotice("Source changed · "+changed.map(guidePath).join(", ")+". Review the refreshed excerpts.","Use reviewed lines",approve);
    else guideNotice();
    const node=(parent,tag,text)=>{
      const el=document.createElement(tag);
      if(text) el.textContent=text;
      parent.append(el);
      return el;
    };
    by("guideSources").replaceChildren();
    for(const s of sources) node(by("guideSources"),"div",s.name+" · "+(s.status || s.count+" found"));
    by("guideCoverage").open=!excerpts.length;
    list.replaceChildren();
    const commandFor=text=>text.match(/\b(?:(?:npm|bun|pnpm|yarn) (?:run )?test|(?:cargo|go|dotnet|make|mvnw?|gradlew?) test|pytest|ctest|node --test|check-pr\.py)\b|^\s*"test"\s*:/i)?.[0];
    const heading=item=>data.headings[guidePath(item)] || "";
    const legacy=item=>/\b(?:deprecated|legacy|obsolete|do not use)\b/i.test(heading(item));
    const unique=new Set();
    data.selected=new Set();
    for(const [i,item] of excerpts.entries()) {
      if(guideChoices.get(guideKey(item))===true) {
        data.selected.add(i);
        unique.add(item.text);
      }
    }
    for(const [i,item] of excerpts.entries()) {
      if(data.selected.size>=8) break;
      if(unique.has(item.text) || !commandFor(item.text) || legacy(item) || guideChoices.has(guideKey(item))) continue;
      data.selected.add(i);
      unique.add(item.text);
    }
    const uniqueTextCount=new Set(excerpts.map(x=>x.text)).size;
    function update() {
      const n=data.selected.size;
      send.disabled=blocked || data.invalid || !!pendingGuide || !!excerpts.length && (!n || n>8);
      send.textContent=excerpts.length ? "Ask with "+n+" selected" : "Ask without excerpts";
      status.textContent=excerpts.length ? n+" selected of "+excerpts.length+" local matches · limit 8. "+
        (excerpts.length>uniqueTextCount?uniqueTextCount+" distinct lines. ":"")+
        (n>8 ? "Deselect a line to continue." : "Expand a group to review alternatives.") :
        "No commands found. Try another guide or specify a line. Nothing was sent.";
    }
    excerpts.forEach((item,i)=>{
      const command=commandFor(item.text) || "Optional context";
      if(!groups.has(command)) groups.set(command,new Map());
      const matches=groups.get(command);
      if(!matches.has(item.text)) matches.set(item.text,[]);
      matches.get(item.text).push(i);
    });
    for(const [command,matches] of groups) {
      const group=node(list,"details");
      group.open=matches.size<10 || groups.size===1;
      node(group,"summary",command+" · "+matches.size);
      for(const [text,indices] of matches) {
        const box=node(group,"article");
        if(indices.length>1) node(box,"small","Identical command · "+indices.length+" sources. Check each line to include it.");
        for(const [index,i] of indices.entries()) {
          const item=excerpts[i], {name,startLine:line}=item;
          if(heading(item)) node(box,"small",(legacy(item)?"Review legacy example · ":"")+heading(item));
          const label=node(box,"label"), field=node(label,"input");
          field.type="checkbox";
          field.checked=data.selected.has(i);
          field.setAttribute("aria-label","Include "+guidePath(item));
          field.onchange=()=>{
            guideChoices.set(guideKey(item),field.checked);
            if(field.checked) data.selected.add(i);else data.selected.delete(i);
            update();
          };
          node(label,"code",index?guidePath(item):text);
        node(box,"button","Open "+name+":"+line).onclick=()=>{
          by("testGuide").close();
          by("checkAgain").hidden=false;
          document.dispatchEvent(new CustomEvent("open-source-location",{detail:{workspaceKey,path:name,line}}));
        };
        }
        const copy=node(box,"button","Copy");
        copy.onclick=async()=>{try{await navigator.clipboard.writeText(text);copy.textContent="Copied";}catch{copy.textContent="Select text to copy";}};
      }
    }
    update();
  }
  if(!editor && by("testGuide")) {
    const dialog=by("testGuide"), send=by("guideSend");
    const scan=(verify=false)=>{
      if(pendingGuide) return;
      const source=guideInput();
      pendingGuide={scan:++scanNumber,source,verify};
      by("guideFind").disabled=send.disabled=by("guideName").disabled=by("guideLine").disabled=true;
      by("guideList").inert=true;
      guideNotice();
      by("guideStatus").textContent="Checking workspace files locally…";
      post("previewWorkspaceCheck",{conversationKey:reportingKey,...source,scan:scanNumber});
    };
    by("guideFind").onclick=()=>scan();
    by("guideName").oninput=by("guideLine").oninput=()=>{
      if(!testGuide || testGuide.sent) return;
      testGuide.invalid=send.disabled=true;
      guideNotice("Pending scan · Showing "+guideLocation(testGuide.source)+". Scan locally before asking.","Revert and scan",()=>{
        by("guideName").value=testGuide.source.guide;
        by("guideLine").value=testGuide.source.line || "";
        scan();
      });
    };
    by("welcomeCheck").onclick=()=>{
      if(by("welcomeCheck").hidden || draftBlocked()) return;
      resetGuide();
      by("guideLine").value=by("guideName").value="";
      by("guideQuestion").textContent="Which test command is documented for this workspace? Cite the supplied file and line. If no command was found, say so.";
      by("guideIntro").textContent="Local preview · Only Ask sends the question and selected lines. No commands will run.";
      by("guideScan").hidden=false;
      by("guideSettings").hidden=true;
      send.hidden=false;
      dialog.showModal();
      scan();
    };
    by("guideSettings").onclick=()=>{dialog.close();by("welcomeProfile").click();};
    by("guideCancel").onclick=()=>dialog.close();
    by("checkAgain").onclick=()=>{
      if(!testGuide) return;
      if(testGuide.sent) {
        by("guideScan").hidden=true;
        by("guideSettings").hidden=send.hidden=!testGuide.failed;
        by("guideIntro").textContent=testGuide.failed ? "Explanation unavailable. The local findings are still here." : "Local findings for this question";
        by("guideStatus").textContent=testGuide.selected.size+" excerpts sent · results saved for this view";
        send.textContent="Retry explanation";
        for(const field of by("guideList").querySelectorAll("input")) field.disabled=true;
      }
      dialog.showModal();
    };
    send.onclick=()=>{if(testGuide && !locked && !draftBlocked()) scan(true);};
  }
  by("editRetry").onclick=()=>{
    if ((!failedMessage && !failedAttachments?.length) || locked) return;
    by("retryText").value=failedMessage;
    showRetryAttachments();
    by("retryDialog").showModal();
    estimateDraft();
    by("retryText").focus();
  };
  by("continueFailedTask").onclick=()=>{
    if (locked || !Number.isSafeInteger(resumableFailureIndex)) return;
    submit("Continue the interrupted task from its saved progress. Use the existing tool results and completed changes. Check the current state before retrying an action with an uncertain outcome.",false,
      {resumeFailedTurn:resumableFailureIndex});
  };
  by("openProviderReport").onclick=()=>post("showProviderReport",{conversationKey:reportingKey});
  by("closeRetry").onclick=()=>by("retryDialog").close();
  by("retryText").oninput=estimateDraft;
  by("retryOmit").onchange=updateSend;
  by("retryDialog").onclose=estimateDraft;
  by("sendRetry").onclick=()=>{
    const text=by("retryText").value.trim();
    if (!submit(text,false,{retryAttachments:retryFiles()})) return;
    by("retryDialog").close();
    prompt.focus();
  };
  post("ready");
})();

function projectWorkflowPicker(by,post,read,owner,expand,sendText,preview) {
  const field=by("prompt"), panel=by("workflowPicker"), choices=by("workflowChoices");
  const label=by("workflowPickerStatus"), literal=by("workflowSendText");
  let ticket=0, names, open=false, literalText;
  let selected, previewCommand, previewTicket=0;
  function clearSelection() {
    selected=previewCommand=undefined;
    previewTicket++;
    if (preview) { preview.hidden=true; preview.textContent=""; }
  }
  function select(option,command) {
    if (selected!==option) {
      if (selected) { selected.setAttribute("aria-selected","false"); selected.tabIndex=-1; }
      selected=option;
      option.setAttribute("aria-selected","true");
      option.tabIndex=0;
    }
    if (previewCommand===command) return;
    previewCommand=command;
    preview.textContent="";
    post("previewWorkflow",{conversationKey:owner(),ticket:++previewTicket,prompt:command});
  }
  function close() {
    ticket++;
    clearSelection();
    open=false;
    names=literalText=undefined;
    panel.hidden=literal.hidden=true;
    choices.replaceChildren();
  }
  function parts() { return /^\/([\w-]*)([\s\S]*)$/.exec(read()); }
  function render() {
    const match=parts();
    if (!match) return close();
    const prefix=match[1]==="workflows" ? "" : match[1].toLowerCase();
    const matching=names.filter(name=>name.startsWith(prefix));
    choices.replaceChildren();
    literalText=undefined;
    literal.hidden=true;
    if (!matching.length) {
      clearSelection();
      if (prefix) return unmatched(read());
      label.textContent="No project workflows in .codefactory/workflows.";
      return;
    }
    label.textContent=preview ? "Project workflows · ↑ ↓ to choose · Enter to use in draft" : "Project workflows · Enter previews the first match";
    for (const name of matching) {
      const option=document.createElement("button");
      option.type="button";
      option.textContent="/"+name;
      option.title="Preview .codefactory/workflows/"+name+".md";
      const command="/"+name+match[2];
      option.onclick=()=>expand(command);
      if (preview) {
        option.setAttribute("role","option");
        option.setAttribute("aria-selected","false");
        option.tabIndex=-1;
        option.onfocus=()=>select(option,command);
      }
      choices.append(option);
    }
    if (preview) select(choices.firstElementChild,"/"+matching[0]+match[2]);
  }
  function unmatched(text) {
    clearSelection();
    choices.replaceChildren();
    panel.hidden=literal.hidden=false;
    literalText=text;
    label.textContent="No project workflow matches "+text.split(/\s/,1)[0]+".";
  }
  function refresh() {
    const match=parts();
    if (!match || (match[2] && !/^\s/.test(match[2])) || match[1]==="model" || !owner()) return close();
    panel.hidden=false;
    if (open) { if (names) render(); return; }
    open=true;
    literal.hidden=true;
    label.textContent="Finding project workflows…";
    post("listWorkflowChoices",{conversationKey:owner(),ticket:++ticket});
  }
  literal.onclick=()=>{ if (read()===literalText) sendText(literalText); };
  field.addEventListener("keydown",event=>{
    if (panel.hidden || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const first=choices.firstElementChild;
    if (event.key==="Escape") close();
    else if (event.key==="ArrowDown" && first) (selected?.nextElementSibling || selected || first).focus();
    else if (event.key==="Enter" && first) (selected || first).click();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  panel.onkeydown=event=>{
    if (event.key==="Escape") { close(); field.focus(); }
    else if (event.key==="ArrowDown" && event.target.nextElementSibling) event.target.nextElementSibling.focus();
    else if (event.key==="ArrowUp") (event.target.previousElementSibling || field).focus();
    else return;
    event.preventDefault();
  };
  return {close,refresh,unmatched,
    receivePreview(message) {
      if (!preview || !open || message.ticket!==previewTicket || message.conversationKey!==owner()) return;
      preview.textContent=message.error || message.line || "Preview unavailable.";
      preview.title=preview.textContent;
      preview.hidden=false;
    },
    showAll(items) { names=items; open=true; panel.hidden=false; render(); },
    receive(message) {
      if (!open || message.ticket!==ticket || message.conversationKey!==owner()) return;
      if (message.error) { close(); by("status").textContent=message.error; return; }
      names=message.names;
      render();
    }
  };
}

function workflowUI(by,post) {
  const memory=memoryControls(by,post);
  const open=id=>{if(!by(id).open) by(id).showModal();};
  const click=(id,fn)=>{by(id).onclick=fn;};
  let conversationKey;
  by("mode").onchange=()=>post("setMode",{mode:by("mode").value,conversationKey});
  click("compact",()=>post("compact",{model:by("models").value,profile:by("presets").value}));
  click("importChat",()=>post("importChat"));
  const treeActions=["treeUse","treeApply","treeRemove","treePublish","treeOverlap"];
  let overlapTicket=0, overlapTimer, overlapScan, overlapSignature, overlapScope=false;
  let comparisonHistory, hideSeparate=false;
  const overlapBox=by("treeOverlapResult");
  function inspectOverlaps(primary=false,intent="review") {
    clearTimeout(overlapTimer);
    overlapScope=primary;
    overlapScan=intent;
    overlapBox.hidden=false;
    if(intent!=="watch") overlapBox.textContent="Checking managed task branches…";
    post("treeOverlap",{id:by("treeList").value,ticket:++overlapTicket,primary});
  }
  click("treeOverlap",()=>inspectOverlaps());
  function drawOverlaps(m) {
    const signature=JSON.stringify([m.id,m.overlaps,m.unavailable,m.checked,m.primary]);
    const changed=overlapSignature!==signature;
    const intent=overlapScan;
    if(m.error) {overlapBox.textContent=m.error;return;}
    if(intent==="watch") {
      if(changed) {
        by("overlapStamp").textContent="Stale · checkout changes detected. Check again before applying.";
        return;
      }
    } else {
      overlapSignature=signature;
      overlapBox.replaceChildren();
      function add(parent,tag,text) {
        const node=document.createElement(tag);
        node.textContent=text || "";
        parent.append(node);
        return node;
      }
      const stamp=add(overlapBox,"p");
      stamp.id="overlapStamp";
      add(overlapBox,"div",m.primary ? "Primary checkout only · compared from the task base" :
        m.checked+" managed peer"+(m.checked===1?"":"s")+" checked · primary checkout excluded");
      for(const branch of m.unavailable) add(overlapBox,"div","Could not inspect "+branch);
      add(overlapBox,"button",m.primary?"Compare managed peers":"Compare primary checkout").onclick=()=>inspectOverlaps(!m.primary);
      add(overlapBox,"button","Check again").onclick=()=>inspectOverlaps(m.primary);
      if(!m.overlaps.length) add(overlapBox,"p","No shared paths found in the branches checked.");
      const groups=new Map();
      const rank=row=>row.kind==="Overlapping lines"?0:row.kind.startsWith("Shared")?1:row.kind==="Matching edits"?2:3;
      for(const row of [...m.overlaps].sort((a,b)=>rank(a)-rank(b))) {
        if(!groups.has(row.file)) groups.set(row.file,[]);
        groups.get(row.file).push(row);
      }
      const scope=JSON.stringify([actionWorkspace,m.id,m.primary]);
      const key=row=>JSON.stringify([row.file,row.branch]);
      const prior=comparisonHistory?.scope===scope && comparisonHistory.rows;
      const active=new Map(m.overlaps.map(row=>[key(row),row]));
      if(!prior) hideSeparate=false;
      if(prior) {
        const resolved=[...prior.values()].filter(row=>!active.has(key(row)) && !m.unavailable.includes(row.branch));
        const retained=m.overlaps.filter(row=>prior.has(key(row)));
        const fresh=m.overlaps.filter(row=>!prior.has(key(row)));
        const shifted=retained.filter(row=>prior.get(key(row)).kind!==row.kind);
        const delta=add(overlapBox,"div",fresh.length+" new · "+resolved.length+" resolved · "+
          retained.length+" remaining · "+shifted.length+" changed severity");
        delta.className="overlap-changes";
        for(const row of fresh) add(delta,"div","New · "+row.file+" · "+row.branch);
        for(const row of shifted) add(delta,"div",row.file+" · "+row.branch+" · "+prior.get(key(row)).kind+" → "+row.kind);
        for(const row of resolved) {
          const saved=add(delta,"details");
          add(saved,"summary","Resolved · "+row.file+" · "+row.branch+" · Last comparison");
          add(saved,"p",row.kind+" · Previous check");
          const pair=add(saved,"div");
          pair.className="tree-pair";
          if(!row.comparison) add(pair,"p","Prior preview unavailable");
          else for(const side of [row.comparison.left,row.comparison.right])
            add(pair,"pre",side?.reason || side?.view || "(empty)");
        }
      }
      comparisonHistory={scope,rows:active};
      const updateVisibility=[];
      if(m.overlaps.some(row=>row.kind==="Separate hunks") || hideSeparate) {
        const label=add(overlapBox,"label"), filter=add(label,"input");
        label.className="tree-filter";
        filter.type="checkbox";
        filter.checked=hideSeparate;
        label.append("Hide separate hunks");
        filter.onchange=()=>{
          hideSeparate=filter.checked;
          for(const update of updateVisibility) update();
        };
      }
      const ranges=items=>items.map(([a,b])=>a%2?"after "+Math.floor(a/2):a===b?String(a/2):a/2+"–"+b/2).join(", ");
      for(const [file,rows] of groups) {
        const article=add(overlapBox,"article");
        const heading=add(article,"strong");
        updateVisibility.push(()=>{
          for(const row of article.querySelectorAll(".separate")) row.hidden=hideSeparate;
          const count=article.querySelectorAll("details:not([hidden])").length;
          article.hidden=!count;
          heading.textContent=file+" · "+(hideSeparate?count+" of ":"")+rows.length+(rows.length===1?" branch":" branches");
        });
        for(const row of rows) {
          const detail=add(article,"details"), comparison=row.comparison;
          if(row.kind==="Separate hunks") detail.className="separate";
          add(detail,"summary",[row.kind,row.branch,...row.chats.map(chat=>chat.title || chat.sessionId)].join(" · "));
          if(!comparison) {add(detail,"p","Patch previews limited to the first 32 comparisons.");continue;}
          if(comparison.reason) add(detail,"p",comparison.reason);
          const pair=add(detail,"div");
          pair.className="tree-pair";
          for(const [label,side] of [["Selected",comparison.left],[row.branch,comparison.right]]) {
            const col=add(pair,"div");
            add(col,"strong",label+" · "+(side.ranges.length?"Original lines "+ranges(side.ranges):"No line range"));
            add(col,"pre",side.reason || side.view || "(empty)");
            if(side.truncated) add(col,"p","First 20,000 characters");
          }
        }
      }
      for(const update of updateVisibility) update();
      if(intent==="apply" && !changed && !m.unavailable.length) post("treeApply",{id:m.id});
      else if(intent==="apply") add(overlapBox,"p","Comparison changed or incomplete. Review the current results before applying.").scrollIntoView({block:"nearest"});
    }
    by("overlapStamp").textContent="Checked "+new Date(m.checkedAt).toLocaleTimeString();
    overlapTimer=setTimeout(()=>{
      if(by("treesDialog").open && !overlapBox.hidden && by("treeList").value===m.id) inspectOverlaps(m.primary,"watch");
    },4500);
  }
  click("treeApply",()=>{
    if(overlapBox.hidden) post("treeApply",{id:by("treeList").value});
    else inspectOverlaps(overlapScope,"apply");
  });
  let actionWorkspace,trees=[],activeTree,checkoutRoot;
  let baseTicket=0,baseTimer,expectedBase,baseLoaded=false,treeSuffix,diffTicket=0,treeOpener;
  let lastSources, fileButtons=[], sourceText="", matches=[], currentMatch=0;
  const preview=by("treeSourceText"), needle=by("treeNeedle");
  const positions=new Map(), allFiles=by("treeSearchAll");
  let batch, batchId=0, batchTimer, arriving;
  function indexPatches() {
    clearTimeout(batchTimer);
    batch=undefined;
    const label=by("treeTotals");
    label.textContent="";
    for (const button of fileButtons) button.textContent=JSON.parse(button.dataset.change)[1];
    if (!allFiles.checked || !needle.value) return;
    for (const button of fileButtons) button.append(" · Scanning…");
    const todo=fileButtons.slice(), found=new Set(), term=needle.value.toLowerCase();
    let omitted=0;
    label.textContent="Searching…";
    function next() {
      if (!by("treesDialog").open || !by("treeCreateForm").open) return;
      const button=todo.shift();
      if (!button) {
        label.textContent=found.size+" of "+fileButtons.length+" files match"+(omitted?" · "+omitted+" incomplete":"");
        batch.done=true;
        batch.ticket=undefined;
        if (!by("treeSourcePreview").hidden) focusMatch(currentMatch);
        return;
      }
      const [kind,path]=JSON.parse(button.dataset.change);
      const ticket=batch.ticket="search-"+(++batchId);
      batch.receive=m=>{
        if (m.error || m.notice || m.truncated) omitted++;
        const text=(m.diff || "").toLowerCase();
        let hits=0;
        for (let i=text.indexOf(term);i>=0;i=text.indexOf(term,i+term.length)) hits++;
        if (hits) found.add(button);
        batch.counts.set(button,hits);
        button.textContent=path+" · "+hits+(hits===1?" match":" matches")+(m.error || m.notice || m.truncated?" · Incomplete":"");
        next();
      };
      post("treeSourceDiff",{kind,path,ticket});
    }
    batch={found,counts:new Map()};
    batchTimer=setTimeout(next,220);
  }
  function stepMatch(direction) {
    if (batch && !batch.done) return;
    const next=currentMatch+direction;
    if (batch?.found.size && (next<0 || next>=matches.length)) {
      const index=fileButtons.indexOf(treeOpener), count=fileButtons.length;
      for(let i=1;i<count;i++) {
        const button=fileButtons[(index+i*direction+count)%count];
        if (batch.found.has(button)) {
          arriving=direction;
          button.click();needle.focus();return;
        }
      }
    }
    focusMatch(next);
  }
  function navigateFile(direction) {
    const next=fileButtons[fileButtons.indexOf(treeOpener)+direction];
    if (next) next.click();
  }
  click("treeNext",()=>navigateFile(1));
  click("treePrev",()=>navigateFile(-1));
  function focusMatch(index) {
    const n=matches.length;
    currentMatch=n?(index+n)%n:0;
    let overall="";
    if (batch?.done && n) {
      const counts=fileButtons.map(button=>batch.counts.get(button) || 0);
      const sum=values=>values.reduce((a,b)=>a+b,0);
      const before=sum(counts.slice(0,fileButtons.indexOf(treeOpener)));
      overall=" · Overall "+(before+currentMatch+1)+" of "+sum(counts);
    }
    by("treeHits").textContent=needle.value?(n?"This file "+(currentMatch+1)+" of "+n+overall:"No matches in this file"):"";
    by("treeEarlier").disabled=by("treeLater").disabled=!!(batch && !batch.done) || (!n && !batch?.found.size);
    if (!n) {preview.textContent=sourceText;return;}
    const start=matches[currentMatch], end=start+needle.value.length;
    const mark=document.createElement("mark");
    mark.textContent=sourceText.slice(start,end);
    preview.replaceChildren(sourceText.slice(0,start),mark,sourceText.slice(end));
    preview.scrollTop+=mark.getBoundingClientRect().top-preview.getBoundingClientRect().top-preview.clientHeight/2;
  }
  function searchDiff() {
    matches=[];
    if (needle.value) {
      const term=needle.value.toLowerCase(), text=sourceText.toLowerCase();
      for (let at=text.indexOf(term);at>=0;at=text.indexOf(term,at+term.length)) matches.push(at);
    }
    focusMatch(0);
  }
  needle.oninput=()=>{arriving=undefined;positions.clear();indexPatches();searchDiff();};
  allFiles.onchange=()=>{indexPatches();focusMatch(currentMatch);};
  click("treeEarlier",()=>stepMatch(-1));
  click("treeLater",()=>stepMatch(1));
  click("treeEditFilter",()=>{showSourceList(true);by("treePath").focus();});
  click("treeFind",()=>{
    by("treeSearch").hidden=false;
    needle.focus();needle.select();
  });
  click("treeEndFind",()=>{
    const top=preview.scrollTop;
    by("treeSearch").hidden=true;
    needle.value="";
    needle.oninput();
    preview.scrollTop=top;preview.focus({preventScroll:true});
  });
  by("treesDialog").addEventListener("keydown",event=>{
    if (by("treeSources").hidden || by("treeSourcePreview").hidden) return;
    if (event.ctrlKey && event.key.toLowerCase()==="f") by("treeFind").click();
    else if (event.key==="Escape" && !by("treeSearch").hidden) by("treeEndFind").click();
    else if (event.target===needle && event.key==="Enter") stepMatch(event.shiftKey?-1:1);
    else if (event.altKey && ["ArrowRight","ArrowLeft"].includes(event.key)) navigateFile(event.key==="ArrowLeft"?-1:1);
    else return;
    event.preventDefault();event.stopPropagation();
  },true);
  click("treeCheckout",()=>{
    by("treesDialog").close();
    if (by("railDiffs")?.getAttribute("aria-expanded")!=="true") by("railDiffs")?.click();
  });
  click("treeRecheck",refreshTreeChanges);
  function showSourceList(keepSearch=false) {
    diffTicket++;arriving=undefined;positions.clear();matches=[];sourceText="";
    if (!keepSearch) {
      batch=undefined;clearTimeout(batchTimer);
      by("treeTotals").textContent="";
      allFiles.checked=false;
      needle.value="";
      by("treeSearch").hidden=true;
    }
    by("treeFilter").hidden=false;
    by("treeSourcePreview").hidden=true;
    by("treeSourceText").textContent="";
    by("treeSourceList").hidden=false;
  }
  by("treeSourceBack").onclick=()=>{
    showSourceList(true);
    treeOpener?.focus();
  };
  function refreshTreeChanges() {
    baseLoaded=false;
    by("treeRefreshChanges").disabled=true;
    by("treeChanges").textContent="Refreshing local changes…";
    checkBase();
  }
  by("treeRefreshChanges").onclick=refreshTreeChanges;
  by("treeChangeToggle").onclick=()=>{
    const sources=by("treeSources");
    sources.hidden=!sources.hidden;
    const toggle=by("treeChangeToggle");
    toggle.setAttribute("aria-expanded",String(!sources.hidden));
    toggle.textContent=sources.hidden ? "Inspect changes staying in this checkout" : "Back to worktree setup";
    if (!sources.hidden) {
      showSourceList();
      toggle.closest(".worktrees-body").scrollTop=0;
      refreshTreeChanges();
    }
  };
  by("treePath").oninput=by("treeKind").onchange=()=>{if (lastSources) sourceFiles(lastSources);};
  function sourceFiles(m) {
    lastSources=m;
    const selected=!by("treeSourcePreview").hidden && !by("treeSources").hidden && treeOpener?.dataset.change;
    showSourceList(true);
    const list=by("treeSourceList"), all=m.sources || [];
    const term=by("treePath").value.toLowerCase().trim(), type=by("treeKind").value;
    const sources=all.filter(entry=>(!type || type===entry.kind) && entry.path.toLowerCase().includes(term));
    const total=m.staged+m.unstaged+m.untracked;
    by("treeCount").textContent=sources.length+" shown · "+total+" total";
    fileButtons=[];
    by("treeChangeToggle").hidden=!total;
    if (!total && !by("treeSources").hidden) by("treeChangeToggle").click();
    list.replaceChildren();
    for (const kind of ["staged","unstaged","untracked"]) {
      const group=sources.filter(entry=>entry.kind===kind);
      if (!group.length) continue;
      const title=document.createElement("strong");
      title.textContent=kind[0].toUpperCase()+kind.slice(1)+" ("+group.length+")";
      list.append(title);
      for (const {path} of group) {
        const button=document.createElement("button");
        button.type="button";
        button.textContent=path;
        button.dataset.change=JSON.stringify([kind,path]);
        fileButtons.push(button);
        button.onclick=()=>{
          if (treeOpener && sourceText) positions.set(treeOpener,{text:sourceText,query:needle.value,match:currentMatch,top:preview.scrollTop});
          treeOpener=button;
          by("treeEditFilter").textContent=[term && "Path · "+term,type,fileButtons.length+" of "+total,"Edit filters"].filter(Boolean).join(" · ");
          list.hidden=true;
          by("treeSourcePreview").hidden=false;
          const position=fileButtons.indexOf(button);
          by("treeSourceName").textContent=(position+1)+" of "+fileButtons.length+" · "+title.textContent+" · "+path;
          by("treePrev").disabled=!position;
          by("treeNext").disabled=position===fileButtons.length-1;
          by("treeFilter").hidden=true;
          sourceText="";
          by("treeHits").textContent="";
          by("treeEarlier").disabled=by("treeLater").disabled=true;
          matches=[];
          by("treeSourceText").textContent="Loading diff…";
          by("treeSourceBack").focus();
          post("treeSourceDiff",{kind,path,ticket:++diffTicket});
        };
        list.append(button);
      }
    }
    indexPatches();
    if (selected) Array.from(list.children).find(button=>button.dataset.change===selected)?.click();
    if (total>all.length) list.append((total-all.length)+" outside this workspace.");
  }
  function checkBase(delay=0) {
    clearTimeout(baseTimer);
    const ticket=++baseTicket;
    expectedBase=undefined;
    by("treeCreate").disabled=true;
    by("treeBase").removeAttribute("aria-invalid");
    by("treeCreateDestination").textContent="";
    by("treeUseHead").hidden=true;
    by("treeSource").textContent="Checking base commit…";
    if (!by("treeCreateForm").open || !by("treesDialog").open) return;
    const send=()=>post("treeBase",{ticket,baseRef:by("treeBase").value.trim(),details:!baseLoaded,title:by("treeTitle").value,suffix:treeSuffix});
    if (delay) baseTimer=setTimeout(send,delay);
    else send();
  }
  by("treeUseHead").onclick=()=>{
    by("treeBase").value="HEAD";
    by("treeBases").value="";
    by("treeBase").focus();
    checkBase();
  };
  by("treeTitle").oninput=()=>{
    const field=by("treeTitle");
    field.value=field.value.replace(/[\r\n]/g," ");
    field.style.height="auto";
    field.style.height=field.scrollHeight+3+"px";
    by("treeFullTitle").textContent=field.value;
    checkBase(250);
  };
  by("treeCreateForm").ontoggle=()=>{
    // Keep an unfinished setup stable. The engine rechecks both names on creation.
    showSourceList();
    by("treeSources").hidden=true;
    by("treeChangeToggle").hidden=true;
    by("treeChangeToggle").setAttribute("aria-expanded","false");
    by("treeChangeToggle").textContent="Inspect changes staying in this checkout";
    baseLoaded=false;
    by("treeChanges").textContent="";
    by("treeBases").replaceChildren();
    by("treeBases").hidden=true;
    checkBase();
  };
  by("treeBases").onchange=()=>{
    if (!by("treeBases").value) return;
    by("treeBase").value=by("treeBases").value;
    checkBase();
  };
  by("treeBase").oninput=()=>{by("treeBases").value="";checkBase(250);};
  by("treeBase").onchange=()=>{if (!expectedBase && by("treeUseHead").hidden) checkBase();};
  function showTreePath(id,path) {
    by(id).textContent=path || "";
    const card=by(id+"Location");
    if (!card) return;
    card.hidden=!path;
    by(id+"Details").open=false;
    if (!path) return;
    const parts=value=>value.split(/[\\/]/).filter(Boolean);
    const folders=parts(path), separator=path.includes("\\") ? "\\" : "/";
    const peers=[actionWorkspace,...trees.map(tree=>tree.workspace || tree.path)].filter(other=>other && other!==path).map(parts);
    let count=1;
    while (count<folders.length && peers.some(other=>other.slice(-count).join("/")===folders.slice(-count).join("/"))) count++;
    const repo=parts(checkoutRoot || path).at(-1);
    const tail=folders.slice(-count);
    by(id+"Name").textContent=[repo && repo!==tail[0] && repo,tail.join(separator) || path].filter(Boolean).join(" · ");
    const first=folders[0] && path.slice(0,path.indexOf(folders[0])+folders[0].length);
    const short=by(id+"Short");
    short.textContent=folders.length>count+1 ? [first,"…",...tail].join(separator) : path;
    short.title=path;
    short.setAttribute("aria-label","Show full path for "+by(id+"Name").textContent);
  }
  function showSelectedWorktree() {
    overlapTicket++;
    clearTimeout(overlapTimer);
    overlapBox.hidden=true;
    const selected=trees.find(item=>item.id===by("treeList").value);
    showTreePath("treeSelectedPath",selected?.workspace || selected?.path);
    if (!trees.length) by("treeSelectedPath").textContent="No task worktrees";
    for (const id of treeActions) by(id).disabled=!selected;
    by("treeUse").disabled=!selected || selected.id===activeTree;
    by("treePublishForm").hidden=!selected;
  }
  by("treeList").onchange=()=>{
    by("treePublishTitle").value="";
    showSelectedWorktree();
  };
  click("trees",()=>{
    by("treeCreate").disabled=true;
    by("projectActions").hidden=true;
    by("treeList").replaceChildren();
    by("treeCurrentBranch").textContent="";
    showTreePath("projectActionWorkspace");
    showTreePath("treeSelectedPath");
    by("treePrimary").disabled=true;
    by("treeCreateForm").open=by("treePublishForm").open=false;
    by("treePublishForm").hidden=true;
    for (const id of treeActions) by(id).disabled=true;
    by("treesDialog").querySelector("[role=status]").textContent="Loading worktrees…";
    open("treesDialog");
    post("trees");
  });
  let requestedPath, rulesTicket=0, pinnedRules, currentRules;
  const pinnedLookups=new Map();
  let restoreLookup=false;
  const recentRules=new Map(), ruleQuery=by("ruleFind");
  const sourceKey=source=>JSON.stringify([source.kind,source.scope,source.path]);
  function compareRules() {
    const panel=by("ruleComparison");
    panel.replaceChildren();
    by("ruleSide").hidden=!pinnedRules;
    by("rulePin").disabled=!currentRules || !!currentRules.error;
    by("rulePin").textContent=pinnedRules?"Unpin lookup":"Pin lookup";
    if (!currentRules) return;
    if (pinnedRules) panel.append("Pinned · "+(pinnedRules.lookup?.name || "current conversation")+" · Current · "+(currentRules.lookup?.name || "current conversation"));
    const sources=currentRules.sources;
    sources.forEach((source,index)=>{
      const label=by("ruleSources").children[index].querySelector("summary");
      if (!label) return;
      const previous=pinnedRules?.sources.find(s=>sourceKey(s)===sourceKey(source));
      const change=!pinnedRules?"":!previous?"Added":previous.text===source.text?"Shared":"Changed";
      const scope=label.querySelector(".rule-scope");
      if (scope) scope.textContent=[change,scope.dataset.scope,source.truncated && "Included portion"].filter(Boolean).join(" · ");
      else label.textContent=[change,source.truncated?"Preview included portion":"Preview instructions"].filter(Boolean).join(" · ");
    });
    pinnedRules?.sources.forEach((source,i)=>{
      const other=sources.find(s=>sourceKey(s)===sourceKey(source));
      const shared=other && source.text===other.text;
      const item=document.createElement("details"), title=document.createElement("summary"), pre=document.createElement("pre");
      title.textContent=(shared?"Shared":other?"Changed":"Removed")+" · "+(i+1)+" · "+source.path;
      pre.textContent=source.text || "Text unavailable";
      pre.dataset.path=source.path;
      item.append(title);
      if (other && !shared) {
        const words=document.createElement("div");
        words.className="ruleWords";
        compareSentences(words,source.text || "",other.text || "",["Pinned","Current"]);
        item.append(words);
      }
      pre.hidden=!!other;
      item.hidden=!!shared;
      item.append(pre);panel.append(item);
    });
  }
  function showRules(m) {
    if (pinnedRules?.folder!==m?.folder && m) pinnedRules=undefined;
    currentRules=m?.error?undefined:m;
    if (pinnedRules && currentRules?.folder) pinnedLookups.set(currentRules.folder,{pinnedRules,path:requestedPath});
    const select=by("ruleRecent");
    if (m?.folder) {
      let paths=recentRules.get(m.folder)||[];
      if (m.lookup?.exists) {
        paths=[m.lookup.name,...paths.filter(path=>path!==m.lookup.name)].slice(0,8);
        recentRules.set(m.folder,paths);
      }
      select.replaceChildren(new Option("Recent lookups…",""),new Option("Current conversation","0"),...paths.map((path,i)=>new Option(path,String(i+1))));
      select.onchange=()=>{if (select.value) inspectPath(paths[Number(select.value)-1] || "");};
    }
    const blocked=m?.lookup?.blocked;
    by("ruleInspect").hidden=!blocked;
    if (blocked) {
      by("ruleInspect").textContent="Inspect file · "+blocked;
      by("ruleInspect").onclick=()=>inspectPath(blocked);
    }
    compareRules();findRule();
  }
  function inspectPath(path) {by("rulesPath").value=path;loadRules();}
  let ruleHit=0;
  function findRule(step=0) {
    const term=ruleQuery.value.toLowerCase(), hits=[];
    const scope=pinnedRules?by("ruleSide").value:"current";
    for (const [side,id] of [["current","ruleSources"],["pinned","ruleComparison"]]) {
      for (const pre of by(id).querySelectorAll("pre")) {
        const original=pre.textContent, text=original.toLowerCase();
        if (pre.firstElementChild) pre.textContent=original;
        if (side==="pinned") {
          const item=pre.parentElement;
          item.hidden=item.firstChild.textContent.startsWith("Shared");
          pre.hidden=item.hidden || !!item.querySelector(".ruleWords");
        }
        if (term && (scope==="both" || scope===side)) {
          for (let i=text.indexOf(term);i>=0;i=text.indexOf(term,i+term.length)) hits.push({pre,i,original,side});
        }
      }
    }
    const count=hits.length;
    ruleHit=step && count?(ruleHit+step+count)%count:0;
    by("rulePrev").disabled=by("ruleNext").disabled=count<2;
    by("ruleCount").textContent=term && !currentRules?"Waiting for lookup…":term?(count?(ruleHit+1)+" of "+count:"No matches"):"";
    if (!count) return;
    const {pre,i,original,side}=hits[ruleHit], mark=document.createElement("mark");
    by("ruleCount").textContent+=" · "+(side==="pinned"?"Pinned":"Current")+" · "+pre.dataset.path;
    pre.hidden=pre.parentElement.hidden=false;
    mark.textContent=original.slice(i,i+term.length);
    pre.parentElement.open=true;
    pre.replaceChildren(original.slice(0,i),mark,original.slice(i+term.length));
    mark.scrollIntoView({block:"nearest"});
  }
  click("rulePrev",()=>findRule(-1));click("ruleNext",()=>findRule(1));
  click("rulePin",()=>{
    if (pinnedRules) {pinnedLookups.delete(pinnedRules.folder);pinnedRules=undefined;}
    else {
      pinnedRules=currentRules;
      pinnedLookups.set(currentRules.folder,{pinnedRules,path:requestedPath});
    }
    by("ruleSide").value="both";
    compareRules();findRule();
  });
  by("ruleSide").onchange=()=>findRule();
  ruleQuery.oninput=()=>findRule();
  by("rulesDialog").addEventListener("keydown",event=>{
    if (event.ctrlKey && event.key.toLowerCase()==="f") {event.preventDefault();ruleQuery.focus();ruleQuery.select();}
    else if (event.target===ruleQuery && event.key==="Enter") {event.preventDefault();findRule(event.shiftKey?-1:1);}
  });
  by("rulesDialog").addEventListener("close",()=>{pinnedRules=currentRules=undefined;ruleQuery.value="";by("ruleRecent").replaceChildren();});
    by("rulesPath").oninput=()=>{
      restoreLookup=false;
      ++rulesTicket;
      requestedPath=undefined;
      by("ruleSources").replaceChildren();showRules();
      if (by("rulesScope")) by("rulesScope").hidden=true;
      by("rulesDialog").querySelector("[role=status]").textContent="Path changed. Press Enter to inspect this path.";
    };
    by("rulesPath").onkeydown=e=>{if (e.key==="Enter" && !e.isComposing) {e.preventDefault();loadRules();}};
  function loadRules() {
    by("ruleSources").replaceChildren();showRules();
    if (by("rulesFolder")) by("rulesFolder").hidden=true;
    by("rulesDialog").querySelector("[role=status]").textContent="Loading instructions…";
    requestedPath=by("rulesPath").value.trim();
    if (by("rulesScope")) by("rulesScope").hidden=true;
    post("rules",{path:requestedPath,rulesTicket:++rulesTicket});
  }
  click("rules",()=>{
    restoreLookup=true;
    by("rulesPath").value="";
    open("rulesDialog");
    loadRules();
  });
  click("lookupRules",loadRules);
  click("closeRules",()=>by("rulesDialog").close());
  click("executePlan",()=>post("executePlan",{conversationKey,model:by("models").value,profile:by("presets").value}));
  click("closeTrees",()=>by("treesDialog").close());
  click("runProjectAction",()=>{
    by("runProjectAction").disabled=true;
    post("startProjectAction",{name:by("projectActionName").value,workspace:actionWorkspace,conversationKey});
  });
  for (const id of ["treeCreate","treeUse","treePrimary","treeRemove","treePublish"])
    click(id,()=>post(id,{id:by("treeList").value,title:by(id==="treePublish" ? "treePublishTitle" : "treeTitle").value,baseRef:by("treeBase").value.trim(),expectedBase:id==="treeCreate" ? expectedBase : undefined,suffix:id==="treeCreate" ? treeSuffix : undefined}));
  click("importChoice",()=>{const task=by("importList").value;by("importDialog").close();post("importChoice",{task,speaker:by("importSpeaker").value});});
  click("cancelImport",()=>by("importDialog").close());
  return m=>{
    if (["location","ready","running"].includes(m.type)) conversationKey=m.conversationKey;
    if (memory(m)) return;
    if (m.type==="workflowState") {
      by("mode").value=m.state.mode;
      by("showPlan").hidden=by("executePlan").hidden=!m.state.planPath;
      by("workflowState").textContent=[m.tree,m.state.compactionCount ? "Compactions: "+m.state.compactionCount : ""].filter(Boolean).join(" · ");
    } else if (m.type==="ruleSources") {
      if (!by("rulesDialog").open || (m.rulesTicket!==undefined && m.rulesTicket!==rulesTicket) || (m.inspectedPath!==undefined && m.inspectedPath!==requestedPath)) return;
      if (restoreLookup) {
        restoreLookup=false;
        const entry=m.folder && pinnedLookups.get(m.folder);
        pinnedRules=entry?.pinnedRules;
        by("ruleSide").value="both";
        if (entry?.path && entry.path!==requestedPath) return inspectPath(entry.path);
      }
      const caption=by("rulesScope");
      if (caption) {
        caption.textContent=m.lookup ? m.lookup.name+(m.lookup.blocked?" · Blocked by file "+m.lookup.blocked:m.lookup.exists?" · Exists":" · Missing · Inherits from "+(m.lookup.parent==="."?"workspace root":m.lookup.parent)) : requestedPath;
        caption.hidden=!caption.textContent;
        by("rulesSourceCount").textContent="("+m.sources.length+")";
      }
      if (m.folder && by("rulesFolder")) {
        const crumb=by("rulesFolder");
        crumb.hidden=false;
        crumb.title=m.folder;
        crumb.textContent="Workspace  /  "+(m.folder.split(/[\\/]/).filter(Boolean).at(-1) || m.folder);

      }
      by("ruleSources").replaceChildren(...m.sources.map((source,index)=>{
        const item=document.createElement("li");
        const scope=source.kind==="user"?"Personal":source.scope==="."?"Workspace root":source.scope;
        if (typeof fileGlyph==="function") {
          const path=document.createElement("strong"), label=document.createElement("span");
          path.textContent=source.path;
          const order=m.sources.length>1 && (index===0 ? "Applied first" : index===m.sources.length-1 ? "Applied last" : "");
          label.textContent=[scope,order].filter(Boolean).join(" · ");
          label.className="rule-scope";
          label.dataset.scope=label.textContent;
          item.append(fileGlyph(source.path),path,label);
        } else item.textContent=source.path+" · "+scope;
          if (typeof source.text==="string") {
            const preview=document.createElement("details"), title=document.createElement("summary"), content=document.createElement("pre");
            if (typeof fileGlyph==="function") {
              title.append(...item.childNodes);
              title.title=source.truncated?"Preview included portion":"Preview instructions";
            } else title.textContent=source.truncated?"Preview included portion":"Preview instructions";
            content.textContent=source.text;
            content.dataset.path=source.path;
            content.tabIndex=0;
            preview.append(title,content);
            item.append(preview);
          }
        return item;
      }));
      showRules(m);
      by("rulesDialog").querySelector("[role=status]").textContent=m.error || (m.truncated?"Instruction budget reached.":m.sources.length?"":"No instructions apply to this path.");
    } else if (m.type==="treeSourceResult") {
      if (batch?.ticket && m.ticket===batch.ticket) {batch.receive(m);return;}
      if (!by("treesDialog").open || !by("treeCreateForm").open || m.ticket!==diffTicket) return;
      sourceText=m.error || m.notice || m.diff+(m.truncated ? "\n… Preview truncated." : "");
      preview.scrollTop=0;searchDiff();
      const last=positions.get(treeOpener);
      if (arriving) focusMatch(arriving<0?matches.length-1:0);
      else if (last && last.query===needle.value && last.text===sourceText) {
        focusMatch(last.match);preview.scrollTop=last.top;
      }
      arriving=undefined;
    } else if (m.type==="treeBaseResult") {
      if (!by("treesDialog").open || !by("treeCreateForm").open || m.ticket!==baseTicket) return;
      by("treeRefreshChanges").disabled=false;
      const initial=!!m.initialCommitRequired;
      by("treeInitial").hidden=!initial;
      by("treeCheckout").hidden=!by("railDiffs");
      by("treeCreate").hidden=initial;
      if (initial) {
        by("treeChangeToggle").hidden=by("treeSources").hidden=true;
        by("treeSource").textContent=m.error;
        by("treeChanges").textContent="";
        baseLoaded=false;
        return;
      }
      if (m.error && !m.branches) by("treeChanges").textContent="Could not refresh changes. Try again.";
      if (m.branches) {
        baseLoaded=true;
        sourceFiles(m);
        const branches=by("treeBases");
        branches.hidden=!m.branches.length;
        branches.replaceChildren(new Option("Choose a local branch…",""),
          ...m.branches.map(({name,sha,subject})=>new Option(name+" · "+sha+" · "+subject,name)));
        branches.value=m.branches.some(item=>item.name===m.baseRef) ? m.baseRef : "";
        by("treeChanges").textContent="Primary checkout · "+(m.staged || m.unstaged || m.untracked ?
          m.staged+" staged · "+m.unstaged+" unstaged · "+m.untracked+" untracked" : "Clean");
      }
      if (m.destination) {
        treeSuffix=m.destination.suffix;
        by("treeCreateDestination").textContent="Branch · "+m.destination.branch+"\nFolder · "+m.destination.path;
      }
      expectedBase=m.error ? undefined : m.base;
      by("treeCreate").disabled=!expectedBase;
      by("treeUseHead").hidden=!m.error || !/\bHEAD\b/.test(m.error) || by("treeBase").value.trim()==="HEAD";
      by("treeBase").setAttribute("aria-invalid",String(!!m.error));
      by("treeSource").textContent=m.error || "Start from "+m.baseRef+" · "+m.base.slice(0,12)+" · "+m.subject;
    } else if (m.type==="worktreeProgress") {
      if (by("treesDialog").open && by("treeList").value===m.id)
        by("treesDialog").querySelector("[role=status]").textContent=m.text;
    } else if (m.type==="worktrees") {
      if (!by("treesDialog").open) return;
      // Refresh the preview with a new destination if the previous one was
      // used or belonged to another workspace.
      if (actionWorkspace!==m.workspace || treeSuffix && m.items.some(item=>item.branch.endsWith("-"+treeSuffix))) treeSuffix=undefined;
      if (by("treeCreateForm").open) {
        baseLoaded=false;
        checkBase();
      }
      const previousSelection=by("treeList").value;
      trees=m.items;
      activeTree=m.active;
      actionWorkspace=m.workspace;
      checkoutRoot=m.checkoutRoot || trees[0]?.root || actionWorkspace;
      by("treeList").replaceChildren(...trees.map(item=>new Option(item.branch,item.id)));
      if (m.active) by("treeList").value=m.active;
      else if (trees.some(item=>item.id===previousSelection)) by("treeList").value=previousSelection;
      if (previousSelection!==by("treeList").value) by("treePublishTitle").value="";
      showSelectedWorktree();
      by("treePrimary").disabled=!activeTree;
      by("treeCurrentBranch").textContent=m.checkoutBranch || trees.find(item=>item.id===activeTree)?.branch || "Primary workspace";
      showTreePath("projectActionWorkspace",actionWorkspace);
      by("projectActionName").replaceChildren(...(m.actions || []).map(action=>new Option(action.name,action.name)));
      by("projectActions").hidden=!m.actions?.length;
      by("runProjectAction").disabled=false;
      by("treesDialog").querySelector("[role=status]").textContent=m.notice||"";
    } else if (m.type==="treeOverlapResult" && m.ticket===overlapTicket && by("treesDialog").open && by("treeList").value===m.id) {
      drawOverlaps(m);
    } else if (m.type==="projectActionResult" && by("treesDialog").open && m.workspace===actionWorkspace) {
      by("runProjectAction").disabled=false;
      if (m.error) by("treesDialog").querySelector("[role=status]").textContent=m.error;
      else {
        by("treesDialog").close();
        by("jobs").dataset.inspectedJob=m.id;
        by("jobs").click();
      }
    } else if (m.type==="importChoices") {
      by("importList").replaceChildren(...m.choices.map(item=>new Option(item.title,item.id)));
      by("speakerLabel").hidden=!m.possibleSpeakers.length;
      by("importSpeaker").replaceChildren(...m.possibleSpeakers.map(name=>new Option(name,name)));
      open("importDialog");
    } else if (m.type==="notice") {
      if (m.transient && window.showDesktopConfirmation) window.showDesktopConfirmation(by("status"),m.text);
      else by("status").textContent=m.text;
    } else if (m.type==="error") {
      const output=document.querySelector("dialog[open] [role=status]");
      if (output) output.textContent=m.message;
    }
  };
}
