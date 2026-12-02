import unittest, tempfile, pathlib, sys, hashlib
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from drive_pilot import Worker


def scratch():
    """TemporaryDirectory never creates its parent; a fresh clone has no test/.scratch."""
    base = pathlib.Path(__file__).resolve().parents[1] / 'test/.scratch'
    base.mkdir(parents=True, exist_ok=True)
    return base


class API:
    def __init__(self):
        self.files = {}
        self.posts = 0
        self.generated = 0
        self.patches = []

    def children(self, parent):
        return [dict(f) for f in self.files.values() if parent in f.get('parents', []) and not f.get('trashed')]

    def get(self, i):
        f = self.files.get(i)
        return dict(f) if f else None

    def new_id(self):
        self.generated += 1
        return 'gen' + str(self.generated)

    def create(self, meta, receipt=None):
        self.posts += 1
        f = {**meta, 'trashed': False}
        if receipt:
            f.update(size=str(receipt['size']), md5Checksum=receipt['md5'])
        self.files[f['id']] = f
        return dict(f)

    def rename(self, i, n):
        self.patches.append((i, n))
        self.files[i]['name'] = n


def receipt(base, name, data):
    p = base / 'images' / name
    p.write_bytes(data)
    return {'sourceKey': name, 'path': str(p), 'size': len(data),
            'sha256': hashlib.sha256(data).hexdigest(), 'mime': 'image/jpeg', 'extension': 'jpg'}


