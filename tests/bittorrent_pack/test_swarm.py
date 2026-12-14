from __future__ import annotations

from types import SimpleNamespace

import libtorrent as lt

from features.bittorrent_pack.swarm import TrackerStatus, toSourceTrackers, toTorrentMeta, toTracker

NO_ERROR = {"category": "system", "value": 0}


def buildEntry(fails=0, startSent=False, updating=False, complete=-1, incomplete=-1, message="", error=NO_ERROR):
    return {"fails": fails, "start_sent": startSent, "updating": updating, "scrape_complete": complete,
            "scrape_incomplete": incomplete, "message": message, "last_error": error}


def buildTracker(*endpoints):
    return {"url": "udp://tracker.example:1337", "fails": 2, "scrape_complete": -1,
            "endpoints": [{"info_hashes": [entry, buildEntry()]} for entry in endpoints]}


def test_to_tracker_reports_working_or_error():
    working = toTracker(buildTracker(
        buildEntry(fails=2, error={"category": "libtorrent", "value": 180}),
        buildEntry(startSent=True, complete=285, incomplete=36),
        buildEntry(fails=2, error={"category": "system", "value": 49}),
    ))
    assert (working.status, working.seeds, working.leeches, working.message) == (TrackerStatus.WORKING, 285, 36, "")

    failed = toTracker(buildTracker(buildEntry(fails=2, error={"category": "libtorrent", "value": 180})))
    assert failed.status == TrackerStatus.ERROR
    assert failed.message == "skipping tracker announce (unreachable)"

    withMessage = toTracker(buildTracker(
        buildEntry(fails=1, message="Operation canceled", error={"category": "system", "value": 89})
    ))
    assert withMessage.message == "Operation canceled"
    assert toTracker(buildTracker(buildEntry(updating=True))).status == TrackerStatus.UPDATING
    assert toTracker(buildTracker(buildEntry())).status == TrackerStatus.NOT_CONTACTED


def test_to_sources_counts_peers_and_respects_private():
    peers = [SimpleNamespace(source=lt.peer_info.dht), SimpleNamespace(source=lt.peer_info.dht | lt.peer_info.pex)]

    dht, pex, lsd = toSourceTrackers(peers, isDhtEnabled=True, isLsdEnabled=False, isPrivate=False)
    assert (dht.status, dht.peers) == (TrackerStatus.WORKING, 2)
    assert (pex.status, pex.peers) == (TrackerStatus.WORKING, 1)
    assert lsd.status == TrackerStatus.DISABLED

    assert all(row.status == TrackerStatus.DISABLED
               for row in toSourceTrackers(peers, isDhtEnabled=True, isLsdEnabled=True, isPrivate=True))


def test_to_torrent_details(tmp_path):
    (tmp_path / "a.bin").write_bytes(b"x" * 40000)
    torrent = lt.create_torrent(lt.list_files(str(tmp_path / "a.bin")), piece_size=16384)
    torrent.set_comment("hello")
    torrent.set_creator("ghost")
    torrent.set_priv(True)
    lt.set_piece_hashes(torrent, str(tmp_path))

    meta = toTorrentMeta(lt.bencode(torrent.generate()))

    assert (meta.comment, meta.creator, meta.pieceCount, meta.pieceSize, meta.isPrivate) == ("hello", "ghost", 3, 16384, True)
    assert len(meta.infoHashV1) == 40
