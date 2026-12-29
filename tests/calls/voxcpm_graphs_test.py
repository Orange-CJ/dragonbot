"""Exercise VoxCPM's graph setup with no installed models or CUDA driver."""
import os
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch

root = Path(__file__).resolve().parents[2]
entry = root / 'voice' / 'live-voxcpm.py'


class VoxGraphsTest(unittest.TestCase):
    def setUp(self):
        self.torch = Mock()
        self.torch.cuda.is_available.return_value = True
        self.torch.cuda.mem_get_info.return_value = (0, 8192 * 1024**2)
        self.vox = Mock()
        self.model = self.vox.VoxCPM.from_pretrained.return_value
        self.model.tts_model.sample_rate = 48000
        self.model.tts_model.generate_with_prompt_cache.return_value = (MagicMock(), None, None)
        self.graphs = Mock()

    def speak(self, *flags):
        runtime = Mock()
        runtime.encode.return_value = {}
        modules = {'torch': self.torch, 'numpy': Mock(), 'soundfile': Mock(),
                   'voxcpm': self.vox, 'voxcpm.model': self.vox.model,
                   'voxcpm.model.voxcpm2': self.vox.model.voxcpm2, 'vox_graphs': self.graphs}
        with patch.dict(sys.modules, modules), patch.dict(os.environ, ASTRA_TTS_LANGUAGE='zh'), \
                patch.object(sys, 'argv', [str(entry), str(root), *flags]), \
                patch.object(sys, 'path', sys.path.copy()), patch.object(os, 'chdir'):
            worker = runpy.run_path(str(entry), init_globals={'tts_runtime': runtime})
            synth = worker['start']()
            return synth('你回来啦，今天也辛苦了。')['accelerated']

    def test_attempts_graphs_without_querying_free_memory(self):
        self.assertTrue(self.speak('--accelerated'))
        self.graphs.install.assert_called_once_with(self.model)
        self.torch.cuda.mem_get_info.assert_not_called()

    def test_explicit_plain_mode_skips_graphs(self):
        self.assertFalse(self.speak())
        self.graphs.install.assert_not_called()

    def test_failed_graph_setup_keeps_the_plain_worker(self):
        self.graphs.install.side_effect = RuntimeError('CUDA out of memory')
        self.assertFalse(self.speak('--accelerated'))
        self.graphs.install.assert_called_once_with(self.model)


if __name__ == '__main__':
    unittest.main()
