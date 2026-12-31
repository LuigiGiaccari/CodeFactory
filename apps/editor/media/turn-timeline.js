// Search retained chunks independently: an omitted middle must never form a synthetic line.
function jobFailureTarget(parts) {
  const diagnostic = /^\s*(?:FAIL(?:ED)?(?:[\s:]|$)|not ok\b|[✗✖×]\s|fatal\b|error\b|expected\b|assertion failed\b)|\b(?:[a-z]*Error|[a-z]*Exception):|\b(?:fatal )?error\s+[a-z]+\d+\b/i;
  let possible, last;
  for (const [partIndex,part] of parts.entries()) {
    for (const match of part.matchAll(/[^\r\n]+/g)) {
      const line=match[0].trim();
      if (!line) continue;
      // The same text can occur in an earlier progress message. Keep the
      // exact location of the chosen line, including any leading indentation.
      const offset=match.index+match[0].indexOf(line);
      if (diagnostic.test(line)) return {text:line.slice(0,1024),diagnostic:true,partIndex,offset};
      if (!possible && /\b(?:failed|fatal|error|exception)\b/i.test(line) && !/\b\d+\s+(?:failed|errors?)\b/i.test(line))
        possible={text:line.slice(0,1024),diagnostic:true,partIndex,offset};
      if (!possible) last={text:line.slice(-1024),diagnostic:false,partIndex,offset:offset+Math.max(0,line.length-1024)};
    }
  }
  return possible || last || {text:"",diagnostic:false};
}

if (typeof module !== "undefined") module.exports = {jobFailureTarget};

