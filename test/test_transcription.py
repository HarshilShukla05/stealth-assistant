import io
import struct
import unittest
import wave
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from transcription.worker import make_transcriber, read_pcm


def make_wav(values, rate=16000):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as stream:
        stream.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        stream.writeframes(struct.pack(f"<{len(values)}h", *values))
    return buffer.getvalue()


class TranscriptionTests(unittest.TestCase):
    def test_faster_whisper_receives_samples_instead_of_a_file(self):
        with patch("faster_whisper.WhisperModel") as model:
            model.return_value.transcribe.return_value = (iter([SimpleNamespace(text=" a question ")]), None)
            decode, device, _ = make_transcriber("faster-whisper", "cpu", "base", None)
            samples = read_pcm(make_wav([-32768, 0, 16384, 32767]))
            self.assertEqual(decode(samples), "a question")
        supplied = model.return_value.transcribe.call_args.args[0]
        self.assertEqual(device, "cpu")
        self.assertEqual(supplied.dtype, np.float32)
        np.testing.assert_array_equal(supplied, [-1, 0, 0.5, 32767 / 32768])

    def test_empty_truncated_or_wrong_rate_audio_is_rejected(self):
        inputs = [make_wav([]), make_wav([0, 1])[:-1], make_wav([0, 1], rate=8000)]
        for recording in inputs:
            with self.subTest(recording=recording), self.assertRaises(ValueError):
                read_pcm(recording)


if __name__ == "__main__":
    unittest.main()
