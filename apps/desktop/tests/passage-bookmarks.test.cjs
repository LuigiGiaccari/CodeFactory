const test=require("node:test");
const assert=require("node:assert/strict");
const {bookmarkTerms,bookmarkMatches,samePassage,readBookmarks,selectedPassage,bookmarkExcerpt,restoreBookmark}=require("../media/passage-bookmarks.js");

test("all words can span the label, passage and turn without changing phrase searches",()=>{
  const fields=["Service records","Calibration requested","Turn 13"];
  const query="service CALIBRATION 13";
  assert.ok(bookmarkMatches(fields,bookmarkTerms(query,true)));
  assert.ok(!bookmarkMatches(fields,bookmarkTerms(query,false)));
  assert.ok(!bookmarkMatches(fields,bookmarkTerms("sensor 13",true)));
  assert.ok(bookmarkMatches([...fields,"Check sensor 13"],bookmarkTerms("sensor 13",true)));
});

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

test("table excerpts retain cell boundaries without changing the saved jump range",()=>{
  const rows=[{},{}], cell=row=>({parentElement:rows[row]});
  const first=cell(0), second=cell(0), next=cell(1);
  const nodes=[["Sensor ",first],["12",first],["Ready",second],["Spare",next]]
    .map(([data,value])=>({data,length:data.length,parentElement:{closest:()=>value}}));
  const item={index:5,start:3,text:"sor 12ReadySp"};
  assert.equal(bookmarkExcerpt({nodes},item),"sor 12 · Ready\nSp");
  assert.equal(item.text,"sor 12ReadySp");
  assert.equal(item.start,3);
});

test("undo restores two passages in order without duplicating an existing selection",()=>{
  const entries=[1,3,5].map(index=>({index,start:0,text:"Recheck",label:"Later",turn:(index+1)/2}));
  const items=entries.slice();
  const first={index:1,item:items.splice(1,1)[0]}, second={index:0,item:items.shift()};
  assert.equal(restoreBookmark(items,second),0);
  assert.equal(restoreBookmark(items,first),1);
  assert.equal(restoreBookmark(items,first),1);
  assert.deepEqual(items,entries);
});

test("bookmark data round-trips text and labels and rejects invalid stored items",()=>{
  const rows=[{index:3,start:0,text:"Use the spare gauge",label:"Fallback"}];
  assert.deepEqual(readBookmarks(null),[]);
  assert.deepEqual(readBookmarks(JSON.stringify(rows)),rows);
  for (const patch of [{index:3.5},{start:-2},{text:" "},{label:null},{excerpt:3},{context:null},{turn:-1}])
    assert.throws(()=>readBookmarks(JSON.stringify([{...rows[0],...patch}])),/Invalid bookmark/);
});
