import { describe, expect, it } from "vitest";

import {
  AUTOSAVE_SLOT,
  SAVE_FORMAT_VERSION,
  SaveStoreError,
  createIndexedDbSaveStore,
  createMemorySaveStore,
  isIndexedDbAvailable,
} from "../../src/persist/saveStore";

import {
  CAMPAIGN_SAVE_VERSION,
  CampaignSaveError,
  createCampaignProgress,
  createCampaignSave,
  deserializeCampaign,
  isCampaignSave,
  loadCampaign,
  parseCampaignSave,
  saveCampaign,
  serializeCampaign,
  storyFactsOf,
  type CampaignSave,
  type CampaignSaveInit,
} from "../../src/persist/campaign";
import { createCalendar } from "../../src/engine/calendar";
import { createCampaignMap } from "../../src/engine/campaignMap";
import { createCompany } from "../../src/engine/company";
import { createDepotInventory } from "../../src/engine/depot";
import { coord, coordKey } from "../../src/engine/grid";
import {
  asCompanyId,
  asContractId,
  asDispatchId,
  asMapTokenId,
  asPostId,
  asRegionId,
  asUnitId,
} from "../../src/engine/ids";
import { createPostAssignment, derivePostStats } from "../../src/engine/progression/posts";
import { createUnit } from "../../src/engine/unit";

import {
  CAMPAIGN_MIGRATIONS,
  SAVE_ENVELOPE_MIGRATIONS,
  SaveMigrationError,
  applyMigrations,
  defineMigrations,
  deserializeCampaignMigrated,
  loadCampaignMigrated,
  migrateCampaignPayload,
  migrateSaveEnvelope,
  readPayloadVersion,
  type MigrationTable,
} from "../../src/persist/migrations";

/* --------------------------------------------------------------------------
 * T100 — SaveStore + IndexedDB
 *
 * Pins the task's "done when": a **versioned** `SaveStore` interface, an
 * **IndexedDB** implementation and an **in-memory test double**.
 *
 * The in-memory double is exercised directly; the IndexedDB backend is driven
 * through a tiny fake `IDBFactory` below, so the async connection/transaction
 * plumbing is covered in Node without a browser or an `idb-keyval`-style
 * dependency.
 * ------------------------------------------------------------------------ */

/* --------------------------------------------------------------------------
 * Minimal fake IndexedDB (only the surface saveStore.ts touches)
 * ------------------------------------------------------------------------ */

type Handler = () => void;

class FakeRequest<T> {
  result: T | undefined;
  onsuccess: Handler | null = null;
  onerror: Handler | null = null;
  onupgradeneeded: Handler | null = null;
}

class FakeObjectStore {
  constructor(
    private readonly records: Map<string, Record<string, unknown>>,
    private readonly keyPath: string,
  ) {}

  put(value: Record<string, unknown>): FakeRequest<string> {
    const request = new FakeRequest<string>();
    queueMicrotask(() => {
      const key = String(value[this.keyPath]);
      this.records.set(key, value);
      request.result = key;
      request.onsuccess?.();
    });
    return request;
  }

  get(key: string): FakeRequest<unknown> {
    const request = new FakeRequest<unknown>();
    queueMicrotask(() => {
      request.result = this.records.get(key);
      request.onsuccess?.();
    });
    return request;
  }

  getKey(key: string): FakeRequest<string | undefined> {
    const request = new FakeRequest<string | undefined>();
    queueMicrotask(() => {
      request.result = this.records.has(key) ? key : undefined;
      request.onsuccess?.();
    });
    return request;
  }

  delete(key: string): FakeRequest<undefined> {
    const request = new FakeRequest<undefined>();
    queueMicrotask(() => {
      this.records.delete(key);
      request.result = undefined;
      request.onsuccess?.();
    });
    return request;
  }

  getAll(): FakeRequest<Record<string, unknown>[]> {
    const request = new FakeRequest<Record<string, unknown>[]>();
    queueMicrotask(() => {
      request.result = [...this.records.values()];
      request.onsuccess?.();
    });
    return request;
  }

