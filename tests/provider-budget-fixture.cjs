module.exports = function budgetFixture() {
  let spent = 3.75;
  return {
    respond(req,res) {
      if (req.method !== "GET" || req.url !== "/api/svc/v1/llm-gateway/budgets/my-usage") return false;
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({matched:[{entities:[{periods:{cost_per_month:{limit:200,used:spent}}}]}]}));
      return true;
    },
    async verify(frame) {
      const balance = frame.locator("#providerBudgetText");
      await balance.filter({hasText:/196[.,]25/}).waitFor();
      spent = 7.5;
      await frame.locator("#refreshProviderBudget").click();
      await balance.filter({hasText:/192[.,]50/}).waitFor();
    },
  };
};
