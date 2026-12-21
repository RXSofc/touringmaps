<h1 align="center">VEXLANE</h1>
<p align="center"><b>One road. One crew.</b></p>

<p align="center"><img src="docs/media/splash.gif" width="216" alt="The VEXLANE launch splash: three routes draw themselves, merge into one lane, and the wordmark slams in"></p>

VEXLANE is a web app for motorcycle touring groups. Everybody sees everybody on one map, the group shares one destination, and each rider gets a route from the place they are actually standing, not from where the leader started. It is made to live inside an Android WebView, to be hosted for free on GitHub Pages, and to need no server of ours.

It is easiest to understand by what it refuses to do.

**Three hard refusals**

1. **No toll roads. Ever.** The riders are on motorcycles. Every route request, every reroute, every answer is checked for toll (details below). A route that still touches one is faded out, its guidance is switched off, and the phone buzzes.
2. **No framework, no build step.** HTML, CSS and vanilla JavaScript modules. Open the folder in a static server and it runs. The only dependencies are Firebase's SDK, Leaflet and, if you tap 3D, MapLibre.
3. **No server.** Firebase Auth and Realtime Database carry the state, public map services carry the geography, WebRTC carries the voice between phones.

**Four quiet ones**

- Navigation never makes a sound. A popup and a vibration, that is all.
- Old coordinates never pose as current. A rider is shown as live, old fix, lost, offline or not sharing, and a stale dot is drawn faded.
- No history. The database holds where you are now, not where you have been.
- No paid service is used silently. Providers that need a key ship as placeholders that stay off until you fill them in.

## A ride in sixteen seconds

<p align="center"><img src="docs/media/ride.gif" width="240" alt="A scripted ride: a region popup with the weather, a turn card, a wrong turn, a red off-route card while the old route fades, then a fresh route"></p>

This clip is rendered headlessly from the app's own stylesheet with a scripted route. The map in it is drawn, not live tiles, and the numbers are made up. What it shows is real behavior:

1. A small popup says the next kabupaten is coming up, with its weather.
2. The turn card warns 300 m before the turn, then says "Sekarang" at the turn.
3. The rider takes a wrong turn. After two GPS fixes the app calls it: red card, vibration, and the old line fades instead of disappearing.
4. A new route is drawn from where the rider is now. If the wrong turn was the wrong road, nobody had to press anything.

## What is inside

**The convoy.** A room is made with a random ten-symbol invite code. The owner picks how many riders it holds, from 2 to 30 (default 6), and the database rules enforce that number, not just the screen. Riders join with the code, see a preview first, and can be removed or banned. Profile photos can be animated GIFs: they are shrunk to a small square in the browser (no library) and keep moving on the map and in lists. Positions move through Firebase every 1.5 s or 5 m while riding, 30 s while standing still, and a rider's phone says when it has gone quiet.

**The map.** Flat by default (Leaflet and OpenStreetMap). Tap 3D for a tilted MapLibre map with extruded buildings, house numbers and a camera that turns with your heading; hills show as a soft relief, and a NEON button switches a night-city map skin on and off, and a speaker button turns on spoken turn-by-turn directions with the phone's own text-to-speech (`docs/SPOKEN-NAV.md`). Fuel stops (SPBU) along the route show up as small pump badges with a heads-up before each one. **Map menu → "Pilih rute"** (owner) shows up to 4 toll-free route options in colour, lets the owner point at a stretch to avoid, checks the chosen one for toll again and saves it as stops for everybody (`docs/ROUTE-OPTIONS.md`). **Map menu → "SPBU terdekat"** lists the 5 nearest stations around you in any direction (no route needed: 3 km, widening to 8 and 20 km), numbers them on the map, reads the nearest one aloud when spoken navigation is on, and every row opens Maps in motorcycle mode. Distances are straight-line and the data is OpenStreetMap, so a small station may be missing and opening hours are unknown. **Map menu → "Kemacetan"** (only when a TomTom tile key is set, see `docs/TRAFFIC.md`) colours the roads by live traffic. A one-tap quick message ("Berhenti dulu", "Isi bensin", ...) reaches every rider (`docs/LOGISTICS.md`). Your own dot is gently pulled onto your route line, and stays still when you stand still. The route is a muted red that fades to soft white toward the destination.

