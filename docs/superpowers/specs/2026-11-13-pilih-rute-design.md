# Pilih rute: beberapa pilihan rute bebas tol untuk owner

Status: menunggu review Ariiq. Tanggal: 2026-11-13. Jalur: arsitektural.

## 1. Tujuan dan ukuran sukses

Sekarang app memberi **satu** rute. Owner room ingin melihat **beberapa pilihan (maks 4)**, memilih satu, dan semua rider
mengikutinya. **Jalur tol tidak boleh bisa dipilih sama sekali.** Panjang trip tidak menentu (dari dalam kota sampai antar provinsi),
jadi desainnya harus adaptif.

Berhasil kalau:
1. Owner membuka "Pilih rute" dan dalam hitungan detik melihat 2-4 kandidat yang beda jalur, semuanya bebas tol, digambar berwarna di peta.
2. Owner bisa menunjuk bagian rute yang ingin dihindari dan mendapat kandidat yang menghindari bagian itu.
3. "Pakai rute ini" membuat semua rider memakai jalur itu (lewat titik lewat yang sudah ada).
4. Tidak ada jalan yang membuat rute bertol terpilih, ditampilkan sebagai pilihan, atau tersimpan.
5. Rider biasa dan room tanpa owner yang memakai fitur ini tidak terpengaruh sama sekali.

## 2. Yang dikatakan Ariiq dan yang diasumsikan

**Dikatakan:** pilihan rute 3-4 buah; tol tidak bisa dipilih; owner yang menentukan bagian rute yang dihindari (bukan diblokir otomatis);
panjang trip tidak menentu; titik pilihan "hindari bagian ini" dengan cara A (tap satu titik di garis rute, pilih ukuran area);
ide TomTom, voting, perpustakaan rute, dan skor macet tetap diinginkan.

**Asumsi (koreksi kalau salah):** pemilihnya hanya yang boleh mengubah tujuan; sumber data harus gratis tanpa kartu; router utama tetap
ORS lewat Worker yang sudah jalan; titik lewat tetap maksimal 3.

## 3. Peta jalan bertahap

Tiap tahap punya spec, tes, dan paket update sendiri. Spec ini hanya merinci **Tahap 1**.

| Tahap | Isi | Bergantung pada | Skema Firebase baru |
|---|---|---|---|
| **1** | Pilih rute: kandidat dari ORS, "hindari bagian ini", penjaga tol | Worker ORS yang sudah ada | Tidak ada |
| 2 | TomTom sebagai sumber + skor macet | Tahap 1, key routing TomTom di Worker | Tidak ada |
| 3 | Voting: owner mengajukan kandidat, anggota memilih | Tahap 1 | Ya (kandidat dan suara per room) |
| 4 | Perpustakaan rute: simpan dan bagikan lewat link | Tahap 1 | Ya (rute tersimpan) |

Tahap 3 dan 4 tidak bergantung ke TomTom; urutannya boleh ditukar. Skor macet **menempel ke TomTom** karena datanya hanya ada dari sana.

## 4. Tahap 1: desain

### 4.1 Alur pemakaian
1. Owner membuka **Pilih rute** dari menu peta. Barisnya hanya muncul bila ada tujuan dan pengguna boleh mengubah tujuan.
2. Sheet bawah terbuka. Kandidat muncul **bertahap** (maks 4) sambil dicari ("2 dari 4"). Semua rute digambar di peta dengan warna berbeda.
3. Tiap baris: nomor berwarna (sama dengan garisnya), label ("Tercepat", "Terpendek", "Via <nama jalan>", "Hindari: <nama jalan>"; nama diambil dari langkah rute terdekat, tanpa geocoding tambahan), jarak, ETA,
   jumlah belokan, tombol **Pakai rute ini**, dan tautan **Cek di Google** (tautan "Buka di Maps" yang sudah ada, dengan titik lewat kandidat).
4. **Hindari bagian ini:** owner tap satu titik di garis rute; muncul lingkaran putus-putus di peta dan pilihan ukuran
   **Kecil (0,5 km) / Sedang (1,5 km) / Besar (4 km)**; lalu **Cari jalan lain**. Hasilnya ditambahkan ke daftar.
5. **Pakai rute ini** mengubah kandidat menjadi titik lewat (4.4) dan menyimpannya dengan `saveVia`; semua rider menghitung ulang.

