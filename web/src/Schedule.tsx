import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Diamond,
  Download,
  Flag,
  FolderPlus,
  GripVertical,
  Link2,
  Maximize2,
  ZoomIn,
  ZoomOut,
  Plus,
  Palette,
  Printer,
  Redo2,
  Save,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  api,
  cleanError,
  fmt,
  type ErrorInfo,
  type Mutation,
  type GanttColor,
  type Phase,
  type Plan,
  type Scheduled,
  type State,
  type Task,
  type WorkCalendar,
} from "./model";
import { Modal } from "./shared";
import { availableMeasures, unitLabel } from "./measurements";
import {
  buildTree,
  chain,
  group,
  insert,
  move,
  moveTo,
  parsePaste,
  remove,
  renamePhase,
  renumber,
  rows as outlineRows,
  ungroup,
  type Node,
  type Row,
} from "./outline";

const RELATIONS: Record<
  string,
  { short: string; label: string; sentence: string }
> = {
  FS: {
    short: "FC",
    label: "Fin a comienzo (FC)",
    sentence: "Empieza cuando termine",
  },
  SS: {
    short: "CC",
    label: "Comienzo a comienzo (CC)",
    sentence: "Empieza cuando empiece",
  },
  FF: {
    short: "FF",
    label: "Fin a fin (FF)",
    sentence: "Termina cuando termine",
  },
  SF: {
    short: "CF",
    label: "Comienzo a fin (CF)",
    sentence: "Termina cuando empiece",
  },
};
const WEEKDAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const ROW = 38;
const HEAD = 46;
const SCALES = { day: 30, week: 11, month: 3.2 } as const;
type Scale = keyof typeof SCALES | "fit";
/** Default Gantt colors (light theme), shown in the color pickers. */
const DEFAULT_COLORS: Record<GanttColor, string> = {
  task: "#2f7a5d",
  critical: "#b5532a",
  phase: "#26372f",
  milestone: "#26372f",
  baseline: "#a5b1aa",
};
/** CSS variables for the chosen colors, on screen or on paper. */
function colorVars(colors: Plan["colors"], print = false) {
  const names: Record<GanttColor, string> = print
    ? {
        task: "--p-task",
        critical: "--p-critical",
        phase: "--p-phase",
        milestone: "--p-milestone",
        baseline: "--p-baseline",
      }
    : {
        // Own names, so status text that uses the theme colors keeps them.
        task: "--g-bar",
        critical: "--g-critical",
        phase: "--g-phase",
        milestone: "--g-milestone",
        baseline: "--g-baseline",
      };
  return Object.fromEntries(
    Object.entries(colors ?? {}).map(([k, v]) => [names[k as GanttColor], v]),
  ) as React.CSSProperties;
}

type DropTarget =
  | { task: number; after: boolean; y: number }
  | { phase: string; before: boolean; y: number; height: number }
  | { end: true; y: number };
type Timeline = { schedule: Scheduled[]; phases: Phase[] };
type Active = { kind: "task"; id: number } | { kind: "phase"; code: string };
type Problem = { message: string; info?: ErrorInfo };

const DAY = 86400000;
const toDay = (s: string) => Math.round(Date.parse(s + "T00:00:00Z") / DAY);
const fromDay = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const label = (s: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", ...options }).format(
    new Date(s + "T00:00:00Z"),
  );
const shortDate = (s: string) =>
  label(s, { weekday: "short", day: "numeric", month: "short" });
const cellDate = (s: string) =>
  `${Number(s.slice(8, 10))} ${label(s, { month: "short" }).replace(".", "")}`;
const longDate = (s: string) =>
  label(s, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const days = (n: number) => `${n} ${Math.abs(n) === 1 ? "día" : "días"}`;
const today = () => new Date().toISOString().slice(0, 10);
/** Working days from one date to another, both included, in the calendar
 * of an activity (or the project's). */
function workdays(from: string, to: string, plan: Plan, calendar?: string) {
  const own = calendar ? plan.calendars?.[calendar] : undefined;
  const weekdays = new Set(own ? own.weekdays : plan.weekdays);
  const holidays = new Set([
    ...(own ? own.holidays : []),
    ...(!own || own.project_holidays ? plan.holidays : []),
  ]);
  // Stops past the longest allowed duration, so far dates stay fast.
  let count = 0;
  for (let d = toDay(from), end = toDay(to); d <= end && count <= 3650; d++) {
    const weekday = (new Date(d * DAY).getUTCDay() + 6) % 7;
    if (weekdays.has(weekday) && !holidays.has(fromDay(d))) count++;
  }
  return count;
}

/** The first working day on or after a date (within ten years). */
function firstWorkday(from: string, plan: Plan, calendar?: string) {
  for (let d = toDay(from), end = d + 3660; d <= end; d++)
    if (workdays(fromDay(d), fromDay(d), plan, calendar)) return fromDay(d);
  return null;
}

/** JSON with object keys in order, to compare plans by value. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, (v as Record<string, unknown>)[k]]),
        )
      : v,
  );
}

const COLS_KEY = "civil-schedule-columns";
const DEFAULT_COLS = { name: 220, preds: 220 };
// Handle and selection, EDT, Días, Inicio, Fin and the table's border.
const FIXED_COLS = 44 + 42 + 44 + 54 + 54 + 1;
const clampCol = (n: number) => Math.round(Math.min(640, Math.max(120, n)));

/** Drag handle on the right edge of a column header; arrows also work,
 * and a double click restores the default width. */
function ColumnResizer({
  label,
  value,
  onChange,
  reset,
}: {
  label: string;
  value: number;
  onChange: (width: number) => void;
  reset: () => void;
}) {
  const start = useRef<{ x: number; width: number } | null>(null);
  return (
    <span
      className="col-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Ancho de la columna ${label}`}
      aria-valuenow={value}
      aria-valuemin={120}
      aria-valuemax={640}
      tabIndex={0}
      title="Arrastra para cambiar el ancho (doble clic: ancho normal)"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width: value };
      }}
      onPointerMove={(e) => {
        if (start.current)
          onChange(clampCol(start.current.width + e.clientX - start.current.x));
      }}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        const step =
          e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
        if (!step) return;
        e.preventDefault();
        onChange(clampCol(value + step));
      }}
    />
  );
}

/** The activities that depend on `id`, directly or through others, plus
 * `id` itself: making any of them a predecessor of `id` closes a circle. */
function dependents(tasks: Task[], id: number) {
  const after = new Map<number, number[]>();
  // As the schedule sees it: unnamed rows are left out (see cleaned()).
  for (const t of tasks.filter((t) => t.name.trim()))
    for (const l of t.links) {
      const list = after.get(l.predecessor);
      if (list) list.push(t.id);
      else after.set(l.predecessor, [t.id]);
    }
  const seen = new Set([id]);
  const stack = [id];
  while (stack.length)
    for (const next of after.get(stack.pop()!) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
  return seen;
}

/** Groups the activities that depend on each other in a circle: two
 * activities share a group exactly when each one depends on the other
 * (Tarjan's strongly connected components, without recursion). */
function circleGroups(all: Task[]) {
  const tasks = all.filter((t) => t.name.trim()); // as in cleaned()
  const ids = new Set(tasks.map((t) => t.id));
  const preds = new Map(
    tasks.map((t) => [
      t.id,
      t.links.map((l) => l.predecessor).filter((p) => ids.has(p)),
    ]),
  );
  const index = new Map<number, number>();
  const low = new Map<number, number>();
  const group = new Map<number, number>();
  const stack: number[] = [];
  const onStack = new Set<number>();
  let counter = 0;
  for (const root of preds.keys()) {
    if (index.has(root)) continue;
    const work: [number, number][] = [[root, 0]];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const top = work[work.length - 1];
      const [id, k] = top;
      const next = preds.get(id)!;
      if (k < next.length) {
        top[1]++;
        const p = next[k];
        if (!index.has(p)) {
          index.set(p, counter);
          low.set(p, counter++);
          stack.push(p);
          onStack.add(p);
          work.push([p, 0]);
        } else if (onStack.has(p)) {
          low.set(id, Math.min(low.get(id)!, index.get(p)!));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent)!, low.get(id)!));
      }
      if (low.get(id) === index.get(id)) {
        let member: number;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          group.set(member, id);
        } while (member !== id);
      }
    }
  }
  return group;
}

/** Which dependency arrows the printed chart draws. */
type PrintLinks = "critical" | "driving" | "all" | "none";

const RELATION_CODES: Record<string, string> = {
  FC: "FS",
  FS: "FS",
  CC: "SS",
  SS: "SS",
  FF: "FF",
  CF: "SF",
  SF: "SF",
};

/** Predecessors typed as in Project: «1.1», «1.1CC», «1.2FC+2», «2-1»,
 * several separated by ; or , — or an activity name. */
function parsePredecessors(
  text: string,
  tasks: Task[],
  self: number,
): { links: Task["links"]; error: string; explicit?: number[] } {
  const links: Task["links"] = [];
  const explicit: number[] = []; // links with a relation or lag written out
  // A whole name may itself contain commas or semicolons.
  const whole = text.trim().toLowerCase();
  const code = /^[\d.]+\s*(FC|CC|FF|CF|FS|SS|SF)?\s*([+-]\s*\d+.*)?$/i.test(
    whole,
  );
  const exact = code
    ? []
    : tasks.filter((t) => t.name.trim().toLowerCase() === whole);
  if (exact.length > 1)
    return {
      links: [],
      error: `Hay varias actividades «${text.trim()}»: escribe su número.`,
    };
  const parts = exact.length === 1 ? [text.trim()] : text.split(/[;,]/);
  for (const raw of parts.map((x) => x.trim()).filter(Boolean)) {
    const token = raw;
    const m = token.match(
      /^(\d+(?:\.\d+)*)\s*(FC|CC|FF|CF|FS|SS|SF)?\s*(?:([+-])\s*(\d+)\s*(?:d|días?)?)?$/i,
    );
    const named = tasks.filter((t) => t.name.trim());
    const found = m
      ? named.filter((t) => t.wbs === m[1])
      : named.filter(
          (t) => t.name.trim().toLowerCase() === token.toLowerCase(),
        );
    if (found.length > 1)
      return {
        links: [],
        error: `Hay varias actividades «${raw}»: escribe su número.`,
      };
    const target = found[0];
    if (!target) return { links: [], error: `No hay una actividad «${raw}».` };
    if (target.id === self)
      return {
        links: [],
        error: "Una actividad no puede depender de sí misma.",
      };
    if (links.some((l) => l.predecessor === target.id))
      return {
        links: [],
        error: `«${target.name || raw}» aparece dos veces.`,
      };
    const lag = m?.[4] ? Number(m[3] + m[4]) : 0;
    if (Math.abs(lag) > 3650)
      return {
        links: [],
        error: "La espera no puede pasar de 3650 días.",
      };
    if (m?.[2] || m?.[4]) explicit.push(target.id);
    links.push({
      predecessor: target.id,
      relation: m?.[2] ? RELATION_CODES[m[2].toUpperCase()] : "FS",
      lag,
    });
  }
  return { links, error: "", explicit };
}

const variance = (n: number) =>
  n
    ? `${n > 0 ? "atraso" : "adelanto"} de ${days(Math.abs(n))}`
    : "sin cambios";

/** Only named activities reach the server; links to unnamed rows drop. */
function cleaned(plan: Plan): Plan {
  const kept = plan.tasks.filter((t) => t.name.trim());
  const ids = new Set(kept.map((t) => t.id));
  return {
    ...plan,
    tasks: kept.map((t) => ({
      ...t,
      name: t.name.trim(),
      links: t.links.filter((l) => ids.has(l.predecessor)),
    })),
  };
}

function order(tree: Node[]): number[] {
  const out: number[] = [];
  const walk = (nodes: Node[]) =>
    nodes.forEach((n) =>
      n.kind === "task" ? out.push(n.id) : walk(n.children),
    );
  walk(tree);
  return out;
}

/** Plain-language reasons for an activity's dates. */
function explain(row: Scheduled, names: Map<number, string>, plan: Plan) {
  const lines: string[] = [];
  const d = row.driver;
  if (!d || d.type === "start")
    lines.push(`Empieza con el proyecto, el ${longDate(plan.start)}.`);
  else if (d.type === "earliest")
    lines.push(`Restricción: no puede comenzar antes del ${longDate(d.date)}.`);
  else if (d.type === "fixed_finish")
    lines.push(`Restricción: debe finalizar el ${longDate(d.date)}.`);
  else {
    const r = RELATIONS[d.relation];
    const wait =
      d.lag > 0
        ? `, más ${days(d.lag)} laborables de espera`
        : d.lag < 0
          ? `, con ${days(-d.lag)} laborables de adelanto`
          : "";
    lines.push(
      `${r.sentence} «${names.get(d.predecessor) ?? "?"}» (${r.short})${wait}.`,
    );
  }
  const describe = (list: { date: string; kind: string }[]) =>
    list
      .map(
        (n) =>
          `${label(n.date, { weekday: "long", day: "numeric", month: "short" })} ${
            n.kind === "festivo" ? "es festivo" : "no es laborable"
          }`,
      )
      .join("; ");
  if (row.shifted?.length)
    lines.push(
      `Por eso pasó al ${longDate(row.start)}: ${describe(row.shifted)}.`,
    );
  if (row.spanned?.length)
    lines.push(
      `Dura ${days(row.duration)} laborables y ocupa ${days(
        toDay(row.finish) - toDay(row.start) + 1,
      )} de calendario porque ${describe(row.spanned)}.`,
    );
  if (row.calendar)
    lines.push(
      `Usa el calendario «${row.calendar}» en lugar del del proyecto.`,
    );
  return lines;
}

