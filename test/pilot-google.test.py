import unittest
import importlib.util
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
class TestSnapshot(unittest.TestCase):
 def test_rejects_unexpected_urls_without_request(self):
  p=Path(__file__).resolve().parents[1]/'scripts/google_pilot.py'
  self.assertTrue(p.exists(), 'GET-only office snapshot bridge missing')
  spec=importlib.util.spec_from_file_location('pilot_google',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
  self.assertFalse(m.allowed_url('https://evil.invalid/token'))
  self.assertFalse(m.allowed_url('https://www.googleapis.com/drive/v3/files'))
  self.assertTrue(m.allowed_url('https://www.googleapis.com/drive/v3/files/f?fields=id'))
 def test_snapshot_folder_ids_includes_valid_sheet_folders_when_dynamic(self):
  p=Path(__file__).resolve().parents[1]/'scripts/google_pilot.py'
  spec=importlib.util.spec_from_file_location('pilot_google',p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
  ws={'category_folders':{'HK':'g42YBZ-oQ0PF19llcokWNT77H3NLpxhz'},'allow_dynamic_folders':True}
  sheet={'values':[['ID Kategori','Keyword','Nama Kategori','Folder Drive ID','Aktif','Catatan'],['k1','.HK','HK','g42YBZ-oQ0PF19llcokWNT77H3NLpxhz',True,''],['k2','.PKL','PKL','1AbCdEfGhIjKlMnOpQrStUvWxYz123456',True,''],['bad','.BAD','Bad','../escape',True,'']]}
  ids=m.snapshot_folder_ids(sheet,ws)
  self.assertEqual(ids,['g42YBZ-oQ0PF19llcokWNT77H3NLpxhz','1AbCdEfGhIjKlMnOpQrStUvWxYz123456'])
if __name__=='__main__': unittest.main()