### 4.2 Pembuatan kandidat
Modul murni `js/routeoptions.js`, tanpa DOM, sehingga bisa diuji tanpa browser. Strategi berjalan berurutan (prioritas sesuai urutan di bawah) dan berhenti saat ada 4 kandidat unik bebas tol
atau 8 request habis:

1. **Rute dasar:** router yang sedang dipakai (sudah menghindari tol bila bisa).
2. **Variasi tujuan:** `preference` = `shortest` lalu `recommended` (hanya bila provider mendukung).
3. **Titik samping otomatis:** pada 35%, 50%, dan 65% panjang rute dasar, ambil titik tegak lurus ke kiri dan ke kanan sejauh
   `jarak = clamp(12% panjang rute, 1,5 km, 25 km)`. Router mendekatkan titik ke jalan. Rute dihitung melewati titik itu.
4. **Permintaan owner:** rute dengan area terhindar (lingkaran 24 sisi, `avoid_polygons`). Bila provider tidak mendukung poligon,
   dipakai cadangan titik samping di sisi berlawanan dari area itu.

**Penyaring** (semua angka ada di `MAP_CONFIG.routing.options` agar bisa diubah):
- *Duplikat:* dua rute dianggap sama bila, dengan sampel tiap 200 m, **>= 80% sampel masing-masing berada dalam 100 m dari rute yang lain** (dihitung dua arah, diambil yang terkecil).
- *Terlalu aneh:* buang bila durasi > 1,6x kandidat tercepat atau jarak > 1,5x yang terpendek.
- *Tol:* lihat 4.5.

**Anggaran:** maksimal 8 request per pencarian, dijeda sesuai `minIntervalMs` provider, bisa dibatalkan (AbortSignal), hasil di-cache per
(asal dibulatkan, tujuan, titik lewat, strategi). Untuk **rute jauh** (> 150 km) strategi 2 dan satu sisi dari strategi 3 diprioritaskan
dan jarak samping dilebarkan; untuk **rute pendek** (< 30 km) titik samping lebih rapat (batas bawah 1,5 km).

### 4.3 Komponen
- `js/routeoptions.js` (baru, murni): `offsetPoint`, `samplePath`, `circlePolygon`, `routeSimilarity`, `isDuplicate`, `pickVia`, `searchOptions`.
- `js/routing.js`: `fetchRoute` menerima `preference`, `avoidPolygons`, `radiuses`; adapter ORS meneruskannya; adapter OSRM mengabaikannya.
  Provider mendapat `supports: { preference, avoidPolygons }` di config.
- `js/views/routeOptionsSheet.js` (baru): sheet dan kartu, mengikuti pola `nearbyFuelSheet.js`.
- `js/map.js`, `js/map3d.js`: `setCandidateRoutes(list, selected)` dan `setAvoidArea(circle|null)`.
- `js/views/touring.js` dan `mapMenu.js`: baris menu, mode tap "hindari bagian ini", pemanggilan `saveVia`.
- `server/ors-proxy/worker.js`: daftar putih diperluas: `preference` (3 nilai), `options.avoid_polygons` (satu Polygon, 4-40 titik,
  koordinat valid, luas dibatasi), `radiuses` (angka -1 sampai 5000), koordinat tetap 2-5. Selebihnya tetap ditolak.

### 4.4 Dari kandidat ke titik lewat (kesetiaan)
Titik lewat maksimal 3, jadi satu kandidat diwakili paling banyak 3 titik: dari geometri kandidat dipilih titik yang **paling jauh dari rute dasar**
(serakan minimal 5 km antar titik). Lalu rute akhir **dihitung ulang sekali** dengan titik itu dan dibandingkan dengan kandidat memakai
`routeSimilarity`. Angkanya tampil sebagai **kemiripan** di kartu ("Kemiripan 92%"). Di bawah 70% ada peringatan, tapi tetap boleh dipakai
selama bebas tol. (Menaikkan batas menjadi 5 titik membutuhkan perubahan rules dan Worker; ditunda ke evaluasi setelah dipakai di jalan.)

