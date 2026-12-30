#!/usr/bin/env node
//
// SPDX-FileCopyrightText: 2026 Aleksandr Linde
// SPDX-License-Identifier: Apache-2.0
//
// The mechanical half of the scratch folder audit.
//
//   node scratch.mjs [--root <temp-dir>] [--dir <agent-dir>] [--json]
//
// Agent sessions keep temporary files in scratchpad folders under the system
// temp directory, outside the agent directory that inspect.mjs measures. This
// lists each one with its size, when it was last written, which sessions name
// it, whether a process has it open, and what in it may exist nowhere else.
//
// It reports evidence, never conclusions, and it deletes nothing. A folder
// with no flags can still hold the only copy of something, so its contents
// need reading first: see references/scratch.md.

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const wantJson = args.includes("--json");

const option = (name) => {
  const at = args.indexOf(name);
  if (at === -1) return null;
  const value = args[at + 1];
  if (!value || value.startsWith("--")) {
    console.error(`usage: node scratch.mjs [--root <temp-dir>] [--dir <agent-dir>] [--json]`);
    process.exit(2);
  }
  return resolve(value);
};

const rootArg = option("--root");
const agentDir = option("--dir") ?? join(homedir(), ".claude");

if (rootArg && !existsSync(rootArg)) {
  console.error(`no such directory: ${rootArg}`);
  process.exit(2);
}

// On macOS /tmp is a link to /private/tmp, so both spellings are resolved and
// counted once.
const uid = process.getuid?.() ?? null;
const candidates = rootArg
  ? [rootArg]
  : [join("/tmp", `claude-${uid}`), join(tmpdir(), `claude-${uid}`)];
const roots = [...new Set(candidates.filter((p) => existsSync(p)).map((p) => realpathSync(p)))];

// ---------------------------------------------------------------------------
// Finding and measuring
// ---------------------------------------------------------------------------

const list = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return []; // vanished, or unreadable
  }
};

const findScratchpads = (dir, depth = 0) => {
  const found = [];
  for (const e of list(dir)) {
    if (!e.isDirectory()) continue; // a link is not followed
    const full = join(dir, e.name);
    if (e.name === "scratchpad") found.push(full);
    else if (depth < 3) found.push(...findScratchpads(full, depth + 1));
  }
  return found;
};

// Rebuilt by a package manager, compiler or browser download, so files inside
// are not reported as possible originals. Their size still counts.
const REBUILT = new Set([
  "node_modules", "DerivedData", "ModuleCache.noindex", "Index.noindex",
  "__pycache__", ".venv", "venv", "gocache", "gopath", ".next", ".astro",
]);

const WRITTEN = new Set([
  ".md", ".txt", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go",
  ".rs", ".swift", ".rb", ".sh", ".sql", ".css", ".html", ".patch", ".diff",
]);

function examine(path) {
  const out = { bytes: 0, files: 0, newest: 0, repos: [], written: 0, parts: [] };
  const seen = new Set();

  const walk = (p, inRepo, inRebuilt) => {
    let st;
    try {
      st = lstatSync(p);
    } catch {
      return 0;
    }
    if (st.isSymbolicLink()) return 0;
    if (st.isDirectory()) {
      const entries = list(p);
      const isRepo = !inRebuilt && entries.some((e) => e.name === ".git");
      if (isRepo) out.repos.push(p);
      let sum = 0;
      for (const e of entries) {
        sum += walk(join(p, e.name), inRepo || isRepo, inRebuilt || REBUILT.has(e.name));
      }
      return sum;
    }
    if (st.nlink > 1) {
      const key = `${st.dev}:${st.ino}`;
      if (seen.has(key)) return 0;
      seen.add(key);
    }
    const bytes = st.blocks * 512;
    out.bytes += bytes;
    out.files += 1;
    if (st.mtimeMs > out.newest) out.newest = st.mtimeMs;
    if (!inRepo && !inRebuilt && WRITTEN.has(extname(p).toLowerCase())) out.written += 1;
    return bytes;
  };

  for (const e of list(path)) {
    out.parts.push({ name: e.name, bytes: walk(join(path, e.name), false, REBUILT.has(e.name)) });
  }
  out.parts.sort((a, b) => b.bytes - a.bytes);
  return out;
}

