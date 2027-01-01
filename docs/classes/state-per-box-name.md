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
record of its project.
`BuiltInBoxes.isOwn` tells whose one is: it reads in Podman right then whether the container mounts the project folder
of this record and the home of this box (in box mode also the one it had outside it).
Every version of the plugin mounted both so, and a folder that is gone counts by its path.
*Create Box* takes a container that is there for the box only after that look.

No list shows a container put aside, so nobody ever chose it: `BuiltInBoxes.ownAside` is asked before *Create Box*, *Set
Up Again*, *Delete Box* or the end of a swap or deletion cut off gives it the box's name back or removes it.
It is the box's own where the note of a *Set Up Again* of a box with a container vouches for it, as that swap put that
very one there, once none lay there; else where `isOwn` says so.
Without a readable record the project folder is the one of the box's own container (`BuiltInBoxes.madeFor`), so such a
box is still deleted whole.
The home alone never counts: its path comes from the box's name, so another project's box of that name had the same.
Another project's stays put aside, and so does one with neither a record nor a container of the box to compare it with;
a log line of the job says why.
*Create Box* and *Delete Box* go on without it, and so does *Set Up Again* of a box without a container; that of a box
with one needs the name, and ends before the box is touched.
Without an answer of Podman nothing is renamed, removed or made, and the job ends with that reason; a deletion cut off
stays one to end.

The other places take a container by its name or its id alone, and this holds there:

- *Delete Box*, *Set Up Again*, *Stop*, *Start* and *Restart* take the container of the box's own name whatever it mounts:
  it is the one box of that name in the list, which the user saw and chose.
  *Set Up Again* is also what mends one whose mounts are no longer right, and no project folder or home goes with it.
  Podman lets no second one have the name.
- A *Set Up Again* that goes through removes the one it put aside itself, in the same job with the box held alone.
- A swap that failed removes the new container by the box's name: the look right before found none of that name, or had it
  put aside.
- The container of a run cut off or refused goes by the id Podman gives for that run's own label
  (`BuiltInBoxes.removeMade`), a leftover helper container by its id.
- The container at a box's snapshots is the plugin's own for their volume, both named after the box, and holds nothing.

What waits for an update, and a box's failed update, lie by the box's name too (`server/box-updates.ts`): the job that
deletes or makes a box takes them away in the step that ends it, before the next job can start (one that only finds the
box there made none and takes nothing away); and an update makes
no container where there is none, so what was kept too long never brings a deleted box back.

**Covered by:**

- B40 (`test/box-updates.test.ts`): "B40: a deleted box leaves the queue, and a new one of its name inherits neither its
  waiting nor its failure".
- B29 B30 (`test/box-cut-off.test.ts`): "B29 B30 box mode: another project's container put aside under the box's name
  never becomes the box (Create Box)", the same for *Set Up Again*, and "B30 box mode: a container put aside stays so while
  Podman does not say what it mounts, and Create Box ends with that" (all also outside box mode).
- B29 B30 B33 (`test/box-cut-off.test.ts`, all also outside box mode): "B29 B30 B33 box mode: Set Up Again and Delete Box
  leave another project's container put aside under the box's name, also cut off after any of their steps", "B30 box mode:
  a swap whose note can't be read is ended without another project's container put aside under the box's name", "B30 B33
  box mode: the box's own container put aside goes with Set Up Again and Delete Box, with Delete Box also when its project
  folder, its record or the container beside it is gone", "B29 B30 B33 box mode: without a readable record, Delete Box
  leaves a container put aside unless it is of the project of the box's own container", "B33 box mode: a Delete Box cut off
  stays one to end while Podman does not say what lies put aside", and "B30 B33 box mode: while Podman does not say what a
  container put aside mounts, Set Up Again and Delete Box remove nothing and end with that".
- B29 (`test/box-ownership.test.ts`): random orders of *Create Box*, *Delete Box* with and without data and starts,
  for project folders of one name or one chat history name; no project gets another's home, history link or port.
- B29 and LW3 (`test/built-in-boxes*.test.ts`, `test/launch-wrap.test.ts`): the instances. They stay, as they check
  what the class test does not: the job's fixed reason, that Podman ran nothing, box mode, and two creations at once.
