#!/usr/bin/env node
// Release notes for GitHub (and so for the in-app « Nouvelle version » window):
// the CHANGELOG.md section of the version, in French for students.
//
//   node scripts/release-notes.mjs 0.6.0            stable release vX.Y.Z
//   node scripts/release-notes.mjs 0.6.0-dev.61 dev  rolling dev pre-release
//
// No section for that version: the feat/fix commit subjects since the last
// tag instead, so a release never goes out with empty notes.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [version, kind] = process.argv.slice(2);
if (!version) {
  console.error("usage: release-notes.mjs <version> [dev]");
  process.exit(2);
}
const base = version.replace(/-.*$/, "");
const git = (...args) => {
  try {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

/** The text under "## <base>" up to the next "## " title. */
function section(text, v) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${v}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || null;
}

function commits() {
  const tag = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "HEAD^");
  const subjects = git("log", "--no-merges", "--format=%s", tag ? `${tag}..HEAD` : "HEAD", "-n", "60").split("\n").filter(Boolean);
  const pick = (re) => subjects.filter((s) => re.test(s)).map((s) => `- ${s.replace(re, "").trim()}`);
  const feat = pick(/^feat(\([^)]*\))?!?:/);
  const fix = pick(/^fix(\([^)]*\))?!?:/);
  return [feat.length ? `### Nouveautés\n\n${feat.join("\n")}` : "", fix.length ? `### Corrections\n\n${fix.join("\n")}` : ""]
    .filter(Boolean).join("\n\n");
}

let changelog = "";
try {
  changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
} catch {}
const notes = section(changelog, base) ?? commits();
const out = [];
if (kind === "dev") {
  const sha = (process.env.GITHUB_SHA ?? git("rev-parse", "HEAD")).slice(0, 7);
  out.push(`Version de développement ${version} (branche dev, commit ${sha}), reconstruite à chaque modification. Peut être instable : la version stable est la dernière release normale.`);
  if (notes) out.push(`En préparation pour la ${base} :`);
}
out.push(notes || "Corrections et améliorations.");
console.log(out.join("\n\n"));