  clear(): FakeRequest<undefined> {
    const request = new FakeRequest<undefined>();
    queueMicrotask(() => {
      this.records.clear();
      request.result = undefined;
      request.onsuccess?.();
    });
    return request;
  }
}

class FakeDatabase {
  private readonly stores = new Map<string, Map<string, Record<string, unknown>>>();
  readonly objectStoreNames = { contains: (name: string) => this.stores.has(name) };
  onversionchange: Handler | null = null;

  createObjectStore(name: string): void {
    this.stores.set(name, new Map());
  }

  transaction(name: string): { objectStore: (storeName: string) => FakeObjectStore } {
    let records = this.stores.get(name);
    if (records === undefined) {
      records = new Map();
      this.stores.set(name, records);
    }
    const target = records;
    return { objectStore: () => new FakeObjectStore(target, "slot") };
  }

  close(): void {
    // Nothing to release in the fake.
  }
}

class FakeIndexedDbFactory {
  private readonly databases = new Map<string, FakeDatabase>();

  open(name: string): FakeRequest<FakeDatabase> {
    const request = new FakeRequest<FakeDatabase>();
    queueMicrotask(() => {
      const existing = this.databases.get(name);
      if (existing !== undefined) {
        request.result = existing;
      } else {
        const database = new FakeDatabase();
        request.result = database;
        request.onupgradeneeded?.();
        this.databases.set(name, database);
      }
      request.onsuccess?.();
    });
    return request;
  }
}

function fakeFactory(): IDBFactory {
  return new FakeIndexedDbFactory() as unknown as IDBFactory;
}

/* --------------------------------------------------------------------------
 * In-memory backend
 * ------------------------------------------------------------------------ */

describe("createMemorySaveStore", () => {
  it("round-trips a payload and stamps version, label and clock", async () => {
    const store = createMemorySaveStore({ now: () => 1_700_000_000_000 });
    const saved = await store.save("alpha", { crowns: 12 }, { label: "First Company" });

    expect(saved).toEqual({
      version: SAVE_FORMAT_VERSION,
      savedAt: 1_700_000_000_000,
      label: "First Company",
      data: { crowns: 12 },
    });
    await expect(store.load<{ crowns: number }>("alpha")).resolves.toEqual(saved);
  });

  it("defaults the label to the slot and clones stored data", async () => {
    const store = createMemorySaveStore();
    const payload = { soldiers: [{ name: "Rifleman" }] };
    const saved = await store.save(AUTOSAVE_SLOT, payload);

    expect(saved.label).toBe(AUTOSAVE_SLOT);

    // Mutating the caller's object must not reach the stored record...
    payload.soldiers[0]!.name = "Lancer";
    const loaded = await store.load<typeof payload>(AUTOSAVE_SLOT);
    expect(loaded?.data).toEqual({ soldiers: [{ name: "Rifleman" }] });

    // ...nor must mutating a previously returned envelope reach the store.
    saved.data.soldiers.push({ name: "Dragoon" });
    expect((await store.load<typeof payload>(AUTOSAVE_SLOT))?.data).toEqual({
      soldiers: [{ name: "Rifleman" }],
    });
  });

  it("reports empty slots through load and has", async () => {
    const store = createMemorySaveStore();
    await expect(store.load("missing")).resolves.toBeNull();
    expect(await store.has("missing")).toBe(false);
    await store.save("present", 1);
    expect(await store.has("present")).toBe(true);
  });

  it("lists slots newest-first, breaking ties by name", async () => {
    let clock = 100;
    const store = createMemorySaveStore({ now: () => clock++ });
    await store.save("first", 1);
    await store.save("second", 2);
    await store.save("third", 3);

    const listed = await store.list();
    expect(listed.map((info) => info.slot)).toEqual(["third", "second", "first"]);
    expect(listed[0]).toEqual({
      slot: "third",
      version: SAVE_FORMAT_VERSION,
      savedAt: 102,
      label: "third",
    });
  });

  it("removes one slot and clears them all", async () => {
    const store = createMemorySaveStore();
    await store.save("a", 1);
    await store.save("b", 2);

    expect(await store.remove("a")).toBe(true);
    expect(await store.remove("a")).toBe(false);
    expect(await store.has("a")).toBe(false);
    expect(await store.has("b")).toBe(true);

    await store.clear();
    await expect(store.list()).resolves.toEqual([]);
    expect(await store.has("b")).toBe(false);
  });

  it("rejects blank slots and invalid format versions", async () => {
    const store = createMemorySaveStore();
    await expect(store.save("", {})).rejects.toMatchObject({ code: "invalid-slot" });
    await expect(store.save("   ", {})).rejects.toBeInstanceOf(SaveStoreError);
    await expect(store.load("")).rejects.toMatchObject({ code: "invalid-slot" });
    await expect(store.remove("")).rejects.toMatchObject({ code: "invalid-slot" });

    expect(() => createMemorySaveStore({ version: 0 })).toThrow(SaveStoreError);
    expect(() => createMemorySaveStore({ version: 1.5 })).toThrow(SaveStoreError);
  });

  it("closes cleanly", async () => {
    const store = createMemorySaveStore();
    await expect(store.close()).resolves.toBeUndefined();
    expect(store.backend).toBe("memory");
  });
});

