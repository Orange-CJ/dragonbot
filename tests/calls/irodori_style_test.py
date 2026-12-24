"""Offline delivery checks. No model, audio hardware or third-party packages."""
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[2]
entry = root / 'voice' / 'live-irodori.py'
with patch.object(sys, 'argv', [str(entry), str(root)]):
    worker = runpy.run_path(str(entry))
delivery, style = worker['delivery'], worker['style']


class DeliveryTest(unittest.TestCase):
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
