// Checks the hardened starter (AGENT_VAULT_BOX_STARTER) as the host user, outside the user namespace, before the
// daemon enters it (PN07): inside, root of the host looks like any other user of it, so only this check can call the
// starter hardened. Called only by paseo-daemon.sh, once at the start. It runs the plugin's own rule
// (server/program-check.ts, `checkStarter` and `hardenedHere`: invariants B26 and LW4) with the PATH the daemon gets,
// and prints the resolved path of a starter it finds hardened, nothing for any other answer.
// Usage: node check-starter.mjs <starter> <PATH>. Exits 1 with one line on stderr when the check cannot run.
const [program, pathValue] = process.argv.slice(2);
if (!program || pathValue === undefined) {
  process.stderr.write("usage: check-starter.mjs <starter> <PATH>\n");
  process.exit(1);
}
const { checkStarter, hardenedHere } = await import(new URL("../server/program-check.ts", import.meta.url).href);
const { check, facts } = await checkStarter({ program, pathValue, uid: process.getuid?.() });
if (check.ok && hardenedHere(check, facts)) process.stdout.write(check.path);
