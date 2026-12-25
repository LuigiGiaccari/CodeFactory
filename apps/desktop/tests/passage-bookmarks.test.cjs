const test=require("node:test");
const assert=require("node:assert/strict");
const {samePassage,readBookmarks,selectedPassage}=require("../media/passage-bookmarks.js");

test("passage positions preserve repeated text and inline formatting",()=>{
  const text="calibrate twice then calibrate twice";
  const nodes=["calibrate twice then ","calibrate"," twice"].map(data=>({length:data.length}));
  const range={startContainer:nodes[1],startOffset:2,endContainer:nodes[2],endOffset:4,
    intersectsNode:node=>node!==nodes[0]};
  const item=selectedPassage({nodes,text},19,range);
  assert.deepEqual(item,{index:19,start:23,text:"librate twi"});
  assert.ok(samePassage(item,{...item,label:"old name"}));
  assert.ok(!samePassage(item,{...item,start:2}));
  assert.ok(!samePassage(item,{...item,index:17}));
  assert.ok(!samePassage(item,{...item,text:"changed"}));
});

test("bookmark data round-trips text and labels and rejects invalid stored items",()=>{
  const rows=[{index:3,start:0,text:"Use the spare gauge",label:"Fallback"}];
  assert.deepEqual(readBookmarks(null),[]);
  assert.deepEqual(readBookmarks(JSON.stringify(rows)),rows);
  for (const patch of [{index:3.5},{start:-2},{text:" "},{label:null}])
    assert.throws(()=>readBookmarks(JSON.stringify([{...rows[0],...patch}])),/Invalid bookmark/);
});