// ---------------------------------------------------------------------------
// Git checkouts
// ---------------------------------------------------------------------------

// A checkout here may be a stranger's clone. Its own config can name a program
// for git to run, so the file-watcher hook is switched off, and optional locks
// are too, which keeps `status` from rewriting the index it is reading.
function gitState(repo) {
  const git = (...rest) => {
    const r = spawnSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...rest],
      { encoding: "utf8", timeout: 20000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }
    );
    return r.status === 0 ? r.stdout.split("\n").filter(Boolean) : null;
  };
  // An empty or broken .git must not be answered for by a repository above it.
  const top = git("rev-parse", "--show-toplevel");
  if (!top || realpathSync(top[0]) !== realpathSync(repo)) return { readable: false };
  const changed = git("status", "--porcelain");
  let worktree = false;
  try {
    worktree = lstatSync(join(repo, ".git")).isFile();
  } catch {
    /* vanished */
  }
  // A worktree's branches and stashes live in the main repository and outlast
  // this folder. Only commits on a detached HEAD, on no branch, go with it.
  const unpushed = worktree
    ? git("log", "--format=%h", "HEAD", "--not", "--branches", "--remotes")
    : git("log", "--format=%h", "HEAD", "--branches", "--not", "--remotes");
  const stashes = worktree ? [] : git("stash", "list");
  return {
    readable: changed !== null,
    worktree,
    changed: changed?.length ?? null,
    unpushed: unpushed?.length ?? null,
    stashes: stashes?.length ?? null,
  };
}

// ---------------------------------------------------------------------------
// Use
// ---------------------------------------------------------------------------

// Sessions are matched by how often their transcript names the folder. That
// is a lead, not proof: a session that audited the folders names all of them.
function countMentions(folders) {
  const counts = new Map(folders.map((f) => [f, new Map()]));
  const byTail = new Map(folders.map((f) => [basename(dirname(f)), f]));
  const needle = Buffer.from("/scratchpad");
  const projects = join(agentDir, "projects");
  for (const project of list(projects)) {
    if (!project.isDirectory()) continue;
    for (const file of list(join(projects, project.name))) {
      if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
      const path = join(projects, project.name, file.name);
      let data;
      let mtime;
      try {
        data = readFileSync(path);
        mtime = lstatSync(path).mtimeMs;
      } catch {
        continue;
      }
      for (let at = data.indexOf(needle); at !== -1; at = data.indexOf(needle, at + needle.length)) {
        const before = data.toString("latin1", Math.max(0, at - 80), at);
        const folder = byTail.get(before.slice(before.lastIndexOf("/") + 1));
        if (!folder) continue;
        const session = `${project.name}/${file.name.slice(0, -6)}`;
        const entry = counts.get(folder).get(session) ?? { session, mentions: 0, lastWritten: mtime };
        entry.mentions += 1;
        counts.get(folder).set(session, entry);
      }
    }
  }
  return counts;
}

