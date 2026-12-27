import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from lan import Host, write_config


class ServerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for d in ['cfg', 'content/tracks/monza/gp/data', 'content/cars/test/skins/red', 'content/cars/test/skins/blue']:
            (self.root/d).mkdir(parents=True)
        (self.root/'cfg/server_cfg.ini').write_text('[SERVER]\nREGISTER_TO_LOBBY=1\n[QUALIFY]\nTIME=10\n')
        self.host = Host(self.root)
        self.preset = dict(id='a'*36, name='Inercia', track='monza/gp', port=9600, http=8081,
                           practice=15, qualify=0, laps=5, clients=10, random=True,
                           entries=[dict(model='test', skin='', setup='')])

    def test_files(self):
        self.host.execute('setup',dict(model='test',filename='a.ini',text='[CAR]\nMODEL=test'))
        self.preset['entries'][0]['setup']='test__a.ini'
        directory = self.root/write_config(self.root,self.preset,self.host.library)
        cfg = (directory/'server_cfg.ini').read_text()
        self.assertIn('CONFIG_TRACK=gp',cfg)
        self.assertIn('REGISTER_TO_LOBBY=0',cfg)
        self.assertNotIn('QUALIFY',cfg)
        grid = (directory/'entry_list.ini').read_text()
        self.assertEqual(grid.count('[CAR_'),10)
        self.assertEqual(grid.count('SKIN=red'),5)
        self.assertEqual(grid.count('FIXED_SETUP=test__a.ini'),10)
        self.assertIn('REGISTER_TO_LOBBY=1',(self.root/'cfg/server_cfg.ini').read_text())

    @patch('lan.subprocess.Popen')
    def test_lifecycle(self, launch):
        launch.return_value.poll.return_value=None
        self.host.execute('save',self.preset)
        other=dict(self.preset,id='b'*36,clients=2)
        self.host.execute('save',other)
        self.host.execute('start',self.preset)
        self.assertEqual(launch.call_args.args[0][1::2],['-c','-e'])
        for action in ['save','delete','start']:
            with self.assertRaises(ValueError):
                self.host.execute(action,self.preset)
        with self.assertRaises(ValueError):
            self.host.execute('start',other)
        self.host.execute('stop',self.preset)
        launch.return_value.terminate.assert_called_once()
        self.host.execute('delete',self.preset)
        self.assertEqual(list(Host(self.root).presets),[other['id']])

    def test_install(self):
        for name in ['content/cars/new/../test/file.ini','content/cars/new/plugin.dll',
                     'content/cars/test/data.acd','content/cars/new/data.acd']:
            with ZipFile(self.root/'inbox/new.zip','w') as z:
                z.writestr(name,b'test')
            if name=='content/cars/new/data.acd':
                self.host.execute('install',dict(filename='new.zip'))
                self.assertIn('new',self.host.library['cars'])
            else:
                with self.assertRaises(ValueError):
                    self.host.execute('install',dict(filename='new.zip'))
                self.assertFalse((self.root/'content/cars/new').exists())

    def test_invalid(self):
        for override in [dict(clients=11),dict(name='a\nb'),dict(track='../'),dict(port=8081),dict(id='../')]:
            with self.assertRaises(ValueError):
                self.host.execute('save',dict(self.preset,**override))


if __name__ == '__main__':
    unittest.main()
