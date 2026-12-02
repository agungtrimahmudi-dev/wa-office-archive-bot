import unittest, tempfile, pathlib, sys
sys.path.insert(0,str(pathlib.Path(__file__).parent))
from drive_pilot import Worker
class API:
 def __init__(self): self.files={}; self.posts=0; self.uncertain=False
 def children(self,parent): return [f for f in self.files.values() if parent in f.get('parents',[]) and not f.get('trashed')]
 def get(self,id): return self.files.get(id)
 def new_id(self): return 'id'+str(len(self.files)+1)
 def create(self,meta,receipt=None):
  self.posts+=1; f={**meta,'trashed':False,'webViewLink':'https://drive.google.com/drive/folders/'+meta['id']}
  if receipt:f.update(size=str(receipt['size']),md5Checksum=receipt['md5'])
  self.files[f['id']]=f
  if self.uncertain: raise RuntimeError('lost response')
  return f
class Tests(unittest.TestCase):
 def test_uncertain_folder_reconciles_without_second_post(self):
  with tempfile.TemporaryDirectory() as d:
   api=API();api.uncertain=True;w=Worker(api,pathlib.Path(d)/'journal.json')
   with self.assertRaises(RuntimeError):w.prepare()
   api.uncertain=False; f=Worker(api,pathlib.Path(d)/'journal.json').prepare()
   self.assertEqual(f['id'],'id1');self.assertEqual(api.posts,1)
 def test_foreign_collision_stops(self):
  with tempfile.TemporaryDirectory() as d:
   api=API();api.files['foreign']={'id':'foreign','name':'UJI_INTEGRASI_01','parents':['C5Y6TrhbNGSrHf77ZOuUPJd3HLuX_Exx']}
   with self.assertRaisesRegex(RuntimeError,'DRIVE_CONFLICT'):Worker(api,pathlib.Path(d)/'journal.json').prepare()
   self.assertEqual(api.posts,0)
 def test_upload_verifies_and_replays_without_posts(self):
  import hashlib
  with tempfile.TemporaryDirectory() as d:
   base=pathlib.Path(d);(base/'images').mkdir();p=base/'images/a.image';p.write_bytes(b'image')
   r={'sourceKey':'one','path':str(p),'size':5,'sha256':hashlib.sha256(b'image').hexdigest(),'mime':'image/jpeg','extension':'jpg'}
   api=API();w=Worker(api,base/'journal.json');result=w.upload([r],'new')
   self.assertEqual(result['state'],'COMPLETE');self.assertEqual(result['count'],1)
   Worker(api,base/'journal.json').upload([r],'new');self.assertEqual(api.posts,2)
   api.files['id2']['md5Checksum']='bad'
   with self.assertRaisesRegex(RuntimeError,'CHECKSUM'):w.upload([r],'new')
 def test_uncertain_without_visible_result_does_not_retry(self):
  with tempfile.TemporaryDirectory() as d:
   api=API();api.uncertain=True;w=Worker(api,pathlib.Path(d)/'journal.json')
   with self.assertRaises(RuntimeError):w.prepare()
   api.files.clear();api.uncertain=False
   with self.assertRaisesRegex(RuntimeError,'UNCERTAIN_POST'):w.prepare()
   self.assertEqual(api.posts,1)
 def test_http_errors_classify_transient_vs_quota_and_auth_without_leaks(self):
  import drive_pilot
  class FakeResp:
   def __init__(self,code,payload=None): self.status_code=code; self._payload=payload; self.text='secret-raw-url'
   def json(self):
    if self._payload is None: raise ValueError('no json')
    return self._payload
  class FakeSession:
   def __init__(self,action): self.action=action
   def request(self,*a,**kw): return self.action()
  api=drive_pilot.API.__new__(drive_pilot.API)
  api.session=FakeSession(lambda: FakeResp(503,{'error':{'message':'backend'}}))
  with self.assertRaisesRegex(RuntimeError,'^DRIVE_TRANSIENT_HTTP$'): api.get('f1')
  api.session=FakeSession(lambda: FakeResp(429,{'error':{'errors':[{'reason':'rateLimitExceeded'}]}}))
  with self.assertRaisesRegex(RuntimeError,'^DRIVE_TRANSIENT_HTTP$'): api.get('f1')
  api.session=FakeSession(lambda: FakeResp(403,{'error':{'errors':[{'reason':'rateLimitExceeded'}]}}))
  with self.assertRaisesRegex(RuntimeError,'^DRIVE_TRANSIENT_HTTP$'): api.get('f1')
  api.session=FakeSession(lambda: FakeResp(403,{'error':{'errors':[{'reason':'storageQuotaExceeded'}]}}))
  with self.assertRaisesRegex(RuntimeError,'^DRIVE_QUOTA_OR_PERMISSION$'): api.get('f1')
  api.session=FakeSession(lambda: FakeResp(401,{}))
  with self.assertRaisesRegex(RuntimeError,'^DRIVE_AUTH_ERROR$'): api.get('f1')
  def net_down(): raise TimeoutError('timed out secret')
  api.session=FakeSession(net_down)
  with self.assertRaisesRegex(RuntimeError,'^DRIVE_TRANSIENT_HTTP$'): api.get('f1')
  self.assertTrue({'DRIVE_TRANSIENT_HTTP','DRIVE_AUTH_ERROR','DRIVE_QUOTA_OR_PERMISSION','DRIVE_HTTP_FAILED'}.issubset(drive_pilot.ALLOWED_ERRORS))
if __name__=='__main__':unittest.main()
