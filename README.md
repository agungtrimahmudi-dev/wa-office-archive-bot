# Office Media Archive Bot

A WhatsApp receiver that turns photo albums posted in a work group into a
structured Google Drive archive. Instead of someone scrolling a group chat at the
end of the month to find which documents arrived, the bot captures each album as
it is posted, names it, verifies it, and files it under the right category
folder.

This is a reference implementation of the pattern. All identities, group names,
phone numbers, and Drive/Sheets IDs are placeholders; no production
configuration or real data is included.

## The problem

Staff routinely send photographic evidence of field activity into a WhatsApp
group, tagged with a short caption carrying a category code. At reporting time
that evidence has to be found again, and that is where the work actually is:

- WhatsApp keeps media until the phone decides to clear it, not until the office
  is done with it.
- The caption is the only metadata. There is no folder, no filename, no index.
- Albums arrive out of order, sometimes split across messages, sometimes re-sent.
- One person's phone ends up the only copy of last month's evidence.

The naive fix, a person downloading albums one by one, works exactly once. The
second month, nobody does it.

## What this does

A receiver sits on a dedicated WhatsApp account, watches approved groups, and for
each complete album:

1. Parses the caption for a category code (`.HK`, `.VHTS`, `.SHPB`, `.SHP`,
   `.HPB` by default, configurable).
2. Resolves which month and which staff account the album belongs to.
3. Downloads every photo, checks size and MIME, and verifies the local copy by
   md5 before anything is uploaded.
4. Uploads to `<Category>/<Month>/<Account>/<Date>_<caption>_<seq>.<ext>` in
   Drive, creating the folder chain idempotently.
5. Verifies the uploaded file again (md5 and byte size) against the local copy.
6. Confirms in the group with a reaction and a reply naming how many photos were
   archived and to which category.

If an album has no code it is held rather than guessed at, and after a
configurable wait the bot quotes that specific photo and asks for the code in a
thread. That notification is off by default and requires an explicit approval
record to enable, because sending a message into a real work group is an external
side effect, not a technical default.

## Design decisions worth knowing

Verify locally, then verify again remotely.
  An upload returning HTTP 200 is not proof the file arrived intact. The bot
  compares md5 and byte size after upload and parks the batch as
  `DRIVE_REVIEW_REQUIRED` instead of claiming success when they disagree.

Hold, do not guess.
  An album without a recognised code is parked in `WAITING_CODE`, never filed
  under a default category. A wrong folder is worse than a delayed one, because
  nobody notices it.

Acknowledgement is bound to one album.
  A reply confirming a three-photo album cannot be used to acknowledge a
  different album in the same group. Each album gets its own batch id, its own
  receipts, and its own success state.

One album failing does not block the queue.
  Batches advance independently through
  `QUEUED -> DOWNLOADING -> LOCAL_VERIFIED -> DRIVE_PENDING -> COMPLETE`, with
  `DRIVE_REVIEW_REQUIRED`, `CAPACITY_REVIEW`, and `FAILED` as explicit parked
  states that need a human decision rather than a silent retry.

Retries are bounded and named.
  Transient Drive failures retry at most three times with a classified reason.
  Permanent failures such as MIME mismatch or oversized files are final
  immediately, because retrying them only delays the report.

Nothing is claimed before it is proven.
  The status section below separates what has been observed in a real run from
  what has only passed the local test suite.

## Pipeline

```
WhatsApp group
    |  album + caption
    v
parser.js --> category-loader.js (Sheets snapshot, refreshed periodically)
    |              |
    v              v
pilot-scope.js  (is this category active, is this group approved?)
    |
    v
local-media.js   download -> size/MIME check -> md5 of local copy
    |
    v
album-naming.js + month-resolver.js + account-naming.js
    |  <Category>/<Month>/<Account>/<Date>_<caption>_<seq>.<ext>
    v
pilot-drive.js   create folders idempotently -> upload -> verify md5 + size
    |
    v
pilot-success.js  reaction + reply bound to this batch only
    |
    v
pilot-retention.js  move old batches to quarantine/
```

Supporting pieces: `atomic-json.js` for crash-safe state writes,
`pilot-supervisor.js` for bounded restarts and local alerts,
`metadata-adapter.js` and `raw-metadata.js` for offline replay so flows can be
tested without touching WhatsApp, and `probe*.js` for read-only connectivity
checks.

## Configuration

`config/workspace.json` holds the shape of the configuration with placeholder
IDs. Real values are supplied locally and never committed.

```json
{
  "root_folder_id": "<drive-folder-id>",
  "spreadsheet_id": "<spreadsheet-id>",
  "sheet_refresh_minutes": 5,
  "category_folders": { "HK": "<folder-id>", "SHP": "<folder-id>" },
  "notifications": {
    "enabled": false,
    "wait_minutes": 5,
    "approved_by": "",
    "approval_reference": ""
  }
}
```

The `notifications` block is deliberately fail-closed: `enabled: true` alone
produces `APPROVAL_REQUIRED` and nothing is sent. `approved_by` and
`approval_reference` must both be filled in, which is what grants the `WA_SEND`
permission for that group. That grant does not extend to Drive writes.

## Running

Requires Node.js 22.13 or newer.

`@whiskeysockets/baileys` pulls `libsignal` from a git tarball rather than the
registry, so `npm install` needs remote package fetching enabled:

```sh
npm install --allow-remote=all     # only if your npm config blocks remote packages
```

```sh
npm install
npm test                                     # unit and integration suite
node scripts/local_pilot.mjs --check-config   # read-only: verify Sheets + folder ACL
node scripts/local_pilot.mjs --start          # receiver; Ctrl+C or data/local-pilot/STOP
node scripts/pilot_supervisor.mjs --start     # bounded restarts, alerts, retention
node scripts/local_pilot.mjs --reconcile      # resume a parked batch explicitly
```

Python helpers under `scripts/` handle Google OAuth and read-only Drive checks;
run them with `python -m unittest`.

## Test status

Verified in this working copy on Node v22.23.2:

- `npm test`: 182 tests, 0 failures.
- Python suite (`scripts/test_*.py`): 40 tests OK, plus 2 in
  `test/pilot-google.test.py`.

## Known limitations

- One of the five default categories has only been exercised in the local suite,
  not against a real Drive archive.
- The hierarchical folder layout (category, then month, then account, then file)
  has passed locally and on a server, but the first real post-restart photo
  archive had not yet been observed when this was written.
- Retention has bounds (`keep=3`, `minAgeDays=14`) but there is no pruning of the
  quarantine folder itself; those numbers were pilot defaults, not measured
  policy.
- Long-outage behaviour against Drive is not proven. Transient retry is bounded
  at three attempts by design, so a longer outage surfaces as a parked batch
  rather than being ridden out automatically.

## License

MIT, see [LICENSE](LICENSE).
