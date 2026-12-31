// Makes one built-in box as the plugin does in box mode (`BuiltInBoxes.create`) and prints how that ended, for
// test/box-mode/setup.test.ts, which runs it as the boxes' user in a daemon's environment (its test host runs no
// agentbox plugin). Usage: make-box.ts <box name> [<project folder> [takeOver|setAside]], without a folder the
// neutral box; the last word is what becomes of a home without a record. Prints one JSON line: the outcome, and what the
// plugin logged.
import { BoxCommand } from "../../server/box-command";
import { BoxImage } from "../../server/box-image";
import { BuiltInBoxes } from "../../server/built-in-boxes";
import { DataFolder, defaultDataDir } from "../../server/data-dir";
import { hostProfile } from "../../server/host-profile";
import { Lifetime } from "../../server/lifetime";
import { HOME_CHOICES } from "../../shared/box-actions";

const [name = "", project, home] = process.argv.slice(2);
const choice = HOME_CHOICES.find((of) => of === home) ?? null;
const daemonEnv = process.env;
const profile = hostProfile(daemonEnv);
const logs: string[] = [];
const log = (line: string) => void logs.push(line);
const command = new BoxCommand({ daemonEnv, profile, lifetime: new Lifetime({}) });
const data = new DataFolder(defaultDataDir(daemonEnv), { land: (write) => write() });
const image = new BoxImage({ command, data, log });
const boxes = new BuiltInBoxes({ command, data, image, daemonEnv, profile, caFile: async () => null, log });
const projects = project === undefined ? [] : [{ id: "prj", rootPath: project }];
// A child process alone may not keep Node running.
const awake = setInterval(() => undefined, 1000);
const outcome = await boxes.create(name, project === undefined ? null : "prj", async () => projects, 120_000, {
  choice,
});
clearInterval(awake);
process.stdout.write(`${JSON.stringify({ outcome, logs })}\n`, () => process.exit(0));
