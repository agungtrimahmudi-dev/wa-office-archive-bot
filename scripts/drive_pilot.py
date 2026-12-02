"""Bounded office Drive pilot. Credentials exist only inside API.auth().

Multi-album worker: every approved album owns its own folder, key list, receipts and
completion marker. One album's failure or replay never mutates another album's state.

Each album lives under its own category parent, so the parent and the name prefix travel
with the album instead of being a module constant. PARENT and NAME below are the original
single-album pilot's values, kept only for the already-verified legacy rename path.
"""
import json, os, re, sys, uuid, hashlib
import datetime as dt
from pathlib import Path
from zoneinfo import ZoneInfo

PARENT = 'C5Y6TrhbNGSrHf77ZOuUPJd3HLuX_Exx'
NAME = 'UJI_INTEGRASI_01'
FIELDS = 'id,name,mimeType,parents,trashed,appProperties,size,md5Checksum,webViewLink,capabilities(canAddChildren)'
FOLDER_MIME = 'application/vnd.google-apps.folder'
SAFE_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
SAFE_SEGMENT = re.compile(r'^[^\x00-\x1f\x7f/\\:*?"<>| ]+(?: [^\x00-\x1f\x7f/\\:*?"<>| ]+)*$')
# Drive readable names keep the approved shape, with the album's own category prefix.
READABLE_NAME = re.compile(r'^[A-Z][A-Z0-9_]{0,15}_\d{4}-\d{2}-\d{2}_\d{3}\.(?:jpg|png|webp)$')
HIERARCHICAL_FILE = re.compile(r'^(?:\d{4}-\d{2}-\d{2}|[A-Z][A-Z0-9_]{0,15}_\d{4}-\d{2}-\d{2}_[0-9a-f]{8})_[^\x00-\x1f\x7f/\\:*?"<>|]+_\d{3}\.(?:jpg|png|webp)$')
LEGACY_BATCH = 'legacy-single-album'
TRANSIENT_HTTP_STATUS = {408, 429, 500, 502, 503, 504}
TRANSIENT_DRIVE_REASONS = {'rateLimitExceeded', 'userRateLimitExceeded', 'backendError'}
ALLOWED_ERRORS = {
    'DRIVE_CONFLICT', 'UNCERTAIN_POST_REVIEW_REQUIRED', 'DRIVE_CHECKSUM_MISMATCH', 'REMOTE_COUNT_MISMATCH',
    'DRIVE_METADATA_MISMATCH', 'PILOT_SCOPE', 'LOCAL_PATH', 'LOCAL_CHECKSUM', 'LOCAL_MIME',
    'DUPLICATE_RECEIPTS', 'RECEIPTS_CHANGED', 'FOLDER_NAME_INVALID', 'FOLDER_NAME_TAKEN',
    'BATCH_ALREADY_COMPLETE', 'BATCH_NOT_IN_QUEUE', 'BATCH_ID_REQUIRED', 'RENAME_NEEDS_BATCH',
    'WORKSPACE_SCOPE', 'PARENT_NOT_WRITABLE', 'SOURCE_DATE_CONFLICT', 'INVALID_COMMAND',
    'DRIVE_TRANSIENT_HTTP', 'DRIVE_AUTH_ERROR', 'DRIVE_QUOTA_OR_PERMISSION', 'DRIVE_HTTP_FAILED',
}


def classify_http_error(status_code, body=None):
    """Map Drive HTTP errors to safe fixed codes without leaking response bodies."""
    if status_code in TRANSIENT_HTTP_STATUS:
        return 'DRIVE_TRANSIENT_HTTP'
    if status_code == 401:
        return 'DRIVE_AUTH_ERROR'
    if status_code == 403:
        errors = body.get('error', {}).get('errors', []) if isinstance(body, dict) and isinstance(body.get('error'), dict) else []
        reasons = {e.get('reason') for e in errors if isinstance(e, dict)}
        if reasons & TRANSIENT_DRIVE_REASONS:
            return 'DRIVE_TRANSIENT_HTTP'
        return 'DRIVE_QUOTA_OR_PERMISSION'
    return 'DRIVE_HTTP_FAILED'


def check_folder_name(name):
    if not isinstance(name, str) or not SAFE_NAME.fullmatch(name) or name in ('.', '..'):
        raise RuntimeError('FOLDER_NAME_INVALID')
    return name


