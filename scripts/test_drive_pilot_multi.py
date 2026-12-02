import unittest, tempfile, pathlib, sys, hashlib, json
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

    def children(self, parent):
        return [f for f in self.files.values() if parent in f.get('parents', []) and not f.get('trashed')]

    def get(self, i):
        return self.files.get(i)

    def new_id(self):
        self.posts_id = getattr(self, 'posts_id', 0) + 1
        return 'gen' + str(self.posts_id)

    def create(self, meta, receipt=None):
        self.posts += 1
        f = {**meta, 'trashed': False}
        if receipt:
            f.update(size=str(receipt['size']), md5Checksum=receipt['md5'])
        self.files[f['id']] = f
        return f


def receipt(base, name, data):
    p = base / 'images' / name
    p.write_bytes(data)
    return {'sourceKey': name, 'path': str(p), 'size': len(data),
            'sha256': hashlib.sha256(data).hexdigest(), 'mime': 'image/jpeg', 'extension': 'jpg'}


class MultiBatch(unittest.TestCase):
    def test_two_albums_get_separate_folders_and_keep_their_own_children(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            r1 = receipt(base, 'a1', b'first-image')
            r2 = receipt(base, 'a2', b'second-image')
            w.upload([r1], 'batch-one', 'SHP_2026-11-18_001')
            w.upload([r2], 'batch-two', 'SHP_2026-11-18_002')
            one = w.batch('batch-one'); two = w.batch('batch-two')
            self.assertNotEqual(one['folderId'], two['folderId'], 'each album needs its own folder')
            self.assertEqual(len(api.children(one['folderId'])), 1)
            self.assertEqual(len(api.children(two['folderId'])), 1)
            self.assertEqual(w.state['batches']['batch-one']['complete'], True)
            self.assertEqual(w.state['batches']['batch-two']['complete'], True)
            self.assertEqual(api.posts, 4, 'two folders plus two files')

    def test_replaying_one_album_never_touches_another(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            r1 = receipt(base, 'b1', b'alpha')
            r2 = receipt(base, 'b2', b'beta')
            w.upload([r1], 'alpha', 'SHP_A')
            w.upload([r2], 'beta', 'SHP_B')
            posts = api.posts
            Worker(api, base / 'journal.json').upload([r1], 'alpha', 'SHP_A')
            self.assertEqual(api.posts, posts, 'verified album must not repost on replay')
            self.assertEqual(len(api.children(w.batch('beta')['folderId'])), 1)

    def test_same_folder_name_for_a_second_album_is_refused(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            w.upload([receipt(base, 'c1', b'one')], 'first', 'SHP_DUP')
            with self.assertRaisesRegex(RuntimeError, 'FOLDER_NAME_TAKEN'):
                w.upload([receipt(base, 'c2', b'two')], 'second', 'SHP_DUP')
            self.assertEqual(api.posts, 2, 'refusal must happen before any folder POST')

    def test_folder_name_is_validated_before_touching_drive(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            for bad in ['', 'SHP/../x', 'SHP name', 'a' * 200, 'SHP_中文']:
                with self.assertRaisesRegex(RuntimeError, 'FOLDER_NAME_INVALID'):
                    w.upload([receipt(base, 'd1', b'x')], 'bad' + str(len(bad)), bad)
            self.assertEqual(api.posts, 0)

    def test_a_failed_album_does_not_block_the_next_one(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            broken = receipt(base, 'e1', b'broken')
            with self.assertRaisesRegex(RuntimeError, 'LOCAL_CHECKSUM'):
                w.upload([{**broken, 'sha256': '0' * 64}], 'bad', 'SHP_BAD')
            self.assertEqual(w.state['batches'].get('bad'), None, 'failed album leaves no batch state')
            w.upload([receipt(base, 'e2', b'good')], 'good', 'SHP_GOOD')
            self.assertEqual(w.batch('good')['complete'], True)
            self.assertEqual(w.batch('bad') is None, True)

    def test_legacy_single_batch_journal_still_loads(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d)
            legacy = {'marker': 'm', 'items': {'folder': {'id': 'f1'}, 'k1': {'id': 'id1'}},
                      'batch': 'old-batch', 'keys': ['k1'], 'complete': True}
            (base / 'journal.json').write_text(json.dumps(legacy))
            w = Worker(API(), base / 'journal.json')
            self.assertEqual(w.state['batches']['old-batch']['folderId'], 'f1')
            self.assertEqual(w.state['batches']['old-batch']['keys'], ['k1'])
            self.assertEqual(w.state['batches']['old-batch']['complete'], True)


if __name__ == '__main__':
    unittest.main()
