import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./sources";

/*
 * Invariant B31: the box's seccomp profile (`server/box-seccomp.json`) is Podman's default profile of the version
 * `SECCOMP_BASE` names (test/fixtures, a copy of `common/pkg/seccomp/seccomp.json` of containers/container-libs at
 * that tag) with exactly the three changes the owner measured (docs/security.md, "Seccomp profile of the boxes"),
 * nothing else.
 */

/** The fixture of Podman's default profile the box's profile is made from. */
const SECCOMP_BASE = join(ROOT, "test", "fixtures", "podman-seccomp-common-v0.70.0.json");
const PROFILE = join(ROOT, "server", "box-seccomp.json");

interface Rule {
  names: string[];
  action: string;
  [key: string]: unknown;
}
interface Profile {
  syscalls: Rule[];
  [key: string]: unknown;
}

const read = (path: string): Profile => JSON.parse(readFileSync(path, "utf8")) as Profile;

/** Every `CLONE_NEW*` flag: NEWNS, NEWCGROUP, NEWUTS, NEWIPC, NEWUSER, NEWPID, NEWNET. */
const CLONE_NEW_FLAGS = 0x00020000 | 0x02000000 | 0x04000000 | 0x08000000 | 0x10000000 | 0x20000000 | 0x40000000;

/** The three rules the box's profile adds, in Podman's rule format. */
const ADDED: Rule[] = [
  {
    names: ["unshare"],
    action: "SCMP_ACT_ERRNO",
    args: [],
    comment: "",
    includes: {},
    excludes: {},
    errnoRet: 1,
    errno: "EPERM",
  },
  {
    names: ["clone3"],
    action: "SCMP_ACT_ERRNO",
    args: [],
    comment: "",
    includes: {},
    excludes: {},
    errnoRet: 38,
    errno: "ENOSYS",
  },
  {
    names: ["clone"],
    action: "SCMP_ACT_ALLOW",
    args: [{ index: 0, value: CLONE_NEW_FLAGS, valueTwo: 0, op: "SCMP_CMP_MASKED_EQ" }],
    comment: "",
    includes: {},
    excludes: {},
  },
];

/** The three syscalls Podman's default allows unconditionally and the box's profile takes out of that rule. */
const TAKEN_OUT = new Set(["clone", "clone3", "unshare"]);

test("B31: the box's seccomp profile is Podman's default of the named version with exactly the three measured changes", () => {
  const base = read(SECCOMP_BASE);
  // The base allows the three in one plain allow rule and names them nowhere else; a new base that differs here needs
  // the changes thought through again, not copied.
  const holding = base.syscalls.filter((rule) => rule.names.some((name) => TAKEN_OUT.has(name)));
  assert.equal(holding.length, 1);
  assert.equal(holding[0]?.action, "SCMP_ACT_ALLOW");
  assert.deepEqual(holding[0]?.args, []);
  assert.deepEqual([holding[0]?.includes, holding[0]?.excludes], [{}, {}]);

  const expected: Profile = {
    ...base,
    syscalls: [
      ...base.syscalls.map((rule) =>
        rule === holding[0] ? { ...rule, names: rule.names.filter((name) => !TAKEN_OUT.has(name)) } : rule,
      ),
      ...ADDED,
    ],
  };
  assert.deepEqual(read(PROFILE), expected);
});

test("B31: the box's profile answers every other call as Podman's does: ENOSYS for what it does not name", () => {
  const profile = read(PROFILE);
  assert.deepEqual([profile.defaultAction, profile.defaultErrnoRet], ["SCMP_ACT_ERRNO", 38]);
});
