import json
from pathlib import Path
import socket
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

from lan import Host
from race import RaceControl, probe, LOOP


def wide(value):
    return bytes([len(value)]) + value.encode('utf-32-le')


class RaceTests(unittest.TestCase):
    def test_plugin(self):
        control = RaceControl({'clients':1})
        self.addCleanup(control.close)
        peer = socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
        self.addCleanup(peer.close)
        peer.bind((LOOP,control.port))
        peer.settimeout(2)
        packets = []

        def answer():
            while len(packets)<4:
                packet, src = peer.recvfrom(1024)
                if packet == bytes([201,0]):
                    peer.sendto(bytes([54,0,1])+b''.join(map(wide,['car','red','José','','1234'])),src)
                else:
                    packets.append(packet)

        thread = Thread(target=answer,daemon=True)
        thread.start()
        driver = control.roster()[0]
        self.assertEqual(driver['name'],'José')
        self.assertNotIn('1234',driver.values())
        payload = dict(instance=control.instance,token=driver['token'],text='Hola')
        with self.assertRaises(ValueError):
            control.command('kick',dict(payload,token='previous occupant'))
        for action in ('restartSession','skip','broadcast','kick'):
            control.command(action,payload)
        thread.join(2)
        self.assertEqual(packets,[b'\xd0',b'\xcf',b'\xcb'+wide('Hola'),b'\xce\x00'])

    def test_discovery(self):
        with socket.socket() as http, socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as udp:
            http.bind((LOOP,0))
            udp.bind((LOOP,0))
            http.listen()
            http.settimeout(2)
            udp.settimeout(2)
            p = dict(name='LAN',port=udp.getsockname()[1],http=http.getsockname()[1])

            def respond():
                packet, source = udp.recvfrom(64)
                if packet == bytes([200,0,0,0]):
                    udp.sendto(bytes([200])+p['http'].to_bytes(2,'little'),source)
                with http.accept()[0] as client:
                    if client.recv(2048).startswith(b'GET /INFO '):
                        client.sendall(b'HTTP/1.0 200 OK\r\n\r\n'+json.dumps(p).encode())

            thread = Thread(target=respond,daemon=True)
            thread.start()
            self.assertEqual(probe(p),dict(http=True,udp=True))
            thread.join(2)
        self.assertEqual(probe(p),dict(http=False,udp=False))

    @patch('lan.subprocess.Popen')
    def test_cm(self,launch):
        launch.return_value.poll.return_value=None
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            cm=root/'presets'/'SERVER_00'
            cm.mkdir(parents=True)
            text='[SERVER]\nNAME=Race\nTRACK=imola\nCARS=test\nPASSWORD=secret\nREGISTER_TO_LOBBY=1\nHTTP_PORT=8085\nUDP_PLUGIN_ADDRESS=old\n[RACE]\nLAPS=12\n'
            (cm/'server_cfg.ini').write_text(text)
            (cm/'entry_list.ini').write_text('[CAR_0]\nMODEL=test\nSKIN=yellow')
            host=Host(root)
            key=next(iter(host.cm))
            self.assertNotIn('secret',json.dumps(host.profiles()))
            host.execute('start',dict(id=key))
            active=root/'cfg'/('inercia-'+key)
            self.assertEqual((cm/'server_cfg.ini').read_text(),text)
            self.assertEqual((cm/'entry_list.ini').read_bytes(),(active/'entry_list.ini').read_bytes())
            runtime=(active/'server_cfg.ini').read_text()
            self.assertIn('UDP_PLUGIN_ADDRESS=127.0.0.1:',runtime)
            self.assertIn('REGISTER_TO_LOBBY=0',runtime)
            self.assertIn('LAPS=12',runtime)
            host.execute('restartServer',dict(id=key,instance=host.controls[key].instance))
            self.assertEqual(launch.call_count,2)
            host.execute('stop',dict(id=key))
