import os
import sys
import types
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import utils


def _importable(name):
    try:
        __import__(name)
        return True
    except ImportError:
        return False


def _install_heavy_import_stubs():
    """Stub third-party deps so model_downloader imports in a minimal test env."""
    if _importable("huggingface_hub") and _importable("requests"):
        return
    if "psutil" not in sys.modules:
        psutil = types.ModuleType("psutil")
        common = types.ModuleType("psutil._common")
        common.bytes2human = lambda n: str(n)
        psutil._common = common
        sys.modules["psutil"] = psutil
        sys.modules["psutil._common"] = common
    if "requests" not in sys.modules:
        sys.modules["requests"] = types.ModuleType("requests")
    if "huggingface_hub" not in sys.modules:
        hub = types.ModuleType("huggingface_hub")
        hub.HfFileSystem = object
        hub.hf_hub_url = lambda **kwargs: ""
        hub.model_info = lambda *args, **kwargs: None
        sys.modules["huggingface_hub"] = hub


class TestHFChunkHttpOk(unittest.TestCase):
    def test_fresh_expect_200_only(self):
        self.assertTrue(utils.hf_chunk_http_ok(200, 0))
        self.assertFalse(utils.hf_chunk_http_ok(206, 0))

    def test_resume_accepts_200_and_206(self):
        self.assertTrue(utils.hf_chunk_http_ok(200, 1))
        self.assertTrue(utils.hf_chunk_http_ok(206, 1))
        self.assertFalse(utils.hf_chunk_http_ok(404, 1))


class TestMoveToDesiredPositionFlatStructure(unittest.TestCase):
    """Reactor (faceswap/facerestore) models must land as a single flat *file*
    named "<owner>---<repo>---<file>", not a directory containing that file.
    Regression test for the reactor node failing with
    "model_file ...inswapper_128.onnx should be a file".
    """

    def _make_downloader(self, save_path, repo_id):
        _install_heavy_import_stubs()
        import model_downloader

        dl = model_downloader.HFPlaygroundDownloader.__new__(
            model_downloader.HFPlaygroundDownloader
        )
        dl.repo_id = repo_id
        dl.save_path = save_path
        dl.save_path_tmp = os.path.join(save_path, "tmp")
        os.makedirs(dl.save_path_tmp, exist_ok=True)
        return dl

    def test_insightface_model_becomes_flat_file(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            save_path = os.path.join(tmp, "insightface")
            os.makedirs(save_path)
            repo_id = "Aitrepreneur/insightface/inswapper_128.onnx"
            dl = self._make_downloader(save_path, repo_id)
            # Simulate the downloaded file sitting in the tmp staging dir.
            with open(os.path.join(dl.save_path_tmp, "inswapper_128.onnx"), "wb") as f:
                f.write(b"weights")

            dl.move_to_desired_position()

            flat = os.path.join(
                save_path, "Aitrepreneur---insightface---inswapper_128.onnx"
            )
            self.assertTrue(os.path.isfile(flat), "flat name must be a file")
            self.assertFalse(os.path.exists(dl.save_path_tmp))

    def test_stale_directory_is_replaced_by_file(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            save_path = os.path.join(tmp, "insightface")
            os.makedirs(save_path)
            repo_id = "Aitrepreneur/insightface/inswapper_128.onnx"
            flat = os.path.join(
                save_path, "Aitrepreneur---insightface---inswapper_128.onnx"
            )
            # An earlier broken download left the flat name as a *directory*.
            os.makedirs(flat)
            with open(os.path.join(flat, "inswapper_128.onnx"), "wb") as f:
                f.write(b"stale")

            dl = self._make_downloader(save_path, repo_id)
            with open(os.path.join(dl.save_path_tmp, "inswapper_128.onnx"), "wb") as f:
                f.write(b"weights")

            dl.move_to_desired_position()

            self.assertTrue(os.path.isfile(flat))
            with open(flat, "rb") as f:
                self.assertEqual(f.read(), b"weights")


class _FakeResponse:
    def __init__(self, status_code, chunks):
        self.status_code = status_code
        self._chunks = chunks

    def iter_content(self, chunk_size):
        yield from self._chunks

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class TestDownloadCompletion(unittest.TestCase):
    """A turn loads its model the moment the download reports "completed", so that
    report has to mean every file is whole and in place. A stopped download (a second
    download request stops the running one) used to report completion anyway, and the
    turn failed with "Model file not found" while the files sat in the tmp folder.
    """

    def _make_downloader(self, tmp):
        _install_heavy_import_stubs()
        import queue
        from threading import Lock

        import model_downloader

        dl = model_downloader.HFPlaygroundDownloader.__new__(
            model_downloader.HFPlaygroundDownloader
        )
        dl.repo_id = "owner/repo/model.gguf"
        dl.save_path = tmp
        dl.save_path_tmp = os.path.join(tmp, model_downloader.getTmpPath(dl.repo_id))
        os.makedirs(dl.save_path_tmp)
        dl.file_queue = queue.Queue()
        dl.thread_lock = Lock()
        dl.download_size = 0
        dl.error = None
        dl.hf_token = None
        dl.on_download_progress = None
        self.reports = []
        dl.on_download_completed = lambda repo_id, error: self.reports.append(
            (error, os.path.exists(os.path.join(tmp, "owner---repo", "model.gguf")))
        )
        return dl, model_downloader

    def _write_staged_file(self, dl):
        with open(os.path.join(dl.save_path_tmp, "model.gguf"), "wb") as f:
            f.write(b"weights")

    def test_a_stopped_download_reports_nothing_and_keeps_its_files(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            dl, _ = self._make_downloader(tmp)
            self._write_staged_file(dl)
            dl.file_queue.put("pending")

            def stopped_worker():
                dl.download_stop = True

            dl.download_model_file = stopped_worker
            dl.multiple_thread_download(thread_count=1)

            self.assertEqual(self.reports, [])
            self.assertTrue(
                os.path.isfile(os.path.join(dl.save_path_tmp, "model.gguf"))
            )

    def test_completion_is_reported_once_the_files_are_in_place(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            dl, _ = self._make_downloader(tmp)
            self._write_staged_file(dl)
            dl.multiple_thread_download(thread_count=1)

            self.assertEqual(self.reports, [(None, True)])

    def test_a_stream_that_ends_short_is_resumed(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            dl, model_downloader = self._make_downloader(tmp)
            target = os.path.join(dl.save_path_tmp, "model.gguf")
            item = model_downloader.HFDownloadItem("model.gguf", 6, "url", 0, target)
            dl.file_queue.put(item)
            responses = [_FakeResponse(200, [b"abc"]), _FakeResponse(206, [b"def"])]
            ranges = []

            def init_download(file):
                ranges.append(file.disk_file_size)
                return responses.pop(0), open(target, "ab")

            dl.init_download = init_download
            dl.download_stop = False
            dl.download_model_file()

            self.assertIsNone(dl.error)
            self.assertEqual(ranges, [0, 3])
            with open(target, "rb") as f:
                self.assertEqual(f.read(), b"abcdef")


if __name__ == "__main__":
    unittest.main()
