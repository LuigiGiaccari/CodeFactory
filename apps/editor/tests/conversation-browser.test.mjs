import assert from "node:assert/strict";
import test from "node:test";
import {openConversationLink} from "../conversation-browser.cjs";

test("editor links open directly and Shift+click offers the browser chooser",async()=>{
  const prompts=[],commands=[],opened=[];
  let choice;
  const vscode={window:{showInformationMessage:async (_title,options,...buttons)=>{
    assert.deepEqual(buttons,["Built-in browser","Default browser"]);
    assert.equal(options.modal,true);
    prompts.push(options.detail);
    return choice;
  }},commands:{executeCommand:async (...args)=>commands.push(args)},
    env:{openExternal:async uri=>{opened.push(uri);return true;}},Uri:{parse:value=>({value})}};
  const url="https://example.test/guide";
  for (const unsafe of ["file:///tmp", "command:vscode.open", "https://user@example.test/", "http://host\\bad", null])
    await openConversationLink(vscode,unsafe);
  assert.deepEqual(prompts,[]);
  await openConversationLink(vscode,url);
  assert.deepEqual(opened.splice(0),[{value:url}]);
  assert.deepEqual(prompts,[]);
  await openConversationLink(vscode,url,true);
  assert.deepEqual(commands,[]);
  assert.deepEqual(opened,[]);
  choice="Built-in browser";
  await openConversationLink(vscode,url,true);
  assert.deepEqual(commands,[["simpleBrowser.show",url]]);
  choice="Default browser";
  await openConversationLink(vscode,url,true);
  assert.deepEqual(opened,[{value:url}]);
  assert.deepEqual(prompts,[url,url,url]);
});