class RenameBatch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=scratch())
        self.base = pathlib.Path(self.tmp.name)
        (self.base / 'images').mkdir()
        self.api = API()
        self.w = Worker(self.api, self.base / 'journal.json')

    def tearDown(self):
        self.tmp.cleanup()

    def test_rename_is_scoped_to_one_album(self):
        self.w.upload([receipt(self.base, 'a1', b'a'), receipt(self.base, 'a2', b'b')], 'one', 'SHP_2026-11-18_001')
        self.w.upload([receipt(self.base, 'b1', b'c')], 'two', 'SHP_2026-11-18_002')
        before_two = [dict(f) for f in self.api.children(self.w.batch('two')['folderId'])]
        result = self.w.rename_batch('one', ['SHP_2026-11-18_001.jpg', 'SHP_2026-11-18_002.jpg'])
        self.assertEqual(result['count'], 2)
        self.assertEqual(len(self.api.patches), 2)
        after_two = [dict(f) for f in self.api.children(self.w.batch('two')['folderId'])]
        self.assertEqual(before_two, after_two, 'the other album must be untouched')

    def test_repeating_a_rename_does_not_patch_twice(self):
        self.w.upload([receipt(self.base, 'c1', b'x')], 'one', 'SHP_2026-11-18_001')
        self.w.rename_batch('one', ['SHP_2026-11-18_001.jpg'])
        self.w.rename_batch('one', ['SHP_2026-11-18_001.jpg'])
        self.assertEqual(len(self.api.patches), 1)

    def test_rename_refuses_name_collision_inside_the_same_album(self):
        self.w.upload([receipt(self.base, 'd1', b'x'), receipt(self.base, 'd2', b'y')], 'one', 'SHP_2026-11-18_001')
        with self.assertRaisesRegex(RuntimeError, 'PILOT_SCOPE'):
            self.w.rename_batch('one', ['SHP_2026-11-18_001.jpg', 'SHP_2026-11-18_001.jpg'])
        self.assertEqual(len(self.api.patches), 0)

    def test_rename_refuses_an_incomplete_album(self):
        self.w.upload([receipt(self.base, 'e1', b'x')], 'one', 'SHP_2026-11-18_001')
        self.w.state['batches']['one']['complete'] = False
        self.w.save()
        with self.assertRaisesRegex(RuntimeError, 'BATCH_NOT_COMPLETE'):
            self.w.rename_batch('one', ['SHP_2026-11-18_001.jpg'])

    def test_rename_detects_tampered_remote_checksum(self):
        self.w.upload([receipt(self.base, 'f1', b'x')], 'one', 'SHP_2026-11-18_001')
        key = self.w.batch('one')['keys'][0]
        self.api.files[self.w.state['items'][key]['id']]['md5Checksum'] = 'tampered'
        with self.assertRaisesRegex(RuntimeError, 'MISMATCH'):
            self.w.rename_batch('one', ['SHP_2026-11-18_001.jpg'])

    def test_upload_with_readable_names_creates_files_directly_and_stays_idempotent(self):
        items = [receipt(self.base, 'g1', b'a'), receipt(self.base, 'g2', b'b')]
        names = ['SHP_2026-11-18_001.jpg', 'SHP_2026-11-18_002.jpg']
        res = self.w.upload(items, 'auto-one', 'SHP_2026-11-18_abcd1234', readable_names=names)
        self.assertEqual([f['name'] for f in res['files']], names)
        self.assertEqual(len(self.api.patches), 0, 'no extra rename PATCH needed for fresh upload')
        self.assertEqual(self.w.batch('auto-one').get('readable'), True)
        # Re-running rename_batch or upload replay stays idempotent with 0 extra POST/PATCH.
        posts_before = self.api.posts
        self.w.upload(items, 'auto-one', 'SHP_2026-11-18_abcd1234', readable_names=names)
        self.w.rename_batch('auto-one', names)
        self.assertEqual(self.api.posts, posts_before)
        self.assertEqual(len(self.api.patches), 0)

    def test_upload_with_invalid_readable_name_refuses_before_touching_drive(self):
        items = [receipt(self.base, 'h1', b'a')]
        with self.assertRaisesRegex(RuntimeError, 'PILOT_SCOPE'):
            self.w.upload(items, 'bad-name', 'SHP_2026-11-18_abcd1234', readable_names=['bad.jpg'])
        with self.assertRaisesRegex(RuntimeError, 'MISMATCH'):
            self.w.upload(items, 'wrong-prefix', 'SHP_2026-11-18_abcd1234', readable_names=['HK_2026-11-18_001.jpg'])
        with self.assertRaisesRegex(RuntimeError, 'PILOT_SCOPE'):
            self.w.upload(items, 'wrong-ext', 'SHP_2026-11-18_abcd1234', readable_names=['SHP_2026-11-18_001.png'])
        self.assertEqual(self.api.posts, 0)

    def test_upload_upgrades_partial_hash_item_to_readable_name_via_rename(self):
        import hashlib
        r = receipt(self.base, 'leg1', b'legacy')
        key = hashlib.sha256(r['sourceKey'].encode()).hexdigest()
        folder = self.api.create({'id': 'folder-leg', 'name': 'SHP_2026-11-18_11111111', 'mimeType': 'application/vnd.google-apps.folder', 'parents': ['C5Y6TrhbNGSrHf77ZOuUPJd3HLuX_Exx'], 'appProperties': {'pilotOwner': self.w.state['marker'], 'pilotItem': 'folder:leg'}})
        props = {'pilotOwner': self.w.state['marker'], 'pilotItem': key}
        remote = self.api.create({'id': 'file-leg', 'name': key + '.jpg', 'mimeType': 'image/jpeg', 'parents': ['folder-leg'], 'appProperties': props}, {**r, 'md5': hashlib.md5(b'legacy').hexdigest()})
        self.w.state['batches']['leg'] = {'folderId': 'folder-leg', 'folderName': 'SHP_2026-11-18_11111111', 'parentId': 'C5Y6TrhbNGSrHf77ZOuUPJd3HLuX_Exx', 'keys': [key], 'complete': False}
        self.w.state['items']['folder:leg'] = {'id': 'folder-leg', 'intent': True, 'verified': True, 'remote': folder}
        self.w.state['items'][key] = {'id': 'file-leg', 'intent': True, 'verified': True, 'remote': remote}
        self.w.save()

        res = self.w.upload([r], 'leg', 'SHP_2026-11-18_11111111', readable_names=['SHP_2026-11-18_001.jpg'])
        self.assertEqual(res['files'][0]['name'], 'SHP_2026-11-18_001.jpg')
        self.assertEqual(len(self.api.patches), 1)
        self.assertEqual(self.w.batch('leg').get('readable'), True)


if __name__ == '__main__':
    unittest.main()
