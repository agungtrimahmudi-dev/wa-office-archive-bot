import unittest, tempfile, pathlib, json, hashlib
from drive_pilot import Worker


def scratch():
    """TemporaryDirectory never creates its parent; a fresh clone has no test/.scratch."""
    base = pathlib.Path(__file__).resolve().parents[1] / 'test/.scratch'
    base.mkdir(parents=True, exist_ok=True)
    return base

class Naming(unittest.TestCase):
 def test_rename_reconciles_same_ids_and_upload_names(self):
  with tempfile.TemporaryDirectory(dir=scratch()) as d:
   class API:
    def __init__(self): self.patches=[]; self.files={}
    def get(self,i): return dict(self.files[i])
    def children(self,p): return [dict(f) for f in self.files.values() if f['parents']==[p]]
    def rename(self,i,n): self.patches.append((i,n));self.files[i]['name']=n
   a=API();w=Worker(a,pathlib.Path(d)/'journal.json');w.state.update(complete=True,batch='b',keys=['k1','k2'])
   for i,k in enumerate(w.state['keys']):
    f={'id':k,'name':k+'.jpg','parents':['folder'],'mimeType':'image/jpeg','trashed':False,'appProperties':{'pilotOwner':w.state['marker'],'pilotItem':k},'size':'5','md5Checksum':'md5'}
    a.files[k]=f;w.state['items'][k]={'id':k,'verified':True,'remote':dict(f)}
   a.files['folder']={'id':'folder','name':'UJI_INTEGRASI_01','parents':['parent']};w.state['items']['folder']={'id':'folder'};w.save()
   result=w.rename_completed(['SHP_2026-11-18_001.jpg','SHP_2026-11-18_002.jpg'])
   self.assertEqual(result['count'],2);self.assertEqual(len(a.patches),2)
   w=Worker(a,w.path);w.rename_completed(['SHP_2026-11-18_001.jpg','SHP_2026-11-18_002.jpg']);self.assertEqual(len(a.patches),2)
   self.assertEqual(w.state['items']['k1']['readableName'],'SHP_2026-11-18_001.jpg')
   a.files['k2']['md5Checksum']='bad'
   with self.assertRaisesRegex(RuntimeError,'MISMATCH'):w.rename_completed(['SHP_2026-11-18_001.jpg','SHP_2026-11-18_002.jpg'])
if __name__=='__main__':unittest.main()
