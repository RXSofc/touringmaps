/**
 * Live touring screen: map, riders, shared destination, route, Discord, room tools.
 */
import {
  h, icon, toast, withBusy, mountInto, clear, avatarImg, avatarFor, openSheet, confirmDialog,
  formatDistance, formatDuration, formatAge, formatLatLng, formatSpeedKmh, formatClock, cleanText
} from '../ui.js';
import { APP } from '../config.js';
import { MAP_CONFIG, usableProviders } from '../map-config.js';
import { getUser, onBeforeLogout } from '../auth.js';
import { ensureProfile } from '../profile.js';
import {
  subscribeRoom, saveDestination, saveVia, clearDestination, updateRoomSettings, setRoomStatus, deleteRoom,
  rotateInvite, roomCapacity, removeMember, allowRejoin, leaveRoom, setCurrentRoom, forgetRoomEntry
} from '../rooms.js';
import { startRoomPresence, riderStatus, serverNow, serverOffset, onConnectionChange, isConnected } from '../presence.js';
import { LocationTracker, LocationPublisher } from '../location.js';
import { PositionFilter } from '../gps-filter.js';
import { TurnGuide } from '../guidance.js';
import { WrongWayWatch } from '../wrongway.js';
import { SpeechGuide } from '../speech.js';
import { VoiceNav } from '../voicenav.js';
import { CrawlWatch, SpeedWatch } from '../trafficwatch.js';
import { lines as voiceLines } from '../voicelines.js';
import { queryGeoPermission, watchGeoPermission, describePermission, PERMISSION_HELP, WakeLock } from '../permissions.js';
import { TouringMap } from '../map.js';
import { TouringMap3D, loadMapLibre, webglSupported } from '../map3d.js';
import { RouteManager, fetchRoute, externalNavLinks, normalizeVia, sortViaAlong } from '../routing.js';
import { RegionWatch } from '../regionwatch.js';
import { reverseRegion } from '../destinations.js';
import { fetchWeather, weatherLine } from '../weather.js';
import { regionName } from '../region.js';
import { openDiscord, openExternal } from '../discord.js';
import { VoiceChat, VOICE_SUPPORTED } from '../voice.js';
import { haversine } from '../geo.js';
import { openDestinationPanel } from './destinationPanel.js';
import { openRoomSheet } from './roomSheet.js';
import { openGpsSheet } from './gpsSheet.js';
import { buildMapMenu } from './mapMenu.js';
import { FuelWatch, fetchStations, fetchNearby, createNearbyCache, describeDirection, spokenName } from '../fuel.js';
import { sendSignal, SignalInbox, signalById, SIGNAL_GAP_MS } from '../signals.js';
import { openVoiceSheet } from './voiceSheet.js';
import { openNearbyFuelSheet } from './nearbyFuelSheet.js';
import { openRouteOptionsSheet } from './routeOptionsSheet.js';
import { searchOptions, verifyChoice, pickVia, nearestOnPath } from '../routeoptions.js';
import { ROUTE_OPTIONS } from '../route-options-config.js';
import { trafficAvailable, trafficLayerOptions, TrafficHealth } from '../traffic.js';
import { navigate } from '../router.js';

const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* blocked */ } },
  getSession(key) { try { return sessionStorage.getItem(key); } catch { return null; } },
  removeSession(key) { try { sessionStorage.removeItem(key); } catch { /* blocked */ } }
};