### 4.5 Penjaga tol (aturan keras)
1. Tiap kandidat dipindai (kelas jalan, ekstra tol ORS, nama "Tol"). Yang kena **dibuang sebelum tampil**.
2. Saat **Pakai rute ini**, rute akhir dihitung ulang dan dipindai lagi. Kena tol: **ditolak** dengan pesan jelas, tidak disimpan.
3. Titik yang jatuh di jalan tol membuat rute akhir gagal pindai, jadi ikut ditolak.
4. Tidak ada tombol, opsi, atau pintasan untuk melewati aturan ini.
5. Bila pencarian "hindari bagian ini" hanya menghasilkan rute bertol: pesan "tidak ada jalur lain bebas tol di sekitar situ".
6. Penjaga di sisi rider (rute dipudarkan, belokan dimatikan) tetap berjalan seperti sekarang. AI tidak terlibat.

### 4.6 Data dan izin
Tidak ada skema Firebase baru. Daftar kandidat hanya ada di perangkat owner. Menyimpan hasil memakai `saveVia` dan rules yang ada
(maksimal 3, `updatedBy` = pengguna). Izin sama dengan "Atur jalur": `canEditDestination()`. Koordinat yang dikirim ke ORS lewat Worker sama
jenisnya dengan routing sekarang.

### 4.7 Kegagalan
Router tidak menjawab atau kena batas (429): pesan dengan tombol coba lagi, hasil yang sudah ada tetap tampil. Provider menolak poligon
(ukuran atau fitur): ukuran diturunkan satu tingkat sekali; bila tetap gagal, pesan jelas. Tidak ada kandidat bebas tol: dikatakan apa adanya.
Sheet ditutup atau pencarian dibatalkan: semua request berhenti.

### 4.8 Tampilan (gaya)
Komponen di app yang sudah punya gaya, jadi mengikuti gaya itu (neobrutalist, pola baris seperti daftar SPBU terdekat). Prinsip yang dipakai:
huruf sedikit ukuran, rata kiri, tombol rata satu warna, tap target >= 44 px, tanpa ornamen. **Warna garis kandidat tidak merah** (merah dipakai
untuk tol). Diperiksa di 320, 360, dan 412 px lewat screenshot; inspektor otomatis skill desain tidak tersedia di lingkungan ini.

### 4.9 Pengujian
- **Node:** `routeoptions` (titik samping tegak lurus dan jaraknya, lingkaran jadi poligon tertutup dan luasnya, kemiripan dan duplikat, penyaring
  "terlalu aneh", penolakan tol, anggaran dan pembatalan, pemilihan titik lewat <= 3 dan kemiripannya, perilaku rute jauh/pendek),
  adapter ORS (`preference`, `avoid_polygons`, `radiuses`), dan whitelist Worker.
- **Browser** (layar touring asli, router palsu): menu hanya untuk yang boleh; kartu muncul bertahap berwarna beda; memilih menebalkan garis;
  "Pakai" menyimpan titik lewat dan rute dihitung ulang; kandidat bertol tidak pernah muncul dan tidak bisa dipakai; alur "hindari bagian ini";
  keadaan kosong dan error; tata letak 320 px.

### 4.10 Risiko dan yang belum diverifikasi
- Batas luas/ukuran `avoid_polygons` di API publik ORS belum terverifikasi; ukuran area dibatasi dan ada penanganan error.
- ORS, Worker, dan perilaku di HP asli belum diuji langsung (sandbox tanpa akses); semua tes memakai router palsu.
- Kualitas pilihan (apakah 3-4 kandidat itu benar-benar berguna) baru terlihat di jalan.

## 5. Garis besar Tahap 2-4 (tiap tahap punya spec sendiri)
- **Tahap 2 (TomTom + macet):** `maxAlternatives` (0-5) sebagai sumber kandidat, `sectionType` toll untuk memindai tiap alternatif, ETA dengan macet dan skor macet
  di kartu. Key routing di Worker (terpisah dari key tile). Hindari tol saja untuk rute jauh (menghindari motorway pada rute ~500 km+ bisa timeout).
  Syarat TomTom soal tampil di peta OSM dicek lebih dulu.
- **Tahap 3 (voting):** `rooms/{id}/routeOptions` (kandidat berupa titik lewat + ringkasan) dan `.../votes/{uid}`; rules: hanya owner menulis kandidat,
  tiap anggota menulis suaranya sendiri.
- **Tahap 4 (perpustakaan):** rute tersimpan (tujuan + titik lewat + nama) per pengguna, dibagikan lewat link; tidak menyimpan data rute dari penyedia lain.

## 6. Di luar cakupan Tahap 1
TomTom, skor macet, voting, perpustakaan rute, ringkasan AI, impor dari link Google Maps, ekspor GPX.