/* --------------------------------------------------------------------------
 * IndexedDB backend
 * ------------------------------------------------------------------------ */

describe("createIndexedDbSaveStore", () => {
  it("round-trips a save through the object store", async () => {
    const store = createIndexedDbSaveStore({ factory: fakeFactory(), now: () => 500 });
    const saved = await store.save("slot-a", { gold: 7 }, { label: "Alpha" });

    expect(saved).toEqual({
      version: SAVE_FORMAT_VERSION,
      savedAt: 500,
      label: "Alpha",
      data: { gold: 7 },
    });
    await expect(store.load<{ gold: number }>("slot-a")).resolves.toEqual(saved);
    expect(await store.has("slot-a")).toBe(true);
    expect(store.backend).toBe("indexeddb");

    await store.close();
  });

  it("lists, removes and clears stored slots", async () => {
    const store = createIndexedDbSaveStore({ factory: fakeFactory(), now: () => 42 });
    await store.save("one", 1);
    await store.save("two", 2);

    expect((await store.list()).map((info) => info.slot)).toEqual(["one", "two"]);
    expect(await store.remove("one")).toBe(true);
    expect(await store.remove("one")).toBe(false);
    expect((await store.list()).map((info) => info.slot)).toEqual(["two"]);

    await store.clear();
    await expect(store.list()).resolves.toEqual([]);
    await store.close();
  });

  it("rejects a record written by a newer save format", async () => {
    const factory = fakeFactory();

    const writer = createIndexedDbSaveStore({ factory, version: 2 });
    await writer.save("future", { from: "v2" });
    await writer.close();

    const reader = createIndexedDbSaveStore({ factory, version: 1 });
    await expect(reader.load("future")).rejects.toMatchObject({ code: "version" });

    // Older-than-current records load untouched so migrations (T104) can run.
    await reader.save("current", { from: "v1" });
    await expect(reader.load("current")).resolves.toMatchObject({ version: 1 });
    await reader.close();
  });

  it("uses a named database and store", async () => {
    const factory = fakeFactory();
    const store = createIndexedDbSaveStore({
      factory,
      databaseName: "custom-db",
      storeName: "custom-saves",
      now: () => 1,
    });
    await store.save("only", true);
    expect(await store.load("only")).toMatchObject({ data: true });
    await store.close();
  });

  it("throws when IndexedDB is unavailable", () => {
    expect(isIndexedDbAvailable()).toBe(false);
    expect(() => createIndexedDbSaveStore()).toThrowError(/IndexedDB is not available/);
  });
});

/* --------------------------------------------------------------------------
 * T101 — Campaign save/load
 *
 * Pins the task's "done when": the whole campaign sandbox — **company**, **map**,
 * **contract** ledger and **seed/history** — round-trips through JSON and a
 * {@link SaveStore} slot, and every part is validated at the trust boundary.
 * ------------------------------------------------------------------------ */

