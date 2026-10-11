# Builds static/wardrobe.json: every avatar item the game itself can put on (its AvatarItemWardrobeRuntimeConfig,
# in RecRoom_Data/resources.assets), as { desc: name }. The store catalogs miss items nothing ever sold, like the
# Bishop set; build-catalog.mjs adds these so the devlocker and the panel have them too.
# Usage: python tools/build-wardrobe.py <game folder>   (needs UnityPy)
import base64, json, os, re, sys, uuid
import UnityPy

GUID = rb'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

def wardrobe_bytes(game):
    env = UnityPy.load(os.path.join(game, 'RecRoom_Data', 'resources.assets'))
    for o in env.objects:
        if o.type.name != 'MonoBehaviour':
            continue
        raw = o.get_raw_data()
        if b'AvatarItemWardrobeRuntimeConfig' in raw[:200]:
            return raw
    sys.exit('AvatarItemWardrobeRuntimeConfig not found')

def as_guid(part):
    """An item id in either form the game uses: a GUID, or 22 characters of URL-safe base64."""
    if re.fullmatch(GUID.decode(), part):
        return part
    try:
        return str(uuid.UUID(bytes_le=base64.urlsafe_b64decode(part + '==')))
    except Exception:
        return None

def pretty(prefab):
    words = re.sub(r'(?<=[a-z0-9])(?=[A-Z])', ' ', prefab.replace('_', ' '))
    return re.sub(r'\s+', ' ', words).strip()

raw = wardrobe_bytes(sys.argv[1])
# the item records: id, then its prefab's name in brackets
names = {}
for m in re.finditer(rb'\$\x00\x00\x00(' + GUID + rb')(.)\x00\x00\x00\((.+?)\)', raw, re.S):
    if len(m.group(3)) + 2 == m.group(2)[0]:
        names.setdefault(m.group(1).decode(), m.group(3).decode('utf-8', 'replace'))
# every outfit description (item, material, ...) the wardrobe resolves to an asset
descs = {m.group(1).decode() for m in re.finditer(rb'([\x21-\x7e]{6,200})\x00{0,3}\x01\x00\x00\x00 \x00\x00\x00[0-9a-f]{32}', raw)}
out = {}
for desc in sorted(descs):
    base = as_guid(desc.split(',')[0])
    if base in names:
        out[desc] = pretty(names[base])
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
with open(os.path.join(root, 'static', 'wardrobe.json'), 'w', encoding='utf-8') as f:
    json.dump(out, f, indent='\t', ensure_ascii=False)
print(f'{len(out)} outfit descriptions, {len(names)} items')
