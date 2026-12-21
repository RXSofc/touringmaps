# Pilih rute: several toll-free route options (owner)

Map menu, **Pilih rute** (only for whoever may change the destination, and only when there is a destination).

1. The app asks the router for up to **4 different routes**, all of them toll-free, and draws them on the map in four colours.
   They arrive one by one. Each row shows the name (Utama, Terpendek, Disarankan, Via <jalan>, Hindari: <jalan>), distance, ETA
   and the number of turns, with the same colour as its line.
2. Tap a row to select it (its line gets thick). **Cek di Google** opens the same route in the Google Maps app (motorcycle mode,
   with the stops) so you can compare its ETA and traffic.
3. **Hindari bagian ini**: the sheet closes, tap the selected route where you do not want to go, pick Kecil / Sedang / Besar
   (0,5 / 1,5 / 4 km) and **Cari jalan lain**. The new route joins the list.
4. **Pakai rute ini** recomputes the route from where you are NOW, checks it for toll AGAIN, and saves at most 3 stops for
   everybody. A route that turns out tolled is refused and removed. It shows "Kemiripan N%": how much of the recomputed route
   follows the one on the card (below 70% you are warned).

## Toll is never an option

A route that touches a toll road is never listed, and is refused again when chosen. If every answer is tolled the sheet says so and
points at `docs/ROUTING.md`: the public OSRM demo cannot avoid toll, so you need OpenRouteService through your Worker or your own OSRM.

## What it needs

- A router that supports `preference` and `avoid_polygons`: OpenRouteService (through your Worker). Redeploy the Worker with the
  new `server/ors-proxy/worker.js` (its whitelist now accepts `preference`, one avoid polygon and `radiuses`), otherwise the Worker
  refuses those requests. With the public OSRM demo you get the base route and the side routes only, and they are tolled anyway.
- Nothing in `js/map-config.js` changed: your own keys stay as they are. The numbers live in `js/route-options-config.js`.

## Limits

- At most 8 router requests per search, spaced by the provider's `minIntervalMs`; the search stops when the sheet closes.
- A chosen route is carried by at most 3 stops (the database rules enforce 3), so the route you get can differ a little from the card.
- Where the router does not know `avoid_polygons` the app goes round the area through a point beside it instead.

## What was and was not verified

Verified with a mocked router in a real browser: the whole flow above, the toll refusal, the frozen starting position, the
retry with a smaller area when the router refuses one, and the layout on 320 / 360 / 412 px phones. **Not** verified against the live
OpenRouteService: its limits for `avoid_polygons`, and how good the extra routes are on real roads. Try it on a trip you know.
