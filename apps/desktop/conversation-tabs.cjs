// Use the same guards when drawing a preview and immediately before disposal.
function closeOptions(tab,{current,updating,queued,editing}) {
  const closeBlock = current ? "Current tab" : tab.status ||
    (tab.running ? "Running" : updating || !tab.closeToken ? "Tab is updating" :
      queued ? "Queued follow-up" : tab.draft || editing ? "Unsent draft" : undefined);
  const finishedBlock = closeBlock || (!tab.sessionId ? "New chat" :
    tab.markedUnread || Number.isSafeInteger(tab.unreadIndex) ? "Unread reply" :
    tab.outcome !== "complete" ? "No completed reply" : !tab.reviewed ? "Needs review" : undefined);
  return {closeBlock,finishedBlock};
}

function backgroundTargets(localTabs,{tokens,finished},describe) {
  if (!Array.isArray(tokens) || !tokens.length || tokens.length>localTabs.length ||
      (finished !== true && tokens.length !== 1)) return [];
  const requested = new Set(tokens);
  const targets = localTabs.filter(tab=>tab.closeToken && requested.has(tab.closeToken) &&
    !tab.contents.isDestroyed() && !describe(tab)[finished === true ? "finishedBlock" : "closeBlock"]);
  // Never apply just part of a stale confirmation.
  return targets.length === tokens.length ? targets : [];
}

module.exports = {closeOptions,backgroundTargets};
