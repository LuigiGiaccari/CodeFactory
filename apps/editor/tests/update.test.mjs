import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {updateExtension} from "../update.cjs";

test("extension installs the verified VSIX only with consent and surfaces errors", async () => {
  const release = {available: true, version: "1.2.3"};
  const errors = [], commands = [];
  let choice, downloadError, downloaded;
  const services = {
    checkUpdate: async (client, current) => {
      assert.equal(client, "vscode");
      assert.equal(current, "1.2.0");
      return release;
    },
    downloadUpdate: async (item, destination) => {
      assert.equal(item, release);
      if (downloadError) throw new Error(downloadError);
      downloaded = path.join(destination, "CodeFactory-Editor-1.2.3.vsix");
      await fs.writeFile(downloaded, "package");
      return downloaded;
    }
  };
  const vscode = {
    Uri: {file: file => ({fsPath: file})},
    window: {
      showInformationMessage: async (text, options) => options?.modal ? choice : undefined,
      showErrorMessage: async text => { errors.push(text); },
    },
    commands: {executeCommand: async (id, uri) => {
      assert.equal(await fs.readFile(uri.fsPath, "utf8"), "package");
      commands.push(id);
    }},
  };
  assert.equal((await updateExtension(vscode, "1.2.0", services)).installed, false);
  assert.equal(downloaded, undefined);
  choice = "Install";
  downloadError = "Package digest did not match.";
  assert.match((await updateExtension(vscode, "1.2.0", services)).error, /administrator/);
  assert.match(errors[0], /digest/);
  assert.deepEqual(commands, []);
  downloadError = undefined;
  assert.equal((await updateExtension(vscode, "1.2.0", services)).installed, true);
  assert.deepEqual(commands, ["workbench.extensions.installExtension"]);
  await assert.rejects(fs.stat(downloaded), {code: "ENOENT"});
  release.available = false;
  assert.equal((await updateExtension(vscode, "1.2.0", services)).installed, false);
  assert.equal(commands.length, 1);
});
