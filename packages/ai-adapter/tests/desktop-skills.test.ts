import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { readLinkedHarnessSkills, readProjectHarnessSkills } from "../src/desktop-skills.js";

const spawn = vi.hoisted(() => vi.fn(() => { throw new Error("Skill discovery must not start a shell"); }));
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn,
}));

const fixtures: string[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(root => rm(root, { recursive: true, force: true })));
  spawn.mockClear();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "linksense-desktop-skills-"));
  fixtures.push(root);
  return realpath(root);
}

async function addSkill(root: string, name: string, markdown = `---\nname: ${name}\ndescription: Fixture\n---\nUse this skill.\n`) {
  const folder = join(root, name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), markdown);
  return folder;
}

it("reads forty desktop skill manifests without a subprocess and sees edits on the next scan", async () => {
  const workspace = await fixture();
  const directory = join(workspace, ".agents", "skills");
  const folder = await addSkill(directory, "sample-00",
    "\uFEFF---\r\ndescription: >-\r\n  Review project\r\n  changes safely.\r\n---\r\nUse this skill.\r\n");
  await writeFile(join(folder, "reference.md"), "Only needed during a turn.");
  await Promise.all(Array.from({ length: 39 }, (_, index) =>
    addSkill(directory, `sample-${String(index + 1).padStart(2, "0")}`)));
  const options = { workspace, includeReferenceFiles: false };
  const skills = await readProjectHarnessSkills(options);
  expect(skills).toHaveLength(40);
  expect(skills[0]).toEqual({ name: "sample-00", description: "Review project changes safely.", content: "Use this skill." });
  expect(spawn).not.toHaveBeenCalled();

  await writeFile(join(folder, "SKILL.md"), '---\nname: sample-00\ndescription: "Updated: project guidance"\n---\nNew instructions.');
  expect((await readProjectHarnessSkills(options))[0]).toMatchObject({
    description: "Updated: project guidance", content: "New instructions.",
  });
});

it("uses only confined project files and explicitly linked skill files within the read limits", async () => {
  const root = await fixture();
  const workspace = join(root, "workspace");
  const directory = join(workspace, ".agents", "skills");
  const project = await addSkill(directory, "ready");
  const internal = await addSkill(join(workspace, "guides"), "project-alias");
  await symlink(internal, join(directory, "project-alias"), "junction");
  const external = await addSkill(root, "out-of-scope");
  await symlink(external, join(directory, "out-of-scope"), "junction");
  await symlink(external, join(project, "external"), "junction");
  await link(join(external, "SKILL.md"), join(project, "hardlink.md"));
  await mkdir(join(project, "references"));
  await writeFile(join(project, "references", "check.md"), "Read the checklist.");
  await writeFile(join(project, "oversize.md"), Buffer.alloc(256 * 1024 + 1, "x"));
  await writeFile(join(project, ".private"), "Hidden fixture.");
  await addSkill(directory, "wrong-name", "---\nname: different\ndescription: Invalid name\n---\n");

  const projects = await readProjectHarnessSkills({ workspace, includeReferenceFiles: true });
  expect(projects.map(skill => skill.name)).toEqual(["project-alias", "ready"]);
  expect(projects[1]?.files).toEqual([{ path: "references/check.md", content: "Read the checklist." }]);

  const linked = await addSkill(root, "selected-link");
  await writeFile(join(linked, "readme.md"), "Approved reference");
  await symlink(project, join(linked, "project-alias"), "junction");
  expect(await readLinkedHarnessSkills({ folders: [linked], includeReferenceFiles: true })).toEqual([
    { name: "selected-link", description: "Fixture", content: "Use this skill.",
      files: [{ path: "readme.md", content: "Approved reference" }] },
  ]);
  expect(spawn).not.toHaveBeenCalled();
});
