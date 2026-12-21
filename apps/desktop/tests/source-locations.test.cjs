const {test} = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs/promises");
const {pathToFileURL} = require("node:url");
const {outputLocations} = require("../media/source-locations.js");
const {resolveLocations} = require("../workspace-files.cjs");

test("output references retain their exact offsets, separators, line and column",() => {
  const lines = [
    "src/billing.ts:42:9: unexpected total",
    "  at check (C:\\Invoice Tools\\src\\billing.ts:5:13)",
    'Error in "src/file with spaces.ts":7',
    "Error in 'src/file with spaces.ts:8:3'",
    "  at file:///C:/project/src/billing.ts:11:2",
    "src/app/(shop)/[id]/page.ts:6: unexpected total",
    "  at check (C:\\Invoice Tools\\src\\app\\(shop)\\[id]\\page.ts:24:9)",
    "Related: [src/app/(shop)/[id]/page.ts:7], see notes.",
    "  at /home/dev/src/check.ts:21",
    "More: ./a.js:3:7, b.js:19.",
    "https://example.test/other.js:8:5",
    "invalid.ts:0 invalid.ts:5:0 outside.ts:99999999999999999999999"
  ];
  const text = lines.join("\r\n");
  assert.deepEqual(outputLocations(text).map(({start,end,path,line,column})=>[text.slice(start,end),path,line,column]),[
    ["src/billing.ts:42:9","src/billing.ts",42,9],
    ["C:\\Invoice Tools\\src\\billing.ts:5:13","C:\\Invoice Tools\\src\\billing.ts",5,13],
    ['"src/file with spaces.ts":7',"src/file with spaces.ts",7,undefined],
    ["src/file with spaces.ts:8:3","src/file with spaces.ts",8,3],
    ["file:///C:/project/src/billing.ts:11:2","file:///C:/project/src/billing.ts",11,2],
    ["src/app/(shop)/[id]/page.ts:6","src/app/(shop)/[id]/page.ts",6,undefined],
    ["C:\\Invoice Tools\\src\\app\\(shop)\\[id]\\page.ts:24:9","C:\\Invoice Tools\\src\\app\\(shop)\\[id]\\page.ts",24,9],
    ["src/app/(shop)/[id]/page.ts:7","src/app/(shop)/[id]/page.ts",7,undefined],
    ["/home/dev/src/check.ts:21","/home/dev/src/check.ts",21,undefined],
    ["./a.js:3:7","./a.js",3,7],
    ["b.js:19","b.js",19,undefined],
  ]);
});

test("output resolves only known files inside the exact active workspace",async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"cf-output-links-"));
  t.after(() => fs.rm(tmp,{recursive:true,force:true}));
  const workspace = path.join(tmp,"project");
  await fs.mkdir(path.join(workspace,"src"),{recursive:true});
  const relative = "src/file with spaces.cjs", absolute = path.join(workspace,relative);
  const other = path.join(tmp,"outside.cjs");
  await fs.writeFile(absolute,"export const a = 1;");
  await fs.writeFile(other,"");
  await fs.link(other,path.join(workspace,"alias.cjs"));
  const valid = [relative,"./"+relative,absolute,pathToFileURL(absolute).href];
  const invalid = [other,"../outside.cjs","src/../"+relative,"alias.cjs","missing.ts","src"];
  assert.deepEqual(await resolveLocations(workspace,[...valid,...invalid]),valid.map(name => [name,relative]));
});
