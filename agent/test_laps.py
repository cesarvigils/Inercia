import socket
import unittest

import laps
from race import LOOP, RaceControl


def wide(value):
    return bytes([len(value)]) + value.encode('utf-32-le')


def join(slot, name, car, kind=51):
    return bytes([kind]) + wide(name) + wide('76561198000000001') + bytes([slot, len(car)]) + car.encode() + b'\x03red'


def lap(slot, ms, cuts=0):
    return bytes([73, slot]) + ms.to_bytes(4, 'little') + bytes([cuts, 0]) + b'\0\0\x80\x3f'


class FakeRef:
    def __init__(self, data, key):
        self.data, self.key = data, key

    def get(self, **_):
        return self

    def to_dict(self):
        return self.data.get(self.key)

    def set(self, value, **_):
        if self.data.get('down'):
            raise OSError('sin internet')
        self.data[self.key] = value


class FakeDb:
    def __init__(self):
        self.data = {}

    def document(self, path):
        return FakeRef(self.data, path)


class LapsTest(unittest.TestCase):
    def test_packets(self):
        control = RaceControl(dict(clients=2, track='monza', port=1, http=2))
        self.addCleanup(control.close)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as server:
            server.bind((LOOP, control.port))
            for packet in (lap(0, 90000), join(0, 'José', 'mx5'), lap(0, 83456), lap(0, 80000, cuts=2), lap(9, 1),
                           join(0, 'José', 'mx5', kind=52), lap(0, 70000), join(0, 'Ana', 'e30'), lap(0, 85001), b'\x49', b'\x33\xff'):
                server.sendto(packet, (LOOP, control.listener))
            control.drain()
        found = control.take_laps()
        self.assertEqual([(x['name'], x['model'], x['ms'], x['cuts']) for x in found],
                         [('José', 'mx5', 83456, 0), ('José', 'mx5', 80000, 2), ('Ana', 'e30', 85001, 0)])
        self.assertEqual([laps.valid(x) for x in found], [True, False, True])
        self.assertEqual(control.take_laps(), [])

    def test_valid(self):
        good = dict(name='Ana', ms=90000, cuts=0)
        self.assertTrue(laps.valid(good))
        for change in (dict(ms=5000), dict(ms=0xffffffff), dict(cuts=1), dict(name=' Piloto '), dict(name='')):
            self.assertFalse(laps.valid(dict(good, **change)))

    def test_record(self):
        at = 1798783200  # 2027-01-01 00:00 en Honduras es 06:00 UTC
        lap = dict(name=' Ana  López ', model='mx5', ms=90000, cuts=0)
        self.assertEqual(laps.record(dict(lap, at=at), 'csp/2144/../ks_x/gp'),
                         dict(month='2027-01', track='ks_x/gp', car='mx5', name='Ana López', ms=90000))
        self.assertEqual(laps.month_of(at-1), '2026-12')
        self.assertEqual(laps.normalize('César  Vigil (S)'), 'cesar vigil')

    def test_save(self):
        db = FakeDb()
        base = dict(month='2027-01', track='monza', car='mx5')
        waiting = [dict(base, name='César', ms=90000), dict(base, name='cesar', ms=88000), dict(base, name='Cesar', ms=89000)]
        laps.save(db, waiting, 'now')
        self.assertEqual(waiting, [])
        self.assertEqual([x['ms'] for x in db.data.values()], [88000])
        waiting = [dict(base, name='Ana', ms=90000)]
        db.data['down'] = True
        with self.assertRaises(OSError):
            laps.save(db, waiting, 'now')
        self.assertEqual(len(waiting), 1)


if __name__ == '__main__':
    unittest.main()
