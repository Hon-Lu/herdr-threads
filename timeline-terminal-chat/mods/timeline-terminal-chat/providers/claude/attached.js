// Claude keeps the terminal's original interactive PID alive after /resume attaches
// to a background job. parkedJobId names the session it LEFT. Neither that ID nor
// continued-in in the old transcript identifies what's visible in the terminal.
const JOB = /^[a-f0-9]{8}$/i;
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function attachArgument(k, pid) {
  const fg = k?.foreground;
  const argv = fg?.pid === pid ? fg.argv : k?.pid === pid && !fg?.pid ? k.argv : null;
  if (!Array.isArray(argv) || !/(^|[\\/])claude(?:\.exe)?$/i.test(argv[0]) || argv[1] !== "attach") return null;
  return JOB.test(argv[2]) || ID.test(argv[2]) ? argv[2] : null;
}

// Only read numeric registrations. An interactive CLI in this folder, an
// unobserved worker or an ambiguous title is never sufficient evidence.
export async function localWorkers(root, readdir, readTextFile) {
  const dir = root + "/sessions";
  const registrations = await readdir(dir).catch(() => []);
  const jobs = [];
  for (const file of registrations ?? []) {
    if (!/^[1-9]\d*\.json$/.test(file)) continue;
    try {
      const job = JSON.parse(await readTextFile(dir + "/" + file));
      if (job?.kind === "bg" && file === job.pid + ".json") jobs.push(job);
    } catch { /* A worker can exit during enumeration. */ }
  }
  return jobs;
}

const titleOf = s => String(s ?? "").replace(/^[✳✶✻✽·\u2800-\u28ff]\s+/u, "").trim();
// A second PTY may join the end of the preceding output, the named rule,
// the prompt and even the footer into long physical lines. Split only at
// recognizable frame boundaries. A numbered choice must stay a choice.
export function frameLines(screen) {
  return String(screen ?? "").replace(/\r/g, "").split("\n").flatMap(raw => {
    const line = raw.trimEnd(), at = line.indexOf("──────────");
    if (at < 0 || (at > 0 && (line.startsWith("❯") || !/\s{2}$/.test(line.slice(0, at))))) return [line];
    const edge = line.slice(at);
    const prompt = /^(─{10,}(?: .+? ─+)?)(❯.*)$/.exec(edge);
    if (prompt && !/^❯\s*\d+\.\s+\S/.test(prompt[2])) {
      return [...(at ? [line.slice(0, at).trimEnd()] : []), prompt[1], prompt[2]];
    }
    const footer = /^(─{10,})( {2,}\S.*)$/.exec(line);
    return footer ? [footer[1], footer[2]] : [line];
  });
}

function onScreen(screen) {
  const lines = frameLines(screen);
  const rules = lines.flatMap((line, i) => /^─{10,}/.test(line) ? [i] : []);
  if (rules.length < 2) return {};
  const top = rules.at(-2);
  const id = /\bUpdate installed\s+·\s+claude respawn ([a-f0-9]{8}) when idle\s*$/i.exec(lines[top - 1] ?? "")?.[1];
  const name = /^─{10,} (.+?) ─+(?:❯.*)?$/u.exec(lines[top].trimEnd())?.[1];
  return { id, name };
}

export async function attachedSession(client, terminal, workers, cwd, pid, normalize, hc) {
  const direct = attachArgument(terminal, pid);
  if (!terminal?.address || (terminal.foreground?.pid ?? terminal.pid) !== pid ||
      (!direct && (!JOB.test(client?.parkedJobId) || client.pid !== pid || client.kind !== "interactive"))) return null;
  const dir = direct ? cwd : client?.cwd;
  if (!dir || (cwd && normalize(cwd) !== normalize(dir))) return null;
  const candidates = workers.filter(job => job?.kind === "bg" && !job.unwatched &&
    Number.isSafeInteger(job.pid) && job.pid > 0 && job.pid !== pid && JOB.test(job.jobId) &&
    ID.test(job.sessionId) && typeof job.cwd === "string" && normalize(job.cwd) === normalize(dir));
  if (!candidates.length) return null;
  const r = await hc(["read", terminal.address, "--lines", "0"]).catch(() => null);
  if (r?.code !== 0 || !r.stdout || /(?:^|\n)\s*Session opened in another window\s*$/i.test(r.stdout)) return null;
  const { id, name } = onScreen(r.stdout);
  const title = titleOf(terminal.title);
  const matches = candidates.filter(job => {
    if (id && id.toLowerCase() !== job.jobId.toLowerCase()) return false;
    if (direct) return direct === job.jobId || direct === job.sessionId;
    if (id) return true;
    if (job.jobId === client.parkedJobId) return false;
    return job.name && (name === job.name || title === job.name);
  });
  if (matches.length !== 1) return null;
  const job = matches[0];
  return { pid, workerPid: job.pid, kind: "interactive", cwd: job.cwd, sessionId: job.sessionId, name: job.name, found: job.found };
}
