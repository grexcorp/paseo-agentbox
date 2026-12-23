// Says for box-mode/setup.sh on whether the CLI wrapper's folder comes first in a PATH, by the plugin's one rule
// (server/cli-path.mjs, `cliFolderFirst`), which the setup checklist judges by too. Prints `first`, `missing` (the
// folder is not in it, and no other paseo), or `before <folder>` with the folder of the first other paseo; anything
// else means the check could not run. Usage: node check-cli-path.mjs <PATH> <LIB>
import { cliFolderFirst } from "../server/cli-path.mjs";

const first = cliFolderFirst(process.argv[2], process.argv[3]);
process.stdout.write(first.ok ? "first" : first.before === null ? "missing" : `before ${first.before}`);
