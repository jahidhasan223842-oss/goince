#!/usr/bin/env python3
"""Regenerate goince village seed data from the montasim/bangladesh-location-registry
release (data-2026.08.04). Usage:
  1. Download + extract the json tarball into ./json/entities/ (see data/villages/README.md).
  2. python3 scripts/build-village-data.py --entities ./json/entities --out data/villages
Writes one compact JSON per division + coverage.json + district-division.json.
Upazila/district names are canonicalised to OUR checkout names (lib/bd-districts.js)
where an exact or alias match exists; villages under upazilas with no matching area
keep their dataset names (unreachable from the picker, documented in coverage.json).
"""
import json, re, os, sys, argparse

# (district, dataset upazila name) -> our area name. Spelling / transliteration
# variants between the BBS-based dataset and our checkout area list, plus
# renames (Zianagar -> Indurkani) and Sadar renames (Cumilla Sadar -> Adarsha Sadar).
UPAZILA_ALIASES = {
 ('Bagerhat','Morelganj'): 'Morrelganj', ('Bagerhat','Sharankhola'): 'Sarankhola',
 ('Bandarban','Naikkhongchhari'): 'Naikhongchhari',
 ('Barishal','Barishal Sadar (Kotwali)'): 'Barishal Sadar',
 ('Barishal','Hijla'): 'Hizla', ('Barishal','Ujirpur'): 'Wazirpur',
 ('Bhola','Borhanuddin'): 'Burhanuddin', ('Bhola','Charfasson'): 'Char Fasson',
 ('Bhola','Monpura'): 'Manpura', ('Bogura','Dupchachia'): 'Dupchanchia',
 ('Brahmanbaria','Banchharampur'): 'Bancharampur',
 ('Chandpur','Matlab Dakkhin'): 'Matlab South',
 ("Cox's Bazar",'Coxs Bazar Sadar'): "Cox's Bazar Sadar",
 ('Cumilla','Adarsha Sadar'): 'Cumilla Sadar', ('Cumilla','Manoharganj'): 'Monoharganj',
 ('Dinajpur','Birol'): 'Biral', ('Dinajpur','Nababganj'): 'Nawabganj',
 ('Faridpur','Char Bhadrasan'): 'Charbhadrasan', ('Feni','Parashuram'): 'Parshuram',
 ('Jashore','Bagharpara'): 'Bagherpara',
 ('Jhalokati','Jhalokathi Sadar'): 'Jhalokati Sadar',
 ('Jhalokati','Kanthalia'): 'Kathalia', ('Jhalokati','Nalchhity'): 'Nalchity',
 ('Jhenaidah','Harinakundu'): 'Harinakunda',
 ('Khagrachhari','Lakkhichhari'): 'Laxmichhari', ('Khulna','Rupsa'): 'Rupsha',
 ('Kishoreganj','Mithamain'): 'Mithamoin', ('Manikganj','Shibalay'): 'Shibalaya',
 ('Moulvibazar','Baralekha'): 'Barlekha', ('Munshiganj','Louhajang'): 'Lohajang',
 ('Mymensingh','Fulpur'): 'Phulpur', ('Mymensingh','Gafargaon'): 'Gaffargaon',
 ('Mymensingh','Gouripur'): 'Gauripur', ('Naogaon','Mahadebpur'): 'Mohadevpur',
 ('Narsingdi','Manohardi'): 'Monohardi',
 ('Netrakona','Netrakona Sadar'): 'Netrokona Sadar',
 ('Noakhali','Senbag'): 'Senbagh', ('Panchagarh','Atowari'): 'Atwari',
 ('Panchagarh','Tentulia'): 'Tetulia',
 ('Pirojpur','Nesarabad (Swarupkathi)'): 'Nesarabad',
 ('Pirojpur','Indurkani'): 'Zianagar',
 ('Rangamati','Baghaichhari'): 'Bagaichhari', ('Rangamati','Jurachhari'): 'Juraichhari',
 ('Satkhira','Ashashuni'): 'Assasuni', ('Shariatpur','Zajira'): 'Jajira',
 ('Sirajganj','Chouhali'): 'Chauhali', ('Sirajganj','Rayganj'): 'Raiganj',
 ('Sirajganj','Ullapara'): 'Ullahpara', ('Sunamganj','Dharmapasha'): 'Dharampasha',
 ('Sylhet','Dakkhin Surma'): 'Dakshin Surma', ('Sylhet','Jaintapur'): 'Jaintiapur',
 ('Sylhet','Osmaninagar'): 'Osmani Nagar', ('Tangail','Bhuanpur'): 'Bhuapur',
 ('Thakurgaon','Ranishankail'): 'Ranisankail',
}
DISTRICT_ALIASES = {'Netrakona': 'Netrokona'}  # dataset spelling -> our checkout spelling
NAME_ALIASES = {  # full-name spelling aliases (Barisal/Barishal etc.), applied after norm
 'barisal':'barishal','chittagong':'chattogram','bogra':'bogura','comilla':'cumilla',
 'jessore':'jashore','matlab uttar':'matlab north','matlab dakshin':'matlab south',
 'netrakona':'netrokona',
}
def norm(s):
    s = (s or '').lower().strip().replace('\u2019', "'")
    s = re.sub(r'\([^)]*\)', '', s)          # strip "(Kotwali)" / "(Swarupkathi)"
    s = re.sub(r"[^a-z0-9 ]+", ' ', s)       # strip apostrophes, hyphens, dots
    s = re.sub(r'\s+', ' ', s).strip()
    return NAME_ALIASES.get(s, s)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--entities', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--bd-districts', required=True)
    args = ap.parse_args()
    import subprocess
    bd_path = os.path.abspath(args.bd_districts)
    out = subprocess.run(['node','-e',
      f"const {{DISTRICTS,AREAS}}=require('{bd_path}'); console.log(JSON.stringify({{DISTRICTS,AREAS}}))"],
      capture_output=True, text=True, check=True)
    ours = json.loads(out.stdout); AREAS = ours['AREAS']
    def recs(f): return json.load(open(os.path.join(args.entities, f + '.json')))['records']
    divs={d['key']:d['name']['en'] for d in recs('divisions')}
    zils={z['key']:z['name']['en'] for z in recs('zillas')}
    upas={u['key']:u for u in recs('upazilas')}
    unis={u['key']:u['name']['en'] for u in recs('unions')}
    vil=recs('villages')
    lookup = {}
    for d, areas in AREAS.items():
        for a in areas: lookup[(norm(d), norm(a))] = (d, a)
    per_division, district_division, matched = {}, {}, {}
    unmatched_upazilas, alias_used = set(), set()
    for v in vil:
        rel = v['relations']
        div = divs[rel['divisionKey']]
        dist = DISTRICT_ALIASES.get(zils[rel['zillaKey']], zils[rel['zillaKey']])
        upa_name = upas[rel['administrativeArea']['key']]['name']['en']
        uni_name = unis.get(rel['localArea']['key'], '')
        name = v['name']['en']
        district_division[dist] = div
        canon = lookup.get((norm(dist), norm(upa_name)))
        if not canon:
            alias = UPAZILA_ALIASES.get((zils[rel['zillaKey']], upa_name))
            if alias:
                canon = (dist, alias); alias_used.add((zils[rel['zillaKey']], upa_name, alias))
        if canon:
            matched[canon] = matched.get(canon, 0) + 1
            upa_out, dist_out = canon[1], canon[0]
        else:
            unmatched_upazilas.add((dist, upa_name)); upa_out, dist_out = upa_name, dist
        per_division.setdefault(div, []).append([name, uni_name, upa_out, dist_out])
    total_areas = sum(len(v) for v in AREAS.values())
    unmatched_areas = [(d,a) for d,areas in AREAS.items() for a in areas if (d,a) not in matched]
    os.makedirs(args.out, exist_ok=True)
    total_bytes = 0
    for div, rows in sorted(per_division.items()):
        rows.sort()
        slug = re.sub(r'[^a-z0-9]+','-', div.lower()).strip('-')
        p = os.path.join(args.out, slug + '.json')
        with open(p,'w') as f:
            json.dump({'division':div,'source':'montasim/bangladesh-location-registry',
              'snapshot':'2026.08.04','count':len(rows),'villages':rows},
              f, ensure_ascii=False, separators=(',',':'))
        total_bytes += os.path.getsize(p)
    coverage = {'generatedFrom':'montasim/bangladesh-location-registry data-2026.08.04',
      'totalVillages':len(vil),'totalAreas':total_areas,
      'matchedAreas':len(matched),'unmatchedAreas':[list(x) for x in unmatched_areas],
      'villagesUnderMatchedAreas':sum(matched.values()),
      'villagesUnderUnmatchedUpazilas':len(vil)-sum(matched.values()),
      'upazilasWithNoMatchingArea':[list(x) for x in sorted(unmatched_upazilas)],
      'aliasesApplied':[list(x) for x in sorted(alias_used)],
      'matchedAreaCounts':{f'{d} / {a}':c for (d,a),c in sorted(matched.items())}}
    json.dump(coverage, open(os.path.join(args.out,'coverage.json'),'w'), ensure_ascii=False, indent=1)
    json.dump(district_division, open(os.path.join(args.out,'district-division.json'),'w'), ensure_ascii=False, indent=1, sort_keys=True)
    print(f"villages={len(vil)} areas={total_areas} matched={len(matched)} unmatchedAreas={len(unmatched_areas)} seedBytes={total_bytes} aliases={len(alias_used)}")

if __name__ == '__main__': main()
