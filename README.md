# Relay / P2P Share

Relay is a privacy-focused file handoff tool. The web app connects two browsers with a short-lived in-memory signaling room and sends file bytes over an encrypted WebRTC data channel. The signaling server only introduces the peers; it does not receive or store file contents.

## Run the web app

Install dependencies with `pnpm install`, then start the combined Vite and signaling server with `pnpm dev`. Open `http://localhost:3000` in two browser windows or on two devices that can reach the development host. Create a transfer, then use the generated link, QR code, or six-character room code on the receiving device.

The app uses a public STUN server to help browsers negotiate a direct route. Some restrictive networks may still require a TURN relay in a later production configuration. A TURN relay would carry encrypted WebRTC traffic but would not be a file-storage service.

## Build the web app

Run `pnpm build` to create the production client in `dist/`, then run `pnpm start` to serve the built app and signaling endpoint.

## Android starter

The `android/` folder is a native Kotlin Android project. The first screen demonstrates the structure and uses Android’s folder picker without requesting broad all-files access. Future modules can add the file browser, archive operations, and Android-to-browser transfer flow.

## APK automation

`.github/workflows/android.yml` runs on pushes, pull requests, and manual dispatch. It installs Java 17 and Gradle 8.9, builds `android/app:assembleDebug`, and uploads `app-debug.apk` as the `relay-debug-apk` artifact. Push this repository to GitHub and the workflow will appear under the Actions tab.

## Important product boundary

This project uses a short-lived memory-only signaling room. Room codes expire when the sender disconnects or when the process restarts. The sender’s browser must remain open until the receiver finishes downloading.
