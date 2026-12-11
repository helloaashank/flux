# Flux implementation plan

## Product scope

Flux is a privacy-focused file transfer web app inspired by ToffeeShare. The web version creates a short-lived in-memory signaling room, shares a link or short code, optionally renders a QR code, and transfers selected files directly between two browsers through a WebRTC data channel. The signaling service handles room coordination only; it never stores file contents.

The same repository contains an Android starter under `android/`. It is intentionally small and native, with a clean Kotlin structure, a storage-access entry point, and no broad storage permission until native file-management features are implemented. `.github/workflows/android.yml` builds a debug APK on pushes and uploads it as an Actions artifact.

## Implementation approach

- Use React and Vite for the responsive web client.
- Use the PeerJS browser client with PeerJS Cloud for ephemeral WebRTC signaling. The sender claims a short six-character PeerJS ID and the receiver connects to it, so the Vercel frontend does not depend on a persistent custom WebSocket server.
- Use `RTCPeerConnection` with public STUN configuration, with the file bytes sent over a negotiated data channel in 16 KiB chunks. The sender streams file metadata and chunks sequentially, while the receiver reconstructs each file and downloads it locally.
- Keep the transfer state visible: connection status, room code, link copy, QR canvas, selected files, aggregate progress, speed, remaining time, pause, cancel, completion, and error state.
- Use a warm Paper Relay visual system: cream paper background, ink typography, orange relay accent, thin borders, rounded transfer cards, and small technical labels. Layout is asymmetrical and action-led rather than a centered dashboard grid.
- Keep routes explicit in `public/manus-routes.json`; the SPA uses the root route and room state encoded in the query string.

## Design direction: Paper Relay

**Design movement:** warm editorial utility with the physical cues of paper labels and a modern transfer console.

**Core principles:** make the next action obvious; show privacy and connection state plainly; use compact metadata instead of dense controls; make progress feel tactile and calm.

**Color philosophy:** cream and soft sand reduce visual fatigue, ink provides strong reading contrast, and orange marks moments where the user is handing something across devices.

**Layout paradigm:** an offset two-column relay board on desktop, collapsing into a single vertical flow on small screens. The primary transfer action sits in a broad left card while room details and trust notes sit in a narrow side rail.

**Signature elements:** a numbered relay mark in the wordmark, orange progress bars with a grain-like shadow, and small uppercase “signal” labels attached to status rows.

**Interaction philosophy:** every state change gets a visible sentence. Buttons use verbs such as “Create transfer”, “Copy link”, “Send files”, “Pause”, and “Cancel”.

**Animation:** use short ease-out lifts for cards, a slow pulse on waiting status, and a moving highlight only on active progress. Avoid decorative motion during errors or completed transfers.

**Typography system:** DM Sans for headings and body text; IBM Plex Mono for codes, sizes, speeds, and protocol labels. Use large editorial headings with tight line-height and compact metadata labels.

**Brand essence:** a quiet handoff tool for people who want files to move directly between their devices. Personality: private, warm, dependable.

**Brand voice:** plain and reassuring. Example lines: “Your files stay between the two browsers.” and “Open this link on the receiving device.”

**Wordmark & logo:** “Relay” with a small outlined loop around the first letter, paired with a numbered orange relay dot.

**Signature brand color:** relay orange `#E8793D`.

## Project structure

- `src/` contains the React client, WebRTC transfer controller, and visual styles.
- `server/` contains the Express/Vite server and WebSocket signaling room manager.
- `public/manus-routes.json` is the source route manifest required by Webdev.
- `android/` contains the Kotlin Android starter.
- `.github/workflows/android.yml` builds and uploads `app-debug.apk`.
