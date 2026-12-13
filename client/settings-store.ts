import { useCallback, useEffect, useRef, useState } from "react";
import { useSettings, type SettingsState } from "@getpaseo/plugin/client";
import { settingsDefinition, type Settings } from "../shared/settings";
import { useToast } from "@getpaseo/plugin/client/ui";
import type { ConnectionsView } from "./connections-choice";
import { DEVICE_TEXTS, deviceSettings, deviceValue, deviceWriteStep, heldChange, withDeviceValue, type DeviceDocument, type DeviceKey, type DeviceValue } from "./nav";

export type SettingsHandle = SettingsState<typeof settingsDefinition.schema>;

export function useVaultSettings(): SettingsHandle {
  return useSettings(settingsDefinition);
}

/** The parts of a settings document's state an update needs; any document. */
interface Updatable<Values> {
  status: string;
  values?: Values;
  revision?: string;
  save(values: Values, revision: string): Promise<boolean>;
  reload(): Promise<void>;
}

/**
 * Applies a change to a whole settings document. The document is written as a whole with a
 * revision; when another client saved first, this reloads and applies the change again.
 */
export function useSettingsUpdater<Values = Settings>(settings: Updatable<Values> | SettingsHandle) {
  const latest = useRef(settings);
  useEffect(() => {
    latest.current = settings;
  }, [settings]);

  return useCallback(async (change: (values: Values) => Values): Promise<boolean> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = latest.current as Updatable<Values>;
      if (current.status !== "ready" || current.revision === undefined) return false;
      const revision = current.revision;
      if (await current.save(change(current.values as Values), revision)) return true;
      await current.reload();
      // Wait until the reload shows up in a render.
      const started = Date.now();
      while (Date.now() - started < 2000) {
        const next = latest.current as Updatable<Values>;
        if (next.status === "ready" && next.revision !== revision) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    return false;
  }, []);
}

/**
 * One value of this device's settings, and how to change it: the one way the plugin writes them.
 * A change is applied to its own value of the latest stored document, and everything else stays as
 * stored (`withDeviceValue`). It holds on this page at once; a change made while the document
 * loads is held and written once it is read (`deviceWriteStep`, `heldChange`). When the document
 * cannot be read or saved, it still holds on this page, and the page says so once, in one sentence.
 */
export function useDeviceSetting<K extends DeviceKey>(
  key: K,
): { value: DeviceValue<K>; ready: boolean; change(change: (current: DeviceValue<K>) => DeviceValue<K>): void } {
  const device = useSettings(deviceSettings);
  const update = useSettingsUpdater<DeviceDocument>(device);
  const toast = useToast();
  const [kept, setKept] = useState<{ value: DeviceValue<K> } | null>(null);
  const told = useRef(false);
  const pending = useRef<((current: DeviceValue<K>) => DeviceValue<K>) | null>(null);
  const stored = device.status === "ready" && device.values ? deviceValue(device.values, key) : null;
  const step = deviceWriteStep(device.status);
  // Once the stored document says the same, it holds again.
  const settled = kept !== null && stored !== null && JSON.stringify(stored) === JSON.stringify(kept.value);
  useEffect(() => {
    if (settled) setKept(null);
  }, [settled]);
  const value = kept !== null ? kept.value : (stored ?? deviceValue({}, key));
  const unsaved = () => {
    if (told.current) return;
    told.current = true;
    toast.error(DEVICE_TEXTS.unsaved);
  };
  const write = (change: (current: DeviceValue<K>) => DeviceValue<K>) => {
    void update((stored) => withDeviceValue(stored, key, change(deviceValue(stored, key))))
      .catch(() => false)
      .then((saved) => {
        if (!saved) unsaved();
      });
  };
  // The changes made while the document loaded: once it is read, written on it as stored, in one write.
  useEffect(() => {
    const held = pending.current;
    if (step === "hold" || held === null) return;
    pending.current = null;
    if (step === "write" && stored !== null) {
      setKept({ value: held(stored) });
      write(held);
    } else unsaved();
    // Only a change of the document's state lets a held change go.
  }, [step]);
  const apply = (change: (current: DeviceValue<K>) => DeviceValue<K>) => {
    setKept({ value: change(value) });
    if (step === "hold") {
      pending.current = heldChange(pending.current, change);
      return;
    }
    if (step === "write") write(change);
    else unsaved();
  };
  return { value, ready: stored !== null, change: apply };
}

/** Whether the Connections tab shows the list or the map, as chosen on this device, and how to choose; the list until it is read. */
export function useViewChoice(): { chosen: ConnectionsView; choose(view: ConnectionsView): void } {
  const setting = useDeviceSetting("connectionsView");
  return { chosen: setting.value, choose: (view) => setting.change(() => view) };
}
