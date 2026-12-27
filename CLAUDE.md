# Jarvis
Private Discord bot of Slade (code is public, data and keys are not). Node 22, no build step.
- Tests: `npm ci && npm test`. All must pass before a push to `main`.
- **Pushing to `main` installs it**: the server looks here every minute, builds, waits until Jarvis is out of a call, swaps, and rolls back when unhealthy (`deploy/autoupdate.sh`, `deploy/update.sh`).
- Work on several things at once: one git worktree and branch per change, then merge into `main`.
- Never commit keys, `.env`, Discord ids, logs, recordings or what people said. `data/` stays on the server.
- Voice: `src/modules/speech` (name detection in `wake/`), talking: `src/modules/assistant`, music and radio: `src/modules/music`.
- No audio from YouTube, Spotify or SoundCloud (see `src/modules/music/sources.js`).
