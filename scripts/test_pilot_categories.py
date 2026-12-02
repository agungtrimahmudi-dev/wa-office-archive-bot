import unittest, tempfile, pathlib, sys, hashlib, json
sys.path.insert(0, str(pathlib.Path(__file__).parent))
from drive_pilot import Worker, album_parent, name_prefix_batch, READABLE_NAME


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
        self.generated = getattr(self, 'generated', 0) + 1
        return 'gen' + str(self.generated)

    def create(self, meta, receipt=None):
        self.posts += 1
        f = {**meta, 'trashed': False}
        if receipt:
            f.update(size=str(receipt['size']), md5Checksum=receipt['md5'])
        self.files[f['id']] = f
        return f

    def rename(self, i, n):
        self.files[i]['name'] = n


def receipt(base, name, data):
    p = base / 'images' / name
    p.write_bytes(data)
    return {'sourceKey': name, 'path': str(p), 'size': len(data),
            'sha256': hashlib.sha256(data).hexdigest(), 'mime': 'image/jpeg', 'extension': 'jpg'}


# Drive folder ids are 20+ characters. The worker validates the shape before any request,
# so fixtures use realistic ids instead of short placeholders.
P_HK = 'parent-hk000000000000001'
P_VHTS = 'parent-vhts0000000000001'
P_A = 'parent-aaaaaaaaaaaaaaaa1'
P_B = 'parent-bbbbbbbbbbbbbbbb1'


