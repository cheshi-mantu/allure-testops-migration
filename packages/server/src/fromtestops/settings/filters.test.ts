import { describe, expect, it } from "vitest";
import { decodeBody, hasIds } from "./filters.js";
import { differences, isAbsent, planKeyed, same, type ProjectCopy } from "./plan.js";
import { HttpError } from "../../http/httpClient.js";

describe("ids in AQL", () => {
  it.each(['cf[12] = "Cart"', "cfv in [1, 2]", "layer = 5", "id = 100", "status not in [3]", 'name ~= "a" and role[4] = "jane"'])("finds them in %s", (aql) => {
    expect(hasIds(aql)).toBe(true);
  });
  it.each(['tag = "smoke"', 'cf["Component"] = "Cart"', "createdDate >= 1700000000000", 'name = "layer = 5"', 'layer = "API" and automated = true', ""])("leaves %s alone", (aql) => {
    expect(hasIds(aql)).toBe(false);
  });
});

describe("filter conditions", () => {
  it("are read from base64, and refused when they are something else", () => {
    expect(decodeBody(Buffer.from('[{"id":"name","value":"Zahlung über Karte"}]').toString("base64"))).toEqual([{ id: "name", value: "Zahlung über Karte" }]);
    expect(decodeBody("not json")).toBeNull();
    expect(decodeBody(Buffer.from('{"a":1}').toString("base64"))).toBeNull();
  });
});

describe("comparing settings", () => {
  it("ignores the order of keys and empty values", () => {
    expect(same({ a: 1, b: null }, { a: 1 })).toBe(true);
    expect(same({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(same([1, 2], [2, 1])).toBe(false);
    expect(differences({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 })).toEqual(["b"]);
  });

  it("knows a missing endpoint from a server that did not route the request", () => {
    expect(isAbsent(new HttpError("x", 404, "http://example.com", ""))).toBe(true);
    expect(isAbsent(new HttpError("x", 500, "http://example.com", ""))).toBe(false);
    expect(isAbsent(new Error("x"))).toBe(false);
  });
});

describe("planning entries with a key", () => {
  type Item = { key: string; value: number };
  const plan = (fresh: boolean, source: Item[], target: Item[], create: (item: Item) => Promise<unknown> = async () => undefined, reload?: () => Promise<Item[]>, update: (item: Item) => Promise<unknown> = async () => undefined) =>
    planKeyed({ fresh } as ProjectCopy, {
      what: "entry",
      source,
      target,
      sourceKey: (item) => item.key,
      targetKey: (item) => item.key,
      sourceFields: (item) => ({ value: item.value }),
      targetFields: (item) => ({ value: item.value }),
      create,
      update,
      remove: async () => undefined,
      reload,
    });

  it("removes extra entries only from a project the run created", () => {
    const source = [{ key: "a", value: 1 }, { key: "b", value: 2 }, { key: "c", value: 3 }];
    const target = [{ key: "a", value: 1 }, { key: "b", value: 5 }, { key: "extra", value: 1 }];
    expect(plan(false, source, target).map((action) => action.kind)).toEqual(["same", "update", "create"]);
    expect(plan(true, source, target).map((action) => action.kind)).toEqual(["same", "update", "create", "remove"]);
  });

  it("takes an entry that appeared after a failed creation for created, and completes it", async () => {
    const updated: Item[] = [];
    const failing = async () => Promise.reject(new Error("500"));
    const [found] = plan(false, [{ key: "a", value: 1 }], [], failing, async () => [{ key: "a", value: 9 }], async (item) => updated.push(item));
    await found!.run!();
    expect(updated).toEqual([{ key: "a", value: 1 }]);
    const [missing] = plan(false, [{ key: "a", value: 1 }], [], failing, async () => []);
    await expect(missing!.run!()).rejects.toThrow("500");
  });
});
