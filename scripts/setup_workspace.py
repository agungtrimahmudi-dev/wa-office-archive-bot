"""Create the office Drive archive folder, category folders, and config spreadsheet.

Idempotent: re-running reuses IDs recorded in config/workspace.json.
Never prints tokens. Prints a JSON summary of real API results.
"""
import json
import sys
from pathlib import Path

from google.auth.transport.requests import AuthorizedSession, Request
from google.oauth2.credentials import Credentials

PROJECT = Path(__file__).resolve().parent.parent
SECRET_DIR = Path("C:/path/to/credentials")
TOKEN = SECRET_DIR / "google_token.json"
CONFIG_DIR = PROJECT / "config"
WORKSPACE = CONFIG_DIR / "workspace.json"

ROOT_NAME = "Arsip Dokumentasi Kantor"
SHEET_NAME = "Konfigurasi Bot Dokumentasi Kantor"
FOLDER_MIME = "application/vnd.google-apps.folder"

CATEGORIES = [
    ("kat_001", ".HK", "HK"),
    ("kat_002", ".VHTS", "VHTS"),
    ("kat_003", ".SHPB", "SHPB"),
    ("kat_004", ".SHP", "SHP"),
    ("kat_005", ".HPB", "HPB"),
]

SETTINGS = []  # Operational policies require separate approval.


def session():
    creds = Credentials.from_authorized_user_file(str(TOKEN))
    if not creds.valid:
        creds.refresh(Request())
        TOKEN.write_text(creds.to_json(), encoding="utf-8")
    return AuthorizedSession(creds)


def ensure_folder(http, name, parent=None):
    """Return existing child folder id or create one."""
    safe = name.replace("'", "\\'")
    query = f"mimeType='{FOLDER_MIME}' and name='{safe}' and trashed=false"
    if parent:
        query += f" and '{parent}' in parents"
    found = http.get(
        "https://www.googleapis.com/drive/v3/files",
        params={"q": query, "fields": "files(id,name)", "pageSize": 1},
        timeout=30,
    )
    found.raise_for_status()
    files = found.json().get("files", [])
    if files:
        return files[0]["id"], False
    created = http.post(
        "https://www.googleapis.com/drive/v3/files",
        json={"name": name, "mimeType": FOLDER_MIME,
              **({"parents": [parent]} if parent else {})},
        params={"fields": "id"},
        timeout=30,
    )
    created.raise_for_status()
    return created.json()["id"], True


def create_spreadsheet(http, title, parent):
    body = {"properties": {"title": title,
                           "timeZone": "Asia/Makassar"},
            "sheets": [{"properties": {"title": "Kategori", "index": 0}},
                       {"properties": {"title": "Pengaturan", "index": 1}}]}
    response = http.post("https://sheets.googleapis.com/v4/spreadsheets",
                         json=body, timeout=30)
    if not response.ok:
        raise RuntimeError(f"Sheets create HTTP {response.status_code}: {response.json().get('error', {}).get('message', 'Unknown error')}")
    spreadsheet_id = response.json()["spreadsheetId"]
    moved = http.patch(
        f"https://www.googleapis.com/drive/v3/files/{spreadsheet_id}",
        params={"addParents": parent, "fields": "id,parents"}, timeout=30,
    )
    moved.raise_for_status()
    return spreadsheet_id, response.json().get("spreadsheetUrl")


def write_sheet(http, spreadsheet_id, values):
    response = http.post(
        f"https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values:batchUpdate",
        json={"valueInputOption": "RAW", "data": values}, timeout=30)
    response.raise_for_status()
    return response.json().get("totalUpdatedCells")


def main():
    if not TOKEN.exists():
        raise RuntimeError("Run google_auth.py first; no office token found.")
    http = session()
    workspace = json.loads(WORKSPACE.read_text(encoding="utf-8")) if WORKSPACE.exists() else {}
    if workspace.get("spreadsheet_id"):
        print(json.dumps({"status": "ALREADY_CONFIGURED", **workspace}, indent=2))
        return 0  # Never overwrite admin edits on a repeated setup.
    account = http.get("https://www.googleapis.com/drive/v3/about",
                       params={"fields": "user(emailAddress)"}, timeout=30)
    account.raise_for_status()
    if account.json()["user"]["emailAddress"].lower() != "arsip.bot@example.org":
        raise RuntimeError("Wrong account; setup stopped before creating resources.")
    created = []

    root_id, is_new = ensure_folder(http, ROOT_NAME)
    if is_new:
        created.append("root_folder")

    folder_ids = {}
    for _cat_id, _keyword, name in CATEGORIES:
        folder_id, is_new = ensure_folder(http, name, root_id)
        folder_ids[name] = folder_id
        if is_new:
            created.append(f"folder:{name}")

    if workspace.get("spreadsheet_id"):
        spreadsheet_id = workspace["spreadsheet_id"]
        url = workspace.get("spreadsheet_url")
        sheet_reused = True
    else:
        spreadsheet_id, url = create_spreadsheet(http, SHEET_NAME, root_id)
        sheet_reused = False
        created.append("spreadsheet")

    category_rows = [["ID Kategori", "Keyword", "Nama Kategori",
                      "Folder Drive ID", "Aktif", "Catatan"]]
    for cat_id, keyword, name in CATEGORIES:
        category_rows.append([cat_id, keyword, name, folder_ids[name], "TRUE", ""])

    setting_rows = [["Kunci", "Nilai", "Keterangan"],
                    ["root_folder_id", root_id, "Folder induk arsip di Drive"]]
    setting_rows += [list(row) for row in SETTINGS]

    touched = write_sheet(http, spreadsheet_id, [
        {"range": "Kategori!A1", "values": category_rows},
        {"range": "Pengaturan!A1", "values": setting_rows},
    ])

    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    WORKSPACE.write_text(json.dumps({
        "root_folder_id": root_id,
        "spreadsheet_id": spreadsheet_id,
        "spreadsheet_url": url,
        "category_folders": folder_ids,
    }, indent=2), encoding="utf-8")

    print(json.dumps({
        "status": "OK",
        "email": http.get("https://www.googleapis.com/drive/v3/about",
                          params={"fields": "user(emailAddress)"},
                          timeout=30).json()["user"]["emailAddress"],
        "root_folder_id": root_id,
        "spreadsheet_id": spreadsheet_id,
        "spreadsheet_url": url,
        "category_folders": folder_ids,
        "cells_updated": touched,
        "spreadsheet_reused": sheet_reused,
        "created": created,
        "config_path": str(WORKSPACE),
    }, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"SETUP_FAILED: {type(error).__name__}: {error}", file=sys.stderr)
        raise SystemExit(1)
