// Shared live state + pub/sub for views (stream events, stats, health).
const subs = {};
export const app = {
  health: null,          // last /health reply, or null when unreachable
  backendOk: false,
  streamConnected: false,
  stats: null,
  connectors: null,
  frontmost: null,
};
export function on(topic, fn) {
  (subs[topic] = subs[topic] || new Set()).add(fn);
  return () => subs[topic].delete(fn);
}
export function emit(topic, payload) {
  (subs[topic] || []).forEach((fn) => { try { fn(payload); } catch (e) { console.error(e); } });
}
