export async function costCommand(engine, values) {
  const context = {workspace:values.workspace, sessionId:values.session};
  if (!context.sessionId) throw Error("Choose a conversation with --session.");
  let cost = await engine.conversationCost(context);
  if (values.budget !== undefined) {
    let next = null;
    if (values.budget !== "off") {
      const match = /^([a-z]{3})\s+(\d+(?:\.\d+)?)$/i.exec(values.budget.trim());
      if (!match) throw Error('Use --budget "USD 1.50" with a currency and positive amount, or --budget off.');
      next = {currency:match[1], amount:Number(match[2])};
    }
    await engine.setConversationBudget({...context,budget:next,previousBudget:cost.budget ?? null});
    cost = await engine.conversationCost(context);
  }
  if (values.json) return JSON.stringify(cost);
  const limit = cost.budget;
  if (!limit) return cost.display + "\nConversation budget: unlimited";
  const spent = cost.currencies.find(group => group.currency === limit.currency)?.total;
  return cost.display + "\nConversation budget: " + limit.currency + " " + limit.amount +
    (spent !== undefined ? " (" + limit.currency + " " + spent + " recorded)" : " (no charges recorded in " + limit.currency + ")");
}
