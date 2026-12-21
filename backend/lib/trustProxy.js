/**
 * Decide which peers Express may trust to report the client's address in
 * X-Forwarded-For.
 *
 * The rate limiters key on that address, so trusting a peer that is not a
 * proxy lets any client choose its own key and escape every limit.
 *
 * TRUST_PROXY, when set, wins: a hop count ("1"), "true"/"false", or any value
 * Express accepts ("loopback", a subnet list).
 *
 * Unset, production trusts only a proxy on the same machine ("loopback"). A hub
 * that phones reach directly over the shop's wifi then ignores the header, and
 * nginx running on the hub machine still reports real client addresses. A
 * proxy on another host (Railway, a cloud load balancer) needs TRUST_PROXY set
 * explicitly; the Dockerfile sets 1. Outside production nothing is trusted.
 */
function resolveTrustProxy(env = process.env) {
  const raw = env.TRUST_PROXY;
  if (raw !== undefined && raw !== '') {
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true') return true;
    if (/^\d+$/.test(raw)) return Number(raw);
    return raw;
  }
  return env.NODE_ENV === 'production' ? 'loopback' : false;
}

module.exports = { resolveTrustProxy };