export function touringView(roomId) {
  const user = getUser();
  const uid = user.uid;
  const cleanups = [];
  let destroyed = false;
  let sharingStopped = false;

  /* ------------------------------------------------------------ state */
  const state = {
    roomId, uid,
    ready: false,
    meta: {}, members: {}, locations: {}, presence: {}, destination: null, settings: {}, banned: {},
    myFix: null,
    lastFixEventAt: 0,
    perm: 'unknown',            // geolocation permission
    geoError: null,             // {code,message}
    gateDismissed: false,       // "continue without sharing"
    tracking: false,
    sharing: storage.get(`tt.sharing.${roomId}`) !== '0',
    keepAwake: storage.get('tt.keepAwake') === '1',
    regionAlerts: storage.get('tt.region') !== '0',
    publishNote: null,          // why my position is not being shared right now
    online: true,
    selectedUid: null,
    following: false,
    route: { status: 'idle', route: null, error: null, calculatedAt: null },
    otherRoute: null,           // {uid, status:'loading'|'ok'|'error', route, error}
    routeVisible: true,
    legendOpen: false,
    menuOpen: false,            // the map options menu
    quickOpen: false,           // the quick message panel (replaces the menu while open)
    signalWait: false,          // a quick message was just sent: buttons rest for a moment
    fuel: storage.get('tt.fuel') !== '0',   // fuel stops (SPBU) along the route: markers + a heads-up before each one
    fuelNext: '',               // distance to the next station, shown on the menu row
    ridersOpen: false,
    voiceMode: storage.get('tt.voiceMode') === 'toggle' ? 'toggle' : 'hold',   // hold the button, or tap to start/stop
    guidance: APP.guidance.enabled && storage.get('tt.guidance') !== '0',   // turn alerts (per device)
    map3d: false,               // 3D (MapLibre) map active; remembered per device
    terrain: 1,   // 3D map hills are part of the 3D button now: always a soft, nearly flat relief (0 only if the elevation tiles fail)
    speech: storage.get('tt.speech') === '1',   // spoken navigation (browser text-to-speech), off until the rider turns it on
    traffic: trafficAvailable() && storage.get('tt.traffic') === '1',   // OPTIONAL live traffic colours (TomTom), off until a key is set
    skin: storage.get('tt.skin') === '1',   // Neon Night map skin (3D map only)
    voiceMicHinted: false,
    backgroundGapMs: null,
    destNotice: null,           // {text}
    dismissed: new Set(),
    tileProblem: false,
    didInitialFit: false,
    firstDestSnapshot: true,
    viaPick: false,             // next tap on the map adds a stop on the way (leader only)
    canPickRoute: false,        // the "Pilih rute" menu row: only with a destination, and only for who may change it
    routeOptions: { active: false, sheet: null, candidates: [], selectedId: null, ctl: null, from: null, base: null, cache: new Map(), area: null, sizeIndex: 1, pick: false, busy: false, lastArea: null },
    firstMembersSnapshot: true
  };

  let map = null;
  let tracker = null;
  let publisher = null;
  const gpsFilter = new PositionFilter(APP.gps.filter);
  const gpsStats = { received: 0, rejected: 0, published: 0, skippedAccuracy: 0, deviceDoppler: null, log: [] };
  let gpsSheet = null;
  let voiceSheet = null;
  let nearbySheet = null;       // "SPBU terdekat"
  let trafficTimer = null;      // reloads the traffic tiles every few minutes while the layer is on
  let trafficHealth = null;     // switches the layer off when TomTom refuses every tile
  let nearbyTimer = null;       // removes its markers a few minutes after the last search
  const nearbyCache = createNearbyCache();
  let stopPresence = null;
  let routeManager = null;
  let guide = null;
  let mapMenu = null;
  let fuelWatch = null;
  let lastFuelRoute = null;
  let fuelSig = '';
  const inbox = new SignalInbox(uid, (s) => onIncomingSignal(s));
  // Wrong way (off the route, or heading away from the destination): the warning repeats until it is fixed.
  const wrongWayWatch = new WrongWayWatch({ awayM: APP.guidance.awayM, turnBackM: APP.guidance.awayTurnBackM });
  let lastWarnAt = 0;
  // Spoken navigation: the browser's own text-to-speech, driven by the same route and position as the popups.
  const speech = new SpeechGuide();
  speech.rate = Number(storage.get('tt.speechRate')) || 1;
  speech.voiceName = storage.get('tt.speechVoice') || '';
  speech.setEnabled(state.speech && APP.speech.enabled);
  const sayIf = (text, opts) => { if (state.guidance && state.speech) speech.say(text, opts); };
  const voiceNav = new VoiceNav({ ...APP.guidance, ...APP.speech }, sayIf);
  const crawlWatch = new CrawlWatch({ needMs: APP.speech.crawlNeedMs });
  const speedWatch = new SpeedWatch({ limitKmh: APP.speech.speedWarnKmh, holdMs: APP.speech.speedHoldMs, cooldownMs: APP.speech.speedCooldownMs });
  let fuelDestKey = '';
  const destKeyNow = () => (state.destination ? `${state.destination.latitude},${state.destination.longitude}` : '');
  let awaitingNewRoute = false;      // true from "you left the route" until the new route arrives
  let voiceStartedFor = null;        // destination the trip-start line was already said for
  let lastMovedAt = 0;
  let moveRef = null;
  let lastGuidedRoute = null;
  let lastDrawnRoute = null;
  let lastTollWarned = null;
  let regionWatch = null;
  let destPanel = null;
  let roomSheet = null;
  let wakeLock = null;
  let voice = null;
  const problemToastAt = new Map();
  let hiddenAt = null;
  let otherRouteController = null;
  let rafPending = false;
  let els = {};

  const isOwner = () => state.meta.ownerUid === uid;
  const memberCount = () => Object.keys(state.members).length;
  const canEditDestination = () => state.meta.status === 'open' && (isOwner() || state.settings.destinationPolicy === 'members');
  const sessionActive = () => memberCount() >= APP.limits.minMembersForSession;

  /* ---------------------------------------------------------- layout */
  function buildLayout() {
    els.back = h('a', { class: 'btn btn--icon btn--sm btn--cancel topbar__back', href: '#/dashboard', 'aria-label': 'Back to dashboard' }, icon('back'));
    els.name = h('div', { class: 'topbar__name' }, 'Room');
    els.sub = h('div', { class: 'topbar__sub mono' }, '');
    els.connChip = h('span', { class: 'chip chip--muted' }, 'Connecting');
    els.gpsChip = h('button', { class: 'chip chip--muted chip--button', type: 'button', 'aria-label': 'GPS details', onclick: openGps }, 'GPS');
    els.alerts = h('div', { class: 'alerts', 'aria-live': 'polite' });
    els.mapEl = h('div', { class: 'map', id: 'map', role: 'application', 'aria-label': 'Live map of your riding group' });

    els.btnLocate = h('button', { class: 'btn btn--icon', type: 'button', 'aria-label': 'Center on my position', title: 'Center on my position', onclick: onLocate }, icon('locate'));
    // Everything except the GPS button lives in one tidy menu (js/views/mapMenu.js), so the map is not covered in buttons.
    mapMenu = buildMapMenu({
      speechAvailable: speech.supported && APP.speech.enabled,
      onToggleMenu: () => { state.menuOpen = !state.menuOpen; state.quickOpen = false; render(); },
      onFuel: onToggleFuel,
      onNearbyFuel: openNearbyFuel,
      onRouteOptions: openRouteOptions,
      trafficAvailable: trafficAvailable(),
      onTraffic: onToggleTraffic,
      onQuick: () => { state.quickOpen = true; render(); },
      onQuickBack: () => { state.quickOpen = false; render(); },
      onSignal: onSendSignal,
      onFit: () => { state.menuOpen = false; state.following = false; map.fitAll(); render(); },
      onDest: () => { state.menuOpen = false; state.following = false; if (!map.focusDestination()) toast('No destination set yet.', { type: 'info' }); render(); },
      onRoute: () => { state.routeVisible = !state.routeVisible; map.setRouteVisible(state.routeVisible); render(); },
      on3d: () => setMapMode(!state.map3d),
      onSkin: onToggleSkin,
      onSpeech: onToggleSpeech,
      onLegend: () => { state.menuOpen = false; state.legendOpen = !state.legendOpen; render(); }
    });
    els.controls = h('div', { class: 'map-controls' }, els.btnLocate, mapMenu.button);
    els.menu = mapMenu.menu;
    els.quick = mapMenu.quick;

    els.legend = h('div', { class: 'legend panel', hidden: true },
      h('div', { class: 'legend__row' }, h('span', { class: 'dot dot--self' }), 'You'),
      h('div', { class: 'legend__row' }, h('span', { class: 'dot dot--live' }), 'Rider, live'),
      h('div', { class: 'legend__row' }, h('span', { class: 'dot dot--stale' }), 'Position is old'),
      h('div', { class: 'legend__row' }, h('span', { class: 'dot dot--offline' }), 'Offline (last known)'),
      h('div', { class: 'legend__row' }, icon('flag'), 'Destination'),
      h('div', { class: 'legend__row' }, h('span', { class: 'legend__line' }), 'My route'),
      trafficAvailable() ? h('div', { class: 'legend__row' },
        h('span', { class: 'dot', style: 'background:#2BC82B' }), h('span', { class: 'dot', style: 'background:#FFD60A' }), h('span', { class: 'dot', style: 'background:#E5322D' }),
        'Kemacetan (aktif): hijau lancar, kuning padat, merah macet. Data TomTom.') : null);

    els.riderPanel = h('section', { class: 'rider-panel panel', 'aria-label': 'Riders', hidden: true });
    els.riderCard = h('section', { class: 'rider-card panel', 'aria-label': 'Selected rider', hidden: true });
    els.gate = h('div', { class: 'gps-gate panel', hidden: true });

    els.destBtn = h('button', { class: 'dock__dest', type: 'button', onclick: openDest });
    els.btnRefreshRoute = h('button', { class: 'btn btn--icon btn--sm', type: 'button', 'aria-label': 'Recalculate route', title: 'Recalculate route', onclick: onRefreshRoute }, icon('refresh'));
    els.btnNav = h('button', { class: 'btn btn--icon btn--sm', type: 'button', 'aria-label': 'Open destination in a maps app', title: 'Open in Maps app', onclick: onNavigateExternal }, icon('external'));
    els.btnInfo = h('button', { class: 'btn btn--icon btn--sm', type: 'button', 'aria-label': 'About routes and location sharing', title: 'About routes', onclick: openAbout }, icon('info'));
    els.routeStrip = h('div', { class: 'dock__route' }, els.destBtn, els.btnRefreshRoute, els.btnNav, els.btnInfo);

    els.btnTalk = h('button', { class: 'btn btn--primary dock__talk', type: 'button', 'aria-pressed': 'false' },
      h('span', { class: 'talk__icon' }, icon('mic')),
      h('span', { class: 'talk__label' }, 'Hold to talk'));
    bindTalkButton(els.btnTalk);
    els.btnDiscord = h('button', { class: 'btn btn--icon dock__discord', type: 'button', 'aria-label': 'Open Discord voice (backup)', title: 'Discord voice (backup)', onclick: onDiscord }, icon('headset'));
    els.btnRiders = h('button', { class: 'btn dock__riders', type: 'button', 'aria-expanded': 'false', 'aria-label': 'Riders list', onclick: () => { state.ridersOpen = !state.ridersOpen; render(); } }, icon('users'), h('span', { class: 'dock__count' }, '0'));
    els.btnShare = h('button', { class: 'btn dock__share', type: 'button', 'aria-pressed': 'true', onclick: onToggleSharing }, icon('pause'), h('span', { class: 'hide-sm' }, 'Sharing'));
    els.btnRoom = h('button', { class: 'btn btn--icon', type: 'button', 'aria-label': 'Room menu and invite code', onclick: openRoom }, icon('menu'));
    els.dock = h('footer', { class: 'dock' }, els.routeStrip, h('div', { class: 'dock__row' }, els.btnTalk, els.btnDiscord, els.btnRiders, els.btnShare, els.btnRoom));

    return h('div', { class: 'touring' },
      h('header', { class: 'topbar' },
        els.back,
        h('div', { class: 'topbar__title' }, els.name, els.sub),
        h('div', { class: 'topbar__chips' }, els.connChip, els.gpsChip)),
      h('div', { class: 'map-wrap' }, els.mapEl, els.alerts, els.controls, els.menu, els.quick, els.legend, els.riderPanel, els.riderCard, els.gate),
      els.dock);
  }

  /* --------------------------------------------------------- derived */
  function computeRiders() {
    const now = serverNow();
    const riders = [];
    const talkerIds = new Set(voice ? voice.talkers() : []);
    for (const [id, m] of Object.entries(state.members)) {
      const isSelf = id === uid;
      let lat = null; let lng = null; let st = 'nolocation'; let ageMs = null; let loc = null; let motion = null;
      if (isSelf) {
        const fix = state.myFix;
        if (fix) {
          lat = fix.latitude; lng = fix.longitude;
          ageMs = Math.max(0, Date.now() - fix.timestamp);
          st = !isConnected() && state.sharing ? 'offline' : ageMs <= APP.freshness.liveMaxAgeMs ? 'live' : ageMs <= APP.freshness.staleMaxAgeMs ? 'stale' : 'lost';
          loc = { accuracy: fix.accuracy, speed: fix.speed, heading: fix.heading };
          motion = { speed: fix.speed, heading: fix.heading, accuracy: fix.accuracy, measuredAt: fix.timestamp };
        }
      } else {
        loc = state.locations[id] || null;
        const status = riderStatus({ presence: state.presence[id], location: loc, now });
        st = status.state; ageMs = status.ageMs;
        if (loc) {
          lat = loc.latitude; lng = loc.longitude;
          // fixAt is server time; convert to this device's clock for smooth movement
          motion = { speed: loc.speed, heading: loc.heading, accuracy: loc.accuracy, measuredAt: Number.isFinite(loc.fixAt) ? loc.fixAt - serverOffset() : undefined };
        }
      }
      const dist = state.destination && lat !== null
        ? haversine({ latitude: lat, longitude: lng }, state.destination) : null;
      riders.push({
        uid: id, name: m.displayName || 'Rider', avatar: avatarFor(m, id), member: m, isSelf,
        state: st, ageMs, lat, lng, loc, fix: motion, distToDest: dist, selected: state.selectedUid === id,
        talking: isSelf ? !!voice?.transmitting : talkerIds.has(id),
        connected: isSelf ? isConnected() : state.presence[id]?.connected === true,
        lastSeen: state.presence[id]?.lastSeen ?? null
      });
    }
    riders.sort((a, b) => (b.isSelf - a.isSelf) || a.name.localeCompare(b.name));
    return riders;
  }

  function stateLabel(r) {
    switch (r.state) {
      case 'live': return { text: r.isSelf ? 'You · live' : 'Live', tone: 'success' };
      case 'stale': return { text: `Old fix · ${formatAge(r.ageMs)}`, tone: 'warning' };
      case 'lost': return { text: `No fix · ${formatAge(r.ageMs)}`, tone: 'warning' };
      case 'offline': return { text: r.lastSeen ? `Offline · ${formatAge(serverNow() - r.lastSeen)}` : 'Offline', tone: 'muted' };
      default: return { text: r.isSelf ? 'Waiting for GPS' : 'Not sharing', tone: 'muted' };
    }
  }

  /* ----------------------------------------------------------- render */
  function render() {
    if (destroyed || !state.ready) return;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; if (!destroyed) renderNow(); });
  }

  function renderNow() {
    const riders = computeRiders();

    // topbar
    els.name.textContent = state.meta.name || 'Room';
    els.sub.textContent = `${memberCount()}/${roomCapacity(state.meta)} riders${state.meta.status === 'closed' ? ' · CLOSED' : ''}`;
    const up = isConnected();
    els.connChip.className = `chip ${up ? 'chip--success' : 'chip--warning'}`;
    mountInto(els.connChip, h('span', { class: `dot ${up ? 'dot--live' : 'dot--stale'}` }), up ? 'Online' : 'Offline');
    const gps = gpsChip();
    els.gpsChip.className = `chip chip--button chip--${gps.tone}`;
    els.gpsChip.textContent = gps.text;

    // map
    map.syncRiders(riders.filter((r) => r.lat !== null));
    map.setAccuracy(state.myFix);
    map.setDestination(state.destination);
    if (!state.didInitialFit && riders.some((r) => r.lat !== null)) {
      state.didInitialFit = true;
      map.fitAll();
    }

    // controls
    els.btnLocate.setAttribute('aria-pressed', String(state.following));
    map.setFollow(state.following && state.myFix ? uid : null);
    state.canPickRoute = canPickRoute();
    mapMenu.sync(state);
    els.legend.hidden = !state.legendOpen;

    renderAlerts(riders);
    renderRiderPanel(riders);
    renderRiderCard(riders);
    renderGate();
    renderDock(riders);
    roomSheet?.update();
  }

  function gpsChip() {
    if (state.geoError?.code === 'denied' || state.perm === 'denied') return { text: 'GPS blocked', tone: 'danger' };
    if (state.perm === 'unsupported' || state.perm === 'insecure') return describeToChip(describePermission(state.perm));
    if (!state.tracking) return { text: state.perm === 'granted' ? 'GPS idle' : 'GPS off', tone: 'muted' };
    if (state.geoError) return { text: 'GPS searching', tone: 'warning' };
    if (!state.myFix) return { text: 'GPS searching', tone: 'warning' };
    const age = Date.now() - state.myFix.timestamp;
    if (age > APP.freshness.liveMaxAgeMs) return { text: `GPS old ${formatAge(age)}`, tone: 'warning' };
    return { text: `GPS ±${Math.round(state.myFix.accuracy)}m`, tone: state.myFix.accuracy > APP.publish.maxAccuracyMeters ? 'warning' : 'success' };
  }
  const describeToChip = (d) => ({ text: d.label, tone: d.tone });

  function banner(key, tone, iconName, body, { dismissible = true, action } = {}) {
    if (state.dismissed.has(key)) return null;
    return h('div', { class: `banner banner--${tone}`, role: tone === 'danger' ? 'alert' : 'status' },
      icon(iconName),
      h('div', { class: 'banner__body' }, body),
      action ? h('button', { class: 'btn btn--sm', type: 'button', onclick: action.onClick }, action.label) : null,
      dismissible ? h('button', { class: 'btn btn--icon btn--sm btn--ghost btn--cancel', type: 'button', 'aria-label': 'Dismiss', onclick: () => { state.dismissed.add(key); render(); } }, icon('close')) : null);
  }

  const VIBRATION = { far: [120], near: [120, 80, 120], now: [300], arrive: [200, 100, 200], offroute: [80, 60, 80, 60, 80], toll: [400, 120, 400, 120, 400], wrong: [600, 150, 600, 150, 600] };
  function vibrate(kind) {
    if (!APP.guidance.vibrate || !state.guidance) return;
    try { if (typeof navigator.vibrate === 'function') navigator.vibrate(VIBRATION[kind]); } catch { /* not supported in this WebView */ }
  }
  const usableRoute = () => !!state.route?.route && state.route.status === 'ok' && !state.route.route.blockedClasses?.length;

  /** Feeds the spoken navigation: turns along the route, speed warning, probable traffic jam. */
  function updateSpeech(fix) {
    if (!state.speech || !state.guidance) return;
    const now = Date.now();
    if (guide?.active && guide.hasFix && !guide.offRoute) voiceNav.update({ alongM: guide.alongM, speed: fix.speed, arrived: guide.arrived });
    if (speedWatch.update(fix.speed, now)) speech.say(voiceLines.speed(), { urgent: true, key: 'speed' });
    const dest = state.destination;
    if (crawlWatch.update(fix.speed, now) && usableRoute() && dest && !guide?.arrived && haversine(fix, dest) > 300) speech.say(voiceLines.jam(), { key: 'jam' });
  }

  /** Decide whether the rider is going the wrong way: off the route, or (no route to judge by) away from the destination. */
  function updateWrongWay(fix) {
    const now = Date.now();
    if (!moveRef || haversine(moveRef, fix) >= 8) { if (moveRef) lastMovedAt = now; moveRef = { latitude: fix.latitude, longitude: fix.longitude }; }
    if (Number.isFinite(fix.speed) && fix.speed >= 1.5) lastMovedAt = now;
    const dest = state.destination;
    let next = null;
    if (state.guidance && dest && !guide?.arrived) {
      if (guide?.offRoute) next = 'off';
      else if (!usableRoute() && wrongWayWatch.update(fix, dest)) next = 'away';
      if (usableRoute()) wrongWayWatch.reset();
    } else wrongWayWatch.reset();
    if (next === state.wrongWay) return;
    state.wrongWay = next;
    if (next === 'away') { lastWarnAt = now; vibrate('wrong'); }
    if (!next) { try { navigator.vibrate?.(0); } catch { /* ignore */ } }
    if (next === 'away') sayIf(voiceLines.away(), { urgent: true, key: 'away', gapMs: APP.speech.awayRepeatMs });
  }

  /** Repeats the vibration every few seconds while the rider is still going the wrong way; silent once stopped. */
  function wrongWayTick() {
    if (!state.wrongWay || !state.guidance || document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastMovedAt > APP.guidance.warnMovingMs) return;
    if (now - lastWarnAt >= APP.guidance.warnRepeatMs) { lastWarnAt = now; vibrate('wrong'); }
    if (state.wrongWay === 'away') sayIf(voiceLines.away(), { key: 'away', gapMs: APP.speech.awayRepeatMs });
  }
  const roundTo10 = (m) => (m >= 1000 ? m : Math.max(10, Math.round(m / 10) * 10));

  /** The turn popup (first item in the alert stack), or null when nothing is due. */
  function navCard() {
    const rt = state.route?.route;
    if (!state.guidance) return null;
    if (state.wrongWay === 'away') {
      return h('div', { class: 'navcard navcard--offroute navcard--away', role: 'alert' }, icon('alert'),
        h('div', { class: 'navcard__body' }, h('strong', { class: 'navcard__title' }, 'Menjauh dari tujuan'), h('span', { class: 'navcard__detail' }, 'Putar balik atau periksa rute.')));
    }
    if (rt?.blockedClasses?.length) {
      const canVia = canEditDestination() && currentVia().length < maxVia();
      const hint = rt.tollSpans?.length ? ' Ruas tol ditandai merah putus-putus.' : '';
      // say WHY, so nobody keeps wondering: the public demo router cannot avoid toll at all
      const why = rt.tollAvoidedByServer
        ? ' Router sudah mencoba menghindari tol, tapi tidak ada jalur lain yang cocok.'
        : ` Router yang dipakai (${rt.providerLabel || 'tidak diketahui'}) tidak bisa menghindari tol. Pasang router bebas-tol: docs/ROUTING.md.`;
      return h('div', { class: 'banner banner--danger', role: 'alert' }, icon('alert'),
        h('div', { class: 'banner__body' }, h('strong', {}, 'Rute ini lewat jalan tol. '),
          `Motor dilarang masuk tol, jadi petunjuk belokan dimatikan.${hint}${why} `,
          canEditDestination() ? 'Tap Atur jalur, lalu pilih titik di jalan non-tol.' : 'Minta leader menambah titik lewat di jalan non-tol, atau buka di aplikasi peta.'),
        h('div', { class: 'banner__actions' },
          canVia ? h('button', { class: 'btn btn--sm', type: 'button', onclick: startViaPick }, 'Atur jalur') : null,
          currentVia().length && canEditDestination() ? h('button', { class: 'btn btn--sm', type: 'button', onclick: clearViaPoints }, 'Hapus titik') : null,
          h('button', { class: 'btn btn--sm', type: 'button', onclick: onNavigateExternal }, 'Buka di Maps')));
    }
    const v = guide?.view;
    if (!v) return null;
    if (v.kind === 'offroute') {
      return h('div', { class: 'navcard navcard--offroute', role: 'status' }, icon('refresh'),
        h('div', { class: 'navcard__body' }, h('strong', { class: 'navcard__title' }, 'Keluar jalur'), h('span', { class: 'navcard__detail' }, state.route?.error && state.route?.rerouting ? 'Sinyal lemah, mencoba lagi…' : 'Menghitung ulang rute…')));
    }
    return h('div', { class: `navcard navcard--${v.stage}${v.kind === 'arrive' ? ' navcard--arrive' : ''}`, role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'navcard__icon' }, icon(v.icon)),
      h('div', { class: 'navcard__body' },
        v.kind === 'arrive' ? null : h('span', { class: 'navcard__dist' }, `${v.stage === 'now' ? 'Sekarang' : `Dalam ${formatDistance(roundTo10(v.distance))}`}`),
        h('strong', { class: 'navcard__title' }, v.title),
        v.detail ? h('span', { class: 'navcard__detail' }, v.detail) : null));
  }

  function renderAlerts(riders) {
    const items = [];
    if (!isConnected()) items.push(banner('offline', 'warning', 'wifi', [h('strong', {}, 'No connection. '), 'Positions on screen may be out of date. Riders will not see you until you reconnect.'], { dismissible: false }));
    if (state.meta.status === 'closed') items.push(banner('closed', 'warning', 'alert', [h('strong', {}, 'Room closed. '), 'Live sharing is paused.'], { dismissible: false }));
    if (state.geoError && state.geoError.code !== 'denied' && state.tracking) items.push(banner(`geo-${state.geoError.code}`, 'warning', 'alert', state.geoError.message));
    if (state.myFix && state.myFix.accuracy > APP.publish.maxAccuracyMeters && state.sharing && sessionActive()) {
      items.push(banner('accuracy', 'warning', 'alert', `GPS accuracy is poor (±${Math.round(state.myFix.accuracy)} m), so your position is not shared yet. Move to open sky.`, { dismissible: false }));
    }
    if (state.backgroundGapMs) items.push(banner('bg', 'warning', 'pause', [h('strong', {}, 'App was in the background. '), `Your position was not updated for about ${formatAge(state.backgroundGapMs)}. Refreshing now. Keep the screen on while riding (Room menu).`]));
    if (state.publishNote) items.push(banner('publish', 'danger', 'alert', state.publishNote));
    if (state.tileProblem) items.push(banner('tiles', 'warning', 'wifi', 'Map tiles are not loading. Positions are still accurate.'));
    if (state.destNotice) items.push(banner('destnotice', 'success', 'flag', state.destNotice.text, { dismissible: true }));
    if (ro().pick) {
      items.unshift(h('div', { class: 'banner banner--info', role: 'status' }, icon('route'),
        h('div', { class: 'banner__body' }, h('strong', {}, 'Tap garis rute di bagian yang mau dihindari. '), 'Lingkarannya muncul di situ, lalu pilih ukurannya.'),
        h('button', { class: 'btn btn--sm', type: 'button', onclick: () => { ro().pick = false; showRouteSheet(); render(); } }, 'Batal')));
    }
    if (state.viaPick) {
      items.unshift(h('div', { class: 'banner banner--info', role: 'status' }, icon('route'),
        h('div', { class: 'banner__body' }, h('strong', {}, 'Tap peta di jalan non-tol. '), `Jadi titik lewat ${currentVia().length + 1} dari ${maxVia()}; rute semua rider lewat situ.`),
        h('button', { class: 'btn btn--sm', type: 'button', onclick: () => { state.viaPick = false; render(); } }, 'Batal')));
    } else if (currentVia().length && state.destination && !state.route?.route?.blockedClasses?.length) {
      const can = canEditDestination();
      items.push(h('div', { class: 'banner banner--info', role: 'status' }, icon('route'),
        h('div', { class: 'banner__body' }, `Rute lewat ${currentVia().length} titik lewat yang diatur grup.`),
        can ? h('div', { class: 'banner__actions' },
          currentVia().length < maxVia() ? h('button', { class: 'btn btn--sm', type: 'button', onclick: startViaPick }, 'Tambah') : null,
          h('button', { class: 'btn btn--sm', type: 'button', onclick: clearViaPoints }, 'Hapus')) : null));
    }
    const nodes = items.filter(Boolean);
    const nav = navCard();
    if (nav) nodes.unshift(nav);
    const talkers = riders.filter((r) => r.talking && !r.isSelf);
    if (talkers.length) {
      const names = talkers.map((r) => r.name);
      nodes.splice(nav ? 1 : 0, 0, h('div', { class: 'banner banner--voice', role: 'status' }, icon('mic'),
        h('div', { class: 'banner__body' }, h('strong', {}, names.length > 2 ? `${names[0]} +${names.length - 1}` : names.join(' & ')), ` ${names.length > 1 ? 'are' : 'is'} talking`)));
    }
    if (voice?.audioBlocked) {
      nodes.push(banner('audio', 'warning', 'alert', 'Voice audio is blocked by this device. Tap anywhere to turn it on.', { dismissible: false }));
    }
    mountInto(els.alerts, nodes.filter(Boolean));
  }

  function renderRiderPanel(riders) {
    els.riderPanel.hidden = !state.ridersOpen;
    els.btnRiders.setAttribute('aria-expanded', String(state.ridersOpen));
    els.btnRiders.querySelector('.dock__count').textContent = String(riders.length);
    if (!state.ridersOpen) return;
    mountInto(els.riderPanel,
      h('div', { class: 'rider-panel__head' }, h('h2', {}, 'Riders'), h('button', { class: 'btn btn--icon btn--sm btn--cancel', type: 'button', 'aria-label': 'Close riders list', onclick: () => { state.ridersOpen = false; render(); } }, icon('close'))),
      h('ul', { class: 'list' }, riders.map((r) => {
        const lab = stateLabel(r);
        const sub = [
          r.distToDest !== null ? `${formatDistance(r.distToDest)} to destination` : null,
          r.state === 'live' || r.ageMs === null ? null : `fix ${formatAge(r.ageMs)} ago`
        ].filter(Boolean).join(' · ');
        return h('li', {},
          h('button', { class: `row row--button${r.selected ? ' is-selected' : ''}`, type: 'button', onclick: () => selectRider(r.uid, true) },
            avatarImg(r.member, r.uid, 'avatar'),
            h('span', { class: 'row__main' },
              h('span', { class: 'row__title' }, r.name, r.isSelf ? ' (you)' : '', r.member.role === 'owner' ? ' ★' : '', r.talking ? h('span', { class: 'talk-ico', title: 'Talking' }, icon('mic')) : null),
              h('span', { class: 'row__sub' }, sub || (r.isSelf && !state.sharing ? 'Sharing paused (only you see this)' : ' '))),
            h('span', { class: `chip chip--${lab.tone}` }, h('span', { class: `dot dot--${r.state}` }), lab.text)));
      })));
  }

  function renderRiderCard(riders) {
    const r = riders.find((x) => x.uid === state.selectedUid);
    els.riderCard.hidden = !r;
    if (!r) return;
    const lab = stateLabel(r);
    const speed = r.loc && formatSpeedKmh(r.loc.speed);
    const canRoute = !!state.destination && r.lat !== null && !r.isSelf;
    const other = state.otherRoute && state.otherRoute.uid === r.uid ? state.otherRoute : null;
    mountInto(els.riderCard,
      h('div', { class: 'rider-card__head' },
        avatarImg(r.member, r.uid, 'avatar'),
        h('div', { class: 'row__main' }, h('strong', {}, r.name, r.isSelf ? ' (you)' : ''), h('div', { class: `chip chip--${lab.tone}` }, h('span', { class: `dot dot--${r.state}` }), lab.text)),
        h('button', { class: 'btn btn--icon btn--sm btn--cancel', type: 'button', 'aria-label': 'Close rider details', onclick: () => selectRider(null) }, icon('close'))),
      h('dl', { class: 'kv' },
        h('dt', {}, 'Position'), h('dd', { class: 'mono' }, r.lat !== null ? formatLatLng(r.lat, r.lng) : 'Not shared'),
        h('dt', {}, 'Last fix'), h('dd', {}, r.ageMs === null ? '–' : `${formatAge(r.ageMs)} ago${r.state === 'offline' || r.state === 'stale' || r.state === 'lost' ? ' (not live)' : ''}`),
        r.loc?.accuracy !== undefined && r.loc ? [h('dt', {}, 'Accuracy'), h('dd', { class: 'mono' }, `±${Math.round(r.loc.accuracy)} m`)] : null,
        speed ? [h('dt', {}, 'Speed'), h('dd', { class: 'mono' }, speed)] : null,
        r.member.motorcycle ? [h('dt', {}, 'Bike'), h('dd', {}, r.member.motorcycle)] : null,
        state.destination ? [h('dt', {}, 'To destination'), h('dd', {}, r.distToDest !== null ? `${formatDistance(r.distToDest)} straight line` : '–')] : null,
        other?.status === 'ok' ? [h('dt', {}, 'By road'), h('dd', {}, `${formatDistance(other.route.distanceMeters)} · ~${formatDuration(other.route.durationSeconds)}`)] : null),
      other?.status === 'error' ? h('p', { class: 'field__error' }, other.error) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn--sm btn--accent', type: 'button', disabled: r.lat === null, onclick: () => { state.following = false; map.panToRider(r.uid); } }, icon('locate'), 'Center'),
        canRoute ? h('button', { class: 'btn btn--sm', type: 'button', onclick: (e) => toggleOtherRoute(r, e.currentTarget) }, icon('route'), other?.status === 'ok' ? 'Hide their route' : 'Their route') : null));
  }

  function renderGate() {
    const need = state.perm !== 'granted' && !state.tracking && !state.gateDismissed;
    els.gate.hidden = !need;
    if (!need) return;
    const blocked = state.perm === 'denied' || state.geoError?.code === 'denied';
    const unsupported = state.perm === 'unsupported' || state.perm === 'insecure';
    mountInto(els.gate,
      h('span', { class: 'tag' }, 'Location'),
      h('h2', {}, unsupported ? 'Location not available' : blocked ? 'Location is blocked' : 'Share your position with the group?'),
      unsupported || blocked
        ? h('p', {}, PERMISSION_HELP[unsupported ? state.perm : 'denied'])
        : h('p', {}, 'VEXLANE needs your GPS position to show you on the map and let your group see where you are. Only members of this room can see it, and only while this screen is open. You can pause sharing anytime.'),
      h('div', { class: 'btn-row' },
        !unsupported ? h('button', { class: 'btn btn--primary', type: 'button', onclick: () => startTracking(true) }, icon('locate'), blocked ? 'Try again' : 'Enable location') : null,
        h('button', { class: 'btn', type: 'button', onclick: () => { state.gateDismissed = true; render(); } }, 'Continue without sharing')));
  }

  function renderDock(riders) {
    const d = state.destination;
    const rs = state.route;
    let summary = '';
    if (d) {
      if (!state.myFix) summary = 'Waiting for GPS to plan a route…';
      else if (rs.status === 'loading' && !rs.route) summary = 'Calculating route…';
      else if (rs.status === 'error' && !rs.route) summary = rs.error?.message || 'Route unavailable';
      else if (rs.route) {
        summary = `${formatDistance(rs.route.distanceMeters)} · ~${formatDuration(rs.route.durationSeconds)}*${rs.route.isFallback ? ` · via ${rs.route.providerLabel}` : ''}${rs.rerouting ? ' · rerouting…' : rs.status === 'loading' ? ' · updating…' : rs.status === 'error' ? ' · refresh failed' : ''}`;
      }
    }
    mountInto(els.destBtn,
      icon('flag'),
      h('span', { class: 'dock__dest-text' },
        h('span', { class: 'dock__dest-name' }, d ? d.name : canEditDestination() ? 'Set destination' : 'No destination yet'),
        h('span', { class: 'dock__dest-sub mono' }, d ? summary : canEditDestination() ? 'Search a place or enter coordinates' : 'Waiting for the owner')));
    els.destBtn.setAttribute('aria-label', d ? `Destination ${d.name}. ${summary}. Open destination panel` : 'Open destination panel');
    els.btnRefreshRoute.hidden = !d;
    els.btnRefreshRoute.disabled = !state.myFix || rs.status === 'loading';
    els.btnNav.hidden = !d;
    els.routeStrip.classList.toggle('has-error', rs.status === 'error');

    els.btnShare.setAttribute('aria-pressed', String(state.sharing));
    mountInto(els.btnShare, icon(state.sharing ? 'pause' : 'play'), h('span', { class: 'hide-sm' }, state.sharing ? 'Pause' : 'Share'));
    els.btnShare.setAttribute('aria-label', state.sharing ? 'Pause location sharing' : 'Resume location sharing');
    els.btnShare.title = state.sharing ? 'Pause location sharing' : 'Resume location sharing';
    els.btnDiscord.classList.toggle('is-muted', !state.settings.discordInviteUrl);
    renderTalkButton();
  }

  /* ------------------------------------------------------------- voice */
  function voiceBlock() {
    if (!VOICE_SUPPORTED || !APP.voice.enabled) return 'unsupported';
    if (!isConnected()) return 'offline';
    if (!voicePeers().length) return 'alone';
    return null;
  }

  const voicePeers = () => Object.keys(state.members)
    .filter((id) => id !== uid && state.presence[id]?.connected === true)
    .map((id) => ({ uid: id, epoch: state.presence[id]?.lastSeen ?? 0 }));

  const BLOCK_TEXT = {
    unsupported: 'Voice is not supported in this browser. Use the Discord button.',
    offline: 'You are offline. Voice needs a connection.',
    alone: 'No other rider is online right now.'
  };

  function renderTalkButton() {
    const b = els.btnTalk;
    const block = voiceBlock();
    const phase = voice ? voice.phase() : 'idle';
    const toggle = state.voiceMode === 'toggle';
    const live = phase === 'live';
    const pending = phase === 'starting' || phase === 'connecting';
    b.classList.toggle('is-live', live);
    b.classList.toggle('is-pending', pending);
    b.classList.toggle('is-blocked', !!block && !pending && !live);
    b.setAttribute('aria-pressed', String(live || pending));
    b.setAttribute('aria-disabled', String(!!block && !pending && !live));
    let label;
    if (live) label = toggle ? 'Tap to stop' : 'Talking';
    else if (phase === 'starting') label = 'Mic…';
    else if (phase === 'connecting') label = 'Linking…';
    else if (block === 'unsupported') label = 'No voice';
    else if (block === 'offline') label = 'Offline';
    else if (block === 'alone') label = 'Nobody online';
    else label = toggle ? 'Tap to talk' : 'Hold to talk';
    b.querySelector('.talk__label').textContent = label;
    b.setAttribute('aria-label', live ? 'Talking. Release to stop' : `Push to talk. ${label}`);
  }

  function bindTalkButton(btn) {
    let held = false;
    const begin = () => {
      if (state.voiceMode === 'toggle') {
        if (voice && (voice.holding || voice.transmitting)) { endTalk(); return; }
      }
      held = true;
      startTalk();
    };
    const finish = () => {
      if (state.voiceMode === 'toggle' || !held) return;
      held = false;
      endTalk();
    };
    btn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try { btn.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
      begin();
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) btn.addEventListener(ev, finish);
    btn.addEventListener('keydown', (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); begin(); }
    });
    btn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); finish(); } });
    btn.addEventListener('blur', finish);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  async function startTalk() {
    const block = voiceBlock();
    if (block || !voice) { toast(BLOCK_TEXT[block || 'unsupported'], { type: 'info' }); return; }
    const res = await voice.press();
    if (!res.ok) {
      const msg = {
        denied: 'Microphone is blocked. Allow microphone access for this app in your phone or WebView settings, then try again.',
        nomic: 'No microphone found on this device.',
        unsupported: BLOCK_TEXT.unsupported,
        error: 'The microphone could not be started. Try again.'
      }[res.reason] || 'Voice could not start.';
      toast(msg, { type: 'error', timeout: 6000 });
    } else if (res.late) {
      toast('Microphone ready. Press and hold again to talk.', { type: 'info' });
    } else {
      try { navigator.vibrate?.(12); } catch { /* optional */ }
    }
    render();
  }

  function endTalk() {
    voice?.release();
    render();
  }

  function onVoiceProblem(peerUid, kind) {
    if (!peerUid) { toast('Voice signalling could not start. Check the Supabase settings or use Discord.', { type: 'warning', timeout: 6000 }); return; }
    const last = problemToastAt.get(peerUid) || 0;
    if (Date.now() - last < 60000) return;
    problemToastAt.set(peerUid, Date.now());
    const name = state.members[peerUid]?.displayName || 'that rider';
    toast(`Voice could not reach ${name}. Their network may block direct audio; a TURN server fixes this. Use Discord meanwhile.`, { type: 'warning', timeout: 7000 });
  }

  /* ---------------------------------------------------------- actions */
  function onLocate() {
    // second tap switches follow mode off again
    if (state.following) { state.following = false; render(); return; }
    state.following = true;
    if (state.myFix) {
      // 3D: setFollow swings the camera in behind the rider; flat map: just centre
      if (map.kind !== 'maplibre') map.panTo(state.myFix.latitude, state.myFix.longitude, MAP_CONFIG.view.followZoom);
    } else if (!state.tracking) {
      state.gateDismissed = false;
      startTracking(true);
    } else {
      toast('Still waiting for a GPS fix…', { type: 'info' });
    }
    render();
  }

  function onDiscord() {
    const result = openDiscord(state.settings.discordInviteUrl);
    if (result === 'opened') toast('Opening Discord… If nothing happens, copy the link from the Room menu.', { type: 'info' });
    else if (result === 'missing') {
      toast(isOwner() ? 'No Discord link yet. Add one in the Room menu.' : 'The owner has not added a Discord link yet.', {
        type: 'warning', action: isOwner() ? { label: 'Add', onClick: openRoom } : undefined
      });
    } else toast('The saved Discord link is not valid. The owner needs to update it.', { type: 'error' });
  }

  /* ------------------------------------------------- live traffic colours (optional, TomTom) */
  function applyTraffic() {
    clearInterval(trafficTimer); trafficTimer = null;
    if (!state.traffic || !trafficAvailable()) { map?.setTrafficLayer?.(null); return; }
    trafficHealth = new TrafficHealth({
      onTrip: () => {
        state.traffic = false;
        storage.set('tt.traffic', '0');
        applyTraffic(); render();
        toast('Lapisan kemacetan tidak bisa dimuat (kuota TomTom habis, key salah, atau koneksi putus). Peta dan rute tetap jalan.', { type: 'error' });
      }
    });
    map?.setTrafficLayer?.(trafficLayerOptions({ neon: state.skin && state.map3d, onOk: () => trafficHealth?.ok(), onFail: () => trafficHealth?.fail() }));
    trafficTimer = setInterval(() => map?.refreshTraffic?.(), MAP_CONFIG.traffic.refreshMs);
  }

  function onToggleTraffic() {
    if (!trafficAvailable()) return;
    state.traffic = !state.traffic;
    storage.set('tt.traffic', state.traffic ? '1' : '0');
    applyTraffic();
    render();
  }

  /* ------------------------------------------------- nearest fuel stations (any direction, no route needed) */
  const nearbyFix = () => (state.myFix && Number.isFinite(state.myFix.latitude) && Number.isFinite(state.myFix.longitude) ? state.myFix : null);
  const directionOf = (st, fix) => describeDirection(st.bearing, fix.heading, fix.speed);

  async function searchNearby(fix, { force = false } = {}) {
    if (!force) { const hit = nearbyCache.get(fix); if (hit) return hit; }
    const res = await fetchNearby({ latitude: fix.latitude, longitude: fix.longitude });
    nearbyCache.set(fix, res);
    return res;
  }

  function onNearbyClick(st, n) {
    const fix = nearbyFix();
    toast(`${n}. ${st.name}: ± ${formatDistance(roundTo10(st.distanceM))}${fix ? `, ${directionOf(st, fix)}` : ''}`, { type: 'info' });
  }

  function openNearbyFuel() {
    if (nearbySheet) return;
    state.menuOpen = false; state.quickOpen = false; render();
    nearbySheet = openNearbyFuelSheet({
      getFix: nearbyFix,
      search: searchNearby,
      directionOf,
      mapsLink: (st) => externalNavLinks({ latitude: st.lat, longitude: st.lng, name: st.name }).google,
      onResult: (res, fix) => {
        clearTimeout(nearbyTimer);
        map?.setNearbyFuel?.(res.stations);
        if (res.stations.length) nearbyTimer = setTimeout(() => map?.setNearbyFuel?.([]), 180000);
        const st = res.stations[0];
        if (st && state.speech) speech.say(voiceLines.fuelNearest(spokenName(st), roundTo10(st.distanceM), directionOf(st, fix)), { urgent: true, key: 'fuelNearest' });
      },
      onClose: () => { nearbySheet = null; }
    });
  }

  /* ------------------------------------------------- pilih rute (route options for the owner) */
  const ro = () => state.routeOptions;
  const canPickRoute = () => !!state.destination && canEditDestination();
  const roStatusFor = (reason) => (reason === 'none' ? 'empty' : !reason || reason === 'aborted' ? 'ready' : reason);

  /** Candidate lines and the avoid circle on whichever map is showing (also replayed after a 2D/3D switch). */
  function roMapSync() {
    const r = ro();
    map?.setCandidateRoutes?.(r.candidates.map((c) => ({ id: c.id, coords: c.route.coords, color: c.color })), r.selectedId);
    map?.setAvoidArea?.(r.area);
  }

  function showRouteSheet(avoid) {
    const r = ro();
    r.sheet = openRouteOptionsSheet({
      candidates: r.candidates, selectedId: r.selectedId, avoid: avoid || { visible: false, sizeIndex: r.sizeIndex },
      mapsLink: (c) => externalNavLinks({ ...state.destination, via: pickVia(c.route, r.base || r.candidates[0]?.route, { max: maxVia(), minSpreadM: ROUTE_OPTIONS.viaSpreadM }) }).google,
      onSelect: (id) => { r.selectedId = id; roMapSync(); },
      onChoose: chooseRoute,
      onAvoidStart: startAvoidPick,
      onAvoidSize: (i) => { r.sizeIndex = i; if (r.area) { r.area = { ...r.area, radiusM: ROUTE_OPTIONS.avoidRadiiM[i] }; roMapSync(); } },
      onAvoidSearch: () => runRouteSearch(r.area),
      onAvoidCancel: () => { r.area = null; roMapSync(); r.sheet?.setAvoidControls(false, r.sizeIndex); },
      onRetry: () => runRouteSearch(r.lastArea),
      onClose: (reason) => { r.sheet = null; if (reason === 'avoid' || !r.active) return; closeRouteOptions(); }
    });
  }

  function openRouteOptions() {
    const r = ro();
    if (!canPickRoute() || r.active) return;
    const fix = state.myFix;
    if (!fix || !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) { toast('Belum ada posisi GPS. Tunggu sampai titik lo muncul di peta.', { type: 'info' }); return; }
    state.menuOpen = false; state.quickOpen = false; state.viaPick = false;
    Object.assign(r, { active: true, candidates: [], selectedId: null, base: null, area: null, pick: false, busy: false, lastArea: null, sizeIndex: 1, cache: new Map(),
      from: { latitude: fix.latitude, longitude: fix.longitude } });         // frozen: the search is about where the rider was when it began
    map?.setRouteDim?.(true);
    render();
    showRouteSheet();
    runRouteSearch(null);
  }

  /** One search (the first one, or "cari jalan lain" around an area). Results arrive one by one. */
  async function runRouteSearch(area, retried = false) {
    const r = ro();
    r.ctl?.abort();
    const ctl = new AbortController();
    r.ctl = ctl; r.lastArea = area; r.busy = true;
    const before = r.candidates.length;
    r.sheet?.setStatus('loading');
    if (area) r.sheet?.setAvoidControls(false, r.sizeIndex);
    const res = await searchOptions({
      from: r.from, to: state.destination, signal: ctl.signal, cache: r.cache, existing: [...r.candidates], avoid: area,
      onCandidate: (c) => {
        c.color = ROUTE_OPTIONS.colors[r.candidates.length % ROUTE_OPTIONS.colors.length];
        r.candidates.push(c);
        r.sheet?.addCandidate(c);
        if (!r.selectedId) { r.selectedId = c.id; r.sheet?.select(c.id); }
        r.sheet?.setProgress(r.candidates.length - before, ROUTE_OPTIONS.maxCandidates);
        roMapSync();
      }
    });
    if (r.ctl !== ctl || ctl.signal.aborted) return;                          // closed or replaced meanwhile
    if (res.base) r.base = res.base;
    if (res.reason === 'polygon-rejected' && area && !retried && r.sizeIndex > 0) {      // the router refused that size: one step smaller, once
      r.sizeIndex -= 1;
      r.area = { ...area, radiusM: ROUTE_OPTIONS.avoidRadiiM[r.sizeIndex] };
      roMapSync();
      return runRouteSearch(r.area, true);
    }
    r.busy = false; r.ctl = null;
    if (area) { r.area = null; roMapSync(); }
    r.sheet?.setStatus(roStatusFor(res.reason));
  }

  /** "Hindari bagian ini": the sheet is modal, so it closes while the owner taps the route, then comes back with everything. */
  function startAvoidPick() {
    const r = ro();
    if (!r.candidates.length) return;
    r.pick = true;
    r.sheet?.close('avoid');
    render();
  }

  function handleAvoidTap(ll) {
    const r = ro();
    const sel = r.candidates.find((c) => c.id === r.selectedId) || r.candidates[0];
    const hit = sel && nearestOnPath(sel.route.coords, { latitude: ll.lat, longitude: ll.lng });
    if (!hit || hit.distanceM > ROUTE_OPTIONS.avoidTapMaxM) { toast('Tap dekat garis rute yang dipilih.', { type: 'info' }); return; }
    r.pick = false;
    r.area = { center: hit.point, radiusM: ROUTE_OPTIONS.avoidRadiiM[r.sizeIndex] };
    roMapSync();
    showRouteSheet({ visible: true, sizeIndex: r.sizeIndex });
    render();
  }

  /** "Pakai rute ini": recomputed from where the rider is NOW, scanned for toll AGAIN, and only then saved as stops for everyone. */
  async function chooseRoute(id) {
    const r = ro();
    const cand = r.candidates.find((c) => c.id === id);
    if (!cand || r.busy) return;
    r.busy = true;
    r.sheet?.setStatus('checking');
    const fix = state.myFix;
    const from = fix && Number.isFinite(fix.latitude) && Number.isFinite(fix.longitude) ? { latitude: fix.latitude, longitude: fix.longitude } : r.from;
    const v = await verifyChoice({ from, to: state.destination, candidate: cand, base: r.base || r.candidates[0].route });
    r.busy = false;
    if (!r.active) return;                                                    // closed while checking
    if (!v.ok) {
      if (v.reason === 'toll') {
        r.candidates = r.candidates.filter((c) => c.id !== id);
        if (r.selectedId === id) r.selectedId = null;
        r.sheet?.removeCandidate(id);
        roMapSync();
        toast('Rute itu ternyata kena tol, jadi tidak dipakai.', { type: 'error' });
      } else toast(v.reason === 'no-route' ? 'Router tidak menemukan jalur itu.' : 'Router sedang sibuk. Coba lagi sebentar lagi.', { type: 'error' });
      r.sheet?.setStatus('ready');
      return;
    }
    try { await saveVia(roomId, uid, v.via); } catch (e) { viaSaveFailed(e); r.sheet?.setStatus('ready'); return; }
    toast(v.similarity < ROUTE_OPTIONS.similarityWarn ? `Rute dipakai. Kemiripan ${Math.round(v.similarity * 100)}%: jalurnya bisa agak beda dari yang di peta.` : 'Rute dipakai. Semua rider menghitung ulang.', { type: 'success' });
    closeRouteOptions();
  }

  function closeRouteOptions() {
    const r = ro();
    if (!r.active) return;
    r.active = false;                                                         // first: the sheet's own onClose then does nothing
    r.ctl?.abort(); r.ctl = null;
    const sheet = r.sheet; r.sheet = null; sheet?.close('done');
    Object.assign(r, { candidates: [], selectedId: null, base: null, area: null, pick: false, busy: false, from: null, lastArea: null, cache: new Map(), sizeIndex: 1 });
    map?.setCandidateRoutes?.([], null); map?.setAvoidArea?.(null);
    map?.setRouteDim?.(!!state.route?.rerouting || !!state.route?.route?.blockedClasses?.length);
    render();
  }

  function teardownRouteOptions() { const r = ro(); r.active = false; r.ctl?.abort(); r.sheet?.close('done'); r.sheet = null; }

  /* ------------------------------------------------- stops on the way (titik lewat) */
  const maxVia = () => MAP_CONFIG.routing.maxVia ?? 3;
  const currentVia = () => normalizeVia(state.destination?.via);

  function startViaPick() {
    if (!state.destination || !canEditDestination()) return;
    if (currentVia().length >= maxVia()) { toast(`Maksimal ${maxVia()} titik lewat. Hapus dulu kalau mau ganti.`, { type: 'info' }); return; }
    state.viaPick = true;
    render();
  }

  async function addViaPoint(ll) {
    state.viaPick = false;
    if (!state.destination || !canEditDestination()) { render(); return; }
    const cur = currentVia();
    if (cur.length >= maxVia()) { render(); return; }
    const from = state.myFix ? { latitude: state.myFix.latitude, longitude: state.myFix.longitude } : (state.route?.route?.coords?.[0] ? { latitude: state.route.route.coords[0][0], longitude: state.route.route.coords[0][1] } : null);
    let next = [...cur, { latitude: ll.lat, longitude: ll.lng }];
    if (from) next = sortViaAlong(next, from, state.destination);
    render();
    try {
      await saveVia(roomId, uid, next);
      toast('Titik lewat ditambah. Menghitung ulang rute…', { type: 'success' });
    } catch (e) { viaSaveFailed(e); }
  }

  /** "denied" on this write almost always means the database rules in Firebase are still the old ones. */
  function viaSaveFailed(e) {
    if (e?.code === 'denied') {
      toast('Firebase menolak menyimpan titik lewat. Penyebab paling umum: rules database belum dipublish ulang (database.rules.json). Lihat docs/ROUTING.md bagian Database.', { type: 'error', duration: 12000 });
    } else toast(e.message, { type: 'error' });
  }

  async function clearViaPoints() {
    state.viaPick = false;
    try { await saveVia(roomId, uid, []); toast('Titik lewat dihapus.', { type: 'info' }); } catch (e) { viaSaveFailed(e); }
    render();
  }

  /** Red dashes on the toll stretch and numbered stops: kept in one place so a map switch (2D/3D) can replay it. */
  function drawRouteExtras() {
    map?.setTollSpans?.(state.route?.route?.tollSpans || []);
    map?.setViaPoints?.(currentVia());
  }

  function onNavigateExternal() {
    if (!state.destination) return;
    openExternal(externalNavLinks(state.destination).google);
  }

  function onRefreshRoute() {
    if (!routeManager.refresh()) toast('Please wait a few seconds before refreshing again.', { type: 'info' });
  }

  async function onToggleSharing() {
    state.sharing = !state.sharing;
    storage.set(`tt.sharing.${roomId}`, state.sharing ? '1' : '0');
    if (!state.sharing) {
      await publisher.clear();
      toast('Sharing paused. Riders no longer see your position.', { type: 'info' });
    } else {
      publisher.reset();
      toast('Sharing resumed.', { type: 'success' });
      publishLatest();
    }
    render();
  }

  function selectRider(id, pan = false) {
    state.selectedUid = id;
    if (!id) { clearOtherRoute(); }
    else if (state.otherRoute && state.otherRoute.uid !== id) clearOtherRoute();
    if (id && pan) { state.following = false; map.panToRider(id); }
    if (id && window.innerWidth < 720) state.ridersOpen = false;
    render();
  }

  function clearOtherRoute() {
    otherRouteController?.abort();
    otherRouteController = null;
    state.otherRoute = null;
    map.setOtherRoute(null);
  }

  async function toggleOtherRoute(r, button) {
    if (state.otherRoute?.uid === r.uid && state.otherRoute.status === 'ok') { clearOtherRoute(); render(); return; }
    clearOtherRoute();
    otherRouteController = new AbortController();
    const mine = otherRouteController;
    state.otherRoute = { uid: r.uid, status: 'loading' };
    try {
      const route = await withBusy(button, () => fetchRoute({ latitude: r.lat, longitude: r.lng }, state.destination, { signal: mine.signal }));
      if (mine.signal.aborted) return;
      state.otherRoute = { uid: r.uid, status: 'ok', route };
      map.setOtherRoute(route.coords);
    } catch (err) {
      if (err.code === 'aborted') return;
      state.otherRoute = { uid: r.uid, status: 'error', error: err.message };
    }
    render();
  }

  function openDest() {
    if (destPanel) { destPanel.close(); return; }
    state.ridersOpen = false;
    destPanel = openDestinationPanel({
      host: els.mapEl.parentElement,
      map,
      canEdit: canEditDestination(),
      policy: state.settings.destinationPolicy || 'owner',
      destination: state.destination,
      myPosition: state.myFix,
      onSave: async (dest) => { await saveDestination(roomId, uid, dest); toast('Destination shared with the group.', { type: 'success' }); },
      onClear: async () => { await clearDestination(roomId); toast('Destination cleared.', { type: 'info' }); },
      onClose: () => { destPanel = null; setTimeout(() => map?.invalidate(), 50); render(); }
    });
    render();
  }

  function openRoom() {
    if (roomSheet) return;
    roomSheet = openRoomSheet({
      getState: () => ({
        uid, isOwner: isOwner(), meta: state.meta, members: state.members, banned: state.banned,
        settings: state.settings, memberCount: memberCount(), keepAwake: state.keepAwake, voiceMode: state.voiceMode, voiceSupported: VOICE_SUPPORTED && APP.voice.enabled,
        guidance: state.guidance, guidanceSupported: APP.guidance.enabled,
        regionAlerts: state.regionAlerts, regionSupported: APP.region.enabled,
        speech: { supported: speech.supported && APP.speech.enabled, enabled: state.speech, voices: speech.voices().map((v) => ({ name: v.name, lang: v.lang })), voiceName: speech.voiceName, rate: speech.rate }
      }),
      actions: {
        removeMember: async (targetUid, m) => { try { await removeMember(roomId, targetUid, m); toast(`${m.displayName} was removed.`, { type: 'info' }); } catch (e) { toast(e.message, { type: 'error' }); } },
        allowRejoin: async (targetUid) => { try { await allowRejoin(roomId, targetUid); } catch (e) { toast(e.message, { type: 'error' }); } },
        saveDiscord: (value) => updateRoomSettings(roomId, { discordInviteUrl: value }),
        setPolicy: async (policy) => { try { await updateRoomSettings(roomId, { destinationPolicy: policy }); } catch (e) { toast(e.message, { type: 'error' }); } },
        rotateInvite: async () => {
          try { await rotateInvite(roomId, { oldHash: state.meta.inviteCodeHash, roomName: state.meta.name, status: state.meta.status, uid, capacity: roomCapacity(state.meta) }); toast('New invite code issued.', { type: 'success' }); }
          catch (e) { toast(e.message, { type: 'error' }); }
        },
        setStatus: async (status) => { try { await setRoomStatus(roomId, state.meta.inviteCodeHash, status); toast(status === 'closed' ? 'Room closed.' : 'Room reopened.', { type: 'success' }); } catch (e) { toast(e.message, { type: 'error' }); } },
        deleteRoom: async () => {
          try {
            await Promise.allSettled([voice?.destroy(), stopSharing()]);
            await deleteRoom(roomId, state.meta.inviteCodeHash, uid);
            toast('Room deleted.', { type: 'success' });
            navigate('/dashboard');
          } catch (e) { toast(e.message, { type: 'error' }); }
        },
        leave: async () => {
          try {
            await Promise.allSettled([voice?.destroy(), stopSharing()]);
            await leaveRoom(roomId, uid, state.members[uid]);
            toast('You left the room.', { type: 'success' });
            navigate('/dashboard');
          } catch (e) { toast(e.message, { type: 'error' }); }
        },
        setVoiceMode: (mode) => { state.voiceMode = mode === 'toggle' ? 'toggle' : 'hold'; storage.set('tt.voiceMode', state.voiceMode); if (voice?.holding) endTalk(); render(); },
        openVoiceDiag: () => { if (voiceSheet) return; voiceSheet = openVoiceSheet({ voice, getContext: () => ({ version: APP.version }), onClose: () => { voiceSheet = null; } }); },
        setGuidance: (on) => { state.guidance = !!on; storage.set('tt.guidance', on ? '1' : '0'); render(); },
        setSpeech: (on) => { if (!!on !== state.speech) onToggleSpeech(); },
        setSpeechVoice: (name) => { speech.voiceName = name || ''; storage.set('tt.speechVoice', speech.voiceName); speech.say(voiceLines.test(), { urgent: true }); },
        setSpeechRate: (r) => { speech.rate = Number(r) || 1; storage.set('tt.speechRate', String(speech.rate)); speech.say(voiceLines.test(), { urgent: true }); },
        testSpeech: () => { if (!speech.say(voiceLines.test(), { urgent: true })) toast('Turn spoken navigation on first.', { type: 'info' }); },
        setRegionAlerts: (on) => { state.regionAlerts = !!on; storage.set('tt.region', on ? '1' : '0'); if (!on) regionWatch?.reset(); },
        setKeepAwake: async (on) => {
          state.keepAwake = on;
          storage.set('tt.keepAwake', on ? '1' : '0');
          if (on) { const ok = await wakeLock.enable(); if (!ok) toast('Could not keep the screen on on this device.', { type: 'warning' }); }
          else await wakeLock.disable();
        }
      },
      onClose: () => { roomSheet = null; }
    });
  }

  function openGps() {
    if (gpsSheet) return;
    gpsSheet = openGpsSheet({ stats: gpsStats, getState: () => state, onClose: () => { gpsSheet = null; } });
  }

  function openAbout() {
    openSheet({
      title: 'About routes & sharing',
      content: h('div', { class: 'about' },
        h('h3', {}, 'Routes'),
        h('p', {}, '* Route distance and time come from OpenStreetMap road data via the OSRM routing service. They are estimates for a ',
          h('strong', {}, 'car'), ' profile: no live traffic, no road closures, and not checked for motorcycle suitability. Use your own judgement on the road.'),
        h('p', {}, 'Each rider’s route starts from that rider’s own position. It refreshes when the destination changes, when you move a long way, or when you leave the route. Turn alerts (popup + vibration, no sound, toll roads avoided) follow the route while the screen is on; “Open in Maps” remains available as a backup.'),
        h('h3', {}, 'Location sharing'),
        h('p', {}, 'Your position is shared only with members of this room, only while this screen is open and at least two riders are in the room. Pausing or leaving deletes your shared position.'),
        h('p', {}, 'Browsers and app wrappers pause web pages when the screen locks. If you lock the phone or switch apps, others will see your position marked “old” or “offline” instead of pretending it is live. Turn on “Keep screen on” in the Room menu while riding.'),
        h('h3', {}, 'Map services'),
        h('p', {}, 'Map tiles, place search and routes come from free OpenStreetMap-based public services, meant for light use with no guarantee. If one is busy or down the app tries the next, and you can always enter coordinates by hand.'),
        h('ul', { class: 'about__providers' }, ['tiles', 'geocoder', 'routing'].map((sec) => {
          const list = usableProviders(sec).map((p) => p.label).join(' → ') || 'none configured';
          return h('li', {}, h('strong', {}, { tiles: 'Map tiles', geocoder: 'Place search', routing: 'Routes' }[sec]), `: ${list}`);
        })),
        h('h3', {}, 'Voice'),
        h('p', {}, 'Hold the microphone button to talk to everyone online in the room. The microphone is only on while you hold it (plus a few seconds so the next press is instant), and nothing is recorded or stored. Voice goes straight between phones; some mobile networks block that, and then the Discord button is the fallback.'),
        h('p', {}, 'Like GPS, voice pauses when the screen locks or the app goes to the background.'))
    });
  }

  /* ------------------------------------------------------- GPS & sharing */
  async function startTracking(userInitiated = false) {
    if (destroyed) return;
    if (!tracker) {
      tracker = new LocationTracker({
        onFix: handleFix,
        onError: handleGeoError
      });
    }
    state.geoError = null;
    if (!tracker.active) tracker.start();
    state.tracking = true;
    if (userInitiated) {
      state.gateDismissed = true;
      // Re-read the permission after the browser prompt has been answered.
      setTimeout(async () => { state.perm = await queryGeoPermission(); render(); }, 1500);
    }
    render();
  }

  function handleFix(rawFix) {
    const { fix, rejected } = gpsFilter.process(rawFix);
    gpsStats.received += 1;
    if (rejected) gpsStats.rejected += 1;
    if (Number.isFinite(rawFix.speed) || Number.isFinite(rawFix.heading)) gpsStats.deviceDoppler = true;
    else if (gpsStats.received > 5 && gpsStats.deviceDoppler === null) gpsStats.deviceDoppler = false;
    gpsStats.log.push({
      t: rawFix.timestamp, rawLat: rawFix.latitude.toFixed(6), rawLng: rawFix.longitude.toFixed(6), rawAcc: rawFix.accuracy,
      lat: fix ? fix.latitude.toFixed(6) : null, lng: fix ? fix.longitude.toFixed(6) : null, acc: fix?.accuracy ?? null,
      speed: fix?.speed ?? null, heading: fix?.heading ?? null, rejected: rejected || ''
    });
    if (gpsStats.log.length > 400) gpsStats.log.shift();
    if (rejected || !fix) { state.lastFixEventAt = Date.now(); return; }   // a GPS jump or an out-of-order fix: ignore it
    state.myFix = fix;
    state.lastFixEventAt = Date.now();
    state.geoError = null;
    if (state.perm !== 'granted') state.perm = 'granted';
    if (state.backgroundGapMs) state.backgroundGapMs = null;
    if (state.guidance) guide?.update(fix);
    updateSpeech(fix);
    updateFuel(fix);
    updateWrongWay(fix);
    if (state.regionAlerts) regionWatch?.update(fix, state.route?.route?.coords || null);
    routeManager.updateOrigin(fix);
    publishLatest();
    render();
  }

  function handleGeoError(err) {
    state.geoError = err;
    if (err.code === 'denied') {
      state.perm = 'denied';
      state.tracking = false;
      tracker?.stop();
      state.gateDismissed = false;
      publisher?.clear();
    }
    render();
  }

  async function publishLatest() {
    if (!state.myFix || !publisher) return;
    const canPublish = state.sharing && sessionActive() && isConnected() && state.meta.status === 'open' && !sharingStopped;
    const result = await publisher.handleFix(state.myFix, { canPublish });
    if (result === 'published') gpsStats.published += 1;
    else if (result === 'skipped-accuracy') gpsStats.skippedAccuracy += 1;
    if (result === 'published' && state.publishNote) { state.publishNote = null; render(); }
  }

  async function stopSharing() {
    if (sharingStopped) return;
    sharingStopped = true;
    tracker?.stop();
    state.tracking = false;
    try { await publisher?.clear(); } catch { /* ignore */ }
    try { await stopPresence?.(); } catch { /* ignore */ }
  }

  /* ---------------------------------------------------------- lifecycle */
  function onVisibility() {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); voice?.suspend(); render(); return; }
    const gap = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = null;
    if (gap > 20000 && state.tracking) state.backgroundGapMs = gap;
    queryGeoPermission().then((p) => {
      state.perm = p;
      if (p === 'granted' && !state.tracking && !sharingStopped) startTracking();
      if (state.tracking) { tracker.restart(); tracker.refresh(); }
      render();
    });
    map?.invalidate();
    render();
  }

  function showAccessLost(reason) {
    if (destroyed) return;
    stopSharing();
    destroyed = true;
    forgetRoomEntry(uid, roomId).catch(() => {});
    setCurrentRoom(uid, null);
    const msg = reason === 'deleted' ? 'This room was deleted by its owner.'
      : reason === 'removed' ? 'You were removed from this room.'
        : 'You do not have access to this room. Join with an invite code from the dashboard.';
    destPanel?.close(); roomSheet?.close(); gpsSheet?.close(); nearbySheet?.close(); clearTimeout(nearbyTimer); clearInterval(trafficTimer); teardownRouteOptions();
    voice?.destroy();
    mountInto(els.root, h('div', { class: 'auth-shell' }, h('div', { class: 'card' },
      h('h1', {}, 'Room unavailable'),
      h('div', { class: 'banner banner--danger', role: 'alert' }, icon('alert'), h('div', { class: 'banner__body' }, msg)),
      h('a', { class: 'btn btn--primary', href: '#/dashboard' }, 'Back to dashboard'))));
    cleanupAll();
  }

  /* ------------------------------------------------- 2D / 3D map */
  function mapHandlers(mode) {
    return {
      onRiderClick: (id) => selectRider(id === state.selectedUid ? null : id),
      onFuelClick,
      onNearbyClick,
      onMapClick: (ll) => {
        if (state.menuOpen) { state.menuOpen = false; state.quickOpen = false; render(); return; }
        if (ro().pick) { handleAvoidTap(ll); return; }
        if (state.viaPick) { addViaPoint(ll); return; }
        if (destPanel && destPanel.handleMapClick(ll)) return;
        if (state.selectedUid) selectRider(null);
      },
      onUserPan: () => { if (state.following) { state.following = false; render(); } },
      onTerrainError: () => {
        state.terrain = 0;
        toast('Hills could not load here, so they are off. The 3D map still works.', { type: 'warning', timeout: 5000 });
        render();
      },
      onTileError: () => {
        if (mode === '3d') { toast('3D map could not load here. Back to the flat map.', { type: 'warning', timeout: 5000 }); setMapMode(false, { silent: true }); return; }
        state.tileProblem = true; render();
      }
    };
  }

  function createMap(mode, view) {
    return mode === '3d' ? new TouringMap3D(els.mapEl, mapHandlers('3d'), view) : new TouringMap(els.mapEl, mapHandlers('2d'));
  }

  /** Replays everything the old map was showing onto a fresh one. */
  function replayMapState() {
    lastDrawnRoute = state.route?.route || null;
    map.setRoute(state.route?.route?.coords || null);
    map.setOtherRoute(state.otherRoute?.route?.coords || null);
    map.setRouteVisible(state.routeVisible);
    map.setRouteDim(!!state.route?.rerouting || !!state.route?.route?.blockedClasses?.length || ro().active);
    drawRouteExtras();
    roMapSync();
    map.setTerrain?.(state.terrain);
    map.setSkin?.(state.skin);
    applyTraffic();
    fuelSig = ''; refreshFuelMarkers();
  }

  /* ------------------------------------------------- fuel stops (SPBU) */
  function fuelAlong() { return guide?.active && guide.hasFix && !guide.offRoute ? guide.alongM : null; }

  /** Feeds the rider's progress to the fuel watcher and keeps the markers and the menu row current. */
  function updateFuel(fix) {
    void fix;
    if (!fuelWatch || !state.fuel) return;
    const along = fuelAlong();
    if (along === null) return;
    fuelWatch.update(along);
    refreshFuelMarkers();
  }

  function refreshFuelMarkers() {
    const along = fuelAlong() ?? 0;
    const shown = state.fuel && fuelWatch ? fuelWatch.ahead(along, APP.fuel.showAheadM).slice(0, APP.fuel.maxMarkers) : [];
    const next = shown[0];
    state.fuelNext = next ? formatDistance(roundTo10(next.along - along)) : '';
    const sig = shown.map((f) => f.id).join('|');
    if (sig === fuelSig) return;
    fuelSig = sig;
    map?.setFuelStops?.(shown);
  }

  function describeFuel(st) {
    const along = fuelAlong();
    const d = along === null ? null : Math.max(0, st.along - along);
    const side = st.side === 'left' ? 'sisi kiri' : 'sisi kanan';
    return { name: st.name, line: `${d === null ? '' : `${formatDistance(roundTo10(d))} lagi · `}${side} jalan` };
  }

  function onFuelAnnounce(st, d) {
    if (destroyed || !state.fuel) return;
    const { name, line } = describeFuel(st);
    toast(`${name}\n${line}`, { type: 'fuel', timeout: 7000 });
    vibrate('far');
    if (state.speech) speech.say(voiceLines.fuel(spokenName(st), roundTo10(d), st.side), { key: 'fuel', gapMs: 8000 });
  }

  function onFuelClick(st) {
    const { name, line } = describeFuel(st);
    toast(`${name}\n${line}`, { type: 'fuel', timeout: 5000 });
  }

  function onToggleFuel() {
    state.fuel = !state.fuel;
    storage.set('tt.fuel', state.fuel ? '1' : '0');
    fuelWatch?.setEnabled(state.fuel && APP.fuel.enabled);
    fuelSig = '';
    refreshFuelMarkers();
    if (state.fuel && !state.destination) toast('Fuel stops show up once a destination and route are set.', { type: 'info', timeout: 3500 });
    render();
  }

  /* ------------------------------------------------- quick messages */
  async function onSendSignal(kind) {
    const sig = signalById(kind);
    if (!sig || state.signalWait) return;
    if (state.meta.status === 'closed') { toast('This room is closed.', { type: 'warning' }); return; }
    state.signalWait = true; state.menuOpen = false; state.quickOpen = false; render();
    setTimeout(() => { state.signalWait = false; if (!destroyed) render(); }, SIGNAL_GAP_MS);
    try {
      await sendSignal(roomId, uid, kind);
      toast(`Terkirim\n${sig.label}`, { type: 'success', timeout: 2200 });
      try { navigator.vibrate?.(60); } catch { /* ignore */ }
    } catch (err) {
      state.signalWait = false;
      const denied = /permission/i.test(`${err?.code} ${err?.message}`);
      toast(denied ? 'Quick messages are not enabled yet. The room owner must publish the new Firebase rules.' : 'Message not sent. Check your connection.', { type: 'error', timeout: 5000 });
      render();
    }
  }

  function onIncomingSignal({ uid: from, kind }) {
    if (destroyed) return;
    const sig = signalById(kind);
    const member = state.members[from];
    if (!sig || !member) return;
    const name = cleanText(member.displayName, 24) || 'Rider';
    toast(`${name}\n${sig.label}`, { type: 'msg', timeout: kind === 'trouble' || kind === 'stop' ? 9000 : 6000 });
    try { if (APP.guidance.vibrate) navigator.vibrate?.(kind === 'trouble' ? [300, 100, 300, 100, 300] : [200, 90, 200]); } catch { /* ignore */ }
    if (state.speech) speech.say(voiceLines.signal(name, kind, sig.popup), { urgent: kind === 'trouble' || kind === 'stop', key: `sig-${from}`, gapMs: 2500 });
  }

  function onToggleSpeech() {
    if (!speech.supported) { toast('This browser has no speech. Popups and vibration still work.', { type: 'warning' }); return; }
    state.speech = !state.speech;
    storage.set('tt.speech', state.speech ? '1' : '0');
    speech.setEnabled(state.speech);
    if (state.speech) {
      // this tap is the user gesture the browser wants before it lets a page speak
      speech.say(voiceLines.on(), { urgent: true });
      if (!speech.hasIndonesian()) toast('No Indonesian voice found on this phone, so the default voice reads it. Install one in the phone’s text-to-speech settings.', { type: 'warning', timeout: 6500 });
      else if (!state.guidance) toast('Turn alerts are off, so nothing will be spoken on the road. Turn them on in the room menu.', { type: 'info', timeout: 5000 });
    }
    render();
  }

  function onToggleSkin() {
    if (!map?.setSkin) return;
    state.skin = !state.skin;
    storage.set('tt.skin', state.skin ? '1' : '0');
    map.setSkin(state.skin);
    if (state.traffic) applyTraffic();          // NEON uses the dark traffic style
    map.glitch?.();
    render();
  }

  let switching = false;
  async function setMapMode(want, { silent = false } = {}) {
    if (switching || destroyed || want === state.map3d) return;
    if (destPanel) { if (!silent) toast('Close the destination panel first.', { type: 'info' }); return; }
    switching = true;
    try {
      if (want) {
        if (!webglSupported()) { toast('This phone cannot show the 3D map (no WebGL).', { type: 'warning' }); return; }
        if (!silent) toast('Loading 3D map…', { type: 'info', timeout: 2500 });
        try { await loadMapLibre(); } catch (e) { toast(e.message, { type: 'warning', timeout: 5000 }); return; }
        if (destroyed) return;
      }
      const view = map?.getView?.();
      map?.destroy();
      const fresh = h('div', { class: `map${want ? ' map--3d' : ''}`, id: 'map', role: 'application', 'aria-label': 'Live map of your riding group' });
      els.mapEl.replaceWith(fresh);
      els.mapEl = fresh;
      map = createMap(want ? '3d' : '2d', view);
      state.map3d = want;
      state.tileProblem = false;
      storage.set('tt.map3d', want ? '1' : '0');
      replayMapState();
      render();
    } finally { switching = false; }
  }

  function cleanupAll() {
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { console.warn(e); } }
  }

  return {
    async mount(root) {
      els.root = root;
      const profile = await ensureProfile(user).catch(() => ({ displayName: user.displayName || 'Rider' }));
      void profile;
      const layout = buildLayout();
      mountInto(root, layout);

      map = createMap('2d');
      cleanups.push(() => map?.destroy());
      applyTraffic();                           // a remembered ON switches the layer on from the first moment
      if (storage.get('tt.map3d') === '1') setTimeout(() => { if (!destroyed) setMapMode(true, { silent: true }); }, 0);

      routeManager = new RouteManager({
        onChange: (rs) => {
          state.route = rs;
          if (rs.status === 'ok' && rs.route) {
            if (rs.route !== lastDrawnRoute) { lastDrawnRoute = rs.route; map.setRoute(rs.route.coords); map.setTollSpans?.(rs.route.tollSpans || []); }
            if (rs.route !== lastFuelRoute) { const sameTrip = !!lastFuelRoute && fuelDestKey === destKeyNow(); lastFuelRoute = rs.route; fuelDestKey = destKeyNow(); fuelWatch?.setRoute(rs.route, { keep: sameTrip }); }
            if (rs.route !== lastGuidedRoute) {
              lastGuidedRoute = rs.route; guide?.setRoute(rs.route);
              const destKey = state.destination ? `${state.destination.latitude},${state.destination.longitude}` : '';
              const mode = awaitingNewRoute ? 'rerouted' : destKey && destKey !== voiceStartedFor ? 'start' : 'quiet';
              awaitingNewRoute = false; if (mode === 'start') voiceStartedFor = destKey;
              crawlWatch.reset(); voiceNav.setRoute(rs.route, { mode });
            }
          } else if (!rs.route && lastGuidedRoute) { lastGuidedRoute = null; guide?.setRoute(null); voiceNav.setRoute(null); }
          else if (!state.destination) { lastDrawnRoute = null; map.setRoute(null); map.setTollSpans?.([]); if (lastFuelRoute) { lastFuelRoute = null; fuelWatch?.setRoute(null); } }
          // faded while re-routing, or when the route touches a toll road (not usable for a motorcycle)
          const tolled = !!rs.route?.blockedClasses?.length;
          map.setRouteDim(!!rs.rerouting || tolled || ro().active);
          if (tolled && rs.route !== lastTollWarned) { lastTollWarned = rs.route; vibrate('toll'); sayIf(voiceLines.toll(), { urgent: true, key: 'toll' }); }
          render();
        }
      });
      cleanups.push(() => routeManager.destroy());

      cleanups.push(speech.onVoices(() => roomSheet?.update()));
      speech.isBlocked = () => !!voice && (voice.transmitting || voice.talkers().length > 0);
      guide = new TurnGuide(APP.guidance, {
        onAlert: ({ stage, maneuver }) => vibrate(maneuver.step.type === 'arrive' ? 'arrive' : stage),
        onOffRoute: () => { lastWarnAt = Date.now(); vibrate('offroute'); awaitingNewRoute = true; sayIf(voiceLines.offRoute(), { urgent: true, key: 'off', gapMs: 8000 }); routeManager.reroute(APP.guidance.rerouteMinIntervalMs, APP.guidance.rerouteRetries); }
      });
      fuelWatch = new FuelWatch(APP.fuel, { fetcher: fetchStations, onChange: () => { refreshFuelMarkers(); render(); }, onAnnounce: onFuelAnnounce });
      fuelWatch.setEnabled(state.fuel && APP.fuel.enabled);
      cleanups.push(() => { fuelWatch?.setEnabled(false); fuelWatch = null; });
      cleanups.push(() => { guide = null; speech.setEnabled(false); try { navigator.vibrate?.(0); } catch { /* ignore */ } });

      regionWatch = new RegionWatch({
        cfg: APP.region,
        geocode: (lat, lng) => reverseRegion(lat, lng),
        weather: (lat, lng) => fetchWeather(lat, lng),
        onAnnounce: ({ kind, region, weather }) => {
          if (destroyed || !state.regionAlerts) return;
          const head = `${kind === 'ahead' ? 'Sebentar lagi memasuki' : 'Memasuki'} ${regionName(region)}`;
          const line = weatherLine(weather);
          toast(line ? `${head}\n${line}` : head, { type: 'area', timeout: APP.region.popupMs });
        }
      });
      cleanups.push(() => { regionWatch?.destroy(); regionWatch = null; });

      wakeLock = new WakeLock();
      cleanups.push(() => wakeLock.destroy());
      if (state.keepAwake) wakeLock.enable();

      publisher = new LocationPublisher({
        roomId, uid,
        onWriteError: (err) => {
          const denied = /permission/i.test(`${err?.code} ${err?.message}`);
          state.publishNote = denied ? 'Your position could not be shared: the room is closed or you no longer have access.' : 'Your position could not be sent. It will retry on the next GPS update.';
          render();
        }
      });

      // connection changes: refresh UI and push my position as soon as we are back
      cleanups.push(onConnectionChange((up) => { state.online = up; if (up) publishLatest(); render(); }));

      const tick = setInterval(() => {
        render();
        // Standing still: browsers may not emit new fixes, so ask for one before my last goes stale.
        if (state.tracking && Date.now() - state.lastFixEventAt > APP.publish.stationaryIntervalMs && document.visibilityState === 'visible') tracker.refresh();
      }, APP.freshness.uiTickMs);
      cleanups.push(() => clearInterval(tick));
      const warnTimer = setInterval(wrongWayTick, 500);
      cleanups.push(() => clearInterval(warnTimer));

      document.addEventListener('visibilitychange', onVisibility);
      cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));
      const onResize = () => map?.invalidate();
      window.addEventListener('resize', onResize);
      cleanups.push(() => window.removeEventListener('resize', onResize));

      const offHook = onBeforeLogout(async () => { await Promise.allSettled([voice?.destroy(), stopSharing()]); });
      cleanups.push(offHook);

      const offPerm = await watchGeoPermission((p) => {
        const before = state.perm;
        state.perm = p;
        if (p === 'granted' && before !== 'granted' && state.ready && !state.tracking && !sharingStopped) startTracking();
        if (p === 'denied' && state.tracking) handleGeoError({ code: 'denied', message: 'Location permission was denied.' });
        render();
      });
      cleanups.push(offPerm);

      const unsubscribe = subscribeRoom(roomId, uid, {
        onReady: async () => {
          state.ready = true;
          setCurrentRoom(uid, roomId);
          stopPresence = startRoomPresence(roomId, uid);
          if (VOICE_SUPPORTED && APP.voice.enabled && !voice) {
            voice = new VoiceChat({ roomId, uid, getPeers: voicePeers, isMember: (id) => !!state.members[id], onChange: render, onProblem: onVoiceProblem });
            voice.start();
            cleanups.push(() => { voice?.destroy(); });
          }
          renderNow();
          if (state.perm === 'granted') startTracking();
          if (storage.getSession('tt.justCreated') === roomId) { storage.removeSession('tt.justCreated'); openRoom(); }
          if (storage.getSession('tt.rulesOld') === '1') {
            storage.removeSession('tt.rulesOld');
            toast('Firebase rules are not updated yet, so this room is the old kind (6 riders). Publish database.rules.json to choose other sizes.', { type: 'warning', timeout: 9000 });
          }
        },
        onMeta: (meta) => { state.meta = meta; render(); },
        onMembers: (members) => {
          const before = state.members;
          state.members = members;
          if (!state.firstMembersSnapshot) {
            for (const [id, m] of Object.entries(members)) if (!before[id]) toast(`${m.displayName} joined the ride.`, { type: 'info' });
            for (const [id, m] of Object.entries(before)) if (!members[id]) toast(`${m.displayName} left.`, { type: 'info' });
          }
          state.firstMembersSnapshot = false;
          if (state.selectedUid && !members[state.selectedUid]) state.selectedUid = null;
          publishLatest();
          render();
        },
        onLocations: (locs) => { state.locations = locs; render(); },
        onPresence: (p) => { state.presence = p; if (voice?.transmitting) voice.syncPeers(); render(); },
        onSettings: (s) => { state.settings = s; render(); },
        onBanned: (b) => { state.banned = b; render(); },
        onSignals: (m) => inbox.push(m),
        onDestination: (dest) => {
          const prev = state.destination;
          const sameSpot = !!dest && !!prev && dest.latitude === prev.latitude && dest.longitude === prev.longitude;
          const viaChanged = sameSpot && JSON.stringify(normalizeVia(dest.via)) !== JSON.stringify(normalizeVia(prev.via));
          const changed = !viaChanged && JSON.stringify([dest?.latitude, dest?.longitude, dest?.updatedAt]) !== JSON.stringify([prev?.latitude, prev?.longitude, prev?.updatedAt]);
          state.destination = dest;
          routeManager?.setDestination(dest);
          if (ro().active && (!dest || !sameSpot || !canEditDestination())) closeRouteOptions();     // a new or cleared destination ends the options
          if (!dest) { map?.setRoute(null); clearOtherRoute(); }
          if (!dest || !canEditDestination()) state.viaPick = false;
          map?.setViaPoints?.(normalizeVia(dest?.via));
          if (!dest) map?.setTollSpans?.([]);
          if (!state.firstDestSnapshot && viaChanged && dest.updatedBy !== uid) {
            toast(`${state.members[dest.updatedBy]?.displayName || 'A rider'} mengubah titik lewat. Rute dihitung ulang.`, { type: 'info' });
          }
          if (!state.firstDestSnapshot && changed && dest && dest.updatedBy !== uid) {
            const who = state.members[dest.updatedBy]?.displayName || 'A rider';
            state.destNotice = { text: `${who} set the destination: ${dest.name}` };
            state.dismissed.delete('destnotice');
            toast(`New destination: ${dest.name}`, { type: 'info' });
          }
          if (!state.firstDestSnapshot && !dest) state.destNotice = null;
          state.firstDestSnapshot = false;
          destPanel?.update(dest);
          render();
        },
        onAccessLost: showAccessLost,
        onError: (err) => toast(err.message, { type: 'error' })
      });
      cleanups.push(unsubscribe);

      // Until the first snapshot arrives show a light loading state on the map area.
      els.alerts.append(h('div', { class: 'banner banner--info' }, h('span', { class: 'spinner' }), h('div', { class: 'banner__body' }, 'Loading room…')));
    },

    async unmount() {
      destroyed = true;
      destPanel?.close();
      roomSheet?.close();
      gpsSheet?.close();
      nearbySheet?.close();
      teardownRouteOptions();
      clearTimeout(nearbyTimer); clearInterval(trafficTimer);
      clearOtherRoute();
      await Promise.allSettled([voice?.destroy(), stopSharing()]);
      cleanupAll();
    }
  };
}
