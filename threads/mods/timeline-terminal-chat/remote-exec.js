// Execute a fixed helper on an explicitly named Herdr machine. Paths, IDs and
// other variable data travel only as separate arguments. No remote installation.
import { exec, machines } from "herdr";

const runtimes = new Map();
const node = { command: "node", flags: ["-e"], probe: "process.stdout.write('ok')" };
const candidates = [node, ...["python3", "python"].map(command => ({
  command, flags: ["-I", "-c"], probe: "import sys; sys.stdout.write('ok')",
}))];

async function runtime(on) {
  if (runtimes.has(on)) return runtimes.get(on);
  // Only the harmless probe may try a different runtime. A lost response to
  // the actual operation must never cause a second attempt.
  let responded = false;
  for (const tool of candidates) {
    const r = await exec(tool.command, [...tool.flags, tool.probe], { on, timeout: 6000 }).catch(() => null);
    if (r) responded = true;
    if (r?.code === 0 && r.stdout === "ok") {
      runtimes.set(on, tool);
      return tool;
    }
  }
  // Starting an absent program can reject just like a broken transport.
  // Only suggest an installation when the machine itself is reachable.
  if (responded || machines().some(m => m.name === on && m.layout === "ready"))
    throw Object.assign(new Error("Node.js or Python 3 is required on this machine."), { code: "NO_RUNTIME" });
  throw new Error("Could not reach the remote machine.");
}

export async function remoteExec(machine, nodeSource, pythonSource, args = []) {
  if (typeof machine !== "string" || !machine || /^-|\s|[\/\\\x00-\x1f\x7f]/.test(machine))
    throw new Error("A remote machine name is required.");
  const tool = await runtime(machine);
  const program = tool === node ? [nodeSource, "--"] : [pythonSource];
  if (typeof program[0] !== "string" || !program[0]) throw new Error("Missing remote helper.");
  try {
    return await exec(tool.command, [...tool.flags, ...program, ...args.map(String)], { on: machine, timeout: 20000 });
  } catch (error) {
    runtimes.delete(machine);
    throw error;
  }
}
