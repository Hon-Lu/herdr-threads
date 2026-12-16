// The provider owns terminal syntax and log formats. The live footer owns
// the count. Log receipts can add details, never extra running tasks.
export class Activity {
  constructor() {
    this.count = 0;
    this.label = "";
    this.groups = [];
    this.stale = false;
    this.tasks = [];
    this.failed = [];
    this.retired = new Set();
    this.fresh = new Set();
    this.recheck = false;
  }

  get visible() { return this.count > 0 || this.failed.length > 0; }

  // Older history or reopening the file is a baseline, not a new failure.
  // A log may omit final notifications. Don't reuse a disappeared shell's
  // name the next time a different shell starts in this session.
  read(tasks, baseline = false) {
    const prior = new Map(this.tasks.map(t => [t.id, t.status]));
    let changed = false;
    for (const task of tasks) {
      const before = prior.get(task.id);
      if (task.status === before) continue;
      if (!baseline || before === "running") {
        changed = true;
        if (task.status === "running") this.fresh.add(task.id);
        if (task.status === "failed" && !this.failed.some(f => f.id === task.id)) this.failed.push(task);
      }
    }
    this.tasks = tasks;
    return changed;
  }

  observe(footer) {
    this.stale = !footer && this.count > 0;
    // The launch receipt can arrive one repaint before the footer. Sample
    // once more without showing a speculative count or losing the new name.
    const fresh = this.fresh;
    this.fresh = new Set();
    this.recheck = !footer && fresh.size > 0;
    if (!footer) return;
    this.count = footer.count;
    this.groups = footer.groups;
    this.label = footer.label;
    for (const task of this.tasks) {
      if (task.status === "running" && !this.groups.some(g => g.kind === task.kind || g.kind === "task")) {
        if (fresh.has(task.id)) this.recheck = true;
        else this.retired.add(task.id);
      }
    }
  }

  // When several tasks could explain a number, show the number alone.
  details() {
    if (this.stale) return [];
    const rows = [];
    for (const group of this.groups) {
      const matches = this.tasks.filter(t => t.status === "running" && t.kind === group.kind && !this.retired.has(t.id));
      if (matches.length === group.count) rows.push(...matches);
    }
    return rows;
  }
}
