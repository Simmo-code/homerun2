import csv, json, math, pathlib, sys, collections
from pyproj import Transformer
transformer = Transformer.from_crs('EPSG:27700', 'EPSG:4326', always_xy=True)
converted = 0
out = pathlib.Path("public/naptan")
out.mkdir(parents=True, exist_ok=True)
tiles = collections.defaultdict(list)
rail = []
local_counts = collections.Counter()
local_bus = []
with open(sys.argv[1], encoding="utf-8-sig", newline="") as f:
    reader = csv.DictReader(f)
    assert {"Latitude","Longitude","StopType","ATCOCode","CommonName","Status"} <= set(reader.fieldnames or [])
    for row in reader:
        if row['ATCOCode'] in ('6490IM222','6490IM1125','6490IM3011','6490IM575','6490IM509'):
            print('TARGET STOP', {k:row.get(k) for k in ('ATCOCode','CommonName','Latitude','Longitude','Easting','Northing','StopType','Status')})
        try:
            la, lo = float(row["Latitude"]), float(row["Longitude"])
            if abs(la-56.502)<0.08 and abs(lo+2.71)<0.15:
                local_counts[(row["StopType"],row["Status"])] += 1
                if row["StopType"] == "BCT": local_bus.append((row["CommonName"],la,lo,row["Status"]))
        except (ValueError, TypeError): pass
        if row["Status"].lower() != "active": continue
        kind = row["StopType"]
        if kind not in ("BCT","BCS","BST","RLY","RSE"): continue
        try:
            lat, lon = float(row["Latitude"]), float(row["Longitude"])
        except (ValueError, TypeError):
            try:
                lon, lat = transformer.transform(float(row["Easting"]), float(row["Northing"]), errcheck=True)
                converted += 1
            except (ValueError, TypeError, KeyError, RuntimeError): continue
        if not (49 <= lat <= 61 and -9 <= lon <= 3): continue
        item = [row["ATCOCode"],round(lat,5),round(lon,5),row["CommonName"],kind,row.get("Indicator","")]
        if kind in ("RLY","RSE"): rail.append(item)
        else: tiles[f"{math.floor(lat*4)}_{math.floor(lon*4)}"].append(item)
assert len(rail)>1000 and sum(map(len,tiles.values()))>100000, "Unexpectedly incomplete NaPTAN data"
for key, rows in tiles.items():
    (out/(key+".json")).write_text(json.dumps(rows,separators=(",",":")),encoding="utf-8")
(out/"rail.json").write_text(json.dumps(rail,separators=(",",":")),encoding="utf-8")
(out/"index.json").write_text(json.dumps(list(tiles)),encoding="utf-8")
(out/"NOTICE.txt").write_text("Contains public sector information licensed under the Open Government Licence v3.0. Source: Department for Transport NaPTAN. https://naptan.dft.gov.uk/\n")
print(len(rail), "rail access points;", sum(map(len,tiles.values())), "bus access points")

print('Carnoustie raw stop types/status:', dict(local_counts))
print('Carnoustie tile counts:', {k:len(tiles.get(k,[])) for k in ['225_-12','225_-11','226_-12','226_-11']})

print('Local raw bus records:', local_bus)

print('Converted missing latitude/longitude from British National Grid:', converted)
