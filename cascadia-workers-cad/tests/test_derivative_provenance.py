# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Cascadia PLM LLC

"""The Python converter's derivative provenance and supersede wiring.

The SQL itself lives in ``cascadia_worker_common.db.insert_derivative_file``
(the shared worker database layer); what this file pins is the wiring — every
GLB and STL the converter stores carries the source vault file id and its
version plus the converter identity/release, and every row the supersede rule
removed gets one ``derivative superseded old=... source=...`` job-log line.
The thumbnail is stored through the ordinary insert and is not part of the
supersede rule.

Nothing here touches geometry or a database: pythonocc, pika and psycopg are
stubbed when absent (same preamble as ``test_worker_claim.py``), and the
converter/storage/database calls are monkeypatched. That keeps the file
runnable on a checkout without the conda environment, which contains no
pythonocc.
"""

from __future__ import annotations

import importlib.util
import sys
import uuid
from types import ModuleType
from typing import Any, Optional
from unittest.mock import MagicMock

import pytest


class _StubModule(ModuleType):
    """A module that answers any attribute with a fresh MagicMock."""

    def __getattr__(self, name: str) -> Any:
        return MagicMock(name=f"{self.__name__}.{name}")


class _StubLoader:
    def is_package(self, fullname: str) -> bool:
        return True

    def create_module(self, spec: Any) -> ModuleType:
        return _StubModule(spec.name)

    def exec_module(self, module: ModuleType) -> None:
        pass


class _StubFinder:
    """Answers for one absent top-level package and everything beneath it."""

    def __init__(self, root: str) -> None:
        self._root = root
        self._prefix = f"{root}."

    def find_spec(
        self, fullname: str, path: Any = None, target: Any = None
    ) -> Any:
        if fullname != self._root and not fullname.startswith(self._prefix):
            return None
        return importlib.util.spec_from_loader(fullname, _StubLoader())


def _stub_if_absent(*roots: str) -> None:
    for root in roots:
        if importlib.util.find_spec(root) is None:
            sys.meta_path.append(_StubFinder(root))


_stub_if_absent("OCC", "numpy", "pika", "psycopg")

from cad_converter import worker  # noqa: E402 — must follow the stubs above
from cad_converter.models import (  # noqa: E402
    CadConversionPayload,
    ConversionOutput,
)
from cascadia_worker_common.models import VaultFileRecord  # noqa: E402

JOB_ID = "11111111-1111-4111-8111-111111111111"
SOURCE_FILE_ID = "22222222-2222-4222-8222-222222222222"
ITEM_ID = "33333333-3333-4333-8333-333333333333"
USER_ID = "44444444-4444-4444-8444-444444444444"


def test_glb_and_stl_carry_provenance_and_log_each_superseded_row(
    tmp_path, monkeypatch
):
    # The source bytes must exist: the worker resolves them under vault_root.
    vault_root = tmp_path / "vault"
    source_rel = "files/source.step"
    (vault_root / "files").mkdir(parents=True)
    (vault_root / source_rel).write_bytes(b"ISO-10303-21;\n")
    monkeypatch.setattr(worker.settings, "vault_root", str(vault_root))

    source = VaultFileRecord(
        id=SOURCE_FILE_ID,
        item_id=ITEM_ID,
        file_name="source.step",
        storage_path=source_rel,
        uploaded_by=USER_ID,
        applicability=None,
        file_version=7,
    )
    monkeypatch.setattr(worker, "get_vault_file", lambda _file_id: source)

    # The converter's outputs: real files on disk, no thumbnail (so the
    # thumbnail branch is not what this test is about).
    stl_path = tmp_path / "source.stl"
    stl_path.write_bytes(b"solid x\nendsolid x\n")
    glb_path = tmp_path / "source.glb"
    glb_path.write_bytes(b"glTF")
    monkeypatch.setattr(
        worker,
        "convert_single_with_colors",
        lambda *_args, **_kwargs: ConversionOutput(
            stl_path=str(stl_path),
            part_name="source",
            polygon_count=12,
            glb_path=str(glb_path),
            thumbnail_path=None,
        ),
    )

    inserted: list[tuple[str, dict]] = []

    def fake_insert_derivative(**kwargs):
        new_id = str(uuid.uuid4())
        inserted.append((new_id, kwargs))
        return new_id, [
            {
                "id": "old-row",
                "derivative_source_file_id": SOURCE_FILE_ID,
                "derivative_source_file_version": 6,
            }
        ]

    monkeypatch.setattr(worker, "insert_derivative_file", fake_insert_derivative)
    monkeypatch.setattr(
        worker, "insert_vault_file", lambda **_kwargs: str(uuid.uuid4())
    )
    monkeypatch.setattr(worker, "update_job_progress", lambda *_a, **_k: None)
    logs: list[tuple[str, str, Optional[dict]]] = []
    monkeypatch.setattr(
        worker,
        "add_job_log",
        lambda _job_id, level, message, data=None: logs.append(
            (level, message, data)
        ),
    )

    worker._execute_conversion(
        JOB_ID,
        CadConversionPayload(
            vaultFileId=SOURCE_FILE_ID, itemId=ITEM_ID, userId=USER_ID
        ),
    )

    # One derivative row per stored format (GLB + STL by default), each with
    # the source file/version and the converter identity/release.
    assert len(inserted) == 2
    names = {kwargs["file_name"] for _id, kwargs in inserted}
    assert names == {"source.glb", "source.stl"}
    for _file_id, kwargs in inserted:
        assert kwargs["derivative_source_file_id"] == SOURCE_FILE_ID
        assert kwargs["derivative_source_file_version"] == 7
        assert kwargs["derivative_converter"] == "pythonocc-core"
        assert kwargs["derivative_converter_version"] == worker.CONVERTER_VERSION

    # One log line per removed row per format.
    supersede_lines = [
        message
        for _level, message, _data in logs
        if message.startswith("derivative superseded ")
    ]
    assert len(supersede_lines) == 2
    for message in supersede_lines:
        assert message == (
            "derivative superseded old=old-row source=%s@6" % SOURCE_FILE_ID
        )


def test_supersede_log_says_unknown_for_a_pre_provenance_row():
    assert (
        worker._derivative_source_label(
            {"derivative_source_file_id": None, "derivative_source_file_version": None}
        )
        == "unknown"
    )
    assert (
        worker._derivative_source_label(
            {
                "derivative_source_file_id": SOURCE_FILE_ID,
                "derivative_source_file_version": 3,
            }
        )
        == f"{SOURCE_FILE_ID}@3"
    )
