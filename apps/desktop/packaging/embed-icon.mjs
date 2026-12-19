import { readFile, writeFile } from "node:fs/promises";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const [exePath, iconPath] = process.argv.slice(2);
const exe = NtExecutable.from(await readFile(exePath));
const resources = NtExecutableResource.from(exe);
const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
if (groups.length !== 1) {
  throw new Error(`Expected one application icon group in Electron, found ${groups.length}`);
}

const [group] = groups;
const icon = Data.IconFile.from(await readFile(iconPath));
Resource.IconGroupEntry.replaceIconsForResource(
  resources.entries, group.id, group.lang, icon.icons.map(frame => frame.data),
);
resources.outputResource(exe);
await writeFile(exePath, Buffer.from(exe.generate()));
