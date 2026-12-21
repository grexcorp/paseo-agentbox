// Checks box mode's --preview-base with the plugin's own rule (shared/preview-base.ts, `previewBase`), so the starter
// hands the daemon only a base the plugin takes. Called only by checks.sh's `preview_base_answer` (paseo-daemon.sh once
// at the start, setup.sh on before it changes anything), from a copy laid out as in the plugin (node strips no types
// below a node_modules folder). Prints `taken` or `refused`; anything else means the check could not run.
// Usage: node check-preview-base.mjs <base>
import { previewBase } from "../shared/preview-base.ts";

process.stdout.write(previewBase(process.argv[2]) === null ? "refused" : "taken");
