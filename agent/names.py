"""Nombres de autos y pistas como los muestra Assetto Corsa, no la carpeta.

Salen de content/cars/ID/ui/ui_car.json y content/tracks/ID/ui[/VARIANTE]/ui_track.json.
El servidor dedicado casi nunca trae la carpeta ui: se busca primero en el juego.
"""
import json
import os
from pathlib import Path
import re

STEAM = r'C:\Program Files (x86)\Steam\steamapps\common\assettocorsa'


def sources(root):
    """Carpetas content donde buscar, sin repetir."""
    game = os.getenv('AC_GAME_DIR', '').strip()
    found = []
    for folder in (Path(game) if game else None, root.parent, Path(STEAM), root):
        if folder and (folder/'content').is_dir() and folder/'content' not in found:
            found.append(folder/'content')
    return found


def read_name(path):
    """El campo name. Muchos mods traen JSON con saltos de línea, comas de más o ANSI."""
    try:
        if path.stat().st_size > 1024**2:
            return ''
        raw = path.read_bytes()
    except OSError:
        return ''
    if raw[:2] in (b'\xff\xfe', b'\xfe\xff'):
        text = raw.decode('utf-16', errors='replace')
    else:
        try:
            text = raw.decode('utf-8-sig')
        except UnicodeDecodeError:
            text = raw.decode('cp1252', errors='replace')
    name = None
    try:
        data = json.loads(text, strict=False)
        name = data.get('name') if isinstance(data, dict) else None
    except ValueError:
        match = re.search(r'"name"\s*:\s*("(?:[^"\\]|\\.)*")', text)
        if match:
            try:
                name = json.loads(match[1], strict=False)
            except ValueError:
                name = match[1][1:-1]
    return ' '.join(name.split())[:80] if isinstance(name, str) else ''


def first(folders, *parts):
    for folder in folders:
        name = read_name(folder.joinpath(*parts))
        if name:
            return name
    return ''


def safe(value):
    return bool(re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_ .()-]*', value))


def track_name(folders, value):
    # Content Manager puede guardar csp/2144/../monza: la pista es lo último.
    track, _, layout = value.split('../')[-1].partition('/')
    if not safe(track) or (layout and not safe(layout)):
        return ''
    base = ('tracks', track, 'ui')
    if not layout:
        return first(folders, *base, 'ui_track.json')
    name = first(folders, *base, layout, 'ui_track.json')
    if name:
        return name
    name = first(folders, *base, 'ui_track.json')
    return f"{name} - {layout.replace('_', ' ')}" if name else ''


def collect(root, cars, tracks):
    """Solo los que se encontraron. El panel arregla el nombre de carpeta de los demás."""
    folders = sources(root)
    names = dict(cars={}, tracks={})
    for car in cars:
        name = first(folders, 'cars', car, 'ui', 'ui_car.json') if safe(car) else ''
        if name:
            names['cars'][car] = name
    for track in tracks:
        name = track_name(folders, track)
        if name:
            names['tracks'][track] = name
    return names
