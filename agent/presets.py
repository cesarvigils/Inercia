"""Read only the public summary of each Content Manager preset into Firestore."""
import configparser
import os
from pathlib import Path
import shutil
import uuid


def read_text(path):
    try:
        return path.read_text(encoding='utf-8-sig')
    except UnicodeDecodeError:
        return path.read_text(encoding='cp1252')


def discover(root):
    folder = Path(os.getenv('AC_PRESETS_DIR') or root/'presets')
    items, paths, warnings = {}, {}, []
    for directory in sorted(folder.glob('*')):
        if not directory.is_dir() or directory.name.endswith('.disabled'):
            continue
        try:
            config = configparser.ConfigParser(interpolation=None, strict=False, allow_no_value=True)
            config.read_string(read_text(directory/'server_cfg.ini'))
            settings = config['SERVER']
            if not (directory/'entry_list.ini').is_file():
                raise ValueError('Falta entry_list.ini')
            key = 'cm-' + uuid.uuid5(uuid.NAMESPACE_URL, str(directory.resolve())).hex
            port = settings.getint('UDP_PORT', 9600)
            tcp = settings.getint('TCP_PORT', port)
            http = settings.getint('HTTP_PORT', 8081)
            clients = settings.getint('MAX_CLIENTS',10)
            if not all(1024 <= n <= 65535 for n in [port,tcp,http]) or http==tcp or not 1<=clients<=255:
                raise ValueError('Puertos o plazas fuera de rango')
            items[key] = dict(id=key,cm=True,folder=directory.name,name=settings['NAME'],
                title=config.get('__CM_SERVER','NAME',fallback='') or settings['NAME'],
                track='/'.join(filter(None,[settings['TRACK'],settings.get('CONFIG_TRACK')])),
                clients=min(clients,10),port=port,tcp=tcp,http=http,
                entries=[dict(model=x) for x in settings['CARS'].split(';') if x],
                practice=config.getint('PRACTICE','TIME',fallback=0),
                qualify=config.getint('QUALIFY','TIME',fallback=0),
                laps=config.getint('RACE','LAPS',fallback=0))
            paths[key] = directory
        except (OSError, KeyError, ValueError, TypeError, configparser.Error):
            warnings.append(directory.name)
    return items,paths,warnings


def prepare(root, directory, key, control):
    # Preserve CM-specific options and the exact grid. Never edit the source preset.
    text = read_text(directory/'server_cfg.ini')
    overrides = {'REGISTER_TO_LOBBY':'0', 'MAX_CLIENTS':str(control.preset['clients']), 'UDP_PLUGIN_LOCAL_PORT':str(control.port),
                 'UDP_PLUGIN_ADDRESS':f'127.0.0.1:{control.listener}'}
    lines = []
    server = False
    for line in text.splitlines():
        if line.strip().startswith('['):
            server = line.strip().upper() == '[SERVER]'
            if server:
                lines.extend([line, *(f'{k}={v}' for k,v in overrides.items())])
                continue
        if server and line.partition('=')[0].strip().upper() in overrides:
            continue
        lines.append(line)
    target = root/'cfg'/('inercia-'+key)
    target.mkdir(parents=True,exist_ok=True)
    (target/'server_cfg.ini').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    shutil.copyfile(directory/'entry_list.ini',target/'entry_list.ini')
    return target.relative_to(root)
