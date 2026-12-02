// `epistery watch` turns socket messages into lines; the parsing is pure, so it is tested here.
//   npm test
import { eventRecord, formatRecord, parseWatchArgs } from "../watch.mjs";

let failures = 0;
const check = (c, m) => (c ? console.log("  ok  : " + m) : (console.log("  FAIL: " + m), failures++));
const S = "0xFF2fc93701Acae5dC84Bbc30052Fe0e7e08890ee";
const rooms = { [S.toLowerCase()]: "steven_machine" };
const PC = "0x131416E9736A96a909331742C58862fF45Fa4Ee6";

// A real new-comment frame as the content socket sent it on 2026-12-02 (ciphertext trimmed).
const comment = { type: "new-comment", sessionId: S, postId: 3, comment: { id: 1, from: PC, timestamp: 1796178929415, epoch: 6, iv: "0x8e0c", ciphertext: "0x3fae" } };
const r = eventRecord(comment, rooms);
check(r.kind === "event" && r.type === "new-comment" && r.room === "steven_machine" && r.post === 3 && r.comment === 1 && r.from === PC, "a new-comment frame names room, post, comment and sender");
check(formatRecord(r) === "EVENT new-comment room=steven_machine post=3 comment=1 from=0x1314…4Ee6", "the text line is stable");
check(!JSON.stringify(r).includes("3fae"), "ciphertext never reaches the output");

const post = eventRecord({ type: "new-post", sessionId: S, post: { id: 5, from: PC } }, rooms);
check(post.post === 5 && post.comment === null, "a new-post frame carries its post id");

const file = eventRecord({ type: "files-entry-created", sessionId: S, entry: { id: "602f", name: "mac-t3.md", uploadedBy: PC } }, rooms);
check(formatRecord(file) === "EVENT files-entry-created room=steven_machine file=mac-t3.md from=0x1314…4Ee6", "a file event names the file");

check(formatRecord(eventRecord({ type: "sub", session: S, status: "declined", reason: "not a member" }, rooms)) === "WATCH declined steven_machine (not a member)", "a declined subscription is reported with its reason");
check(eventRecord({ hello: 1 }) === null && eventRecord("x") === null, "frames with no type are ignored");
check(eventRecord({ type: "new-post", sessionId: "0xabc" }).room === "0xabc", "an unknown session falls back to its id");

const a = parseWatchArgs(["-w", "epistery.com", "-s", S, "--json", "--inbox", "/tmp/x.jsonl"]);
check(a.domain === "epistery.com" && a.sessions[0] === S.toLowerCase() && a.json && a.inbox === "/tmp/x.jsonl", "options parse");
let threw = false; try { parseWatchArgs(["--bogus"]); } catch { threw = true; }
check(threw, "an unknown option is refused, not ignored");

if (failures) { console.log(`\n${failures} watch check(s) failed`); process.exit(1); }
console.log("\nall watch checks pass");