def check_segment(name):
    if not isinstance(name, str) or not 1 <= len(name) <= 80 or name in ('.', '..') or name.startswith('.') or name.endswith('.') or not SAFE_SEGMENT.fullmatch(name):
        raise RuntimeError('FOLDER_NAME_INVALID')
    return name


def check_parent(parent):
    if not isinstance(parent, str) or not re.fullmatch(r'[A-Za-z0-9_-]{10,128}', parent):
        raise RuntimeError('PARENT_NOT_WRITABLE')
    return parent


def name_prefix(name):
    """Category prefix of a readable name, e.g. `VHTS_2026-11-18_ab12cd34` -> `VHTS`."""
    return name.split('_', 1)[0]


class Worker:
    def __init__(self, api, journal):
        self.api = api
        self.path = Path(journal)
        state = json.loads(self.path.read_text()) if self.path.exists() else {'marker': uuid.uuid4().hex, 'items': {}, 'batches': {}}
        self.state = self._migrate(state)
        self.save()

    # Legacy single-batch journals are upgraded in place instead of being discarded.
    @staticmethod
    def _migrate(state):
        state.setdefault('items', {})
        state.setdefault('batches', {})
        state.setdefault('marker', uuid.uuid4().hex)
        if state.get('batch'):
            batch = state['batch']
            entry = state['batches'].setdefault(batch, {})
            entry.setdefault('folderId', state.get('items', {}).get('folder', {}).get('id'))
            entry.setdefault('keys', state.get('keys', []))
            entry.setdefault('complete', state.get('complete', False))
        for legacy in ('batch', 'keys', 'complete'):
            state.pop(legacy, None)
        return state

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(str(self.path) + '.tmp', 'w', encoding='utf-8') as f:
            json.dump(self.state, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(str(self.path) + '.tmp', self.path)

    def batch(self, batch_id):
        return self.state['batches'].get(batch_id)

    def _folder_key(self, batch_id):
        return 'folder:' + batch_id

    def ensure(self, key, parent, name, mime, receipt=None, readable_name=None):
        props = {'pilotOwner': self.state['marker'], 'pilotItem': key}
        item = self.state['items'].get(key)
        matches = [f for f in self.api.children(parent) if f['name'] == name or f.get('appProperties', {}).get('pilotItem') == key]
        if len(matches) > 1:
            raise RuntimeError('DRIVE_CONFLICT')
        if matches:
            f = matches[0]
            if not item or f['id'] != item['id'] or f.get('appProperties') != props:
                raise RuntimeError('DRIVE_CONFLICT')
        elif item and item.get('intent'):
            f = self.api.get(item['id'])
            if not f:
                raise RuntimeError('UNCERTAIN_POST_REVIEW_REQUIRED')
        else:
            if not item:
                item = {'id': self.api.new_id()}
                if readable_name is not None:
                    item['readableName'] = readable_name
                self.state['items'][key] = item
                self.save()
            elif readable_name is not None and item.get('readableName') is None:
                item['readableName'] = readable_name
            item['intent'] = True
            self.save()
            f = self.api.create({'id': item['id'], 'name': name, 'mimeType': mime, 'parents': [parent], 'appProperties': props}, receipt)
        f = self.api.get(item['id'])
        if not f or f.get('trashed') or f.get('parents') != [parent] or f.get('name') != name or f.get('mimeType') != mime or f.get('appProperties') != props:
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        if receipt and (str(f.get('size')) != str(receipt['size']) or f.get('md5Checksum') != receipt['md5']):
            raise RuntimeError('DRIVE_CHECKSUM_MISMATCH')
        item['verified'] = True
        # Store a detached snapshot: the live API response object must never be aliased
        # into durable state, or later mutations would silently rewrite the evidence.
        item['remote'] = json.loads(json.dumps(f))
        self.save()
        return f

    def prepare(self, batch_id=LEGACY_BATCH, name=NAME, parent=PARENT):
        check_folder_name(name)
        check_parent(parent)
        key = self._folder_key(batch_id)
        # A different album may not reuse another album's folder name in the same parent.
        # Two categories live in different parents, so equal names there are not a collision.
        for other, entry in self.state['batches'].items():
            if other != batch_id and entry.get('folderName') == name and entry.get('parentId', PARENT) == parent:
                raise RuntimeError('FOLDER_NAME_TAKEN')
        folder = self.ensure(key, parent, name, FOLDER_MIME)
        entry = self.state['batches'].setdefault(batch_id, {})
        if entry.get('folderId') not in (None, folder['id']):
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        # The parent is recorded so a later replay verifies the same destination rather
        # than trusting whichever category was current when the album ran.
        if entry.get('parentId') not in (None, parent):
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        entry['folderId'] = folder['id']
        entry['folderName'] = name
        entry['parentId'] = parent
        self.save()
        return folder

    def ensure_folder_path(self, parent, segments):
        check_parent(parent)
        if not isinstance(segments, list) or not 1 <= len(segments) <= 4:
            raise RuntimeError('FOLDER_NAME_INVALID')
        for seg in segments:
            check_segment(seg)
        cur_parent = parent
        cur_folder = None
        for idx, seg in enumerate(segments):
            matches = [
                f for f in self.api.children(cur_parent)
                if not f.get('trashed') and f.get('mimeType') == FOLDER_MIME and f.get('name') == seg
            ]
            if len(matches) > 1:
                raise RuntimeError('DRIVE_CONFLICT')
            if matches:
                cur_folder = matches[0]
            else:
                path_key = 'path:' + parent + '/' + '/'.join(segments[:idx + 1])
                props = {'pilotOwner': self.state['marker'], 'pilotItem': path_key}
                item = self.state['items'].get(path_key)
                if item and item.get('intent'):
                    f = self.api.get(item['id'])
                    if not f:
                        raise RuntimeError('UNCERTAIN_POST_REVIEW_REQUIRED')
                else:
                    if not item:
                        item = {'id': self.api.new_id()}
                        self.state['items'][path_key] = item
                        self.save()
                    item['intent'] = True
                    self.save()
                    self.api.create({'id': item['id'], 'name': seg, 'mimeType': FOLDER_MIME, 'parents': [cur_parent], 'appProperties': props})
                f = self.api.get(item['id'])
                if not f or f.get('trashed') or f.get('parents') != [cur_parent] or f.get('name') != seg or f.get('mimeType') != FOLDER_MIME:
                    raise RuntimeError('DRIVE_METADATA_MISMATCH')
                item['verified'] = True
                item['remote'] = json.loads(json.dumps(f))
                self.save()
                cur_folder = f
            cur_parent = cur_folder['id']
        return cur_folder

    def _disambiguate_names(self, folder_id, batch_id, keys, names):
        key_set = set(keys)
        children = self.api.children(folder_id)
        foreign_names = {
            f['name'] for f in children
            if f.get('appProperties', {}).get('pilotItem') not in key_set
        }
        if not any(n in foreign_names for n in names):
            return list(names)
        tag = re.sub(r'[^0-9a-zA-Z]', '', batch_id)[:8].lower()
        if not tag:
            raise RuntimeError('DRIVE_CONFLICT')
        adjusted = [re.sub(r'(_\d{3}\.[^.]+)$', f'_{tag}\\1', n) for n in names]
        if any(n in foreign_names for n in adjusted):
            raise RuntimeError('DRIVE_CONFLICT')
        return adjusted

    @staticmethod
    def _validate_readable_names(names, folder_name, receipts=None, hierarchical=False):
        if not isinstance(names, list) or len(set(names)) != len(names):
            raise RuntimeError('PILOT_SCOPE')
        pattern = HIERARCHICAL_FILE if hierarchical else READABLE_NAME
        if any(not isinstance(n, str) or not pattern.fullmatch(n) for n in names):
            raise RuntimeError('PILOT_SCOPE')
        if receipts is not None:
            if len(names) != len(receipts):
                raise RuntimeError('PILOT_SCOPE')
            if any(not n.endswith('.' + r['extension']) for n, r in zip(names, receipts)):
                raise RuntimeError('PILOT_SCOPE')
        if not hierarchical and folder_name != NAME and any(name_prefix(n) != name_prefix(folder_name or '') for n in names):
            raise RuntimeError('DRIVE_METADATA_MISMATCH')

    def upload(self, receipts, batch_id, folder_name=None, parent=PARENT, readable_names=None, folder_path=None):
        if not isinstance(batch_id, str) or not batch_id or not 1 <= len(receipts) <= 10:
            raise RuntimeError('PILOT_SCOPE')
        hierarchical = folder_path is not None
        if hierarchical:
            if not isinstance(folder_path, list) or not 1 <= len(folder_path) <= 4:
                raise RuntimeError('FOLDER_NAME_INVALID')
            for seg in folder_path:
                check_segment(seg)
            name = folder_path[-1]
        else:
            name = folder_name if folder_name is not None else NAME
            check_folder_name(name)
        check_parent(parent)
        if readable_names is not None:
            self._validate_readable_names(readable_names, name, receipts, hierarchical=hierarchical)
        entry = self.state['batches'].get(batch_id)
        base = (self.path.parent / 'images').resolve()
        if entry and entry.get('complete'):
            # Idempotent replay: verify current remote state, never POST again.
            folder = self.api.get(entry['folderId'])
            if hierarchical:
                if not folder or folder.get('trashed') or folder.get('name') != folder_path[-1]:
                    raise RuntimeError('DRIVE_METADATA_MISMATCH')
                children = self.api.children(folder['id'])
                child_ids = {f['id'] for f in children}
                if not all(self.state['items'][k]['id'] in child_ids for k in entry['keys']):
                    raise RuntimeError('REMOTE_COUNT_MISMATCH')
            else:
                if not folder or folder.get('trashed') or folder.get('parents') != [parent] or folder.get('name') != name:
                    raise RuntimeError('DRIVE_METADATA_MISMATCH')
                children = self.api.children(folder['id'])
                if sorted(f['id'] for f in children) != sorted(self.state['items'][k]['id'] for k in entry['keys']):
                    raise RuntimeError('REMOTE_COUNT_MISMATCH')
            files = []
            for k in entry['keys']:
                stored, live = self.state['items'][k].get('remote', {}), self.api.get(self.state['items'][k]['id'])
                # Replay must still prove the remote bytes are the ones this album uploaded.
                if not live or any(live.get(field) != stored.get(field) for field in ('size', 'md5Checksum', 'name', 'mimeType', 'trashed', 'parents', 'appProperties')):
                    raise RuntimeError('DRIVE_CHECKSUM_MISMATCH')
                files.append(live)
            if readable_names is not None and not entry.get('readable'):
                return self.rename_batch(batch_id, readable_names)
            folder_out = {**folder, 'path': folder_path} if hierarchical else folder
            return {'state': 'COMPLETE', 'batchId': batch_id, 'folder': folder_out, 'files': files, 'count': len(entry['keys'])}
        total = 0
        prepared = []
        for r in receipts:
            p = Path(r['path'])
            if p.is_symlink() or p.resolve().parent != base or not p.is_file():
                raise RuntimeError('LOCAL_PATH')
            data = p.read_bytes()
            total += len(data)
            if not 0 < len(data) <= 10 * 1024 * 1024 or total > 100 * 1024 * 1024 or len(data) != r['size'] or hashlib.sha256(data).hexdigest() != r['sha256']:
                raise RuntimeError('LOCAL_CHECKSUM')
            if r['mime'] not in ('image/jpeg', 'image/png', 'image/webp'):
                raise RuntimeError('LOCAL_MIME')
            prepared.append({**r, 'md5': hashlib.md5(data).hexdigest()})

        keys = [hashlib.sha256(r['sourceKey'].encode()).hexdigest() for r in prepared]
        if len(set(keys)) != len(keys):
            raise RuntimeError('DUPLICATE_RECEIPTS')

        # Receipts and readable names are validated before any remote mutation of this album's folder.
        if hierarchical:
            folder = self.ensure_folder_path(parent, folder_path)
            entry = self.state['batches'].setdefault(batch_id, {})
            if entry.get('folderId') not in (None, folder['id']) or entry.get('categoryParentId') not in (None, parent):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            entry['folderId'] = folder['id']
            entry['folderPath'] = list(folder_path)
            entry['categoryParentId'] = parent
            self.save()
        else:
            folder = self.prepare(batch_id, name, parent)
            entry = self.state['batches'][batch_id]
        if entry.get('keys') not in (None, keys):
            raise RuntimeError('RECEIPTS_CHANGED')
        entry['keys'] = keys
        self.save()

        effective_names = readable_names
        if hierarchical and readable_names is not None and not any((self.state['items'].get(k) or {}).get('readableName') for k in keys):
            effective_names = self._disambiguate_names(folder['id'], batch_id, keys, readable_names)

        files = []
        legacy_rename_needed = False
        for i, (k, r) in enumerate(zip(keys, prepared)):
            existing = self.state['items'].get(k) or {}
            want = effective_names[i] if effective_names is not None else None
            if want is not None and existing.get('readableName') not in (None, want):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            if existing.get('readableName'):
                target_name = existing['readableName']
                record_readable = None
            elif existing.get('intent') or existing.get('verified'):
                # Existing partial/legacy item created under the hash name: reconcile first, then rename.
                target_name = k + '.' + r['extension']
                record_readable = None
                if want is not None:
                    legacy_rename_needed = True
            else:
                target_name = want if want is not None else (k + '.' + r['extension'])
                record_readable = want
            files.append(self.ensure(k, folder['id'], target_name, r['mime'], r, readable_name=record_readable))

        children = self.api.children(folder['id'])
        if hierarchical:
            child_ids = {f['id'] for f in children}
            if not all(f['id'] in child_ids for f in files):
                raise RuntimeError('REMOTE_COUNT_MISMATCH')
        elif sorted(f['id'] for f in children) != sorted(f['id'] for f in files):
            raise RuntimeError('REMOTE_COUNT_MISMATCH')
        entry['complete'] = True
        if effective_names is not None and not legacy_rename_needed:
            entry['readable'] = True
        self.save()
        if effective_names is not None and legacy_rename_needed:
            return self.rename_batch(batch_id, effective_names)
        folder_out = {**folder, 'path': folder_path} if hierarchical else folder
        return {'state': 'COMPLETE', 'batchId': batch_id, 'folder': folder_out, 'files': files, 'count': len(files)}

    def rename_batch(self, batch_id, names):
        """Rename one completed album's files. Never touches another album."""
        entry = self.state['batches'].get(batch_id)
        if not entry or not entry.get('complete'):
            raise RuntimeError('BATCH_NOT_COMPLETE')
        keys = list(entry.get('keys') or [])
        if not keys or len(keys) != len(names):
            raise RuntimeError('PILOT_SCOPE')
        if len(set(names)) != len(names):
            raise RuntimeError('PILOT_SCOPE')
        if any(not READABLE_NAME.fullmatch(n) for n in names):
            raise RuntimeError('PILOT_SCOPE')
        folder = self.api.get(entry['folderId'])
        if not folder or folder.get('trashed'):
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        # The album must still sit in the parent it was created under. Checked against the
        # recorded parent so a category folder that moved cannot be silently used.
        parent = entry.get('parentId', PARENT)
        if folder.get('parents') != [parent]:
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        # Every readable name carries the album's own category prefix.
        if any(name_prefix(n) != name_prefix(entry.get('folderName') or '') for n in names):
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        files = []
        for key, name in zip(keys, names):
            item = self.state['items'].get(key)
            if not item or not item.get('verified'):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            before = item.get('remote') or {}
            f = self.api.get(item['id'])

            def valid(cur):
                return cur and all(cur.get(k) == before.get(k) for k in ('id', 'parents', 'mimeType', 'trashed', 'appProperties', 'size', 'md5Checksum')) \
                    and cur.get('parents') == [folder['id']] and not cur.get('trashed')

            if not valid(f):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            if item.get('readableName') not in (None, name):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            item['readableName'] = name
            item['renameIntent'] = True
            self.save()
            if f['name'] != name:
                if f['name'] != before.get('name'):
                    raise RuntimeError('DRIVE_METADATA_MISMATCH')
                self.api.rename(item['id'], name)
            f = self.api.get(item['id'])
            if not valid(f) or f.get('name') != name:
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            item['remote'] = json.loads(json.dumps(f))
            item['renameVerified'] = True
            self.save()
            files.append(f)
        if sorted(f['id'] for f in self.api.children(folder['id'])) != sorted(f['id'] for f in files):
            raise RuntimeError('REMOTE_COUNT_MISMATCH')
        entry['readable'] = True
        self.save()
        return {'state': 'COMPLETE', 'batchId': batch_id, 'folder': folder, 'files': files, 'count': len(files)}

    def rename_completed(self, names):
        keys, complete = list(self.state.get('keys', [])), self.state.get('complete')
        folder_id = self.state.get('items', {}).get('folder', {}).get('id')
        if not keys:
            # Single-batch journals keep their keys inside the batch entry.
            entries = list(self.state.get('batches', {}).items())
            if len(entries) == 1:
                batch_id, entry = entries[0]
                keys = list(entry.get('keys', []))
                complete = entry.get('complete')
                folder_id = entry.get('folderId') or folder_id
                # rename_completed reads item names through the batch's own folder pointer.
                self.state['keys'] = keys
                self.state['complete'] = complete
                self.state['items']['folder'] = {'id': folder_id}
        if not complete or len(keys) != 2 or len(names) != 2 or len(set(names)) != 2:
            raise RuntimeError('PILOT_SCOPE')
        if any(not re.fullmatch(r'SHP_\d{4}-\d{2}-\d{2}_00[12]\.jpg', n) for n in names):
            raise RuntimeError('PILOT_SCOPE')
        folder = self.api.get(folder_id)
        files = []
        if folder.get('name') != NAME:
            raise RuntimeError('DRIVE_METADATA_MISMATCH')
        for key, name in zip(keys, names):
            item = self.state['items'][key]
            before = item['remote']
            f = self.api.get(item['id'])

            def valid(cur):
                return cur and all(cur.get(k) == before.get(k) for k in ['id', 'parents', 'mimeType', 'trashed', 'appProperties', 'size', 'md5Checksum']) and cur.get('parents') == [folder['id']] and not cur.get('trashed')

            if not valid(f):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            if item.get('readableName') not in (None, name):
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            item['readableName'] = name
            item['renameIntent'] = True
            self.save()
            if f['name'] != name:
                if f['name'] != before['name']:
                    raise RuntimeError('DRIVE_METADATA_MISMATCH')
                self.api.rename(item['id'], name)
            f = self.api.get(item['id'])
            if not valid(f) or f.get('name') != name:
                raise RuntimeError('DRIVE_METADATA_MISMATCH')
            item['remote'] = f
            item['renameVerified'] = True
            self.save()
            files.append(f)
        if sorted(f['id'] for f in self.api.children(folder['id'])) != sorted(f['id'] for f in files):
            raise RuntimeError('REMOTE_COUNT_MISMATCH')
        return {'state': 'COMPLETE', 'folder': folder, 'files': files, 'count': 2}


class API:
    def __init__(self, workspace=None):
        self.session = self.auth(workspace)

    @staticmethod
    def auth(workspace=None):
        from google_creds import load_session, workspace_path
        if workspace is None:
            workspace = json.loads(workspace_path(Path(__file__).resolve().parents[1]).read_text(encoding='utf-8'))
        session, verified = load_session(workspace)
        if not verified:
            session.close()
            raise RuntimeError('DRIVE_AUTH_ERROR')
        return session

    def request(self, method, url, **kwargs):
        try:
            r = self.session.request(method, url, timeout=30, allow_redirects=False, **kwargs)
        except Exception as exc:
            if isinstance(exc, (TimeoutError, OSError)):
                raise RuntimeError('DRIVE_TRANSIENT_HTTP') from None
            try:
                from requests.exceptions import RequestException
                if isinstance(exc, RequestException):
                    raise RuntimeError('DRIVE_TRANSIENT_HTTP') from None
            except ImportError:
                pass
            raise
        if r.status_code == 404 and method == 'GET':
            return None
        if r.status_code not in (200, 201):
            try:
                body = r.json()
            except Exception:
                body = None
            raise RuntimeError(classify_http_error(r.status_code, body))
        return r.json()

    def rename(self, id, name):
        return self.request('PATCH', 'https://www.googleapis.com/drive/v3/files/' + id, params={'fields': FIELDS, 'supportsAllDrives': 'true'}, json={'name': name})

    def get(self, id):
        return self.request('GET', 'https://www.googleapis.com/drive/v3/files/' + id, params={'fields': FIELDS, 'supportsAllDrives': 'true'})

    def children(self, parent):
        result = []
        token = None
        while True:
            page = self.request('GET', 'https://www.googleapis.com/drive/v3/files', params={'q': "'" + parent + "' in parents and trashed=false", 'fields': 'nextPageToken,files(' + FIELDS + ')', 'pageSize': 1000, 'supportsAllDrives': 'true', 'includeItemsFromAllDrives': 'true', **({'pageToken': token} if token else {})})
            result += page['files']
            token = page.get('nextPageToken')
            if not token:
                return result

    def new_id(self):
        return self.request('GET', 'https://www.googleapis.com/drive/v3/files/generateIds', params={'count': 1, 'space': 'drive'})['ids'][0]

    def create(self, meta, receipt=None):
        if receipt:
            boundary = uuid.uuid4().hex
            body = ('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + json.dumps(meta) + '\r\n--' + boundary + '\r\nContent-Type: ' + receipt['mime'] + '\r\n\r\n').encode() + Path(receipt['path']).read_bytes() + ('\r\n--' + boundary + '--\r\n').encode()
            return self.request('POST', 'https://www.googleapis.com/upload/drive/v3/files', params={'uploadType': 'multipart', 'fields': FIELDS, 'supportsAllDrives': 'true'}, headers={'Content-Type': 'multipart/related; boundary=' + boundary}, data=body)
        return self.request('POST', 'https://www.googleapis.com/drive/v3/files', params={'fields': FIELDS, 'supportsAllDrives': 'true'}, json=meta)


def read_state(root):
    import sqlite3
    db = sqlite3.connect('file:' + str(root / 'data/local-pilot/state.sqlite') + '?mode=ro', uri=True)
    try:
        state = json.loads(db.execute('SELECT data FROM pilot_state WHERE id=1').fetchone()[0])
        batches = {b['id']: b for b in (json.loads(r[0]) for r in db.execute('SELECT data FROM batches ORDER BY rowid'))}
        receipts = [dict(batchId=r[1], **json.loads(r[0])) for r in db.execute('SELECT data, batch_id FROM media_receipts ORDER BY rowid')]
    finally:
        db.close()
    return state, batches, receipts


def validate_dynamic_parent(workspace, parent_meta):
    """When dynamic folders are enabled, ensure the destination lives directly under root_folder_id."""
    if workspace.get('allow_dynamic_folders') is not True:
        return
    root_folder_id = workspace.get('root_folder_id')
    if not root_folder_id or root_folder_id not in (parent_meta.get('parents') or []):
        raise RuntimeError('WORKSPACE_SCOPE')


def album_parent(root, batch):
    """Drive parent for an album, taken from its own resolved category.

    Each category has its own folder under the archive root, verified by
    `--check-config`. Reading it per album is what lets the worker serve every category
    instead of the original hardcoded SHP folder.
    """
    from google_creds import workspace_path
    workspace = json.loads(workspace_path(root).read_text(encoding='utf-8'))
    folders = workspace.get('category_folders') or {}
    category = (batch or {}).get('snapshot') or {}
    prefix = name_prefix_batch(category)
    if not prefix:
        raise RuntimeError('WORKSPACE_SCOPE')
    if workspace.get('allow_dynamic_folders') is True:
        return check_parent(category.get('folderId'))
    if prefix not in folders:
        raise RuntimeError('WORKSPACE_SCOPE')
    # The album's snapshot folder must be the one this project is allowed to write to.
    if category.get('folderId') != folders[prefix]:
        raise RuntimeError('WORKSPACE_SCOPE')
    check_parent(folders[prefix])
    return folders[prefix]


def name_prefix_batch(category):
    keyword = str((category or {}).get('keyword') or '')
    prefix = keyword[1:].upper() if keyword.startswith('.') else keyword.upper()
    return prefix if re.fullmatch(r'[A-Z][A-Z0-9_]{0,15}', prefix or '') else None


def validate_batch_readable_dates(b, own, names, hierarchical=False):
    """Ensure every readable file name matches the album's category prefix and Makassar source date."""
    prefix = name_prefix_batch((b or {}).get('snapshot'))
    if not b or not prefix:
        raise RuntimeError('PILOT_SCOPE')
    if not own or len(own) != b['expected'] or len(own) != len(names):
        raise RuntimeError('PILOT_SCOPE')
    media = {json.dumps([m['group'], m['sender'], m['id']], separators=(',', ':')): m for m in b['media']}
    dates = sorted({dt.datetime.fromtimestamp(media[r['sourceKey']]['sourceAt'], ZoneInfo('Asia/Makassar')).strftime('%Y-%m-%d') for r in own})
    if len(dates) != 1:
        raise RuntimeError('SOURCE_DATE_CONFLICT')
    if hierarchical:
        if any(not (n.startswith(dates[0] + '_') or n.startswith(prefix + '_' + dates[0] + '_')) for n in names):
            raise RuntimeError('SOURCE_DATE_CONFLICT')
    elif any(not n.startswith(prefix + '_' + dates[0] + '_') for n in names):
        raise RuntimeError('SOURCE_DATE_CONFLICT')


def main():
    from google_creds import workspace_path
    root = Path(__file__).resolve().parents[1]
    workspace = json.loads(workspace_path(root).read_text(encoding='utf-8'))
    if workspace['category_folders'].get('SHP') != PARENT:
        raise RuntimeError('WORKSPACE_SCOPE')
    api = API(workspace)
    # The archive root stays writable-checked once; each album then picks its own parent.
    root_folder_id = workspace.get('root_folder_id')
    if not root_folder_id or api.get(root_folder_id) is None:
        raise RuntimeError('PARENT_NOT_WRITABLE')
    w = Worker(api, root / 'data/local-pilot/drive-journal.json')
    args = sys.argv[1:]

    if args == ['--prepare']:
        state, _, _ = read_state(root)
        queue = state.get('queue') or []
        if len(queue) != 1:
            raise RuntimeError('BATCH_ID_REQUIRED')
        _, batches, _ = read_state(root)
        batch = batches.get(queue[0]['batchId'])
        # Kept on the legacy single-album path: the queue carries no folder name of its own,
        # so an album without one falls back to the original verified folder.
        name = queue[0].get('folderName') or NAME
        if name == NAME:
            parent = PARENT
        else:
            parent = album_parent(root, batch)
        check_parent(parent)
        parent_meta = api.get(parent)
        if not parent_meta or parent_meta.get('trashed') or parent_meta.get('mimeType') != FOLDER_MIME or not parent_meta.get('capabilities', {}).get('canAddChildren'):
            raise RuntimeError('PARENT_NOT_WRITABLE')
        validate_dynamic_parent(workspace, parent_meta)
        result = {'state': 'FOLDER_VERIFIED', 'folder': w.prepare(queue[0]['batchId'], name, parent)}
    elif args == ['--rename-one']:
        raise RuntimeError('RENAME_NEEDS_BATCH')
    elif args == ['--rename-batch']:
        payload = json.load(sys.stdin)
        state, batches, receipts = read_state(root)
        batch_id, names = payload['batchId'], payload['names']
        b = batches.get(batch_id)
        own = [r for r in receipts if r.get('batchId') == batch_id]
        validate_batch_readable_dates(b, own, names)
        result = w.rename_batch(batch_id, names)
    elif args == ['--upload']:
        payload = json.load(sys.stdin)
        batch_id = payload['batchId']
        state, batches, receipts = read_state(root)
        batch = batches.get(batch_id)
        readable_names = payload.get('names')
        folder_path = payload.get('folderPath')
        if readable_names is not None:
            own = [r for r in receipts if r.get('batchId') == batch_id]
            validate_batch_readable_dates(batch, own, readable_names, hierarchical=bool(folder_path))
        parent = album_parent(root, batch)
        parent_meta = api.get(parent)
        if not parent_meta or parent_meta.get('trashed') or parent_meta.get('mimeType') != FOLDER_MIME or not parent_meta.get('capabilities', {}).get('canAddChildren'):
            raise RuntimeError('PARENT_NOT_WRITABLE')
        validate_dynamic_parent(workspace, parent_meta)
        result = w.upload(payload['receipts'], batch_id, payload.get('folderName', NAME), parent, readable_names=readable_names, folder_path=folder_path)
    elif args == ['--rename-complete']:
        # Legacy single-album rename, kept for the already-verified pilot evidence only.
        state, batches, receipts = read_state(root)
        batch_id = state.get('batchId')
        b = batches.get(batch_id)
        if not b or len(receipts) != 2 or b['expected'] != 2 or b['snapshot']['keyword'].upper() != '.SHP':
            raise RuntimeError('PILOT_SCOPE')
        entry = w.batch(batch_id)
        if not entry or entry.get('folderId') != 'mGJX41_ww5t6Rmw5E3tCke8Wgp6hXacj':
            raise RuntimeError('PILOT_SCOPE')
        if {w.state['items'][k]['id'] for k in entry['keys']} != {'Hat4An9JTCTazjw25MRzMEDZ0edhDeG6', 'GIqiYu9YqEAZ4l_9wGIAslU4i4cEKzmm'}:
            raise RuntimeError('PILOT_SCOPE')
        if [hashlib.sha256(r['sourceKey'].encode()).hexdigest() for r in receipts] != entry['keys']:
            raise RuntimeError('RECEIPTS_CHANGED')
        media = {json.dumps([m['group'], m['sender'], m['id']], separators=(',', ':')): m for m in b['media']}
        dates = [dt.datetime.fromtimestamp(media[r['sourceKey']]['sourceAt'], ZoneInfo('Asia/Makassar')).strftime('%Y-%m-%d') for r in receipts]
        if len(set(dates)) != 1:
            raise RuntimeError('SOURCE_DATE_CONFLICT')
        # Expose the legacy keys at top level for the historical rename path.
        w.state.update(keys=entry['keys'], complete=entry.get('complete'))
        w.state['items']['folder'] = {'id': entry['folderId']}
        result = w.rename_completed(['SHP_' + dates[0] + '_' + str(i + 1).zfill(3) + '.jpg' for i in range(2)])
    else:
        raise RuntimeError('INVALID_COMMAND')
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print(json.dumps({'error': str(e) if str(e) in ALLOWED_ERRORS else 'DRIVE_PILOT_FAILED'}))
        sys.exit(1)
