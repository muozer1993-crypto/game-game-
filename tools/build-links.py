#!/usr/bin/env python3
"""data/kelime-baglari.bin: Kelimeden Kelimeye'nin kelimeleri ve hangi kelimeden hangisine geçilebildiği.

Kullanım: python3 tools/build-links.py KAYNAK_KLASÖR ipuclari.txt data/kelime-baglari.bin

KAYNAK_KLASÖR: kelimeler-tr2.json, vektorler-tr2.json, yaricap-tr2.json, kavram-tr.json, kavram-vektorler-tr.json
(300 boyutlu kelime vektörleri; kaynakları data/LICENSES.md'de, büyük oldukları için depoda durmaz).
İki kelime, iki kaynaktan birinde karşılıklı olarak birbirinin en yakın 200 kelimesi arasındaysa bağlıdır.
ipuclari.txt ("cam: kum şeffaf …") elle yazılmış çağrışımlardır; listede olan her çift ayrıca bağlanır.

Biçim: uint32 (küçük uçlu) kelime metninin bayt uzunluğu; kelimeler (UTF-8, satır satır); sonra her kelime
için kendinden sonraki bağlı kelimeler: fark değerleri LEB128 ile, 1'den başlar, 0 kelimenin listesini bitirir.
"""
import base64
import json
import struct
import sys

import numpy as np

SRC, HINTS, OUT = sys.argv[1:4]
DIM, NEAR, EPS = 300, '200', 1e-6


def load(name):
    with open(f'{SRC}/{name}', encoding='utf8') as f:
        return json.load(f)


def vectors(name):
    v = np.frombuffer(b''.join(base64.b64decode(p) for p in load(name)), dtype=np.int8).reshape(-1, DIM).astype(np.float32)
    return v / np.linalg.norm(v, axis=1, keepdims=True)


def mutual(v, radius):
    r = np.array(radius, dtype=np.float32)
    m = np.zeros((len(v), len(v)), bool)
    for i in range(0, len(v), 2000):
        s = v[i:i + 2000] @ v.T
        m[i:i + 2000] = (s >= r[i:i + 2000, None] - EPS) & (s >= r[None, :] - EPS)
    return m


words = load('kelimeler-tr2.json')
concept = load('kavram-tr.json')
at = np.array(concept['kelimeler'])
links = mutual(vectors('vektorler-tr2.json'), load('yaricap-tr2.json')[NEAR])
links[np.ix_(at, at)] |= mutual(vectors('kavram-vektorler-tr.json'), concept['yaricap'][NEAR])
index = {w: i for i, w in enumerate(words)}
added = 0
with open(HINTS, encoding='utf8') as f:
    for line in f:
        if ':' not in line:
            continue
        head, tail = line.strip().split(':')
        for w in tail.split():
            w = w.replace('I', 'ı').replace('İ', 'i').lower()
            if head in index and w in index and w != head and not links[index[head], index[w]]:
                links[index[head], index[w]] = links[index[w], index[head]] = True
                added += 1
np.fill_diagonal(links, False)
assert (links == links.T).all()
out = bytearray()
for a in range(len(words)):
    last = a
    for b in np.nonzero(links[a, a + 1:])[0] + a + 1:
        d = int(b) - last
        last = int(b)
        while d >= 128:
            out.append(128 | (d & 127))
            d >>= 7
        out.append(d)
    out.append(0)
text = '\n'.join(words).encode('utf8')
with open(OUT, 'wb') as f:
    f.write(struct.pack('<I', len(text)) + text + bytes(out))
print(len(words), 'kelime,', int(links.sum()) // 2, 'bağ,', added, 'elle eklendi')