/** One authored campaign: a company, a growing map, a clock and a ledger. */
function campaignInit(): CampaignSaveInit {
  const assignment = createPostAssignment({
    primaryPostId: asPostId("fusilier"),
    power: "france",
  });
  const unit = createUnit({
    id: asUnitId("unit-1"),
    name: "Cpl. Voss",
    power: "france",
    postId: asPostId("fusilier"),
    level: 1,
    at: coord(0, 0),
    stats: derivePostStats({ level: 1, assignment }),
  });

  const company = createCompany({
    id: asCompanyId("company-greycoats"),
    name: "The Greycoats",
    crowns: 480,
    honours: 3,
    roster: [{ unit, assignment, recruitedOnDay: 1 }],
    theatre: {
      day: 6,
      regionId: asRegionId("blackwood"),
      knownRegionIds: [asRegionId("sainte-colombe"), asRegionId("blackwood")],
    },
  });

  const map = createCampaignMap({
    width: 4,
    height: 4,
    placements: [
      {
        slot: coord(0, 0),
        marker: {
          id: asMapTokenId("start"),
          name: "Sainte-Colombe",
          terrain: "bridge",
          regionId: asRegionId("sainte-colombe"),
          treasure: [{ itemId: "powder-flask" }],
        },
      },
      {
        slot: coord(2, 1),
        marker: {
          id: asMapTokenId("blackwood"),
          name: "The Blackwood",
          terrain: "wood",
          regionId: asRegionId("blackwood"),
          treasure: [{ itemId: "forester-bow", nearTerrain: "wood" }],
        },
      },
    ],
    huntedSlots: [coordKey(coord(0, 0))],
  });

  const calendar = createCalendar({
    seed: "campaign-1815",
    day: 6,
    regionId: asRegionId("blackwood"),
    dispatches: [
      {
        id: asDispatchId("dispatch-forage"),
        contractId: asContractId("forage-the-valley"),
        unitIds: [asUnitId("unit-1")],
        dispatchedOnDay: 3,
        duration: 4,
      },
    ],
  });

  return {
    seed: "campaign-1815",
    company,
    map,
    calendar,
    inventory: createDepotInventory({ "water-canteen": 2, "powder-flask": 1 }),
    progress: createCampaignProgress({
      chapter: 2,
      activeContractId: "forage-the-valley",
      completedContractIds: ["break-the-bridge"],
    }),
    history: [
      { kind: "day-advanced", day: 3, days: 2 },
      { kind: "contract-completed", day: 3, contractId: asContractId("break-the-bridge") },
      { kind: "contract-accepted", day: 4, contractId: asContractId("forage-the-valley") },
      {
        kind: "detachment-sent",
        day: 4,
        dispatchId: asDispatchId("dispatch-forage"),
        contractId: asContractId("forage-the-valley"),
      },
      { kind: "marker-placed", day: 5, markerId: asMapTokenId("blackwood"), at: coord(2, 1) },
      { kind: "region-travelled", day: 6, regionId: asRegionId("blackwood") },
      { kind: "treasure-hunted", day: 6, at: coord(0, 0) },
    ],
  };
}

/** The error code a thrown {@link CampaignSaveError} carried, for compact asserts. */
function saveErrorCode(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof CampaignSaveError ? error.code : `unexpected: ${String(error)}`;
  }
}

