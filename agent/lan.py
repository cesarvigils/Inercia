"""Local Assetto Corsa supervisor. All paths are relative to the dedicated server."""
import configparser
import json
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import tempfile
import time
import zipfile
import laps
import names
import presets
from race import RaceControl, lan_addresses


def require(condition, message):
    if not condition:
        raise ValueError(message)


def safe_name(value):
    require(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_ .()-]{0,119}', value)
            and not value.endswith((' ', '.')) and not getattr(os.path, 'isreserved', lambda _: False)(value),
            'Nombre de archivo inválido')
    return value


def install(root, filename):
    """Accept new content only. Validate the whole archive before publishing."""
    source = root / 'inbox' / safe_name(filename)
    require(source.suffix.lower() == '.zip', 'Seleccioná un ZIP')
    allowed = {'acd','kn5','ini','lut','rto','dds','png','jpg','jpeg','json','bank',
               'txt','ksanim','ai','wav','tga','ksanim','bin','csv','bmp','vao-patch'}
    with zipfile.ZipFile(source) as archive, tempfile.TemporaryDirectory(dir=root) as temp:
        files = archive.infolist()
        require(len(files) <= 20000 and sum(f.file_size for f in files) <= 4*1024**3,
                'ZIP demasiado grande')
        base = None
        for f in files:
            if f.is_dir():
                continue
            parts = f.filename.split('/')
            if parts[0] == 'content':
                parts = parts[1:]
            require(len(parts) >= 3 and parts[0] in ('cars','tracks'), 'Se espera content/cars o content/tracks')
            for part in parts:
                safe_name(part)
            require(parts[-1].split('.')[-1].lower() in allowed, 'Tipo de archivo no admitido')
            base = base or parts[:2]
            require(re.fullmatch('[a-zA-Z0-9_-]+', parts[1]), 'ID de contenido inválido')
            require(base == parts[:2], 'Un auto o circuito por ZIP')
            target = Path(temp).joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(f) as src, target.open('xb') as dst:
                shutil.copyfileobj(src, dst)
        require(base, 'ZIP vacío')
        dest = (root / 'content').joinpath(*base)
        require(not dest.exists(), 'Ya existe este contenido')
        dest.parent.mkdir(parents=True, exist_ok=True)
        Path(temp).joinpath(*base).rename(dest)


def folders(folder):
    return sorted(p.name for p in folder.glob('*') if p.is_dir() and re.fullmatch('[a-zA-Z0-9_-]+', p.name))


def catalog(root):
    content = root / 'content'
    cars = {}
    for car in folders(content / 'cars'):
        skins = folders(content / 'cars' / car / 'skins') or folders(root.parent / 'content' / 'cars' / car / 'skins')
        setups = sorted(p.name for p in (root / 'setups').glob(car + '__*.ini'))
        cars[car] = dict(skins=skins, setups=setups)
    tracks = []
    for track in folders(content / 'tracks'):
        layouts = [x for x in folders(content / 'tracks' / track)
                   if (content / 'tracks' / track / x / 'data').is_dir()]
        if not layouts or (content / 'tracks' / track / 'data').is_dir():
            tracks.append(track)
        tracks.extend(track + '/' + x for x in layouts)
    return dict(cars=cars, tracks=tracks, packages=sorted(p.name for p in (root/'inbox').glob('*.zip')))


def validate(p, library):
    require(re.fullmatch('[a-f0-9-]{36}', p['id']), 'ID inválido')
    require(re.fullmatch(r'[\w .()-]{1,55}', p['name']) and p['name'].strip(), 'Nombre inválido')
    require(p['track'] in library['tracks'], 'Circuito no instalado')
    for key, lo, hi in [('port',1024,65535), ('http',1024,65535), ('practice',1,180),
                        ('qualify',0,180), ('laps',0,200), ('clients',1,10)]:
        require(type(p[key]) is int and lo <= p[key] <= hi, 'Valor inválido: ' + key)
    require(p['port'] != p['http'], 'Usá puertos distintos')
    require(type(p['random']) is bool and 1 <= len(p['entries']) <= p['clients'], 'Revisá la parrilla')
    for row in p['entries']:
        car = library['cars'].get(row['model'])
        require(car and (not row['setup'] or row['setup'] in car['setups'])
                and (not row['skin'] or row['skin'] in car['skins']), 'Auto, skin o setup no disponible')
        if row['setup']:
            safe_name(row['setup'])


