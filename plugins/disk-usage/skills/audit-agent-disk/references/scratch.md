# Scratch folders

Agent sessions write temporary files to a `scratchpad` folder under the system
temp directory (`/tmp/claude-<uid>/…` on macOS and Linux). It sits outside the
agent directory, so `inspect.mjs` does not count it and the retention window
does not cover it. A few busy days of builds, clones and test copies can
outweigh everything in the agent directory.

**The system deletes here too, file by file.** macOS runs
`/usr/libexec/tmp_cleaner` at midnight and removes every file in `/tmp` not
read, written or changed for more than three days. Many Linux systems do the
same through `systemd-tmpfiles`, often after ten days, and a reboot may clear
the rest. Two things follow:

- Old bulk goes by itself. Deleting it by hand only brings that forward, so a
  folder untouched for days is rarely worth a debate.
- Anything worth keeping is on a clock. A checkout can lose its `.git` and half
  its files overnight while the folder still looks present.

```
node scripts/scratch.mjs                # every scratch folder of this user
node scripts/scratch.mjs --root <dir>   # another temp directory
node scripts/scratch.mjs --json
```

The script is read-only. For each folder it reports size, last write, open
files, the sessions that name it, and git checkouts with work that would be
lost.

## Read before offering

"Temporary" describes where a file was put, not whether it matters. Sessions
leave originals here. Before a folder goes on the list, look for:

- **Uncommitted changes or commits on no remote**, in a clone or a worktree.
  The script marks these with `!`. They are never a candidate without the
  owner's word on that exact folder.
- **A tool or script the owner was asked to run.** Read the last messages of
  the owning session. If it ends with a command that points into the folder,
  the tool may not have been used yet. Keep it, with everything it needs: a
  `replace` line in `go.mod` or a relative import can reach into the folder
  beside it.
- **Sources of something published**: the generators, stylesheets or project
  files behind a design, page or report whose output lives elsewhere. The
  output can survive while the only editable source is here.
- **Patches and diffs.** Check whether their added lines are on the main branch
  or on a branch that still exists. A closed pull request is not a merged one.
- **Notes and documents.** Compare with the repository, and with the public
  original if they were downloaded. A matching `git hash-object` proves a copy.

Usually safe once those are ruled out: dependency folders, compiler and package
caches, downloaded browsers and toolchains, clean clones of public repositories,
build output, logs, screenshots, and copies of a repository that match it.

## Who owns it, and is it in use

- **Owner:** the session that names the folder by far the most. A session that
  audited the folders, including the current one, names all of them a few times.
- **In use:** an open file or working folder is proof of use. The absence of one
  is not proof of the opposite, because an idle session holds nothing open. Look
  at the running agent processes too, and at when the owning transcript was last
  written.
- **Leave running sessions' folders alone** unless the owner names them. Another
  session may be halfway through a release that reads files from there.
- **Scope is per project.** "Clean the scratchpad" said in one project covers
  that project's finished sessions. List other projects' folders with their
  sizes and ask.

## Deleting

- Work from an explicit list of folders, never a pattern over the temp
  directory. Check again for open files immediately before deleting.
- **Copy what is worth keeping out first**, to a folder outside the temp
  directory, and verify the copy before deleting. Do not leave it in place: the
  nightly cleanup can take it hours later. Tell the owner the new path,
  especially for a tool they were told to run from the old one.
- Links are removed, not followed. A `node_modules` link often points into the
  real project.
- Go's module cache is read-only. Add write permission inside that folder first,
  or the delete stops partway.
- Remove a clean worktree with `git worktree remove <path>`. If its folder is
  already gone, run `git worktree prune` in the main repository, after
  `git worktree prune --dry-run -v` shows only entries that were agreed.
- Permission rules in the agent's settings may still name scripts in deleted
  folders. Point them out; do not edit settings unasked.

## If something is already gone

The transcript of the session that wrote a file usually still holds the command
or edit that created it. Replay those into a new folder, then compare size or
checksum with what the transcript recorded. Look for local disk snapshots and
published output as well. Say plainly what could not be recovered.

## Afterwards

Run the script again and report the measured difference, what was
kept, and why.
