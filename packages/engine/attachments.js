import fs from "node:fs/promises";
import path from "node:path";
import { readText, unchanged, validText } from "./text-file.js";
import { targetFile } from "./workspace.js";

const imageLimit = 4 * 1024 * 1024;
const reviewedImages = new WeakMap();
const selectionLimit = 64 * 1024;
const mimeTypes = {".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp"};
const invalidImage = () => Error("Choose an intact, static PNG, JPEG or WebP image with a matching file extension.");
const crcTable=Uint32Array.from({length:256},(_,byte)=>{
  for (let bit=0;bit<8;bit++) byte=(byte>>>1) ^ ((byte&1) ? 0xedb88320 : 0);
  return byte;
});
function chunkCrc(data) {
  let value=0xffffffff;
  for (const byte of data) value=crcTable[(value^byte)&255] ^ (value>>>8);
  return (~value)>>>0;
}

function pngSize(data) {
  if (!data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw invalidImage();
  let size, pixels=false;
  for (let pos=8;pos+12<=data.length;) {
    const length=data.readUInt32BE(pos), type=data.toString("ascii",pos+4,pos+8), end=pos+8+length;
    if (end+4>data.length || chunkCrc(data.subarray(pos+4,end))!==data.readUInt32BE(end)) throw invalidImage();
    if (pos===8) {
      if (type!=="IHDR" || length!==13) throw invalidImage();
      size=[data.readUInt32BE(pos+8),data.readUInt32BE(pos+12)];
    } else if (type==="IHDR" || type==="acTL") throw invalidImage();
    if (type==="IDAT" && length) pixels=true;
    if (type==="IEND" && !length && end+4===data.length && pixels) return size;
    pos=end+4;
  }
  throw invalidImage();
}

function jpegSize(data) {
  if (data.length<4 || data.readUInt16BE()!==0xffd8 || data.readUInt16BE(data.length-2)!==0xffd9) throw invalidImage();
  let pos=2,size;
  while (pos+4<data.length) {
    if (data[pos++]!==0xff) break;
    while (data[pos]===0xff) pos++;
    const marker=data[pos++];
    if (pos+2>data.length) break;
    const length=data.readUInt16BE(pos);
    if (length<2 || pos+length>data.length-2) break;
    if (marker>=0xc0 && marker<=0xcf && ![0xc4,0xc8,0xcc].includes(marker)) {
      if (length<8) break;
      size=[data.readUInt16BE(pos+5),data.readUInt16BE(pos+3)];
    }
    if (marker===0xda && length>=6 && pos+length<data.length-2 && size) return size;
    pos+=length;
  }
  throw invalidImage();
}

function webpSize(data) {
  if (data.length<20 || data.toString("ascii",0,4)!=="RIFF" || data.readUInt32LE(4)!==data.length-8 ||
      data.toString("ascii",8,12)!=="WEBP") throw invalidImage();
  let size,canvas,pos=12;
  for (;pos+8<=data.length;) {
    const type=data.toString("ascii",pos,pos+4),length=data.readUInt32LE(pos+4),start=pos+8;
    pos=start+length+(length%2);
    if (pos>data.length) throw invalidImage();
    if (type==="VP8X") {
      if (length!==10 || data[start]&2) throw invalidImage();
      canvas=[1+data.readUIntLE(start+4,3),1+data.readUIntLE(start+7,3)];
    }
    if (type==="VP8 " && length>=10 && data.readUIntBE(start+3,3)===0x9d012a)
      size=[data.readUInt16LE(start+6)&0x3fff,data.readUInt16LE(start+8)&0x3fff];
    if (type==="VP8L" && length>=5 && data[start]===0x2f) {
      const bits=data.readUInt32LE(start+1);
      size=[1+(bits&0x3fff),1+((bits>>>14)&0x3fff)];
    }
  }
  if (!size || pos!==data.length || canvas && (canvas[0]!==size[0] || canvas[1]!==size[1])) throw invalidImage();
  return size;
}

function imageAttachment(name,bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>imageLimit) throw Error("Choose an image of up to 4 MiB.");
  if (!name || name!==path.posix.basename(name) || name!==path.win32.basename(name) || /[\p{Cc}]/u.test(name)) throw invalidImage();
  const data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const mimeType=mimeTypes[path.extname(name).toLowerCase()];
  if (!mimeType) throw invalidImage();
  const [width,height]=mimeType==="image/png"?pngSize(data):mimeType==="image/jpeg"?jpegSize(data):webpSize(data);
  if (!width || !height || width>16384 || height>16384 || width*height>32_000_000) throw Error("Choose an image within 32 megapixels and 16,384 pixels per side.");
  return {kind:"image",name,bytes:data,mimeType,width,height};
}

function imageCaption(value) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 1400 || !validText(value))
    throw Error("Choose an image caption of up to 1400 readable characters.");
  return value;
}

export function reviewImage(name, bytes, caption) {
  const image = imageAttachment(name, bytes);
  if (caption !== undefined) image.caption = imageCaption(caption);
  reviewedImages.set(image,{name,width:image.width,height:image.height,size:bytes.length});
  return image;
}

export async function readImage(file) {
  return readRegularImage(file,await fs.lstat(file));
}

async function readRegularImage(file,stat) {
  if (!stat.isFile() || !stat.size || stat.size>imageLimit) throw Error("Choose a regular image file of up to 4 MiB.");
  const handle=await fs.open(file,"r");
  try {
    if (!unchanged(await handle.stat(),stat)) throw Error("Image changed before reading.");
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw Error("Image changed while reading.");
      offset+=bytesRead;
    }
    if (!unchanged(await handle.stat(),stat)) throw Error("Image changed while reading.");
    return reviewImage(path.basename(file),bytes);
  } finally { await handle.close(); }
}

