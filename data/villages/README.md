# Village data for the checkout picker (feat/checkout-village-dropdown)

## Source

- Dataset: **montasim/bangladesh-location-registry** ("address-bd-data"),
  release **data-2026.08.04** (snapshot 2026-08-04, BBS Population &
  Housing Census 2022 based).
- Release assets used: `address-bd-data-2026.08.04-json.tar.zst`
  (sha256 `9b76179403d735231604aa460031b29b1a60123112f6ea5b27996269c1cd604c`,
  from the release manifest).
- Counts in that release: 8 divisions, 64 zillas, 495 upazilas,
  105 metropolitan thanas, 4,762 canonical unions, **90,049 villages**.
- It is an **independent derived dataset, NOT an official Government
  of Bangladesh publication**. Village names are English only in
  this release (no Bangla names shipped).

## What is committed here

One compact JSON per division (`barishal.json`, `chattogram.json`,
`dhaka.json`, `khulna.json`, `mymensingh.json`, `rajshahi.json`,
`rangpur.json`, `sylhet.json`) — **4.6 MB total**, not the ~48.5 MiB
unpacked npm package. Each row is a compact array:

```
[villageName, unionName, upazilaName, districtName]
```

`district-division.json` maps each of the 64 districts to its
division (so the server knows which shard to load for a district).
`coverage.json` is the build-time audit trail: how many of our
checkout areas matched, which did not, and the alias list.

## Coverage (build of 2026-11-29)

- **482 of 511** checkout areas (lib/bd-districts.js) matched an
  upazila and have villages: **88,284 villages** reachable from
  the picker.
- **29 areas unmatched** — free-text typing stays available there:
  - 26 city thanas with no villages at all (the dataset has zero
    villages under metropolitan thanas — all 90,049 sit under
    upazilas): Dhaka's 16 thanas (Dhanmondi, Gulshan, Banani,
    Mirpur, Uttara, Mohammadpur, Motijheel, Tejgaon, Wari,
    Jatrabari, Badda, Khilgaon, Lalbagh, Ramna, Pallabi,
    Bashundhara), Chattogram's 6 (Agrabad, Halishahar, Kotwali,
    Pahartali, Chandgaon, Bakalia), Khulna's 3 (Khulna Sadar,
    Sonadanga, Khalishpur), Gazipur's Tongi.
  - Rajshahi Sadar (city corporation, no upazila), Char Rajibpur
    (Kurigram — no such upazila in the dataset), Zanjira
    (Shariatpur — duplicate/old name of Jajira, which IS matched).
- **1,765 villages under 13 upazilas with no matching checkout
  area** (newer upazilas not in our area list, e.g. Dohar, Karnaphuli,
  Eidgaon, Lalmai, Sadar Dakkhin, Shayestaganj, Guimara, Dasar,
  Tarakanda, Naldanga, Madhyanagar, Shantiganj) stay in the files
  under their dataset names; they are unreachable from the picker
  until those areas are added to lib/bd-districts.js (out of scope
  for this batch — the area list is not changed here).
- **52 spelling aliases applied at build time** (dataset upazila
  name → our area name), e.g. Morelganj → Morrelganj,
  Sharankhola → Sarankhola, Dupchachia → Dupchanchia,
  Adarsha Sadar → Cumilla Sadar, Indurkani → Zianagar (rename),
  Netrakona → Netrokona (district spelling). Full list in
  `coverage.json` (`aliasesApplied`) and in
  `scripts/build-village-data.py` (`UPAZILA_ALIASES`).

## How the server uses it

`lib/villages.js` loads ONE division file lazily (first
`/api/villages` call for a district in that division) and caches
the parsed index in memory; the checkout page itself loads no
village data. Lookup is an exact match on (district, area) —
all fuzzy/alias work happened at build time. A missing file or
an unmatched area answers `matchedArea: false` and the customer
types their village as free text.

## Regenerating (when a newer release appears)

```sh
# 1. Download + extract the json tarball (needs python3 + zstandard):
curl -sL -o /tmp/bd-data.tar.zst \
  https://github.com/montasim/bangladesh-location-registry/releases/download/data-YYYY.MM.DD/address-bd-data-YYYY.MM.DD-json.tar.zst
python3 -c "
import zstandard, tarfile
d = zstandard.ZstdDecompressor().stream_reader(open('/tmp/bd-data.tar.zst','rb')).read()
open('/tmp/bd-data.tar','wb').write(d)"
mkdir -p /tmp/bd-entities && tar xf /tmp/bd-data.tar -C /tmp/bd-entities json/entities
# 2. Regenerate the seed files + coverage (from the repo root):
python3 scripts/build-village-data.py \
  --entities /tmp/bd-entities/json/entities \
  --out data/villages \
  --bd-districts lib/bd-districts.js
# 3. Update the snapshot date in lib/villages.js (SNAPSHOT), this
#    README, and scripts/test-village-dropdown.js, then re-run the
#    full test suite and update the coverage numbers in the PR body.
```
