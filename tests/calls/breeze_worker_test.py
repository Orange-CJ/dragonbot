"""CPU-only Breeze protocol checks. No weights or reference recording required."""
import base64
import json
from pathlib import Path
from queue import Queue
import runpy
from types import SimpleNamespace
import unittest

import numpy as np

root = Path(__file__).resolve().parents[2] / 'voice'
breeze = runpy.run_path(str(root / 'live-breeze.py'))
stream_pcm = breeze['stream_pcm']
requests = runpy.run_path(str(root / 'tts_runtime.py'))['_requests']


def chunk(level, count=1920, frames=1):
    return SimpleNamespace(audio=np.full(count, level), codec_frames=frames, sample_rate=24000)


class BreezeAcceleration(unittest.TestCase):
    def test_failed_graph_capture_retries_only_the_required_stages(self):
        from contextlib import nullcontext
        from unittest.mock import patch

        prepare = breeze['prepare_stream']
        for failure, expected in (
            ('none', [(True, True)]),
            ('codec', [(True, True), (True, False)]),
            ('decoder', [(True, True), (False, False)]),
            ('both', [(True, True), (True, False), (False, False)]),
            ('disabled', [(False, False)]),
        ):
            with self.subTest(failure=failure):
                calls, released = [], []
                torch = SimpleNamespace(inference_mode=nullcontext,
                                        cuda=SimpleNamespace(empty_cache=lambda: released.append(True)))

                def build(fast, codec):
                    calls.append((fast, codec))
                    if fast and (failure == 'decoder' or (failure == 'both' and not codec)):
                        raise RuntimeError('decoder capture failed')
                    return SimpleNamespace(_codec_runtime=None)

                def capture(*_):
                    if failure in ('codec', 'both'):
                        raise RuntimeError('codec capture failed')
                    return 'graph'

                with patch.dict(prepare.__globals__, int4_codec=capture):
                    runtime, fast = prepare(build, torch, failure != 'disabled', object())
                self.assertEqual(calls, expected)
                self.assertEqual(len(released), len(expected) - 1)
                self.assertEqual(fast, expected[-1][0])
                self.assertEqual(runtime._codec_runtime, 'graph' if failure == 'none' else None)

    def test_bf16_never_requests_int4_codec_and_eager_errors_propagate(self):
        def build(fast, codec):
            self.assertFalse(codec)
            if fast:
                return 'original'
            raise RuntimeError('no eager runtime')

        prepare = breeze['prepare_stream']
        self.assertEqual(prepare(build, None, True), ('original', True))
        with self.assertRaisesRegex(RuntimeError, 'no eager runtime'):
            prepare(build, None, False)


