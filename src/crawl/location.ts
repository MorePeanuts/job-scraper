import { createRequire } from "node:module";

const data: Record<string, Record<string, string>> = createRequire(
  import.meta.url,
)("china-area-data");
const districts = new Map<string, string>();
const aliases = new Map<string, string>();
const names = (s: string) =>
  [
    ...new Set([
      s,
      s.replace(
        /(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|省|市|区|县)$/,
        "",
      ),
    ]),
  ].filter((n) => n.length > 1);

function add(alias: string, path: string) {
  aliases.set(
    alias,
    aliases.has(alias) && aliases.get(alias) !== path ? "" : path,
  );
}
for (const [pid, province] of Object.entries(data[86])) {
  const provinces = names(province);
  for (const p of provinces) add(p, province);
  for (const [cid, city] of Object.entries(data[pid] || {})) {
    const direct =
      city === "市辖区" || city === "县" || city.includes("直辖县级");
    const cities = direct ? [""] : names(city);
    const path = direct ? province : province + "/" + city;
    for (const p of ["", ...provinces]) {
      for (const c of cities) {
        if (!direct) add(p + c, path);
        for (const district of Object.values(data[cid] || {})) {
          if (district === "市辖区") continue;
          for (const d of names(district)) {
            if (p || c) add(p + c + d, path + "/" + district);
            // Some job boards omit the prefecture in province + county addresses.
            // Only fill it if there is exactly one path and no exact city match.
            if (p && !direct) {
              const k = p + d,
                full = path + "/" + district;
              districts.set(
                k,
                districts.has(k) && districts.get(k) !== full ? "" : full,
              );
            }
          }
        }
      }
    }
  }
}

// No guessing districts, or mapping an ambiguous city to the first occurrence.
// Preserve unknown places so they are visible to reviewers and exports.
export function normalizeLocation(input: string): string {
  return [
    ...new Set(
      input
        .split(/[,，、;；\n]/)
        .map((place) => {
          const key = place.replace(/^中国/, "").replace(/[\s/·-]/g, "");
          return (aliases.get(key) ?? districts.get(key)) || place.trim();
        })
        .filter(Boolean),
    ),
  ].join("，");
}
