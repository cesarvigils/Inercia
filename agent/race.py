"""Local AC discovery, HTTP readiness and Kunos UDP plugin controls."""
from contextlib import closing
import hashlib
import http.client
import ipaddress
import json
import os
import socket
import time
import uuid

LOOP = '127.0.0.1'
NETWORKS = [ipaddress.ip_network(n) for n in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')]


def lan_addresses():
    try:
        ips = socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        ips = []
    preferred = os.getenv('AC_LAN_IP', '').strip()
    valid = [ip for ip in dict.fromkeys(ips) if any(ipaddress.IPv4Address(ip) in net for net in NETWORKS)]
    if preferred in valid:
        valid.remove(preferred)
        valid.insert(0, preferred)
    return valid


def probe(preset):
    """Use the same discovery packet and /INFO endpoint as Content Manager."""
    udp = http_ok = False
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.settimeout(.35)
            sock.connect((LOOP, preset['port']))
            sock.send(bytes([200, 0, 0, 0]))
            udp = sock.recv(64)[:3] == bytes([200]) + preset['http'].to_bytes(2, 'little')
    except OSError:
        pass
    try:
        with closing(http.client.HTTPConnection(LOOP, preset['http'], timeout=.7)) as client:
            client.request('GET','/INFO')
            response = client.getresponse()
            info = json.loads(response.read(131072))
            http_ok = (response.status == 200 and isinstance(info, dict)
                       and info.get('name') == preset['name']
                       and int(info['port']) == preset['port']
                       and int(info.get('tport', preset['port'])) == preset.get('tcp',preset['port']))
    except (OSError, http.client.HTTPException, ValueError, TypeError, KeyError):
        pass
    return dict(udp=udp, http=http_ok)


def parse_car(data, instance):
    # ACSP_CAR_INFO: slot, connected, then five length-prefixed UTF-32 strings.
    if len(data) < 3 or data[0] != 54:
        return None
    slot = data[1]
    if not data[2]:
        return slot, None
    fields = []
    offset = 3
    for _ in range(5):
        if offset >= len(data):
            return None
        end = offset + 1 + data[offset]*4
        if end > len(data):
            return None
        fields.append(data[offset+1:end].decode('utf-32-le', errors='replace'))
        offset = end
    token = hashlib.sha256(instance.encode()+data).hexdigest()[:24]
    return slot, dict(slot=slot, name=fields[2][:70], model=fields[0][:80], token=token)


def text(data, offset, width, encoding):
    end = offset + 1 + data[offset]*width
    if end > len(data):
        raise IndexError
    return data[offset+1:end].decode(encoding, errors='replace'), end


class RaceControl:
    def __init__(self, preset):
        self.preset = preset
        self.instance = uuid.uuid4().hex
        self.slots = {}  # plaza -> (piloto, auto), para saber de quién es cada vuelta
        self.laps = []
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind((LOOP, 0))
        self.listener = self.sock.getsockname()[1]
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as peer:
            peer.bind((LOOP, 0))
            self.port = peer.getsockname()[1]
        self.sock.connect((LOOP, self.port))

    def close(self):
        self.sock.close()

    def note(self, data):
        """Los avisos que acServer manda solo: alguien entró, salió o dio una vuelta."""
        try:
            if data[0] in (51, 52):  # ACSP_NEW_CONNECTION, ACSP_CONNECTION_CLOSED
                name, end = text(data, 1, 4, 'utf-32-le')
                _, end = text(data, end, 4, 'utf-32-le')  # Steam ID: no se guarda
                slot = data[end]
                self.slots.pop(slot, None)
                if data[0] == 51:
                    self.slots[slot] = (name[:70], text(data, end+1, 1, 'utf-8')[0][:80])
            elif data[0] == 73 and len(data) >= 7 and data[1] in self.slots:  # ACSP_LAP_COMPLETED
                name, model = self.slots[data[1]]
                self.laps.append(dict(name=name, model=model, ms=int.from_bytes(data[2:6], 'little'),
                                      cuts=data[6], at=time.time()))
        except IndexError:
            pass  # paquete cortado

    def drain(self):
        self.sock.setblocking(False)
        for _ in range(512):
            try:
                self.note(self.sock.recv(65535))
            except BlockingIOError:
                break
            except ConnectionResetError:
                continue

    def take_laps(self):
        laps, self.laps = self.laps, []
        return laps

    def roster(self):
        self.drain()
        for slot in range(self.preset['clients']):
            self.sock.send(bytes([201,slot]))
        end = time.monotonic()+.4
        replies = {}
        while len(replies)<self.preset['clients'] and time.monotonic()<end:
            self.sock.settimeout(max(.001,end-time.monotonic()))
            try:
                data = self.sock.recv(65535)
            except TimeoutError:
                break
            self.note(data)
            item = parse_car(data,self.instance)
            if item and item[0] < self.preset['clients']:
                replies[item[0]]=item[1]
                if item[1]:
                    self.slots[item[0]] = (item[1]['name'], item[1]['model'])
                else:
                    self.slots.pop(item[0], None)
        if not replies:
            raise ValueError('El plugin UDP no responde. Reiniciá el servidor.')
        return [driver for driver in replies.values() if driver]

    def status(self):
        state = probe(self.preset)
        state.update(instance=self.instance, plugin=False, drivers=[])
        if state['http']:
            try:
                state.update(drivers=self.roster(),plugin=True)
            except (OSError, ValueError):
                pass
        return state

    def command(self, action, payload):
        if payload.get('instance') != self.instance:
            raise ValueError('La instancia cambió. Actualizá el panel.')
        roster = self.roster()
        if action == 'kick':
            driver = next((d for d in roster if d['token']==payload.get('token')),None)
            if not driver:
                raise ValueError('El piloto ya no está en esa plaza.')
            packet = bytes([206,driver['slot']])
        elif action == 'broadcast':
            text = payload['text'].strip()
            if not text.isprintable() or not 1 <= len(text) <= 100 or text.startswith('/') or any(ord(c)>65535 for c in text):
                raise ValueError('Usá un mensaje de 1 a 100 caracteres simples.')
            packet = bytes([203,len(text)])+text.encode('utf-32-le')
        else:
            packet = bytes([{'skip':207,'restartSession':208}[action]])
        self.sock.send(packet)
        return 'Orden enviada al plugin. Verificá el resultado en pista.'
