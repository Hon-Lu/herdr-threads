// The scrollbar covers the loaded transcript. Only rows near the viewport
// need live controls. Unseen rows use an estimate until native layout reports
// a height in the current reading style and width.
function estimate(item, width, style) {
  const line = style?.line || 24, size = style?.size || 14;
  const user = item.kind === "user" || item.kind === "pending";
  if (item.hidden) return 68;
  const text = user ? item.r.text : item.p?.code ?? item.md;
  if (typeof text !== "string") return (item.first ? 42 : 12) + 34;
  const columns = Math.max(12, Math.floor((width - 104) / (size * 0.68)));
  // Bound work for very long pasted text. Measured heights have no cap.
  let lines = 1;
  const length = Math.min(text.length, columns * 80);
  for (let i = 0; i < length && lines < 80; i++) if (text.charCodeAt(i) === 10) lines++;
  const wrapped = Math.max(lines, Math.ceil(text.length / columns));
  const header = user ? 72 : (item.first ? 42 : 11) + (item.kind === "code" ? 38 : 0);
  return header + Math.min(80, wrapped) * line + (user && item.r.images?.length ? 120 : 0);
}

export class ScrollRange {
  top = 0;
  bottom = 0;

  constructor(copy) {
    // Search can open a folded turn or tool without changing the live range.
    this.sizes = new Map(copy?.sizes);
    this.width = copy?.width;
    this.style = copy?.style;
  }

  layout(items, page, rows, width, reading) {
    if (width !== this.width || reading?.key !== this.style) {
      this.width = width;
      this.style = reading?.key;
      this.sizes.clear();
      this.items = null;
    }
    if (items !== this.items || this.dirty) {
      this.items = items;
      this.dirty = false;
      const offsets = this.offsets = [0];
      for (const it of items) {
        const size = this.sizes.get(it.key)?.height ?? estimate(it, width, reading);
        offsets.push(offsets.at(-1) + size);
      }
    }
    this.start = page.start;
    this.end = page.start + page.rows.length;
    this.top = this.offsets[this.start];
    this.bottom = this.offsets.at(-1) - this.offsets[this.end];

    // A file row, its pager and the originating message travel together.
    // Retain the height of the whole group when it leaves the rendered slice.
    const visible = this.visible = new Map();
    let group, index = 0;
    for (const row of rows) {
      if (row.key === page.rows[index]?.key) {
        const key = page.rows[index++].key;
        group = { key, parts: new Map(), old: this.sizes.get(key)?.parts };
      }
      group.parts.set(row.key, group.old?.get(row.key) ?? (row.key === group.key ? null : 32));
      visible.set(row.key, group);
    }
    for (const row of page.rows) {
      const group = visible.get(row.key);
      if (group.old && group.old.size !== group.parts.size) this.store(group);
    }
  }

  store({ key, parts }) {
    if (parts.get(key) == null) return;
    let height = 0;
    for (const h of parts.values()) height += h;
    if (this.sizes.get(key)?.height !== height) this.dirty = true;
    this.sizes.set(key, { height, parts: new Map(parts) });
  }

  measure(key, height) {
    const group = this.visible.get(key);
    if (!group || !Number.isFinite(height) || height <= 0 || group.parts.get(key) === height) return;
    group.parts.set(key, height);
    this.store(group);
  }

  // Keep a visible text row stable when hiding or restoring tool output.
  readingPoint(top, height) {
    let y = top + this.top, crossing;
    for (let i = this.start; i < this.end; i++) {
      const { key, kind } = this.items[i];
      const size = this.sizes.get(key)?.height ?? this.offsets[i + 1] - this.offsets[i];
      if (kind !== "ops" && kind !== "working" && y + size > 0) {
        if (y >= 0 && y < height) return { key, y, height };
        if (y < 0) crossing = { key, y, height };
      }
      y += size;
      if (y > height) break;
    }
    return crossing;
  }

  // The actual height of the mounted rows can differ from the estimate.
  // Locate a distant drag inside a spacer from its nearest *outer* edge.
  target(y, below, height, head, gap) {
    const before = y - gap - head, after = below - (gap - 5);
    const above = before + height <= this.top && this.start > 0;
    if (!above && !(after + height <= this.bottom && this.end < this.items.length)) return null;
    const offsets = this.offsets;
    const position = above ? before : offsets.at(-1) - after - height;
    const middle = position + height / 2;
    let lo = above ? 0 : this.end, hi = (above ? this.start : this.items.length) - 1;
    while (lo < hi) {
      const i = Math.floor((lo + hi) / 2);
      if (offsets[i + 1] > middle) hi = i;
      else lo = i + 1;
    }
    const key = this.items[lo].key;
    const rowY = offsets[lo] - position;
    return { key, y: this.sizes.has(key) ? rowY : Math.max(0, rowY), height };
  }
}