def write_config(root, p, library, control=None):
    validate(p, library)
    cfg = configparser.ConfigParser(interpolation=None, strict=False)
    cfg.optionxform = str
    cfg.read(root/'cfg/server_cfg.ini', encoding='utf-8-sig')
    for section in ('PRACTICE','QUALIFY','RACE','BOOK','BOOKING'):
        cfg.remove_section(section)
    if 'SERVER' not in cfg:
        cfg['SERVER'] = {}
    track, _, layout = p['track'].partition('/')
    cfg['SERVER'].update(NAME=p['name'], TRACK=track, CONFIG_TRACK=layout,
        CARS=';'.join(dict.fromkeys(e['model'] for e in p['entries'])),
        MAX_CLIENTS=str(p['clients']), TCP_PORT=str(p['port']), UDP_PORT=str(p['port']),
        HTTP_PORT=str(p['http']), REGISTER_TO_LOBBY='0', PICKUP_MODE_ENABLED='1',
        LOOP_MODE='1', UDP_PLUGIN_LOCAL_PORT='0', UDP_PLUGIN_ADDRESS='', AUTH_PLUGIN_ADDRESS='')
    if control:
        cfg['SERVER'].update(UDP_PLUGIN_LOCAL_PORT=str(control.port),
                             UDP_PLUGIN_ADDRESS=f'127.0.0.1:{control.listener}')
    for section, key in [('PRACTICE','practice'),('QUALIFY','qualify'),('RACE','laps')]:
        if p[key]:
            cfg[section] = {'NAME':section, 'LAPS' if key=='laps' else 'TIME':str(p[key]), 'IS_OPEN':'1','WAIT_TIME':'30'}
    grid = configparser.ConfigParser(interpolation=None)
    grid.optionxform = str
    decks = {}
    for i in range(p['clients']):
        row = p['entries'][i % len(p['entries'])]
        car, skin = row['model'], row['skin']
        if p['random'] and library['cars'][car]['skins']:
            if not decks.get(car):
                decks[car] = library['cars'][car]['skins'][:]
                random.shuffle(decks[car])
            skin = decks[car].pop()
        grid[f'CAR_{i}'] = dict(MODEL=car, SKIN=skin, FIXED_SETUP=row['setup'], DRIVERNAME='', TEAM='', GUID='', SPECTATOR_MODE='0')
    folder = root/'cfg'/('inercia-'+p['id'])
    folder.mkdir(parents=True, exist_ok=True)
    for obj, name in [(cfg,'server_cfg.ini'), (grid,'entry_list.ini')]:
        with (folder/name).open('w', encoding='utf-8') as f:
            obj.write(f, space_around_delimiters=False)
    return folder.relative_to(root)