class BreezeStream(unittest.TestCase):
    def test_whale_uses_exactly_one_label_and_resets_to_the_fixed_direction(self):
        direct = breeze['whale_direction']
        for tone, expected in [('quiet', '轻声'), ('warm', '亲切'), ('tease', '调皮'),
                               ('bright', '惊喜'), ('soft', '安慰')]:
            self.assertEqual(direct(tone), expected)
            self.assertEqual(direct(None), breeze['WHALE_DIRECTION'])
        for invalid in ['[惊喜]', 'bright。', '惊喜', '', 'unknown', {}, [], True]:
            self.assertEqual(direct(invalid), breeze['WHALE_DIRECTION'])

    def test_audio_before_eos_preserves_pause_and_gain(self):
        blocks = []

        def emit(index, pcm):
            self.assertEqual(index, len(blocks))
            blocks.append(np.frombuffer(base64.b64decode(pcm), dtype='<i2'))

        def source():
            yield chunk(.1)
            yield chunk(.2)
            self.assertFalse(blocks)
            yield chunk(.1)
            self.assertEqual(len(blocks), 1)
            yield chunk(0)
            yield chunk(.1)

        self.assertEqual(stream_pcm(source(), np, emit, lambda: False), 9600)
        self.assertEqual([len(b) for b in blocks], [5640, 1920, 1920, 120])
        pcm = np.concatenate(blocks)
        self.assertEqual(pcm[0], pcm[3840])
        self.assertEqual(pcm[0], pcm[7680])
        self.assertTrue(np.all(pcm[5760:7680] == 0))
        self.assertEqual(pcm[-1], 0)

    def test_peak_protection_changes_gain_before_the_join_and_only_fades_at_eos(self):
        blocks = []
        def emit(_, value):
            blocks.append(np.frombuffer(base64.b64decode(value), dtype='<i2'))

        clip = (c for c in [chunk(.2, 7680, 4), chunk(1.2), chunk(.2)])
        count = stream_pcm(clip, np, emit, lambda: False)
        data = np.concatenate(blocks)
        self.assertEqual(len(data), count)
        self.assertEqual(count, 11520)
        self.assertGreater(data[0], .4 * 32767)
        self.assertLessEqual(np.max(np.abs(data)), .76 * 32767)
        self.assertTrue(np.all(np.diff(data[7560:7680]) <= 0))
        self.assertAlmostEqual(int(data[7679]), int(data[9600]), delta=1)
        self.assertGreater(data[-120], 3000)
        self.assertTrue(np.all(np.diff(data[-120:]) <= 0))
        self.assertEqual(data[-1], 0)

    def test_trim_long_lead_in_once_and_report_only_played_samples(self):
        blocks = []
        clip = (c for c in [chunk(0, 24000), chunk(.5, 5760), chunk(0, 5760)])
        sent = stream_pcm(clip, np, lambda _, pcm: blocks.append(base64.b64decode(pcm)), lambda: False)
        self.assertEqual(sent, 2160 + 5760 * 2)
        self.assertEqual(sum(map(len, blocks)), sent * 2)
        self.assertEqual(blocks[0][:4320], bytes(4320))
        self.assertEqual(b''.join(blocks)[-11520:], bytes(11520))

    def test_cancel_closes_codec_and_does_not_affect_next_job(self):
        pipe = Queue()
        closed = []
        def send(**job):
            pipe.put(json.dumps(job).encode())
        send(id=1, stream=True)
        jobs = requests(iter(lambda: pipe.get(timeout=5), None), True)
        first, cancel = next(jobs)
        def source():
            try:
                yield chunk(.3, 5760, 3)
                self.assertTrue(cancel.wait(2))
                yield chunk(.4)
                self.fail('cancelled request advanced again')
            finally:
                closed.append(first['id'])
        def emit(index, pcm):
            self.assertEqual(index, 0)
            send(cancel=1)
        self.assertIsNone(stream_pcm(source(), np, emit, cancel.is_set))
        self.assertEqual(closed, [1])
        send(id=2, stream=True)
        _, second = next(jobs)
        send(cancel=1)
        send(id=3)
        self.assertEqual(next(jobs), ({'id': 3}, None))
        self.assertFalse(second.is_set())
        pipe.put(None)
        self.assertEqual(list(jobs), [])

    def test_cancel_during_first_write_does_not_pull_another_chunk_or_report_empty(self):
        def source():
            yield chunk(.3, 5760, 3)
            self.fail('cancelled during emit')

        blocks = []
        self.assertIsNone(stream_pcm(source(), np, lambda i, _: blocks.append(i), lambda: bool(blocks)))
        self.assertEqual(blocks, [0])
        checks = iter((False, False, True))
        one = (c for c in [chunk(.3, 5760, 3)])
        self.assertIsNone(stream_pcm(one, np, lambda *_: self.fail('unexpected PCM'), lambda: next(checks, True)))

    def test_bad_or_silent_audio_never_starts_playback(self):
        for clip in [[], [chunk(.5)], [chunk(0, 5760)], [chunk(float('nan'), 5760)],
                     [chunk(.5, 5760, 300)], [chunk(.5, 48001)]]:
            with self.subTest(clip=clip), self.assertRaises(ValueError):
                stream_pcm((c for c in clip), np, lambda *_: self.fail('unexpected PCM'), lambda: False)


if __name__ == '__main__':
    unittest.main()
