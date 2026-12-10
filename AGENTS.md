# agy-learn Repository Guide

## Architecture
- Single-instance local daemon (`src/daemon.mjs`, `127.0.0.1:4719`, HTTP + SSE) backed by read-only `agy.exe` (`stream-json`, `permissions.deny: ["command(*)", "write_file(*)"]`).
- Antigravity aux-pane sidecar proxy (`sidecars/panel/server.mjs`, `POST`-only, 4-env gate, async `/_sidecar/get-conversation-metadata` override).
- Zero-CDN SPA (`web/` + local `vendor/marked.min.js`, `vendor/purify.min.js`).

## Directory Boundaries
- `src/`: Daemon, `agy` session pool, topic store, archive parser/writer, prompt specs, HTTP security.
- `web/`: Frontend HTML/CSS/JS, SVG step engine, retell diff view, archive dashboard.
- `sidecars/panel/`: Sidecar proxy, host liveness guard, safe loopback browser launcher.
- `skills/agy-learn/`: Plugin quick-trigger skill. Do NOT add `agents/` (avoids 4x quota #1890).
- `scripts/`: Local plugin installer and hidden Windows desktop shortcut launcher.
- `test/`: Unit, API, sidecar, runner, and compliance tests.

## Hard Constraints
- **Open-source font only**: Use strictly `'Source Han Sans CN', sans-serif` everywhere (CSS/HTML/SVG/JS). Never reference commercial or OS proprietary fonts.
- **Protect real archives**: Tests must use temp copies with `AGY_LEARN_ARCHIVE_DIR`, `AGY_LEARN_HOME`, and port `0`. Never mutate `~/.gemini/config/skills/learn/` during tests.

## Verification
Run the gates in a disposable user profile with the test notifier hooks and a prepared learn archive. Set `AGY_LEARN_ARCHIVE_DIR` to that archive and `AGY_LEARN_HOME` to a temporary data directory. Some integration tests also resolve files under the profile's `.gemini/config/`.

```powershell
npm test
npm run check
```

For a live plugin installation, get the user's approval before running `npm run install:local`. The installer replaces files and prunes stale entries in the destination, including when `--no-shortcut` is set.
