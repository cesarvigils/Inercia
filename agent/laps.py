"""Vueltas limpias de los servidores, para RESULTADOS del sitio.

El plugin UDP de acServer avisa cada vuelta con su tiempo y sus cortes. Se guarda
solo la mejor de cada piloto por mes, circuito y auto, en lapTimes/{id}:
    { month: '2027-01', track, car, name, ms, at }
El sitio muestra las del reto del mes (lapChallenges/{mes}, se elige en RIGS del panel).
"""
import hashlib
import re
import time
import unicodedata

MIN_MS, MAX_MS = 20_000, 20 * 60_000
NOBODY = {'', 'piloto', 'player', 'driver', 'jugador'}  # nombres de fábrica: nadie los eligió


def normalize(name):
    """Igual que normalizeDriverName del sitio (lib/driver-name.js)."""
    name = re.sub(r'(\s*\([a-z]\))+\s*$', '', name, flags=re.I)
    name = ''.join(c for c in unicodedata.normalize('NFD', name) if not unicodedata.combining(c))
    return ' '.join(name.split()).lower()


def month_of(seconds):
    """En Honduras, UTC-6 todo el año."""
    return time.strftime('%Y-%m', time.gmtime(seconds - 6*3600))


def valid(lap):
    return MIN_MS <= lap['ms'] <= MAX_MS and lap['cuts'] == 0 and normalize(lap['name']) not in NOBODY


def record(lap, track):
    # Un servidor que pide CSP dice "csp/2144/../monza".
    return dict(month=month_of(lap['at']), track=track.split('/../')[-1], car=lap['model'],
                name=' '.join(lap['name'].split()), ms=lap['ms'])


def key_of(entry):
    text = '|'.join((entry['month'], entry['track'], entry['car'], normalize(entry['name'])))
    return hashlib.sha256(text.encode()).hexdigest()[:32]


def save(db, laps, stamp):
    """Saca de la lista las que ya quedaron guardadas: si se corta internet, siguen ahí."""
    while laps:
        entry = laps[0]
        ref = db.document('lapTimes/' + key_of(entry))
        best = ref.get(timeout=15).to_dict()
        if not best or entry['ms'] < best['ms']:
            ref.set(dict(entry, at=stamp), timeout=15)
        laps.pop(0)
