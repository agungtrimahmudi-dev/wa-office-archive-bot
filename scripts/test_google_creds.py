import json
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))


def scratch():
    base = pathlib.Path(__file__).resolve().parents[1] / 'test/.scratch'
    base.mkdir(parents=True, exist_ok=True)
    return base


class GoogleCredsTests(unittest.TestCase):
    def test_defaults_to_oauth_and_rejects_unknown_auth_mode(self):
        import google_creds
        self.assertEqual(google_creds.auth_mode({}), 'oauth')
        self.assertEqual(google_creds.auth_mode({'auth_mode': 'service_account'}), 'service_account')
        with self.assertRaisesRegex(RuntimeError, 'INVALID_AUTH_MODE'):
            google_creds.auth_mode({'auth_mode': 'magic'})

    def test_service_account_mode_requires_key_file_and_checks_expected_email(self):
        import google_creds
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            cdir = pathlib.Path(d)
            with self.assertRaisesRegex(RuntimeError, 'DRIVE_AUTH_ERROR'):
                google_creds.load_session({'auth_mode': 'service_account'}, cdir)

            (cdir / 'service_account.json').write_text('{"type":"service_account"}', encoding='utf-8')
            fake_creds = mock.Mock()
            fake_creds.service_account_email = 'bot@example.iam.gserviceaccount.com'
            with mock.patch.object(google_creds.service_account.Credentials, 'from_service_account_file', return_value=fake_creds):
                with self.assertRaisesRegex(RuntimeError, 'DRIVE_AUTH_ERROR'):
                    google_creds.load_session({'auth_mode': 'service_account', 'service_account_email': 'other@example.iam.gserviceaccount.com'}, cdir)
                session, verified = google_creds.load_session({'auth_mode': 'service_account', 'service_account_email': 'bot@example.iam.gserviceaccount.com'}, cdir)
                self.assertTrue(verified)
                self.assertIsNotNone(session)
                fake_creds.refresh.assert_called_once()

    def test_service_account_refresh_transport_error_maps_to_transient(self):
        import google_creds
        from google.auth.exceptions import TransportError
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            cdir = pathlib.Path(d)
            (cdir / 'service_account.json').write_text('{"type":"service_account"}', encoding='utf-8')
            fake_creds = mock.Mock()
            fake_creds.service_account_email = 'bot@example.iam.gserviceaccount.com'
            fake_creds.refresh.side_effect = TransportError('network down secret')
            with mock.patch.object(google_creds.service_account.Credentials, 'from_service_account_file', return_value=fake_creds):
                with self.assertRaisesRegex(RuntimeError, '^DRIVE_TRANSIENT_HTTP$'):
                    google_creds.load_session({'auth_mode': 'service_account'}, cdir)

    def test_oauth_mode_maps_refresh_error_to_drive_auth_error(self):
        import google_creds
        from google.auth.exceptions import RefreshError
        with tempfile.TemporaryDirectory(dir=scratch()) as d:
            cdir = pathlib.Path(d)
            (cdir / 'google_token.json').write_text(json.dumps({'token': 'x', 'refresh_token': 'secret'}), encoding='utf-8')
            fake_creds = mock.Mock()
            fake_creds.refresh.side_effect = RefreshError('invalid_grant')
            with mock.patch.object(google_creds.Credentials, 'from_authorized_user_file', return_value=fake_creds):
                with self.assertRaisesRegex(RuntimeError, '^DRIVE_AUTH_ERROR$'):
                    google_creds.load_session({}, cdir)

    def test_env_overrides_resolve_credentials_dir_and_workspace_path(self):
        import os
        import google_creds
        repo = pathlib.Path('/tmp/repo-root')
        with mock.patch.dict(os.environ, {'BOT_WA_SECRET_DIR': '/srv/bot-secret', 'BOT_WA_WORKSPACE_PATH': '/srv/bot-config/workspace.json'}, clear=False):
            self.assertEqual(google_creds.default_credentials_dir(), pathlib.Path('/srv/bot-secret'))
            self.assertEqual(google_creds.workspace_path(repo), pathlib.Path('/srv/bot-config/workspace.json'))


if __name__ == '__main__':
    unittest.main()
