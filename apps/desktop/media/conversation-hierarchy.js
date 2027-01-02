function conversationTitlePrefixes(titles) {
  const boundaries = new Map(), starts = new Map(), endings = new Map();
  function count(map,text) { map.set(text,(map.get(text) || 0)+1); }
  for (const title of titles) {
    if (!boundaries.has(title)) {
      const ends = [...title.matchAll(/[\s/\\:._–—-]+/gu)].map(match=>match.index+match[0].length);
      boundaries.set(title,ends.filter(end=>end<title.length));
    }
    count(endings,title);
    for (const end of boundaries.get(title)) {
      count(starts,title.slice(0,end));
      count(endings,title.slice(end));
    }
  }
  const prefixes = new Map();
  for (const [title,ends] of boundaries) {
    let shared = 0;
    for (const end of ends) {
      // Shorten “May refunds” and “June refunds” only as far as the month.
      if (starts.get(title.slice(0,end)) < 2 || endings.get(title.slice(end)) > 1) break;
      shared = end;
    }
    prefixes.set(title,title.slice(0,shared));
  }
  return prefixes;
}

// Drop a leading request verb only when the shortened name is unambiguous,
// including against the suffixes of neighboring tabs with shared prefixes.
function compactTabTitles(titles,prefixes) {
  const candidates=new Map(), repeated=new Set();
  const reserved=new Set(titles.map(title=>title.slice(prefixes.get(title).length).toLowerCase()));
  for (const title of titles) {
    if (prefixes.get(title)) continue;
    const subject=title.replace(/^(?:review|verify|check|inspect|investigate|explain|fix|update|find|audit|test|prepare|calibrate)\s+(?:(?:the|an?)\s+)?/iu,"");
    if (!subject || subject===title) continue;
    const words=subject.split(/\s+/);
    // Never splice a long sentence or drop a negation from a request.
    if (words.length>4 || /\b(?:no|not|never|cannot|without|except|unless)\b|n['’]t\b/iu.test(subject)) continue;
    const phrase=words.length===4 ? [words[0],words[1],words.at(-1)].join(" ") :
      words.length===3 && subject.length>20 ? words.slice(0,2).join(" ") : subject;
    const compact=phrase.charAt(0).toUpperCase()+phrase.slice(1);
    const key=compact.toLowerCase();
    if (reserved.has(key)) repeated.add(key);
    reserved.add(key);
    candidates.set(title,compact);
  }
  for (const [title,compact] of candidates)
    if (repeated.has(compact.toLowerCase())) candidates.delete(title);
  return candidates;
}

// Keep short captions distinct even if a neighboring tab is wide enough to
// show its whole name. Only shorten phrases already approved for compaction.
function tabCaptionOptions(titles,compact) {
  const owners=new Map(), options=new Map();
  for (const title of titles) {
    const words=(compact.get(title) || title).toLowerCase().split(/\s+/);
    for (let i=0;i<words.length;i++) {
      for (const phrase of [words[i],words.slice(i,i+2).join(" ")]) {
        if (!owners.has(phrase)) owners.set(phrase,title);
        else if (owners.get(phrase)!==title) owners.set(phrase,null);
      }
    }
  }
  for (const [title,caption] of compact) {
    const words=caption.split(/\s+/);
    const phrases=[caption];
    if (words.length>2) phrases.push(words.slice(0,2).join(" "));
    phrases.push(...words);
    options.set(title,[...new Set(phrases)].filter(phrase=>phrase===caption || owners.get(phrase.toLowerCase())===title)
      .map(phrase=>phrase[0].toUpperCase()+phrase.slice(1)));
  }
  return options;
}

// The sidebar may have more neighbors than the tab strip. Apply the same
// collision checks to the entire list, including titles with shared verbs.
function sidebarCaptions(titles,descriptive=false) {
  const compact=compactTabTitles(titles,new Map(titles.map(title=>[title,""])));
  const result=new Map();
  for (const [title,options] of tabCaptionOptions(titles,compact)) {
    const pair=options.find(option=>option.split(" ").length===2);
    const distinctive=options.find(option=>!option.includes(" "));
    const label=pair && (pair.length<=14 || pair.length<=20 && title.toLowerCase().endsWith(pair.toLowerCase())) ? pair : distinctive || pair || options[0];
    if (label && label.length<title.length) result.set(title,label);
  }
  // A long request often starts with a generic action. Keep its distinguishing
  // final phrase only if no other row would use the same name.
  const endings=new Map(), reserved=new Set([...titles,...result.values()].map(text=>text.toLowerCase()));
  const lastPhrase=title=>title.trim().split(/\s+/).slice(-2).join(" ").replace(/^(?:the|an?)\s+/iu,"");
  for (const title of titles) {
    const key=lastPhrase(title).toLowerCase();
    endings.set(key,(endings.get(key)||0)+1);
  }
  for (const title of titles) {
    const compact=result.get(title);
    if ((compact && (!descriptive || compact.includes(" ") || /\d/u.test(compact))) || title.length<=22 || !/^(?:add|isolate|compare|verify|update|check|review|investigate|inspect)\s/iu.test(title) ||
        /\b(?:no|not|never|cannot|without|except|unless)\b|n['’]t\b/iu.test(title)) continue;
    const tail=lastPhrase(title), key=tail.toLowerCase();
    if (!tail || endings.get(key)!==1 || reserved.has(key) || compact && (tail.length>22 || !tail.includes(" "))) continue;
    result.set(title,tail.charAt(0).toUpperCase()+tail.slice(1));
    reserved.add(key);
  }
  return result;
}

// Prefer a distinctive hit in a collapsed group. Keep the actual hit object
// so activation always navigates to the displayed excerpt.
function chatSearchPreviews(groups) {
  const uses=new Map(), previews=new Map(), shown=new Set();
  const signature=({snippet})=>[snippet.prefix,snippet.match,snippet.suffix].join("").trim().replace(/\s+/g," ").toLowerCase();
  for (const group of groups)
    for (const text of new Set(group.matches.map(signature))) uses.set(text,(uses.get(text)||0)+1);
  let previous, run;
  for (const group of groups) {
    if (!group.matches.length) { previous=run=undefined; continue; }
    const score=hit=>hit.snippet.exactPhrase ? 0 : uses.get(signature(hit))+(shown.has(signature(hit)) ? groups.length : 0);
    const hit=group.matches.reduce((best,next)=>score(next)<score(best) ? next : best);
    const key=signature(hit);
    // Share an excerpt only with adjacent results from the same speaker
    // and workspace. A distant match must still introduce its own context.
    const identity=JSON.stringify([group.projectId,group.folder,group.treeId,!!group.archived,hit.role,!!hit.snippet.exchange,key]);
    const shared=identity===run;
    if (shared && !previous.shared) previous.startsRun=true;
    previous={hit,repeated:uses.get(key)>1,shared};
    previews.set(group,previous);
    run=identity;
    shown.add(key);
  }
  return previews;
}

// Keep short word pairs (such as "east pier") together at an ellipsis.
// Each piece includes its own separators so textContent stays lossless.
function titlePieces(text) {
  const words = text.match(/\s*\S+|\s+$/gu) || [];
  const parts = [];
  for (let i=0;i<words.length;i++) {
    let part=words[i];
    if (words[i+1] && part.trimStart().length+words[i+1].length<=10) part+=words[++i];
    parts.push(part);
  }
  return parts;
}

function setConversationTitle(label,title,prefix="",caption) {
  label.toggleAttribute("data-long-caption",!!caption && caption.length>12 && caption.includes(" "));
  if (caption) label.dataset.caption=caption;
  else delete label.dataset.caption;
  if (label.textContent===title && (label.querySelector(".side-title-prefix")?.textContent || "")===prefix &&
      label.querySelector(".title-words")) return;
  const parts=[];
  if (prefix) {
    const start=document.createElement("span");
    start.className="side-title-prefix";
    start.textContent=prefix;
    parts.push(start);
  }
  const tail=document.createElement("span"), text=title.slice(prefix.length);
  tail.className="title-words";
  if (text.length<=14) tail.textContent=text;
  else for (const part of titlePieces(text)) {
    const word=document.createElement("span");
    word.textContent=part;
    tail.append(word);
  }
  label.replaceChildren(...parts,tail);
}

function appendSearchHighlights(node,value,needle) {
  let start = 0;
  if (needle instanceof RegExp || needle && needle.length <= value.length) {
    const pattern = needle instanceof RegExp ? needle : new RegExp(RegExp.escape(needle),"giu");
    for (const hit of value.matchAll(pattern)) {
      const mark = document.createElement("mark");
      mark.textContent = hit[0];
      node.append(value.slice(start,hit.index),mark);
      start = hit.index + hit[0].length;
    }
  }
  node.append(value.slice(start));
}

function sidebarGlyph(symbol) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.classList.add("ui-icon");
  svg.setAttribute("viewBox","0 0 20 20");
  svg.setAttribute("aria-hidden","true");
  const use = document.createElementNS(svg.namespaceURI,"use");
  use.setAttribute("href","#cf-"+symbol);
  svg.append(use);
  return svg;
}

function sidebarStatusGlyph(symbol) {
  const icon = sidebarGlyph("status-"+symbol);
  icon.classList.add("side-status-icon");
  icon.dataset.status = symbol;
  return icon;
}

function startProjectDraft(request,openChat) {
  document.getElementById("new").dispatchEvent(new CustomEvent("projectDraft",{detail:request}));
  openChat();
}

function newProjectConversationButton(id,openChat) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "side-new-chat";
  button.append(sidebarGlyph("icon-new-chat"));
  button.dataset.newProjectChat = id;
  button.onclick = () => startProjectDraft({id},openChat);
  return button;
}

function labelProjectConversationButton(button,name) {
  button.setAttribute("aria-label","New conversation in "+name);
}

function showSidebarPin(button,pinned) {
  const previous = button.querySelector(".side-chat-pin");
  if (!pinned) { previous?.remove(); return; }
  if (!previous) {
    const icon = sidebarGlyph("icon-pin");
    icon.classList.add("side-chat-pin");
    button.append(icon);
  }
  const description = button.getAttribute("aria-description");
  button.setAttribute("aria-description",description ? description+" · Pinned" : "Pinned");
}

const sidebarRelativeTime = new Intl.RelativeTimeFormat(undefined,{numeric:"auto",style:"narrow"});
function sidebarTime(value) {
  const date = new Date(value), elapsed = (date.getTime()-Date.now()) / 1000;
  if (!Number.isFinite(elapsed)) return;
  for (const [unit,size] of [["year",31536000],["month",2592000],["week",604800],["day",86400],["hour",3600],["minute",60]]) {
    if (Math.abs(elapsed) >= size) return sidebarRelativeTime.format(Math.trunc(elapsed/size),unit);
  }
  return "Just now";
}

function conversationStatus(row,hasDraft=row.hasDraft) {
  if (row.status === "Approval needed" || row.status === "Answer needed") return ["waiting",row.status];
  if (row.status === "Running" || row.running) return ["running","Running"];
  if (row.firstDraft || hasDraft) return ["draft","Unsent draft"];
  if (row.outcome === "complete") return ["complete",row.reviewed ? "Reviewed" : row.unread ? "Completed" : "Reply read"];
  if (row.outcome === "failed") return ["failed","Failed"];
  if (row.outcome === "cancelled") return ["stopped","Stopped"];
  return row.open || row.status === "Open" ? ["open","Open"] : ["saved","Saved"];
}

function unreadDescription(unread) {
  return unread === "manual" ? "Marked unread" : unread ? "Unread reply" : "";
}

function showSidebarStatus(button,row,draftHelp="",location="") {
  const [symbol,label] = conversationStatus(row,draftHelp || row.hasDraft);
  let tab=button.nextElementSibling?.classList.contains("side-other-draft") && button.nextElementSibling;
  if (row.draftTab) {
    if (!tab) {
      tab=document.createElement("button");
      tab.type="button";
      tab.className="side-other-draft";
      button.after(tab);
    }
    tab.replaceChildren(sidebarStatusGlyph("draft"),String(row.draftTab.number));
    tab.setAttribute("aria-label","Draft · Tab "+row.draftTab.number);
    tab.title="Switch to the unsent draft in tab "+row.draftTab.number;
    tab.onclick=async()=>{
      try {
        if (row.draftTab.targetId) await window.codefactory.resumeDraft(row.draftTab.targetId);
        else window.codefactory.postMessage({type:"selectConversationTab",id:row.draftTab.id});
      } catch (error) { document.getElementById("sideOrganizeStatus").textContent=error.message; }
    };
  } else if (tab) tab.remove();
  let meta = button.querySelector(".side-chat-meta");
  if (!meta) {
    meta = document.createElement("span");
    meta.className = "side-chat-meta";
    meta.setAttribute("aria-hidden","true");
    button.append(meta);
  }
  const time = sidebarTime(row.updatedAt);
  const updated = time ? new Date(row.updatedAt).toLocaleString() : "";
  const needsReview = needsConversationReview(row);
  const reviewHint = needsReview && (row.outcome==="complete" ? reviewLabels.complete : reviewLabels[row.outcome]+" · Needs review");
  const extraDraft = symbol!=="draft" && !!(draftHelp || row.hasDraft || row.firstDraft);
  const warning=row.commandFailed && row.outcome==="complete" ? "Reply complete · "+row.commandFailed+
    (row.commandFailed===1 ? " command failed" : " commands failed") : "";
  const signature = JSON.stringify([symbol,label,extraDraft,reviewHint,row.updatedAt,time,warning]);
  if (meta.dataset.signature !== signature) {
    const parts = [];
    if (time) {
      const stamp = document.createElement("time");
      stamp.dateTime = row.updatedAt;
      stamp.title = updated;
      stamp.textContent = time==="Just now" ? "Now" : time;
      parts.push(stamp);
    }
    if (extraDraft) parts.push(sidebarStatusGlyph("draft"));
    if (needsReview) {
      const badge = document.createElement("span");
      badge.className = "side-review-marker";
      badge.title = reviewHint;
      badge.dataset.outcome = row.outcome;
      badge.append(sidebarGlyph("icon-review"));
      parts.push(badge);
    }
    const status = document.createElement("span");
    status.className = "side-row-status";
    status.dataset.label = label;
    if (warning) {
      status.dataset.label=warning;
      status.classList.add("command-warning");
      status.append(sidebarGlyph("icon-command-error"));
    } else status.append(sidebarStatusGlyph(symbol));
    meta.replaceChildren(...parts,status);
    meta.dataset.signature = signature;
  }
  const draftDetail = draftHelp || (extraDraft ? "Unsent draft" : "");
  const description = draftDetail && symbol!=="draft" ? label+" · "+draftDetail : draftDetail || label;
  const reviewDescription=needsReview && (description===reviewLabels[row.outcome] ? "Needs review" : reviewHint);
  button.setAttribute("aria-description",[description,warning,reviewDescription,location,row.replyModel,row.lineChanges && (row.lineChanges.added+" lines added, "+row.lineChanges.removed+" removed across recorded edits"),updated && "Updated "+updated].filter(Boolean).join(" · "));
  if (draftHelp) button.removeAttribute("title");
  else button.title = [button.getAttribute("aria-label"),label,warning,unreadDescription(row.unread),row.folder,row.treeLabel].filter(Boolean).join(" · ");
  showSidebarUnread(button,row.unread);
}

function showSidebarUnread(button,unread) {
  button.toggleAttribute("data-unread",!!unread);
  if (unread) button.setAttribute("aria-description",[unreadDescription(unread),button.getAttribute("aria-description")].filter(Boolean).join(" · "));
}

// Show just enough of each parent path to disambiguate archive roots.
function archiveBreadcrumbs(rows) {
  const paths=new Map(), counts=new Map();
  for (const {folder} of rows) {
    if (!folder || paths.has(folder)) continue;
    const parts=folder.split(/[\\/]/).filter(Boolean);
    paths.set(folder,parts);
    for (let i=parts.length-1;i>=0;i--) {
      const suffix=parts.slice(i).join("/");
      counts.set(suffix,(counts.get(suffix) || 0)+1);
    }
  }
  for (const [folder,parts] of paths) {
    let start=parts.length-1;
    while (start>0 && counts.get(parts.slice(start).join("/"))>1) start--;
    paths.set(folder,parts.slice(start).join(" / ") || folder);
  }
  return paths;
}

function filterConversationRows(saved,active,filter) {
  // Saved rows already include open chats. Count an unread chat once even
  // when it is also pinned, open, running or awaiting review.
  const unread = saved.filter(row=>row.unread);
  const current = unread.findIndex(row=>row.currentWindow);
  const next = unread[current+1] || unread[0];
  const rows = filter === "unread" ? unread : [...saved,...active.filter(row=>!row.sessionId)];
  return {rows,unreadCount:unread.length,next};
}

const reviewLabels = {failed:"Failed",cancelled:"Stopped",complete:"Ready for review"};
function needsConversationReview(row) {
  return !row.status && !row.reviewed && !!reviewLabels[row.outcome];
}
function reviewRows(saved,active,selection) {
  if (selection==="reviewedCommands")
    return saved.filter(row=>!row.status && row.reviewed && !!reviewLabels[row.outcome]);
  const live = active.filter(row=>row.status && row.status !== "Open");
  return [...live,...saved.filter(needsConversationReview)];
}
function reviewKind(row) {
  return ({"Approval needed":"approval","Answer needed":"answer",Running:"running"})[row.status] || row.outcome;
}
function matchesWorkspaceRule(row,rule,projectId) {
  if (rule.projectId && rule.projectId!==projectId) return false;
  if (rule.reviewGroup) return needsConversationReview(row) && (rule.section ? row.section===rule.section : (rule.includeSections || !row.section) && projectId===rule.projectId);
  if (rule.scope==="folder" && !row.currentWorkspace) return false;
  if (rule.title) {
    const terms=rule.titleWords ? rule.title.trim().split(/\s+/) : [rule.title];
    if (!terms.every(term=>{
      const text=row.title || "";
      if (!rule.wholeWord) return rule.matchCase ? text.includes(term) : text.toLowerCase().includes(term.toLowerCase());
      const word="[\\p{L}\\p{M}\\p{N}_]";
      return new RegExp("(?<!"+word+")"+term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"(?!"+word+")",rule.matchCase ? "u" : "iu").test(text);
    })) return false;
  }
  if (!rule.status) return true;
  return [rule.status,...rule.statuses || []].some(condition=>condition==="unread" ? row.unread :
    (row.status && row.status!=="Open" || needsConversationReview(row)) && reviewKind(row)===condition);
}
function groupActivity(rows) {
  const counts={waiting:0,running:0,unread:0,failed:0};
  for (const row of rows) {
    if (row.unread) counts.unread++;
    if (row.status==="Approval needed" || row.status==="Answer needed") counts.waiting++;
    else if (row.status==="Running" || row.running) counts.running++;
    else if (row.outcome==="failed" && !row.reviewed) counts.failed++;
  }
  return Object.entries(counts).filter(([,n])=>n);
}
function conversationSearchTargets(saved,active,filter,selection,matches=row=>selection==="all" || reviewKind(row)===selection) {
  const rows = filter === "review" ? reviewRows(saved,active,selection).filter(matches) :
    filterConversationRows(saved,active,filter).rows;
  // Unsaved tabs have no searchable history. Keep project and worktree identities
  // even when a chat has been filed under a different sidebar project.
  return rows.filter(row=>row.sessionId).map(({projectId,folder,treeId,sessionId})=>({projectId,folder,treeId,sessionId}));
}

// Preserve offsets into the original output, including CRLF and duplicate
// lines. A query may have several navigable hits but only one copied line.
function reviewHitUnits(total,lineCount) {
  return total!==lineCount ? " occurrences in "+lineCount+(lineCount===1 ? " line" : " lines") : "";
}

function reviewLineMatches(text,patterns,allWords) {
  const hits=[], lines=[];
  if (patterns.length) for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line=match[0], offset=match.index;
    const offsets=allWords ? patterns.every(pattern=>line.search(pattern)>=0) ? [offset] : [] :
      Array.from(line.matchAll(patterns[0]),hit=>offset+hit.index);
    if (!offsets.length) continue;
    lines.push(line);
    for (const start of offsets) hits.push({start,length:allWords ? line.length : 0,line,offset});
  }
  return {hits,lines};
}

// Preserve original line numbers, including blank lines and Windows line endings.
function reviewLineExcerpts(text,hits,context) {
  if (!hits.length) return [];
  const lines=text.split(/\r\n|\n|\r/), result=[];
  let index=0, offset=0, previous=-1;
  for (const [i,line] of lines.entries()) {
    if (hits[index]?.offset===offset) {
      if (context && i>0 && previous<i-1) result.push({number:i,text:lines[i-1]});
      result.push({number:i+1,text:line,index});
      while (hits[index]?.offset===offset) index++;
      previous=i;
      const end=offset+line.length;
      const next=end+(text.startsWith("\r\n",end)?2:1);
      if (context && i+1<lines.length && hits[index]?.offset!==next) {
        result.push({number:i+2,text:lines[i+1]});
        previous++;
      }
      if (index===hits.length) break;
    }
    offset+=line.length;
    offset+=text.startsWith("\r\n",offset)?2:1;
  }
  return result;
}

if (typeof module !== "undefined") module.exports = {matchesWorkspaceRule,reviewHitUnits,reviewLineExcerpts,reviewLineMatches,filterConversationRows,conversationSearchTargets,groupActivity,
  conversationTitlePrefixes,compactTabTitles,tabCaptionOptions,sidebarCaptions,chatSearchPreviews,titlePieces,conversationStatus,archiveBreadcrumbs};

function createConversationHierarchy(by,api,projectActions,actionsButton,onSnapshot,closeDrawer,openArchive,openMessageSearch,hasLocalDraft=()=>false) {
  const groups = by("sideGroups"), local = by("sideLocalHistory");
  const unreadFilter = by("sideUnreadFilter"), nextUnread = by("sideNextUnread");
  const hierarchy = by("sideHierarchy"), reviewFilter = by("reviewActivity");
  const projectHeadingSize=new ResizeObserver(entries=>{
    for (const {target,borderBoxSize} of entries)
      target.parentElement?.style.setProperty("--project-heading-height",borderBoxSize[0].blockSize+"px");
  });
  hierarchy.addEventListener("focusin",event=>{
    const row=event.target.closest(".side-session-row");
    if (!row || !event.target.matches(":focus-visible")) return;
    const heading=row.closest("[data-project]")?.querySelector(":scope > .side-group-heading");
    if (!heading) return;
    const gap=row.getBoundingClientRect().top-heading.getBoundingClientRect().bottom;
    // Focus can land on a row the browser still considers in view because
    // a sticky element covers it. Never realign on a free scroll.
    if (gap<0) hierarchy.scrollTop+=gap-5;
  });
  // A sticky heading is pushed upwards at the end of its own project.
  // Hide only the clipped portion of that transition, keeping controls tabbable.
  const stickyProjects=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const clipped=entry.rootBounds && entry.boundingClientRect.top<entry.rootBounds.top-.5;
      entry.target.toggleAttribute("data-leaving",!!clipped);
    }
  },{root:hierarchy,threshold:[0,.999]});
  let filter, temporaryRule;
  const scrollPositions = new Map();
  function setFilter(mode,override) {
    if (mode) projectActions.closeDetail();
    scrollPositions.set(filter,hierarchy.scrollTop);
    filter = mode;
    temporaryRule=override;
    if (mode!=="review" && tabKeys) {
      if (activityFilter.value==="tabs") activityFilter.value="all";
      tabKeys=undefined;
      activityFilter.querySelector('[value="tabs"]').hidden=true;
    }
    unreadFilter.setAttribute("aria-pressed",String(mode === "unread"));
    renderAttention(snapshot);
    onSnapshot();
    hierarchy.scrollTop = scrollPositions.get(filter) || 0;
  }
  unreadFilter.onclick = () => setFilter(filter === "unread" ? undefined : "unread");
  by("sideAllChatsFilter").onclick = () => { setFilter(); by("sideFilterToggle").focus(); };
  reviewFilter.onclick = () => {
    if (by("sideToggle").getAttribute("aria-expanded") === "false") by("sideToggle").click();
    by("sideConversations").click();
    if (!by("sideSearch").hidden) by("sideFilterToggle").click();
    setFilter("review");
    activityFilter.focus();
  };
  let workspaceKey, projectId = null, projects = [], snapshot = {active:[],projects:[]};
  const savedFilters = createWorkspaceFilters(by,()=>projects,setFilter,()=>filter,
    rule=>snapshot.unassigned ? matchingRows(rule) : undefined,openMessageSearch,search=>{
      const flags={...search.flags};
      if (["work","turn"].includes(search.match)) flags.titleWords=flags.messageWords=false;
      return api.searchConversations({workspaceKey,query:search.query,scope:search.scope,matchIn:search.match,...flags});
    });
  let visible = false, loading, dirty = true;
  let localStatuses = new Map();
  const states = new Map(), sections = new Map();
  const sectionGroups = by("sideSectionGroups");
  const recent = by("sideRecents");
  const compact = matchMedia("(max-height:680px)");
  const newSection=by("sideNewSection"), library=by("sideLibrary");
  // Reveal the current chat when it changes or the window shrinks. Status
  // refreshes, searches and deliberate scrolling keep their own positions.
  let lastCurrent, lastTop = 0;
  function revealCurrent(resized = false) {
    if (filter || hierarchy.hidden || !by("projectContents").hidden) return;
    const row = hierarchy.querySelector(":is(#sideGroups,#sidePins,#sideSectionGroups) .side-session-list button[aria-current]");
    if (!row) return;
    const key = row.dataset.sessionId || row.parentElement.dataset.key;
    if (key === lastCurrent && (!resized || hierarchy.scrollTop !== lastTop)) return;
    if (!row.offsetHeight || !hierarchy.clientHeight) return;
    lastCurrent = key;
    const area = hierarchy.getBoundingClientRect(), box = row.getBoundingClientRect();
    const margin = compact.matches ? Math.min(70,(area.height - box.height)/2) : 0;
    if (box.top < area.top + margin || box.bottom > area.bottom - margin)
      hierarchy.scrollTop += box.top - area.top - (area.height - box.height)/2;
    lastTop = hierarchy.scrollTop;
  }
  new ResizeObserver(() => revealCurrent(true)).observe(by("workspaceSidebar"));
  for (const section of [by("sidePins"),library,recent,by("workspaceFilters")]) {
    const key = "codefactory.sidebar.expanded."+section.id;
    const stored = localStorage.getItem(key);
    if (stored !== null) section.open = stored === "true";
    section.ontoggle = () => {
      if (section.id === "sidePins" && section.hasAttribute("data-empty")) return;
      localStorage.setItem(key,String(section.open));
      if (section === recent) onSnapshot();
    };
  }
  if (localStorage.getItem("codefactory.sidebar.expanded.sideLibrary")===null &&
    (recent.open || by("workspaceFilters").open)) library.open=true;
  // Independent keys let two windows create different empty sections concurrently.
  const sectionPrefix = "codefactory.sidebar.section.";
  const namedSections = new Set();
  function loadSectionNames() {
    namedSections.clear();
    for (let i=0;i<localStorage.length;i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(sectionPrefix)) namedSections.add(key.slice(sectionPrefix.length));
    }
  }
  loadSectionNames();
  window.addEventListener("storage",event => {
    if (event.storageArea !== localStorage || (event.key !== null && !event.key.startsWith(sectionPrefix))) return;
    loadSectionNames();
    onSnapshot();
  });
  function showSection(name) {
    projectActions.closeDetail();
    setFilter();
    const state=sections.get(name);
    if (!state) return;
    if (state.button.ariaExpanded!=="true") state.button.click();
    state.button.focus();
    state.button.scrollIntoView({block:"center"});
  }
  function createSection(name,fromChat=false) {
    if (!name || name.length > 100 || /[\p{Cc}]/u.test(name)) throw Error("Enter a section name of up to 100 characters.");
    if (!fromChat && destinations().sections.some(value=>value.trim().toLowerCase()===name.trim().toLowerCase())) throw Error("A section with that name already exists.");
    localStorage.setItem(sectionPrefix+name,"1");
    namedSections.add(name);
    onSnapshot();
  }
  let moveTimer;
  const filingHistory=[];
  async function moveSection(entries,section) {
    const moved=[];
    for (const {target,session} of entries) {
      try {
        await api.organizeConversation({...target,action:"moveSection",section});
        moved.push({target,session});
      } catch (error) {
        by("sideOrganizeStatus").textContent=error.message;
        break;
      }
    }
    if (!moved.length) return [];
    filingHistory.push({moved,section});
    if (filingHistory.length>10) filingHistory.shift();
    displayFiling();
    return moved;
  }
  function displayFiling(keepOpen=false) {
    const notice=by("filingNotice"), label=by("filingStatus"), undo=by("undoFiling");
    if (!filingHistory.length) {notice.hidden=true;return;}
    const {moved,section}=filingHistory.at(-1);
    const receipt=by("filingReceipt");
    receipt.hidden=moved.length<2;
    receipt.open=keepOpen && !receipt.hidden;
    const source=session=>session.section || activityLocation(session,true) || "No section";
    const destination=section || "No section";
    const first=moved[0].session, single=moved.length===1;
    const route=source(first)+" → "+destination;
    receipt.querySelector("ul").replaceChildren(...moved.map(entry=>{
      const row=document.createElement("li"), restore=document.createElement("button");
      const title=entry.session.title || "Untitled";
      restore.textContent="Restore";
      restore.className="side-small";
      restore.setAttribute("aria-label","Restore "+title+" to "+source(entry.session));
      restore.onclick=()=>reverse([entry]);
      row.append(title+" · From "+source(entry.session)+" ",restore);
      return row;
    }));
    clearTimeout(moveTimer);
    label.textContent=single ? (first.title || "Untitled")+" · "+route : moved.length+" chats → "+destination;
    undo.textContent="Undo move ("+moved.length+")";
    undo.setAttribute("aria-label",single ? "Undo move from "+source(first)+" to "+destination : undo.textContent);
    notice.hidden=false;
    if (receipt.hidden) moveTimer=setTimeout(()=>{if (!notice.matches(":focus-within")) notice.hidden=true;},15000);
    undo.onclick=()=>reverse([...moved]);
    async function reverse(chosen) {
      if (undo.disabled) return;
      clearTimeout(moveTimer);
      undo.disabled=true;
      try {
        await refresh();
        let changed=0, restored;
        for (const entry of chosen) {
          const {target,session}=entry;
          const latest=savedRows().find(row=>row.sessionId===target.sessionId && (target.workspaceKey ? row.currentWorkspace :
            row.folder===target.folder && row.treeId===target.treeId && (row.projectId ?? null)===target.projectId));
          if (!latest || (latest.section || "")!==section) changed++;
          else {
            await api.organizeConversation({...target,action:"moveSection",section:session.section || ""});
            restored ||= entry;
          }
          moved.splice(moved.indexOf(entry),1);
        }
        await refresh();
        if (changed) by("sideOrganizeStatus").textContent="Left "+changed+" changed chats untouched.";
        if (!restored || moved.length) return;
        const {target,session}=restored;
        if (session.section) showSection(session.section);
        const row=[...hierarchy.querySelectorAll(".side-more-actions")].find(button=>{
          const item=button.chatAction?.target;
          return item?.sessionId===target.sessionId && (!target.folder || !item.folder || item.folder===target.folder);
        })?.closest("li")?.firstElementChild;
        row?.focus();
      } catch (error) { by("sideOrganizeStatus").textContent=error.message; }
      finally {
        if (!moved.length && filingHistory.at(-1)?.moved===moved) filingHistory.pop();
        undo.disabled=false;
        displayFiling(!!moved.length);
      }
    }
  }
  document.addEventListener("open-chat-organization",event=>{
    if (by("sideToggle").getAttribute("aria-expanded")==="false") by("sideToggle").click();
    by("sideConversations").click();
    if (!by("sideSearch").hidden) by("sideFilterToggle").click();
    setFilter();
    if (event.detail==="filters") {
      by("sideLibrary").open=by("workspaceFilters").open=true;
      by("workspaceFilters").querySelector("summary").focus();
      return;
    }
    const picker=by("chooseFilingSection");
    by("filingDestinations").replaceChildren(...[...destinations().sections,null].map(name=>{
      const button=document.createElement("button");
      button.textContent=name || "New section…";
      button.onclick=()=>{
        picker.close();
        if (name) chooseSectionChats(name);
        else newSection.click();
      };
      return button;
    }));
    picker.showModal();
  });
  const stagedSections=new Map();
  function chooseSectionChats(section) {
    const dialog=by("sectionChats"), list=by("sectionCandidates"), query=by("sectionChatSearch");
    const selected=by("sectionSelected");
    const manage=by("manageSectionMembers"), all=by("selectSectionMatches"), clear=by("clearSectionMatches");
    let reviewing=false, removing=false, matching=[], picks=new Set();
    const views=[{picks,query:""},{picks:new Set(),query:""}];
    const filter=by("sectionStatus"), hidden=by("clearHiddenSection"), hiddenReview=by("reviewHiddenSection");
    let hiddenRows, originalMatches;
    const draftOnly=by("sectionDraftsOnly"), receipt=by("sectionReceipt");
    const hasDraft=row=>row.hasDraft || row.firstDraft || row.draftTab || hasLocalDraft(row.sessionId);
    draftOnly.checked=false;
    draftOnly.onchange=()=>query.oninput();
    receipt.hidden=true;
    dialog.oncancel=event=>{
      if (reviewing) {
        event.preventDefault();
        selected.click();
      } else if (picks.size) {
        stagedSections.set(section,{query:query.value,outcome:filter.value,removing,scope:scope.value,
          destination:destination.value,operation:operation.value,drafts:draftOnly.checked,continue:continueChecked.checked,
          keys:new Set([...picks].map(activityKey))});
      }
    };
    hiddenReview.onclick=()=>{
      hiddenRows=new Set([...picks].filter(row=>!matching.includes(row)));
      selected.click();
    };
    filter.value="";
    let cleared;
    filter.onchange=()=>query.oninput();
    hidden.onclick=()=>{
      if (cleared) {
        for (const row of cleared) picks.add(row);
        cleared=undefined;
      } else {
        const shown=new Set(matching);
        cleared=[...picks].filter(row=>!shown.has(row));
        for (const row of cleared) picks.delete(row);
      }
      query.oninput();
    };
    const scope=by("sectionScope"), destination=by("moveMembersTo"), operation=by("sectionOperation");
    const more=by("continueFiling"), continueChecked=more.querySelector("input");
    scope.value="visible";
    continueChecked.checked=true;
    scope.onchange=operation.onchange=destination.onchange=()=>update();
    destination.replaceChildren(...destinations().sections.filter(name=>name!==section).map(name=>new Option(name,name)));
    operation.options[0].disabled=!destination.value;
    operation.value=destination.value ? "move" : "remove";
    manage.hidden=!savedRows().some(row=>row.section===section);
    manage.onclick=()=>{
      views[Number(removing)].query=query.value;
      views[Number(removing)].filter=filter.value;
      cleared=undefined;
      removing=!removing;
      hiddenRows=undefined;
      reviewing=false;
      const view=views[Number(removing)];
      query.value=view.query;
      filter.value=view.filter || "";
      picks=view.picks;
      query.hidden=false;
      query.oninput();
    };
    all.onclick=()=>{for (const row of matching) picks.add(row);query.oninput();};
    clear.onclick=()=>{for (const row of matching) picks.delete(row);query.oninput();};
    selected.onclick=()=>{
      reviewing=!reviewing;
      originalMatches=reviewing ? new Set(matching) : undefined;
      if (!reviewing) hiddenRows=undefined;
      query.hidden=reviewing;
      query.oninput();
      if (!reviewing) query.focus();
    };
    query.hidden=false;
    const submit=by("fileSelected"), candidates=savedRows();
    const resumed=by("sectionResumed"), reveal=by("showSectionPicks");
    const finish=submit.closest("form").firstElementChild;
    resumed.hidden=true;
    resumed.querySelector("button").onclick=()=>chooseSectionChats(section);
    reveal.onclick=()=>selected.click();
    let filed=candidates.filter(row=>row.section===section).length;
    by("sectionChatsTitle").textContent="Add chats to "+section;
    query.value="";
    function update() {
      const other=removing ? 0 : [...picks].filter(row=>row.section).length;
      const matches=reviewing && originalMatches ? [...originalMatches] : matching;
      const count=matches.filter(row=>picks.has(row)).length;
      manage.textContent=removing ? "Add chats" : "Manage members";
      by("sectionChatsTitle").textContent=(removing ? "Manage members · " : "Add chats to ")+section;
      all.hidden=clear.hidden=reviewing;
      all.textContent="Select matching ("+(matching.length-count)+")";
      clear.textContent="Clear matching ("+count+")";
      all.disabled=count===matching.length;
      clear.disabled=!count;
      by("sectionSummary").textContent=filed+" already here · "+picks.size+" selected"+(other ? " · "+other+" moving from another section" : "");
      const outside=picks.size-count;
      if (outside && !reviewing) by("sectionSummary").append(" · "+count+" visible");
      hiddenReview.hidden=reviewing || !outside;
      hiddenReview.textContent="Review "+outside+" hidden";
      filter.hidden=by("sectionDraftFilter").hidden=reviewing;
      hidden.hidden=reviewing || !outside && !cleared;
      hidden.textContent=cleared ? "Undo clear ("+cleared.length+")" : "Clear hidden ("+outside+")";
      operation.hidden=!removing;
      destination.hidden=!removing || operation.value==="remove";
      scope.hidden=!!hiddenRows || !outside;
      scope.options[0].textContent=(reviewing ? "Original matches (" : "Visible only (")+count+")";
      scope.options[1].textContent="All selected ("+picks.size+")";
      const partial=outside>0 && scope.value==="visible";
      if (reviewing) for (const label of list.querySelectorAll("label")) {
        const excluded=partial && !originalMatches?.has(label.chat);
        label.toggleAttribute("data-excluded",excluded);
        label.querySelector(".section-excluded").hidden=!excluded;
      }
      more.hidden=!partial;
      const chosen=partial ? count : picks.size;
      const to=removing ? operation.value==="remove" ? "" : destination.value : section;
      submit.textContent=to ? "Move "+chosen+" to "+to : "Remove "+chosen+" from "+section;
      submit.disabled=!chosen;
      submit.onclick=()=>file(partial ? matches.filter(row=>picks.has(row)) : [...picks],to,partial && continueChecked.checked);
      selected.textContent=reviewing ? "Back to search" : "Selected ("+picks.size+")";
      selected.disabled=!reviewing && !picks.size;
      reveal.hidden=!!chosen || !picks.size || reviewing;
      if (!reveal.hidden) by("sectionSummary").append(" · This filter excludes every selection.");
      if (hiddenRows) {
        by("sectionChatsTitle").textContent=outside+" hidden selections · "+section;
        by("sectionSummary").textContent=picks.size+" selected · "+count+" outside this view · "+chosen+" in the pending "+(to ? "move" : "removal");
        selected.textContent="Back to pending "+(to ? "move" : "removal");
        submit.disabled=true;
      }
      by("sectionRemaining").hidden=receipt.hidden;
      finish.textContent=receipt.hidden ? "Cancel" : "Finish without "+(to ? "moving " : "removing ")+picks.size+" more";
    }
    query.oninput=()=>{
      list.replaceChildren();
      matching=[];
      for (const row of candidates) {
        if (removing && row.section!==section) continue;
        if (!reviewing && (filter.value && row.outcome!==filter.value || draftOnly.checked && !hasDraft(row))) continue;
        const name=row.title || "Untitled conversation", location=[activityLocation(row,true),row.section].filter(Boolean).join(" · ");
        if (reviewing ? !(hiddenRows || picks).has(row) : !(name+" "+location).toLowerCase().includes(query.value.toLowerCase().trim())) continue;
        const label=document.createElement("label"), input=document.createElement("input"), caption=document.createElement("span");
        const detail=document.createElement("small");
        input.type="checkbox";
        input.disabled=!removing && row.section===section;
        if (!input.disabled) matching.push(row);
        input.checked=input.disabled || picks.has(row);
        input.onchange=()=>{if (input.checked) picks.add(row);else picks.delete(row);update();};
        detail.textContent=removing ? activityLocation(row,true)+" · Project unchanged" : reviewing ? [activityLocation(row,true),row.section || "No section"].filter(Boolean).join(" · ")+" → "+section : location;
        const outcome=row.outcome==="complete" ? "Completed" : reviewLabels[row.outcome];
        if (outcome) detail.prepend(outcome+" · ");
        if (hasDraft(row)) detail.prepend("Unsent draft · ");
        label.chat=row;
        const excluded=document.createElement("small");
        excluded.className="section-excluded";
        excluded.textContent="Outside this move";
        excluded.hidden=true;
        const needle=query.value.trim(), metadata=detail.textContent;
        detail.replaceChildren();
        appendSearchHighlights(detail,metadata,needle);
        appendSearchHighlights(caption,name,needle);
        caption.append(detail,excluded);
        label.append(input,caption);
        list.append(label);
      }
      if (!list.childElementCount) list.textContent="No matching chats.";
      update();
    };
    async function file(chosen,to,keepGoing) {
      submit.disabled=true;
      const live=savedRows();
      const eligible=chosen.filter(row=>live.some(other=>activityKey(row)===activityKey(other) && row.section===other.section));
      if (eligible.length!==chosen.length || to && !destinations().sections.includes(to)) {
        by("sectionSummary").textContent="Membership changed. Reopen this section to refresh your choices.";
        return;
      }
      const selection=eligible.map(session=>({session,target:{projectId:session.projectId ?? null,folder:session.folder,treeId:session.treeId,sessionId:session.sessionId}}));
      const moved=await moveSection(selection,to);
      await refresh();
      resumed.hidden=true;
      if (keepGoing && dialog.open) {
        for (const {session} of moved) {
          picks.delete(session);
          const index=candidates.indexOf(session);
          if (index>=0) candidates.splice(index,1);
        }
        filed+=moved.length*(removing ? -1 : 1);
        cleared=undefined;
        query.value=filter.value="";
        reviewing=query.hidden=true;
        originalMatches=undefined;
        const entries=[...moved], undo=receipt.querySelector("button");
        receipt.hidden=!entries.length;
        receipt.querySelector("span").textContent=by("filingStatus").textContent;
        undo.onclick=async()=>{
          if (filingHistory.at(-1)?.moved!==moved || undo.disabled) return;
          undo.disabled=true;
          try {
            await by("undoFiling").onclick();
            const rows=savedRows();
            for (const {session} of entries) {
              const restored=rows.find(row=>activityKey(row)===activityKey(session));
              if (!restored || restored.section!==session.section) continue;
              candidates.push(restored);
              picks.add(restored);
            }
            filed=rows.filter(row=>row.section===section).length;
            receipt.hidden=true;
            query.oninput();
            selected.focus();
          } finally {undo.disabled=false;}
        };
        query.oninput();
        selected.focus();
        return;
      }
      dialog.close();
      showSection(to || section);
    }
    const prior=stagedSections.get(section);
    if (prior) {
      stagedSections.delete(section);
      if (prior.removing && !manage.hidden) manage.click();
      query.value=prior.query;
      draftOnly.checked=prior.drafts;
      filter.value=prior.outcome;
      if ([...destination.options].some(o=>o.value===prior.destination)) destination.value=prior.destination;
      if (destination.value) operation.value=prior.operation;
      scope.value=prior.scope;
      continueChecked.checked=prior.continue;
      for (const row of candidates)
        if (prior.keys.has(activityKey(row)) && (row.section===section)===removing) picks.add(row);
      resumed.hidden=!picks.size;
      const target=removing && operation.value==="move" ? destination.value : section;
      resumed.querySelector("span").textContent="Resumed selection · "+target+" · "+picks.size+" selected";
    }
    query.oninput();
    dialog.showModal();
  }
  const attentionList = by("sideAttentionRows");
  const activityFilter = by("sideAttentionFilter"), nextDecision = by("sideNextDecision");
  const reviewNext = by("sideReviewNext");
  const activityLabels = Array.from(activityFilter.options,option=>option.textContent);
  const notice=by("reviewNotice"), undo=by("undoReview");
  const noticeAnchor=notice.nextElementSibling, previewDialog=by("reviewPreviewDialog");
  function placeNotice() {
    clearTimeout(reviewTimer);
    if (previewDialog.open) {
      previewDialog.querySelector(".review-preview-actions").before(notice);
    } else {
      noticeAnchor.before(notice);
      if (!notice.hidden) reviewTimer=setTimeout(()=>{
        if (document.activeElement===undo) undo.onblur=dismissReview;
        else dismissReview();
      },12000);
    }
  }
  previewDialog.addEventListener("close",placeNotice);
  let reviewTimer, lastReview;
  const reviewHistory=[];
  function dismissReview() {
    clearTimeout(reviewTimer);
    undo.onblur=null;
    notice.hidden=true;
    lastReview=undefined;
  }
  function showUndo(target,title,remember=true) {
    if (remember) {
      if (skipKey(reviewHistory.at(-1)?.target || {})!==skipKey(target)) reviewHistory.push({target,title});
      if (reviewHistory.length>12) reviewHistory.shift();
    }
    dismissReview();
    lastReview=target;
    undo.hidden=false;
    by("returnReviewedChat").hidden=true;
    const label=by("reviewNoticeText");
    label.textContent=label.title="Reviewed · "+(title || "Untitled conversation");
    notice.hidden=false;
    placeNotice();
  }
  async function setReviewed(target,title,reviewed) {
    await api.organizeConversation({...target,action:reviewed ? "reviewed" : "returnToReview"});
    if (reviewed) {deferReview(target,false);showUndo(target,title);}
    else dismissReview();
    await refresh();
  }
  function resumeReview({selection,target,title,matchingTabs,skipped,reviewScope}) {
    if (skipped) skippedReviews=readSkipped();
    if (reviewScope) {
      setFilter("pending-group",reviewScope);
      if (target) showUndo(target,title);
      return;
    }
    if (selection==="tabs") {
      tabKeys=new Set(matchingTabs);
      activityFilter.querySelector('[value="tabs"]').hidden=false;
    }
    activityFilter.value=selection;
    if (filter!=="review") reviewFilter.click();
    else activityFilter.onchange();
    if (target) showUndo(target,title);
  }
  undo.onclick=async()=>{
    const target=lastReview;
    if (!target) return;
    dismissReview();
    const request=previewRequest;
    const position=reviewHistory.findLastIndex(entry=>skipKey(entry.target)===skipKey(target));
    if (position>=0) reviewHistory.splice(position,1);
    try {
      const label=by("reviewNoticeText");
      const title=label.textContent.replace(/^Reviewed · /,"");
      await setReviewed(target,undefined,false);
      if (!previewDialog.open && !lastReview) {
        const back=by("returnReviewedChat");
        undo.hidden=true;
        label.textContent="Restored · "+title;
        notice.hidden=back.hidden=false;
        back.onclick=()=>{
          dismissReview();
          void openActivity(target,false,{selection:activityFilter.value,skipped:[...skippedReviews],matchingTabs:tabKeys && [...tabKeys],
            reviewScope:temporaryRule?.reviewGroup ? temporaryRule : undefined});
        };
        placeNotice();
      }
      if (previewDialog.open && previewRequest===request) {
        const restored=previewRows.find(row=>activityKey(row)===activityKey(target));
        if (restored) {
          await previewResult(restored);
          if (previewDialog.open) by("reviewPreviewBody").focus();
        }
      }
    } catch (error) {
      if (previewDialog.open) by("reviewPreviewPosition").textContent=error.message;
      else by("sideOrganizeStatus").textContent=error.message;
    } finally {
      const earlier=reviewHistory.at(-1);
      if (earlier && !lastReview) {
        const back=by("returnReviewedChat"), canReturn=!back.hidden && !notice.hidden;
        showUndo(earlier.target,earlier.title,false);
        if (canReturn) back.hidden=false;
      }
    }
  };
  activityFilter.onchange = () => {
    renderAttention(snapshot);
    onSnapshot();
    hierarchy.scrollTop = queue.scrollTop = 0;
  };
  for (const [id,selection] of [["reviewRemaining","all"],["reviewCommands","commands"]]) {
    by(id).onclick=()=>{
      activityFilter.value=selection;
      activityFilter.onchange();
      activityFilter.focus();
    };
  }
  function searchQueue() {
    if (!filter) return;
    const rule = temporaryRule || savedFilters.get(filter);
    if (rule) return {label:rule.name,targets:matchingRows(rule).filter(row=>row.sessionId && !row.archived).map(reviewTarget)};
    const label = filter === "unread" ? "Unread" :
      activityFilter.value === "all" ? "Review" : "Review · "+activityLabels[activityFilter.selectedIndex];
    return {label,targets:conversationSearchTargets(savedRows(),snapshot.active,filter,activityFilter.value,row=>matchesActivity(row,activityFilter.value))};
  }
  let attentionSignature;
  const archive = by("sideArchive"), archiveRows = by("sideArchiveRows");
  archive.addEventListener("toggle",()=>{
    archive.style.paddingBlockEnd="";
    const first=archiveRows.firstElementChild;
    if (!archive.open || !first) return;
    const scroller=by("sideHierarchy"), heading=by("workspaceProjectTools");
    const bounds=scroller.getBoundingClientRect();
    const bottom=first.getBoundingClientRect().bottom;
    if (bottom>bounds.bottom) scroller.scrollTop+=Math.ceil(bottom-bounds.bottom);
    // Snap only this automatic reveal. Manual scrolling stays unrestricted.
    const tools=heading.getBoundingClientRect();
    if (tools.top<bounds.top && tools.bottom>bounds.top) {
      const shift=Math.ceil(tools.bottom-bounds.top);
      archive.style.paddingBlockEnd=shift+"px";
      scroller.scrollTop+=shift;
    }
  });
  let archiveSignature;
  function renderArchive(rows = []) {
    archive.hidden = !rows.length;
    const signature = JSON.stringify(rows);
    if (signature === archiveSignature) return;
    archiveSignature = signature;
    const folders=archiveBreadcrumbs(rows);
    archiveRows.replaceChildren(...rows.map(row => {
      const {projectId,folder,treeId,sessionId} = row;
      const title = row.title || "Untitled conversation";
      const item = document.createElement("li"), name = document.createElement("button");
      const location = document.createElement("small"), restore = document.createElement("button");
      name.type = "button";
      name.className = "side-archive-preview";
      name.textContent = title;
      name.title = "Preview this archived chat without restoring it";
      name.setAttribute("aria-label","Preview archived chat "+title);
      name.onclick = () => openArchive({...row,matches:[]});
      const path=[row.projectName,folder,row.treeLabel].filter(Boolean).join(" · ");
      location.textContent = [row.projectName,folders.get(folder),row.treeLabel].filter(Boolean).join(" · ");
      location.title=path;
      name.setAttribute("aria-description",path);
      restore.type = "button";
      restore.textContent = "Restore";
      restore.setAttribute("aria-label","Restore "+title);
      restore.setAttribute("aria-description",path);
      restore.onclick = async () => {
        restore.disabled = true;
        try {
          await api.organizeConversation({action:"restore",projectId,folder,treeId,sessionId});
          await refresh();
          by("sideOrganizeStatus").textContent = "Restored "+title+".";
        } catch (error) {
          restore.disabled = false;
          by("sideOrganizeStatus").textContent = error.message;
        }
      };
      item.append(sidebarGlyph("icon-archive"),name,location,restore);
      return item;
    }));
  }
  async function openActivity({windowId,projectId,folder,treeId,sessionId},openInTab=false,reviewAdvance,reviewFocus) {
    try {
      if (windowId && !reviewFocus) await api.focusSidebarConversation(windowId);
      else api.postMessage({type:projectId ? "openProject" : "openSidebarConversation",id:projectId,folder,treeId,sessionId,
        openInTab,...(reviewFocus && {focusIndex:reviewFocus.messageIndex,searchContext:{reviewFocus}}),
        focusUnread:filter === "unread" || (temporaryRule || savedFilters.get(filter))?.status === "unread",reviewAdvance});
      if (!openInTab) closeDrawer();
    } catch (error) { by("sideHierarchyStatus").textContent = error.message; }
  }
  function activityLocation(row,compact=false) {
    const project=projects.find(item=>item.id===row.projectId);
    const name=project?.name || row.projectName, folder=row.folder?.split(/[\\/]/).filter(Boolean).at(-1);
    const showFolder=!compact || (folder!==name && project?.folders?.length!==1);
    return [name,showFolder && folder,row.treeLabel].filter(Boolean).join(" / ");
  }
  function activityKey({projectId,folder,treeId,sessionId,windowId}) {
    return JSON.stringify([projectId,folder,treeId,sessionId,windowId]);
  }
  function reviewTarget({projectId,folder,treeId,sessionId,updatedAt}) {
    return {projectId,folder,treeId,sessionId,updatedAt};
  }
  let previewRequest=0, previewRows=[];
  const fileViews=new Map();
  // Store positions only for this result revision. Output stays in the saved journal.
  function reviewPattern(value,whole,sensitive=false,numbers=false) {
    if (!value) return null;
    const term=conversationLiteralSource(value,numbers), boundary="[\\p{L}\\p{M}\\p{N}_]";
    return new RegExp(whole ? "(?<!"+boundary+")"+term+"(?!"+boundary+")" : term,sensitive ? "gu" : "giu");
  }
  const logViews=new Map();
  function unopenedFailures(key,count,open,failures,at) {
    const button=by("reviewUnopened"), seen=logViews.get(key)?.seen;
    const remaining=count-(seen?.size || 0);
    by("reviewUnopenedPrompt").hidden=true;
    const progress=by("reviewOpened"), checklist=by("reviewChecklist");
    progress.hidden=false;
    progress.textContent=(seen?.size || 0)+" of "+count+" opened";
    checklist.replaceChildren();
    if (!failures) progress.onclick=()=>{
      by("reviewPreviewEvidence").open=true;
    };
    else {
      progress.onclick=null;
      for (const [i,entry] of failures.entries()) {
        const jump=document.createElement("button");
        jump.type="button";
        jump.textContent=(seen.has(i) ? "Opened" : "Unopened")+" · "+(i+1)+" · "+entry.command;
        if (at===i) jump.setAttribute("aria-current","true");
        jump.onclick=()=>{
          checklist.hidePopover();
          const picker=by("reviewCommandPicker");
          picker.value=String(i);
          picker.onchange();
          by("reviewPreviewEvidence").open=true;
          picker.focus();
        };
        checklist.append(jump);
      }
    }
    const here=failures && !seen.has(at), next=failures?.find((_,i)=>!seen.has(i));
    button.hidden=remaining<=0;
    button.textContent=here ? "Mark this opened" : "Next unopened ("+remaining+")"+(next ? " · "+next.command : "");
    button.title=button.textContent;
    button.onclick=open;
  }
  function outputControls(output,failures,key) {
    const field=by("reviewLogQuery"), count=by("reviewLogCount"), copy=by("reviewLogCopy");
    const back=by("reviewLogPrev"), next=by("reviewLogNext"), picker=by("reviewCommandPicker"), scope=by("reviewLogScope");
    const body=by("reviewPreviewBody"), other=by("reviewLogOther");
    const whole=by("reviewLogWord"), restore=by("reviewRestoreQuery"), commands=by("reviewCommandMatches");
    const returnHit=by("reviewReturnHit"), only=by("reviewOnlyHits"), context=by("reviewWithContext");
    only.parentElement.hidden=context.parentElement.hidden=true;
    only.checked=context.checked=false;
    only.onchange=context.onchange=null;
    const words=by("reviewLogWords"), jump=by("reviewNextCommand"), copyHits=by("reviewCopyHits");
    const numbered=by("reviewNumbered"), sensitive=by("reviewLogCase"), displayed=by("reviewDisplayed");
    const nameBack=by("reviewNameBack"), options=by("reviewLogOptions");
    const menu=by("reviewCopyMenu"), copied=by("reviewCopied"), alternative=by("reviewAlternative");
    const copyCommand=by("reviewCommandCopyHits"), outcome=by("reviewOutcome");
    copyCommand.hidden=outcome.hidden=true;
    const label=by("reviewActiveSource") || document.createElement("span");
    label.id="reviewActiveSource";
    label.hidden=true;
    count.after(label);
    function closeMenu() {
      if (menu.matches(":popover-open")) menu.hidePopover();
      copied.textContent="";
    }
    function copiedOutput(message) {
      closeMenu();
      copied.textContent=message;
      requestAnimationFrame(keepVisible);
    }
    output.reviewObserver?.disconnect();
    let following=false;
    const keepVisible=()=>{
      if (!following) return;
      const hit=output.querySelector('[aria-current=true]');
      if (!hit) return;
      const inner=output.getBoundingClientRect(), mark=hit.getBoundingClientRect();
      if (mark.bottom>inner.bottom-6) output.scrollTop+=mark.bottom-inner.bottom+8;
      else if (mark.top<inner.top+6) output.scrollTop-=inner.top-mark.top+8;
      const bounds=body.getBoundingClientRect(), box=hit.getBoundingClientRect();
      const top=Math.max(bounds.top,field.closest(".review-search").getBoundingClientRect().bottom);
      if (box.bottom>bounds.bottom) body.scrollTop+=box.bottom-bounds.bottom+5;
      else if (box.top<top) body.scrollTop-=top-box.top+5;
    };
    output.reviewObserver=new ResizeObserver(keepVisible);
    output.reviewObserver.observe(body);
    output.reviewObserver.observe(output);
    output.reviewObserver.observe(copied);
    // A resize can also scroll. Stop following only on user input.
    body.onwheel=body.ontouchmove=()=>{following=false;};
    output.reviewObserver.observe(field.closest(".review-search"));
    closeMenu();
    alternative.hidden=true;
    options.setAttribute("aria-expanded","false");
    options.onclick=null;
    const trim=by("reviewTrimQuery");
    trim.hidden=nameBack.hidden=displayed.hidden=true;
    sensitive.checked=false;
    sensitive.onchange=null;
    const retry=by("reviewRetry"), exact=by("reviewExact");
    let literal;
    numbered.parentElement.hidden=retry.hidden=exact.hidden=true;
    numbered.checked=false;
    output.locationForReview=null;
    returnHit.hidden=restore.hidden=commands.hidden=other.hidden=jump.hidden=copyHits.hidden=by("reviewUnopened").hidden=true;
    words.checked=false;
    words.onchange=jump.onclick=copyHits.onclick=null;
    whole.checked=false;
    whole.onchange=restore.onclick=null;
    commands.replaceChildren();
    body.onscroll=output.onscroll=null;
    output.replaceChildren();
    field.value=count.textContent="";
    copy.textContent="Copy this command’s output";
    picker.replaceChildren(...failures.map((entry,i)=>new Option((i+1)+" · "+entry.command+" · "+entry.reason,String(i))));
    picker.hidden=scope.hidden=failures.length<2;
    field.disabled=copy.disabled=back.disabled=next.disabled=true;
    if (!failures.length) {
      field.oninput=field.onkeydown=back.onclick=next.onclick=copy.onclick=scope.onchange=picker.onchange=null;
      return;
    }
    field.disabled=copy.disabled=false;
    const saved=logViews.get(key) || {at:0,scope:"one",views:new Map(),seen:new Set()};
    options.setAttribute("aria-expanded",String(!!saved.options));
    options.onclick=()=>{
      saved.options=!saved.options;
      options.setAttribute("aria-expanded",String(saved.options));
    };
    logViews.set(key,saved);
    if (logViews.size>20) logViews.delete(logViews.keys().next().value);
    scope.value=saved.scope;
    let at=saved.at, offsets=[], total=0, state, patterns=[], found=[], lineCount=0;
    if (!saved.views.size) saved.seen.add(at);
    output.locationForReview=()=>{
      const entry=failures[at], hit=found[at]?.hits[state.index-offsets[at]];
      saved.seen.add(at);
      return {at,command:entry.command,line:hit?.line,offset:hit?.offset,messageIndex:entry.messageIndex,
        scope:scope.value,seen:[...saved.seen],state:{...state}};
    };
    let nameOrigin;
    function updateDisplayed() {
      const count=output.querySelectorAll(".review-line,.review-context").length;
      displayed.hidden=!count || !context.checked;
      displayed.textContent="Copy displayed lines · "+count;
      const send=displayed.onclick=async()=>{
        const lines=Array.from(output.querySelectorAll(':scope > :not(.review-gap[aria-expanded="true"])'),node=>node.classList.contains("review-gap") ? "… "+node.dataset.omitted+" …" :
          node.classList.contains("review-source") ? "\n"+node.textContent : numbered.checked ? node.textContent : node.textContent.replace(/^\d+ │ /,""));
        try {
          await api.copyText(lines.join("\n").trimStart());
          if (displayed.onclick===send) copiedOutput("Copied "+count+" displayed lines");
        } catch { if (displayed.onclick===send) displayed.textContent="Retry copy"; }
      };
    }
    const render=(reveal=true)=>{
      closeMenu();
      body.onscroll=output.onscroll=null;
      saved.at=at;
      unopenedFailures(key,failures.length,()=>{
        if (!saved.seen.has(at)) {
          saved.seen.add(at);
          render(false);
          (by("reviewUnopened").hidden ? by("reviewPreviewOpen") : by("reviewUnopened")).focus();
          return;
        }
        const first=failures.findIndex((_,i)=>!saved.seen.has(i));
        if (first<0) return;
        picker.value=String(first);
        picker.onchange();
        by("reviewPreviewEvidence").open=true;
        picker.focus();
      },failures,at);
      picker.value=String(at);
      const entry=failures[at], failure=by("reviewPreviewFailure");
      const lines=found[at]?.lines || [];
      label.hidden=!field.value;
      label.title=label.textContent="Command "+(at+1)+" · "+entry.command;
      copyCommand.hidden=!lines.length;
      copyCommand.textContent="Copy this command’s matches · "+lines.length+(lines.length===1 ? " line" : " lines");
      const send=copyCommand.onclick=async()=>{
        try {
          const values=numbered.checked ? reviewLineExcerpts(entry.output,found[at].hits,false)
            .map(line=>line.number+" │ "+line.text) : lines;
          await api.copyText(entry.command+" · "+entry.reason+"\n"+values.join("\n"));
          if (copyCommand.onclick===send) copiedOutput("Copied "+entry.command+" · "+lines.length+(lines.length===1 ? " line" : " lines"));
        } catch { if (copyCommand.onclick===send) copyCommand.textContent="Retry copy"; }
      };
      if (lineCount) {
        const i=lines.length ? at : found.findIndex(result=>result.hits.length);
        const first=found[i].hits[state.index-offsets[i]] || found[i].hits[0];
        const from=Math.max(0,first.start-first.offset-20), sample=first.line.slice(from,from+64);
        const number=failures[i].output.slice(0,first.offset).split(/\r\n|\n|\r/).length;
        by("reviewNumberExample").textContent=failures[i].command+" · line "+number+" │ "+(from?"…":"")+sample+(from+64<first.line.length?"…":"");
      }
      failure.querySelector("span").textContent=entry.reason;
      const code=failure.querySelector("code");
      code.replaceChildren();
      appendSearchHighlights(code,entry.command,patterns.length ? new RegExp(patterns.map(p=>p.source).join("|"),patterns[0].flags) : "");
      by("reviewFailureLabel").textContent=failures.length===1 ? "Failed command" : "Failure "+(at+1)+" of "+failures.length;
      copy.textContent="Copy full output · "+entry.command.slice(0,40)+(entry.command.length>40 ? "…" : "");
      copy.title="Copy full output of "+entry.command;
      output.replaceChildren();
      only.parentElement.hidden=!total;
      const condensed=only.checked && total && found[at].hits.length;
      context.parentElement.hidden=!condensed;
      let hit;
      if (condensed) {
        for (const [i,result] of found.entries()) {
          if (!result.hits.length || scope.value!=="all" && i!==at) continue;
          const name=document.createElement("strong");
          name.className="review-source";
          name.textContent=failures[i].command;
          output.append(name);
          let previous=0;
          const source=failures[i].output;
          const excerpts=reviewLineExcerpts(source,result.hits,context.checked);
          if (context.checked) excerpts.push({number:source.split(/\r\n|\n|\r/).length+1,end:true});
          for (const line of excerpts) {
            if (context.checked && line.number>previous+1) {
              const start=previous, omitted=line.number-1-start;
              const expand=document.createElement("button");
              expand.type="button";
              expand.className="side-small";
              const gapKey=i+":"+start+":"+line.number;
              expand.classList.add("review-gap");
              expand.dataset.omitted="Lines "+(start+1)+"–"+(line.number-1);
              const rows=[];
              const toggle=open=>{
                expand.textContent=open ? "Fold lines "+(start+1)+"–"+(line.number-1) :
                  "Show "+omitted+(omitted===1 ? " hidden line" : " hidden lines")+(!start || line.end ? " · "+expand.dataset.omitted : "");
                expand.setAttribute("aria-expanded",String(open));
                if (open) {
                  state.gaps??=[];
                  if (!state.gaps.includes(gapKey)) state.gaps.push(gapKey);
                  const text=source.split(/\r\n|\n|\r/);
                  for (let j=start;j<line.number-1;j++) {
                    const el=document.createElement("span");
                    el.className="review-context";
                    el.textContent=(j+1)+" │ "+text[j];
                    rows.push(el);
                  }
                  expand.after(...rows);
                } else {
                  if (rows.length) state.gaps=state.gaps.filter(key=>key!==gapKey);
                  for (const row of rows.splice(0)) row.remove();
                }
              };
              expand.onclick=()=>{
                const top=hit?.getBoundingClientRect().top;
                toggle(!rows.length);
                if (hit && top!==undefined && hit.compareDocumentPosition(expand)&Node.DOCUMENT_POSITION_PRECEDING)
                  output.scrollTop+=hit.getBoundingClientRect().top-top;
                updateDisplayed();
              };
              output.append(expand);
              toggle(state.gaps?.includes(gapKey));
            }
            if (line.end) break;
            previous=line.number;
            const match=line.index!==undefined;
            const row=document.createElement(match ? "button" : "span");
            row.className=match ? "review-line" : "review-context";
            row.textContent=line.number+" │ ";
            appendSearchHighlights(row,line.text,match ? new RegExp(patterns.map(p=>p.source).join("|"),patterns[0].flags) : "");
            if (match) {
              row.type="button";
              row.title="Show line "+line.number+" in full output";
              row.onclick=()=>{
                only.checked=false;
                state.index=offsets[i]+line.index;
                move(0);
                field.focus({preventScroll:true});
              };
              if (i===at && result.hits[state.index-offsets[i]]?.offset===result.hits[line.index].offset) hit=row;
            }
            output.append(row);
          }
        }
      } else {
        let start=0;
        for (const hit of found[at].hits) {
          const mark=document.createElement("mark");
          const end=hit.start+(hit.length || field.value.length);
          mark.textContent=entry.output.slice(hit.start,end);
          output.append(entry.output.slice(start,hit.start),mark);
          start=end;
        }
        output.append(entry.output.slice(start));
        hit=output.querySelectorAll("mark")[state.index-offsets[at]];
      }
      if (hit) hit.setAttribute("aria-current","true");
      updateDisplayed();
      const names=commands.childElementCount;
      const summary=names ? names+(names===1 ? " command" : " commands")+" · "+lineCount+
        (lineCount===1 ? " output line" : " output lines") : "";
      const units=reviewHitUnits(total,lineCount);
      const metadata=names ? " · "+names+(names===1 ? " command match" : " command matches") : "";
      count.textContent=!field.value ? "" : total ? (state.index+1)+" of "+total+units+metadata :
        summary || "No matches";
      returnHit.hidden=!total || !!hit;
      if (!returnHit.hidden) {
        count.textContent="No hits here · Showing full output";
        returnHit.textContent="Return to hit "+(state.index+1)+" of "+total;
        returnHit.onclick=()=>{move(0);field.focus();};
      }
      back.disabled=next.disabled=total ? total<2 : names<2;
      following=!!(hit && reveal);
      if (following) {
        field.closest(".review-search").scrollIntoView({block:"start"});
        hit.scrollIntoView({block:"nearest"});
        requestAnimationFrame(keepVisible);
      }
      else {
        output.scrollTop=state.top;
        if (!reveal && state.outer!==undefined) body.scrollTop=state.outer;
      }
      // The reply and the command log scroll independently. Preserve both
      // offsets so a restored hit stays in the visible part of the dialog.
      const remember=()=>{
        if (output.clientHeight) {
          state.top=output.scrollTop;
          state.outer=body.scrollTop;
        }
      };
      body.onscroll=output.onscroll=remember;
      remember();
    };
    function search(resume=false,carry=false,exactNumbers=false,useAlternatives=false,mode) {
      const id=scope.value==="all" ? "all" : at;
      // Scope changes keep the same occurrence within this command, even
      // when earlier commands contribute hits to the new global position.
      const local=carry && state?.total && state.index>=offsets[at] &&
        state.index<(offsets[at+1] ?? total) ? state.index-offsets[at] : undefined;
      const previous=resume && saved.views.get(id);
      const replace=carry && previous && field.value &&
        (field.value!==previous.query || whole.checked!==previous.whole || words.checked!==previous.words || sensitive.checked!==!!previous.sensitive);
      const prior=!replace && previous;
      restore.hidden=!(replace && previous.query);
      if (!restore.hidden) {
        const mark=previous.total ? " · "+(previous.index+1)+" of "+previous.total : "";
        restore.textContent="Restore “"+previous.query+"”"+(previous.whole ? " · Whole word" : "")+mark;
        restore.onclick=()=>{
          saved.views.set(id,previous);
          search(true);
          field.focus();
        };
      }
      state=prior || {query:field.value,exactNumbers,whole:whole.checked,words:words.checked,sensitive:sensitive.checked,index:0,top:0};
      if (!prior) {
        state.useAlternatives=useAlternatives;
        state.mode=mode;
      }
      saved.views.set(id,state);
      field.value=state.query;
      total=0;
      whole.checked=state.whole;
      words.checked=state.words;
      sensitive.checked=!!state.sensitive;
      const parts=words.checked ? field.value.trim().split(/\s+/) : [field.value];
      const expressions=numbers=>parts.filter(Boolean).map(term=>reviewPattern(term,whole.checked,sensitive.checked,numbers));
      const alternatives=conversationAlternatives(field.value);
      const either=alternatives && new RegExp(alternatives.map(t=>reviewPattern(t,whole.checked,sensitive.checked,true).source).join("|"),sensitive.checked ? "gu" : "giu");
      patterns=state.useAlternatives && either ? [either] : expressions(state.exactNumbers);
      const exit=/^exit(?:\s+(?:code|status))?\s+(-?\d+)$/i.exec(field.value.trim());
      const status=exit && state.mode!=="literal";
      const allFailed=state.mode==="failed";
      const outcomeTerm=/^(?:failed|failures?|failed commands?)$/i.test(field.value.trim());
      outcome.hidden=!exit && !outcomeTerm;
      outcome.textContent=status || allFailed ? "Search literal output" : exit ? "Match exit status" : "Failed commands · "+failures.length;
      outcome.onclick=()=>{
        search(false,false,false,false,status || allFailed ? "literal" : exit ? "status" : "failed");
        field.focus({preventScroll:true});
      };
      found=failures.map(entry=>{
        if (status || allFailed) return {hits:[],lines:[]};
        const result=reviewLineMatches(entry.output,patterns,words.checked);
        if (state.useAlternatives && either) {
          const lengths=Array.from(entry.output.matchAll(either),match=>match[0].length);
          result.hits.forEach((hit,i)=>hit.length=lengths[i]);
        }
        return result;
      });
      const matching=[];
      lineCount=0;
      const reasons=[];
      offsets=found.map(({hits,lines},i)=>{
        const offset=total;
        const metadata=allFailed || (status ? Number(/^Exit (-?\d+)$/i.exec(failures[i].reason)?.[1])===Number(exit[1]) :
          state.mode!=="literal" && patterns.length && patterns.every(pattern=>failures[i].command.search(pattern)>=0 || failures[i].reason.search(pattern)>=0));
        // The journal serializes executable names with spaces as JSON strings.
        const program=failures[i].command.match(/^(?:"(?:\\.|[^"\\])*"|\S+)/)?.[0] || "";
        const args=failures[i].command.slice(program.length).trimStart();
        const reason=!metadata ? "" : allFailed ? "Failed" : status ? "Exit match" : patterns.every(pattern=>program.search(pattern)>=0) ? "Name match" :
          patterns.every(pattern=>args.search(pattern)>=0) ? "Argument match" :
          patterns.every(pattern=>failures[i].reason.search(pattern)>=0) ? "Exit match" : "Command match";
        reasons.push(reason);
        const foundIn=reason ? reason+" · "+lines.length+(lines.length===1 ? " output line" : " output lines") : hits.length+(hits.length===1 ? " hit" : " hits");
        picker.options[i].textContent=(i+1)+" · "+(patterns.length ? foundIn+" · " : "")+
          failures[i].command+" · "+failures[i].reason;
        if (id==="all" || id===i) {
          total+=hits.length;
          lineCount+=lines.length;
          if (hits.length) matching.push(i);
        }
        return offset;
      });
      trim.hidden=true;
      const clean=field.value.trimEnd();
      if (clean && clean!==field.value && !words.checked) {
        const pattern=reviewPattern(clean,whole.checked,sensitive.checked);
        const count=failures.reduce((n,entry,i)=>n+(id==="all" || id===i ?
          reviewLineMatches(entry.output,[pattern],false).hits.length : 0),0);
        trim.hidden=false;
        trim.textContent="Trailing space · Trim ("+count+(count===1 ? " match)" : " matches)");
        trim.onclick=()=>{field.value=clean;search();field.focus();};
      }
      const quoted=/^"([^"]+)"$/.exec(field.value.trim());
      retry.hidden=!literal && (!quoted || !!total);
      retry.textContent=literal ? "Use literal "+literal : "Find phrase “"+(quoted?.[1] || "")+"”";
      retry.onclick=()=>{
        if (literal) {field.value=literal;literal=undefined;}
        else if (quoted) {literal=field.value;field.value=quoted[1];}
        search();
        field.focus();
      };
      alternative.hidden=true;
      if (state.useAlternatives || !total && !words.checked && !quoted && /\s/.test(clean.trim())) {
        const tests=either ? [either] : clean.trim().split(/\s+/).map(term=>reviewPattern(term,whole.checked,sensitive.checked,true));
        const count=failures.reduce((n,entry,i)=>n+(id==="all" || id===i ?
          reviewLineMatches(entry.output,tests,!either).lines.length : 0),0);
        alternative.hidden=!state.useAlternatives && !count;
        alternative.textContent=state.useAlternatives ? "Use literal text" : (either ? "Either "+alternatives.join(" or ") : "All words on one line")+" · "+count;
        alternative.onclick=()=>{
          if (!either) words.checked=true;
          search(false,false,!either,!!either && !state.useAlternatives);
          field.focus();
        };
      }
      exact.hidden=true;
      if (!state.useAlternatives && (state.exactNumbers || total && !whole.checked && /\d/.test(field.value))) {
        const alternative=expressions(!state.exactNumbers);
        const count=failures.reduce((n,entry,i)=>n+(id==="all" || id===i ?
          reviewLineMatches(entry.output,alternative,words.checked).hits.length : 0),0);
        exact.hidden=!state.exactNumbers && count===total;
        exact.textContent=(state.exactNumbers ? "Include partial numbers" : "Exact numbers")+" · "+count;
        exact.onclick=()=>{search(false,false,!state.exactNumbers);field.focus();};
      }
      jump.hidden=matching.length<2;
      jump.onclick=()=>{
        at=matching.find(i=>i>at) ?? matching[0];
        state.index=offsets[at];
        move(0);
      };
      copyHits.hidden=!lineCount;
      copyHits.textContent="Copy matching lines · "+lineCount+(lineCount===1?" line":" lines")+" · "+
        matching.length+(matching.length===1?" command":" commands");
      numbered.parentElement.hidden=!lineCount;
      const send=copyHits.onclick=async()=>{
        try {
          await api.copyText(matching.map(i=>{
            const lines=numbered.checked ? reviewLineExcerpts(failures[i].output,found[i].hits,false)
              .map(line=>line.number+" │ "+line.text) : found[i].lines;
            return failures[i].command+" · "+failures[i].reason+"\n"+lines.join("\n");
          }).join("\n\n"));
          if (copyHits.onclick===send) copiedOutput("Copied "+lineCount+(lineCount===1 ? " line" : " lines")+
            (numbered.checked ? " with numbers" : ""));
        } catch { if (copyHits.onclick===send) copyHits.textContent="Retry copy"; }
      };
      state.total=total;
      if (local!==undefined && offsets[at]+local<(offsets[at+1] ?? total))
        state.index=offsets[at]+local;
      const inspecting=resume && !carry && prior && prior.inspecting===at;
      if (total && !inspecting) at=offsets.findLastIndex(offset=>offset<=state.index);
      if (!inspecting) delete state.inspecting;
      commands.replaceChildren();
      if (patterns.length) for (const [index,entry] of failures.entries()) {
        if (!reasons[index]) continue;
        const link=document.createElement("button");
        link.type="button";
        link.className="side-small";
        link.dataset.command=index;
        link.textContent=reasons[index]+" · Command "+(index+1)+" · "+entry.command+" · "+entry.reason;
        link.onclick=()=>{
          picker.value=String(index);
          picker.onchange();
          field.focus();
        };
        commands.append(link);
      }
      commands.hidden=!commands.childElementCount;
      nameBack.hidden=true;
      if (!total && id==="all" && commands.childElementCount===1 && !inspecting) {
        const name=commands.firstElementChild, target=Number(name.dataset.command);
        if (at!==target || nameOrigin!==undefined) {
          const previous=nameOrigin??=at;
          nameBack.textContent="← Back to "+failures[previous].command;
          nameBack.hidden=false;
          nameBack.onclick=()=>{
            nameBack.hidden=true;
            picker.value=String(previous);
            picker.onchange();
          };
          at=target;
        }
      } else {
        if (!patterns.length && nameOrigin!==undefined) at=nameOrigin;
        nameOrigin=undefined;
      }
      other.hidden=true;
      if (!total && patterns.length && id!=="all" && failures.length>1) {
        let elsewhere=0,commands=0;
        for (const [i,entry] of failures.entries()) {
          if (i===id) continue;
          const before=elsewhere;
          elsewhere+=found[i].hits.length;
          if (elsewhere>before) commands++;
        }
        other.hidden=!elsewhere;
        other.textContent=elsewhere+(elsewhere===1?" match":" matches")+" in "+commands+" other command"+(commands===1?"":"s")+" →";
        other.onclick=()=>{scope.value=saved.scope="all";search();field.focus();};
      }
      render(!prior || local!==undefined);
    }
    function move(step) {
      if (!total) {
        const names=commands.children;
        if (names.length>1) {
          const index=Array.from(names).findIndex(button=>Number(button.dataset.command)===at);
          names[(index+step+names.length)%names.length].click();
        }
        return;
      }
      delete state.inspecting;
      state.index=(state.index+step+total)%total;
      at=offsets.findLastIndex(offset=>offset<=state.index);
      render();
    }
    only.onchange=context.onchange=()=>render();
    field.oninput=whole.onchange=words.onchange=sensitive.onchange=()=>{literal=undefined;search();};
    field.onkeydown=event=>{
      if (event.key==="Enter") {event.preventDefault();move(event.shiftKey ? -1 : 1);}
    };
    back.onclick=()=>move(-1);
    next.onclick=()=>move(1);
    scope.onchange=()=>{saved.scope=scope.value;search(true,true);};
    picker.onchange=()=>{
      nameBack.hidden=true;
      nameOrigin=undefined;
      at=Number(picker.value);
      saved.seen.add(at);
      if (scope.value==="all" && field.value) {
        if (offsets[at]<(offsets[at+1] ?? total)) {
          state.index=offsets[at];
          delete state.inspecting;
        } else state.inspecting=at;
        state.top=0;
        render();
      } else {
        scope.value=saved.scope="one";
        search(true,true);
      }
    };
    by("reviewSummaryCopy").onclick=async()=>{
      const entry=failures[at], first=entry.output.split(/\r?\n/).filter(Boolean).slice(0,4).join("\n");
      try {
        await api.copyText(entry.command+" · "+entry.reason+"\n"+first.slice(0,600));
        if (entry===failures[at]) copiedOutput("Failure summary copied");
      } catch {copied.textContent="Could not copy summary.";}
    };
    const copyText=copy.onclick=async()=>{
      const index=at;
      try {
        await api.copyText(failures[at].output);
        if (copy.onclick===copyText && index===at) copiedOutput("Copied");
      } catch {
        if (copy.onclick===copyText && index===at) copy.textContent="Select output to copy";
      }
    };
    search(true);
  }
  function revealReviewFailure(location) {
    const {row,at,command,line,offset,messageIndex,state,scope,seen}=location;
    const chat=by("chat"), back=by("returnToFailure");
    const article=chat.querySelector('article[data-message-index="'+messageIndex+'"]');
    const panel=article?.querySelector(".turn-work");
    const failure=panel?.querySelectorAll(".work-command[data-failed]")[at];
    back.hidden=false;
    back.textContent="← Back to command review · "+command.slice(0,52);
    back.onclick=()=>{
      const key=JSON.stringify(reviewTarget(row));
      if (!logViews.has(key)) logViews.set(key,{at,scope,seen:new Set(seen),views:new Map([[scope==="all" ? "all" : at,state]])});
      return previewResult(row,true);
    };
    const invocation=failure?.querySelector("code")?.textContent;
    if (!invocation || (invocation.length>1000 ? invocation.slice(0,1000)+"…" : invocation)!==command) {
      back.textContent="Command unavailable · Back to review";
      return;
    }
    const picker=panel.querySelector(".work-failure-picker");
    if (picker) { picker.value=String(at); picker.onchange(); }
    else panel.querySelector(".work-failures").click();
    failure.querySelector('.work-invocation[aria-expanded="false"]')?.click();
    if (!line) return;
    // The preview concatenates stderr then stdout. The transcript promotes
    // the diagnostic stream, so use the stream name, not the display order.
    let start=offset;
    const streams=[...failure.querySelectorAll(".work-output")].filter(el=>el.textContent.trim())
      .sort((a,b)=>Number(b.dataset.stream==="stderr")-Number(a.dataset.stream==="stderr"));
    for (const stream of streams) {
      if (start>=stream.textContent.length) {start-=stream.textContent.length+1;continue;}
      if (!stream.textContent.startsWith(line,start)) break;
      const paint=()=>{
        if (!chat.contains(stream)) return;
        const group=renderedTextMatches(stream,literalFindPattern(line),"pre")[0];
        if (!group) return;
        const range=renderedTextRange(group,start,line.length);
        CSS.highlights.set("review-line",new Highlight(range));
        revealTranscriptMatch(chat,group,range);
      };
      stream.addEventListener("output-links-rendered",paint,{once:true});
      paint();
      return;
    }
    back.textContent="Line unavailable · Back to review";
  }
  by("transcriptFind").addEventListener("searchRecordedChanges",event=>{
    const row=localStatuses.get(by("sessions").value);
    if (!row) {
      by("transcriptMatchCount").textContent="No saved result is available for this chat.";
      return;
    }
    void inspectFiles(reviewTarget(row),row.title,event.detail);
  });
  async function inspectFiles(target,title,fromFind) {
    const dialog=by("reviewFilesDialog"), list=by("reviewFilesList");
    const task=api.organizeConversation({...target,action:"reviewFiles"});
    const key=JSON.stringify(target), view=fromFind ?
      {mode:"text",...fromFind,expanded:new Set(),index:0,top:0} : fileViews.get(key), field=by("reviewFileQuery");
    dialog.querySelector("form button").textContent=fromFind ? "← Back to Find" : "← Back to result";
    const sensitive=by("reviewPatchCase"), terms=by("reviewPatchTerms");
    sensitive.checked=!!view?.sensitive;
    terms.checked=!!view?.terms;
    const both=by("reviewBothFilters"), undo=by("reviewUndoFilters"), copy=by("reviewCopyLocation");
    both.hidden=undo.hidden=copy.hidden=true;
    const pathField=by("reviewPatchPath"), word=by("reviewPatchWord");
    let patchText=view?.patchText || "";
    pathField.value=view?.path || "";
    const replacement=by("reviewReplacement"), copyMatching=by("reviewCopyMatching");
    const backChange=by("reviewChangeBack"), nextChange=by("reviewChangeNext");
    replacement.hidden=copyMatching.hidden=backChange.hidden=nextChange.hidden=true;
    replacement.value=view?.replacement || "";
    field.value=view && view.mode!=="path" ? patchText : pathField.value;
    word.checked=!!view?.word;
    by("reviewFilesCount").textContent="";
    const paths=by("reviewSearchPaths");
    paths.hidden=true;
    dialog.onclose=null;
    dialog.reading=task;
    by("reviewFilesTitle").textContent=title || "Recorded changes";
    list.textContent="Loading recorded files…";
    dialog.showModal();
    try {
      const files=await task;
      if (!dialog.open || dialog.reading!==task) return;
      list.replaceChildren(...files.map(({path,diffs})=>{
        const details=document.createElement("details"), summary=document.createElement("summary");
        summary.textContent=details.dataset.path=path;
        details.append(summary);
        details.open=view ? view.expanded.has(path) : files.length===1;
        if (diffs.length) details.append(...diffs.map(diff=>recordedDiffBlock(diff,true)));
        else {
          const note=document.createElement("p");
          note.className="side-muted";
          note.textContent="No diff was recorded for this file.";
          details.append(note);
        }
        return details;
      }));
      const entries=[...list.children], change=by("reviewCopyChange");
      const mode=by("reviewSearchMode"), back=by("reviewHitBack"), next=by("reviewHitNext");
      const side=by("reviewLineSide"), reveal=by("reviewRevealHit");
      mode.value=view?.mode || "path";
      side.value=view?.side || "";
      let hits=[], index=0, shown=0;
      const changed=node=>node?.matches("[data-old].work-add,[data-old].work-remove");
      const blocks=new Map();
      for (const line of list.querySelectorAll("[data-old].work-add,[data-old].work-remove")) {
        const block=blocks.get(line.previousElementSibling) || [];
        block.push(line);
        blocks.set(line,block);
      }
      let pairs=new Map();
      const move=(step,expose=true)=>{
        hits[index]?.removeAttribute("aria-current");
        if (hits.length) {
          index=(index+step+hits.length)%hits.length;
          const hit=hits[index];
          hit.setAttribute("aria-current","true");
          if (expose) {
            hit.closest("details").open=true;
            hit.scrollIntoView({block:"nearest",inline:"nearest"});
          }
        }
        reveal.hidden=!hits.length;
        const replacing=mode.value==="replace";
        const unit=n=>replacing ? n===1 ? " change" : " changes" : n===1 ? " hit" : " hits";
        for (const item of entries) {
          const n=replacing ? item.querySelectorAll(".work-remove:has(mark)").length : item.querySelectorAll("mark").length;
          const here=item.contains(hits[index] || null);
          item.firstChild.textContent=item.dataset.path+(n ? " · "+n+unit(n)+(here?" · current":"") : "");
        }
        by("reviewFilesCount").textContent=shown+" of "+entries.length+" files"+
          (mode.value!=="path" && field.value ? " · "+(hits.length ? (index+1)+" of "+hits.length+unit(hits.length) : replacing ? "No changes" : "No hits") : "");
        change.hidden=copy.hidden=true;
        const row=hits[index]?.closest("[data-old]");
        if (row) {
          const path=row.closest("details").dataset.path;
          const ref=[row.dataset.old && "old "+row.dataset.old,row.dataset.new && "new "+row.dataset.new].filter(Boolean).join(" · ")+
            (pairs.has(row) ? " → new "+pairs.get(row).dataset.new : "");
          by("reviewFilesCount").textContent+=" · "+path+" · "+ref;
          copy.hidden=false;
          copy.textContent="Copy location";
          if (changed(row)) {
            change.hidden=false;
            change.textContent="Copy change";
            const send=change.onclick=async()=>{
              const lines=blocks.get(row);
              const ranges=["old","new"].map(side=>{
                const numbers=lines.map(line=>line.dataset[side]).filter(Boolean);
                return side+" "+(!numbers.length ? "—" : numbers[0]+(numbers.length>1 ? "–"+numbers.at(-1) : ""));
              });
              try {
                await api.copyText(path+" · "+ranges.join(" · ")+"\n"+lines.map(line=>line.textContent).join(""));
                if (change.onclick===send) change.textContent="Change copied";
              } catch { if (change.onclick===send) change.textContent="Retry copy"; }
            };
          }
          const send=copy.onclick=async()=>{
            try {
              await api.copyText(path+" · "+ref+" · recorded in "+title);
              if (copy.onclick===send) copy.textContent="Location copied";
            } catch { if (copy.onclick===send) copy.textContent="Retry copy"; }
          };
        }
      };
      const otherSide=by("reviewOtherSide"), allPaths=by("reviewAllPaths");
      const filter=(resume=false)=>{
        const patch=mode.value!=="path", needle=field.value.trim(), replace=mode.value==="replace";
        replacement.parentElement.hidden=replacement.hidden=by("reviewOldLabel").hidden=!replace;
        const oldFiles=new Set(),newFiles=new Set(), suggestions=new Map();
        pairs=new Map();
        const newText=replace && replacement.value.trim();
        const newPattern=newText && reviewPattern(newText,word.checked,sensitive.checked);
        const opposite=side.value==="work-add" ? "work-remove" : "work-add";
        if (patch) patchText=field.value;
        else pathField.value=field.value;
        sensitive.parentElement.hidden=terms.parentElement.hidden=pathField.parentElement.hidden=word.parentElement.hidden=!patch;
        const path=pathField.value.trim().toLowerCase();
        const parts=patch && needle ? (terms.checked ? needle.split(/\s+/) : [needle]).map(value=>reviewPattern(value,word.checked,sensitive.checked)) : [];
        const combined=parts.length ? new RegExp(parts.map(item=>item.source).join("|"),parts[0].flags) : null;
        let blocked;
        let elsewhere=0, excluded=0, reversed=0, exactPairs=0;
        const oldParts=terms.checked ? needle.split(/\s+/) : [needle];
        const wholeOld=replace && needle && oldParts.map(t=>reviewPattern(t,true,sensitive.checked));
        const wholeNew=replace && newText && reviewPattern(newText,true,sensitive.checked);
        let partialExample;
        side.hidden=!patch || replace;
        field.placeholder=replace ? "Old text" : patch ? "Find in patches" : "Filter by path";
        field.setAttribute("aria-label",field.placeholder);
        shown=0;
        index=0;
        hits=[];
        for (const item of entries) {
          const include=item.dataset.path.toLowerCase().includes(path);
          for (const line of item.querySelectorAll("pre span")) {
            let pattern=combined && parts.every(part=>line.textContent.search(part)>=0) && combined;
            if (replace) {
              if (include && pattern && line.matches(".work-remove")) {
                oldFiles.add(item);
                for (const added of blocks.get(line) || []) if (added.matches(".work-add")) {
                  const value=added.textContent.replace(/^\+/,"").trim();
                  if (value) suggestions.set(value,line.textContent.replace(/^-/,"").trim());
                }
              }
              if (include && newPattern && line.matches(".work-add") && line.textContent.search(newPattern)>=0) newFiles.add(item);
              const pair=include && line.matches(".work-remove") && pattern && newPattern &&
                blocks.get(line)?.find(el=>el.matches(".work-add") && el.textContent.search(newPattern)>=0);
              if (include && line.matches(".work-remove") && newPattern && parts.length && line.textContent.search(newPattern)>=0 &&
                  blocks.get(line)?.some(el=>el.matches(".work-add") && parts.every(p=>el.textContent.search(p)>=0))) reversed++;
              if (pair) {
                pairs.set(line,pair);
                if (wholeOld.every(p=>line.textContent.search(p)>=0) && pair.textContent.search(wholeNew)>=0) exactPairs++;
                else partialExample??=line.textContent.replace(/^-/,"").trim().slice(0,55)+" → "+pair.textContent.replace(/^\+/,"").trim().slice(0,55);
              } else pattern=null;
              if (pattern || line.querySelector("mark")) {
                const text=line.textContent;
                line.replaceChildren();
                appendSearchHighlights(line,text,pattern || "");
              }
              continue;
            }
            if (pattern && !include && side.value && line.classList.contains(opposite)) blocked??=item.dataset.path;
            if (pattern && !include && (!side.value || line.classList.contains(side.value))) {
              for (const _ of line.textContent.matchAll(pattern)) excluded++;
            }
            if ((!pattern || !include) && !line.querySelector("mark")) continue;
            const text=line.textContent;
            line.replaceChildren();
            if (include && pattern && side.value && line.classList.contains(opposite)) for (const _ of text.matchAll(pattern)) elsewhere++;
            appendSearchHighlights(line,text,include && (!side.value || line.classList.contains(side.value)) ? pattern : "");
          }
          item.hidden=!include || (!!combined && !item.querySelector("mark"));
          if (!item.hidden) shown++;
        }
        hits=[...list.querySelectorAll("mark")];
        if (replace) {
          hits=Array.from(pairs.keys(),row=>row.querySelector("mark"));
          for (const pair of new Set(pairs.values())) {
            const text=pair.textContent;
            pair.replaceChildren();
            appendSearchHighlights(pair,text,newPattern);
          }
        }
        const swap=by("reviewSwap"), partialPair=by("reviewPartialPair");
        swap.hidden=!replace || !reversed || !!hits.length;
        swap.textContent="Swap old and new · "+reversed+(reversed===1 ? " change" : " changes");
        swap.onclick=()=>{
          [field.value,replacement.value]=[replacement.value,field.value];
          filter();
          field.focus();
        };
        partialPair.hidden=!replace || !partialExample || word.checked;
        partialPair.textContent="Partial · "+(partialExample || "")+" · Whole word ("+exactPairs+")";
        partialPair.onclick=()=>{word.checked=true;filter();field.focus();};
        const report=by("reviewPairCount"), inspectOld=by("reviewInspectOld");
        report.hidden=!replace || !needle || !newText || !!hits.length;
        report.textContent="Old in "+oldFiles.size+(oldFiles.size===1 ? " file" : " files")+" · New in "+newFiles.size+(newFiles.size===1 ? " file" : " files");
        inspectOld.hidden=report.hidden || !oldFiles.size;
        const values=by("reviewSuggestedValues");
        values.replaceChildren();
        values.hidden=inspectOld.hidden || !suggestions.size;
        if (!values.hidden) for (const [value,old] of suggestions) {
          const use=document.createElement("button");
          use.type="button";
          use.className="side-small";
          use.textContent=old+" → "+value;
          use.onclick=()=>{
            replacement.value=value;
            filter();
            replacement.focus();
          };
          values.append(use);
        }
        inspectOld.onclick=()=>{
          side.value="work-remove";
          mode.value="text";
          mode.onchange();
        };
        const rows=[...new Set(hits.map(hit=>hit.closest("[data-old]")).filter(Boolean))];
        const indices=new Map();
        for (const [i,hit] of hits.entries()) {
          const block=blocks.get(hit.closest("[data-old]"));
          if (block && !indices.has(block)) indices.set(block,i);
        }
        const jumpChange=step=>{
          const current=blocks.get(hits[index].closest("[data-old]"));
          const targets=Array.from(indices,([block,i])=>block!==current ? i : -1).filter(i=>i>=0);
          const to=step>0 ? targets.find(i=>i>index) ?? targets[0] : targets.findLast(i=>i<index) ?? targets.at(-1);
          move(to-index);
        };
        backChange.hidden=nextChange.hidden=indices.size<2;
        backChange.onclick=()=>jumpChange(-1);
        nextChange.onclick=()=>jumpChange(1);
        copyMatching.hidden=!rows.length || replace;
        const copiedPaths=new Set(rows.map(row=>row.closest("details").dataset.path));
        copyMatching.textContent="Copy "+rows.length+(rows.length===1 ? " line" : " lines")+" · "+copiedPaths.size+(copiedPaths.size===1 ? " file" : " files");
        const send=copyMatching.onclick=async()=>{
          const text=rows.map(row=>{
            const ref=[row.dataset.old && "old "+row.dataset.old,row.dataset.new && "new "+row.dataset.new].filter(Boolean).join(" · ");
            return row.closest("details").dataset.path+" · "+ref+" · "+row.textContent.replace(/[\r\n]+$/,"");
          }).join("\n");
          try {
            await api.copyText(text);
            if (copyMatching.onclick===send) copyMatching.textContent="Copied "+rows.length+(rows.length===1 ? " line" : " lines");
          } catch { if (copyMatching.onclick===send) copyMatching.textContent="Retry copy"; }
        };
        back.hidden=next.hidden=!patch;
        back.disabled=next.disabled=hits.length<2;
        by("reviewExpand").disabled=by("reviewCollapse").disabled=!shown;
        const pathCount=patch && needle && !hits.length &&
          entries.filter(item=>item.dataset.path.toLowerCase().includes(needle.toLowerCase())).length;
        paths.hidden=!pathCount;
        paths.textContent="Search "+pathCount+(pathCount===1 ? " matching path" : " matching paths");
        paths.onclick=()=>{
          const previous=mode.value, original=pathField.value;
          pathField.value=needle;
          mode.value="path";
          mode.onchange();
          undo.hidden=false;
          undo.textContent="Back to patch search";
          undo.onclick=()=>{
            mode.value=previous;
            pathField.value=original;
            undo.hidden=true;
            undo.textContent="Restore filters";
            mode.onchange();
          };
        };
        allPaths.hidden=!excluded;
        const count=excluded+hits.length;
        allPaths.textContent="Search all paths · "+count+(count===1 ? " hit" : " hits");
        allPaths.onclick=()=>{pathField.value="";filter();field.focus();};
        otherSide.hidden=!!hits.length || !elsewhere;
        otherSide.textContent=elsewhere+(elsewhere===1 ? " hit in " : " hits in ")+(opposite==="work-add" ? "Added" : "Removed");
        otherSide.onclick=()=>{side.value=opposite;filter();field.focus();};
        both.hidden=!blocked || !!hits.length || !!elsewhere || !!excluded;
        if (!both.hidden) {
          both.textContent="Search all paths and lines · "+blocked+" · "+(opposite==="work-add" ? "Added" : "Removed");
          both.onclick=()=>{
            const old=[pathField.value,side.value];
            pathField.value=side.value="";
            filter();
            undo.hidden=false;
            undo.onclick=()=>{
              [pathField.value,side.value]=old;
              undo.hidden=true;
              filter();
              field.focus();
            };
            field.focus();
          };
        }
        move(resume ? view.index : 0,!resume);
      };
      replacement.oninput=field.oninput=sensitive.onchange=terms.onchange=word.onchange=()=>filter();
      pathField.oninput=side.onchange=()=>{undo.hidden=true;filter();};
      mode.onchange=()=>{
        field.value=mode.value!=="path" ? patchText : pathField.value;
        filter();
        field.focus();
      };
      reveal.onclick=()=>move(0);
      field.onkeydown=event=>{
        if (mode.value!=="path" && event.key==="Enter") {event.preventDefault();move(event.shiftKey ? -1 : 1);}
      };
      back.onclick=()=>move(-1);
      next.onclick=()=>move(1);
      for (const id of ["reviewExpand","reviewCollapse"]) by(id).onclick=()=>{
        for (const item of entries) if (!item.hidden) item.open=id==="reviewExpand";
      };
      filter(!!view && !fromFind);
      if (view && !fromFind) list.scrollTop=view.top;
      let top=list.scrollTop;
      list.onscroll=()=>{if (dialog.open) top=list.scrollTop;};
      dialog.onclose=()=>{
        if (fromFind) return;
        fileViews.set(key,{replacement:replacement.value,sensitive:sensitive.checked,terms:terms.checked,path:pathField.value,patchText,word:word.checked,mode:mode.value,side:side.value,index,top,expanded:new Set(entries.filter(el=>el.open).map(el=>el.dataset.path))});
        if (fileViews.size>20) fileViews.delete(fileViews.keys().next().value);
      };
    } catch (error) {
      if (dialog.open && dialog.reading===task) list.textContent=error.message;
    }
  }
  async function previewResult(row,inspectFailure=false) {
    const dialog=by("reviewPreviewDialog"), reply=by("reviewPreviewReply"), files=by("reviewPreviewFiles");
    const failure=by("reviewPreviewFailure"), mark=by("reviewPreviewMark");
    const previous=by("reviewPreviewPrevious"), next=by("reviewPreviewNext"), advance=by("reviewPreviewAdvance");
    const target=reviewTarget(row), key=activityKey(row);
    const index=previewRows.findIndex(item=>activityKey(item)===key);
    const prompt=by("reviewUnopenedPrompt");
    prompt.hidden=true;
    by("reviewOpened").hidden=true;
    by("reviewChecklist").replaceChildren();
    mark.hidden=!!row.reviewed;
    let failureCount=0;
    function confirmReview(action) {
      return ()=>{
        const remaining=failureCount-(logViews.get(JSON.stringify(target))?.seen.size || 0);
        if (!remaining) return action();
        by("reviewUnopenedCount").textContent=remaining+(remaining===1 ? " failure unopened" : " failures unopened");
        prompt.hidden=false;
        const inspect=by("reviewInspectRemaining");
        inspect.onclick=()=>{
          prompt.hidden=true;
          by("reviewUnopened").click();
          evidence.open=true;
        };
        by("reviewAnyway").onclick=()=>{prompt.hidden=true;return action();};
        inspect.focus();
      };
    }
    const other=step=>previewRows[(index+step+previewRows.length)%previewRows.length];
    const multiple=index>=0 && previewRows.length>1;
    dialog.onkeydown=event=>{
      if (!multiple || !["ArrowLeft","ArrowRight"].includes(event.key) || event.isComposing ||
          event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
          event.target.closest("input,textarea,select,[contenteditable=true],.reply-table,pre")) return;
      event.preventDefault();
      (event.key==="ArrowLeft" ? previous : next).click();
    };
    by("reviewPreviewNavigation").hidden=!multiple;
    advance.hidden=!multiple || !!row.reviewed;
    by("reviewPreviewPosition").textContent=index<0 ? "Saved result" : (index+1)+" of "+previewRows.length;
    if (multiple) {
      const before=other(-1), after=other(1);
      previous.title=before.title;
      next.title=advance.title=after.title;
      previous.onclick=()=>void previewResult(before);
      next.onclick=()=>void previewResult(after);
    }
    const findRow=()=>[...attentionList.querySelectorAll("li")].find(item=>item.dataset.key===key);
    by("reviewPreviewTitle").textContent=row.title || "Untitled conversation";
    by("reviewPreviewTitle").title=by("reviewPreviewTitle").textContent;
    by("reviewPreviewContext").textContent=[row.reviewed ? "Already reviewed" : reviewLabels[row.outcome],activityLocation(row)].filter(Boolean).join(" · ");
    // Keep arrow navigation in the dialog while the new result loads.
    // Disabling or hiding the focused control would move focus to the page.
    if (dialog.open && ![previous,next,by("reviewPreviewOpen"),by("reviewPreviewClose")].includes(document.activeElement))
      by("reviewPreviewBody").focus({preventScroll:true});
    files.disabled=true;
    files.textContent="";
    reply.textContent="Loading latest reply…";
    failure.hidden=true;
    const evidence=by("reviewPreviewEvidence"), output=by("reviewPreviewOutput");
    const keepExpanded=dialog.open && evidence.open;
    evidence.openNext=false;
    evidence.open=false;
    outputControls(output,[]);
    previous.disabled=next.disabled=false;
    mark.disabled=advance.disabled=true;
    dialog.returnValue="";
    by("reviewPreviewOpen").onclick=()=>{
      const location=evidence.open && output.locationForReview?.();
      dialog.close("open");
      void openActivity(row,false,undefined,location && {...location,row:{...target,title:row.title,outcome:row.outcome}});
    };
    mark.onclick=confirmReview(async()=>{
      dialog.close("reviewed");
      // Reuse the queue's next-row focus handling and revision-checked Undo.
      (findRow()?.querySelector(".attention-review") || activityFilter).focus({preventScroll:true});
      try { await setReviewed(target,row.title,true); }
      catch (error) { by("sideHierarchyStatus").textContent=error.message; }
    });
    dialog.onclose=()=>{
      if (dialog.open || dialog.returnValue) return;
      (findRow()?.querySelector(".attention-open") || activityFilter).focus({preventScroll:true});
    };
    if (!dialog.open) {dialog.showModal();placeNotice();}
    by("reviewPreviewBody").scrollTop=0;
    const request=++previewRequest;
    const active=()=>dialog.open && request===previewRequest;
    evidence.ontoggle=async()=>{
      if (!active() || !evidence.open || output.textContent) return;
      output.textContent="Loading output…";
      try {
        const failures=await api.organizeConversation({...target,action:"reviewCommandOutput"});
        if (active()) {
          outputControls(output,failures,JSON.stringify(target));
          if (evidence.openNext) {
            evidence.openNext=false;
            const picker=by("reviewCommandPicker");
            if (picker.value!==String(evidence.requested)) {
              picker.value=String(evidence.requested);
              picker.onchange();
            }
            picker.focus();
          }
        }
      } catch(error) {
        if (active()) output.textContent=error.message;
      }
    };
    advance.onclick=confirmReview(async()=>{
      const upcoming=[...previewRows.slice(index+1),...previewRows.slice(0,index)].map(activityKey);
      mark.disabled=advance.disabled=previous.disabled=next.disabled=true;
      try {
        await setReviewed(target,row.title,true);
        if (!active()) return;
        previewRows=previewRows.filter(item=>activityKey(item)!==key);
        const remaining=new Map(previewRows.map(item=>[activityKey(item),item]));
        const destination=upcoming.find(candidate=>remaining.has(candidate));
        if (destination) {
          await previewResult(remaining.get(destination));
          if (dialog.open && advance.hidden) by("reviewPreviewClose").focus();
        } else dialog.close();
      } catch(error) {
        if (active()) {
          by("reviewPreviewPosition").textContent=error.message;
          previous.disabled=next.disabled=false;
        }
      }
    });
    try {
      const result=await api.organizeConversation({...target,action:"previewResult"});
      if (!active()) return;
      reply.replaceChildren();
      markdownReply(reply,{interactiveLinks:false,headingOffset:2,decorateCell:decorateDesktopCell}).append(result.reply || "No final reply was saved.",true);
      if (result.truncated) reply.append("… Open chat for the full reply.");
      files.textContent=result.fileCount+(result.fileCount===1 ? " file changed" : " files changed");
      files.disabled=!result.fileCount;
      files.onclick=()=>void inspectFiles(target,row.title);
      if (result.failure) {
        const viewKey=JSON.stringify(target);
        failureCount=result.failureCount;
        unopenedFailures(viewKey,failureCount,()=>{
          const seen=logViews.get(viewKey)?.seen;
          let pending=0;
          while (seen?.has(pending)) pending++;
          evidence.openNext=true;
          evidence.requested=pending;
          evidence.open=true;
        });
        by("reviewFailureLabel").textContent=result.failureCount>1 ? "Failure 1 of "+result.failureCount : "Failed command";
        failure.querySelector("span").textContent=result.failure.reason;
        failure.querySelector("code").textContent=result.failure.command;
        failure.hidden=false;
        if (inspectFailure || keepExpanded) {
          evidence.open=true;
          failure.scrollIntoView({block:"start"});
          evidence.querySelector("summary").focus();
        }
      }
      mark.disabled=advance.disabled=false;
    } catch (error) {
      if (active()) reply.textContent=error.message;
    }
  }
  const skippedKey="codefactory.skippedReviews";
  function readSkipped() {
    try {
      const keys=JSON.parse(localStorage.getItem(skippedKey) || "[]");
      return new Set(keys.filter(value=>typeof value==="string"));
    } catch {return new Set();}
  }
  let skippedReviews=readSkipped();
  const skipKey=row=>JSON.stringify(reviewTarget(row));
  function deferReview(row,deferred) {
    skippedReviews=readSkipped();
    const key=skipKey(row);
    if (deferred) skippedReviews.add(key);
    else skippedReviews.delete(key);
    localStorage.setItem(skippedKey,JSON.stringify([...skippedReviews]));
  }
  window.addEventListener("storage",event=>{
    if (event.key!==skippedKey) return;
    skippedReviews=readSkipped();
    onSnapshot();
  });
  // Return history is local to this review pass. Entries identify a saved
  // revision, so a newer reply cannot inherit an old skip or note.
  const returns=[], skipNotes=new Map();
  function returnToQueue(returned) {
    skippedReviews=readSkipped();
    const keys=returned.map(skipKey).filter(key=>skippedReviews.delete(key));
    if (keys.length) returns.push(keys);
    if (returns.length>20) returns.shift();
    localStorage.setItem(skippedKey,JSON.stringify([...skippedReviews]));
    renderAttention(snapshot);
  }
  function updateReturns(pending,selection) {
    const active=new Map(pending.filter(row=>!skippedReviews.has(skipKey(row))).map(row=>[skipKey(row),row]));
    for (let i=returns.length-1;i>=0;i--) {
      returns[i]=returns[i].filter(key=>active.has(key));
      if (!returns[i].length) returns.splice(i,1);
    }
    const keys=returns.at(-1), count=returns.flat().length, button=by("reviewReturned");
    activityFilter.querySelector('[value="returned"]').hidden=!count && selection!=="returned";
    button.hidden=selection!=="skipped" || !count;
    button.textContent="Review returned ("+count+")";
    button.onclick=()=>{activityFilter.value="returned";activityFilter.onchange();activityFilter.focus();};
    const undo=by("undoReturned"), detail=by("returnedDetails");
    undo.hidden=detail.hidden=!keys || keys.length<2;
    if (undo.hidden) return;
    const names=keys.map(key=>active.get(key).title || "Untitled");
    undo.textContent="Undo return from Skipped · "+keys.length+" chats";
    undo.title=undo.textContent;
    detail.hidden=keys.length===1;
    detail.querySelector("ul").replaceChildren(...names.map(name=>{
      const item=document.createElement("li");item.textContent=name;return item;
    }));
    undo.onclick=()=>{
      skippedReviews=readSkipped();
      const current=new Set(reviewRows(savedRows(),snapshot.active).map(skipKey));
      for (const key of keys) if (current.has(key)) skippedReviews.add(key);
      localStorage.setItem(skippedKey,JSON.stringify([...skippedReviews]));
      renderAttention(snapshot);
      const row=[...attentionList.querySelectorAll(".return-queue")].find(button=>button.dataset.key===keys[0]);
      (row || activityFilter).focus();
    };
  }
  let reviewSelection;
  const queue=by("reviewQueue");
  const visibleReview=new IntersectionObserver(([entry])=>{
    if (entry.target.isConnected) by("reviewSubject").classList.toggle("in-queue",entry.isIntersecting);
  },{root:queue});
  // Keep the entire current row clear of the controls. Snap to whole rows
  // only on entry or a layout change, never while the user is scrolling.
  function revealReview() {
    if (filter!=="review" || !queue.clientHeight) return;
    const active=attentionList.contains(document.activeElement) && document.activeElement.closest("li");
    const current=active || attentionList.querySelector('[aria-current=true]')?.closest("li");
    if (!current) return;
    const bounds=queue.getBoundingClientRect();
    const bottom=current.getBoundingClientRect().bottom;
    const group=current.parentElement.previousElementSibling;
    const start=bottom-group.getBoundingClientRect().top<=bounds.height-6 ? group : current;
    // Near the end there may be too little content below to put the group
    // at the top. Back up to the nearest complete row that still fits.
    const top=bounds.top-queue.scrollTop;
    const limit=top+Math.max(0,queue.scrollHeight-queue.clientHeight);
    let y=Math.min(start.getBoundingClientRect().top-3,limit);
    const first=[...attentionList.querySelectorAll("li")].find(row=>{
      const rect=row.getBoundingClientRect();
      return rect.top<y && rect.bottom>y;
    });
    if (first && bottom-first.getBoundingClientRect().top<=bounds.height) y=first.getBoundingClientRect().top;
    queue.scrollTop=Math.max(0,Math.floor(y-top));
    if (queue.scrollHeight<=queue.clientHeight) current.scrollIntoView({block:"nearest"});
  }
  new ResizeObserver(()=>requestAnimationFrame(revealReview)).observe(queue);
  function setReviewNext(rows,selection) {
    // Review only saved outcomes, in the same order as the filtered list.
    // Running chats, approvals and questions have their own navigation.
    const current=rows.findIndex(row=>row.currentWindow);
    const skip=by("skipReview"), status=by("skipReviewStatus");
    const start=by("startReview");
    const pending=rows.filter(row=>!skippedReviews.has(skipKey(row)));
    let position=0;
    for (let i=1;i<=rows.length;i++) {
      const index=(current+i)%rows.length;
      const row=rows[index];
      if (current===index || skippedReviews.has(skipKey(row))) continue;
      row.reviewPosition=++position;
      row.wraps=index<current;
    }
    const skipped=rows.filter(row=>skippedReviews.has(skipKey(row)));
    const returnedAll=by("returnSkipped");
    returnedAll.hidden=selection!=="skipped" || !skipped.length;
    returnedAll.textContent="Return all to queue ("+skipped.length+")";
    const pass=by("reviewPass");
    const reading=Number(pending.some(row=>row.currentWindow));
    pass.hidden=!rows.length || selection==="skipped";
    pass.textContent=reading+" current · "+(pending.length-reading)+" waiting · "+skipped.length+" skipped";
    const elsewhere=[...skippedReviews].filter(key=>!skipped.some(row=>skipKey(row)===key)).length;
    if (elsewhere && selection!=="skipped") {
      const show=document.createElement("button");
      show.type="button";
      show.className="side-small";
      show.textContent=elsewhere+" skipped outside this filter";
      show.onclick=()=>{activityFilter.value="skipped";activityFilter.onchange();activityFilter.focus();};
      pass.append(" in view · ",show);
      pass.hidden=false;
    }
    returnedAll.onclick=()=>returnToQueue(skipped);
    const compact=by("compactQueue"), compactNext=by("compactNext"), compactSkip=by("compactSkip");
    compact.textContent=activityFilter.selectedOptions[0].textContent+" · Queue";
    compact.onclick=()=>reviewFilter.click();
    compactNext.hidden=!rows.length;
    compactNext.textContent=current<0 ? "Start review" : rows.length>1 ? "Mark reviewed & next" : "Mark reviewed";
    compactNext.onclick=()=>current<0 ? start.click() : !reviewNext.hidden ? reviewNext.click() :
      attentionList.querySelector('[aria-current=true]')?.closest("li")?.querySelector(".attention-review")?.click();
    compactSkip.onclick=()=>skip.click();
    start.hidden=!!(current>=0 || !rows.length);
    const onlySkipped=rows.length && !pending.length;
    start.textContent=start.hidden ? "" : (onlySkipped ? "Resume skipped review · " : "Start review · ")+rows[0].title;
    if (onlySkipped && current<0) compactNext.textContent="Resume skipped review";
    start.onclick=()=>openActivity(rows[0],false,{selection,skipped:[...skippedReviews],matchingTabs:selection==="tabs" ? [...tabKeys] : undefined});
    reviewNext.hidden=current<0 || rows.length<2;
    skip.hidden=compactSkip.hidden=current<0 || selection==="skipped" || !pending.length;
    const returned=current>=0 && skippedReviews.has(skipKey(rows[current]));
    const finished=rows.length && !pending.length && selection!=="skipped";
    status.hidden=!returned && !finished;
    status.textContent=finished ? rows.length+" skipped here · Resume when ready." :
      returned ? "Back to a skipped chat · Still pending review" : "";
    const subject=by("reviewSubject");
    subject.hidden=current<0;
    subject.querySelector("strong").textContent=subject.title=current<0 ? "" : rows[current].title || "New conversation";
    const count=current>=0 && rows[current].commandFailed;
    const failures=by("reviewFailures");
    failures.replaceChildren();
    if (count) failures.append(sidebarGlyph("icon-command-error"),count+(count===1 ? " command failed" : " commands failed"));
    reviewNext.onclick=null;
    compactNext.removeAttribute("title");
    reviewNext.removeAttribute("aria-description");
    if (current<0) return;
    const row=rows[current], target=reviewTarget(row);
    const unvisited=rows.slice(current+1).concat(rows.slice(0,current)).find(item=>!skippedReviews.has(skipKey(item)));
    const next=unvisited || rows[(current+1)%rows.length];
    skip.title=unvisited ? "Keep this chat pending and open “"+unvisited.title+"”" : "Keep this chat pending and finish this pass";
    skip.onclick=()=>{
      if (reviewNext.disabled || filter!=="review" || selection!==activityFilter.value) return;
      deferReview(row,true);
      renderAttention(snapshot);
      if (unvisited) void openActivity(unvisited,false,{selection,skipped:[...skippedReviews],matchingTabs:selection==="tabs" ? [...tabKeys] : undefined});
    };
    reviewNext.title="Mark “"+row.title+"” reviewed and open “"+next.title+"”. Skips running chats and requests for a decision.";
    if (rows.length>1) {
      next.reviewNext=true;
      compactNext.title=reviewNext.title;
      reviewNext.setAttribute("aria-description","Next chat · "+next.title);
    }
    reviewNext.onclick=async()=>{
      if (reviewNext.disabled) return;
      reviewNext.disabled=true;
      try {
        await setReviewed(target,row.title,true);
        if (lastReview!==target || !visible || filter!=="review" || selection!==activityFilter.value || hierarchy.hidden) return;
        const saved=savedRows();
        if (!saved.some(item=>item.currentWindow && activityKey(item)===activityKey(row))) return;
        if (!saved.some(item=>activityKey(item)===activityKey(next) && !item.status && !item.reviewed && item.updatedAt===next.updatedAt)) return;
        await openActivity(next,false,{selection,target,title:row.title,skipped:[...skippedReviews],matchingTabs:selection==="tabs" ? [...tabKeys] : undefined});
      } catch (error) {
        by("sideHierarchyStatus").textContent=error.message;
      } finally { reviewNext.disabled=false; }
    };
  }
  let tabKeys;
  document.addEventListener("review-matching-tabs",event=>{
    tabKeys=new Set(event.detail.map(({projectId,folder,sessionId,treeId})=>activityKey({projectId,folder,sessionId,treeId})));
    activityFilter.querySelector('[value="tabs"]').hidden=false;
    activityFilter.value="tabs";
    reviewFilter.click();
  });
  const commandStates=new Map();
  let checkingCommands=false;
  function matchesActivity(row,selection) {
    if (selection==="unvisited") return reviewKind(row)==="complete" && !skippedReviews.has(skipKey(row));
    if (selection==="returned") return returns.some(batch=>batch.includes(skipKey(row)));
    if (selection==="skipped") return skippedReviews.has(skipKey(row));
    if (selection==="tabs") return tabKeys?.has(activityKey(row));
    if (selection==="commands" || selection==="reviewedCommands") {
      const state=commandStates.get(activityKey(row));
      return state?.failed && state.revision===row.updatedAt;
    }
    return selection==="all" || reviewKind(row)===selection;
  }
  async function checkCommands(rows) {
    checkingCommands=true;
    try {
      for (let i=0;i<rows.length && filter==="review";i+=4) {
        await Promise.all(rows.slice(i,i+4).map(async row=>{
          let failed;
          try { failed=await api.organizeConversation({...reviewTarget(row),action:"reviewCommandStatus"}); }
          catch { failed=null; }
          commandStates.set(activityKey(row),{revision:row.updatedAt,failed});
        }));
      }
    } finally { checkingCommands=false; }
    if (filter==="review") {
      renderAttention(snapshot);
      if (["commands","reviewedCommands"].includes(activityFilter.value)) onSnapshot();
    }
  }
  function renderAttention({active}) {
    const saved=savedRows(), selection=activityFilter.value, history=selection==="reviewedCommands";
    // Do not infer completion from an absent project. Only invalidate a skip
    // when the same chat has been reviewed or its saved reply changed.
    if (skippedReviews.size) {
      const bySession=new Map(saved.map(row=>[row.sessionId,row]));
      const stale=[...skippedReviews].filter(key=>{
        try {
          const prior=JSON.parse(key), row=bySession.get(prior.sessionId);
          return row && skipKey({...row,updatedAt:prior.updatedAt})===key &&
            (row.reviewed || row.updatedAt && row.updatedAt>prior.updatedAt);
        } catch {return true;}
      });
      if (stale.length) {
        skippedReviews=readSkipped();
        for (const key of stale) skippedReviews.delete(key);
        localStorage.setItem(skippedKey,JSON.stringify([...skippedReviews]));
      }
    }
    const pending=reviewRows(saved,active), reviewed=reviewRows(saved,active,"reviewedCommands");
    const all = (history ? reviewed : pending).map(row=>({...row})), kind = reviewKind;
    // Keep requests for a decision separate from unread and unreviewed replies.
    const categories = [
      {label:"Waiting for you",kinds:["approval","answer"]},
      {label:"Failed or stopped chats",kinds:["failed","cancelled"]},
      {label:"Completed replies",kinds:["complete"]},
      {label:"Running",kinds:["running"]}
    ];
    for (const group of categories) group.rows = all.filter(row=>group.kinds.includes(kind(row)));
    const [waiting] = categories, decisions = waiting.rows;
    const present = categories.filter(group=>group.rows.length);
    by("compactReview").hidden=filter!=="review";
    if (filter !== "review") {
      if (attentionSignature !== undefined) {
        attentionList.replaceChildren();
        attentionSignature = undefined;
      }
      return;
    }
    updateReturns(pending,selection);
    const unchecked=[];
    let unavailable=0;
    for (const row of all) {
      if (row.windowId) continue;
      const state=commandStates.get(activityKey(row));
      if (!state || state.revision!==row.updatedAt) unchecked.push(row);
      else if (state.failed===null) unavailable++;
      else if (state.failed) row.commandFailed=state.failed;
    }
    if (!checkingCommands && unchecked.length) void checkCommands(unchecked);
    by("sideWaiting").hidden = !decisions.length;
    by("sideAttentionCount").textContent = String(decisions.length);
    nextDecision.hidden = !decisions.length;
    nextDecision.onclick = () => {
      const current = decisions.findIndex(row=>row.currentWindow);
      if (decisions.length) void openActivity(decisions[(current+1)%decisions.length]);
    };
    for (const [i,option] of Array.from(activityFilter.options).entries()) {
      const count = i ? pending.filter(row=>matchesActivity(row,option.value)).length : pending.length;
      option.textContent = activityLabels[i]+(option.value==="reviewedCommands" ? "" : " ("+count+")");
    }
    const scanned=all.filter(row=>!row.windowId).length-unchecked.length-unavailable;
    const retry=by("retryUnavailable");
    by("reviewScan").hidden=selection!=="commands" && !history && !unavailable;
    const inspect=by("inspectReviewed");
    inspect.hidden=selection!=="commands" && !history || !history && !reviewed.length;
    inspect.textContent=history ? "Back to unreviewed failures" : "Inspect reviewed failures";
    inspect.onclick=()=>{
      activityFilter.value=history ? "commands" : "reviewedCommands";
      activityFilter.onchange();
      activityFilter.focus();
    };
    const failures=all.filter(row=>row.commandFailed);
    const commands=failures.reduce((sum,row)=>sum+row.commandFailed,0);
    const commandLink=by("reviewFailedCommands");
    commandLink.hidden=selection!=="failed" || !commands;
    commandLink.textContent="Unreviewed command failures ("+commands+")";
    commandLink.onclick=()=>{activityFilter.value="commands";activityFilter.onchange();activityFilter.focus();};
    if (!history) activityFilter.querySelector('[value="commands"]').textContent=commandLink.textContent;
    by("reviewScanCounts").textContent=scanned+" checked · "+failures.length+(failures.length===1 ? " chat" : " chats")+
      " · "+commands+(commands===1 ? " failed command" : " failed commands")+" · "+unavailable+" unavailable"+
      (unchecked.length ? " · "+unchecked.length+" pending" : "");
    retry.hidden=!unavailable;
    retry.disabled=checkingCommands;
    retry.onclick=()=>{
      for (const row of all) {
        const key=activityKey(row);
        if (commandStates.get(key)?.failed===null) commandStates.delete(key);
      }
      renderAttention(snapshot);
    };
    const visible = present.filter(group=>group.rows.some(row=>matchesActivity(row,selection)));
    for (const group of visible) {
      if (selection!=="all") group.rows = group.rows.filter(row=>matchesActivity(row,selection));
      group.rows.sort((a,b)=>(b.updatedAt || "").localeCompare(a.updatedAt || ""));
    }
    by("sideAttentionEmpty").hidden = visible.some(group=>group.rows.length);
    by("reviewAlternatives").hidden=!!visible.length || !all.length;
    by("reviewRemaining").textContent="Show "+all.length+" remaining";
    by("reviewCommands").hidden=!all.some(row=>row.commandFailed);
    by("sideAttentionEmpty").textContent =
      (selection==="commands" || history) && unchecked.length ? "Checking commands…" :
      (selection==="commands" || history) && unavailable ? "Some command summaries are unavailable." :
      history ? "No failures recorded in reviewed chats." :
      selection==="commands" && reviewed.length ? "No unreviewed failures. Reviewed chats stay out of this queue." :
      all.length ? "No conversations match this filter." : "No conversations to review.";
    const signature = JSON.stringify([selection,visible,[...skippedReviews]]);
    if (signature === attentionSignature) return;
    attentionSignature = signature;
    const focused = document.activeElement;
    const focusKey = attentionList.contains(focused) && focused.closest("li")?.dataset.key;
    const reviewable=visible.flatMap(group=>group.rows).filter(row=>!row.windowId);
    previewRows=reviewable;
    const oldIndex=focused?.classList.contains("attention-review") ?
      [...attentionList.querySelectorAll(".attention-review")].indexOf(focused) : -1;
    setReviewNext(history ? [] : reviewable,selection);
    function activityRow(row) {
      const {folder,sessionId} = row;
      const item = document.createElement("li"), open = document.createElement("button");
      item.dataset.key = activityKey(row);
      const name = document.createElement("span");
      const title = row.title || "New conversation";
      name.className = "side-title";
      name.textContent = title;
      const status = row.status || reviewLabels[row.outcome];
      const draft = row.firstDraft || row.hasDraft;
      open.type = "button";
      open.className = "attention-open";
      open.title = title;
      if (row.currentWindow) open.setAttribute("aria-current","true");
      open.setAttribute("aria-label",title);
      open.setAttribute("aria-description",[status,draft && "Unsent draft",activityLocation(row),folder].filter(Boolean).join(" · "));
      showSidebarUnread(open,row.unread);
      const heading = document.createElement("span");
      heading.className = "attention-title";
      if (row.reviewPosition) {
        const marker=document.createElement("strong");
        marker.textContent=(row.reviewNext ? "Next" : "#"+row.reviewPosition)+(row.wraps ? " ↻" : "");
        marker.title="Review position "+row.reviewPosition+(row.wraps ? " · after wrapping to the top" : "");
        marker.className="review-next-label";
        heading.append(marker);
      }
      heading.prepend(name);
      const outcome=row.commandFailed && kind(row)==="complete" ? sidebarGlyph("icon-command-error") : sidebarStatusGlyph(conversationStatus(row,false)[0]);
      if (row.commandFailed && kind(row)==="complete") {
        outcome.classList.add("command-warning");
        open.setAttribute("aria-description","Reply complete · "+row.commandFailed+(row.commandFailed===1 ? " command failed" : " commands failed"));
      }
      heading.append(outcome);
      if (draft) heading.append(sidebarStatusGlyph("draft"));
      open.append(heading);
      if (skippedReviews.has(skipKey(row))) {
        const skipped=document.createElement("small");
        skipped.textContent="Skipped · still pending";
        open.append(skipped);
      }
      if (kind(row)!=="complete") {
        const detail = document.createElement("small");
        detail.textContent = status;
        open.append(detail);
      }
      bindConversationLink(open,tab=>openActivity(row,tab));
      item.append(open);
      if (sessionId) item.append(actionsButton(row,"attention"));
      if (skippedReviews.has(skipKey(row))) {
        const back=document.createElement("button");
        back.className="side-small return-queue";
        back.textContent="Return to queue";
        back.title="Keep pending and clear the skipped marker";
        back.dataset.key=skipKey(row);
        back.onclick=()=>{
          returnToQueue([row]);
          activityFilter.focus();
        };
        const note=document.createElement("textarea"), key=skipKey(row);
        const limit=document.createElement("small");
        note.rows=1;
        const showLength=()=>{
          limit.hidden=note.value.length<90;
          limit.textContent=(note.maxLength-note.value.length)+" characters left";
        };
        note.maxLength=120;
        note.placeholder="Private note for this pass";
        note.className="skip-note";
        note.setAttribute("aria-label","Private skip note for "+title);
        note.value=skipNotes.get(key) || "";
        showLength();
        note.oninput=()=>{
          showLength();
          if (note.value.trim()) skipNotes.set(key,note.value);
          else skipNotes.delete(key);
        };
        item.append(back,note,limit);
      } else if (returns.some(group=>group.includes(skipKey(row)))) {
        const key=skipKey(row), text=skipNotes.get(key);
        if (text) {
          const reason=document.createElement("small");
          reason.className="review-reason";
          reason.textContent="Private note · "+text;
          item.append(reason);
        }
        if (selection==="returned") {
          const edit=document.createElement("button"), note=document.createElement("textarea");
          const save=document.createElement("button"), cancel=document.createElement("button");
          note.className="skip-note";
          note.setAttribute("aria-label","Private review note for "+title);
          note.maxLength=120;
          note.rows=2;
          edit.className=save.className=cancel.className="side-small";
          edit.textContent=text ? "Edit note" : "Add note";
          save.textContent="Save";
          cancel.textContent="Cancel";
          save.hidden=cancel.hidden=note.hidden=true;
          edit.onclick=()=>{
            save.hidden=cancel.hidden=note.hidden=false;
            edit.hidden=true;
            note.value=skipNotes.get(key) || "";
            note.focus();
          };
          cancel.onclick=()=>{
            save.hidden=cancel.hidden=note.hidden=true;
            edit.hidden=false;
            edit.focus();
          };
          save.onclick=()=>{
            if (note.value.trim()) skipNotes.set(key,note.value.trim());
            else skipNotes.delete(key);
            attentionSignature=undefined;
            renderAttention(snapshot);
          };
          item.append(edit,note,save,cancel);
          const sendBack=document.createElement("button");
          sendBack.className="side-small review-reskip";
          sendBack.textContent="Send back to Skipped";
          sendBack.onclick=()=>{
            skippedReviews=readSkipped();
            skippedReviews.add(key);
            localStorage.setItem(skippedKey,JSON.stringify([...skippedReviews]));
            renderAttention(snapshot);
            activityFilter.focus();
          };
          item.append(sendBack);
        }
      }
      if (!row.windowId) {
        open.title+=" · Space to preview result";
        open.setAttribute("aria-keyshortcuts","Control+Enter Space");
        open.addEventListener("keydown",event=>{
          if (event.key!==" " || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          if (!event.repeat) void previewResult(row);
        });
        const review = document.createElement("button");
        review.type = "button";
        review.className = "attention-review";
        review.append(sidebarGlyph("icon-reviewed"));
        review.dataset.hint = "Mark reviewed";
        review.setAttribute("aria-label",review.dataset.hint + ": " + title);
        review.onclick = async () => {
          try {
            await setReviewed(reviewTarget(row),row.title,true);
          } catch (error) { by("sideHierarchyStatus").textContent = error.message; }
        };
        if (!row.reviewed) item.append(review);
        if (row.commandFailed) {
          const evidence=document.createElement("button");
          evidence.className="command-failure";
          evidence.type="button";
          evidence.title="Preview the failed command and output";
          evidence.append(sidebarGlyph("icon-command-error"),row.commandFailed===1 ? "1 command failed" : row.commandFailed+" commands failed");
          evidence.onclick=()=>void previewResult(row,true);
          item.append(evidence);
        }
      }
      return item;
    }
    const fragment = document.createDocumentFragment(), entries = [];
    for (const {label,rows} of visible) {
      if (!rows.length) continue;
      {
        const heading = document.createElement("h4");
        heading.textContent = label+" ("+rows.length+")";
        fragment.append(heading);
      }
      const list = document.createElement("ul");
      list.setAttribute("aria-label",label);
      let lastWorkspace;
      for (const row of rows) {
        const item = activityRow(row);
        {
          const workspace = JSON.stringify([row.projectId,row.folder,row.treeId]);
          const location = activityLocation(row);
          if (workspace!==lastWorkspace && location) {
            const heading = document.createElement("li");
            heading.className = "attention-workspace";
            heading.setAttribute("role","presentation");
            heading.textContent = location;
            heading.title = row.folder || location;
            list.append(heading);
          }
          lastWorkspace = workspace;
        }
        entries.push(item);
        list.append(item);
      }
      fragment.append(list);
    }
    const previousCurrent=attentionList.querySelector('[aria-current=true]')?.closest("li")?.dataset.key;
    attentionList.replaceChildren(fragment);
    const reviewItem=attentionList.querySelector('[aria-current=true]')?.closest("li");
    visibleReview.disconnect();
    by("reviewSubject").classList.toggle("in-queue",!!reviewItem);
    if (reviewItem) visibleReview.observe(reviewItem);
    if (reviewItem && !focusKey && (previousCurrent!==reviewItem.dataset.key || reviewSelection!==selection)) {
      requestAnimationFrame(revealReview);
    }
    reviewSelection=selection;
    if (focusKey) {
      const restored = entries.find(item => item.dataset.key === focusKey)?.querySelector("." + focused.className);
      const next=oldIndex>=0 && (reviewable[oldIndex] || reviewable[0]);
      if (restored) restored.focus({preventScroll:true});
      else if (next) entries.find(item=>item.dataset.key===activityKey(next)).querySelector(".attention-open").focus();
      else activityFilter.focus();
    }
  }

  function setSetup(setup) {
    projects = setup.projects || [];
  }
  function setWorkspace(key,id) {
    if (workspaceKey !== key) scrollPositions.clear();
    workspaceKey = key;
    projectId = id;
    // The snapshot's currentWorkspace flags describe the previous folder.
    // Drop them before rendering the new folder's editable local history.
    snapshot = {active:[],projects:[]};
    renderArchive();
    renderAttention(snapshot);
    localStatuses.clear();
    void refresh();
  }
  function refresh() {
    dirty = true;
    if (!visible) return;
    // An IPC notification may already have scheduled this revision. Undo and
    // advance need the refreshed rows before they choose the next preview.
    return loading ??= loadSnapshots();
  }
  async function loadSnapshots() {
    try {
      do {
        dirty = false;
        const next = await api.sidebarConversations();
        if (dirty || !visible || next.workspaceKey !== workspaceKey) continue;
        snapshot = next;
        renderArchive(snapshot.archived);
        renderAttention(snapshot);
        localStatuses = new Map([...next.unassigned,...next.projects.flatMap(project=>project.sessions)]
          .filter(row=>row.currentWorkspace).map(row=>[row.sessionId,row]));
        by("sideHierarchyStatus").textContent = next.unreadable === 1 ? "One saved conversation could not be read." :
          next.unreadable ? next.unreadable + " saved conversations could not be read." : "";
        onSnapshot();
      } while (dirty && visible);
    } catch (error) {
      by("sideHierarchyStatus").textContent = error.message || "Could not load conversations.";
    } finally { loading = undefined; }
  }
  function setVisible(next) {
    if (visible === next) return;
    visible = next;
    if (visible) void refresh();
  }
  function attachLocal(parent) {
    if (local.parentNode !== parent) parent.moveBefore(local,parent.firstChild);
  }
  function setRowControl(parent,edit) {
    const previous = parent.querySelector(".side-row-tools");
    if (!previous) { parent.append(edit); return; }
    const focused = previous.contains(document.activeElement) && document.activeElement;
    previous.replaceWith(edit);
    if (focused) {
      const replacement = focused === previous ? edit : edit.querySelector("."+focused.className);
      replacement?.focus({preventScroll:true});
    }
  }
  function createGroup(id,section=false) {
    const group = document.createElement("div"), header = document.createElement("div");
    group.className = "side-group";
    if (section) group.dataset.section = id;
    else group.dataset.project = id || "";
    header.className = "side-group-heading";
    if (!section) {
      stickyProjects.observe(header);
      projectHeadingSize.observe(header);
      header.addEventListener("focusin",()=>{
        if (header.hasAttribute("data-leaving")) group.scrollIntoView({block:"start"});
      });
    }
    const button = document.createElement("button"), name = document.createElement("span");
    button.type = "button";
    button.className = "side-group-toggle";
    name.className = "side-title";
    button.append(sidebarGlyph("icon-chevron-down"),sidebarGlyph(id && !section ? "icon-projects" : "icon-conversations"),name);
    const activity=document.createElement("span");
    activity.className="side-group-activity";
    activity.setAttribute("aria-hidden","true");
    const review=document.createElement("button");
    review.type="button";
    review.className="side-group-review side-small";
    review.hidden=true;
    let includeSections=false;
    review.onclick=()=>{
      const name=section ? id : projects.find(project=>project.id===id)?.name || "Standalone chats";
      const rule={name:name+" · Pending review",reviewGroup:true,section:section ? id : "",projectId:section ? undefined : id,includeSections};
      setFilter("pending-group",rule);
      by("workspaceFilterBack").focus();
    };
    button.append(activity);
    header.append(button,review);
    const add = id && !section && newProjectConversationButton(id,() => { closeDrawer(); by("prompt").focus(); });
    let menuButton, reconnect;
    if (add) {
      menuButton=document.createElement("button");
      menuButton.type="button";
      menuButton.className="side-small project-menu-button";
      menuButton.textContent="…";
      menuButton.dataset.projectMenu=id;
      menuButton.setAttribute("aria-haspopup","menu");
      menuButton.setAttribute("aria-controls","projectRowMenu");
      menuButton.setAttribute("aria-expanded","false");
      const showMenu=()=>projectActions.showMenu(id,menuButton,snapshot.projects.find(row=>row.id===id)?.missing);
      menuButton.onclick=showMenu;
      header.oncontextmenu=event=>{event.preventDefault();showMenu();};
      header.onkeydown=event=>{
        if (event.key==="ContextMenu" || (event.shiftKey && event.key==="F10")) {
          event.preventDefault();
          showMenu();
        }
      };
      header.append(add,menuButton);
      reconnect=document.createElement("button");
      reconnect.type="button";
      reconnect.className="side-small";
      reconnect.textContent="Locate missing folders…";
      reconnect.hidden=true;
      reconnect.onclick=()=>projectActions.inspect(id,"folders");
    }
    const children = document.createElement("div"), list = document.createElement("ul");
    children.className = "side-group-children";
    children.id = section ? "sideSection-"+crypto.randomUUID() : "sideGroup-"+(id || "unassigned");
    list.className = "side-session-list";
    const notice = document.createElement("p");
    notice.className = "side-muted";
    children.append(list,notice);
    if (reconnect) children.append(reconnect);
    group.append(header,children);
    button.setAttribute("aria-expanded","true");
    button.setAttribute("aria-controls",children.id);
    function setExpanded(expanded) {
      if (!expanded && children.contains(document.activeElement)) button.focus({preventScroll:true});
      button.setAttribute("aria-expanded",String(expanded));
      children.hidden = !expanded;
    }
    // Filtering must reveal matching chats without changing how the full list was folded.
    let historyExpanded = true, wasEmpty;
    const expanded = new Map();
    button.onclick = () => {
      if (filter) expanded.set(filter,children.hidden);
      else historyExpanded = children.hidden;
      setExpanded(children.hidden);
    };
    function showRows(empty,rows) {
      const counts=groupActivity(rows);
      const pending=rows.filter(needsConversationReview).length;
      // When only filed replies remain, the compact count opens that same scope.
      includeSections=!pending && !section;
      const total=includeSections ? matchingRows({reviewGroup:true,projectId:id,includeSections},false).length : pending;
      const reviewLabel=total+" to review"+(includeSections ? " in sections" : "");
      review.hidden=!total;
      group.toggleAttribute("data-all-pending",pending>0 && pending===rows.length);
      const summary=counts.map(([kind,count])=>count+" "+kind).concat(total ? [reviewLabel] : []).join(" · ");
      if (summary!==activity.dataset.summary) {
        activity.dataset.summary=summary;
        review.replaceChildren();
        if (total) {
          review.append(sidebarGlyph("icon-review"),String(total));
          review.title=reviewLabel;
          review.setAttribute("aria-label",reviewLabel);
        }
        activity.replaceChildren(...counts.map(([kind,count])=>{
          const label=document.createElement("span");
          label.dataset.kind=kind;
          label.textContent=count+" "+kind;
          return label;
        }));
        if (summary) button.setAttribute("aria-description",summary);
        else button.removeAttribute("aria-description");
      }
      if (!filter && empty !== wasEmpty) {
        wasEmpty = empty;
        historyExpanded = !empty;
      }
      setExpanded(filter ? expanded.get(filter) ?? true : historyExpanded);
    }
    return {group,header,button,add,menuButton,reconnect,name,children,list,notice,showRows};
  }
  function updateRows(list,rows,source="group") {
    // Keep controls connected during background refreshes so keyboard focus
    // and a pointer-down on a conversation survive metadata updates.
    const existing = new Map([...list.children].map(item=>[item.dataset.key,item]));
    const titles=rows.map(row=>row.title || "New conversation");
    const prefixes=conversationTitlePrefixes(titles), captions=sidebarCaptions(titles,true);
    for (const [index,row] of rows.entries()) {
      const activeList = !row.sessionId;
      const key = activeList ? String(row.windowId) : JSON.stringify([row.folder,row.treeId,row.sessionId,row.projectId,row.archived]);
      let item = existing.get(key);
      if (!item) {
        item = document.createElement("li");
        item.className = "side-scoped-row";
        item.dataset.key = key;
        const open = document.createElement("button"), name = document.createElement("span");
        open.type = "button";
        name.className = "side-title";
        open.append(name);
        if (row.archived) open.onclick=()=>openArchive({...row,matches:[]});
        else bindConversationLink(open,tab=>openActivity(activeList ? row : {...row,windowId:undefined},tab));
        item.append(open);
      }
      const open = item.firstElementChild, title = row.title || "New conversation";
      const name = open.querySelector(".side-title");
      setConversationTitle(name,title,prefixes.get(title),captions.get(title));
      open.querySelector(".filter-title-hit")?.remove();
      const query=source==="filter" && (temporaryRule || savedFilters.get(filter))?.title;
      if (query && captions.has(title) && !captions.get(title).toLowerCase().includes(query.toLowerCase())) {
        const terms=query.split(/\s+/).filter(Boolean).map(RegExp.escape);
        const fragment=document.createElement("small");
        fragment.className="filter-title-hit";
        appendSearchHighlights(fragment,title,new RegExp(terms.join("|"),"giu"));
        open.append(fragment);
      }
      open.setAttribute("aria-label",title);
      if (row.currentWindow) open.setAttribute("aria-current","true");
      else open.removeAttribute("aria-current");
      const skipped=source==="filter" && temporaryRule?.reviewGroup && skippedReviews.has(skipKey(row));
      const state=commandStates.get(activityKey(row));
      showSidebarStatus(open,state?.revision===row.updatedAt && state?.failed ? {...row,commandFailed:state.failed} : row,"",skipped ? "Skipped · still pending" : ["recent","filter"].includes(source) ? activityLocation(row,true) : pinLocation(row,row.projectId));
      if (row.archived) {
        open.setAttribute("aria-label","Preview archived chat "+title);
        open.title="Read only · "+title;
        const badge=document.createElement("small");
        badge.className="archived-result";
        open.querySelector(".archived-result")?.remove();
        badge.textContent="Archived · Preview";
        open.append(badge);
      }
      if (row.sessionId && !row.archived) {
        const actionState = JSON.stringify([row.projectId,row.folder,row.treeId,row.sessionId,title,row.pinned,
          row.updatedAt,row.reviewed,row.outcome,row.status,row.unread,row.section,row.sidebarProjectId]);
        if (item.dataset.actionState !== actionState) {
          setRowControl(item,actionsButton(row,source));
          item.dataset.actionState = actionState;
        }
      } else {
        item.querySelector(".side-row-tools")?.remove();
        delete item.dataset.actionState;
      }
      existing.delete(key);
      const next = list.children[index] || null;
      if (item !== next) {
        if (item.isConnected) list.moveBefore(item,next);
        else list.insertBefore(item,next);
      }
    }
    for (const item of existing.values()) item.remove();
  }
  function filingProject(row,owner) {
    return row.sidebarProjectId === null || projects.some(project=>project.id === row.sidebarProjectId) ? row.sidebarProjectId : owner;
  }
  function isLocalRow(row) {
    if (filter === "unread" && !localStatuses.get(row.sessionId)?.unread) return false;
    return row.pinned || (!row.section && filingProject(row,projectId) === projectId);
  }
  function pinLocation(row,owner=projectId) {
    if (!row.pinned) return "";
    const project = projects.find(project=>project.id === filingProject(row,owner));
    return row.section || project?.name || "Standalone chats";
  }
  function savedRows() {
    return [...(snapshot.unassigned || []),...snapshot.projects.flatMap(project=>project.sessions)];
  }
  function renderCriteria(rule) {
    const box=by("workspaceFilterCriteria"), label=document.createElement("strong");
    const status=Array.from(by("workspaceFilterStatus").options).filter(option=>[rule.status,...rule.statuses || []].includes(option.value)).map(option=>option.textContent).join(" or ");
    const project=projects.find(item=>item.id===rule.projectId)?.name;
    label.textContent=rule.reviewGroup ? rule.name :
      (status || "Any status")+" · "+(rule.projectId ? project || "Unavailable project" : "All projects")+
        (rule.title ? " · Title contains “"+rule.title+"”" : "")+
        [rule.scope==="archived" ? "Archived chats" : rule.scope==="inclusive" ? "Active and archived" : rule.scope==="folder" ?
          "Current folder" : "Active chats",rule.titleWords && "All words",rule.matchCase && "Match case",rule.wholeWord && "Whole word",
          temporaryRule && "Temporary changes"].filter(Boolean).map(value=>" · "+value).join("");
    box.replaceChildren(label);
    function broaden(name,next) {
      const button=document.createElement("button");
      button.type="button";
      button.className="side-small";
      button.textContent=name;
      if (next && name!=="Review pending") button.append(" ("+matchingRows(next,false).length+")");
      button.onclick=()=>{
        temporaryRule=next;
        onSnapshot();
        by("workspaceFilterBack").focus();
      };
      box.append(button);
    }
    if (rule.reviewGroup) {
      const rows=matchingRows(rule), at=rows.findIndex(row=>row.currentWindow);
      const unvisited=rows.filter(row=>!skippedReviews.has(skipKey(row)));
      label.textContent=unvisited.length+" remaining · "+(rows.length-unvisited.length)+" skipped";
      const ordered=rows.slice(at+1).concat(rows.slice(0,at+1));
      const current=rows[at], next=ordered.find(row=>row!==current && unvisited.includes(row)) || ordered[0];
      const visit=(row,target)=>openActivity(row,false,{target,title:current?.title,reviewScope:rule,skipped:[...skippedReviews]});
      function action(label,fn) {
        const button=document.createElement("button");
        button.className="side-small";
        button.type="button";
        button.textContent=label;
        button.onclick=async()=>{
          button.disabled=true;
          try { await fn(); }
          catch (error) { by("sideOrganizeStatus").textContent=error.message; }
          finally { button.disabled=false; }
        };
        box.append(button);
      }
      const back=()=>setFilter(rule.pendingRule?.id,rule.temporary ? rule.pendingRule : undefined);
      if (rule.pendingRule) action("Back to filter",back);
      else if (!rule.section) {
        const all={...rule,includeSections:true};
        const total=matchingRows(all).length;
        if (rule.includeSections || total>rows.length)
          action(rule.includeSections ? "Exclude section members" : "Include section members ("+total+")",
            ()=>setFilter("pending-group",{...rule,includeSections:!rule.includeSections}));
      }
      if (!current && next) action("Start review · "+next.title,()=>visit(next));
      if (current) {
        action("Skip",()=>{
          deferReview(current,true);
          if (next!==current) return visit(next);
          if (rule.section) showSection(rule.section); else back();
        });
        action(next===current ? "Mark reviewed" : "Mark reviewed & next",async()=>{
          const target=reviewTarget(current);
          await setReviewed(target,current.title,true);
          if (temporaryRule!==rule) return;
          const pending=matchingRows(rule);
          if (!pending.length) {
            if (rule.section) showSection(rule.section); else back();
          } else if (pending.some(row=>skipKey(row)===skipKey(next))) await visit(next,target);
        });
      }
      return;
    }
    if (savedFilters.get(filter)?.projectId!==undefined) {
      const edit=document.createElement("button");
      edit.type="button";
      edit.className="side-small";
      edit.textContent="Edit filter";
      edit.title="Edit the saved criteria. Temporary changes are excluded.";
      edit.onclick=()=>savedFilters.edit(filter);
      box.append(edit);
    }
    const pending=matchingRows(rule,false).filter(row=>!row.archived && needsConversationReview(row));
    if (pending.length) broaden("Review pending",{reviewGroup:true,pendingRule:rule,temporary:!!temporaryRule,name:rule.name+" · Review"});
    if (rule.status) broaden("Any status",{...rule,status:"",statuses:[]});
    if (rule.title) broaden("Any title",{...rule,title:""});
    if (rule.projectId) broaden("All projects",{...rule,projectId:""});
    if (temporaryRule) {
      const save=document.createElement("button");
      save.type="button";
      save.className="side-small";
      save.textContent="Save as new filter";
      save.onclick=()=>savedFilters.fork(temporaryRule);
      if (savedFilters.get(filter)?.projectId!==undefined) {
        const update=document.createElement("button");
        update.type="button";update.className="side-small";
        update.textContent="Update this filter";
        update.onclick=()=>savedFilters.update(filter,temporaryRule);
        box.append(update);
      }
      box.append(save);
      broaden("Restore filter");
      const original=savedFilters.get(filter);
      if (original) {
        const describe=item=>[item.title || "Any title",...([item.status,...(item.statuses || [])].map(x=>
          [...by("workspaceFilterStatus").options].find(o=>o.value===x)?.textContent || "Any status")),
          item.projectId && snapshot.projects.find(p=>p.id===item.projectId)?.name,matchingRows(item,false).length+" chats"].filter(Boolean).join(" · ");
        const hint=document.createElement("small");
        hint.hidden=true;
        const attach=(control,summary)=>{
          control.title=summary;
          control.onmouseenter=control.onfocus=()=>{hint.textContent=summary;hint.hidden=false;};
          control.onmouseleave=control.onblur=()=>{hint.hidden=true;};
        };
        attach(box.lastElementChild,"Restore · "+describe(rule)+" → "+describe(original));
        const update=[...box.children].find(button=>button.textContent==="Update this filter");
        if (update) attach(update,"Update · "+describe(original)+" → "+describe(rule));
        box.append(hint);
      }
    }
  }
  function matchingRows(rule,sort=true) {
    if (rule.pendingRule) return matchingRows(rule.pendingRule,sort).filter(row=>!row.archived && needsConversationReview(row));
    const rows=rule.scope==="archived" ? [] : filterConversationRows(savedRows(),snapshot.active).rows;
    if (rule.scope==="archived" || rule.scope==="inclusive")
      for (const row of snapshot.archived || []) rows.push({...row,archived:true});
    const matches=rows.filter(row=>matchesWorkspaceRule(row,rule,filingProject(row,row.projectId)));
    if (!sort) return matches;
    return matches.sort((a,b)=>(b.updatedAt || "").localeCompare(a.updatedAt || "") || (a.title || "").localeCompare(b.title || ""));
  }
  function destinations() {
    return {projectId,projects,sections:[...new Set([...namedSections,...savedRows().map(row=>row.section).filter(Boolean)])].sort((a,b)=>a.localeCompare(b))};
  }
  function render(filtered,localCount) {
    by("sideAllChatsFilter").hidden=filtered || filter!=="review";
    hierarchy.hidden = filtered;
    const rule = temporaryRule || savedFilters.get(filter);
    if (!filtered) by("sideHistoryHeading").textContent = rule?.name || (filter === "review" ? "Review activity" : filter === "unread" ? "Unread chats" : "All chats");
    const {rows:conversations,unreadCount,next} = filterConversationRows(savedRows(),snapshot.active,filter);
    unreadFilter.hidden = filtered || (filter !== "unread" && !unreadCount);
    if (filtered) { attachLocal(by("sideFilteredHistory")); return; }
    hierarchy.toggleAttribute("data-filtered",!!filter);
    by("sideAttentionReview").hidden = filter !== "review";
    by("sideSavedViews").hidden = !!rule || filter === "review";
    by("workspaceFilters").hidden = !!filter;
    library.hidden=!!filter;
    if (!filter) savedFilters.refreshCounts();
    by("workspaceFilterResults").hidden = !rule;
    if (rule) {
      attachLocal(by("sideSavedViews"));
      renderCriteria(rule);
      const rows = matchingRows(rule);
      updateRows(by("workspaceFilterChats"),rows,"filter");
      by("workspaceFilterEmpty").hidden = !!rows.length;
      return;
    }
    by("workspaceFilterChats").replaceChildren();
    by("sideUnreadCount").textContent = String(unreadCount);
    by("sideUnreadEmpty").hidden = filter !== "unread" || !!unreadCount;
    nextUnread.hidden = filter !== "unread" || !next;
    nextUnread.onclick = next ? () => openActivity(next) : null;
    const projectRows = new Map(snapshot.projects.map(project=>[project.id,project]));
    const all = [...projects.map(project=>({
      ...projectRows.get(project.id),id:project.id,name:project.name
    })),{id:null,name:"Standalone chats",sessions:snapshot.unassigned}];
    const byProject = new Map(), bySection = new Map();
    const pins = [];
    for (const row of conversations) {
      if (row.pinned) {
        if (!row.currentWorkspace || !by("sidePinnedList").querySelector('[data-session-id="'+CSS.escape(row.sessionId)+'"]')) pins.push(row);
        continue;
      }
      const groups = row.section ? bySection : byProject;
      const key = row.section || filingProject(row,row.projectId);
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    const sortRows = rows => rows.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned) || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    recent.hidden = !!filter;
    recent.toggleAttribute("data-empty",!conversations.some(row=>row.sessionId && !row.pinned));
    if (!filter && recent.open) {
      const latest = sortRows(conversations.filter(row=>row.sessionId && !row.pinned)).slice(0,8);
      updateRows(by("sideRecentChats"),latest,"recent");
      by("sideRecentsEmpty").hidden = !!latest.length;
    } else by("sideRecentChats").replaceChildren();
    by("sideNewSection").hidden = !!filter;
    const assigned = new Set(conversations.map(row=>row.section).filter(Boolean));
    if (!filter) for (const name of [...namedSections,...assigned]) if (!bySection.has(name)) bySection.set(name,[]);
    for (const [index,section] of [...bySection.keys()].sort((a,b)=>a.localeCompare(b)).entries()) {
      const state = sections.get(section) || createGroup(section,true);
      sections.set(section,state);
      state.group.hidden = false;
      state.name.textContent = section;
      state.button.title=section;
      state.button.setAttribute("aria-label",section);
      if (section.length>24) {
        const shorten=()=>{
          const first=document.createElement("span"), last=document.createElement("span");
          first.textContent=section.slice(0,-12);
          last.textContent=section.slice(-12);
          state.name.classList.add("section-short");
          state.name.replaceChildren(first,last);
        };
        state.button.onfocus=()=>{
          state.name.classList.remove("section-short");
          state.name.classList.add("full-section");
          state.name.textContent=section;
        };
        state.button.onblur=shorten;
        if (state.button!==document.activeElement) shorten();
      }
      state.list.setAttribute("aria-label",section+" conversations");
      const next = sectionGroups.children[index] || null;
      if (state.group !== next) {
        if (state.group.isConnected) sectionGroups.moveBefore(state.group,next);
        else sectionGroups.insertBefore(state.group,next);
      }
      const rows = bySection.get(section);
      if (!state.remove) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "side-small";
        remove.title = "Remove empty section";
        remove.setAttribute("aria-label","Remove empty section "+section);
        remove.append(sidebarGlyph("icon-delete"));
        remove.onclick = () => {
          localStorage.removeItem(sectionPrefix+section);
          namedSections.delete(section);
          onSnapshot();
          (newSection.offsetHeight ? newSection : by("newProject")).focus();
        };
        const file=document.createElement("button");
        file.type="button";
        file.className="side-small";
        file.textContent="Add chats";
        file.setAttribute("aria-label","Add chats to "+section);
        file.onclick=()=>chooseSectionChats(section);
        state.header.append(file,remove);
        state.file=file;
        state.remove = remove;
      }
      const duplicates=[...bySection.keys()].filter(name=>name!==section && name.trim().toLowerCase()===section.trim().toLowerCase());
      if (state.merge) state.merge.remove();
      if (duplicates.length && assigned.has(section)) {
        const merge=state.merge=document.createElement("button");
        merge.type="button";
        merge.className="side-small";
        merge.textContent="Merge into "+duplicates[0];
        merge.onclick=()=>{
          chooseSectionChats(duplicates[0]);
          const search=by("sectionChatSearch");
          search.value=section;
          search.oninput();
        };
        state.header.append(merge);
      }
      state.file.hidden=!!filter;
      state.remove.hidden = !!filter || assigned.has(section);
      state.notice.textContent = rows.length ? "" : assigned.has(section) ? "See these chats in Pinned." : "Use a chat’s menu to move it here.";
      state.showRows(false,conversations.filter(row=>row.section===section));
      updateRows(state.list,sortRows(rows));
    }
    for (const [name,state] of sections) if (!bySection.has(name)) {
      if (filter) state.group.hidden = true;
      else { state.group.remove(); sections.delete(name); }
    }
    const sectionList=by("sideSections");
    sectionList.hidden=!!filter && !bySection.size;
    // Unused sections live in Library. Keep populated sections available even when it is folded.
    if (!bySection.size && sectionList.parentElement!==library) library.append(sectionList);
    else if (bySection.size && sectionList.parentElement===library) by("workspaceProjects").before(sectionList);
    for (const [index,project] of all.entries()) {
      const state = states.get(project.id) || createGroup(project.id);
      states.set(project.id,state);
      if (state.name.textContent !== project.name) {
        // Treat each word as a unit at the line clamp. Keep the original
        // whitespace and full project name available to assistive technology.
        state.name.replaceChildren(...project.name.split(/(\s+)/).map(word=>{
          if (!word.trim()) return word;
          const part=document.createElement("span");
          part.textContent=word;
          return part;
        }));
        state.button.title = project.name;
        state.list.setAttribute("aria-label",project.name+" conversations");
        if (project.id) {
          labelProjectConversationButton(state.add,project.name);
          state.menuButton.title="Actions for project "+project.name;
          state.menuButton.setAttribute("aria-label",state.menuButton.title);
        }
      }
      const next = groups.children[index] || null;
      if (state.group !== next) {
        if (state.group.isConnected) groups.moveBefore(state.group,next);
        else groups.insertBefore(state.group,next);
      }
      const isCurrent = projectId === project.id;
      state.button.toggleAttribute("data-current-project",isCurrent && !!project.id);
      const filed = byProject.get(project.id) || [];
      state.group.hidden = filter ? !filed.length : project.id === null && !isCurrent && !filed.length;
      if (isCurrent) attachLocal(state.children);
      const rows = sortRows(filed.filter(row=>!isCurrent || !row.currentWorkspace ||
        ((filter || row.status) && !local.querySelector('button[data-session-id="'+CSS.escape(row.sessionId)+'"]'))));
      updateRows(state.list,rows);
      if (project.sessions) {
        const empty = !rows.length && !(isCurrent && localCount) && !project.missing?.length;
        // Keep the user's choice on refresh. Reconsider the default only when
        // the group gains its first conversation or loses its last one.
        state.showRows(empty,conversations.filter(row=>!row.section && filingProject(row,row.projectId)===project.id));
      }
      if (state.reconnect) {
        state.reconnect.hidden=!project.missing?.length;
        if (project.missing) projectActions.updateAvailability(project.id,project.missing);
      }
      state.notice.textContent = project.missing?.length ? "" :
        rows.length || (isCurrent && localCount) ? "" : project.sessions ? "No saved conversations." : "Loading…";
    }
    const ids = new Set(all.map(project=>project.id));
    for (const [id,state] of states) if (!ids.has(id)) {
      stickyProjects.unobserve(state.header);
      projectHeadingSize.unobserve(state.header);
      state.group.remove();
      states.delete(id);
    }
    updateRows(by("sideScopedPins"),sortRows(pins));
    const noPins = !pins.length && !by("sidePinnedList").childElementCount;
    const pinnedSection = by("sidePins");
    // Let the empty hint open on demand without changing the saved list preference.
    if (pinnedSection.hasAttribute("data-empty") !== noPins) {
      pinnedSection.toggleAttribute("data-empty",noPins);
      pinnedSection.open = !noPins && localStorage.getItem("codefactory.sidebar.expanded.sidePins") !== "false";
    }
    by("sidePinsEmpty").hidden = !noPins;
    pinnedSection.hidden = !!filter && noPins;
    revealCurrent();
  }
  return {setSetup,setWorkspace,refresh,setVisible,render,setReviewed,resumeReview,revealReviewFailure,previewResult,openActivity,
    peerTitles:target=>savedRows().filter(row=>row.sessionId!==target.sessionId && (row.projectId ?? null)===(target.projectId ?? projectId ?? null)).map(row=>row.title),
    status:id=>localStatuses.get(id),destinations,isLocalRow,pinLocation,searchQueue,createSection,
    reviewInfo(row) {
      const state=commandStates.get(activityKey(row)), key=skipKey(row);
      return {skipped:skippedReviews.has(key),commands:state?.revision===row.updatedAt && state?.failed,
        note:!row.reviewed && skipNotes.get(key) || ""};
    },
    reviewBadge(row) {
      const state=commandStates.get(activityKey(row));
      const count=state?.revision===row.updatedAt && state?.failed;
      return [skippedReviews.has(skipKey(row)) && "Skipped",count && (count===1 ? "1 command failed" : count+" commands failed")].filter(Boolean).join(" · ");
    },
    showSection,moveSection,sectionCount:name=>savedRows().filter(row=>row.section===name).length,
    savedFilters,
    saveTitleSearch:savedFilters.createTitle,saveMessageSearch:savedFilters.createMessage,
    showAll() { if (filter) setFilter(); },
    get unreadOnly() { return filter === "unread" || (temporaryRule || savedFilters.get(filter))?.status === "unread"; }};
}
