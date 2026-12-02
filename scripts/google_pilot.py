"""GET-only office configuration snapshot. No tokens leave this process."""
import json
import re
from pathlib import Path
from urllib.parse import urlparse, quote
from google_creds import load_session, workspace_path

def allowed_url(url):
 p=urlparse(url)
 return p.scheme=='https' and ((p.netloc=='www.googleapis.com' and bool(re.fullmatch(r'/drive/v3/files/[^/]+',p.path))) or (p.netloc=='sheets.googleapis.com' and bool(re.fullmatch(r'/v4/spreadsheets/[^/]+/values/[^/]+',p.path))))

def snapshot_folder_ids(sheet, workspace):
 seen,ids=set(),[]
 for fid in (workspace.get('category_folders') or {}).values():
  if isinstance(fid,str) and fid not in seen:
   seen.add(fid);ids.append(fid)
 if workspace.get('allow_dynamic_folders') is True:
  for row in (sheet or {}).get('values',[])[1:]:
   if isinstance(row,list) and len(row)>=4:
    fid=row[3]
    if isinstance(fid,str) and re.fullmatch(r'[A-Za-z0-9_-]{10,128}',fid) and fid not in seen:
     seen.add(fid);ids.append(fid)
 return ids

def main():
 workspace=json.loads(workspace_path(Path(__file__).resolve().parents[1]).read_text(encoding='utf-8'))
 session,account_verified=load_session(workspace)
 def get(url):
  if not allowed_url(url): raise RuntimeError()
  r=session.get(url,timeout=30,allow_redirects=False)
  if r.status_code!=200: raise RuntimeError()
  return r.json()
 def get_optional(url):
  if not allowed_url(url): raise RuntimeError()
  r=session.get(url,timeout=30,allow_redirects=False)
  if r.status_code in (400,404): return None
  if r.status_code!=200: raise RuntimeError()
  return r.json()
 try:
  base='https://www.googleapis.com/drive/v3/files/'
  fields='?fields=id,mimeType,trashed,parents,capabilities(canAddChildren)&supportsAllDrives=true'
  sheet=get('https://sheets.googleapis.com/v4/spreadsheets/'+workspace['spreadsheet_id']+'/values/'+quote('Kategori!A:F',safe='')+'?valueRenderOption=UNFORMATTED_VALUE')
  roster_sheet=get_optional('https://sheets.googleapis.com/v4/spreadsheets/'+workspace['spreadsheet_id']+'/values/'+quote('Anggota!A:D',safe='')+'?valueRenderOption=UNFORMATTED_VALUE')
  folders={id:get(base+quote(id,safe='')+fields) for id in snapshot_folder_ids(sheet,workspace)}
  print(json.dumps({'accountVerified':account_verified,'sheet':sheet,'folders':folders,'rosterSheet':roster_sheet}))
 finally: session.close()
if __name__=='__main__':
 try: main()
 except Exception: print('{"error":"OFFICE_GET_FAILED"}');raise SystemExit(1)