**Getting there.** Set the destination by searching a place, typing coordinates or tapping the map. Each rider's route comes from OSRM starting at that rider's own position. Leave the route and the reroute starts within about 3.5 seconds, retrying with a growing delay if the signal is bad. While you keep riding the wrong way (off the route, or away from the destination when there is no route to judge by) the red card stays up and the phone buzzes again every four seconds; stop riding and it goes quiet. Turn alerts (far, near, now) come as a popup plus a vibration.

**Region alerts.** Shortly before you cross into another kabupaten or kota, a small popup says so, with the weather there:

> **Sebentar lagi memasuki Kab. Bandung Barat, Cililin**
> Cerah · 30°C

It looks 0.8 to 1.5 km ahead along the route (or along your heading if there is no route), shows once per region, and stays on screen for about seven seconds. Switch it off in the Room menu.

**Talking.** Hold the mic and everyone online hears you: WebRTC straight between phones, mono Opus, microphone open only while the button is held, nothing recorded. Discord stays one tap away as the backup.

## The toll rule, in layers

Motorcycles are not allowed on toll roads in Indonesia, so a wrong guess here is not a cosmetic bug. The app does not rely on any single check. Full details and setup: [docs/ROUTING.md](docs/ROUTING.md).

1. **Avoid it at the source.** The first usable router in `MAP_CONFIG.routing.chain` is asked for a toll-free route: your own OSRM built with `server/osrm/motorcycle-id.lua` (toll and motorway roads are not in its graph), or OpenRouteService with `avoid_features: tollways, highways` (through the proxy in `server/ors-proxy/`). **The public OSRM demo cannot do this**: it does not support `exclude`, so it can only detect toll, never avoid it. That is why a long trip such as Bandung to Yogyakarta came back flagged.
2. **Steer it.** When a route is flagged, the tolled stretch is drawn as red dashes and the owner (or everyone, if the room allows) can tap up to 3 stops on non-toll roads. Every rider's route goes through them.
3. **Scan every answer** for the `toll` and `motorway` classes, the ORS toll extra, and roads literally named "Tol".
4. **If a route still touches one,** it is shown faded, turn guidance is off for it, a red warning appears and the phone gives a long vibration. A hiccup from the routing server cannot switch the toll filter off for the rest of the session either. If a router that really avoids toll says no toll-free route exists, the app says so instead of falling back to one that would use the toll road.

## The palette

<p align="center"><img src="docs/media/palette.png" width="540" alt="Dark Void 141616, Iridium 3D3C38, Artillery 746D67, Equilibrium A49F9D, Falu Red 7F1D1A"></p>

Five colors, one light tint of Equilibrium for cards, defined once in `css/tokens.css`. Dark Void for text and borders, Iridium for anything filled or selected, Artillery for secondary fills, Equilibrium for the page and for warnings, Falu Red only for danger, errors, off-route, tolls and the cancel / back / close buttons. Neo-Brutalist rules apply: hard offset shadows, thick borders, no blur. Warnings differ by a dashed border, not by another color.

## Run your own

About fifteen minutes, no command line needed beyond a static server.

1. Create a Firebase project. Turn on **Authentication, Email/Password**.
2. Create a **Realtime Database**, open Rules, paste `firebase/database.rules.json`, and **Publish**. Do this again after any update: the room size limit lives in these rules.
3. Add a Web app, copy its config into `firebaseConfig` in `js/config.js`, and add `YOUR-USERNAME.github.io` to Authorized domains.
4. Push the folder to a repository and turn on GitHub Pages (branch, root). All paths are relative and routes use `#/hash`, so any repository name works.
5. Test locally with `python3 -m http.server 8080` and open `http://localhost:8080`. Localhost counts as a secure context, so GPS works.

Wrapping it in an Android WebView (AppMint or similar): load the **https** Pages URL, allow location and microphone for the wrapper, let external links open in the system browser, and keep the screen on while riding (Room menu, Keep screen on). A WebView is paused when the screen locks; reliable background GPS would need a native foreground service.

Voice signalling can use Supabase Realtime Broadcast instead of Firebase: put your project URL in `APP.supabase.url`. Between two phones on mobile data you will probably also need a TURN relay in `APP.voice.iceServers`. Voice diagnostics in the Room menu tells you which of the two is missing.

Everything else (setup details, providers, voice, data lifecycle, manual test checklist) is in [docs/REFERENCE.md](docs/REFERENCE.md), [docs/MAP-PROVIDERS.md](docs/MAP-PROVIDERS.md), [docs/GPS.md](docs/GPS.md) and [docs/GUIDANCE.md](docs/GUIDANCE.md), [docs/LOGISTICS.md](docs/LOGISTICS.md).

