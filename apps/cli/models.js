const tierLabels = { free: "Free", paid: "Paid", unknown: "Price unknown" };

export async function listOrStarModels(engine, { workspace, star, unstar, tier, favorites, json }) {
  if (star !== undefined || unstar !== undefined) {
    if (star !== undefined && unstar !== undefined) throw new Error("Choose either --star or --unstar.");
    if (tier !== undefined || favorites) throw new Error("Use model filters when listing models.");
    const id = star ?? unstar;
    const favorite = star !== undefined;
    const ids = await engine.setModelFavorite({ workspace, id, favorite });
    if (json) return ids;
    return favorite ? "★ Starred " + id : "☆ Unstarred " + id;
  }

  if (tier !== undefined && !Object.hasOwn(tierLabels, tier)) {
    throw new Error("Choose a model tier of free, paid or unknown.");
  }
  if (json && !favorites && tier === undefined) return engine.models();
  const starred = new Set(favorites || !json ? await engine.favoriteModels({ workspace }) : []);
  const models = engine.modelCatalog().filter(model =>
    (tier === undefined || model.priceTier === tier) && (!favorites || starred.has(model.id)));
  if (json) return models.map(model => model.id);

  const byId = new Map(models.map(model => [model.id, model]));
  const first = Array.from(starred, id => byId.get(id)).filter(Boolean);
  const rows = first.concat(models.filter(model => !starred.has(model.id)));
  if (!rows.length) return "No models match these filters.";
  return rows.map(({ id, displayName, priceTier, description }) => {
    const label = displayName === id ? id : displayName + " (" + id + ")";
    return (starred.has(id) ? "★ " : "☆ ") + label + " [" + tierLabels[priceTier] + "]\n  " + description;
  }).join("\n");
}