function openPaths() {
  const r = spawnSync("lsof", ["-n", "-P", "-w", "-Fpn"], {
    encoding: "utf8",
    timeout: 45000,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.error || !r.stdout) return null; // not installed, or timed out
  const open = [];
  let pid = 0;
  for (const line of r.stdout.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid !== process.pid) open.push(line.slice(1));
  }
  return open;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const folders = roots.flatMap((r) => findScratchpads(r));
const mentions = countMentions(folders);
const open = folders.length ? openPaths() : [];

const report = {
  roots,
  openFilesChecked: open !== null,
  totalBytes: 0,
  folders: folders
    .map((path) => {
      const x = examine(path);
      return {
        path,
        bytes: x.bytes,
        files: x.files,
        lastWritten: x.newest || null,
        inUse: open === null ? null : open.some((p) => p === path || p.startsWith(`${path}/`)),
        sessions: [...mentions.get(path).values()]
          .sort((a, b) => b.mentions - a.mentions)
          .slice(0, 3),
        repositories: x.repos.map((r) => ({ path: relative(path, r) || ".", ...gitState(r) })),
        writtenOutsideRepositories: x.written,
        largest: x.parts.slice(0, 5),
      };
    })
    .sort((a, b) => b.bytes - a.bytes),
};
report.totalBytes = report.folders.reduce((sum, f) => sum + f.bytes, 0);

if (wantJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const fmt = (bytes) => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)}G`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)}M`;
  return `${Math.ceil(bytes / 1024)}K`;
};
const ago = (ms) => {
  if (!ms) return "never";
  const hours = (Date.now() - ms) / 3600000;
  return hours < 48 ? `${Math.max(0, Math.floor(hours))}h ago` : `${Math.floor(hours / 24)}d ago`;
};

const out = [`# Scratch folder audit`, ``];
if (!folders.length) {
  out.push(roots.length ? `No scratch folders under ${roots.join(", ")}.` : `No agent temp directory found.`);
  console.log(out.join("\n"));
  process.exit(0);
}
const held = report.folders.filter((f) => f.files > 0);
out.push(`Under: ${roots.join(", ")}`);
out.push(`Total: ${fmt(report.totalBytes)} in ${held.length} folder(s); ${folders.length - held.length} more are empty.`);
if (!report.openFilesChecked) out.push(`! Open files could not be checked (no lsof). Treat every folder as possibly in use.`);

for (const f of held) {
  out.push(``, `## ${f.path}`);
  out.push(`${fmt(f.bytes)} in ${f.files} files, last written ${ago(f.lastWritten)}`);
  if (f.inUse) out.push(`! IN USE: a process has a file or its working folder here`);
  for (const r of f.repositories) {
    const kind = r.worktree ? "worktree" : "checkout";
    if (!r.readable) {
      out.push(`! ${r.path}: git could not read this checkout; look by hand`);
      continue;
    }
    const kept = [
      r.changed ? `${r.changed} uncommitted file(s)` : null,
      r.unpushed === null ? "unpushed commits not known" : r.unpushed ? `${r.unpushed} commit(s) on no ${r.worktree ? "branch or remote" : "remote"}` : null,
      r.stashes ? `${r.stashes} stash(es)` : null,
    ].filter(Boolean);
    if (kept.length) out.push(`! ${r.path} (${kind}): ${kept.join(", ")}`);
    else if (r.worktree) out.push(`  ${r.path}: clean worktree, remove with git worktree remove`);
  }
  if (f.writtenOutsideRepositories) {
    out.push(`  ${f.writtenOutsideRepositories} text or source file(s) outside any checkout`);
  }
  out.push(`  largest: ${f.largest.map((p) => `${p.name} ${fmt(p.bytes)}`).join(", ")}`);
  out.push(
    f.sessions.length
      ? `  named by: ${f.sessions.map((s) => `${s.session} (${s.mentions}x, written ${ago(s.lastWritten)})`).join("; ")}`
      : `  named by: no transcript found`
  );
}

out.push(``, `## Still yours to judge`);
out.push(`- Which session owns a folder. The counts are a lead: a session that`);
out.push(`  audited the folders names all of them.`);
out.push(`- Whether that session is still open. An idle one holds no file open.`);
out.push(`- Whether the files outside a checkout exist anywhere else. Read them.`);
out.push(`- What to copy out now. The system may delete files here that have not`);
out.push(`  been used for a few days (macOS: three, checked every midnight).`);
console.log(out.join("\n"));