## Said out loud

- A route is an estimate. The public OSRM demo uses a car profile, cannot avoid toll roads, and has no live traffic or closures; use your own router for real trips (docs/ROUTING.md). Turn-by-turn is a helper, not a replacement for looking at the road.
- Region names and weather come from free public services (Nominatim, Open-Meteo). They are for light use, can be slow or wrong near borders, and the popup simply stays quiet when they fail.
- The free Firebase plan has hard limits (100 simultaneous connections, 1 GB stored, 10 GB per month of traffic). Every rider's position goes to every other rider, so the traffic grows roughly with the square of the room size: a room of 30 is far heavier than a room of 6.
- No push notifications and no background tracking in a browser or WebView.
- The database rules tests in `firebase/tests` need the Firebase emulator. `node tests/rules-eval-test.mjs` runs the same create and join scenarios against a small local evaluator of the rules file, which is a good smoke test but not Firebase itself; confirm in the Rules Playground. If you ever see "permission denied" when creating a room, the rules in the console are older than the app: publish `firebase/database.rules.json` again.
- Most of this was verified in simulation: a fake map library, scripted GPS rides, mocked networks. Real roads, real tiles and real signal are the final judge, so ride a short loop before a long trip.

## Under the hood

```
index.html, sw.js, manifest.webmanifest     entry, offline shell, install metadata
css/        tokens (palette), base, components, layout, splash
js/         router, rooms, presence, location, gps-filter, motion, map, map3d, map-style,
            routing, guidance, regionwatch, region, weather, destinations, voice, signaling
js/views/   setup, auth, dashboard, profile, touring, destinationPanel, roomSheet
firebase/   database.rules.json and its tests
docs/       reference notes, and media/ with the GIFs and the script that renders them
tests/      simulations that need no network
```

Run the simulations from the repository root:

```
node tests/guidance-sim.mjs      turn alerts and off-route detection
node tests/routing-toll.mjs      the toll layers and the reroute retries
node tests/routing-via.mjs       stops on the way, toll stretches, the OpenRouteService adapter
node tests/fuel-nearby.mjs       "SPBU terdekat": query, ranking, directions, widening radius, cache, spoken line
node tests/traffic-test.mjs      the optional TomTom traffic layer: availability, tile URL, self-shutdown watch
node tests/geoalg-test.mjs        geometry for route options
node tests/routeoptions-test.mjs  the route-option search, toll guard, pickVia, verifyChoice
node tests/routing-options.mjs    router extras: preference, avoid polygons, radiuses
node tests/ors-proxy-test.mjs    the Cloudflare Worker proxy
python3 tests/osrm_profile_test.py   the OSRM motorcycle profile (needs: pip install lupa)
python3 tests/run_browser_tests.py   all browser tests (needs Playwright; starts its own server on :8099):
                                 3D/2D map units, toll dashes + stop badges, and a smoke test of the REAL touring screen
                                 (toll banner -> Atur jalur -> tap the map -> stop saved -> clean route)
node tests/regionwatch.mjs       region look-ahead and weather text
node tests/route-snap.mjs        route colors and the dot snapped to the line
node tests/follow-bearing.mjs    which way the 3D follow camera faces
node tests/wrongway.mjs, skin-test.mjs, voice-test.mjs          heading away from the destination (no route to judge by)
node tests/wrong-way-sim.mjs     the repeating wrong-way warning on simulated rides
node tests/gif-test.mjs          animated GIF avatars: decode, shrink, re-encode (tests/fixtures)
node tests/motion-deadband.mjs   the avatar standing still
python3 tests/map3d_test.py      the 3D map against a fake MapLibre (needs Playwright)
```

Pages that mount the real views against stand-ins for Firebase (serve the folder, open in a browser):

```
tests/dashboard-real.html        the dashboard with fake sign-in and rooms
tests/rooms-capacity.html        room size survives create, subscribe and new invite code
tests/room-sheet.html            the Room sheet
tests/avatar-gif.html            uploading a GIF through the real profile code (animation keeps playing)
```

To regenerate the GIFs: start `python3 -m http.server 8099` in this folder, then `python3 docs/media/src/render.py` (needs Playwright and ffmpeg).

The build label is shown at the bottom of the sign-in screens, so you can always tell which version is running on a phone.