// Shared by the Desktop transcript and VS Code webview. Evidence is rendered
// as text, including command output that looks like HTML or Markdown.
function createWorkTimeline() {
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  const panel = node("details","","activity-timeline");
  panel.open = true;
  const heading = node("summary","Working");
  const list = node("div","","activity-steps");
  const current = node("div","","activity-current");
  current.hidden = true;
  panel.append(heading,list,current);
  const unresolved = new Set();
  const edited = new Set();
  const pending = new Map();
  let routine;
  function addRoutine(event) {
    if (!routine) {
      const details = node("details");
      const summary = node("summary");
      const items = node("ul");
      details.append(summary,items);
      list.append(details);
      routine = {summary,items,read:0,search:0};
    }
    routine[event.kind]++;
    const {read,search} = routine;
    routine.summary.textContent = [read && (read === 1 ? "1 file read" : read+" file reads"),
      search && (search === 1 ? "1 search" : search+" searches")].filter(Boolean).join(" · ");
    const verb = event.kind === "read" ? "Read file" : "Searched";
    routine.items.append(node("li",[verb,event.target].filter(Boolean).join(" · ")));
  }
  function disclosure(parent, label, content) {
    const details = node("details");
    details.append(node("summary",label));
    details.addEventListener("toggle",() => {
      if (details.open && details.childElementCount === 1) content(details);
    });
    parent.append(details);
  }
  function commandRow(command) {
    const row = node("div","","activity-command");
    const argv = [command.command,...command.args];
    const identity = JSON.stringify(argv);
    const failed = command.cancelled || command.timedOut || command.terminationSignal || command.exitCode !== 0;
    if (failed) {
      unresolved.add(identity);
      panel.open = true;
    } else unresolved.delete(identity);
    const status = command.cancelled ? "Cancelled" : command.timedOut ? "Timed out" :
      command.terminationSignal ? "Signal "+command.terminationSignal :
      Number.isInteger(command.exitCode) ? "Exit "+command.exitCode : "Exit code unavailable";
    const literal = argv.map(arg=>/^[\w./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ");
    const title = node("div",failed ? "Command failed" : "Ran command",failed ? "activity-error" : "");
    title.append(node("code",command.command),node("small",status));
    row.append(title);
    if (failed) {
      const {text,diagnostic} = jobFailureTarget([command.stderr || "",command.stdout || ""]);
      if (text) row.append(node("div",diagnostic ? text : "Output · "+text,"activity-diagnostic"));
    }
    disclosure(row,"Command and output",details=>{
      details.append(node("pre",literal));
      if (command.testedWorkspace) {
        const {head,files,complete}=command.testedWorkspace;
        details.append(node("small",[head && "Started on "+head,files.length+" changed paths",
          !complete && "Partial workspace observation"].filter(Boolean).join(" · ")));
        if (files.length) details.append(node("pre",files.map(file=>file.path).join("\n")));
      }
      for (const stream of ["stdout","stderr"]) {
        if (command[stream]) details.append(node("small",command.combinedOutput ? "Combined output" : stream),node("pre",command[stream]));
      }
      if (command.truncated) details.append(node("small","Output truncated"));
    });
    list.append(row);
  }
  function add(event, evidence) {
    if (event.kind === "resolved") {
      unresolved.delete(event.issue);
      return;
    }
    if (event.kind === "read" || event.kind === "search") {
      addRoutine(event);
      return;
    }
    routine = undefined;
    if (event.kind === "command" && evidence) commandRow(evidence);
    else if (event.kind === "edit" && evidence) {
      edited.add(evidence.path);
      const counts = event.lineChanges;
      const label = (evidence.observation ? "Observed " : "Edited ")+evidence.path+(counts ? "  +"+counts.added+" −"+counts.removed : "");
      disclosure(list,label,details=>{
        if (evidence.observation) details.append(node("p",evidence.observation));
        details.append(node("pre",evidence.patch));
      });
    } else if (event.kind === "approval") {
      list.append(node("div",event.label+" · "+event.outcome,"activity-decision"));
      pending.delete(event.id);
      status("");
    } else if (event.kind === "issue") {
      unresolved.add(event.issue);
      panel.open = true;
      list.append(node("div",[event.tool.replaceAll("_"," "),event.label].filter(Boolean).join(" · "),"activity-error"));
    } else if (event.kind === "update") list.append(node("p",event.label,"activity-update"));
    else if (event.kind === "tool") list.append(node("div",event.tool.replaceAll("_"," ")));
  }
  function status(text, needsDecision) {
    if (pending.size) text = "Waiting for approval · "+[...pending.values()].join(" · ");
    current.textContent = text || "";
    current.hidden = !text;
    if (needsDecision) panel.open = true;
  }
  function finish(outcome,ms) {
    pending.clear();
    status("");
    const seconds = Number.isFinite(ms) ? Math.round(ms/1000) : undefined;
    const time = seconds === undefined ? "" : seconds === 0 ? "<1s" :
      seconds < 60 ? seconds+"s" : Math.floor(seconds/60)+"m "+seconds%60+"s";
    const label = outcome === "failed" ? "Work failed" : outcome === "cancelled" ? "Work stopped" : "Worked";
    heading.textContent = [label+(time ? " for "+time : ""),edited.size && edited.size+(edited.size===1 ? " file edited" : " files edited"),
      unresolved.size && "Unresolved failure"].filter(Boolean).join(" · ");
    const keepOpen = outcome !== "complete" || unresolved.size > 0;
    if (!keepOpen && panel.contains(document.activeElement)) heading.focus({preventScroll:true});
    panel.open = keepOpen;
  }
  function waitForApproval({id,label}) {
    pending.set(id,label);
    status("",true);
  }
  return {panel,add,status,finish,waitForApproval};
}

function showRecordedActivity(article,work,end) {
  if (!work?.timeline?.length) return;
  const timeline = createWorkTimeline();
  for (const event of work.timeline) {
    let evidence;
    if (event.kind === "command") evidence = work.commands[event.command];
    if (event.kind === "edit") {
      const file = work.files[event.file];
      if (file) evidence = {path:file.path,patch:file.diffs[event.diff],observation:file.observations?.[event.diff]};
    }
    timeline.add(event,evidence);
  }
  timeline.finish(end?.outcome,work.elapsedMs);
  placeWorkTimeline(article,timeline.panel);
}

function placeWorkTimeline(article,panel) {
  const review = article.querySelector(":scope > .turn-work");
  if (review) {
    // When the work summary sits inside a timeline, the failed command can
    // already show this same diagnostic. Keep one copy and the jump button.
    const excerpt=review.querySelector(".work-diagnostic");
    if (excerpt && Array.from(panel.querySelectorAll(".activity-diagnostic"))
      .some(line=>line.textContent===excerpt.textContent)) excerpt.remove();
    panel.append(review);
  }
  const body = article.querySelector(".reply-markdown");
  if (body) body.before(panel);
  else article.append(panel);
}
