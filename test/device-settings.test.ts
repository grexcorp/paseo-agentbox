// This device's own settings (`deviceSettings` in client/nav.tsx): written one value at a time through one helper
// (`useDeviceSetting` in client/settings-store.ts), on the document as stored. Invariant G4.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import {
  deviceSettings,
  deviceValue,
  deviceWriteStep,
  heldChange,
  MAX_DEVICE_KEYS,
  withDeviceValue,
  type DeviceDocument,
  type DeviceKey,
} from "../client/nav";
import { setCollapsed } from "../client/collapsed";
import { propertyOptions } from "./property";

const params = propertyOptions({ seed: 20261215, numRuns: 400 });
const ROOT = join(import.meta.dirname, "..");

/** A stored document as another version of the plugin, or another app, may have left it: odd values in the known keys, unknown keys. */
const anyStored = fc.record(
  {
    introDone: fc.constantFrom<unknown>(true, false, "yes", 1, null),
    collapsedGroups: fc.array(
      fc.oneof(
        fc.record({ host: fc.constantFrom("h1", "h2"), section: fc.constantFrom("other", "g1") }),
        fc.record({ host: fc.constantFrom("h1"), section: fc.constantFrom("other"), extra: fc.integer() }),
        fc.constantFrom<unknown>("odd", 7, null, { host: "h1", section: "Bad" }),
      ),
      { maxLength: 5 },
    ),
    connectionsView: fc.constantFrom<unknown>("list", "map", "grid", 7),
    futureField: fc.oneof(
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(fc.integer()),
      fc.record({ kept: fc.string(), n: fc.integer() }),
    ),
  },
  { requiredKeys: [], noNullPrototype: true },
);
const anyChange = fc.oneof(
  fc.record({ key: fc.constant<DeviceKey>("introDone"), value: fc.boolean() }),
  fc.record({
    key: fc.constant<DeviceKey>("collapsedGroups"),
    value: fc.constantFrom([], [{ host: "h1", section: "g1" }]),
  }),
);

test("G4: the device settings stay on this device: their document is one of the device, never of the host", () => {
  assert.equal(deviceSettings.scope, "device");
});

test("a device setting is written alone, on the document as stored: every other value, known or not, odd or not, stays as it was", () => {
  fc.assert(
    fc.property(anyStored, anyChange, (stored, { key, value }) => {
      // Read as stored: nothing is coerced or dropped by the document's own schema.
      const read = deviceSettings.schema.parse(stored) as DeviceDocument;
      assert.deepEqual(read, stored);
      const written = withDeviceValue(read, key, value as never);
      assert.deepEqual(written, { ...stored, [key]: value });
      assert.deepEqual(deviceValue(written, key), value);
    }),
    params,
  );
});

test("odd documents: a value that does not fit reads as its default but is not written back; an odd folded section is dropped alone", () => {
  const odd = {
    introDone: "yes",
    collapsedGroups: [{ host: "h1", section: "other" }, { host: "h1", section: "other", extra: 1 }, "x"],
    // Written by a version whose Connections was a tab with a list and a map: kept, never read.
    connectionsView: "map",
    futureField: { kept: true },
  };
  assert.equal(deviceValue(odd, "introDone"), false);
  assert.deepEqual(deviceValue(odd, "collapsedGroups"), [{ host: "h1", section: "other" }]);
  assert.deepEqual(withDeviceValue(odd, "introDone", true), { ...odd, introDone: true });
  // A document that is no object at all cannot be read, so nothing is written over it.
  for (const broken of ["text", [1, 2], 3, null])
    assert.equal(deviceSettings.schema.safeParse(broken).success, false, String(broken));
  // Nor is one past its cap of keys, refused before any is read.
  const huge = Object.fromEntries(Array.from({ length: MAX_DEVICE_KEYS + 1 }, (_, i) => [`k${i}`, i]));
  assert.equal(deviceSettings.schema.safeParse(huge).success, false);
});

