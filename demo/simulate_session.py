"""
Runs the exact 65-minute JWT-authentication session from Table 1.1 /
Figure 5.2 of the Review I report, using REAL connectors:

  - a real Git repo is created and committed to (GitConnector reads real
    commit history)
  - real files are created/edited on disk (FilesystemConnector watches
    them with watchdog)
  - VS Code "cursor position" / Chrome "doc tabs" events are emitted
    through ManualConnector (same schema; see connectors/manual_connector.py
    for why)

Then the Memory Formation Engine segments the resulting event stream
into episodes, the graph + vector stores are populated, and the
Reasoning Engine answers the two questions the report calls out in
3.3: "why did X change?" and "what was I doing?"
"""
import os
import shutil
import subprocess
import time
from datetime import datetime, timedelta

import git

from collector.event_bus import EventBus
from connectors.git_connector import GitConnector
from connectors.filesystem_connector import FilesystemConnector
from connectors.manual_connector import ManualConnector
from memory.episode_segmentation import MemoryFormationEngine
from graph.graph_store import GraphStore
from retrieval.vector_search import VectorStore
from retrieval.reasoning_engine import ReasoningEngine
from storage.timeline_store import TimelineStore

REPO_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "demo", "_sandbox_repo")


def build_sandbox_repo():
    if os.path.exists(REPO_DIR):
        shutil.rmtree(REPO_DIR)
    os.makedirs(REPO_DIR)
    repo = git.Repo.init(REPO_DIR)
    repo.git.checkout("-b", "feature/auth")
    with repo.config_writer() as cw:
        cw.set_value("user", "name", "Alex")
        cw.set_value("user", "email", "alex@example.com")
    return repo


def write_file(path, content):
    with open(path, "w") as f:
        f.write(content)


def run():
    bus = EventBus()
    fs_events_captured = []
    bus.subscribe(lambda e: fs_events_captured.append(e))

    repo = build_sandbox_repo()
    git_conn = GitConnector(REPO_DIR, project_name="GraphMemOS-demo", bus=bus)
    manual = ManualConnector(bus)

    fs_connector = FilesystemConnector(REPO_DIR, "GraphMemOS-demo", bus)
    fs_connector.start()
    time.sleep(0.3)  # let the observer thread attach

    # Real wall-clock time throughout, so scripted VS Code/Chrome events
    # and REAL filesystem/git events land in the same temporal window —
    # exactly what the Temporal Similarity term (Section 4.3) is scoring.
    # Compressed to seconds instead of the report's 65 real minutes; the
    # decay function's shape is what's being demonstrated, not the clock.
    now = lambda: datetime.now()

    # opened VS Code / opened auth.py
    manual.vscode_file_opened("GraphMemOS-demo", "auth.py", timestamp=now())
    time.sleep(0.4)

    # real file created on disk
    write_file(f"{REPO_DIR}/auth.py", "# auth module\n")
    time.sleep(0.4)

    # read FastAPI JWT docs (Chrome tab)
    manual.chrome_tab_opened("GraphMemOS-demo",
                              url="https://fastapi.tiangolo.com/jwt",
                              title="FastAPI JWT documentation",
                              timestamp=now())
    time.sleep(0.4)

    # real edit to auth.py
    write_file(f"{REPO_DIR}/auth.py", "# auth module\ndef create_jwt(): ...\n")
    time.sleep(0.4)
    manual.vscode_file_changed("GraphMemOS-demo", "auth.py", timestamp=now())
    time.sleep(0.4)

    # tests run, fail
    manual.vscode_test_run("GraphMemOS-demo", passed=False, timestamp=now())
    time.sleep(0.4)

    # opened Postgres docs
    manual.chrome_tab_opened("GraphMemOS-demo",
                              url="https://www.postgresql.org/docs/",
                              title="PostgreSQL documentation",
                              timestamp=now())
    time.sleep(0.4)

    # real edit to database.py
    write_file(f"{REPO_DIR}/database.py", "# db module\nDATABASE_URL = 'postgresql://...'\n")
    time.sleep(0.4)
    manual.vscode_file_changed("GraphMemOS-demo", "database.py", timestamp=now())
    time.sleep(0.4)

    # tests pass
    manual.vscode_test_run("GraphMemOS-demo", passed=True, timestamp=now())
    time.sleep(0.4)

    # real git commit
    repo.git.add(A=True)
    repo.index.commit("Implement JWT authentication with DB fix")
    time.sleep(0.3)

    fs_connector.stop()
    git_conn.poll_commits()  # reads REAL commit history back out of .git

    # --- a second, UNRELATED episode, hours later, to prove the engine
    # actually detects boundaries and doesn't just lump everything together
    later = now() + timedelta(hours=3)
    manual.vscode_file_opened("GraphMemOS-demo", "README.md", timestamp=later)
    manual.vscode_file_changed("GraphMemOS-demo", "README.md",
                                timestamp=later + timedelta(minutes=2))

    all_events = bus.all_events()
    print(f"\n[1] Captured {len(all_events)} real+scripted events "
          f"({sum(1 for e in all_events if e.connector in ('filesystem','git'))} "
          f"from real filesystem/git activity)\n")
    for e in all_events:
        print(f"  {e.timestamp.strftime('%H:%M:%S')}  [{e.connector:10s}] "
              f"{e.event_type:16s} {e.summary}")

    # ---- Memory Formation Engine ----------------------------------
    engine = MemoryFormationEngine()
    episodes = engine.segment(all_events)
    print(f"\n[2] Memory Formation Engine segmented into {len(episodes)} episode(s):\n")
    for ep in episodes:
        print(f"  {ep.episode_id}: {ep.goal}")
        if ep.problem:
            print(f"    problem:    {ep.problem}")
        if ep.resolution:
            print(f"    resolution: {ep.resolution}")
        print(f"    result:     {ep.result}")

    # ---- storage -----------------------------------------------------
    timeline = TimelineStore()
    timeline.insert_many(all_events)

    graph = GraphStore()
    for ep in episodes:
        graph.add_episode(ep)
    graph.link_sequential_episodes(episodes)

    vectors = VectorStore()
    vectors.upsert(episodes)

    print(f"\n[3] Persisted: {timeline.count()} timeline rows, "
          f"{graph.node_count()} graph nodes / {graph.edge_count()} edges, "
          f"{len(episodes)} vectors indexed")

    # ---- reasoning ----------------------------------------------------
    reasoning = ReasoningEngine(graph, vectors, episodes)
    print("\n[4] Q&A grounded in retrieved memory:\n")
    for question in ["why did I change database.py?", "what was I doing?"]:
        result = reasoning.answer(question)
        print(f"  Q: {question}")
        print(f"  A: {result['answer']}")
        print(f"     (matched {result['matched_episode']}, "
              f"similarity={result['similarity']}, "
              f"grounded in {len(result['grounded_in'])} graph nodes)\n")

    return {
        "events": all_events,
        "episodes": episodes,
        "timeline": timeline,
        "graph": graph,
        "vectors": vectors,
    }


if __name__ == "__main__":
    run()