export const viewImageTool = {type:"function",function:{name:"view_image",
  description:"Inspect a static PNG, JPEG or WebP inside the workspace by relative path. The image is supplied to an image-capable model on this turn.",
  parameters:{type:"object",properties:{path:{type:"string"}},required:["path"],additionalProperties:false}}};

function encodeImage(image) {
  const base64=image.bytes.toString("base64");
  return {base64,url:"data:"+image.mimeType+";base64,"+base64};
}

const imageTokens = image => 85+170*Math.ceil(image.width/512)*Math.ceil(image.height/512);

export async function readWorkspaceImage(root,name) {
  const {file,stat}=await targetFile(root,name);
  if (!stat || stat.nlink!==1) throw Error("Choose an existing, regular workspace image without aliases.");
  const image=await readRegularImage(file,stat);
  return {...encodeImage(image),tokens:imageTokens(image),size:image.bytes.length,
    label:path.relative(root,file).split(path.sep).join("/")+" ("+image.width+"×"+image.height+")"};
}

export function selection(name,startLine,endLine,text) {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine<1 || endLine<startLine || endLine-startLine>=256)
    throw Error("Choose a 1-based inclusive selection of 1 to 256 lines.");
  if (!name || path.win32.isAbsolute(name) || /[:\p{Cc}]/u.test(name) || name.split(/[\\/]/).some(s=>!s || s==="." || s===".." || s.toLowerCase()===".git"))
    throw Error("Use a relative workspace path for the selected code.");
  if (!text || !validText(text) || Buffer.byteLength(text)>selectionLimit)
    throw Error("Choose a nonempty UTF-8 code selection of up to 64 KiB.");
  return {kind:"selection",name:name.replaceAll("\\","/"),startLine,endLine,text};
}

export function selectionFromPreview(name,source,start,end,firstLine=1) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end>source.length || start>=end)
    throw Error("Highlight text within the current file preview.");
  for (const offset of [start,end]) {
    if (source[offset]==="\n" && source[offset-1]==="\r") throw Error("Select a complete line ending.");
  }
  const breaks=text=>(text.match(/\r\n|[\r\n]/g) || []).length;
  const text=source.slice(start,end);
  const first=firstLine+breaks(source.slice(0,start));
  const last=first+breaks(text)-Number(/[\r\n]$/.test(text));
  return selection(name,first,last,text);
}

export async function readSelection(workspace,name,startLine,endLine,{clipEnd=false}={}) {
  const root=await fs.realpath(workspace || process.cwd());
  const {file,stat}=await targetFile(root,name);
  if (!stat?.isFile() || stat.nlink!==1) throw Error("Choose a regular workspace file without aliases.");
  const text=await readText(file,stat,{startLine,endLine});
  const lines=text.split(/\r\n|\n|\r/).length - Number(/[\r\n]$/.test(text));
  if (endLine-startLine+1>lines) {
    if (!clipEnd || !text) throw Error("Selection ends beyond the end of the file.");
    endLine=startLine+lines-1;
  }
  return selection(path.relative(root,file),startLine,endLine,text);
}

export function turnAttachments(items, {estimateOnly=false} = {}) {
  if (!Array.isArray(items) || items.length>8) throw Error("Choose up to eight attachments per turn.");
  const sections=[],images=[],selectionPaths=[];
  let total=0,tokens=0;
  for (const item of items) {
    if (typeof item?.name!=="string") throw Error("Attachments must contain a name.");
    if (item.kind==="image") {
      // Reuse the dimensions of images already reviewed in the picker while typing.
      // Sending always validates the bytes again.
      const image=(estimateOnly && reviewedImages.get(item)) || imageAttachment(item.name,item.bytes);
      total+=image.size ?? image.bytes.length;
      if (total>2*imageLimit) throw Error("Choose up to 8 MiB of images per turn.");
      const cost=imageTokens(image);
      if (estimateOnly) images.push({width:image.width,height:image.height,tokens:cost});
      else images.push(encodeImage(image));
      tokens+=cost;
      const caption = imageCaption(item.caption);
      sections.push("Image: "+image.name+" ("+image.width+"×"+image.height+")"+(caption ? "\n"+caption : ""));
    } else if (item.kind==="selection") {
      const {name,startLine,endLine,text}=selection(item.name,item.startLine,item.endLine,item.text);
      if (!selectionPaths.includes(name)) selectionPaths.push(name);
      sections.push("Selected code: "+name+":"+startLine+"-"+endLine+"\n"+text);
    } else {
      if (item.kind && item.kind!=="text" || typeof item.text!=="string") throw Error("Attachments must contain a name and text.");
      sections.push("Attachment: "+item.name+"\n"+item.text);
    }
  }
  return {sections,images,tokens,selectionPaths};
}

// Store the boundaries and any locally disambiguated headings. The sanitized
// message already contains the submitted snapshots.
export function attachmentLayout(prompt,sections,storedContent,clean,imageNote,headings) {
  const text = clean(prompt);
  const chunks = sections.map(clean);
  const prefix = (text ? [text,...chunks] : chunks).join("\n\n");
  // A redaction can span the prompt/attachment boundary. In that case retain
  // the original sanitized display rather than infer an incorrect boundary.
  if (!storedContent.startsWith(prefix)) return;
  const layout={promptLength:text.length, sectionLengths:chunks.map(chunk=>chunk.length), imageNoteLength:imageNote.length};
  if (Array.isArray(headings) && headings.length===chunks.length && headings.some(Boolean))
    layout.headings=headings.map(heading=>typeof heading==="string" && !/[\r\n]/.test(heading) ? clean(heading) : null);
  return layout;
}
