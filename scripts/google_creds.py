"""Explicit Google credential loader supporting user OAuth and Service Account mode."""
import argparse
import json
import os
from pathlib import Path
from google.auth.exceptions import RefreshError, TransportError
from google.auth.transport.requests import AuthorizedSession, Request
from google.oauth2 import service_account
from google.oauth2.credentials import Credentials

SCOPES = [
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/spreadsheets",
]
EXPECTED_EMAIL = "arsip.bot@example.org"
DEFAULT_DIR = Path("C:/path/to/credentials")


def default_credentials_dir():
    override = os.environ.get("BOT_WA_SECRET_DIR", "").strip()
    return Path(override) if override else DEFAULT_DIR


def workspace_path(repo_root):
    override = os.environ.get("BOT_WA_WORKSPACE_PATH", "").strip()
    return Path(override) if override else Path(repo_root) / "config" / "workspace.json"


def auth_mode(workspace):
    mode = (workspace or {}).get("auth_mode") or "oauth"
    if mode not in ("oauth", "service_account"):
        raise RuntimeError("INVALID_AUTH_MODE")
    return mode


def load_session(workspace, credentials_dir=None):
    """Build an AuthorizedSession for the configured auth_mode without printing secrets."""
    mode = auth_mode(workspace)
    directory = Path(credentials_dir) if credentials_dir is not None else default_credentials_dir()
    if mode == "service_account":
        sa_path = directory / "service_account.json"
        if not sa_path.exists():
            raise RuntimeError("DRIVE_AUTH_ERROR")
        try:
            creds = service_account.Credentials.from_service_account_file(str(sa_path), scopes=SCOPES)
            expected_sa = (workspace or {}).get("service_account_email")
            if expected_sa and creds.service_account_email.lower() != str(expected_sa).strip().lower():
                raise RuntimeError("DRIVE_AUTH_ERROR")
            creds.refresh(Request())
        except TransportError:
            raise RuntimeError("DRIVE_TRANSIENT_HTTP") from None
        except (RefreshError, OSError, ValueError, RuntimeError):
            raise RuntimeError("DRIVE_AUTH_ERROR") from None
        return AuthorizedSession(creds, max_refresh_attempts=0), True

    from google_auth import verify
    token_path = directory / "google_token.json"
    if not token_path.exists():
        raise RuntimeError("DRIVE_AUTH_ERROR")
    try:
        creds = Credentials.from_authorized_user_file(str(token_path))
        creds.refresh(Request())
        email = verify(creds)
    except TransportError:
        raise RuntimeError("DRIVE_TRANSIENT_HTTP") from None
    except (RefreshError, OSError, ValueError, RuntimeError):
        raise RuntimeError("DRIVE_AUTH_ERROR") from None
    return AuthorizedSession(creds, max_refresh_attempts=0), (email.lower() == EXPECTED_EMAIL)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--credentials-dir", type=Path, default=None)
    args = parser.parse_args()
    if not args.check:
        parser.error("--check is required")
    ws_file = workspace_path(Path(__file__).resolve().parents[1])
    workspace = json.loads(ws_file.read_text(encoding="utf-8"))
    mode = auth_mode(workspace)
    session, verified = load_session(workspace, args.credentials_dir)
    try:
        r = session.get("https://www.googleapis.com/drive/v3/about", params={"fields": "user(emailAddress)"}, timeout=30)
        if r.status_code != 200 or not verified:
            raise RuntimeError("DRIVE_AUTH_ERROR")
        print(json.dumps({"status": "AUTHENTICATED", "auth_mode": mode, "verified": True}))
    finally:
        session.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"error": str(exc) if str(exc) in ("INVALID_AUTH_MODE", "DRIVE_AUTH_ERROR", "DRIVE_TRANSIENT_HTTP") else "DRIVE_AUTH_ERROR"}))
        raise SystemExit(1)
