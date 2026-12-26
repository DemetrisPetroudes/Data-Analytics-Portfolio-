# Replacing the current Hugging Face Space

**Do not delete the existing Space.** Since July 2026 a free account cannot create or
duplicate a Docker Space (PRO is needed), so a deleted one could not be recreated for free.
Update it in place.

## 1. Test on your own computer

```
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

Check all four views at http://127.0.0.1:8050.

## 2. Back up what is live

From the Space's **Files** tab, download `app.py`, `Dockerfile`, `requirements.txt` and
`README.md` into a folder called `hf-backup`. Use the live copies: the `Dockerfile` in the
old local folder starts `app_optimized`, which is not what the Space runs.

## 3. Upload, in one commit

**Files > Add file > Upload files.** Drag in:

```
app.py   quant.py   market_data.py   build_snapshot.py
requirements.txt   Dockerfile
data/   static/
```

Before committing, check that the list shows paths such as `static/js/main.js`. If it shows
only `main.js`, the folders were flattened: cancel.

Do **not** upload this folder's `README.md`. The Space's own README starts with the settings
block (`sdk: docker`, `app_port: 7860`) that Hugging Face needs.

The new `Dockerfile` and the new `app.py` only work together, so commit everything at once.

## 4. Watch it start

The commit triggers a rebuild. Wait for **Running**, then press Ctrl+F5. "Prices to" in the
header moves forward once the first Yahoo refresh finishes.

Leftover files from the old version are harmless. Every commit rebuilds the Space, so there
is no need to delete them.

## If something goes wrong

- **Build or runtime error:** read the Logs. To go back, upload the four files from
  `hf-backup` in one commit.
- **Stuck on Paused, or a cpu-basic quota message:** this is an account limit, not the code.
  Uploading again will not help. Contact Hugging Face support or use PRO.

## GitHub

Upload the whole folder, including `tests/` and `docs/`, but not `.venv/`. GitHub uses
`README.md` as it is.

## Keeping it healthy

- Every few months run `python build_snapshot.py` at home and upload the new `data/` folder.
- A free Space sleeps when idle. The first visitor after that waits while it starts.
