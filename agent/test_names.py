import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import names
from lan import Host


class NamesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.game = Path(temp.name)/'assettocorsa'
        self.root = self.game/'server'
        for p in ['cfg','content/cars/ks_car','content/cars/mod','content/tracks/ks_ring/gp/data',
                  'content/tracks/ks_ring/short/data','content/tracks/monza/data','presets/A']:
            (self.root/p).mkdir(parents=True)

    def ui(self, path, content):
        file = self.game/'content'/path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content if isinstance(content, bytes) else json.dumps(content).encode())

    def test_names(self):
        self.ui('cars/ks_car/ui/ui_car.json', {'name': ' Porsche 911 \n GT3 R '})
        self.ui('tracks/monza/ui/ui_track.json', b'\xef\xbb\xbf{"name":"Autodromo di Monza","description":"a\nb",}')
        self.ui('tracks/ks_ring/ui/gp/ui_track.json', '{"name":"Nürburgring - GP"}'.encode('cp1252'))
        self.ui('tracks/ks_ring/ui/ui_track.json', {'name': 'Nordschleife'})
        self.ui('cars/only_game/ui/ui_car.json', {'name': 'Lotus 98T'})
        (self.root/'presets/A/server_cfg.ini').write_text('[SERVER]\nNAME=X\nTRACK=csp/2144/../monza\nCARS=only_game\n')
        (self.root/'presets/A/entry_list.ini').write_text('')
        found = Host(self.root).library['names']
        self.assertEqual(found['cars'], {'ks_car':'Porsche 911 GT3 R','only_game':'Lotus 98T'})
        self.assertEqual(found['tracks'], {'monza':'Autodromo di Monza','csp/2144/../monza':'Autodromo di Monza',
            'ks_ring/gp':'Nürburgring - GP','ks_ring/short':'Nordschleife - short'})

    def test_bad_files(self):
        for content in [b'', b'[]', b'{"name": 5}', b'\x00\xff', b'{"name": "'+b'x'*2000000+b'"}']:
            self.ui('cars/mod/ui/ui_car.json', content)
            self.assertEqual(Host(self.root).library['names']['cars'], {})
        self.assertEqual(names.collect(self.root, ['../../x','mod/..'], ['../../etc','monza/../..'])['tracks'], {})

    def test_game_dir(self):
        self.ui('cars/ks_car/ui/ui_car.json', {'name': 'De al lado'})
        other = self.game.parent/'otro'
        file = other/'content/cars/ks_car/ui/ui_car.json'
        file.parent.mkdir(parents=True)
        file.write_text('{"name":"Del juego"}')
        with patch.dict('os.environ', AC_GAME_DIR=str(other)):
            self.assertEqual(Host(self.root).library['names']['cars']['ks_car'], 'Del juego')
