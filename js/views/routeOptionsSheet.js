/**
 * "Pilih rute": the owner's sheet with the route options. A pure view: the touring screen runs the search, draws the lines
 * on the map and saves the choice; this only shows rows, the selection, status messages and the "hindari bagian ini" controls.
 *
 * The sheet is modal (it covers the map), so tapping the map to point at a stretch to avoid happens with the sheet closed:
 * close('avoid'), then open it again with `candidates`, `selectedId` and `avoid` to continue where it was.
 */
import { h, mountInto, openSheet, formatDistance, formatDuration } from '../ui.js';
import { ROUTE_OPTIONS } from '../route-options-config.js';

const STATUS = {
  loading: 'Mencari rute…',
  empty: 'Tidak ada jalur lain bebas tol di sekitar situ.',
  'only-one': 'Hanya ada satu jalur di sini, jadi tidak ada pilihan lain.',
  'all-toll': 'Semua jalur yang ditemukan lewat tol, jadi tidak ditampilkan. Rute bebas tol butuh router yang bisa menghindari tol (docs/ROUTING.md).',
  'area-covers-endpoint': 'Area itu menutupi titik awal atau tujuan. Pilih bagian lain atau ukuran yang lebih kecil.',
  'polygon-rejected': 'Router menolak area sebesar itu. Coba ukuran yang lebih kecil.',
  error: 'Router sedang sibuk atau tidak bisa dihubungi.',
  checking: 'Memeriksa rute (tol dicek ulang)…'
};
const SIZE_NAMES = ['Kecil', 'Sedang', 'Besar'];
const km = (m) => `${String(m / 1000).replace('.', ',')} km`;

/** Black or white text, whichever reads better on the swatch colour. */
function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#141616' : '#FFFFFF';
}

/**
 * @param {{candidates?:object[], selectedId?:string|null, avoid?:{visible:boolean,sizeIndex:number}, mapsLink?:(c:object)=>string,
 *          onSelect?:(id:string)=>void, onChoose?:(id:string)=>void, onAvoidStart?:()=>void, onAvoidSize?:(i:number)=>void,
 *          onAvoidSearch?:()=>void, onAvoidCancel?:()=>void, onRetry?:()=>void, onClose?:(reason:any)=>void}} o
 */
