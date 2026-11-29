# Separate Scoring application

The **Scoring** link on the home page opens `/scoring/`.
The application files are in `frontend/scoring`.
The Node.js server serves this folder with the other frontend files.

## Build

Make the build with this command in the Flutter project:

```bash
flutter build web --base-href /scoring/
```

The build must agree with these conditions:

- `index.html` uses `<base href="/scoring/">`.
- `manifest.json` uses a start URL in `/scoring/`. A relative value such as
  `.` is correct, because it is relative to `/scoring/manifest.json`.
- The `_flutter.loader.load` call in `flutter_bootstrap.js` does not have
  `serviceWorkerSettings`. The disabled Flutter service worker adds a wait of
  four seconds at startup.

`deploy_scoring.sh` does a check of the base path and of the service worker
setting. It stops when the build does not agree. It does not copy the
`.DS_Store` and `.last_build_id` files.

CanvasKit is the graphics runtime of this Flutter build. Its JavaScript and
WebAssembly files load from `/scoring/canvaskit/`. The build includes Roboto.
Flutter can also load fallback fonts from `https://fonts.gstatic.com`.

## Server settings

The server sends `application/wasm` for WebAssembly files. It also sends the
font and JPEG content types.

Only `/scoring/` uses the Flutter Content-Security-Policy. That policy permits
WebAssembly, image blobs, and fallback fonts. Other pages keep their existing
policy. An explicit `CONTENT_SECURITY_POLICY` setting has priority.

Publish the updated server files and the complete `frontend/scoring` folder.
Use `deploy_server.sh` and `deploy_scoring.sh`. See [SETUP.md](SETUP.md).
Restart the Node.js server after you publish the server changes.
A reverse proxy must forward `/scoring/` to the Node.js server.

## Verification

Run `npm run test:all` from `backend-node`.
The added checks are in `backend-node/tests/scoring-app.test.js`.
Git does not keep `frontend/scoring`. When this folder is not available, the
tests skip the checks of the build files.
Open the home page. Select **Scoring**. Check that the target list opens.

## Language review

Check the technical terms CanvasKit, WebAssembly, and service worker against
the ASD-STE100 Issue 9 dictionary before publication.
