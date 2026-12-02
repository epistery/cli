// `epistery watch` — stay subscribed to every session this device belongs to and
// print one line per live event. The point is that an agent (a Claude Code
// session, a robot, a house hub) can WAKE on activity instead of polling.
//
// HOW IT CONNECTS. The host's live channel is the content socket at /ws
// (console lib/content-socket.mjs). It proves the caller's identity ONCE, at the
// upgrade, from the `_epistery` session cookie — a Bot header is not read there
// (checked 2026-12-02: a member's Bot-signed upgrade is answered "declined: not a
// member"). So this command does what `curl --session` does: the key exchange,
// then the cookie on the upgrade. Each `sub` is then admitted on the chain's word
// (sessions.roleOf), and the server says so: { type:'sub', status }.
//
// WHAT IT PRINTS. Metadata only. Event payloads are ciphertext (the host is
// blind); read the content itself through the member bridge (`epistery mcp`).
//
// WHAT IT DOES NOT DO. No polling fallback and no content cache: a watcher is a
// doorbell. On any close it re-keys (a fresh key exchange, so an expired cookie
// cannot wedge it) and re-subscribes, with capped backoff.
import { appendFileSync } from "fs";
import { CliWallet } from "epistery";
import WebSocket from "ws";

const short = (a) => (typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || "?");

/** Parse `epistery watch` arguments. */
export function parseWatchArgs(args) {
  const o = { domain: null, url: null, sessions: [], json: false, inbox: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-w" || a === "--wallet") o.domain = args[++i];
    else if (a === "-s" || a === "--session") o.sessions.push(String(args[++i]).toLowerCase());
    else if (a === "--json") o.json = true;
    else if (a === "--inbox") o.inbox = args[++i];
    else if (!a.startsWith("-") && !o.url) o.url = a;
    else throw new Error(`Unknown option: ${a}`);
  }
  return o;
}

/**
 * One socket message → one record, or null for chatter we do not report.
 * `rooms` maps a lowercased session id to its name. Pure, so it is tested.
 */
export function eventRecord(msg, rooms = {}) {
  if (!msg || typeof msg !== "object") return null;
  const sid = String(msg.sessionId || msg.session || "").toLowerCase();
  const room = rooms[sid] || msg.sessionId || msg.session || null;
  if (msg.type === "sub") {
    return { kind: "watch", status: msg.status, room, session: sid || null, reason: msg.reason || null };
  }
  if (!msg.type) return null;
  const from = msg.post?.from || msg.comment?.from || msg.entry?.uploadedBy || msg.from || null;
  return {
    kind: "event",
    type: msg.type,
    room,
    session: sid || null,
    post: msg.postId ?? msg.post?.id ?? null,
    comment: msg.comment?.id ?? null,
    file: msg.entry ? (msg.entry.name || msg.entry.id || null) : null,
    from,
  };
}

/** The human line for a record. */
export function formatRecord(r) {
  if (!r) return null;
  if (r.kind === "watch") return `WATCH ${r.status} ${r.room}${r.reason ? ` (${r.reason})` : ""}`;
  return [
    `EVENT ${r.type}`,
    `room=${r.room}`,
    r.post != null ? `post=${r.post}` : null,
    r.comment != null ? `comment=${r.comment}` : null,
    r.file ? `file=${r.file}` : null,
    `from=${short(r.from)}`,
  ].filter(Boolean).join(" ");
}

export async function performWatch(rawArgs) {
  const o = parseWatchArgs(rawArgs);
  const wallet = await CliWallet.load(o.domain);
  const base = (o.url ? new URL(o.url) : new URL(`https://${wallet.getDomain()}`));
  const baseUrl = `${base.protocol}//${base.host}`;
  const wsUrl = `${base.protocol === "http:" ? "ws" : "wss"}://${base.host}/ws`;
  const emit = (r) => {
    if (!r) return;
    const stamped = { ts: new Date().toISOString(), ...r };
    if (o.inbox) appendFileSync(o.inbox, JSON.stringify(stamped) + "\n");
    process.stdout.write((o.json ? JSON.stringify(stamped) : `${stamped.ts} ${formatRecord(r)}`) + "\n");
  };
  const note = (s) => process.stderr.write(`[epistery watch] ${s}\n`);

  let backoff = 1000;
  let fresh = false;   // after a failure, re-key rather than reuse a saved cookie
  const retry = (why) => {
    note(`${why}; retrying in ${Math.round(backoff / 1000)}s`);
    fresh = true;
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 60000);
  };

  async function cookie() {
    let s = fresh ? null : await wallet.getSession(baseUrl);
    if (!s) { await wallet.performKeyExchange(baseUrl); s = await wallet.getSession(baseUrl); }
    if (!s?.cookie) throw new Error("no session cookie from the key exchange");
    return s.cookie;
  }

  async function connect() {
    let c, sessions;
    try {
      c = await cookie();
      const r = await fetch(`${baseUrl}/api/sessions`, { headers: { Accept: "application/json", Cookie: `_epistery=${c}` } });
      if (!r.ok) throw new Error(`/api/sessions HTTP ${r.status}`);
      sessions = (await r.json()).sessions || [];
    } catch (e) {
      return retry(e.message);
    }
    const want = sessions.filter((s) => !o.sessions.length || o.sessions.includes(String(s.id).toLowerCase()));
    if (!want.length) note(o.sessions.length ? "none of the requested sessions are yours" : "this device belongs to no sessions yet");
    const rooms = Object.fromEntries(want.map((s) => [String(s.id).toLowerCase(), s.name || s.id]));
    const ws = new WebSocket(wsUrl, { headers: { Cookie: `_epistery=${c}` } });
    let ping;
    ws.on("open", () => {
      backoff = 1000;
      fresh = false;
      for (const s of want) ws.send(JSON.stringify({ type: "sub", owner: s.owner, session: s.id }));
      ping = setInterval(() => ws.readyState === 1 && ws.ping(), 30000);
    });
    ws.on("message", (raw) => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      emit(eventRecord(m, rooms));
    });
    ws.on("error", (e) => note(`socket error: ${e.message}`));
    ws.on("close", (code) => { clearInterval(ping); retry(`socket closed (${code})`); });
  }

  note(`${wallet.address} watching ${wsUrl}`);
  await connect();
  await new Promise(() => {});   // run until killed
}
