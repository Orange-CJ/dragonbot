"""Offline delivery checks. No model, audio hardware or third-party packages."""
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[2]
entry = root / 'voice' / 'live-irodori.py'
with patch.object(sys, 'argv', [str(entry), str(root)]):
    worker = runpy.run_path(str(entry))
delivery, style = worker['delivery'], worker['style']


class DeliveryTest(unittest.TestCase):
    def test_active_worker_keeps_its_encoded_speaker_after_library_deletion(self):
        class FileCache:
            def encode(self, codec, paths, **options):
                return Path(paths[0]).read_bytes(), []

        with tempfile.TemporaryDirectory() as folder:
            wav = Path(folder) / 'sample.wav'
            wav.write_bytes(b'first')
            cache = worker['CallReference'](FileCache(), wav)
            greeting = cache.encode(None, [str(wav)], before_encode=None)
            wav.unlink()
            self.assertIs(cache.encode(None, [str(wav)]), greeting)
            wav.write_bytes(b'second')
            self.assertEqual(cache.encode(None, [str(wav)])[0], b'first')
            next_call = worker['CallReference'](FileCache(), wav)
            self.assertEqual(next_call.encode(None, [str(wav)])[0], b'second')

    def test_iro_goodnight_does_not_switch_register(self):
        for text, expected in [
            ('おやすみ、いい夢を。', 'おやすみ、いい夢を。'),
            ('お休みなさい！', 'お休みなさい。'),
            ('いい夢を!', 'いい夢を。'),
            ('おやすみ、良い夢を！！', 'おやすみ、良い夢を。'),
            ('よいゆめをみてね！', 'よいゆめをみてね。'),
            ('やった！おやすみ！また明日！', 'やった！おやすみ。また明日！'),
        ]:
            for tone in style:
                with self.subTest(text=text, tone=tone):
                    self.assertEqual(delivery('iro', text, tone), (expected, *style['warm']))

    def test_reassurance_keeps_its_caption(self):
        text = '大丈夫、私がそばにいるよ。'
        self.assertEqual(delivery('iro', text, 'soft'), (text, style['warm'][0], style['soft'][1]))

    def test_other_styles_and_references_keep_their_own_delivery(self):
        for text in ['あ、見て、流れ星！', '明日はお休みだね！', 'いい夢を見たよ！']:
            for tone in ('bright', 'tease', 'quiet', 'warm'):
                self.assertEqual(delivery('iro', text, tone), (text, *style[tone]))
        for text in ['おやすみ、いい夢を！', '安心して。']:
            for tone in style:
                self.assertEqual(delivery('other', text, tone), (text, *style[tone]))


if __name__ == '__main__':
    unittest.main()