describe("createCampaignSave", () => {
  it("round-trips the full company, map, contract and seed/history through JSON", () => {
    const save = createCampaignSave(campaignInit());

    expect(save.version).toBe(CAMPAIGN_SAVE_VERSION);
    expect(save.seed).toBe("campaign-1815");
    expect(save.company.roster).toHaveLength(1);
    expect(save.map.placements).toHaveLength(2);
    expect(save.calendar.dispatches[0]?.returnDay).toBe(7);
    expect(save.inventory).toEqual({ "water-canteen": 2, "powder-flask": 1 });
    expect(save.progress.completedContractIds).toEqual([asContractId("break-the-bridge")]);
    expect(save.history).toHaveLength(7);

    // serialize → JSON text → parse is an identity on a canonical campaign...
    const text = serializeCampaign(save);
    expect(deserializeCampaign(text)).toEqual(save);
    // ...and the serialisation itself is canonical/stable.
    expect(serializeCampaign(save)).toBe(text);
  });

  it("defaults an unstarted campaign and normalises its ledger", () => {
    const init = campaignInit();
    const minimal = createCampaignSave({
      seed: init.seed,
      company: init.company,
      map: init.map,
      calendar: init.calendar,
    });

    expect(minimal.inventory).toEqual({});
    expect(minimal.progress).toEqual({
      chapter: 0,
      activeContractId: null,
      completedContractIds: [],
      // T210 — a new campaign has not seen the first-run tutorial.
      tutorialSeen: false,
    });
    expect(minimal.history).toEqual([]);
    expect(parseCampaignSave(deserializeCampaign(serializeCampaign(minimal)))).toEqual(minimal);

    const progress = createCampaignProgress({
      completedContractIds: ["break-the-bridge", "break-the-bridge", "storm-the-farmhouse"],
    });
    expect(progress.completedContractIds).toEqual([
      asContractId("break-the-bridge"),
      asContractId("storm-the-farmhouse"),
    ]);
    expect(() => createCampaignProgress({ chapter: 99 })).toThrow(RangeError);
  });

  it("exposes the story facts the contract ledger feeds to the spine", () => {
    const save = createCampaignSave(campaignInit());
    expect(storyFactsOf(save.progress, save.company.theatre.day)).toEqual({
      completedContractIds: [asContractId("break-the-bridge")],
      day: 6,
    });
  });

  it("is deterministic: the same init serialises byte-identically", () => {
    const init = campaignInit();
    const first = createCampaignSave(init);
    const second = createCampaignSave(init);
    expect(serializeCampaign(first)).toBe(serializeCampaign(second));
    // Pure: building a save never mutates the source company.
    expect((init.company as CampaignSave["company"]).crowns).toBe(480);
  });
});

describe("parseCampaignSave — the trust boundary", () => {
  it("accepts a canonical save and rejects a future format", () => {
    const save = createCampaignSave(campaignInit());
    expect(parseCampaignSave(save)).toEqual(save);
    expect(parseCampaignSave(JSON.parse(JSON.stringify(save)))).toEqual(save);
    expect(isCampaignSave(save)).toBe(true);
    expect(isCampaignSave(null)).toBe(false);

    expect(saveErrorCode(() => parseCampaignSave({ ...save, version: 99 }))).toBe("version");
    expect(isCampaignSave({ ...save, version: 99 })).toBe(false);
  });

  it("reports the offending section for malformed payloads", () => {
    const save = createCampaignSave(campaignInit());

    expect(saveErrorCode(() => parseCampaignSave(null))).toBe("corrupt");
    expect(saveErrorCode(() => deserializeCampaign("{ not json"))).toBe("corrupt");
    expect(saveErrorCode(() => parseCampaignSave({ ...save, seed: "" }))).toBe("invalid-seed");
    expect(saveErrorCode(() => parseCampaignSave({ ...save, company: null }))).toBe(
      "invalid-company",
    );
    expect(saveErrorCode(() => parseCampaignSave({ ...save, map: null }))).toBe("invalid-map");
    expect(saveErrorCode(() => parseCampaignSave({ ...save, calendar: { seed: "" } }))).toBe(
      "invalid-calendar",
    );
    expect(saveErrorCode(() => parseCampaignSave({ ...save, inventory: { "not-kit": 1 } }))).toBe(
      "invalid-inventory",
    );
    expect(
      saveErrorCode(() =>
        parseCampaignSave({
          ...save,
          progress: { chapter: 2, activeContractId: "no-such-contract", completedContractIds: [] },
        }),
      ),
    ).toBe("invalid-progress");
    expect(
      saveErrorCode(() => parseCampaignSave({ ...save, history: [{ kind: "nonsense", day: 1 }] })),
    ).toBe("invalid-history");
  });
});

