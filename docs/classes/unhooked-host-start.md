# A program Paseo starts on the host without a plugin hook

(In box mode: a program a project names, or one that reads the project's files, started by Paseo where no launch hook
can wrap it into a box.)

**How it is handled:**

Each way Paseo starts a program without a hook is closed where Paseo takes the program from, never by the program.
Provider commands (draft lists, model lists, the version check, ACP probes, archive, import, update): box mode's setup
puts its guard before the command of claude and codex, which runs the start in the neutral box `none` and nothing on
the host (BM12, BM22); box mode runs no other provider: setup turns each off and the starter refuses while one is on
(BM33).
A port script, every terminal (the app's, a script's, `worktree.terminals`) and every `worktree.setup` and
`worktree.teardown` command run only behind a plugin's wrap (box mode's patch of Paseo), so a start without the plugin
(turned off, reloading, crashed, Podman missing) is refused, not run on the host (BM32); Paseo's own Git goes through box mode's
git wrapper (docs/security.md, "Box mode: Paseo's own Git"); `worktree-include` follows no link (BM13).
A new way is found by the upstream watch (`.claude/skills/upstream-watch/SKILL.md`), which reads the files where Paseo
starts programs without a hook, and is listed in docs/limits.md, "Boxes: what Paseo runs on the host".

**Covered by:**

- BM12 (`test/box-mode/project-code.test.ts`, `test/box-mode-host-guard.test.ts`, `test/own-starter.test.ts`,
  `test/launch-wrap.test.ts`, `test/box-mode/own-starter.test.ts`)
- BM22 (`test/box-mode-setup-config.test.ts`)
- BM33 (`test/box-mode-providers.test.ts`, `test/box-mode-setup-config.test.ts`, `test/box-mode-paseo-tools.test.ts`,
  `test/box-mode/paseo-tools.test.ts`, `test/setup-checklist.test.ts`, `test/box-mode/setup.test.ts`)
- BM13 and the port script tests of `test/box-mode/project-code.test.ts`
- BM32 (`test/box-mode/project-code.test.ts`, `test/box-mode-apply-patch.test.ts`)
