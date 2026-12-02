// Explicit-call read only; caller supplies authorized HTTP and folder-read boundary.
import {normalizePhone} from './account-naming.js';
const HEADER=['ID Kategori','Keyword','Nama Kategori','Folder Drive ID','Aktif','Catatan'];
const ROSTER_HEADER=['Nomor WA','Nama Folder'];

export function parseRosterSheet(sheet){
 const values=sheet?.values;
 if(!Array.isArray(values)||values.length<2)return [];
 const hdr=values[0];
 if(!Array.isArray(hdr)||hdr[0]!==ROSTER_HEADER[0]||hdr[1]!==ROSTER_HEADER[1])return [];
 const rows=[];
 for(const r of values.slice(1)){
  if(!Array.isArray(r)||!r.some(v=>v!==''&&v!=null))continue;
  const rawPhone=typeof r[0]==='number'?String(r[0]):typeof r[0]==='string'?r[0].trim():'';
  const name=typeof r[1]==='string'?r[1].trim():'';
  const lid=typeof r[2]==='string'?r[2].trim():'';
  const flag=r.length>3&&r[3]!==''&&r[3]!=null?r[3]:true;
  if(!name||(!rawPhone&&!lid))continue;
  const phone=rawPhone?(normalizePhone(rawPhone)||rawPhone):'';
  rows.push({phone,name,lid,active:flag===true||flag==='TRUE'});
 }
 return rows;
}

export async function refreshCategories({core,workspace,http,validateFolder,rosterSheet=null}) {
 try {
  if(typeof http!=='function'||typeof validateFolder!=='function'||!workspace?.spreadsheet_id||!workspace.root_folder_id)throw Error();
  const response=await http(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(workspace.spreadsheet_id)}/values/${encodeURIComponent('Kategori!A:F')}?valueRenderOption=UNFORMATTED_VALUE`,{method:'GET'});
  if(!response.ok)throw Error();
  const {values}=await response.json();
  if(!Array.isArray(values)||JSON.stringify(values[0])!==JSON.stringify(HEADER))throw Error();
  const dynamicFolders=workspace.allow_dynamic_folders===true;
  const allowed=new Set(Object.values(workspace.category_folders??{})),ids=new Set(),keywords=new Set();
  const rows=values.slice(1).filter(r=>r.some(v=>v!==''&&v!=null)).map(r=>{
   const [id,keyword,name,folderId,flag]=r;
   const idValid=dynamicFolders?/^[A-Za-z0-9_-]{1,128}$/.test(String(folderId??'')):allowed.has(folderId)&&core.allowedFolders.has(folderId);
   if(![id,keyword,name,folderId].every(v=>typeof v==='string'&&v.trim()===v&&v)||!/^\.[A-Za-z][A-Za-z0-9_]*$/.test(keyword)||!idValid||ids.has(id.toLowerCase())||keywords.has(keyword.toLowerCase())||![true,false,'TRUE','FALSE'].includes(flag))throw Error();
   ids.add(id.toLowerCase());keywords.add(keyword.toLowerCase());
   return {id,keyword,name,folderId,active:flag===true||flag==='TRUE'};
  });
  if(!rows.length)throw Error();
  const uniqueFolders=[...new Set(rows.map(r=>r.folderId))];
  for(const id of uniqueFolders){
   const f=await validateFolder(id);
   if(f?.id!==id||f.mimeType!=='application/vnd.google-apps.folder'||f.trashed!==false||!f.parents?.includes(workspace.root_folder_id)||f.capabilities?.canAddChildren!==true)throw Error();
  }
  if(dynamicFolders)for(const id of uniqueFolders)core.allowedFolders.add(id);
  if(rosterSheet&&typeof core.setRoster==='function')core.setRoster(parseRosterSheet(rosterSheet));
  return core.configure(rows);
 }catch {
  core.record('CONFIG_REFRESH_FAILED');return {accepted:false,reason:'CONFIG_REFRESH_FAILED',cached:!!core.configuration()};
 }
}
// Use the same injected authorized HTTP contract; no credentials read here.
export function googleFolderReader(http){return async id=>{
 const r=await http(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=id,mimeType,trashed,parents,capabilities(canAddChildren)`,{method:'GET'});
 if(!r.ok)throw Error('FOLDER_READ_FAILED');return r.json();
};}
