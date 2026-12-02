import hashlib
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import drive_pilot
from drive_pilot import Worker, FOLDER_MIME


def scratch():
    base = pathlib.Path(__file__).resolve().parents[1] / 'test/.scratch'
    base.mkdir(parents=True, exist_ok=True)
    return base


class API:
    def __init__(self):
        self.files = {}
        self.posts = 0
        self.generated = 0

    def children(self, parent):
        return [dict(f) for f in self.files.values() if parent in f.get('parents', []) and not f.get('trashed')]

    def get(self, i):
        f = self.files.get(i)
        return dict(f) if f else None

    def new_id(self):
        self.generated += 1
        return f'id{self.generated}'

    def create(self, meta, receipt=None):
        self.posts += 1
        f = {**meta, 'trashed': False}
        if receipt:
            f.update(size=str(receipt['size']), md5Checksum=receipt['md5'])
        self.files[f['id']] = f
        return dict(f)


def make_receipt(base, name, data):
    p = base / 'images' / name
    p.write_bytes(data)
    return {
        'sourceKey': name,
        'path': str(p),
        'size': len(data),
        'sha256': hashlib.sha256(data).hexdigest(),
        'mime': 'image/jpeg',
        'extension': 'jpg',
    }


P_CAT = 'parent-shpb00000000001'


class HierarchicalDriveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=scratch())
        self.base = pathlib.Path(self.tmp.name)
        (self.base / 'images').mkdir()
        self.api = API()
        self.w = Worker(self.api, self.base / 'journal.json')

    def tearDown(self):
        self.tmp.cleanup()

    def test_reuses_month_and_account_folders_across_batches_without_count_mismatch(self):
        r1 = [make_receipt(self.base, 'a1', b'one')]
        r2 = [make_receipt(self.base, 'b1', b'two'), make_receipt(self.base, 'b2', b'three')]

        res1 = self.w.upload(
            r1,
            'batch-aaaa1111',
            parent=P_CAT,
            folder_path=['November', 'Pak Hendri'],
            readable_names=['2026-11-29_pengawasan pasar_001.jpg'],
        )
        res2 = self.w.upload(
            r2,
            'batch-bbbb2222',
            parent=P_CAT,
            folder_path=['November', 'Pak Hendri'],
            readable_names=['2026-11-30_kunjungan desa_001.jpg', '2026-11-30_kunjungan desa_002.jpg'],
        )

        # Only ONE November folder under P_CAT and ONE Pak Hendri folder under November
        nov_folders = [f for f in self.api.children(P_CAT) if f['mimeType'] == FOLDER_MIME]
        self.assertEqual([f['name'] for f in nov_folders], ['November'])
        acct_folders = [f for f in self.api.children(nov_folders[0]['id']) if f['mimeType'] == FOLDER_MIME]
        self.assertEqual([f['name'] for f in acct_folders], ['Pak Hendri'])
        self.assertEqual(res1['folder']['id'], res2['folder']['id'])
        self.assertEqual(
            sorted(f['name'] for f in self.api.children(res1['folder']['id'])),
            [
                '2026-11-29_pengawasan pasar_001.jpg',
                '2026-11-30_kunjungan desa_001.jpg',
                '2026-11-30_kunjungan desa_002.jpg',
            ],
        )

        # Replay of first batch stays idempotent even though second batch's files are in the same folder
        posts_before = self.api.posts
        replay = self.w.upload(
            r1,
            'batch-aaaa1111',
            parent=P_CAT,
            folder_path=['November', 'Pak Hendri'],
            readable_names=['2026-11-29_pengawasan pasar_001.jpg'],
        )
        self.assertEqual(replay['state'], 'COMPLETE')
        self.assertEqual(self.api.posts, posts_before)

    def test_disambiguates_identical_caption_filenames_inside_shared_account_folder(self):
        r1 = [make_receipt(self.base, 'x1', b'first')]
        r2 = [make_receipt(self.base, 'x2', b'second')]

        res1 = self.w.upload(
            r1,
            '11111111-aaaa-bbbb-cccc-000000000001',
            parent=P_CAT,
            folder_path=['Desember', 'Mustakim'],
            readable_names=['2026-12-02_pengawasan pasar_001.jpg'],
        )
        res2 = self.w.upload(
            r2,
            '22222222-aaaa-bbbb-cccc-000000000002',
            parent=P_CAT,
            folder_path=['Desember', 'Mustakim'],
            readable_names=['2026-12-02_pengawasan pasar_001.jpg'],
        )

        self.assertEqual(res1['files'][0]['name'], '2026-12-02_pengawasan pasar_001.jpg')
        self.assertEqual(res2['files'][0]['name'], '2026-12-02_pengawasan pasar_22222222_001.jpg')

    def test_rejects_unsafe_folder_segment(self):
        r1 = [make_receipt(self.base, 'z1', b'x')]
        with self.assertRaisesRegex(RuntimeError, 'FOLDER_NAME_INVALID'):
            self.w.upload(
                r1,
                'batch-bad-seg',
                parent=P_CAT,
                folder_path=['November', '../evil'],
                readable_names=['2026-11-29_uji_001.jpg'],
            )
        self.assertEqual(self.api.posts, 0)

    def test_validate_batch_readable_dates_accepts_caption_and_fallback_shapes_in_hierarchical_mode(self):
        b = {
            'expected': 1,
            'snapshot': {'keyword': '.SHPB'},
            'media': [{'group': 'g', 'sender': 's', 'id': 'm1', 'sourceAt': 1796182200}],
        }
        own = [{'sourceKey': '["g","s","m1"]'}]
        drive_pilot.validate_batch_readable_dates(b, own, ['2026-12-02_pengawasan Desember_001.jpg'], hierarchical=True)
        drive_pilot.validate_batch_readable_dates(b, own, ['SHPB_2026-12-02_d87c8330_001.jpg'], hierarchical=True)
        with self.assertRaisesRegex(RuntimeError, 'SOURCE_DATE_CONFLICT'):
            drive_pilot.validate_batch_readable_dates(b, own, ['2026-12-01_salah tanggal_001.jpg'], hierarchical=True)


if __name__ == '__main__':
    unittest.main()