export function Schedule({
  state,
  mutate,
}: {
  state: State;
  mutate: Mutation;
}) {
  const pid = state.project.id;
  const storeKey = `civil-plan-draft:${pid}`;
  // An unsaved draft survives a module change or a reload in this tab.
  const stored = useMemo(() => {
    try {
      return JSON.parse(sessionStorage.getItem(storeKey) ?? "null") as {
        revision: number;
        plan: Plan;
        base?: string;
      } | null;
    } catch {
      return null;
    }
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The draft still applies if nothing changed, or if only other parts of
  // the project changed since (the saved schedule is the one it started from).
  const restored =
    stored &&
    (stored.revision === state.project.revision ||
      stored.base === JSON.stringify(state.plan))
      ? stored.plan
      : null;
  // A draft from before another change in the project: offer to recover it.
  const [stale, setStale] = useState<Plan | null>(
    stored && !restored ? stored.plan : null,
  );
  const [draft, setDraftState] = useState<Plan>(restored ?? state.plan);
  const [dirty, setDirty] = useState(!!restored);
  // What an import from Microsoft Project left out or changed.
  const [imported, setImported] = useState<{
    file: string;
    count: number;
    notes: string[];
  } | null>(null);
  const [importing, setImporting] = useState(false);
  // A file that could not be read; the draft itself is still fine.
  const [importError, setImportError] = useState("");
  // Why the last export failed, said on the page instead of a dead download.
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);

  // An upload that answers after leaving the editor must not touch it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function exportXml() {
    setExporting(true);
    setExportError("");
    try {
      const res = await fetch(`/api/projects/${pid}/schedule.xml`);
      if (!res.ok) {
        if (res.status === 401)
          window.dispatchEvent(new Event("civil-session-expired"));
        const data = await res.json().catch(() => ({}));
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : `el servidor respondió ${res.status}. Espera un momento y vuelve a intentarlo.`,
        );
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "Cronograma.xml";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      if (mounted.current)
        setExportError(
          e instanceof TypeError
            ? "no hubo conexión con la página. Espera un momento y vuelve a intentarlo."
            : cleanError(e),
        );
    } finally {
      if (mounted.current) setExporting(false);
    }
  }

  async function importXml(file: File) {
    setImporting(true);
    setImported(null);
    setImportError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const result = await api<Timeline & { plan: Plan; notes: string[] }>(
        `/projects/${pid}/plan/import`,
        { method: "POST", body: form },
      );
      if (!mounted.current) return;
      // A new plan: its own rows, nothing half-typed or selected from before.
      document
        .querySelectorAll<HTMLInputElement>(".pred-search")
        .forEach((input) => (input.value = ""));
      setDurations({});
      setTyped({});
      setEditing(null);
      setSelected(new Set());
      setAnchor(null);
      setActive(null);
      setFolded(new Set());
      setRequest(null);
      setUnlinked(null);
      lastChange.current = { at: 0, field: null };
      setDraft(result.plan);
      setTimeline({ schedule: result.schedule, phases: result.phases });
      setImported({
        file: file.name,
        count: result.plan.tasks.length,
        notes: result.notes,
      });
    } catch (e) {
      if (mounted.current) setImportError(cleanError(e));
    } finally {
      if (mounted.current) setImporting(false);
    }
  }

  // While true, the paper layout is mounted and the print dialog opens.
  const [printing, setPrinting] = useState(false);
  // Which arrows go on paper; chosen each time «Imprimir / PDF» is used.
  const [printLinks, setPrintLinks] = useState<PrintLinks>("critical");
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    // Let the paper layout render before the dialog takes its snapshot.
    const frame = requestAnimationFrame(() => {
      window.print();
    });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);
  const [timeline, setTimeline] = useState<Timeline>({
    schedule: state.schedule,
    phases: state.phases ?? [],
  });
  const [problem, setProblem] = useState<Problem | null>(null);
  // Whether the timeline shown was computed for the current draft.
  const [fresh, setFresh] = useState(!restored);
  const latest = useRef<Plan>(restored ?? state.plan);
  const [durations, setDurations] = useState<Record<number, string>>({});
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  // The activity under the mouse: its links are highlighted straight on
  // the drawn lines, so moving the mouse doesn't redraw the schedule.
  const hoverRef = useRef<number | null>(null);
  const linksRef = useRef<SVGSVGElement>(null);
  const paintLinks = (focus: number | null) => {
    linksRef.current
      ?.querySelectorAll<SVGPathElement>(":scope > path")
      .forEach((path) => {
        const mine =
          focus !== null &&
          (Number(path.dataset.from) === focus ||
            Number(path.dataset.to) === focus);
        path.classList.toggle("related", mine);
        path.classList.toggle("faded", focus !== null && !mine);
      });
  };
  // Which dependency lines to draw; a view preference kept in this browser.
  type LinkView = "all" | "critical" | "selected" | "none";
  const [linkView, setLinkViewState] = useState<LinkView>(() => {
    try {
      const saved = localStorage.getItem("civil-link-view");
      return (["all", "critical", "selected", "none"] as const).includes(
        saved as LinkView,
      )
        ? (saved as LinkView)
        : "all";
    } catch {
      return "all";
    }
  });
  const setLinkView = (view: LinkView) => {
    setLinkViewState(view);
    try {
      localStorage.setItem("civil-link-view", view);
    } catch {
      // Only for this visit.
    }
  };
  const [scale, setScale] = useState<Scale>("week");
  // Free zoom of the Gantt (pixels per day); null = the chosen scale.
  const [zoom, setZoom] = useState<number | null>(null);
  // The day to keep under the same screen point after a zoom.
  const zoomAnchor = useRef<{ day: number; at: number } | null>(null);
  // Dragging the empty chart to move around it.
  const pan = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const [panning, setPanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  // The last start typed in the table. If the recalculated schedule cannot
  // honour it, a notice says why and offers a way out.
  const failedDraft = useRef<Plan | null>(null); // the draft a preview rejected
  // Whether a preview has succeeded since the last start edit: after that,
  // a failure comes from something else.
  const startChecked = useRef(false);
  // The last activity whose calculated duration was replaced by hand.
  const [unlinked, setUnlinked] = useState<{
    id: number;
    quantity: NonNullable<Task["quantity"]>;
  } | null>(null);
  const [request, setRequest] = useState<{
    id: number;
    value: string;
    before: string | null | undefined;
    removed: Task["links"]; // links taken out from the notice
  } | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [phaseName, setPhaseName] = useState<string | null>(null);
  const focusNext = useRef<{ id: number; field: string } | null>(null);
  const [editing, setEditing] = useState<{
    id: number;
    field: "start" | "finish";
    value: string; // shown when the editor opened
  } | null>(null);
  const [typed, setTyped] = useState<
    Record<number, { error: string; text: string }>
  >({});
  const [drag, setDrag] = useState<{
    from: number;
    x0: number;
    y0: number;
    x: number;
    y: number;
  } | null>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  // A row being dragged by its handle to another position.
  const [rowDrag, setRowDrag] = useState<{
    id: number;
    target: DropTarget | null;
  } | null>(null);
  // Where the pointer is during a row drag; null until it first moves.
  const dragPoint = useRef<{ x: number; y: number } | null>(null);
  // While the pointer rests near an edge, keep scrolling and re-aim.
  useEffect(() => {
    if (!rowDrag) return;
    const id = rowDrag.id;
    const timer = setInterval(() => {
      if (!dragPoint.current) return;
      const { x, y } = dragPoint.current;
      if (edgeScroll(y))
        setRowDrag((d) => (d ? { id, target: rowTarget(x, y, id) } : d));
    }, 30);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowDrag?.id]);

  function rowTarget(x: number, y: number, id: number): DropTarget | null {
    const box = rowsRef.current?.getBoundingClientRect();
    if (!box) return null;
    // Below the last row: the very end of the schedule, outside any phase.
    const pane = scroller.current?.getBoundingClientRect();
    if (
      y > box.bottom - 2 &&
      y < box.bottom + 60 &&
      pane &&
      x >= pane.left &&
      x <= pane.right
    )
      return { end: true, y: box.height };
    const el = (
      document.elementFromPoint(x, y) as HTMLElement | null
    )?.closest<HTMLElement>("[data-row-task],[data-row-phase]");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const phase = el.dataset.rowPhase;
    // The top third of a phase header drops above it (outside the phase);
    // the rest drops inside it.
    if (phase !== undefined) {
      const before = y < r.top + r.height / 3;
      return { phase, before, y: r.top - box.top, height: r.height };
    }
    const task = Number(el.dataset.rowTask);
    if (task === id) return null;
    const after = y > r.top + r.height / 2;
    return { task, after, y: (after ? r.bottom : r.top) - box.top };
  }

  // Near the top or bottom edge, scroll so off-screen rows can be reached.
  function edgeScroll(y: number) {
    const pane = scroller.current;
    const step = 12;
    const before = (pane?.scrollTop ?? 0) + window.scrollY;
    if (pane && pane.scrollHeight > pane.clientHeight) {
      const box = pane.getBoundingClientRect();
      if (y < box.top + 40) pane.scrollTop -= step;
      else if (y > box.bottom - 40) pane.scrollTop += step;
    }
    if (y < 40) window.scrollBy(0, -step);
    else if (y > window.innerHeight - 40) window.scrollBy(0, step);
    return (pane?.scrollTop ?? 0) + window.scrollY !== before;
  }

  function dropRow() {
    const d = rowDrag;
    setRowDrag(null);
    if (!d?.target) return;
    const target:
      | { task: number; after: boolean }
      | { phase: string; before: boolean }
      | { end: true } =
      "task" in d.target
        ? { task: d.target.task, after: d.target.after }
        : "phase" in d.target
          ? { phase: d.target.phase, before: d.target.before }
          : { end: true };
    const next = moveTo(tree, d.id, target);
    if (next === tree) return;
    // Open the destination phase first; the renumbering then carries it.
    if ("phase" in target && !target.before)
      setFolded((f) => {
        const open = new Set(f);
        open.delete(target.phase);
        return open;
      });
    restructure(next);
  }

  function moveByKeys(e: React.KeyboardEvent, id: number) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const next = move(tree, id, e.key === "ArrowUp" ? -1 : 1);
    if (next === tree) return; // already first or last
    restructure(next);
    requestAnimationFrame(() => document.getElementById(`grip-${id}`)?.focus());
  }
  const dragged = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  // Widths of «Actividad» and «Predecesoras», adjustable by dragging the
  // edge of their header, as in Excel or Project. Kept in this browser.
  const [cols, setCols] = useState<{ name: number; preds: number }>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLS_KEY) ?? "");
      if (Number.isFinite(saved?.name) && Number.isFinite(saved?.preds))
        return { name: clampCol(saved.name), preds: clampCol(saved.preds) };
    } catch {
      // Defaults below.
    }
    return DEFAULT_COLS;
  });
  useEffect(() => {
    try {
      localStorage.setItem(COLS_KEY, JSON.stringify(cols));
    } catch {
      // Not remembered; still works.
    }
  }, [cols]);

  // Undo and redo, as in Project: every change keeps the plan it replaced.
  // Changes within a moment of each other (typing a name) count as one.
  const past = useRef<Plan[]>([]);
  const future = useRef<Plan[]>([]);
  const lastChange = useRef<{ at: number; field: string | null }>({
    at: 0,
    field: null,
  });
  const [, setHistoryTick] = useState(0);

  function setDraft(plan: Plan, fromHistory = false) {
    if (!fromHistory && plan !== latest.current) {
      // Keystrokes in the same text cell make one step; anything else
      // (buttons, pasting, another cell) starts a new one.
      const now = Date.now();
      const el = document.activeElement as HTMLInputElement | null;
      const field =
        el?.tagName === "INPUT" && (el.dataset.task || "plan" in el.dataset)
          ? el.id || null
          : null;
      const typing =
        field !== null &&
        field === lastChange.current.field &&
        now - lastChange.current.at < 1500;
      if (!typing || !past.current.length) {
        past.current.push(latest.current);
        if (past.current.length > 100) past.current.shift();
      }
      lastChange.current = { at: now, field };
      future.current = [];
      setHistoryTick((n) => n + 1);
    }
    latest.current = plan;
    setDraftState(plan);
    setDirty(true);
    setFresh(false);
    setNotice("");
    try {
      sessionStorage.setItem(
        storeKey,
        JSON.stringify({
          revision: state.project.revision,
          plan,
          base: JSON.stringify(state.plan),
        }),
      );
    } catch {
      // Keeping the draft across reloads is only a convenience.
    }
  }

  function travel(back: boolean) {
    const from = back ? past.current : future.current;
    const to = back ? future.current : past.current;
    const plan = from.pop();
    if (!plan || saving) return;
    to.push(latest.current);
    lastChange.current = { at: 0, field: null }; // the next edit is a new step
    setSelected(new Set());
    setAnchor(null);
    setActive(null);
    setFolded(new Set()); // phase codes may differ in the restored plan
    setImported(null);
    document
      .querySelectorAll<HTMLInputElement>(".pred-search")
      .forEach((input) => (input.value = ""));
    // Half-typed cells belong to the plan being left.
    setDurations({});
    setTyped({});
    setEditing(null);
    setRequest(null);
    setUnlinked(null);
    setDraft(plan, true);
    // Back at what is saved: nothing left to save.
    if (stableJson(cleaned(plan)) === stableJson(cleaned(state.plan))) {
      setDirty(false);
      setTimeline({ schedule: state.schedule, phases: state.phases ?? [] });
      setFresh(true);
      setProblem(null);
      try {
        sessionStorage.removeItem(storeKey);
      } catch {
        // Nothing to clean.
      }
    }
    setNotice(back ? "Se deshizo el último cambio." : "Se rehízo el cambio.");
    setHistoryTick((n) => n + 1);
  }

  function onUndoKeys(e: React.KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    const redo = key === "y" || (key === "z" && e.shiftKey);
    if (key !== "z" && !redo) return;
    // Text that is not in the plan yet keeps the field's own undo: other
    // fields (a new phase name, dates being picked), a predecessor still
    // being typed, or a duration that is not valid yet.
    const target = e.target as HTMLInputElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") {
      // Cells whose text is already in the plan go through its history.
      if (!target.dataset.task && !("plan" in target.dataset)) return;
      if (target.classList.contains("pred-search") && target.value) return;
      if (
        target.dataset.field === "duration" &&
        durations[Number(target.dataset.task)] !== undefined
      )
        return;
    }
    e.preventDefault();
    travel(!redo);
  }

  // Saved elsewhere (or just saved here): show the stored plan.
  useEffect(() => {
    if (dirty) return;
    latest.current = state.plan;
    setDraftState(state.plan);
    setTimeline({ schedule: state.schedule, phases: state.phases ?? [] });
    setFresh(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.project.revision]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const saved = useMemo(
    () => new Set(state.plan.tasks.map((t) => t.id)),
    [state.plan.tasks],
  );
  // Durations typed but not valid yet stay in the cell and block the preview.
  const localErrors = useMemo(() => {
    const errors: Record<number, Record<string, string>> = {};
    const present = new Set(draft.tasks.map((t) => t.id));
    for (const [id, entry] of Object.entries(typed))
      if (present.has(+id) && entry.error)
        errors[+id] = { ...errors[+id], links: entry.error };
    // Saved activities keep their name: clearing it is an error, not a delete.
    for (const t of draft.tasks)
      if (saved.has(t.id) && !t.name.trim())
        errors[t.id] = {
          ...errors[t.id],
          name: "Escribe un nombre o elimina la actividad.",
        };
    for (const [id, raw] of Object.entries(durations))
      if (!present.has(+id)) continue;
      else if (!/^\d{1,4}$/.test(raw.trim()) || Number(raw) > 3650)
        errors[+id] = {
          ...errors[+id],
          duration: "Escribe días laborables enteros (0 para un hito).",
        };
    return errors;
  }, [durations, draft.tasks, saved, typed]);

  // Live recalculation of the draft on the server, without saving it.
  useEffect(() => {
    if (!dirty || Object.keys(localErrors).length) return;
    let live = true;
    const id = window.setTimeout(async () => {
      try {
        const result = await api<Timeline>(`/projects/${pid}/plan/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cleaned(draft)),
        });
        if (live) {
          setTimeline(result);
          setProblem(null);
          setFresh(true);
          startChecked.current = true;
        }
      } catch (e) {
        if (live) {
          setNotice("");
          failedDraft.current = draft;
          setProblem({
            message: cleanError(e),
            info: (e as Error & { info?: ErrorInfo }).info,
          });
        }
      }
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [draft, dirty, localErrors, pid]);

  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    document.getElementById(`cell-${target.id}-${target.field}`)?.focus();
  });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const tree = useMemo(() => buildTree(draft), [draft]);
  const visible = useMemo(() => outlineRows(tree, folded), [tree, folded]);
  const sequence = useMemo(() => order(tree), [tree]);
  const tasks = useMemo(
    () => new Map(draft.tasks.map((t) => [t.id, t])),
    [draft.tasks],
  );
  const computed = useMemo(
    () => new Map(timeline.schedule.map((r) => [r.id, r])),
    [timeline],
  );
  const phaseRows = useMemo(
    () => new Map(timeline.phases.map((p) => [p.code, p])),
    [timeline],
  );
  const names = useMemo(
    () => new Map(draft.tasks.map((t) => [t.id, t.name || "Sin nombre"])),
    [draft.tasks],
  );

  function restructure(next: Node[], change?: (plan: Plan) => Plan) {
    lastChange.current = { at: 0, field: null }; // its own undo step
    const { plan, codes } = renumber(next, change ? change(draft) : draft);
    setFolded(
      (f) =>
        new Set([...f].map((c) => codes.get(c)).filter(Boolean) as string[]),
    );
    if (active?.kind === "phase" && codes.get(active.code))
      setActive({ kind: "phase", code: codes.get(active.code)! });
    setDraft(plan);
  }

  // New ids never reuse one still present in the baseline.
  const nextId = () =>
    Math.max(
      0,
      ...draft.tasks.map((t) => t.id),
      ...Object.keys(draft.baseline ?? {}).map(Number),
    );

  function patchTask(id: number, change: Partial<Task>) {
    setDraft({
      ...draft,
      tasks: draft.tasks.map((t) => (t.id === id ? { ...t, ...change } : t)),
    });
  }

  function addTasks(
    items: { name: string; duration: number }[],
    at: { after: number } | { phase: string } | null,
    focus = true,
  ) {
    let id = nextId();
    const created: Task[] = items.map((item) => ({
      id: ++id,
      name: item.name,
      wbs: "1",
      duration: item.duration,
      earliest: null,
      fixed_finish: null,
      progress: 0,
      links: [],
      quantity: null,
      calendar: "",
    }));
    restructure(
      insert(
        tree,
        created.map((t) => t.id),
        at,
      ),
      (p) => ({ ...p, tasks: [...p.tasks, ...created] }),
    );
    if (focus && created.length)
      focusNext.current = { id: created[0].id, field: "name" };
    return created;
  }

  // As in Project: typing a start sets «no empezar antes de» that date;
  // typing a finish changes the duration, counting working days.
  function setStart(id: number, value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    const t = tasks.get(id)!;
    // Retrying the same activity keeps what «Dejarla como estaba» restores.
    setRequest((r) =>
      r && r.id === id
        ? { ...r, value }
        : { id, value, before: t.earliest, removed: [] },
    );
    // If the draft already failed before this edit, a failure is not its.
    // A retry on the same activity whose failure was already its own keeps
    // being attributed to it.
    const retry = request?.id === id && !startChecked.current;
    startChecked.current = !!problem && !retry;
    patchTask(id, { earliest: value });
    if (!workdays(value, value, draft, t.calendar))
      setNotice(
        `El ${shortDate(value)} no es laborable para esta actividad: se pasa al siguiente día laborable posible.`,
      );
  }
  function setFinish(id: number, value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    const t = tasks.get(id)!;
    const start = computed.get(id)?.start ?? t.earliest ?? draft.start;
    if (!value) return;
    if (value < start) {
      setNotice(
        `No se cambió: el fin no puede ser anterior al inicio (${shortDate(start)}).`,
      );
      return;
    }
    if (!workdays(value, value, draft, t.calendar)) {
      setNotice(
        `No se cambió: el ${shortDate(value)} no es día laborable para esta actividad.`,
      );
      return;
    }
    const length = workdays(start, value, draft, t.calendar);
    if (length > 3650) {
      setNotice("No se cambió: la duración no puede pasar de 3650 días.");
      return;
    }
    const { [id]: _, ...rest } = durations;
    setDurations(rest);
    // A delivery date set under «Terminar exactamente el» moves with the
    // typed finish instead of being dropped.
    patchTask(id, {
      duration: Math.max(1, length),
      ...(t.fixed_finish ? { fixed_finish: value } : {}),
    });
  }

  function commitTyped(id: number, input: HTMLInputElement) {
    const text = input.value.trim();
    if (!text) {
      setTyped(({ [id]: _, ...rest }) => rest);
      return;
    }
    const t = tasks.get(id)!;
    const picked = pickList.find((o) => o.text === text);
    if (picked && t.links.some((l) => l.predecessor === picked.id)) {
      setTyped(({ [id]: _, ...rest }) => rest);
      input.value = "";
      return;
    }
    const {
      links: parsed,
      error,
      explicit = [],
    } = picked
      ? picked.id === id
        ? { links: [], error: "Una actividad no puede depender de sí misma." }
        : {
            links: [
              {
                predecessor: picked.id,
                relation: "FS" as const,
                lag: 0,
              },
            ],
            error: "",
          }
      : parsePredecessors(text, draft.tasks, id);
    if (error) {
      // Kept with its text, so it survives folding the phase.
      setTyped({ ...typed, [id]: { error, text } });
      return;
    }
    // An existing predecessor named again without a relation or lag
    // keeps its settings.
    const links = parsed.filter(
      (l) =>
        explicit.includes(l.predecessor) ||
        !t.links.some((x) => x.predecessor === l.predecessor),
    );
    const after = dependents(draft.tasks, id);
    const circle = links.find((l) => after.has(l.predecessor));
    if (circle) {
      setTyped({
        ...typed,
        [id]: {
          error: `«${names.get(circle.predecessor)}» ya depende de esta actividad: se formaría un círculo.`,
          text,
        },
      });
      return;
    }
    const others = t.links.filter(
      (l) => !links.some((x) => x.predecessor === l.predecessor),
    );
    patchTask(id, { links: [...others, ...links] });
    setTyped(({ [id]: _, ...rest }) => rest);
    input.value = "";
  }

  function startDrag(e: React.PointerEvent, id: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    // Commit any open cell first, against the dates it was opened with.
    (document.activeElement as HTMLElement | null)?.blur();
    rowsRef.current?.setPointerCapture(e.pointerId);
    setDrag({
      from: id,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
    });
  }

  function finishDrag(e: React.PointerEvent) {
    if (!drag) return;
    const moved = Math.abs(drag.x - drag.x0) + Math.abs(drag.y - drag.y0);
    const from = drag.from;
    setDrag(null);
    if (moved < 6) {
      setActive({ kind: "task", id: from });
      return;
    }
    dragged.current = true;
    setTimeout(() => (dragged.current = false), 0);
    const target = (
      document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null
    )?.closest<HTMLElement>("[data-row-task]");
    const to = Number(target?.dataset.rowTask);
    if (!to || to === from) return;
    if (!tasks.get(to)?.name.trim() || !tasks.get(from)?.name.trim()) {
      setNotice("Ponle nombre a la actividad antes de enlazarla.");
      return;
    }
    const t = tasks.get(to)!;
    if (t.links.some((l) => l.predecessor === from)) {
      setNotice(
        `«${names.get(to)}» ya depende de «${names.get(from)}». Cambia cómo se relacionan en el detalle de la actividad.`,
      );
      return;
    }
    if (dependents(draft.tasks, to).has(from)) {
      setNotice(
        `No se creó el vínculo: «${names.get(from)}» ya depende de «${names.get(to)}», así que se formaría un círculo.`,
      );
      return;
    }
    patchTask(to, {
      links: [...t.links, { predecessor: from, relation: "FS", lag: 0 }],
    });
    setNotice(
      `Vínculo añadido: «${names.get(to)}» empezará cuando termine «${names.get(from)}».`,
    );
  }

  function addLink(to: number, from: number) {
    const t = tasks.get(to)!;
    if (t.links.some((l) => l.predecessor === from)) return;
    if (dependents(draft.tasks, to).has(from)) {
      setNotice(
        `No se creó el vínculo: «${names.get(from)}» ya depende de «${names.get(to)}», así que se formaría un círculo.`,
      );
      return;
    }
    patchTask(to, {
      links: [...t.links, { predecessor: from, relation: "FS", lag: 0 }],
    });
  }

  function removeTasks(ids: number[]) {
    const drop = new Set(ids);
    if (unlinked && drop.has(unlinked.id)) setUnlinked(null);
    setTyped((raw) =>
      Object.fromEntries(Object.entries(raw).filter(([id]) => !drop.has(+id))),
    );
    setDurations((raw) =>
      Object.fromEntries(Object.entries(raw).filter(([id]) => !drop.has(+id))),
    );
    restructure(remove(tree, ids), (p) => ({
      ...p,
      baseline: Object.fromEntries(
        Object.entries(p.baseline ?? {}).filter(([id]) => !drop.has(+id)),
      ),
      tasks: p.tasks
        .filter((t) => !drop.has(t.id))
        .map((t) => ({
          ...t,
          links: t.links.filter((l) => !drop.has(l.predecessor)),
        })),
    }));
    setSelected(new Set());
    if (active?.kind === "task" && drop.has(active.id)) setActive(null);
  }

  function onPaste(e: ClipboardEvent) {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\n\t]/.test(text.trim())) return; // a single value: normal paste
    const items = parsePaste(text);
    lastChange.current = { at: 0, field: null }; // its own undo step
    if (!items.length) return;
    e.preventDefault();
    const focused = Number(
      (document.activeElement as HTMLElement | null)?.dataset.task,
    );
    const current = tasks.get(focused);
    if (current && !current.name.trim()) {
      // Fill the empty row first, then add the rest after it.
      const [first, ...rest] = items;
      const filled = {
        ...draft,
        tasks: draft.tasks.map((t) =>
          t.id === focused
            ? { ...t, name: first.name, duration: first.duration }
            : t,
        ),
      };
      let id = nextId();
      const created: Task[] = rest.map((item) => ({
        id: ++id,
        name: item.name,
        wbs: "1",
        duration: item.duration,
        earliest: null,
        fixed_finish: null,
        progress: 0,
        links: [],
        quantity: null,
        calendar: "",
      }));
      const { plan, codes } = renumber(
        insert(
          tree,
          created.map((t) => t.id),
          { after: focused },
        ),
        { ...filled, tasks: [...filled.tasks, ...created] },
      );
      setFolded(
        (f) =>
          new Set([...f].map((c) => codes.get(c)).filter(Boolean) as string[]),
      );
      setDraft(plan);
    } else addTasks(items, current ? { after: focused } : null, false);
    setNotice(
      `Se pegaron ${items.length} ${items.length === 1 ? "actividad" : "actividades"}.`,
    );
  }

  function onCellKey(e: KeyboardEvent<HTMLInputElement>, id: number) {
    const field = e.currentTarget.dataset.field!;
    const taskRows = visible.filter((r) => r.kind === "task") as {
      id: number;
    }[];
    const here = taskRows.findIndex((r) => r.id === id);
    if (e.key === "Enter") {
      e.preventDefault();
      if (!tasks.get(id)?.name.trim()) return;
      const next = taskRows[here + 1];
      if (next && !tasks.get(next.id)?.name.trim())
        focusNext.current = { id: next.id, field: "name" };
      else addTasks([{ name: "", duration: 1 }], { after: id });
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = taskRows[here + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        e.preventDefault();
        document.getElementById(`cell-${next.id}-${field}`)?.focus();
      }
    }
  }

  function toggleSelect(id: number, range: boolean) {
    const next = new Set(selected);
    if (range && anchor !== null) {
      const a = sequence.indexOf(anchor),
        b = sequence.indexOf(id);
      for (const i of sequence.slice(Math.min(a, b), Math.max(a, b) + 1))
        next.add(i);
    } else if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
    setAnchor(id);
  }

  async function save() {
    setSaving(true);
    setNotice("");
    const sent = draft;
    try {
      await mutate("/plan", cleaned(sent), "PUT");
      // Editing is locked while saving; this guards any change that slips in.
      if (latest.current !== sent) return;
      try {
        sessionStorage.removeItem(storeKey);
      } catch {
        // Nothing to clean.
      }
      setDirty(false);
      setDurations({});
      lastChange.current = { at: 0, field: null };
      setNotice("Cronograma guardado.");
      setImported(null);
      setUnlinked(null);
      setRequest(null);
    } catch (e) {
      setProblem({
        message: cleanError(e),
        info: (e as Error & { info?: ErrorInfo }).info,
      });
    } finally {
      setSaving(false);
    }
  }

  function setBaseline(clear: boolean) {
    setDraft({
      ...draft,
      baseline: clear
        ? {}
        : Object.fromEntries(
            timeline.schedule.map((r) => [
              r.id,
              {
                start: r.start,
                finish: r.finish,
                duration: r.duration,
                at_day_end: !!r.at_day_end,
              },
            ]),
          ),
      baseline_saved: clear ? null : today(),
    });
  }

  // Errors per cell: the server's (one activity and field, or a cycle)
  // plus durations that are not valid numbers yet.
  const cellError = (id: number, field: string) => {
    if (localErrors[id]?.[field]) return localErrors[id][field];
    const info = problem?.info;
    if (!info) return "";
    if (field === "links" && info.cycle.includes(id)) return problem!.message;
    if (info.task !== id) return "";
    const where =
      info.field === "wbs" || info.field === "id"
        ? "name"
        : info.field === "duration"
          ? "duration"
          : info.field === "links"
            ? "links"
            : "row";
    return where === field ? problem!.message : "";
  };

  // ----- Gantt geometry -----
  const starts = [
    draft.start,
    ...timeline.schedule.map((r) => r.start),
    ...timeline.schedule.flatMap((r) => (r.baseline ? [r.baseline.start] : [])),
  ];
  // Deadlines widen the chart by at most a year on each side; farther ones
  // show at the edge (see deadlineLeft).
  const workStart = Math.min(...starts.map(toDay));
  const workEnd = Math.max(
    workStart,
    ...timeline.schedule.map((r) => toDay(r.finish)),
  );
  const nearDeadlines = timeline.schedule.flatMap((r) =>
    r.deadline &&
    toDay(r.deadline) >= workStart - 365 &&
    toDay(r.deadline) <= workEnd + 365
      ? [r.deadline]
      : [],
  );
  starts.push(...nearDeadlines);
  const ends = [
    ...timeline.schedule.map((r) => r.finish),
    ...nearDeadlines,
    ...timeline.schedule.flatMap((r) =>
      r.baseline ? [r.baseline.finish] : [],
    ),
    ...(draft.status_date ? [draft.status_date] : []),
  ];
  const origin = Math.min(...starts.map(toDay)) - 2;
  const last = Math.max(origin + 28, ...ends.map(toDay)) + 4;
  const span = last - origin + 1;
  // Below this the dates don't fit; the planner's own width decides it.
  const narrow = width < 620;
  const canResize = !narrow && width - 240 - FIXED_COLS > 260;
  // The chosen widths, shrunk if needed so at least 240 px of Gantt shows.
  const room = Math.max(240, width - 240 - FIXED_COLS);
  // As chosen, within the room left for them: «Actividad» first, then
  // «Predecesoras»; each keeps at least 120 px.
  const shownName = Math.min(Math.max(cols.name, 120), room - 120);
  const shown = {
    name: shownName,
    preds: Math.min(Math.max(cols.preds, 120), room - shownName),
  };
  // A resize moves the edge one to one, up to the room available.
  const resize = (column: "name" | "preds", value: number) =>
    setCols((c) => ({
      ...c,
      [column]: clampCol(
        Math.min(value, column === "name" ? room - 120 : room - shown.name),
      ),
    }));
  const tableWidth = narrow
    ? Math.max(320, width - 40)
    : FIXED_COLS + shown.name + shown.preds;
  const fitPx = Math.max(0.05, (width - tableWidth - 4) / span);
  const px = zoom ?? (scale === "fit" ? fitPx : SCALES[scale]);
  const timelineWidth = Math.ceil(span * px);
  const x = (date: string, end = false) =>
    (toDay(date) - origin + (end ? 1 : 0)) * px;

  const ticks = useMemo(() => {
    const top: { left: number; text: string }[] = [];
    const bottom: { left: number; text: string; off?: boolean }[] = [];
    const project = new Set(draft.weekdays);
    const holidays = new Set(draft.holidays);
    for (let d = origin; d <= last; d++) {
      const iso = fromDay(d);
      const dt = new Date(d * DAY);
      const left = (d - origin) * px;
      const first = dt.getUTCDate() === 1 || d === origin;
      if (px < 4) {
        if ((dt.getUTCMonth() === 0 && dt.getUTCDate() === 1) || d === origin)
          top.push({ left, text: String(dt.getUTCFullYear()) });
        // Fewer month labels when months are narrow.
        const month = dt.getUTCMonth();
        const every = 30 * px >= 26 ? 1 : 90 * px >= 26 ? 3 : 0;
        if (first && every && month % every === 0)
          bottom.push({ left, text: label(iso, { month: "short" }) });
      } else {
        // The partial month at the left edge is labelled only if it is wide.
        if (dt.getUTCDate() === 1 || (d === origin && dt.getUTCDate() <= 20))
          top.push({
            left,
            text: label(iso, {
              month: px >= 20 ? "long" : "short",
              year: "numeric",
            }),
          });
        const weekday = (dt.getUTCDay() + 6) % 7;
        if (px >= 22)
          bottom.push({
            left,
            text: `${WEEKDAYS[weekday][0]} ${dt.getUTCDate()}`,
            off: !project.has(weekday) || holidays.has(iso),
          });
        else if (weekday === 0)
          bottom.push({ left, text: String(dt.getUTCDate()) });
      }
    }
    return { top, bottom };
  }, [origin, last, px, scale, draft.weekdays, draft.holidays]);

  const nonWorking = useMemo(() => {
    if (px < 5) return [];
    const out: number[] = [];
    const project = new Set(draft.weekdays);
    const holidays = new Set(draft.holidays);
    for (let d = origin; d <= last; d++) {
      const weekday = (new Date(d * DAY).getUTCDay() + 6) % 7;
      if (!project.has(weekday) || holidays.has(fromDay(d))) out.push(d);
    }
    return out;
  }, [origin, last, px, draft.weekdays, draft.holidays]);

  const rowIndex = new Map<number, number>();
  visible.forEach((r, i) => r.kind === "task" && rowIndex.set(r.id, i));
  const arrows: {
    d: string;
    critical: boolean;
    key: string;
    from: number;
    to: number;
  }[] = [];
  // A path through the given points with its corners rounded.
  const rounded = (points: [number, number][], r = 5) => {
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length - 1; i++) {
      const [px, py] = points[i - 1];
      const [x, y] = points[i];
      const [nx, ny] = points[i + 1];
      const inLen = Math.hypot(x - px, y - py);
      const outLen = Math.hypot(nx - x, ny - y);
      const k = Math.min(r, inLen / 2, outLen / 2);
      if (!k) {
        d += ` L${x} ${y}`;
        continue;
      }
      const ax = x - ((x - px) / inLen) * k,
        ay = y - ((y - py) / inLen) * k;
      const bx = x + ((nx - x) / outLen) * k,
        by = y + ((ny - y) / outLen) * k;
      d += ` L${ax} ${ay} Q${x} ${y} ${bx} ${by}`;
    }
    const [lx, ly] = points[points.length - 1];
    return d + ` L${lx} ${ly}`;
  };
  for (const t of draft.tasks) {
    const to = computed.get(t.id);
    const yTo = rowIndex.get(t.id);
    if (!to || yTo === undefined) continue;
    for (const link of t.links) {
      const from = computed.get(link.predecessor);
      const yFrom = rowIndex.get(link.predecessor);
      if (!from || yFrom === undefined) continue;
      const edge = (r: Scheduled, finish: boolean) =>
        r.milestone
          ? x(r.start, !!r.at_day_end)
          : finish
            ? x(r.finish, true)
            : x(r.start);
      const x1 = edge(from, link.relation === "FS" || link.relation === "FF");
      const x2 = edge(to, link.relation === "FF" || link.relation === "SF");
      const y1 = yFrom * ROW + ROW / 2,
        y2 = yTo * ROW + ROW / 2;
      const toEnd = link.relation === "FF" || link.relation === "SF";
      const edgeY = y2 + (y2 > y1 ? -ROW / 2 + 4 : ROW / 2 - 4);
      // Too close to come in from the side (the successor starts right at,
      // or a little before, the predecessor's end): the arrow drops onto
      // the top of the bar instead, as in Project.
      // Where the successor is drawn: a milestone is a 16 px diamond
      // around its instant, an activity its bar.
      const center = to.milestone ? x(to.start, !!to.at_day_end) : 0;
      const span = to.milestone
        ? [center - 8, center + 8]
        : [x(to.start), x(to.finish, true)];
      const dropX = to.milestone
        ? center
        : toEnd
          ? Math.min(x1 + 4, x2 - 4)
          : Math.max(x1 + 4, x2 + 4);
      const down = y2 > y1;
      const drop =
        down &&
        !(!toEnd && x2 >= x1 + 10) &&
        !(toEnd && x2 <= x1 - 10) &&
        // The arrow lands on the drawn shape, not beside it.
        dropX >= span[0] + 2 &&
        dropX <= span[1] - 2 &&
        // and the predecessor is close enough to come straight down.
        Math.abs(dropX - x1) <= 12;
      // Top of the successor's bar (bars start 9 px into the row).
      const barTop = yTo * ROW + (to.milestone ? 6 : 8);
      const d = drop
        ? rounded([
            [x1, y1],
            [dropX, y1],
            [dropX, barTop],
          ])
        : !toEnd && x2 >= x1 + 10
          ? rounded([
              [x1, y1],
              [x1 + 6, y1],
              [x1 + 6, y2],
              [x2 - 1, y2],
            ])
          : rounded([
              [x1, y1],
              [x1 + 6, y1],
              [x1 + 6, edgeY],
              [toEnd ? x2 + 10 : x2 - 10, edgeY],
              [toEnd ? x2 + 10 : x2 - 10, y2],
              [toEnd ? x2 + 1 : x2 - 1, y2],
            ]);
      // Critical only when this link is the one driving the successor.
      const driving =
        to.driver?.type === "link" &&
        to.driver.predecessor === link.predecessor;
      arrows.push({
        d,
        critical: !!(from.critical && to.critical && driving),
        key: `${link.predecessor}-${t.id}`,
        from: link.predecessor,
        to: t.id,
      });
    }
  }

  const fitScroll = () => {
    setZoom(null);
    setScale("fit");
    scroller.current?.scrollTo({ left: 0 });
  };
  // Zoom in or out keeping a point of the chart (the middle, or the mouse)
  // where it is on screen.
  const MIN_ZOOM = Math.min(fitPx, 0.5);
  const MAX_ZOOM = 80;
  // Where the chart begins on screen, from the pane's left edge: the table
  // stays pinned except in very narrow planners, where it scrolls away.
  const chartEdge = (pane: HTMLElement) =>
    width < 560 ? Math.max(0, tableWidth - pane.scrollLeft) : tableWidth;
  function zoomBy(factor: number, screenX?: number) {
    const pane = scroller.current;
    if (!pane) return;
    const box = pane.getBoundingClientRect();
    const edge = chartEdge(pane);
    // Chart position under a screen point: content x minus the table.
    const at =
      (screenX !== undefined
        ? screenX - box.left
        : edge + (pane.clientWidth - edge) / 2) - tableWidth;
    const day = (pane.scrollLeft + at) / px;
    // The limits stop a zoom; they never turn it the other way.
    const next =
      factor > 1
        ? Math.min(Math.max(MAX_ZOOM, px), px * factor)
        : Math.max(Math.min(MIN_ZOOM, px), px * factor);
    if (next === px) return;
    zoomAnchor.current = { day, at };
    setZoom(next);
  }
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    if (!a || !scroller.current) return;
    zoomAnchor.current = null;
    scroller.current.scrollLeft = Math.max(0, a.day * px - a.at);
  }, [px]);
  // Ctrl + wheel (or a trackpad pinch) over the chart zooms it.
  useEffect(() => {
    const pane = scroller.current;
    if (!pane) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const box = pane.getBoundingClientRect();
      if (e.clientX < box.left + chartEdge(pane)) return;
      if (!e.deltaY) return; // sideways gestures keep scrolling
      e.preventDefault();
      // Proportional to the gesture: a trackpad pinch sends many small
      // steps, a mouse wheel a few big ones (about ±100 each).
      const lines = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      zoomBy(
        Math.exp(-Math.max(-300, Math.min(300, lines)) * 0.002),
        e.clientX,
      );
    };
    pane.addEventListener("wheel", wheel, { passive: false });
    return () => pane.removeEventListener("wheel", wheel);
  });
  const activeTask = active?.kind === "task" ? tasks.get(active.id) : undefined;
  const activePhase =
    active?.kind === "phase" ? phaseRows.get(active.code) : undefined;
  const chosen = sequence.filter((id) => selected.has(id));
  // Why a start typed in the table is not honoured, if it is not.
  const startHold = useMemo(() => {
    if (!request) return null;
    const t = tasks.get(request.id);
    if (!t || t.earliest !== request.value) return null;
    // The recalculation failed because of it: offer to undo.
    if (!fresh)
      // Only for the preview of this very draft, wherever the error is.
      return problem && failedDraft.current === draft && !startChecked.current
        ? { t, d: undefined, why: null as string | null, failed: true }
        : null;
    const row = computed.get(request.id);
    if (!row) return null;
    // Nothing can start before the project, so that is the floor.
    const early = request.value < draft.start;
    const floor = firstWorkday(
      early ? draft.start : request.value,
      draft,
      t.calendar,
    );
    if (!floor) return null;
    const held = row.start > floor;
    if (!held && !early) return { t, d: undefined, why: null, honoured: true };
    // Before the project start, that is the reason, whatever else holds it.
    const d = held && !early ? row.driver : undefined;
    const why = early
      ? `el proyecto empieza el ${shortDate(draft.start)}`
      : d?.type === "link"
        ? `depende de «${names.get(d.predecessor)}», que la deja empezar el ${shortDate(row.start)}`
        : d?.type === "fixed_finish"
          ? `debe terminar el ${shortDate(d.date)} y dura ${days(row.duration)}`
          : null;
    return why ? { t, d, why } : null;
  }, [request, tasks, fresh, problem, computed, draft, names]);
  // Once honoured, its undo is no longer offered.
  useEffect(() => {
    if (startHold && "honoured" in startHold) setRequest(null);
  }, [startHold]);

  const pickList = draft.tasks
    .filter((t) => t.name.trim())
    .map((t) => ({ id: t.id, text: `${t.wbs} · ${t.name}` }));
  const baselineSet = Object.keys(draft.baseline ?? {}).length > 0;

  return (
    <section
      className="panel planner"
      onKeyDown={onUndoKeys}
      style={colorVars(draft.colors)}
    >
      <div className="planner-top">
        <label className="planner-start">
          Inicio del proyecto
          <input
            type="date"
            disabled={saving}
            value={draft.start}
            onChange={(e) =>
              e.target.value && setDraft({ ...draft, start: e.target.value })
            }
          />
        </label>
        <button disabled={saving} onClick={() => setCalendarOpen(true)}>
          <CalendarDays size={15} /> Calendario y seguimiento
        </button>
        <div className="planner-save">
          {dirty && <span className="unsaved">Cambios sin guardar</span>}
          {notice && (
            <span className="saved" role="status">
              {notice}
            </span>
          )}
          <button
            className="primary"
            disabled={
              !dirty ||
              saving ||
              importing ||
              !!problem ||
              !!Object.keys(localErrors).length
            }
            onClick={save}
          >
            <Save size={15} /> {saving ? "Guardando…" : "Guardar cronograma"}
          </button>
        </div>
      </div>

      <div
        className="planner-toolbar"
        role="toolbar"
        aria-label="Edición del cronograma"
        inert={saving}
      >
        <button
          onClick={() => travel(true)}
          disabled={!past.current.length}
          title="Deshacer (Ctrl+Z)"
          aria-keyshortcuts="Control+Z"
        >
          <Undo2 size={15} /> Deshacer
        </button>
        <button
          onClick={() => travel(false)}
          disabled={!future.current.length}
          title="Rehacer (Ctrl+Y)"
          aria-keyshortcuts="Control+Y"
        >
          <Redo2 size={15} /> Rehacer
        </button>
        <button
          onClick={() =>
            addTasks(
              [{ name: "", duration: 1 }],
              active?.kind === "task"
                ? { after: active.id }
                : active?.kind === "phase"
                  ? { phase: active.code }
                  : null,
            )
          }
        >
          <Plus size={15} /> Actividad
        </button>
        <button
          onClick={() =>
            addTasks(
              [{ name: "Entrega", duration: 0 }],
              active?.kind === "task" ? { after: active.id } : null,
            )
          }
        >
          <Diamond size={15} /> Hito
        </button>
        <span className="planner-divider" />
        <button
          disabled={chosen.length < 2}
          onClick={() => {
            const chained = chain(draft.tasks, chosen, sequence);
            // A new link closes a circle when its predecessor ends up
            // depending on its successor.
            const groups = circleGroups(chained);
            const closes = chained.some((t) => {
              const before = new Set(
                tasks.get(t.id)?.links.map((l) => l.predecessor),
              );
              return t.links.some(
                (l) =>
                  !before.has(l.predecessor) &&
                  groups.has(t.id) &&
                  groups.get(l.predecessor) === groups.get(t.id),
              );
            });
            if (closes) {
              setNotice(
                "No se encadenaron: alguna de las actividades ya depende de una que va después, y se formaría un círculo.",
              );
              return;
            }
            setDraft({ ...draft, tasks: chained });
            setNotice(`Se encadenaron ${chosen.length} actividades en orden.`);
          }}
        >
          <Link2 size={15} /> Encadenar
        </button>
        {phaseName === null ? (
          <button disabled={!chosen.length} onClick={() => setPhaseName("")}>
            <FolderPlus size={15} /> Agrupar en fase
          </button>
        ) : (
          <form
            className="phase-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!phaseName.trim()) return;
              restructure(group(tree, chosen, phaseName.trim(), sequence));
              setSelected(new Set());
              setPhaseName(null);
            }}
          >
            <input
              autoFocus
              aria-label="Nombre de la nueva fase"
              placeholder="Ej. Cimentación"
              value={phaseName}
              maxLength={160}
              onChange={(e) => setPhaseName(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setPhaseName(null)}
            />
            <button className="primary" disabled={!phaseName.trim()}>
              Crear fase
            </button>
            <button
              type="button"
              aria-label="Cancelar"
              onClick={() => setPhaseName(null)}
            >
              <X size={14} />
            </button>
          </form>
        )}
        <button disabled={!chosen.length} onClick={() => removeTasks(chosen)}>
          <Trash2 size={15} /> Eliminar
        </button>
        {!!chosen.length && (
          <span className="planner-count">
            {chosen.length}{" "}
            {chosen.length === 1 ? "seleccionada" : "seleccionadas"}
          </span>
        )}
        <span className="planner-divider" />
        <label className="planner-scale">
          Escala
          <select
            value={zoom === null ? scale : "custom"}
            onChange={(e) => {
              setZoom(null);
              setScale(e.target.value as Scale);
            }}
          >
            <option value="day">Días</option>
            <option value="week">Semanas</option>
            <option value="month">Meses</option>
            <option value="fit">Todo el cronograma</option>
            {zoom !== null && (
              <option value="custom" disabled>
                Zoom personalizado
              </option>
            )}
          </select>
        </label>
        <label className="planner-scale">
          Vínculos
          <select
            value={linkView}
            onChange={(e) => setLinkView(e.target.value as LinkView)}
            title="Qué flechas de dependencia mostrar"
          >
            <option value="all">Todos</option>
            <option value="critical">Solo ruta crítica</option>
            <option value="selected">Solo de la actividad elegida</option>
            <option value="none">Ocultar</option>
          </select>
        </label>
        <span className="zoom-buttons" role="group" aria-label="Zoom del Gantt">
          <button
            onClick={() => zoomBy(0.8)}
            disabled={px <= MIN_ZOOM}
            title="Alejar: ver más tiempo (Ctrl + rueda del mouse)"
            aria-label="Alejar"
          >
            <ZoomOut size={15} />
          </button>
          <button
            onClick={() => zoomBy(1.25)}
            disabled={px >= MAX_ZOOM}
            title="Acercar: ver más detalle (Ctrl + rueda del mouse)"
            aria-label="Acercar"
          >
            <ZoomIn size={15} />
          </button>
        </span>
        <button onClick={fitScroll} title="Ajustar al cronograma completo">
          <Maximize2 size={15} /> Ajustar
        </button>
        <button
          onClick={() => setBaseline(false)}
          disabled={!timeline.schedule.length || !fresh || !!problem}
          title={!fresh ? "Espera a que se recalculen las fechas" : undefined}
        >
          <Flag size={15} />{" "}
          {baselineSet ? "Actualizar línea base" : "Fijar línea base"}
        </button>
        {baselineSet && (
          <button onClick={() => setBaseline(true)}>Quitar línea base</button>
        )}
        <ColorMenu
          colors={draft.colors ?? {}}
          baseline={baselineSet}
          setColors={(colors) => setDraft({ ...draft, colors })}
        />
        <PrintMenu
          disabled={!timeline.schedule.length || !fresh || printing}
          waiting={!fresh}
          print={(links) => {
            setPrintLinks(links);
            setPrinting(true);
          }}
        />
        <button
          disabled={dirty || exporting}
          title={
            dirty
              ? "Guarda el cronograma antes de exportarlo"
              : "Descarga el cronograma para abrirlo en Microsoft Project"
          }
          onClick={exportXml}
        >
          <Download size={15} /> {exporting ? "Exportando…" : "Exportar XML"}
        </button>
        <label
          className={"btn" + (importing || saving ? " disabled" : "")}
          title="Trae un cronograma guardado como XML desde Microsoft Project"
        >
          <Upload size={15} /> {importing ? "Importando…" : "Importar XML"}
          <input
            type="file"
            accept=".xml,application/xml,text/xml"
            className="sr-only"
            disabled={importing || saving}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void importXml(file);
            }}
          />
        </label>
      </div>
      {exportError && (
        <div className="error planner-problem" role="alert">
          <span>No se exportó el cronograma: {exportError}</span>
          <button onClick={() => setExportError("")}>Cerrar</button>
        </div>
      )}
      {importError && (
        <div className="error planner-problem" role="alert">
          <span>No se importó el archivo: {importError}</span>
          <button onClick={() => setImportError("")}>Cerrar</button>
        </div>
      )}
      {imported && (
        <div className="notice planner-problem" role="status">
          <span>
            Se importaron {imported.count}{" "}
            {imported.count === 1 ? "actividad" : "actividades"} de «
            {imported.file}». Revísalas y pulsa <b>Guardar cronograma</b>; si no
            era lo que querías, pulsa <b>Deshacer</b>.
            {!!imported.notes.length && (
              <ul className="import-notes">
                {imported.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </span>
          <button onClick={() => setImported(null)}>Entendido</button>
        </div>
      )}

      {stale && (
        <div className="notice planner-problem" role="status">
          Tienes cambios sin guardar de antes, pero el cronograma guardado
          cambió después (por ejemplo, desde otra pestaña). Si los recuperas,
          reemplazarán esa versión al guardar.
          <button
            onClick={() => {
              setDraft(stale);
              setStale(null);
            }}
          >
            Reemplazar con mis cambios
          </button>
          <button
            onClick={() => {
              try {
                sessionStorage.removeItem(storeKey);
              } catch {
                // Nothing to clean.
              }
              setStale(null);
            }}
          >
            Descartar mis cambios
          </button>
        </div>
      )}
      {unlinked &&
        tasks.get(unlinked.id) &&
        !tasks.get(unlinked.id)!.quantity && (
          <div className="notice planner-problem" role="status">
            <span>
              «{names.get(unlinked.id)}» ahora dura lo que escribiste; antes se
              calculaba con cantidades.
            </span>
            <button
              disabled={saving}
              onClick={() => {
                const { [unlinked.id]: _, ...rest } = durations;
                setDurations(rest);
                patchTask(unlinked.id, { quantity: unlinked.quantity });
                setUnlinked(null);
              }}
            >
              Volver a calcularla con cantidades
            </button>
            <button onClick={() => setUnlinked(null)}>Entendido</button>
          </div>
        )}
      {(() => {
        if (!request || !startHold || "honoured" in startHold) return null;
        const { t, d, why } = startHold;
        return (
          <div className="notice planner-problem" role="status">
            <span>
              {why
                ? `«${names.get(request.id)}» no puede empezar el ${shortDate(request.value)} porque ${why}.`
                : `El nuevo inicio de «${names.get(request.id)}» (${shortDate(request.value)}) no se puede aplicar.`}
            </span>
            {d?.type === "link" && (
              <button
                disabled={saving}
                onClick={() => {
                  setRequest({
                    ...request,
                    removed: [
                      ...request.removed,
                      ...t.links.filter((l) => l.predecessor === d.predecessor),
                    ],
                  });
                  patchTask(request.id, {
                    links: t.links.filter(
                      (l) => l.predecessor !== d.predecessor,
                    ),
                  });
                }}
              >
                Quitar el vínculo con «{names.get(d.predecessor)}»
              </button>
            )}
            <button
              disabled={saving}
              onClick={() => {
                // Back to how it was: date and any link taken out here.
                patchTask(request.id, {
                  earliest: request.before ?? null,
                  links: [
                    ...t.links,
                    ...request.removed.filter(
                      (l) =>
                        tasks.has(l.predecessor) &&
                        !t.links.some((x) => x.predecessor === l.predecessor),
                    ),
                  ],
                });
                setRequest(null);
              }}
            >
              Dejarla como estaba
            </button>
          </div>
        );
      })()}
      {(() => {
        // A cell error inside a folded phase still blocks saving: say where.
        const shown = new Set(
          visible.flatMap((r) => (r.kind === "task" ? [r.id] : [])),
        );
        const hidden = Object.keys(localErrors)
          .map(Number)
          .find((id) => !shown.has(id));
        if (hidden === undefined) return null;
        return (
          <div className="error planner-problem" role="alert">
            Hay un dato por corregir en «{names.get(hidden)}», dentro de una
            fase plegada.
            <button
              onClick={() => {
                setFolded(new Set());
                setActive({ kind: "task", id: hidden });
              }}
            >
              Mostrar
            </button>
          </div>
        );
      })()}
      {problem && (
        <div className="error planner-problem" role="alert">
          {problem.message}
          {(() => {
            // A circle: one button per link of it, to break it. Only while
            // the alert still describes the draft on screen.
            const cycle = problem.info?.cycle ?? [];
            if (cycle.length < 2 || failedDraft.current !== draft) return null;
            const pairs = cycle.flatMap((a, k) => {
              const b = cycle[(k + 1) % cycle.length];
              // Whichever of the two depends on the other.
              return tasks.get(a)?.links.some((l) => l.predecessor === b)
                ? [[a, b]]
                : tasks.get(b)?.links.some((l) => l.predecessor === a)
                  ? [[b, a]]
                  : [];
            });
            return pairs.map(([succ, pred]) => (
              <button
                key={`${succ}-${pred}`}
                onClick={() =>
                  patchTask(succ, {
                    links: tasks
                      .get(succ)!
                      .links.filter((x) => x.predecessor !== pred),
                  })
                }
              >
                Quitar: «{names.get(succ)}» depende de «{names.get(pred)}»
              </button>
            ));
          })()}
          {problem.info?.task && (
            <button
              onClick={() => {
                setActive({ kind: "task", id: problem.info!.task! });
                document
                  .getElementById(`cell-${problem.info!.task}-name`)
                  ?.focus();
              }}
            >
              Ir a la actividad
            </button>
          )}
        </div>
      )}

      <div
        className={"planner-body" + (active ? " with-details" : "")}
        inert={saving}
        aria-busy={saving}
      >
        <div
          className={
            "planner-scroll" +
            (narrow ? " compact" : "") +
            (width < 560 ? " narrow" : "")
          }
          ref={scroller}
          onPaste={onPaste}
          style={{
            ["--table-w" as string]: tableWidth + "px",
            ["--name-w" as string]: shown.name + "px",
            ["--preds-w" as string]: shown.preds + "px",
          }}
        >
          <div
            className="planner-canvas"
            style={{ width: tableWidth + timelineWidth }}
          >
            <div className="planner-row planner-head" style={{ height: HEAD }}>
              <div className="planner-cells">
                <span />
                <span>EDT</span>
                <span className="resizable">
                  Actividad
                  {canResize && (
                    <ColumnResizer
                      label="Actividad"
                      value={shown.name}
                      onChange={(name) => resize("name", name)}
                      reset={() =>
                        setCols((c) => ({ ...c, name: DEFAULT_COLS.name }))
                      }
                    />
                  )}
                </span>
                <span title="Duración en días laborables">Días</span>
                <span>Inicio</span>
                <span>Fin</span>
                <span className="resizable">
                  Predecesoras
                  {canResize && (
                    <ColumnResizer
                      label="Predecesoras"
                      value={shown.preds}
                      onChange={(preds) => resize("preds", preds)}
                      reset={() =>
                        setCols((c) => ({ ...c, preds: DEFAULT_COLS.preds }))
                      }
                    />
                  )}
                </span>
              </div>
              <div className="planner-axis" style={{ width: timelineWidth }}>
                {ticks.top.map((t) => (
                  <span
                    key={"t" + t.left}
                    className="axis-top"
                    style={{ left: t.left }}
                  >
                    {t.text}
                  </span>
                ))}
                {ticks.bottom.map((t) => (
                  <span
                    key={"b" + t.left}
                    className={"axis-bottom" + (t.off ? " off" : "")}
                    style={{
                      left: t.left,
                      width: px >= 22 ? px : undefined,
                    }}
                  >
                    {t.text}
                  </span>
                ))}
              </div>
            </div>

            <div
              className={
                "planner-rows" +
                (drag ? " linking" : "") +
                (panning ? " panning" : "")
              }
              ref={rowsRef}
              style={{ height: Math.max(1, visible.length) * ROW }}
              onPointerOver={(e) => {
                if (linkView === "none") return;
                const row = (e.target as HTMLElement).closest<HTMLElement>(
                  "[data-row-task]",
                );
                const id = row ? Number(row.dataset.rowTask) : null;
                if (id === hoverRef.current) return;
                hoverRef.current = id;
                paintLinks(id ?? (active?.kind === "task" ? active.id : null));
              }}
              onPointerLeave={() => {
                hoverRef.current = null;
                paintLinks(active?.kind === "task" ? active.id : null);
              }}
              onPointerDown={(e) => {
                // Dragging an empty part of the chart moves the view.
                const target = e.target as HTMLElement;
                const pane = scroller.current;
                if (
                  e.button !== 0 ||
                  !pane ||
                  target.closest("button, input, a, .planner-cells")
                )
                  return;
                const box = pane.getBoundingClientRect();
                if (e.clientX < box.left + chartEdge(pane)) return;
                if (pan.current) return; // already moving with another finger
                pan.current = {
                  id: e.pointerId,
                  x: e.clientX,
                  y: e.clientY,
                  left: pane.scrollLeft,
                  top: pane.scrollTop,
                };
                e.currentTarget.setPointerCapture(e.pointerId);
                setPanning(true);
              }}
              onPointerMove={(e) => {
                if (pan.current && pan.current.id !== e.pointerId) return;
                if (pan.current && scroller.current) {
                  scroller.current.scrollLeft =
                    pan.current.left - (e.clientX - pan.current.x);
                  scroller.current.scrollTop =
                    pan.current.top - (e.clientY - pan.current.y);
                  return;
                }
                if (drag) setDrag({ ...drag, x: e.clientX, y: e.clientY });
              }}
              onPointerUp={(e) => {
                if (pan.current) {
                  if (pan.current.id !== e.pointerId) return;
                  pan.current = null;
                  setPanning(false);
                  return;
                }
                finishDrag(e);
              }}
              onLostPointerCapture={(e) => {
                if (pan.current?.id === e.pointerId) {
                  pan.current = null;
                  setPanning(false);
                }
              }}
              onPointerCancel={() => {
                pan.current = null;
                setPanning(false);
                setDrag(null);
              }}
            >
              <div
                className="planner-shade"
                style={{ left: tableWidth, width: timelineWidth }}
                aria-hidden="true"
              >
                {nonWorking.map((d) => (
                  <i key={d} style={{ left: (d - origin) * px, width: px }} />
                ))}
                {draft.status_date && (
                  <b
                    className="status-marker"
                    style={{ left: x(draft.status_date, true) }}
                    title={`Fecha de seguimiento: ${longDate(draft.status_date)}`}
                  />
                )}
              </div>
              <svg
                ref={linksRef}
                className="planner-links"
                style={{ left: tableWidth }}
                width={timelineWidth}
                height={Math.max(1, visible.length) * ROW}
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id="arrow"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path d="M0 0 L8 4 L0 8 z" fill="var(--link-color)" />
                  </marker>
                  <marker
                    id="arrow-critical"
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path
                      d="M0 0 L8 4 L0 8 z"
                      fill="var(--g-critical, var(--critical))"
                    />
                  </marker>
                </defs>
                {drag &&
                  rowsRef.current &&
                  (() => {
                    const box = rowsRef.current.getBoundingClientRect();
                    return (
                      <line
                        className="drag-link"
                        x1={drag.x0 - box.left - tableWidth}
                        y1={drag.y0 - box.top}
                        x2={drag.x - box.left - tableWidth}
                        y2={drag.y - box.top}
                      />
                    );
                  })()}
                {(() => {
                  // The activity whose links stand out: under the mouse, or
                  // the one open in the details.
                  // The row under the mouse first, then the open activity.
                  const focus =
                    hoverRef.current ??
                    (active?.kind === "task" ? active.id : null);
                  // «Solo de la actividad elegida»: the open activity and the
                  // ticked ones; hovering only highlights.
                  const chosenIds = new Set(selected);
                  if (active?.kind === "task") chosenIds.add(active.id);
                  return arrows
                    .filter(
                      (a) =>
                        linkView === "all" ||
                        (linkView === "critical" && a.critical) ||
                        (linkView === "selected" &&
                          (chosenIds.has(a.from) || chosenIds.has(a.to))),
                    )
                    .map((a) => {
                      const related =
                        focus !== null && (a.from === focus || a.to === focus);
                      return (
                        <path
                          key={a.key}
                          d={a.d}
                          data-from={a.from}
                          data-to={a.to}
                          className={
                            (a.critical ? "critical" : "") +
                            (related ? " related" : "") +
                            (focus !== null && !related ? " faded" : "")
                          }
                          markerEnd={`url(#${a.critical ? "arrow-critical" : "arrow"})`}
                        />
                      );
                    });
                })()}
              </svg>

              {rowDrag?.target && (
                <div
                  className={
                    "phase" in rowDrag.target && !rowDrag.target.before
                      ? "row-drop-into"
                      : "row-drop-line"
                  }
                  style={{
                    top: rowDrag.target.y,
                    width: tableWidth + timelineWidth,
                    height:
                      "phase" in rowDrag.target && !rowDrag.target.before
                        ? rowDrag.target.height
                        : undefined,
                  }}
                  aria-hidden="true"
                />
              )}
              {visible.map((r) => {
                if (r.kind === "phase") {
                  const p = phaseRows.get(r.code);
                  const isActive =
                    active?.kind === "phase" && active.code === r.code;
                  return (
                    <div
                      key={"p" + r.code}
                      data-row-phase={r.code}
                      className={
                        "planner-row phase" + (isActive ? " active" : "")
                      }
                    >
                      <div className="planner-cells">
                        <span />
                        <span className="wbs">{r.code}</span>
                        <span
                          className="name"
                          style={{ paddingLeft: r.depth * 14 }}
                        >
                          <button
                            className="fold"
                            aria-expanded={!folded.has(r.code)}
                            aria-label={
                              (folded.has(r.code) ? "Mostrar " : "Plegar ") +
                              r.name
                            }
                            onClick={() => {
                              const next = new Set(folded);
                              if (next.has(r.code)) next.delete(r.code);
                              else next.add(r.code);
                              setFolded(next);
                            }}
                          >
                            {folded.has(r.code) ? (
                              <ChevronRight size={14} />
                            ) : (
                              <ChevronDown size={14} />
                            )}
                          </button>
                          <span className="name-field">
                            <input
                              className="cell"
                              id={`phase-${r.code}-name`}
                              data-plan=""
                              aria-label={`Nombre de la fase ${r.code}`}
                              value={r.name}
                              maxLength={160}
                              onFocus={() =>
                                setActive({ kind: "phase", code: r.code })
                              }
                              onChange={(e) =>
                                restructure(
                                  renamePhase(
                                    tree,
                                    r.code,
                                    e.target.value || " ",
                                  ),
                                )
                              }
                            />
                            {r.name.trim() && (
                              <span className="name-wrap" aria-hidden="true">
                                {r.name}
                              </span>
                            )}
                          </span>
                        </span>
                        <span
                          className="num"
                          title={
                            p ? days(p.duration) + " laborables" : undefined
                          }
                        >
                          {p ? p.duration : "—"}
                        </span>
                        <span title={p ? longDate(p.start) : undefined}>
                          {p ? cellDate(p.start) : ""}
                        </span>
                        <span title={p ? longDate(p.finish) : undefined}>
                          {p ? cellDate(p.finish) : ""}
                        </span>
                        <span className="muted">
                          {r.size} {r.size === 1 ? "actividad" : "actividades"}
                        </span>
                      </div>
                      <div
                        className="planner-track"
                        style={{ width: timelineWidth }}
                      >
                        {p && (
                          <button
                            className={
                              "bar phase-bar" + (p.critical ? " critical" : "")
                            }
                            style={{
                              left: x(p.start),
                              width: Math.max(
                                4,
                                x(p.finish, true) - x(p.start),
                              ),
                            }}
                            onClick={() =>
                              setActive({ kind: "phase", code: r.code })
                            }
                            aria-label={`Fase ${r.name}: ${shortDate(p.start)} a ${shortDate(p.finish)}`}
                          ></button>
                        )}
                      </div>
                    </div>
                  );
                }
                const t = tasks.get(r.id)!;
                const c = computed.get(r.id);
                const isActive = active?.kind === "task" && active.id === r.id;
                const rowError = cellError(r.id, "row");
                const milestone = t.duration === 0 && !t.quantity;
                return (
                  <div
                    key={r.id}
                    data-row-task={r.id}
                    className={
                      "planner-row" +
                      (rowDrag?.id === r.id ? " dragging" : "") +
                      (isActive ? " active" : "") +
                      (selected.has(r.id) ? " selected" : "") +
                      (c?.critical ? " is-critical" : "") +
                      (rowError ? " has-error" : "")
                    }
                  >
                    <div
                      className="planner-cells"
                      onFocus={() => setActive({ kind: "task", id: r.id })}
                    >
                      <span className="row-handle">
                        <button
                          id={`grip-${r.id}`}
                          type="button"
                          className="row-grip"
                          aria-label={`Mover ${t.name || "la actividad"}: arrástrala o usa las flechas`}
                          title="Arrastra para cambiar el orden"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            // Commit a cell being typed while the numbers
                            // are still the ones it was written against.
                            (
                              document.activeElement as HTMLElement | null
                            )?.blur();
                            e.preventDefault();
                            e.currentTarget.setPointerCapture(e.pointerId);
                            dragPoint.current = null;
                            setRowDrag({ id: r.id, target: null });
                          }}
                          onPointerMove={(e) => {
                            if (rowDrag?.id !== r.id) return;
                            dragPoint.current = { x: e.clientX, y: e.clientY };
                            edgeScroll(e.clientY);
                            setRowDrag({
                              id: r.id,
                              target: rowTarget(e.clientX, e.clientY, r.id),
                            });
                          }}
                          onPointerUp={dropRow}
                          onPointerCancel={() => setRowDrag(null)}
                          onKeyDown={(e) => moveByKeys(e, r.id)}
                        >
                          <GripVertical size={13} />
                        </button>
                        <input
                          type="checkbox"
                          aria-label={`Seleccionar ${t.name || "actividad nueva"}`}
                          checked={selected.has(r.id)}
                          onClick={(e) => toggleSelect(r.id, e.shiftKey)}
                          readOnly
                        />
                      </span>
                      <span className="wbs">{t.wbs}</span>
                      <span
                        className="name"
                        style={{ paddingLeft: r.depth * 14 }}
                      >
                        {milestone && (
                          <Diamond
                            size={11}
                            className="milestone-icon"
                            aria-label="Hito"
                          />
                        )}
                        {/* Long names wrap onto two lines while not being
                            edited, so the column can stay narrow. */}
                        <span className="name-field">
                          <input
                            id={`cell-${r.id}-name`}
                            className="cell"
                            data-task={r.id}
                            data-field="name"
                            aria-label={`Nombre de la actividad ${t.wbs}`}
                            aria-invalid={
                              !!cellError(r.id, "name") || undefined
                            }
                            title={
                              cellError(r.id, "name") || t.name || undefined
                            }
                            placeholder="Nombre de la actividad"
                            value={t.name}
                            maxLength={160}
                            onChange={(e) =>
                              patchTask(r.id, { name: e.target.value })
                            }
                            onKeyDown={(e) => onCellKey(e, r.id)}
                          />
                          {t.name && (
                            <span className="name-wrap" aria-hidden="true">
                              {t.name}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="num">
                        <input
                          id={`cell-${r.id}-duration`}
                          className="cell"
                          data-task={r.id}
                          data-field="duration"
                          inputMode="numeric"
                          aria-label={`Duración en días laborables de ${t.name || "la actividad"}`}
                          aria-invalid={
                            !!cellError(r.id, "duration") || undefined
                          }
                          title={
                            cellError(r.id, "duration") ||
                            (t.quantity
                              ? "Calculada con cantidades. Si escribes otra, se usa la tuya."
                              : undefined)
                          }
                          data-quantity={t.quantity ? "" : undefined}
                          // Typing replaces the value instead of adding to it.
                          onFocus={(e) => e.currentTarget.select()}
                          value={
                            durations[r.id] ??
                            String(
                              t.quantity
                                ? (c?.duration ?? t.duration)
                                : t.duration,
                            )
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (
                              /^\d{1,4}$/.test(raw.trim()) &&
                              Number(raw) <= 3650
                            ) {
                              const { [r.id]: _, ...rest } = durations;
                              setDurations(rest);
                              // A duration typed over one calculated with
                              // quantities wins, as in Project; it can be undone.
                              // The same number as calculated: keep the link.
                              if (
                                t.quantity &&
                                Number(raw) === (c?.duration ?? t.duration)
                              )
                                return;
                              if (t.quantity)
                                setUnlinked({ id: r.id, quantity: t.quantity });
                              patchTask(r.id, {
                                duration: Number(raw),
                                ...(t.quantity ? { quantity: null } : {}),
                              });
                            } else setDurations({ ...durations, [r.id]: raw });
                          }}
                          onKeyDown={(e) => onCellKey(e, r.id)}
                        />
                      </span>
                      {(["start", "finish"] as const).map((field) => {
                        const value = c ? c[field] : "";
                        const isMilestone = !!c?.milestone;
                        const locked =
                          !c ||
                          (field === "finish" &&
                            (isMilestone ||
                              !!t.quantity ||
                              t.links.some(
                                (l) =>
                                  l.relation === "FF" || l.relation === "SF",
                              )));
                        // Waiting for the recalculation: stays focusable.
                        const waiting = !locked && field === "finish" && !fresh;
                        const open =
                          editing?.id === r.id && editing.field === field;
                        return (
                          <span className="date" key={field}>
                            {open ? (
                              <input
                                type="date"
                                className="cell date-input"
                                autoFocus
                                aria-label={`${field === "start" ? "Inicio" : "Fin"} de ${t.name || "la actividad"}`}
                                defaultValue={editing.value}
                                onBlur={(e) => {
                                  if (
                                    e.target.value &&
                                    e.target.value !== editing.value
                                  )
                                    (field === "start" ? setStart : setFinish)(
                                      r.id,
                                      e.target.value,
                                    );
                                  setEditing(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key !== "Enter" && e.key !== "Escape")
                                    return;
                                  e.preventDefault();
                                  if (e.key === "Enter")
                                    (e.target as HTMLInputElement).blur();
                                  else {
                                    // Cancel: nothing to commit if it blurs.
                                    (e.target as HTMLInputElement).value =
                                      editing.value;
                                    setEditing(null);
                                  }
                                  // Back to the date cell, for the next edit.
                                  requestAnimationFrame(() =>
                                    document
                                      .getElementById(`date-${r.id}-${field}`)
                                      ?.focus(),
                                  );
                                }}
                              />
                            ) : (
                              <button
                                id={`date-${r.id}-${field}`}
                                className={
                                  "cell date-button" +
                                  (field === "finish" && c?.deadline_late
                                    ? " late"
                                    : "")
                                }
                                disabled={locked}
                                aria-disabled={waiting || undefined}
                                title={
                                  value
                                    ? `${longDate(value)}. ${
                                        waiting
                                          ? "Espera a que se recalculen las fechas."
                                          : !locked
                                            ? "Pulsa para cambiarla."
                                            : isMilestone
                                              ? "Un hito termina el mismo día que empieza."
                                              : t.quantity
                                                ? "La fija la duración calculada con cantidades."
                                                : "La fija un vínculo «Termina cuando…»; cambia la duración."
                                      }`
                                    : undefined
                                }
                                aria-label={`${field === "start" ? "Inicio" : "Fin"} de ${t.name || "la actividad"}: ${value ? longDate(value) : "sin fecha"}`}
                                onClick={() =>
                                  !waiting &&
                                  setEditing({ id: r.id, field, value })
                                }
                              >
                                {!c
                                  ? "—"
                                  : field === "finish" && isMilestone
                                    ? "Hito"
                                    : cellDate(value)}
                              </button>
                            )}
                          </span>
                        );
                      })}
                      <span className="preds">
                        {t.links.map((l) => (
                          <span
                            key={l.predecessor}
                            className="pred-chip"
                            title={`${RELATIONS[l.relation].sentence} «${names.get(l.predecessor)}»`}
                          >
                            <b>{RELATIONS[l.relation].short}</b>
                            <span className="pred-text">
                              <small>
                                {RELATIONS[l.relation].sentence}
                                {l.lag
                                  ? ` (${l.lag > 0 ? "+" : ""}${l.lag} d)`
                                  : ""}
                              </small>
                              <strong>{names.get(l.predecessor)}</strong>
                            </span>
                            <button
                              aria-label={`Quitar predecesora ${names.get(l.predecessor)}`}
                              onClick={() =>
                                patchTask(r.id, {
                                  links: t.links.filter(
                                    (x) => x.predecessor !== l.predecessor,
                                  ),
                                })
                              }
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                        <input
                          id={`cell-${r.id}-links`}
                          className="cell pred-search"
                          list="planner-tasks"
                          data-task={r.id}
                          data-field="links"
                          aria-label={`Buscar predecesora de ${t.name || "la actividad"}`}
                          aria-invalid={!!cellError(r.id, "links") || undefined}
                          title={cellError(r.id, "links") || undefined}
                          placeholder={t.links.length ? "+" : "Nº o nombre…"}
                          defaultValue={typed[r.id]?.text}
                          onChange={(e) => {
                            // A suggestion picked from the list is added at once.
                            const match = pickList.find(
                              (o) => o.text === e.target.value,
                            );
                            if (match) commitTyped(r.id, e.target);
                            else if (typed[r.id])
                              setTyped(({ [r.id]: _, ...rest }) => rest);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitTyped(r.id, e.currentTarget);
                            }
                            // Escape throws away what was typed.
                            if (e.key === "Escape" && e.currentTarget.value) {
                              e.preventDefault();
                              e.currentTarget.value = "";
                              setTyped(({ [r.id]: _, ...rest }) => rest);
                            }
                          }}
                          onBlur={(e) => commitTyped(r.id, e.currentTarget)}
                        />
                        {typed[r.id] && (
                          <button
                            type="button"
                            className="pred-clear"
                            title="Borrar lo escrito"
                            aria-label={`Borrar la predecesora escrita en ${t.name || "la actividad"}`}
                            // Before the field's blur commits the text again.
                            onPointerDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const field = document.getElementById(
                                `cell-${r.id}-links`,
                              ) as HTMLInputElement | null;
                              if (field) field.value = "";
                              setTyped(({ [r.id]: _, ...rest }) => rest);
                              field?.focus();
                            }}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </span>
                    </div>
                    <div
                      className="planner-track"
                      style={{ width: timelineWidth }}
                    >
                      {c?.baseline && (
                        <i
                          className="baseline-bar"
                          style={{
                            left: x(c.baseline.start),
                            width: Math.max(
                              3,
                              x(c.baseline.finish, true) - x(c.baseline.start),
                            ),
                          }}
                          title={`Línea base: ${shortDate(c.baseline.start)} a ${shortDate(c.baseline.finish)}`}
                        />
                      )}
                      {c &&
                        (c.milestone ? (
                          <button
                            className={
                              "milestone" + (c.critical ? " critical" : "")
                            }
                            style={{ left: x(c.start, !!c.at_day_end) - 8 }}
                            title="Arrastra hasta otra barra para que empiece después de este hito"
                            onPointerDown={(e) => startDrag(e, r.id)}
                            onClick={() => {
                              // Keyboard and assistive activation; a drag
                              // that just ended must not also open details.
                              if (!dragged.current)
                                setActive({ kind: "task", id: r.id });
                            }}
                            aria-label={`Hito ${t.name}: ${shortDate(c.start)}`}
                          />
                        ) : (
                          <button
                            className={"bar" + (c.critical ? " critical" : "")}
                            style={{
                              left: x(c.start),
                              width: Math.max(
                                3,
                                x(c.finish, true) - x(c.start),
                              ),
                            }}
                            title="Arrastra hasta otra barra para que empiece cuando termine esta"
                            onPointerDown={(e) => startDrag(e, r.id)}
                            onClick={() => {
                              // Keyboard and assistive activation; a drag
                              // that just ended must not also open details.
                              if (!dragged.current)
                                setActive({ kind: "task", id: r.id });
                            }}
                            aria-label={`${t.name}: ${shortDate(c.start)} a ${shortDate(c.finish)}`}
                          ></button>
                        ))}
                      {c?.deadline && (
                        <i
                          className={
                            "deadline-mark" + (c.deadline_late ? " late" : "")
                          }
                          // Off the chart: pinned to its edge.
                          style={{
                            left: Math.min(
                              Math.max(x(c.deadline, true), 0),
                              timelineWidth,
                            ),
                          }}
                          title={
                            c.deadline_late
                              ? `Fecha límite: ${longDate(c.deadline)}. Termina ${days(c.deadline_late)} laborables tarde.`
                              : `Fecha límite: ${longDate(c.deadline)}. Se cumple.`
                          }
                        />
                      )}
                    </div>
                    {rowError && (
                      <p className="row-error" style={{ left: 8 }}>
                        {rowError}
                      </p>
                    )}
                  </div>
                );
              })}
              {!draft.tasks.length && (
                <div className="planner-row">
                  <div className="planner-cells">
                    <span />
                    <span className="wbs">1</span>
                    <span className="name">
                      <input
                        className="cell"
                        aria-label="Primera actividad"
                        placeholder="Escribe una actividad o pega filas desde Excel"
                        onChange={(e) => {
                          const [created] = addTasks(
                            [{ name: e.target.value, duration: 1 }],
                            null,
                          );
                          focusNext.current = { id: created.id, field: "name" };
                        }}
                      />
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
          <datalist id="planner-tasks">
            {pickList.map((o) => (
              <option key={o.id} value={o.text} />
            ))}
          </datalist>
        </div>

        {active && (
          <div
            className="planner-details"
            role="region"
            aria-label="Detalles de la selección"
          >
            <button
              className="close"
              aria-label="Cerrar detalles"
              onClick={() => setActive(null)}
            >
              <X size={16} />
            </button>
            {activeTask ? (
              <TaskDetails
                key={activeTask.id}
                task={activeTask}
                row={computed.get(activeTask.id)}
                plan={draft}
                state={state}
                names={names}
                pickList={pickList}
                problem={cellError(activeTask.id, "row")}
                patch={(change) => {
                  // A duration set from the panel replaces any value
                  // half-typed in the table cell.
                  // A new quantity choice replaces any pending undo.
                  if ("quantity" in change && unlinked?.id === activeTask.id)
                    setUnlinked(null);
                  if ("duration" in change || change.quantity)
                    setDurations(({ [activeTask.id]: _, ...rest }) => rest);
                  patchTask(activeTask.id, change);
                }}
                addLink={(from) => addLink(activeTask.id, from)}
                onMove={(step) => restructure(move(tree, activeTask.id, step))}
                onDelete={() => removeTasks([activeTask.id])}
              />
            ) : activePhase || active.kind === "phase" ? (
              <PhaseDetails
                phase={activePhase}
                code={active.kind === "phase" ? active.code : ""}
                name={
                  draft.groups[active.kind === "phase" ? active.code : ""] ?? ""
                }
                onUngroup={() => {
                  restructure(ungroup(tree, (active as { code: string }).code));
                  setActive(null);
                }}
              />
            ) : null}
          </div>
        )}
      </div>

      <Legend
        colors={draft.colors ?? {}}
        setColor={(color, value) => {
          const { [color]: _, ...rest } = draft.colors ?? {};
          setDraft({
            ...draft,
            colors: value ? { ...rest, [color]: value } : rest,
          });
        }}
        items={[
          {
            key: "key-bar",
            color: "task" as GanttColor,
            name: "Actividad",
            text: "Tiene margen: puede atrasarse un poco sin cambiar el final de la obra (su fecha límite, si tiene, se revisa aparte).",
          },
          {
            key: "key-critical",
            color: "critical" as GanttColor,
            name: "Ruta crítica",
            text: "No tiene margen: si se atrasa, se mueve el final de la obra o se incumple una fecha obligatoria.",
          },
          {
            key: "key-phase",
            color: "phase" as GanttColor,
            name: "Fase",
            text: "Agrupa actividades; su barra va del inicio de la primera al fin de la última.",
          },
          {
            key: "key-milestone",
            color: "milestone" as GanttColor,
            name: "Hito",
            text: "Una fecha clave sin duración, como el acta de inicio o una entrega.",
          },
          ...(baselineSet
            ? [
                {
                  key: "key-baseline",
                  color: "baseline" as GanttColor,
                  name: "Línea base",
                  text: "Las fechas guardadas con «Fijar línea base», para comparar: si el inicio o el fin de la barra de color quedan a la derecha de los de la gris, va atrasada.",
                },
              ]
            : []),
          ...(draft.tasks.some((t) => t.deadline)
            ? [
                {
                  key: "key-deadline",
                  name: "Fecha límite",
                  text: "Un compromiso que no mueve la actividad: se pone en rojo si termina después.",
                },
              ]
            : []),
          ...(draft.status_date
            ? [
                {
                  key: "key-status",
                  name: "Fecha de seguimiento",
                  text: "La fecha de corte con la que se mide cuánto debería llevar cada actividad.",
                },
              ]
            : []),
        ]}
      />
      <details className="planner-help">
        <summary>¿Cómo se usa esta tabla?</summary>
        <ul className="planner-tips">
          <li>
            <b>Agregar actividades:</b> escribe el nombre y los días, y pulsa
            Enter para crear la siguiente fila.
          </li>
          <li>
            <b>Desde Excel:</b> copia en Excel las columnas de nombre y días y
            pégalas aquí con Ctrl+V.
          </li>
          <li>
            <b>Cambiar el orden:</b> arrastra la fila desde el ícono ⋮⋮ junto al
            número, o usa los botones Subir y Bajar.
          </li>
          <li>
            <b>Una después de otra:</b> marca las casillas de varias actividades
            y pulsa <i>Encadenar</i>; o escribe el número de la anterior en{" "}
            <i>Predecesoras</i>.
          </li>
          <li>
            <b>Fases:</b> marca varias actividades y pulsa{" "}
            <i>Agrupar en fase</i>
            (por ejemplo «Cimentación»).
          </li>
          <li>
            <b>Fechas:</b> se calculan solas con el inicio del proyecto, los
            días de trabajo y las dependencias.
          </li>
          <li>
            <b>Equivocaciones:</b> Ctrl+Z deshace y Ctrl+Y rehace.
          </li>
        </ul>
      </details>

      {calendarOpen && (
        <CalendarDialog
          plan={draft}
          close={() => setCalendarOpen(false)}
          apply={(change) => {
            setDraft({ ...draft, ...change });
            setCalendarOpen(false);
          }}
        />
      )}
      {printing &&
        createPortal(
          <div className="print-root" style={colorVars(draft.colors, true)}>
            <PrintSchedule
              links={printLinks}
              title={state.project.name}
              rows={outlineRows(tree, new Set())}
              schedule={computed}
              phases={new Map(timeline.phases.map((p) => [p.code, p]))}
              names={names}
              unsaved={dirty}
            />
          </div>,
          document.body,
        )}
    </section>
  );
}

function TaskDetails({
  task,
  row,
  plan,
  state,
  names,
  pickList,
  problem,
  patch,
  addLink,
  onMove,
  onDelete,
}: {
  task: Task;
  row?: Scheduled;
  plan: Plan;
  state: State;
  names: Map<number, string>;
  pickList: { id: number; text: string }[];
  problem: string;
  patch: (change: Partial<Task>) => void;
  addLink: (from: number) => void;
  onMove: (step: -1 | 1) => void;
  onDelete: () => void;
}) {
  const sources = state.tables.filter(
    (s) => state.results[s.id]?.detail.length,
  );
  const milestone = task.duration === 0 && !task.quantity;
  const setLink = (i: number, change: Partial<Task["links"][number]>) =>
    patch({
      links: task.links.map((x, j) => (j === i ? { ...x, ...change } : x)),
    });
  return (
    <div className="details-body">
      <div className="details-head">
        <span className="eyebrow">
          {milestone ? "Hito" : "Actividad"} {task.wbs}
        </span>
        <h3>{task.name || "Actividad nueva"}</h3>
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
      </div>

      <div className="details-columns">
        <div className="details-col">
          {row && (
            <section className="details-card">
              <h4>Resumen</h4>
              <dl className="details-dates">
                <div>
                  <dt>{milestone ? "Fecha" : "Empieza"}</dt>
                  <dd>{longDate(row.start)}</dd>
                </div>
                {!milestone && (
                  <div>
                    <dt>Termina</dt>
                    <dd>{longDate(row.finish)}</dd>
                  </div>
                )}
                {!milestone && (
                  <div>
                    <dt>Dura</dt>
                    <dd>{days(row.duration)} laborables</dd>
                  </div>
                )}
                <div>
                  <dt>Margen</dt>
                  <dd>
                    {row.critical ? (
                      <strong className="critical-tag">
                        Ninguno: es parte de la ruta crítica
                      </strong>
                    ) : (
                      `${days(row.slack)} laborables`
                    )}
                  </dd>
                </div>
              </dl>
              <p className="muted">
                {row.critical
                  ? "Si se retrasa, se mueve el final del cronograma o se incumple una fecha obligatoria."
                  : `Puede retrasarse hasta ${days(row.slack)} laborables sin mover el final del cronograma.`}
              </p>
              {row.baseline && (
                <p className="muted">
                  Línea base: {shortDate(row.baseline.start)} a{" "}
                  {shortDate(row.baseline.finish)}. Inicio:{" "}
                  {variance(row.baseline.start_variance)}. Fin:{" "}
                  {variance(row.baseline.finish_variance)}.
                </p>
              )}
            </section>
          )}
          {row && (
            <section className="details-card details-why">
              <h4>¿Por qué estas fechas?</h4>
              {explain(row, names, plan).map((line) => (
                <p key={line}>{line}</p>
              ))}
            </section>
          )}
        </div>

        <div className="details-col">
          <section className="details-card">
            <h4>¿De qué depende?</h4>
            <p className="muted">
              Actividades que tienen que avanzar antes que esta.
            </p>
            {task.links.length === 0 && (
              <p className="details-empty">No depende de ninguna actividad.</p>
            )}
            {task.links.map((l, i) => (
              <div key={l.predecessor} className="details-link">
                <div className="details-link-head">
                  <strong>«{names.get(l.predecessor)}»</strong>
                  <button
                    aria-label={`Quitar dependencia de ${names.get(l.predecessor)}`}
                    onClick={() =>
                      patch({ links: task.links.filter((_, j) => j !== i) })
                    }
                  >
                    <X size={13} /> Quitar
                  </button>
                </div>
                <label>
                  Cómo se relacionan
                  <select
                    value={l.relation}
                    onChange={(e) => setLink(i, { relation: e.target.value })}
                  >
                    {Object.entries(RELATIONS).map(([code, r]) => (
                      <option key={code} value={code}>
                        {r.sentence} «{names.get(l.predecessor)}» ({r.short})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Días de espera
                  <input
                    type="number"
                    step="1"
                    min="-3650"
                    max="3650"
                    value={l.lag}
                    onChange={(e) =>
                      setLink(i, {
                        lag: Math.trunc(Number(e.target.value) || 0),
                      })
                    }
                  />
                </label>
                <small>
                  {l.lag > 0
                    ? `Espera ${days(l.lag)} laborables más.`
                    : l.lag < 0
                      ? `Se adelanta ${days(-l.lag)} laborables (se solapan).`
                      : "Sin espera. Escribe un número negativo para solaparlas."}
                </small>
              </div>
            ))}
            <label>
              Añadir dependencia
              <input
                list="planner-tasks"
                placeholder="Busca una actividad por nombre"
                onChange={(e) => {
                  const match = pickList.find(
                    (o) => o.text === e.target.value && o.id !== task.id,
                  );
                  if (match) {
                    addLink(match.id);
                    e.target.value = "";
                  }
                }}
              />
            </label>
          </section>

          <section className="details-card">
            <h4>
              Fechas obligatorias <small>(opcional)</small>
            </h4>
            <p className="muted">
              Para mover una actividad basta con cambiar su Inicio o su Fin en
              la tabla. Usa estas fechas solo si hay una que no se puede mover,
              por ejemplo la llegada de un material o una entrega pactada.
            </p>
            <label>
              No empezar antes del
              <span className="date-field">
                <input
                  type="date"
                  value={task.earliest ?? ""}
                  onChange={(e) => patch({ earliest: e.target.value || null })}
                />
                {task.earliest && (
                  <button
                    aria-label="Quitar «No empezar antes del»"
                    onClick={() => patch({ earliest: null })}
                  >
                    <X size={13} />
                  </button>
                )}
              </span>
            </label>
            <label>
              Terminar exactamente el
              <span className="date-field">
                <input
                  type="date"
                  value={task.fixed_finish ?? ""}
                  onChange={(e) =>
                    patch({ fixed_finish: e.target.value || null })
                  }
                />
                {task.fixed_finish && (
                  <button
                    aria-label="Quitar «Terminar exactamente el»"
                    onClick={() => patch({ fixed_finish: null })}
                  >
                    <X size={13} />
                  </button>
                )}
              </span>
            </label>
            <label>
              Fecha límite <small className="muted">(solo avisa)</small>
              <span className="date-field">
                <input
                  type="date"
                  value={task.deadline ?? ""}
                  onChange={(e) => patch({ deadline: e.target.value || null })}
                />
                {task.deadline && (
                  <button
                    aria-label="Quitar la fecha límite"
                    onClick={() => patch({ deadline: null })}
                  >
                    <X size={13} />
                  </button>
                )}
              </span>
            </label>
            <p className="muted">
              Un compromiso que no mueve la actividad: si termina después, se
              marca en rojo. «Terminar exactamente el», en cambio, la obliga a
              terminar ese día.
            </p>
            {row?.deadline && row.deadline === task.deadline && (
              <p className={row.deadline_late ? "error" : "notice"}>
                {row.deadline_late
                  ? `Termina el ${shortDate(row.finish)}: ${days(row.deadline_late)} laborables después de su fecha límite (${shortDate(row.deadline)}).`
                  : `Cumple su fecha límite (${shortDate(row.deadline)}).`}
              </p>
            )}
          </section>

          {task.earliest &&
            task.fixed_finish &&
            !task.quantity &&
            task.duration > 0 &&
            // Only when nothing else moves the start: otherwise the span
            // between the two dates is not the one the activity can use.
            !task.links.length &&
            task.earliest >= plan.start &&
            task.fixed_finish >= task.earliest &&
            workdays(
              task.fixed_finish,
              task.fixed_finish,
              plan,
              task.calendar,
            ) > 0 &&
            workdays(task.earliest, task.fixed_finish, plan, task.calendar) <=
              3650 &&
            Math.max(
              1,
              workdays(task.earliest, task.fixed_finish, plan, task.calendar),
            ) !== task.duration && (
              <p className="notice">
                Del {shortDate(task.earliest)} al {shortDate(task.fixed_finish)}{" "}
                hay{" "}
                {days(
                  Math.max(
                    1,
                    workdays(
                      task.earliest,
                      task.fixed_finish,
                      plan,
                      task.calendar,
                    ),
                  ),
                )}{" "}
                de trabajo, pero la actividad dura {days(task.duration)}.
                <button
                  onClick={() =>
                    patch({
                      duration: Math.max(
                        1,
                        workdays(
                          task.earliest!,
                          task.fixed_finish!,
                          plan,
                          task.calendar,
                        ),
                      ),
                    })
                  }
                >
                  Que dure del {shortDate(task.earliest)} al{" "}
                  {shortDate(task.fixed_finish)}
                </button>
              </p>
            )}

          {/* Only useful when the project has more than its own calendar. */}
          {(!!task.calendar || !!Object.keys(plan.calendars ?? {}).length) && (
            <details className="details-card" open={!!task.calendar}>
              <summary>Días de trabajo de esta actividad</summary>
              <label>
                Calendario
                <select
                  value={task.calendar ?? ""}
                  onChange={(e) => patch({ calendar: e.target.value })}
                >
                  <option value="">El del proyecto</option>
                  {Object.keys(plan.calendars ?? {}).map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <p className="muted">
                Por ejemplo, un curado que sigue el fin de semana. Los
                calendarios se crean en «Calendario y seguimiento».
              </p>
            </details>
          )}

          <details className="details-card" open={!!task.quantity}>
            <summary>Calcular la duración con cantidades (opcional)</summary>
            <p className="muted">
              En vez de escribir los días, la app los calcula con lo que
              cuantificaste: cantidad ÷ lo que avanza la cuadrilla por día. Por
              ejemplo, 30 m³ de concreto a 5 m³ por día son 6 días. Si cambian
              las cantidades, la duración se actualiza sola.
            </p>
            {!sources.length && !task.quantity && (
              <p className="details-empty">
                Todavía no hay tablas cuantificadas en este proyecto. Prepáralas
                en «Tablas de origen» y vuelve aquí.
              </p>
            )}
            <label>
              Tabla de cantidades
              <select
                value={task.quantity?.table ?? ""}
                onChange={(e) =>
                  patch({
                    quantity: e.target.value
                      ? {
                          table: +e.target.value,
                          unit: availableMeasures(
                            state.results[+e.target.value].detail,
                          )[0].unit,
                          rate: 1,
                          level: "",
                          category: "",
                        }
                      : null,
                  })
                }
              >
                <option value="">No, escribo los días en la tabla</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.mapping?.category}
                  </option>
                ))}
              </select>
            </label>
            {task.quantity && state.results[task.quantity.table] && (
              <>
                <label>
                  Nivel
                  <select
                    value={task.quantity.level}
                    onChange={(e) =>
                      patch({
                        quantity: { ...task.quantity!, level: e.target.value },
                      })
                    }
                  >
                    <option value="">Todos los niveles</option>
                    {[
                      ...new Set(
                        state.results[task.quantity.table].detail.map((r) =>
                          String(r.Nivel),
                        ),
                      ),
                    ].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Categoría
                  <select
                    value={task.quantity.category ?? ""}
                    onChange={(e) =>
                      patch({
                        quantity: {
                          ...task.quantity!,
                          category: e.target.value,
                        },
                      })
                    }
                  >
                    <option value="">Todas las categorías</option>
                    {[
                      ...new Set(
                        state.results[task.quantity.table].detail.map((r) =>
                          String(r.Categoría),
                        ),
                      ),
                    ].map((k) => (
                      <option key={k}>{k}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Qué se mide
                  <select
                    value={task.quantity.unit}
                    onChange={(e) =>
                      patch({
                        quantity: { ...task.quantity!, unit: e.target.value },
                      })
                    }
                  >
                    {availableMeasures(
                      state.results[task.quantity.table].detail,
                    ).map((m) => (
                      <option key={m.unit} value={m.unit}>
                        {m.label} ({unitLabel(m.unit)})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Avance de la cuadrilla por día (
                  {unitLabel(task.quantity.unit)}/día)
                  <input
                    type="number"
                    min="0.000000001"
                    step="any"
                    value={task.quantity.rate || ""}
                    onChange={(e) =>
                      patch({
                        quantity: {
                          ...task.quantity!,
                          rate: Number(e.target.value) || 0,
                        },
                      })
                    }
                  />
                </label>
                {row?.amount != null && (
                  <p className="notice">
                    {fmt(row.amount)} {unitLabel(task.quantity.unit)} ÷{" "}
                    {fmt(task.quantity.rate)} ={" "}
                    <strong>{days(row.duration)} laborables</strong>
                  </p>
                )}
              </>
            )}
          </details>
        </div>
      </div>

      <div className="details-actions">
        <button onClick={() => onMove(-1)}>Subir</button>
        <button onClick={() => onMove(1)}>Bajar</button>
        <button onClick={onDelete}>
          <Trash2 size={14} /> Eliminar
        </button>
      </div>
    </div>
  );
}

function PhaseDetails({
  phase,
  code,
  name,
  onUngroup,
}: {
  phase?: Phase;
  code: string;
  name: string;
  onUngroup: () => void;
}) {
  return (
    <div className="details-body">
      <span className="eyebrow">Fase {code}</span>
      <h3>{name}</h3>
      {phase ? (
        <dl className="details-dates">
          <div>
            <dt>Inicio</dt>
            <dd>{longDate(phase.start)}</dd>
          </div>
          <div>
            <dt>Fin</dt>
            <dd>{longDate(phase.finish)}</dd>
          </div>
          <div>
            <dt>Duración</dt>
            <dd>{days(phase.duration)} laborables del proyecto</dd>
          </div>
        </dl>
      ) : (
        <p className="muted">
          Añade actividades a esta fase para ver sus fechas.
        </p>
      )}
      <p className="muted">
        Las fechas de la fase van del primer inicio al último fin de sus
        actividades.
      </p>
      <div className="details-actions">
        <button onClick={onUngroup}>Desagrupar fase</button>
      </div>
    </div>
  );
}

function CalendarDialog({
  plan,
  apply,
  close,
}: {
  plan: Plan;
  apply: (change: Partial<Plan>) => void;
  close: () => void;
}) {
  const [weekdays, setWeekdays] = useState(plan.weekdays),
    [holidays, setHolidays] = useState(plan.holidays),
    [statusDate, setStatusDate] = useState(plan.status_date ?? ""),
    [holiday, setHoliday] = useState(""),
    [calendars, setCalendars] = useState<Record<string, WorkCalendar>>(
      plan.calendars ?? {},
    ),
    [newName, setNewName] = useState("");
  const toggle = (list: number[], d: number) =>
    list.includes(d) ? list.filter((x) => x !== d) : [...list, d].sort();
  return (
    <Modal
      title="Calendario y seguimiento"
      close={close}
      className="calendar-dialog"
    >
      <form
        className="calendar-form"
        onSubmit={(e) => {
          e.preventDefault();
          apply({
            weekdays,
            holidays,
            status_date: statusDate || null,
            calendars,
          });
        }}
      >
        <label>
          Fecha de seguimiento (opcional)
          <input
            type="date"
            value={statusDate}
            onChange={(e) => setStatusDate(e.target.value)}
          />
        </label>
        <p className="field-help">
          Corte para comparar el avance previsto con el real. Vacía usa hoy.
        </p>
        <h3>Días de trabajo del proyecto</h3>
        <div className="weekdays">
          {WEEKDAYS.map((d, i) => (
            <label className="check" key={d}>
              <input
                type="checkbox"
                checked={weekdays.includes(i)}
                disabled={weekdays.length === 1 && weekdays.includes(i)}
                onChange={() => setWeekdays(toggle(weekdays, i))}
              />
              {d}
            </label>
          ))}
        </div>
        <h3>Festivos</h3>
        <div className="holiday-entry">
          <input
            type="date"
            aria-label="Nuevo festivo"
            value={holiday}
            onChange={(e) => setHoliday(e.target.value)}
          />
          <button
            type="button"
            disabled={!holiday || holidays.includes(holiday)}
            onClick={() => {
              setHolidays([...holidays, holiday].sort());
              setHoliday("");
            }}
          >
            <Plus size={14} /> Añadir festivo
          </button>
        </div>
        <div className="chips">
          {holidays.map((h) => (
            <button
              type="button"
              key={h}
              aria-label={`Quitar festivo ${h}`}
              onClick={() => setHolidays(holidays.filter((x) => x !== h))}
            >
              {shortDate(h)} <X size={12} />
            </button>
          ))}
        </div>
        <h3>Calendarios para actividades</h3>
        <p className="field-help">
          Por ejemplo, «Curado continuo» de lunes a domingo. Se asigna en el
          detalle de cada actividad.
        </p>
        {Object.entries(calendars).map(([name, c]) => (
          <div key={name} className="calendar-extra">
            <strong>{name}</strong>
            <div className="weekdays">
              {WEEKDAYS.map((d, i) => (
                <label className="check" key={d}>
                  <input
                    type="checkbox"
                    checked={c.weekdays.includes(i)}
                    disabled={c.weekdays.length === 1 && c.weekdays.includes(i)}
                    onChange={() =>
                      setCalendars({
                        ...calendars,
                        [name]: { ...c, weekdays: toggle(c.weekdays, i) },
                      })
                    }
                  />
                  {d}
                </label>
              ))}
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={c.project_holidays}
                onChange={(e) =>
                  setCalendars({
                    ...calendars,
                    [name]: { ...c, project_holidays: e.target.checked },
                  })
                }
              />
              Respeta los festivos del proyecto
            </label>
            <button
              type="button"
              onClick={() => {
                const { [name]: _, ...rest } = calendars;
                setCalendars(rest);
              }}
            >
              <Trash2 size={13} /> Quitar calendario
            </button>
          </div>
        ))}
        <div className="holiday-entry">
          <input
            aria-label="Nombre del calendario"
            placeholder="Ej. Curado continuo"
            value={newName}
            maxLength={160}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button
            type="button"
            disabled={!newName.trim() || !!calendars[newName.trim()]}
            onClick={() => {
              setCalendars({
                ...calendars,
                [newName.trim()]: {
                  weekdays: [0, 1, 2, 3, 4, 5, 6],
                  holidays: [],
                  project_holidays: true,
                },
              });
              setNewName("");
            }}
          >
            <Plus size={14} /> Crear calendario
          </button>
        </div>
        <div className="actions">
          <button type="button" onClick={close}>
            Cancelar
          </button>
          <button className="primary">Aplicar al cronograma</button>
        </div>
      </form>
    </Modal>
  );
}

/** The theme's color for a part of the chart, as #rrggbb (light or dark). */
function themeColor(color: GanttColor) {
  const variable = {
    task: "--bar",
    critical: "--critical",
    phase: "--phase",
    milestone: "--phase",
    baseline: "",
  }[color];
  const value = variable
    ? getComputedStyle(document.querySelector(".planner") ?? document.body)
        .getPropertyValue(variable)
        .trim()
    : "";
  return /^#[0-9a-f]{6}$/i.test(value) ? value : DEFAULT_COLORS[color];
}

/** «Imprimir / PDF»: first, which dependency arrows go on paper. */
function PrintMenu({
  disabled,
  waiting,
  print,
}: {
  disabled: boolean;
  waiting: boolean;
  print: (links: PrintLinks) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as globalThis.Node)) setOpen(false);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    box.current?.querySelector<HTMLButtonElement>(".print-option")?.focus();
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const options: {
    links: PrintLinks;
    name: string;
    text: string;
  }[] = [
    {
      links: "driving",
      name: "Las que fijan cada fecha (recomendado)",
      text: "Una flecha por actividad: la de la dependencia que decide cuándo empieza. El resto se lee en la columna Predecesoras.",
    },
    {
      links: "critical",
      name: "Solo la ruta crítica",
      text: "Flechas solo donde un atraso mueve la entrega.",
    },
    {
      links: "all",
      name: "Todas las flechas",
      text: "Cada dependencia dibujada; en cronogramas grandes se cruzan muchas líneas.",
    },
    {
      links: "none",
      name: "Sin flechas",
      text: "Solo barras y la columna Predecesoras.",
    },
  ];
  return (
    <div className="color-menu" ref={box}>
      <button
        aria-expanded={open}
        aria-controls="print-panel"
        disabled={disabled}
        title={
          waiting
            ? "Espera a que se recalculen las fechas"
            : "Imprime el cronograma o guárdalo en PDF"
        }
        onClick={() => setOpen(!open)}
      >
        <Printer size={15} /> Imprimir / PDF
      </button>
      {open && (
        <div
          id="print-panel"
          className="color-panel print-panel"
          role="group"
          aria-label="Flechas en el PDF"
        >
          <b>¿Qué flechas incluir?</b>
          {options.map((o) => (
            <button
              key={o.links}
              type="button"
              className="print-option"
              onClick={() => {
                setOpen(false);
                print(o.links);
              }}
            >
              <span>{o.name}</span>
              <small>{o.text}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** «Colores» in the toolbar: every Gantt color in one place. */
function ColorMenu({
  colors,
  baseline,
  setColors,
}: {
  colors: Partial<Record<GanttColor, string>>;
  baseline: boolean;
  setColors: (colors: Partial<Record<GanttColor, string>>) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as globalThis.Node)) setOpen(false);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      // Back to «Colores», not lost with the panel.
      box.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const parts: { color: GanttColor; name: string }[] = [
    { color: "task", name: "Actividades" },
    { color: "critical", name: "Ruta crítica" },
    { color: "phase", name: "Fases" },
    { color: "milestone", name: "Hitos" },
    ...(baseline
      ? [{ color: "baseline" as GanttColor, name: "Línea base" }]
      : []),
  ];
  return (
    <div className="color-menu" ref={box}>
      <button
        aria-expanded={open}
        aria-controls="color-panel"
        onClick={() => setOpen(!open)}
        title="Elegir los colores del Gantt"
      >
        <Palette size={15} /> Colores
      </button>
      {open && (
        <div
          id="color-panel"
          className="color-panel"
          role="group"
          aria-label="Colores del Gantt"
        >
          {parts.map((part) => (
            <label key={part.color}>
              <input
                id={`colors-${part.color}`}
                data-plan=""
                type="color"
                value={colors[part.color] ?? themeColor(part.color)}
                onChange={(e) =>
                  setColors({ ...colors, [part.color]: e.target.value })
                }
              />
              {part.name}
              {colors[part.color] && (
                <button
                  type="button"
                  className="color-reset"
                  aria-label={`Color original de ${part.name}`}
                  title="Color original"
                  onClick={(e) => {
                    e.preventDefault();
                    const { [part.color]: _, ...rest } = colors;
                    setColors(rest);
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </label>
          ))}
          <button
            type="button"
            disabled={!Object.keys(colors).length}
            onClick={() => setColors({})}
          >
            Volver a los colores originales
          </button>
          <small>Se guardan con el cronograma y salen en el PDF.</small>
        </div>
      )}
    </div>
  );
}

/** The chart's legend: each item opens a short explanation. */
function Legend({
  items,
  colors,
  setColor,
}: {
  items: { key: string; name: string; text: string; color?: GanttColor }[];
  colors: Partial<Record<GanttColor, string>>;
  setColor: (color: GanttColor, value: string | null) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as globalThis.Node)) setOpen(null);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const shown = items.find((i) => i.key === open);
  return (
    <div className="schedule-legend planner-legend" ref={box}>
      {items.map((item) => (
        <button
          key={item.key}
          className={"legend-item" + (open === item.key ? " open" : "")}
          aria-expanded={open === item.key}
          aria-controls="legend-explanation"
          title="¿Qué significa?"
          aria-label={`${item.name}: ¿qué significa?`}
          onClick={() => setOpen(open === item.key ? null : item.key)}
        >
          <i className={item.key} /> {item.name}
        </button>
      ))}
      {/* Always there (empty when closed) so screen readers announce it. */}
      <p
        id="legend-explanation"
        className={"legend-explanation" + (shown ? "" : " empty")}
        role="status"
      >
        {shown && (
          <>
            <b>{shown.name}:</b> {shown.text}
          </>
        )}
      </p>
      {shown?.color && (
        <span className="legend-color">
          <label>
            Color
            <input
              id={`color-${shown.color}`}
              data-plan=""
              type="color"
              value={colors[shown.color] ?? themeColor(shown.color)}
              onChange={(e) => setColor(shown.color!, e.target.value)}
            />
          </label>
          {colors[shown.color] && (
            <button onClick={() => setColor(shown.color!, null)}>
              Color original
            </button>
          )}
        </span>
      )}
    </div>
  );
}

/** The whole schedule laid out for paper: every phase unfolded, the table
 * on the left and the Gantt scaled to the page width. The browser's print
 * dialog prints it or saves it as PDF. */
function PrintSchedule({
  links,
  title,
  rows,
  schedule,
  phases,
  names,
  unsaved,
}: {
  title: string;
  rows: Row[];
  schedule: Map<number, Scheduled>;
  phases: Map<string, Phase>;
  names: Map<number, string>;
  unsaved: boolean;
  /** Which dependency arrows to draw (the «Vínculos» choice). */
  links: PrintLinks;
}) {
  const spans = [
    ...[...schedule.values()].map((r) => [r.start, r.finish]),
    // Deadlines up to a year away widen the sheet; farther ones sit at its edge.
    ...[...schedule.values()].flatMap((r) =>
      r.deadline && Math.abs(toDay(r.deadline) - toDay(r.finish)) <= 365
        ? [[r.deadline, r.deadline]]
        : [],
    ),

    ...[...phases.values()].map((p) => [p.start, p.finish]),
    // Saved baselines are drawn too, so they are in the range.
    ...[...schedule.values()].flatMap((r) =>
      r.baseline ? [[r.baseline.start, r.baseline.finish]] : [],
    ),
  ];
  if (!spans.length) return null;
  // Margin on each side (at least a day, and about 2 % of the range) so
  // bars, arrowheads and their bends never touch the edges.
  const first0 = Math.min(...spans.map(([s]) => toDay(s)));
  const last0 = Math.max(...spans.map(([, f]) => toDay(f)));
  const pad = Math.max(1, Math.ceil((last0 - first0 + 1) * 0.02));
  const origin = first0 - pad;
  const end = last0 + 1 + pad;
  const span = Math.max(1, end - origin);
  const pos = (date: string, after = false) =>
    ((toDay(date) + (after ? 1 : 0) - origin) / span) * 100;
  // Weeks for short schedules, months otherwise.
  const ticks: { left: number; text: string }[] = [];
  // Weeks for short schedules; then months, quarters or years, so the
  // labels never crowd the page.
  const weekly = span <= 70;
  const months = span / 30.4;
  const step = months <= 14 ? 1 : months <= 40 ? 3 : 12;
  for (let d = origin; d < end; d++) {
    const date = new Date(d * DAY);
    const tick = weekly
      ? date.getUTCDay() === 1
      : date.getUTCDate() === 1 && date.getUTCMonth() % step === 0;
    if (tick)
      ticks.push({
        left: ((d - origin) / span) * 100,
        text:
          step === 12 && !weekly
            ? String(date.getUTCFullYear())
            : label(
                fromDay(d),
                weekly
                  ? { day: "numeric", month: "short" }
                  : { month: "short", year: "2-digit" },
              ),
      });
  }
  // Dependency arrows, drawn as pieces inside each row's chart cell: a
  // vertical line from the predecessor's row to the successor's and a short
  // horizontal one into the successor, ending in an arrowhead. Pieces in
  // every cell keep them right however tall a row grows or where a page
  // breaks.
  // Each piece is a line positioned in the row's chart cell: x in % of the
  // chart plus a shift in px; y either the bar's middle (7.5 px) or the
  // row's top or bottom edge.
  type Y = "top" | "mid" | "bar" | "bottom";
  type Piece =
    | { kind: "v"; x: number; dx: number; from: Y; to: Y; critical: boolean }
    | {
        kind: "h";
        y: Y;
        x1: number;
        dx1: number;
        x2: number;
        dx2: number;
        critical: boolean;
      }
    | {
        kind: "arrow";
        x: number;
        dx: number;
        // Into the bar's start (→), its finish (←) or onto its top (↓).
        side: "start" | "finish" | "down";
        milestone: boolean;
        critical: boolean;
      };
  const shownRows = rows.filter(
    (r) => r.kind === "phase" || schedule.has(r.id),
  );
  const rowOf = new Map<number, number>();
  shownRows.forEach((r, k) => r.kind === "task" && rowOf.set(r.id, k));
  const pieces = new Map<number, Piece[]>();
  const add = (k: number, piece: Piece) => {
    const list = pieces.get(k);
    if (list) list.push(piece);
    else pieces.set(k, [piece]);
  };
  const edge = (r: Scheduled, finish: boolean) =>
    r.milestone
      ? pos(r.start, !!r.at_day_end)
      : finish
        ? pos(r.finish, true)
        : pos(r.start);
  // Vertical runs at the same x from different predecessors get their own
  // lane (2 px apart), so two links never look like one.
  const lanes = new Map<string, { pred: number; lo: number; hi: number }[][]>();
  // Whether the first lane at x is still free for this predecessor's run.
  const firstLaneFree = (x: number, pred: number, lo: number, hi: number) =>
    (lanes.get(x.toFixed(2))?.[0] ?? []).every(
      (r) => r.pred === pred || r.lo > hi || lo > r.hi,
    );
  const laneFor = (x: number, pred: number, lo: number, hi: number) => {
    const key = x.toFixed(2);
    const runs = lanes.get(key) ?? [];
    lanes.set(key, runs);
    const overlaps = (r: { lo: number; hi: number }) =>
      r.lo <= hi && lo <= r.hi;
    // A lane is free if no run there from another predecessor overlaps.
    let lane = runs.findIndex((list) =>
      list.every((r) => r.pred === pred || !overlaps(r)),
    );
    if (lane < 0) lane = runs.push([]) - 1;
    runs[lane].push({ pred, lo, hi });
    return lane;
  };
  const GAP = 7; // px of approach before the arrowhead
  for (const b of schedule.values()) {
    const ib = rowOf.get(b.id);
    if (ib === undefined) continue;
    for (const link of b.links) {
      const a = schedule.get(link.predecessor);
      const ia = a && rowOf.get(a.id);
      if (!a || ia === undefined || ia === ib) continue;
      const from = edge(a, link.relation[0] === "F");
      const to = edge(b, link.relation[1] === "F");
      const side = link.relation[1] === "F" ? "finish" : "start";
      // As on screen: only the link that sets the successor's dates.
      const critical =
        a.critical &&
        b.critical &&
        b.driver?.type === "link" &&
        b.driver.predecessor === a.id;
      // The link that sets the successor's dates (as on screen).
      const driving =
        b.driver?.type === "link" && b.driver.predecessor === a.id;
      if (
        links === "none" ||
        (links === "critical" && !critical) ||
        (links === "driving" && !driving)
      )
        continue;
      const down = ia < ib;
      const lo = Math.min(ia, ib);
      const hi = Math.max(ia, ib);
      // Room to come straight in from the arrowhead's side (the chart is
      // about 640 px on A4, so 1 % is about 6 px)?
      const lead = (side === "start" ? GAP : -GAP) / 6.4;
      const straight = side === "start" ? from + lead < to : from + lead > to;
      // If not, and the successor is below: drop onto the top of its bar,
      // as in Project, just inside the side the link reaches.
      const bStart = b.milestone ? pos(b.start, !!b.at_day_end) : pos(b.start);
      const bEnd = b.milestone ? bStart : pos(b.finish, true);
      const dropAt =
        side === "start" ? Math.max(from, bStart) : Math.min(from, bEnd);
      const onBar =
        !straight && down && dropAt >= bStart - 0.5 && dropAt <= bEnd + 0.5;
      // A bar too short for the arrow, its 4 px inset and the lanes (about
      // 13 px; 1 % is about 6 px on A4) takes one arrow on its middle
      // instead of a hook around its side; a second one goes round.
      const short = !b.milestone && (bEnd - bStart) * 6.4 < 13;
      const narrow =
        onBar && short && firstLaneFree((bStart + bEnd) / 2, a.id, lo, hi);
      const drop = onBar && (!short || narrow);
      // Where the vertical run goes: the predecessor's edge, or the drop.
      const runX = drop ? (narrow ? (bStart + bEnd) / 2 : dropAt) : from;
      const runDx0 =
        drop && !narrow && !b.milestone ? (side === "start" ? 4 : -4) : 0;
      // At most three extra lanes, turned inward near the right edge so they
      // stay on the sheet.
      const lane = laneFor(runX, a.id, lo, hi);
      const dx = narrow
        ? 0
        : runDx0 + Math.min(3, lane) * 2 * (runX > 90 ? -1 : 1);
      // From the predecessor's bar edge to its lane.
      if (dx || runX !== from)
        add(ia, {
          kind: "h",
          y: "mid",
          x1: from,
          dx1: 0,
          x2: runX,
          dx2: dx,
          critical,
        });
      const near: Y = down ? "top" : "bottom";
      for (let k = lo; k <= hi; k++) {
        const atA = k === ia;
        const atB = k === ib;
        const ends: [Y, Y] = atA
          ? down
            ? ["mid", "bottom"]
            : ["top", "mid"]
          : atB
            ? drop
              ? ["top", "bar"]
              : straight
                ? down
                  ? ["top", "mid"]
                  : ["mid", "bottom"]
                : [near, near]
            : ["top", "bottom"];
        if (ends[0] !== ends[1])
          add(k, {
            kind: "v",
            x: runX,
            dx,
            from: ends[0],
            to: ends[1],
            critical,
          });
      }
      if (drop) {
        add(ib, {
          kind: "arrow",
          x: runX,
          dx,
          side: "down",
          milestone: !!b.milestone,
          critical,
        });
        continue;
      }
      const approach = side === "start" ? -GAP : GAP;
      if (straight)
        add(ib, {
          kind: "h",
          y: "mid",
          x1: from,
          dx1: dx,
          x2: to,
          dx2: 0,
          critical,
        });
      else {
        add(ib, {
          kind: "h",
          y: near,
          x1: from,
          dx1: dx,
          x2: to,
          dx2: approach,
          critical,
        });
        add(ib, {
          kind: "v",
          x: to,
          dx: approach,
          from: down ? "top" : "mid",
          to: down ? "mid" : "bottom",
          critical,
        });
        add(ib, {
          kind: "h",
          y: "mid",
          x1: to,
          dx1: approach,
          x2: to,
          dx2: 0,
          critical,
        });
      }
      add(ib, {
        kind: "arrow",
        x: to,
        dx: 0,
        side,
        milestone: !!b.milestone,
        critical,
      });
    }
  }
  const MID = 7.5;
  // "bar": the top of the bar (bars sit 3 px into the row).
  const yOf = (y: Y) =>
    y === "top"
      ? "0px"
      : y === "mid"
        ? `${MID}px`
        : y === "bar"
          ? "2px"
          : "100%";
  const at = (x: number, dx: number) => `calc(${x}% + ${dx}px)`;
  const drawPieces = (k: number) =>
    (pieces.get(k) ?? []).map((piece, n) => {
      const tone = piece.critical ? " critical" : "";
      if (piece.kind === "v")
        return (
          <i
            key={n}
            className={"print-link-v" + tone}
            style={{
              left: at(piece.x, piece.dx),
              top: yOf(piece.from),
              // Through the cell's bottom border into the next row.
              bottom:
                piece.to === "bottom"
                  ? "-1px"
                  : `calc(100% - ${yOf(piece.to)})`,
            }}
          />
        );
      if (piece.kind === "h") {
        const left = `min(${at(piece.x1, piece.dx1)}, ${at(piece.x2, piece.dx2)})`;
        const right = `max(${at(piece.x1, piece.dx1)}, ${at(piece.x2, piece.dx2)})`;
        return (
          <i
            key={n}
            className={"print-link-h" + tone}
            style={{
              left,
              width: `calc(${right} - ${left})`,
              top: piece.y === "bottom" ? "calc(100% - 1px)" : yOf(piece.y),
            }}
          />
        );
      }
      return (
        <i
          key={n}
          className={
            "print-arrow " +
            (piece.side === "start"
              ? "right"
              : piece.side === "finish"
                ? "left"
                : "down") +
            (piece.milestone ? " milestone" : "") +
            tone
          }
          style={{ left: at(piece.x, piece.dx) }}
        />
      );
    });

  // Predecessors as in Project: «3.2», «3.4CC», «2.1FC+2».
  const CODES: Record<string, string> = {
    FS: "FC",
    SS: "CC",
    FF: "FF",
    SF: "CF",
  };
  const predText = (r: Scheduled) =>
    r.links
      .map((l) => {
        const p = schedule.get(l.predecessor);
        if (!p) return "";
        const lag = l.lag ? (l.lag > 0 ? `+${l.lag}` : String(l.lag)) : "";
        const code = l.relation === "FS" && !lag ? "" : CODES[l.relation];
        return p.wbs + code + lag;
      })
      .filter(Boolean)
      .join("; ");

  // The schedule's own dates (deadlines only widen the chart).
  const work = [
    ...[...schedule.values()].map((r) => [r.start, r.finish]),
    ...[...phases.values()].map((p) => [p.start, p.finish]),
  ];
  const first = work.map(([s]) => s).sort()[0];
  const last = work
    .map(([, f]) => f)
    .sort()
    .at(-1)!;
  // Short dates with the year when the schedule crosses one.
  const crosses = first.slice(0, 4) !== last.slice(0, 4);
  const day = (s: string) => cellDate(s) + (crosses ? ` ${s.slice(2, 4)}` : "");
  return (
    <div className="print-sheet">
      <div className="print-header">
        <div>
          <h1>{title}</h1>
          <p>
            Cronograma del {longDate(first)} al {longDate(last)}
            {unsaved && " · incluye cambios sin guardar"}
          </p>
        </div>
        <p className="print-meta">
          Impreso el {longDate(today())}
          <br />
          CIVIL BIM Planner
        </p>
      </div>
      <table className="print-table">
        <thead>
          <tr>
            <th className="p-wbs">EDT</th>
            <th className="p-name">Actividad</th>
            <th className="p-num">Días</th>
            <th className="p-date">Inicio</th>
            <th className="p-date">Fin</th>
            <th className="p-pred">Predecesoras</th>
            <th className="p-gantt">
              <div className="print-axis">
                {ticks.map((t) => (
                  <span key={t.left} style={{ left: `${t.left}%` }}>
                    {t.text}
                  </span>
                ))}
              </div>
            </th>
          </tr>
        </thead>
        <tbody>
          {shownRows.map((r, k) => {
            if (r.kind === "phase") {
              const p = phases.get(r.code);
              return (
                <tr key={"p" + r.code} className="p-phase">
                  <td className="p-wbs">{r.code}</td>
                  <td
                    className="p-name"
                    style={{ paddingLeft: 4 + r.depth * 10 }}
                  >
                    {r.name}
                  </td>
                  <td className="p-num">{p ? p.duration : ""}</td>
                  <td className="p-date">{p ? day(p.start) : ""}</td>
                  <td className="p-date">{p ? day(p.finish) : ""}</td>
                  <td className="p-pred" />
                  <td className="p-gantt">
                    {drawPieces(k)}
                    <div className="print-track">
                      {ticks.map((t) => (
                        <i
                          key={t.left}
                          className="print-grid"
                          style={{ left: `${t.left}%` }}
                        />
                      ))}
                      {p && (
                        <b
                          className="print-phase"
                          style={{
                            left: `${pos(p.start)}%`,
                            width: `${pos(p.finish, true) - pos(p.start)}%`,
                          }}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              );
            }
            const c = schedule.get(r.id);
            if (!c) return null;
            return (
              <tr key={r.id}>
                <td className="p-wbs">{c.wbs}</td>
                <td
                  className="p-name"
                  style={{ paddingLeft: 4 + r.depth * 10 }}
                >
                  {names.get(r.id)}
                </td>
                <td className="p-num">{c.milestone ? "Hito" : c.duration}</td>
                <td className="p-date">{day(c.start)}</td>
                <td className="p-date">{day(c.finish)}</td>
                <td className="p-pred">{predText(c)}</td>
                <td className="p-gantt">
                  {drawPieces(k)}
                  <div className="print-track">
                    {ticks.map((t) => (
                      <i
                        key={t.left}
                        className="print-grid"
                        style={{ left: `${t.left}%` }}
                      />
                    ))}
                    {c.baseline && (
                      <b
                        className="print-baseline"
                        style={{
                          left: `${pos(c.baseline.start)}%`,
                          width: `${Math.max(0.3, pos(c.baseline.finish, true) - pos(c.baseline.start))}%`,
                        }}
                      />
                    )}
                    {c.deadline &&
                      (() => {
                        const at = pos(c.deadline, true);
                        const inside = at >= 0 && at <= 100;
                        return (
                          <>
                            <b
                              className={
                                "print-deadline" +
                                (c.deadline_late ? " late" : "")
                              }
                              style={{
                                left: `${Math.min(100, Math.max(0, at))}%`,
                              }}
                            />
                            {/* Off the sheet: the date is written next to it. */}
                            {!inside && (
                              <span
                                className="print-deadline-note"
                                style={
                                  at < 0 ? { left: "6px" } : { right: "6px" }
                                }
                              >
                                Límite {cellDate(c.deadline)}{" "}
                                {c.deadline.slice(0, 4)}
                              </span>
                            )}
                          </>
                        );
                      })()}
                    {c.milestone ? (
                      <b
                        className={
                          "print-milestone" + (c.critical ? " critical" : "")
                        }
                        style={{ left: `${pos(c.start, !!c.at_day_end)}%` }}
                      />
                    ) : (
                      <b
                        className={
                          "print-bar" + (c.critical ? " critical" : "")
                        }
                        style={{
                          left: `${pos(c.start)}%`,
                          width: `${Math.max(0.3, pos(c.finish, true) - pos(c.start))}%`,
                        }}
                      />
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="print-legend">
        <span>
          <b className="print-bar" /> Actividad
        </span>
        <span>
          <b className="print-bar critical" /> Ruta crítica
        </span>
        <span>
          <b className="print-phase" /> Fase
        </span>
        <span>
          <b className="print-milestone" /> Hito
        </span>
        <span>
          <b className="print-deadline late" /> Fecha límite
        </span>
        <span>Duraciones en días laborables.</span>
      </p>
    </div>
  );
}