test("one helper writes the device settings: every tab goes through it, it says once when a change cannot be saved and keeps it for the page", () => {
  const files = readdirSync(join(ROOT, "client")).map(
    (f) => [`client/${f}`, readFileSync(join(ROOT, "client", f), "utf8")] as const,
  );
  const using = (pattern: RegExp) =>
    files
      .filter(([, code]) => pattern.test(code))
      .map(([f]) => f)
      .sort();
  assert.deepEqual(using(/useSettings\(deviceSettings\)/), ["client/settings-store.ts"]);
  assert.deepEqual(using(/import \{[^}]*\bdeviceSettings\b[^}]*\} from/), ["client/settings-store.ts"]);
  assert.deepEqual(using(/useDeviceSetting\(/), [
    "client/boxes-screen.tsx",
    "client/overview.tsx",
    "client/sb-threads-screen.tsx",
    "client/sign-in.ts",
  ]);
  const store = readFileSync(join(ROOT, "client/settings-store.ts"), "utf8");
  const start = store.indexOf("export function useDeviceSetting<");
  assert.ok(start >= 0);
  const hook = store.slice(start, store.indexOf("\nexport ", start + 1));
  assert.match(hook, /const update = useSettingsUpdater<DeviceDocument>\(device\);/);
  // Only its own key, on the latest stored document.
  assert.match(hook, /update\(\(stored\) => withDeviceValue\(stored, key, change\(deviceValue\(stored, key\)\)\)\)/);
  // Kept for this page at once; said once, in one sentence, when it could not be saved.
  assert.match(hook, /setKept\(\{ value: change\(value\) \}\)/);
  assert.match(
    hook,
    /const unsaved = \(\) => \{\s*if \(told\.current \|\| quiet\) return;\s*told\.current = true;\s*toast\.error\(DEVICE_TEXTS\.unsaved\);/,
  );
  assert.match(hook, /\.then\(\(saved\) => \{\s*if \(!saved\) unsaved\(\);/);
  // While the document loads a change is held, never said to be lost; once it is ready the held change is written.
  assert.match(hook, /const step = deviceWriteStep\(device\.status\);/);
  assert.match(
    hook,
    /if \(step === "hold"\) \{\s*pending\.current = heldChange\(pending\.current, change\);\s*return;/,
  );
  assert.match(
    hook,
    /if \(step === "write" && stored !== null\) \{\s*setKept\(\{ value: held\(stored\) \}\);\s*write\(held\);/,
  );
});

test("a change made while the device settings load is held, then written once on the document as stored; only a document that cannot be read or a failed save is said", () => {
  assert.equal(deviceWriteStep("loading"), "hold");
  assert.equal(deviceWriteStep("ready"), "write");
  assert.equal(deviceWriteStep("error"), "unsaved");
  assert.equal(deviceWriteStep("invalid"), "unsaved");
  // Two sections folded while it loads: both stay folded, on top of what was stored, in one write.
  const stored = { collapsedGroups: [{ host: "h1", section: "g0" }], connectionsView: "map", futureField: 1 };
  let held = heldChange(null, (list: ReturnType<typeof deviceValue<"collapsedGroups">>) =>
    setCollapsed(list, "h1", "g1", true),
  );
  held = heldChange(held, (list) => setCollapsed(list, "h1", "g2", true));
  const written = withDeviceValue(stored, "collapsedGroups", held(deviceValue(stored, "collapsedGroups")));
  assert.deepEqual(written, {
    ...stored,
    collapsedGroups: [
      { host: "h1", section: "g0" },
      { host: "h1", section: "g1" },
      { host: "h1", section: "g2" },
    ],
  });
  // The view picked twice while it loads: the last pick is the one written.
  const view = heldChange<"list" | "map">(
    heldChange<"list" | "map">(null, () => "map"),
    () => "list",
  );
  assert.equal(view("map"), "list");
});
