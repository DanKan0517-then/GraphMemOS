"""
Graph store (Section 5.2/5.3). Production target is Neo4j + Cypher.
Here it's backed by NetworkX so it runs with zero external services —
the public methods (add_episode, link, traverse_from) are the contract
a real Neo4jGraphStore would implement identically, so swapping the
backend later doesn't touch any caller.
"""
import networkx as nx
from memory.episode_segmentation import Episode


class GraphStore:
    def __init__(self):
        self.g = nx.MultiDiGraph()

    def add_episode(self, ep: Episode):
        self.g.add_node(ep.episode_id, kind="Episode", goal=ep.goal,
                         problem=ep.problem, resolution=ep.resolution,
                         result=ep.result, start=ep.start, end=ep.end)

        # Episode -> Project
        projects = {e.project for e in ep.events if e.project}
        for project in projects:
            project_id = f"project:{project}"
            self.g.add_node(project_id, kind="Project", name=project)
            self.g.add_edge(ep.episode_id, project_id, relation="PART_OF")

        # Episode -> File
        for f in ep.files_touched:
            node_id = f"file:{f}"
            self.g.add_node(node_id, kind="File", path=f)
            self.g.add_edge(ep.episode_id, node_id, relation="TOUCHES")

        # Episode -> Browser Resource (real Chrome tab activity)
        browser_events = [e for e in ep.events if e.connector in ("chrome", "brave")]
        for e in browser_events:
            url = e.metadata.get("url")
            resource_id = f"resource:{url or e.event_id}"
            self.g.add_node(resource_id, kind="BrowserResource", title=e.summary, url=url)
            self.g.add_edge(ep.episode_id, resource_id, relation="VISITED")

        # Episode -> Terminal Command (real shell activity)
        terminal_events = [e for e in ep.events if e.connector == "terminal"]
        for e in terminal_events:
            cmd_id = f"command:{e.event_id}"
            self.g.add_node(cmd_id, kind="TerminalCommand", command=e.summary,
                             exit_code=e.metadata.get("exit_code"))
            self.g.add_edge(ep.episode_id, cmd_id, relation="RAN")

        if ep.problem:
            prob_id = f"problem:{ep.episode_id}"
            self.g.add_node(prob_id, kind="Problem", text=ep.problem)
            self.g.add_edge(ep.episode_id, prob_id, relation="HAD_PROBLEM")
            if ep.resolution:
                res_id = f"resolution:{ep.episode_id}"
                self.g.add_node(res_id, kind="Resolution", text=ep.resolution)
                self.g.add_edge(prob_id, res_id, relation="RESOLVED_BY")

        # Episode -> Git Commit
        commit_events = [e for e in ep.events if e.event_type == "commit_created"]
        for c in commit_events:
            commit_id = f"commit:{c.metadata.get('sha', c.event_id)}"
            self.g.add_node(commit_id, kind="Commit", message=c.summary,
                             sha=c.metadata.get("sha"))
            self.g.add_edge(ep.episode_id, commit_id, relation="CLOSED_BY")

        # Episode -> Outcome
        if ep.result:
            outcome_id = f"outcome:{ep.episode_id}"
            self.g.add_node(outcome_id, kind="Outcome", text=ep.result)
            self.g.add_edge(ep.episode_id, outcome_id, relation="RESULTED_IN")

    def link_sequential_episodes(self, episodes):
        for a, b in zip(episodes, episodes[1:]):
            self.g.add_edge(a.episode_id, b.episode_id, relation="FOLLOWED_BY")

    def traverse_from(self, episode_id, depth=2):
        """Return the subgraph reachable from an episode node within
        `depth` hops — what the Reasoning Engine calls in Section 4.4
        step (2). Doesn't follow FOLLOWED_BY: that edge sequences
        episodes for timeline browsing, not evidence grounding — a
        query answered from episode A shouldn't cite artifacts that
        actually belong to episode B just because B came right after."""
        nodes = {episode_id}
        frontier = {episode_id}
        for _ in range(depth):
            next_frontier = set()
            for n in frontier:
                for _, target, data in self.g.out_edges(n, data=True):
                    if data.get("relation") != "FOLLOWED_BY":
                        next_frontier.add(target)
            nodes |= next_frontier
            frontier = next_frontier
        return self.g.subgraph(nodes)

    def node_count(self):
        return self.g.number_of_nodes()

    def edge_count(self):
        return self.g.number_of_edges()