describe("campaign SaveStore round-trip", () => {
  it("saves and reloads a validated campaign in one slot", async () => {
    const store = createMemorySaveStore({ now: () => 42 });
    const save = createCampaignSave(campaignInit());

    const envelope = await saveCampaign(store, "alpha", save, { label: "The Greycoats" });
    expect(envelope.label).toBe("The Greycoats");
    expect(envelope.data).toEqual(save);

    expect(await loadCampaign(store, "alpha")).toEqual(save);
    expect(await loadCampaign(store, "missing")).toBeNull();
    expect((await store.list()).map((info) => info.slot)).toEqual(["alpha"]);
    await store.close();
  });

  it("rejects a stored payload that is not a campaign", async () => {
    const store = createMemorySaveStore();
    await store.save("broken", { version: CAMPAIGN_SAVE_VERSION, seed: 1 });

    await expect(loadCampaign(store, "broken")).rejects.toBeInstanceOf(CampaignSaveError);
    await expect(loadCampaign(store, "broken")).rejects.toMatchObject({
      code: "invalid-company",
    });
    await store.close();
  });
});

/* --------------------------------------------------------------------------
 * T104 — Error boundary + save migrations
 *
 * Pins the "done when": **graceful failures** (an error boundary, covered in
 * `tests/unit/errorBoundary.test.ts`) and **versioned save migrations**. The
 * registered tables ship empty at the v1 baseline, so the machinery is
 * exercised here with a synthetic v1 → v2 → v3 chain, then confirmed against a
 * real campaign.
 * ------------------------------------------------------------------------ */

/** The error code a thrown {@link SaveMigrationError} carried, for compact asserts. */
function migrationErrorCode(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof SaveMigrationError ? error.code : `unexpected: ${String(error)}`;
  }
}

/** A three-step synthetic table used to prove the ordering/versioning rules. */
function migrationChain(): MigrationTable {
  return defineMigrations("test save", [
    {
      from: 1,
      to: 2,
      summary: "introduce Crowns",
      migrate: (payload) => ({ ...payload, crowns: 0 }),
    },
    {
      from: 2,
      to: 3,
      summary: "rename crowns to gold",
      migrate: (payload) => {
        const { crowns, ...rest } = payload;
        return { ...rest, gold: crowns };
      },
    },
  ]);
}

describe("applyMigrations", () => {
  it("is an identity for a payload already at the target version", () => {
    const payload = { version: 1, seed: "campaign-1815" };
    const result = applyMigrations(payload, { table: migrationChain(), target: 1 });
    expect(result.migrated).toBe(false);
    expect(result.applied).toEqual([]);
    expect(result.fromVersion).toBe(1);
    expect(result.toVersion).toBe(1);
    expect(result.payload).toBe(payload);
  });

  it("runs every step in order and stamps the version after each one", () => {
    const result = applyMigrations(
      { version: 1, seed: "campaign-1815" },
      { table: migrationChain(), target: 3 },
    );

    expect(result.migrated).toBe(true);
    expect(result.fromVersion).toBe(1);
    expect(result.toVersion).toBe(3);
    expect(result.applied.map((step) => `${step.from}->${step.to}`)).toEqual(["1->2", "2->3"]);
    expect(result.payload).toEqual({ version: 3, seed: "campaign-1815", gold: 0 });
  });

  it("never mutates the input payload", () => {
    const payload = { version: 1, seed: "campaign-1815" };
    applyMigrations(payload, { table: migrationChain(), target: 3 });
    expect(payload).toEqual({ version: 1, seed: "campaign-1815" });
  });

  it("starts a partial chain from the record's own version", () => {
    const result = applyMigrations(
      { version: 2, seed: "campaign-1815", crowns: 12 },
      { table: migrationChain(), target: 3 },
    );
    expect(result.applied.map((step) => step.from)).toEqual([2]);
    expect(result.payload).toEqual({ version: 3, seed: "campaign-1815", gold: 12 });
  });

  it("rejects corrupt and future records", () => {
    const table = migrationChain();
    expect(migrationErrorCode(() => applyMigrations(null, { table, target: 3 }))).toBe("corrupt");
    expect(migrationErrorCode(() => applyMigrations({ seed: "x" }, { table, target: 3 }))).toBe(
      "corrupt",
    );
    expect(migrationErrorCode(() => applyMigrations({ version: 0 }, { table, target: 3 }))).toBe(
      "corrupt",
    );
    expect(migrationErrorCode(() => applyMigrations({ version: 9 }, { table, target: 3 }))).toBe(
      "newer-version",
    );
    expect(() => applyMigrations(null, { table, target: 3 })).toThrow(/not a JSON object/);
  });

  it("rejects a version with no registered step", () => {
    const gapped: MigrationTable = [
      { from: 2, to: 3, summary: "gap", migrate: (payload) => payload },
    ];
    expect(
      migrationErrorCode(() => applyMigrations({ version: 1 }, { table: gapped, target: 3 })),
    ).toBe("no-migration");
  });

  it("rejects a step that returns a non-object", () => {
    const bad: MigrationTable = [
      {
        from: 1,
        to: 2,
        summary: "break it",
        migrate: () => null as unknown as Record<string, unknown>,
      },
    ];
    expect(
      migrationErrorCode(() => applyMigrations({ version: 1 }, { table: bad, target: 2 })),
    ).toBe("corrupt");
  });

  it("reads a version field or explains what is wrong", () => {
    expect(readPayloadVersion({ version: 4 })).toBe(4);
    expect(() => readPayloadVersion({})).toThrow(RangeError);
    expect(() => readPayloadVersion([])).toThrow(RangeError);
  });
});