class Categories(unittest.TestCase):
    def test_each_category_gets_its_own_parent_folder(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            w.upload([receipt(base, 'h1', b'hk')], 'hk-batch', 'HK_2026-11-18_aaaa1111', P_HK)
            w.upload([receipt(base, 'v1', b'vhts')], 'vhts-batch', 'VHTS_2026-11-18_bbbb2222', P_VHTS)
            hk = w.batch('hk-batch'); vhts = w.batch('vhts-batch')
            self.assertEqual(hk['parentId'], P_HK)
            self.assertEqual(vhts['parentId'], P_VHTS)
            self.assertEqual(api.get(hk['folderId'])['parents'], [P_HK])
            self.assertEqual(api.get(vhts['folderId'])['parents'], [P_VHTS])
            self.assertEqual(len(api.children(P_HK)), 1)
            self.assertEqual(len(api.children(P_VHTS)), 1)

    def test_equal_folder_names_under_different_parents_are_not_a_collision(self):
        # Two categories live in different parents, so the same readable name is legal in
        # both. Comparing names without the parent rejected the second category outright.
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            w.upload([receipt(base, 'a1', b'x')], 'one', 'REPORT_2026-11-18_11111111', P_A)
            w.upload([receipt(base, 'a2', b'y')], 'two', 'REPORT_2026-11-18_11111111', P_B)
            self.assertNotEqual(w.batch('one')['folderId'], w.batch('two')['folderId'])
            self.assertEqual(api.posts, 4, 'two folders and two files')

    def test_same_name_in_the_same_parent_is_still_refused(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            w.upload([receipt(base, 'b1', b'x')], 'one', 'HK_2026-11-18_11111111', P_A)
            with self.assertRaisesRegex(RuntimeError, 'FOLDER_NAME_TAKEN'):
                w.upload([receipt(base, 'b2', b'y')], 'two', 'HK_2026-11-18_11111111', P_A)
            self.assertEqual(api.posts, 2, 'refusal happens before any folder POST')

    def test_readable_names_accept_every_admitted_image_type(self):
        # Receipts may be jpeg, png or webp. A jpg-only pattern rejected the other two
        # after the album had already been uploaded.
        for ext in ('jpg', 'png', 'webp'):
            self.assertRegex('VHTS_2026-11-18_001.' + ext, READABLE_NAME)
        self.assertNotRegex('SHP_2026-11-18_001.gif', READABLE_NAME)
        self.assertNotRegex('shp_2026-11-18_001.jpg', READABLE_NAME)

    def test_a_png_album_can_actually_be_renamed(self):
        # The constant alone proves nothing: the rename path must accept it end to end.
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            w.upload([receipt(base, 'p1', b'x')], 'one', 'SHP_2026-11-18_11111111', P_A)
            result = w.rename_batch('one', ['SHP_2026-11-18_001.png'])
            self.assertEqual(result['count'], 1)
            self.assertEqual(api.get(w.state['batches']['one']['keys'][0] and
                                     w.state['items'][w.state['batches']['one']['keys'][0]]['id'])['name'],
                             'SHP_2026-11-18_001.png')

    def test_rename_accepts_the_albums_own_category_and_refuses_a_foreign_one(self):
        # A prefix check that only ever rejects would also pass when every rename fails.
        # Both directions are asserted so the test cannot go green by refusing everything.
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            base = pathlib.Path(d); (base / 'images').mkdir()
            api = API(); w = Worker(api, base / 'journal.json')
            w.upload([receipt(base, 'c1', b'x')], 'one', 'HK_2026-11-18_11111111', P_A)
            with self.assertRaisesRegex(RuntimeError, 'MISMATCH'):
                w.rename_batch('one', ['SHP_2026-11-18_001.jpg'])
            result = w.rename_batch('one', ['HK_2026-11-18_001.jpg'])
            self.assertEqual(result['count'], 1)

    def test_category_prefixes_are_derived_from_the_keyword(self):
        self.assertEqual(name_prefix_batch({'keyword': '.VHTS'}), 'VHTS')
        self.assertEqual(name_prefix_batch({'keyword': '.SHP'}), 'SHP')
        self.assertIsNone(name_prefix_batch({'keyword': ''}))
        self.assertIsNone(name_prefix_batch({'keyword': '.'}))
        self.assertIsNone(name_prefix_batch({}))


class AlbumParent(unittest.TestCase):
    def _root(self, d, folders):
        root = pathlib.Path(d)
        (root / 'config').mkdir(parents=True, exist_ok=True)
        (root / 'config' / 'workspace.json').write_text(json.dumps({
            'root_folder_id': 'root', 'category_folders': folders}))
        (root / 'data' / 'local-pilot').mkdir(parents=True, exist_ok=True)
        return root

    def test_parent_comes_from_the_album_category(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            root = self._root(d, {'SHP': P_A, 'VHTS': P_VHTS})
            batch = {'snapshot': {'keyword': '.VHTS', 'folderId': P_VHTS}}
            self.assertEqual(album_parent(root, batch), P_VHTS)

    def test_a_snapshot_folder_that_disagrees_with_config_is_refused(self):
        # The album may not write to a folder this project was not configured for.
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            root = self._root(d, {'SHP': P_A, 'VHTS': P_VHTS})
            batch = {'snapshot': {'keyword': '.VHTS', 'folderId': P_A}}
            with self.assertRaisesRegex(RuntimeError, 'WORKSPACE_SCOPE'):
                album_parent(root, batch)

    def test_an_unconfigured_category_is_refused(self):
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            root = self._root(d, {'SHP': P_A})
            with self.assertRaisesRegex(RuntimeError, 'WORKSPACE_SCOPE'):
                album_parent(root, {'snapshot': {'keyword': '.HPB', 'folderId': P_B}})
            with self.assertRaisesRegex(RuntimeError, 'WORKSPACE_SCOPE'):
                album_parent(root, None)

    def test_dynamic_folders_accepts_new_category_under_root_and_refuses_outside_root_on_upload(self):
        import drive_pilot
        p_pkl = '1PklFolder0123456789'
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            root = pathlib.Path(d)
            (root / 'config').mkdir(parents=True, exist_ok=True)
            (root / 'config' / 'workspace.json').write_text(json.dumps({
                'root_folder_id': '1RootFolder0123456789',
                'allow_dynamic_folders': True,
                'category_folders': {'SHP': P_A},
            }))
            (root / 'data' / 'local-pilot').mkdir(parents=True, exist_ok=True)
            self.assertEqual(album_parent(root, {'snapshot': {'keyword': '.PKL', 'folderId': p_pkl}}), p_pkl)
            drive_pilot.validate_dynamic_parent(
                {'root_folder_id': '1RootFolder0123456789', 'allow_dynamic_folders': True},
                {'parents': ['1RootFolder0123456789']},
            )
            with self.assertRaisesRegex(RuntimeError, 'WORKSPACE_SCOPE'):
                drive_pilot.validate_dynamic_parent(
                    {'root_folder_id': '1RootFolder0123456789', 'allow_dynamic_folders': True},
                    {'parents': ['1OtherRoot0123456789']},
                )


if __name__ == '__main__':
    unittest.main()