class Host:
    def __init__(self, root):
        self.root = root
        (root/'inbox').mkdir(exist_ok=True)
        (root/'setups').mkdir(exist_ok=True)
        self.file = root/'inercia-presets.json'
        self.presets = json.loads(self.file.read_text()) if self.file.exists() else {}
        self.processes = {}
        self.controls = {}
        self.errors = {}
        self.laps = []  # esperando para guardarse en Firestore
        self.reload()

    def reload(self):
        self.cm, self.cm_paths, self.warnings = presets.discover(self.root)
        library = catalog(self.root)
        # También los de Content Manager: pueden usar algo que solo está en el juego.
        used = self.cm.values()
        library['names'] = names.collect(self.root,
            {*library['cars'], *(e['model'] for p in used for e in p['entries'])},
            {*library['tracks'], *(p['track'] for p in used)})
        self.library = library

    def profiles(self):
        return {**self.presets, **self.cm, **{k:c.preset for k,c in self.controls.items()}}

    def collect_laps(self, control):
        found = [laps.record(lap, control.preset['track']) for lap in control.take_laps() if laps.valid(lap)]
        self.laps = (self.laps + found)[-500:]

    def finish(self, key):
        control = self.controls.pop(key)
        try:
            control.drain()  # las últimas vueltas
            self.collect_laps(control)
        except OSError:
            pass
        control.close()

    def poll(self):
        for key, child in list(self.processes.items()):
            code = child.poll()
            if code is not None:
                self.finish(key)
                del self.processes[key]
                self.errors[key] = f'acServer terminó ({code}). Revisá server.log.'

    def execute(self, action, p):
        self.poll()
        if action == 'scan':
            self.reload()
            return
        if action in ('install','setup'):
            require(not self.processes, 'Detené los servidores antes de instalar')
            if action == 'install':
                install(self.root, p['filename'])
            else:
                require(p['model'] in self.library['cars'], 'Auto desconocido')
                name = safe_name(p['filename'])
                require(name.lower().endswith('.ini') and len(p['text']) <= 65536, 'Setup inválido')
                ini = configparser.ConfigParser(interpolation=None)
                ini.read_string(p['text'])
                require(ini.sections(), 'Setup vacío')
                with (self.root/'setups'/(p['model']+'__'+name)).open('x', encoding='utf-8') as f:
                    f.write(p['text'])
            self.reload()
            return
        key = p['id']
        if action in ('skip','kick','restartSession','broadcast','restartServer'):
            require(key in self.processes, 'Servidor detenido')
            control = self.controls[key]
            if action != 'restartServer':
                return control.command(action, p)
            require(control.instance == p.get('instance'), 'La instancia cambió.')
            self.execute('stop',p)
            return self.execute('start',p)
        if action == 'stop':
            require(key in self.processes, 'Servidor detenido')
            child = self.processes[key]
            child.terminate()
            child.wait(timeout=8)
            self.finish(key)
            del self.processes[key]
            return
        require(key not in self.processes, 'Primero detené el servidor')
        if action in ('save','delete'):
            require(not key.startswith('cm-') and not p.get('cm'), 'Editá este perfil en Content Manager')
            changes = self.presets.copy()
            if action == 'save':
                validate(p, self.library)
                changes[key] = p
            else:
                del changes[key]
            require(len(changes) <= 50, 'Máximo 50 perfiles')
            tmp = self.file.with_suffix('.tmp')
            tmp.write_text(json.dumps(changes))
            tmp.replace(self.file)
            self.presets = changes
            self.errors.pop(key, None)
            return
        require(action == 'start', 'Acción desconocida')
        if key.startswith('cm-'):
            self.reload()
        profiles = self.profiles()
        require(key in profiles, 'No se encontró el perfil. Actualizá la lista.')
        active = [profiles[i] for i in [*self.processes, key]]
        require(sum(v['clients'] for v in active) <= 10, 'Máximo 10 rigs simultáneos')
        ports = [port for v in active for port in {v['port'], v.get('tcp',v['port']),v['http']}]
        require(len(set(ports)) == len(ports), 'Puerto en uso')
        control = RaceControl(profiles[key])
        try:
            if key in self.cm:
                folder = presets.prepare(self.root, self.cm_paths[key], key, control)
            else:
                folder = write_config(self.root, self.presets[key], self.library, control)
            with (self.root/folder/'server.log').open('ab') as log:
                self.processes[key] = subprocess.Popen([str(self.root/'acServer.exe'),
                    '-c', str(folder/'server_cfg.ini'), '-e', str(folder/'entry_list.ini')],
                    cwd=self.root, stdout=log, stderr=log)
            self.controls[key] = control
        except Exception:
            control.close()
            raise
        self.errors.pop(key, None)


def upload_mod(host, job):
    from firebase_admin import storage
    key = job['payload']['key']
    require(re.fullmatch('[a-f0-9-]{36}', key), 'ID de archivo inválido')
    require(os.getenv('AC_STORAGE_BUCKET'), 'Configurá AC_STORAGE_BUCKET en .env y reiniciá el agente')
    blob = storage.bucket(os.environ['AC_STORAGE_BUCKET']).blob(f"ac-mods/{job['uid']}/{key}.zip")
    blob.reload()
    local = host.root/'inbox'/(key+'.zip')
    try:
        require(0 < blob.size <= 512*1024**2, 'ZIP demasiado grande')
        with local.open('xb') as f:
            blob.download_to_file(f, if_generation_match=blob.generation, timeout=60)
        try:
            host.execute('install', dict(filename=local.name))
        finally:
            local.unlink(missing_ok=True)
            host.reload()
    finally:
        try:
            blob.delete(if_generation_match=blob.generation)
        except Exception as exc:
            print('Limpieza de Storage pendiente:', exc)


def firebase_certificate(values):
    from firebase_admin import credentials
    return credentials.Certificate({
        'type': 'service_account',
        'project_id': values['FIREBASE_PROJECT_ID'],
        'client_email': values['FIREBASE_CLIENT_EMAIL'],
        'private_key': values['FIREBASE_PRIVATE_KEY'].replace('\\n', '\n').strip() + '\n',
        'token_uri': 'https://oauth2.googleapis.com/token',
    })


def load_settings():
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().with_name('.env'), override=False, encoding='utf-8-sig', interpolate=False)