describe("defineMigrations", () => {
  it("accepts a contiguous, one-step-at-a-time table", () => {
    const table = migrationChain();
    expect(table.map((step) => step.from)).toEqual([1, 2]);
    expect(Object.isFrozen(table)).toBe(true);
    expect(SAVE_ENVELOPE_MIGRATIONS).toEqual([]);
    expect(CAMPAIGN_MIGRATIONS).toEqual([]);
  });

  it("rejects gaps, duplicates and non-sequential jumps at construction", () => {
    const noop = (payload: Record<string, unknown>) => payload;
    expect(() =>
      defineMigrations("t", [{ from: 1, to: 3, summary: "jump", migrate: noop }]),
    ).toThrow(/exactly one version/);
    expect(() =>
      defineMigrations("t", [
        { from: 1, to: 2, summary: "a", migrate: noop },
        { from: 1, to: 2, summary: "duplicate", migrate: noop },
      ]),
    ).toThrow(/more than one migration/);
    expect(() =>
      defineMigrations("t", [
        { from: 1, to: 2, summary: "a", migrate: noop },
        { from: 3, to: 4, summary: "gap", migrate: noop },
      ]),
    ).toThrow(/every version needs a step/);
  });
});

describe("campaign migrations", () => {
  it("passes a current-version campaign through unchanged", () => {
    const save = createCampaignSave(campaignInit());
    expect(migrateCampaignPayload(save)).toEqual(save);
    expect(migrateCampaignPayload(save).version).toBe(CAMPAIGN_SAVE_VERSION);
  });

  it("rejects a campaign from a newer format", () => {
    const save = createCampaignSave(campaignInit());
    expect(migrationErrorCode(() => migrateCampaignPayload({ ...save, version: 99 }))).toBe(
      "newer-version",
    );
  });

  it("loads and parses a campaign through the migration-aware path", async () => {
    const store = createMemorySaveStore();
    const save = createCampaignSave(campaignInit());
    await store.save("alpha", save, { label: "The Greycoats" });

    await expect(loadCampaignMigrated(store, "alpha")).resolves.toEqual(save);
    await expect(loadCampaignMigrated(store, "missing")).resolves.toBeNull();
    await store.close();
  });

  it("parses JSON through the migration-aware path", () => {
    const save = createCampaignSave(campaignInit());
    expect(deserializeCampaignMigrated(serializeCampaign(save))).toEqual(save);
    expect(() => deserializeCampaignMigrated("{ not json")).toThrow(CampaignSaveError);
  });
});

describe("save envelope migrations", () => {
  it("carries a current envelope through unchanged", () => {
    const envelope = { version: SAVE_FORMAT_VERSION, savedAt: 7, label: "Alpha", data: { x: 1 } };
    expect(migrateSaveEnvelope(envelope)).toEqual(envelope);
  });
});
