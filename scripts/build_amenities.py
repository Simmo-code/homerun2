import collections, json, math, pathlib, sys, datetime
import osmium

out = pathlib.Path('public/amenities')
out.mkdir(parents=True, exist_ok=True)
tiles = collections.defaultdict(list)
food = {'pub','bar','cafe','restaurant','fast_food'}
facilities = {'toilets','drinking_water','atm','pharmacy','internet_cafe'}
shops = {'convenience','supermarket','general','bakery','chemist'}
stay = {'hotel','guest_house','hostel','motel'}

def add(obj, lat, lon, prefix):
    t = obj.tags
    a, s, u = t.get('amenity',''), t.get('shop',''), t.get('tourism','')
    if a in food: category, kind = 'food', a
    elif a in facilities: category, kind = 'facilities', a
    elif s in shops: category, kind = 'shops', s
    elif u in stay: category, kind = 'stay', u
    else: return
    if not (49 <= lat <= 61 and -9 <= lon <= 3): return
    row = [prefix+str(obj.id), round(lat,5), round(lon,5), t.get('name') or t.get('brand') or kind.replace('_',' '),category,kind,t.get('opening_hours','')]
    tiles[f'{math.floor(lat*4)}_{math.floor(lon*4)}'].append(row)

class Handler(osmium.SimpleHandler):
    def node(self, n):
        if n.location.valid(): add(n,n.location.lat,n.location.lon,'n')
    def way(self,w):
        if not (w.tags.get('amenity') in food|facilities or w.tags.get('shop') in shops or w.tags.get('tourism') in stay): return
        coords = [(n.lat,n.lon) for n in w.nodes if n.location.valid()]
        if coords:
            add(w,sum(x[0] for x in coords)/len(coords),sum(x[1] for x in coords)/len(coords),'w')

Handler().apply_file(sys.argv[1],locations=True,idx='flex_mem')
count=sum(map(len,tiles.values()))
assert count>10000, 'Incomplete GB amenities extract'
for key,rows in tiles.items():
    (out/(key+'.json')).write_text(json.dumps(rows,separators=(',',':')),encoding='utf-8')
(out/'index.json').write_text(json.dumps({'tiles':list(tiles),'generated':datetime.date.today().isoformat()}),encoding='utf-8')
(out/'NOTICE.txt').write_text('OpenStreetMap data © OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright\nExtract: https://download.geofabrik.de/europe/great-britain.html\n')
local=collections.Counter(r[4] for rows in tiles.values() for r in rows if math.hypot((r[1]-56.502)*111000,(r[2]+2.71)*61000)<3000)
print('Amenities records:',count,'Carnoustie within 3km:',dict(local))
assert local['food'] and local['shops'], 'Carnoustie local amenities missing'