def run():
    print("[1/4] Cargando configuracion y Firebase...", flush=True)
    load_settings()
    import msvcrt
    import firebase_admin
    from firebase_admin import firestore
    from threading import Event
    root = Path(os.getenv('AC_SERVER_DIR', r'C:\Program Files (x86)\Steam\steamapps\common\assettocorsa\server'))
    print('[2/4] Verificando Assetto Corsa en', root, flush=True)
    for filename in ('acServer.exe',):
        if not (root/filename).is_file():
            raise SystemExit(f'[ERROR] Falta {filename}. Revisa AC_SERVER_DIR en .env.')
    lock = (root/'inercia.lock').open('a+b')
    try:
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        lock.close()
        raise SystemExit('[ERROR] No se pudo bloquear la carpeta. Revisa si ya hay otro agente abierto.') from None
    print('[3/4] Buscando autos, circuitos y perfiles...', flush=True)
    host = Host(root)
    print(len(host.library['cars']), 'autos |', len(host.library['tracks']), 'circuitos y variantes |',
          sum(map(len, host.library['names'].values())), 'nombres originales |', len(host.presets), 'perfiles |', len(host.cm), 'de Content Manager', flush=True)
    print('IP LAN:', ', '.join(lan_addresses()) or 'No detectada')
    print('[4/4] Conectando con Firestore...', flush=True)
    if os.getenv('FIREBASE_PRIVATE_KEY') and not os.getenv('GOOGLE_APPLICATION_CREDENTIALS'):
        try:
            firebase_admin.initialize_app(firebase_certificate(os.environ))
        except Exception:
            raise SystemExit('Revisá las credenciales de Firebase en .env') from None
    else:
        firebase_admin.initialize_app()
    db = firestore.client()
    status = db.document('acLan/status')
    request = db.document('acLan/request')
    pending = Event()
    listening = Event()

    def receive(docs, *_):
        if not listening.is_set():
            print('[OK] Escucha de comandos activa.', flush=True)
            listening.set()
        if docs and docs[0].exists:
            pending.set()

    watch = request.on_snapshot(receive)
    last_report = None
    result = {}
    try:
        while True:
            try:
                host.poll()
                if pending.is_set():
                    pending.clear()
                    snap = request.get()
                    if snap.exists:
                        job = snap.to_dict()
                        # Consume before starting a process. Never replay a launch after a crash.
                        request.delete(option=db.write_option(last_update_time=snap.update_time))
                        result = dict(id=job.get('id'), message='Listo')
                        try:
                            require(time.time()-job['at'].timestamp() < 60, 'Solicitud vencida')
                            admin = db.collection('adminUsers').document(job['uid']).get().to_dict() or {}
                            require(admin.get('enabled') is True and admin.get('role','admin') == 'admin','Sin permiso')
                            if job['action'] == 'upload':
                                upload_mod(host, job)
                            else:
                                result['message'] = host.execute(job['action'], job['payload']) or 'Listo'
                        except Exception as exc:
                            result['message'] = str(exc)[:180]
                            result['failed'] = True
                        print(job.get('uid'), job.get('action'), result, flush=True)
                host.poll()
                details = {key: control.status() for key, control in host.controls.items()}
                for control in host.controls.values():
                    host.collect_laps(control)
                starting = any(not detail['http'] for detail in details.values())
                status.set(dict(addresses=lan_addresses(), details=details, at=firestore.SERVER_TIMESTAMP, library=host.library,
                    servers=list(host.profiles().values()), cmWarnings=host.warnings, running=list(host.processes), errors=host.errors, result=result),
                    timeout=15, retry=None)
                laps.save(db, host.laps, firestore.SERVER_TIMESTAMP)
                if last_report is None or time.monotonic() - last_report >= 60:
                    print(time.strftime('[%H:%M:%S]'), '[OK] Estado enviado a Firestore.',
                          len(host.processes), 'servidores en ejecucion. Deja abierta esta ventana.', flush=True)
                    last_report = time.monotonic()
                if not listening.is_set() and not listening.wait(3):
                    print('[AVISO] Esperando confirmacion de escucha de comandos.', flush=True)
                pending.wait(5 if starting else 15)
            except Exception as exc:
                last_report = None
                print('[ERROR]', type(exc).__name__, '- Revisa la conexion y permisos de Firebase. Reintento en 5 s.', flush=True)
                time.sleep(5)
                pending.set()
    finally:
        watch.unsubscribe()
        for control in host.controls.values():
            control.close()
        for child in host.processes.values():
            child.terminate()
        lock.close()


if __name__ == '__main__':
    try:
        run()
    except KeyboardInterrupt:
        print('Agente detenido por el usuario.')
