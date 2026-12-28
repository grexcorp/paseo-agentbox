# What the plugin keeps per box name, handed to another project

(The home, port, record and history link of a box are found by the box's name or by Claude's name for its folder,
not by its project. *Create Box* took a home a box deleted without data kept for another project folder whose last
part is the same (B146); a project folder Claude names as another box's (`/code/a-b` and `/code/a/b`) shared that
box's history link (B145); the start compared the record with its own comparison, which a link in the record broke.)

**How it is handled:**

One module hands out a box's kept state: `BuiltInBoxes.ofProject` in `server/built-in-boxes.ts` makes `ProjectBox`,
a type no other code makes, only for the project folder the record names (links resolved on both sides).
The start (`Boxes.prepareStart`) and *Create Box* take the box's state only through it; the port and a worktree's
history link take a `ProjectBox`.
A history link is made only where `historyFree` finds no other box's project of that chat history name and no link
into another box's home; *Create Box* refuses such a folder, and the start refuses such a worktree.

A container carries only the box's name too, and one a swap put aside (`paseo-agentbox-<name>.old`) can outlive the
record of its project. *Create Box* takes a container that is there for the box, and gives one put aside the box's name
back, only after `BuiltInBoxes.isOwn` read in Podman right then that it mounts the project folder of this record and the
home of this box (in box mode also the one it had outside it). Another project's stays put aside, a log line of the job
says so, and the box gets a container of its own; without an answer of Podman nothing is renamed or made, and the job
ends with that reason. Ending a swap needs no look where its note says that the box had a container: the swap put that
very one aside, once none lay there (`BuiltInBoxes.oneContainer`); where the box had none, `isOwn` decides as well.

What waits for an update, and a box's failed update, lie by the box's name too (`server/box-updates.ts`): the job that
deletes or makes a box takes them away in the step that ends it, before the next job can start; and an update makes
no container where there is none, so what was kept too long never brings a deleted box back.

**Covered by:**

- B40 (`test/box-updates.test.ts`): "B40: a deleted box leaves the queue, and a new one of its name inherits neither its
  waiting nor its failure".
- B29 B30 (`test/box-cut-off.test.ts`): "B29 B30 box mode: another project's container put aside under the box's name
  never becomes the box (Create Box)", the same for *Set Up Again*, and "B30 box mode: a container put aside stays so while
  Podman does not say what it mounts, and Create Box ends with that" (all also outside box mode).
- B29 (`test/box-ownership.test.ts`): random orders of *Create Box*, *Delete Box* with and without data and starts,
  for project folders of one name or one chat history name; no project gets another's home, history link or port.
- B29 and LW3 (`test/built-in-boxes.test.ts`, `test/launch-wrap.test.ts`): the instances. They stay, as they check
  what the class test does not: the job's fixed reason, that Podman ran nothing, box mode, and two creations at once.
