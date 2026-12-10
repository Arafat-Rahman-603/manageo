# Manageo Messenger (Expo Mobile App)

Free, open-source React Native / Expo companion app for Manageo Communications, featuring 1:1 parity with Manageo's Stitch Light & Dark tokens, WhatsApp-style chat bubbles, SVG character avatars, voice notes, custom ringtones, group permissions, call staging, and AI Incident Alerts.

## Prerequisites

- Node.js 18+ (tested on Node v24.22.1)
- Expo Go app on iOS/Android (or Android Emulator / iOS Simulator)
- A running Manageo web backend (local `npm run dev` or deployed URL)

## Setup

1. Install dependencies:
   ```bash
   cd mobile-expo
   npm install
   ```

2. Configure your Manageo API URL:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and set `EXPO_PUBLIC_API_URL` to your Manageo server URL.
   > **Physical device tip:** `localhost` on your phone refers to the phone itself. Use your computer's local LAN IP (for example `http://192.168.1.42:3000`) or edit the Server URL directly on the mobile login screen.

3. Start the Expo dev server:
   ```bash
   npx expo start
   ```
   Scan the QR code with Expo Go (Android) or your Camera app (iOS).

## Verification

Run TypeScript type-checking and Jest unit tests:
```bash
npx tsc --noEmit
npx jest
```
