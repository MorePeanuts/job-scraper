import { lookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
/** Refuse mixed public/private answers. Run on every redirect and again at connect time. */
export async function resolvePublic(host: string) {
  const rows = await lookup(host.replace(/^\[|\]$/g, ""), { all: true });
  if (
    !rows.length ||
    rows.some((r) => ipaddr.process(r.address).range() !== "unicast")
  )
    throw new Error("禁止访问非公网地址");
  return rows;
}

export const safeLookup: LookupFunction = (host, options, done) => {
  resolvePublic(host).then(
    (rows) => {
      if (options.all) done(null, rows);
      else done(null, rows[0].address, rows[0].family);
    },
    (error) => done(error, ""),
  );
};
