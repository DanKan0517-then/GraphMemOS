# Migrating from port 8000 to 8765

The backend's default address moved from `localhost:8000` to **`127.0.0.1:8765`**. Port 8000 is
the default of most Python dev servers and was already occupied on the development machine by an
unrelated `uvicorn app:app`.

## What changed automatically

| Component | Now |
|---|---|
| Backend | `python -m api` binds `GRAPHMEMOS_HOST:GRAPHMEMOS_PORT` (default `127.0.0.1:8765`) |
| Python connectors | all use `integrations/_client.py` → `core/config.py` |
| zsh hook | reads `GRAPHMEMOS_API_URL` / `graphmemos.env`, default 8765 |
| VS Code extension | setting `graphmemos.apiUrl` now defaults to empty (= shared config, 8765) |
| Chrome/Brave extension | default 8765, configurable on its Options page; permission covers any localhost port |
| Dashboard | same-origin; or `?api=` / Settings → Connection |

## What you may need to do

1. **Shell exports.** If your `~/.zshrc` sets `GRAPHMEMOS_API=http://localhost:8000`, remove it or
   change it to `GRAPHMEMOS_API_URL=http://127.0.0.1:8765`. The old variable still works, but each
   connector prints a warning while it points at :8000.
2. **VS Code.** If you set `graphmemos.apiUrl` to `http://localhost:8000`, clear it. The extension
   warns on startup.
3. **Browser extension.** Reload it at `chrome://extensions` / `brave://extensions`. Its manifest
   gained `storage`/`alarms` permissions and an Options page.
4. **Restart** running watchers and open terminals so they pick up the new URL.
5. To keep using another port, set it once in `graphmemos.env`:
   `GRAPHMEMOS_PORT=9000` and `GRAPHMEMOS_API_URL=http://127.0.0.1:9000`, and set the same URL in
   the browser extension's Options.

## Verify

```bash
./scripts/start.sh &
python3 scripts/verify_port.py
```

Expected: every line `[ok ]`. The verifier checks `/health`, the listening socket, and the URL
resolved by the zsh hook, the Python connectors and both extensions.

Data needs no migration step. On first start the v1 episode table gains v2 columns in place,
and episodes are re-derived once from the untouched raw timeline.