export function openRouteOptionsSheet({ candidates = [], selectedId = null, avoid = { visible: false, sizeIndex: 1 }, mapsLink = () => '#', onSelect, onChoose, onAvoidStart, onAvoidSize, onAvoidSearch, onAvoidCancel, onRetry, onClose } = {}) {
  const rows = [];                                   // candidates in the order they arrived
  const similarity = new Map();
  let selected = selectedId;
  let status = null;                                 // { kind, done, total }
  let avoidState = { visible: !!avoid.visible, sizeIndex: avoid.sizeIndex ?? 1 };
  const statusEl = h('p', { class: 'ropt__status', role: 'status', hidden: true });
  const listEl = h('ol', { class: 'ropt__list' });
  const avoidEl = h('section', { class: 'ropt__avoid' });
  const body = h('div', { class: 'ropt' }, statusEl, listEl, avoidEl);

  function renderStatus() {
    if (!status || status.kind === 'ready') { statusEl.hidden = true; mountInto(statusEl); return; }
    statusEl.hidden = false;
    const text = status.kind === 'loading' && Number.isFinite(status.done) ? `${STATUS.loading} ${status.done} dari ${status.total}` : STATUS[status.kind] || '';
    mountInto(statusEl, text, status.kind === 'error' ? h('button', { class: 'btn btn--sm', type: 'button', onclick: () => onRetry?.() }, 'Coba lagi') : null);
  }

  function rowEl(c, i) {
    const isSel = c.id === selected;
    const sim = similarity.get(c.id);
    const simText = sim === undefined ? null : `Kemiripan ${Math.round(sim * 100)}%${sim < ROUTE_OPTIONS.similarityWarn ? ' · jalurnya bisa agak beda dari yang di peta' : ''}`;
    return h('li', { class: `ropt__row${isSel ? ' is-selected' : ''}`, 'data-id': c.id },
      h('button', { class: 'ropt__pick', type: 'button', 'aria-pressed': String(isSel), onclick: () => { select(c.id); onSelect?.(c.id); } },
        h('span', { class: 'ropt__swatch', 'aria-hidden': 'true', style: `background:${c.color};color:${inkOn(c.color)}` }, String(i + 1)),
        h('span', { class: 'ropt__text' },
          h('strong', { class: 'ropt__label' }, c.label),
          h('span', { class: 'ropt__facts' }, `${formatDistance(c.distanceMeters)} · ${formatDuration(c.durationSeconds)} · ${c.turns} belokan`),
          simText ? h('span', { class: 'ropt__sim' }, simText) : null)),
      isSel ? h('div', { class: 'ropt__actions' },
        h('button', { class: 'btn ropt__use', type: 'button', onclick: () => onChoose?.(c.id) }, 'Pakai rute ini'),
        h('a', { class: 'btn btn--sm ropt__google', href: mapsLink(c), target: '_blank', rel: 'noopener noreferrer' }, 'Cek di Google')) : null);
  }

  function renderList() {
    const hadFocus = listEl.contains(document.activeElement) && document.activeElement.classList.contains('ropt__pick');
    mountInto(listEl, ...rows.map(rowEl));
    if (hadFocus) listEl.querySelector('.ropt__pick[aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  function renderAvoid() {
    if (!avoidState.visible) {
      mountInto(avoidEl, h('button', { class: 'btn ropt__avoid-start', type: 'button', onclick: () => onAvoidStart?.() }, 'Hindari bagian ini'),
        h('p', { class: 'ropt__hint' }, 'Tunjuk bagian rute yang tidak mau dilewati, lalu cari jalan lain.'));
      return;
    }
    mountInto(avoidEl,
      h('p', { class: 'ropt__hint' }, 'Seberapa besar bagian yang dihindari?'),
      h('div', { class: 'ropt__sizes', role: 'group', 'aria-label': 'Ukuran area yang dihindari' },
        ...ROUTE_OPTIONS.avoidRadiiM.map((r, i) => h('button', { class: 'btn ropt__size', type: 'button', 'aria-pressed': String(i === avoidState.sizeIndex), onclick: () => { avoidState.sizeIndex = i; renderAvoid(); onAvoidSize?.(i); } },
          h('span', { class: 'ropt__size-name' }, SIZE_NAMES[i] || `Ukuran ${i + 1}`), h('span', { class: 'ropt__size-km' }, km(r))))),
      h('div', { class: 'ropt__avoid-actions' },
        h('button', { class: 'btn ropt__avoid-search', type: 'button', onclick: () => onAvoidSearch?.() }, 'Cari jalan lain'),
        h('button', { class: 'btn ropt__avoid-cancel', type: 'button', onclick: () => onAvoidCancel?.() }, 'Batal')));
  }

  function select(id) { selected = id; renderList(); }
  const api = {
    close: (reason) => sheet.close(reason),
    addCandidate(c) { rows.push(c); renderList(); },
    removeCandidate(id) {
      const i = rows.findIndex((c) => c.id === id);
      if (i < 0) return;
      rows.splice(i, 1); similarity.delete(id);
      if (selected === id) selected = null;
      renderList();
    },
    select,                                           // marks the row only: the caller already knows
    setProgress(done, total) { status = { kind: 'loading', done, total }; renderStatus(); },
    setStatus(kind) { status = { kind }; renderStatus(); },
    setSimilarity(id, value) { similarity.set(id, value); renderList(); },
    setAvoidControls(visible, sizeIndex) { avoidState = { visible: !!visible, sizeIndex: sizeIndex ?? avoidState.sizeIndex }; renderAvoid(); }
  };

  rows.push(...candidates);
  const sheet = openSheet({ title: 'Pilih rute', content: body, onClose: (reason) => onClose?.(reason ?? null) });
  renderList(); renderStatus(); renderAvoid();
  return api;
}
