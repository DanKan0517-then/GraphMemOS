"""
Vector store (Section 5.2). Production target is Qdrant with
Sentence-Transformer embeddings. This environment has no route to
download a pretrained embedding model, so it's backed by TF-IDF —
paraphrase-tolerance is weaker, but the interface (upsert/search) is
identical to what a QdrantVectorStore would expose, so swapping the
embedding backend later is a one-file change.
"""
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity
from memory.episode_segmentation import Episode


class VectorStore:
    def __init__(self):
        self._vectorizer = TfidfVectorizer(stop_words="english")
        self._episode_ids = []
        self._texts = []
        self._matrix = None

    def _episode_text(self, ep: Episode) -> str:
        parts = [ep.goal, ep.problem, ep.resolution, ep.result]
        parts += [e.summary for e in ep.events]
        return " ".join(p for p in parts if p)

    def upsert(self, episodes):
        self._episode_ids = [ep.episode_id for ep in episodes]
        self._texts = [self._episode_text(ep) for ep in episodes]
        if self._texts:
            self._matrix = self._vectorizer.fit_transform(self._texts)

    def search(self, query: str, top_k=3):
        if self._matrix is None or not self._texts:
            return []
        q_vec = self._vectorizer.transform([query])
        sims = cosine_similarity(q_vec, self._matrix)[0]
        ranked = sorted(zip(self._episode_ids, sims), key=lambda x: -x[1])
        return ranked[:top_k]
