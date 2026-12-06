# Folio Maintenance Entry Point

Folio is a single-user personal e-book library and browser reader running on `nas` at `/folio/` on loopback port `18090`. ServerPortal owns shared device authentication and discovery; `ali` (HTTPS 443) and `vps` (HTTPS 8443) act as authenticated gateways to the same NAS state.

Read `docs/README.md`, `docs/ARCHITECTURE.md`, `docs/API.md` and `docs/OPERATIONS.md` as relevant. Use `server-operations` and explicitly read the target host's remote `/opt/AGENTS.md` before server work. Production activation is recorded in `server-operations` `current-state.md`, not inferred from repository deployment files.

- Preserve uploaded e-book originals byte-for-byte in `data/originals/` addressed by SHA-256. Metadata edits and custom covers update only `data/folio.sqlite` and `data/derived/`.
- Support `EPUB`, `PDF`, `MOBI`, `AZW3`, `TXT` and `MD` in desktop, tablet and mobile browsers (`foliate-js` for reflowable formats, `pdf.js` for PDF, chaptered UTF-8 reader for TXT/MD).
- Use one WAL-mode SQLite catalog (`data/folio.sqlite`) with FTS5 (`trigram`) full-text search and a short-query (`< 3` chars) `LIKE` fallback on `book_chapters`.
- Keep resumable uploads durable (`data/uploads/`, up to 32 MiB per chunk, authoritative offset acknowledgment, complete SHA-256 verification before publication).
- Sync reading progress, bookmarks and idempotent reading-session durations across authorized devices via SQLite; keep browser-local state limited to reader preferences and lightweight prefetch.
- Block ordinary `Tab` / `Shift+Tab` focus traversal and remove focus-only decoration by default. Preserve text carets, selections, IME composition and modifier shortcuts.
- Avoid operation-driven full-page reloads or refresh-like flashes (Page Continuity); keep the reader shell mounted during chapter switches, progress syncs and bookmark updates.
- Product UI is concise Chinese with the English `Folio` brand; do not add Chinese aliases to the brand or navigation links back to ServerPortal.
- Reuse shared authentication, restricted release, Portal declaration (`deploy/portal.json`), website icon (`favicon` + opaque 180×180 `apple-touch-icon.png`) and documentation sync contracts.
- Build locally into a static Linux amd64 Go binary with embedded frontend assets (`web/dist`); do not install Go/Node/Docker on `nas`.
- Full `nas` / `vps` backup and recovery belong exclusively to the `server-operations` agent; never add web backup controls or internal backup timers.

Remote entry points: `/opt/folio/AGENTS.md`, `/opt/folio/docs/README.md`, and `/opt/server-context/`.
