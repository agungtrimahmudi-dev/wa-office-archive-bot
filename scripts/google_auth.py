"""Project-isolated Google OAuth bootstrap. Never prints tokens or auth codes."""
import argparse
import json
import os
from pathlib import Path
import tempfile

from google.auth.transport.requests import AuthorizedSession, Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = [
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/spreadsheets",
]
EXPECTED_EMAIL = "arsip.bot@example.org"
DEFAULT_DIR = Path("C:/path/to/credentials")


def default_dir():
    override = os.environ.get("BOT_WA_SECRET_DIR", "").strip()
    return Path(override) if override else DEFAULT_DIR


def verify(creds):
    session = AuthorizedSession(creds)
    try:
        response = session.get(
            "https://www.googleapis.com/drive/v3/about",
            params={"fields": "user(emailAddress)"}, timeout=30,
        )
        if response.status_code != 200:
            raise RuntimeError(f"Drive account verification failed (HTTP {response.status_code}); check Drive API enablement.")
        email = response.json().get("user", {}).get("emailAddress", "")
        if email.lower() != EXPECTED_EMAIL:
            raise RuntimeError("Wrong Google account; token not saved. Use the office account.")
        if not creds.refresh_token:
            raise RuntimeError("No refresh token returned; repeat consent.")
        granted = set(creds.granted_scopes or creds.scopes or [])
        if not set(SCOPES).issubset(granted):
            raise RuntimeError("Required permissions were not granted; token not saved.")
        return email
    finally:
        session.close()


def save_token(path, creds):
    fd, temporary = tempfile.mkstemp(prefix=".oauth-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(creds.to_json())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--credentials-dir", type=Path, default=None)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--timeout", type=int, default=900,
                        help="Seconds to wait for consent (default 900).")
    args = parser.parse_args()
    directory = args.credentials_dir if args.credentials_dir is not None else default_dir()
    token = directory / "google_token.json"
    if args.check:
        if not token.exists():
            print("NOT_AUTHENTICATED", flush=True)
            return 1
        creds = Credentials.from_authorized_user_file(str(token))
        creds.refresh(Request())
    else:
        if token.exists():
            raise RuntimeError("Token already exists; use --check rather than replacing it.")
        client = directory / "google_client_secret.json"
        config = json.loads(client.read_text(encoding="utf-8-sig"))
        if "installed" not in config:
            raise RuntimeError("A Desktop app OAuth client is required.")
        flow = InstalledAppFlow.from_client_config(
            config, scopes=SCOPES, autogenerate_code_verifier=True,
        )
        print(f"Opening Google consent. Select arsip.bot@example.org. Waiting up to {args.timeout} seconds.", flush=True)
        creds = flow.run_local_server(
            host="127.0.0.1", port=0, open_browser=True,
            authorization_prompt_message="Browser login opened; awaiting consent.",
            success_message="Authorization received. You can close this tab and return to the terminal.",
            timeout_seconds=args.timeout, access_type="offline", prompt="consent",
            login_hint=EXPECTED_EMAIL,
        )
    email = verify(creds)
    save_token(token, creds)
    print(json.dumps({"status": "AUTHENTICATED", "email": email,
                      "refresh_token_present": True, "token_path": str(token)}), flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RuntimeError as error:
        print(f"SETUP_FAILED: {error}", flush=True)
        raise SystemExit(1)
    except Exception as error:
        # OAuth exceptions can contain codes/tokens. Report only the class.
        print(f"SETUP_FAILED: {type(error).__name__}. Check consent, API enablement, or network and retry.", flush=True)
        raise SystemExit(1)
