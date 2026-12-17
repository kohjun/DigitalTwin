import manifest from "../../../../../public/assets/props/catalog.json" with { type: "json" };

export const categories: Record<string,string> = {
  tables:"테이블", seating:"좌석", decor:"식물", bar:"바", stage:"무대", game:"게임",
};
export const catalog = manifest.entries.filter(item =>
  item.enabled && Object.hasOwn(categories,item.category) && item.glb === item.id + ".glb"
);
export type Product = typeof catalog[number];
export const maxAdditions = 60;
