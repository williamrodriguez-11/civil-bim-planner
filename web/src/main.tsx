import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  HardDrive,
  X,
  ChevronDown,
  LogOut,
  Users,
  ArrowRight,
  Building2,
  CalendarRange,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  FileBarChart,
  Files,
  FolderOpen,
  Layers3,
  LayoutDashboard,
  Menu,
  Moon,
  Plus,
  Ruler,
  Sun,
  Trash2,
  Settings as SettingsIcon,
} from "lucide-react";
import "@fontsource-variable/inter";
import "./style.css";
import {
  api,
  bytesLabel,
  cleanError,
  dateLabel,
  type Mutation,
  type Page,
  type QuantityTab,
  type Project,
  type State,
  type Usage,
} from "./model";
import { Empty, Modal } from "./shared";
import { Overview, Quantities } from "./Overview";
import { Schedule } from "./Schedule";
import { Tables } from "./Tables";
import { Account } from "./Account";
import { Trash } from "./Trash";
import { Settings } from "./Settings";

// The menu: projects first, then the project modules in the order the work
// is done; the trash and the account settings stay at the bottom.
const general = [
  { name: "Proyectos", I: FolderOpen },
  { name: "Resumen", I: LayoutDashboard },
] as const;
const steps = [
  { name: "Tablas de origen", I: Files },
  { name: "Cuantificación", I: Ruler },
  { name: "Programación", I: CalendarRange },
  { name: "Reportes", I: FileBarChart },
] as const;
const modules = [
  ...general,
  ...steps,
  { name: "Papelera", I: Trash2 },
] as const;
const description: Record<Page, string> = {
  Resumen: "Una vista integrada de las cantidades y el avance de obra.",
  Proyectos: "Administra las fichas y los espacios de trabajo de tus obras.",
  "Tablas de origen": "Importa, revisa y clasifica los datos de tus modelos.",
  Cuantificación: "Consulta las cantidades por nivel, categoría y material.",
  Programación:
    "Vincula mediciones, rendimientos y dependencias al calendario de obra.",
  Reportes: "Genera y consulta entregables técnicos del proyecto.",
  Papelera:
    "Recupera lo que borraste o elimínalo para siempre y libera espacio.",
  Configuración: "Los datos de tu cuenta y tu contraseña.",
};
type Fields = Pick<
  Project,
  "name" | "description" | "location" | "kind" | "status"
>;
function ProjectForm({
  initial,
  close,
  save,
}: {
  initial: Project | null;
  close: () => void;
  save: (f: Fields) => Promise<void>;
}) {
  const [fields, setFields] = useState<Fields>(
      initial ?? {
        name: "",
        description: "",
        location: "",
        kind: "Edificación",
        status: "En estudio",
      },
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <Modal
      title={initial ? "Editar ficha del proyecto" : "Crear proyecto"}
      close={close}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await save({
              name: fields.name,
              description: fields.description,
              location: fields.location,
              kind: fields.kind,
              status: fields.status,
            });
            close();
          } catch (e) {
            setError(cleanError(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Nombre del proyecto
          <input
            autoFocus
            required
            maxLength={160}
            placeholder="Ej. Ampliación del bloque norte"
            value={fields.name}
            onChange={(e) => setFields({ ...fields, name: e.target.value })}
          />
        </label>
        <label>
          Descripción
          <textarea
            rows={3}
            maxLength={4000}
            value={fields.description}
            onChange={(e) =>
              setFields({ ...fields, description: e.target.value })
            }
          />
        </label>
        <div className="form-grid">
          <label>
            Tipo de proyecto
            <input
              required
              list="kinds"
              value={fields.kind}
              onChange={(e) => setFields({ ...fields, kind: e.target.value })}
            />
            <datalist id="kinds">
              {[
                "Edificación",
                "Infraestructura vial",
                "Obra hidráulica",
                "Puente",
                "Industrial",
              ].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </datalist>
          </label>
          <label>
            Estado
            <select
              value={fields.status}
              onChange={(e) => setFields({ ...fields, status: e.target.value })}
            >
              {["En estudio", "En ejecución", "Finalizado"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Ubicación (opcional)
          <input
            value={fields.location}
            onChange={(e) => setFields({ ...fields, location: e.target.value })}
          />
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={close}>
            Cancelar
          </button>
          <button className="primary" disabled={busy}>
            {initial ? "Guardar cambios" : "Crear proyecto"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
function Reports({ state, mutate }: { state: State; mutate: Mutation }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [toRemove, setToRemove] = useState<State["reports"][number] | null>(null),
    [removeError, setRemoveError] = useState("");
  const sections = [
    "Proyecto",
    "Resumen por nivel",
    "Detalle",
    "Incidencias",
    "Configuración",
    "Fuentes",
    "Criterios",
  ];
  const [chosen, setChosen] = useState(["Resumen por nivel", "Detalle"]);
  const [tableIds, setTableIds] = useState(
    state.tables.filter((t) => state.results[t.id]).map((t) => t.id),
  );
  const url = "/api/projects/" + state.project.id + "/reports/";
  return (
    <section className="panel">
      <div className="section-title">
        <FileBarChart />
        <h2>Reportes de cuantificación</h2>
      </div>
      <p>Elige las tablas y las hojas que incluirá tu archivo Excel.</p>
      <div className="report-options">
        <fieldset>
          <legend>Tablas del reporte</legend>
          {state.tables.map((t) => (
            <label className="check" key={t.id}>
              <input
                type="checkbox"
                disabled={!state.results[t.id]}
                checked={tableIds.includes(t.id)}
                onChange={(e) =>
                  setTableIds(
                    e.target.checked
                      ? [...tableIds, t.id]
                      : tableIds.filter((id) => id !== t.id),
                  )
                }
              />
              {t.name}
              {t.sheet && " · " + t.sheet}
              {!state.results[t.id] && " · Pendiente de cálculo"}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Contenido del Excel</legend>
          {sections.map((name) => (
            <label className="check" key={name}>
              <input
                type="checkbox"
                checked={chosen.includes(name)}
                onChange={(e) =>
                  setChosen(
                    e.target.checked
                      ? [...chosen, name]
                      : chosen.filter((s) => s !== name),
                  )
                }
              />
              {name === "Incidencias"
                ? "Filas por revisar y omitidas"
                : name === "Fuentes"
                  ? "Tablas originales"
                  : name}
            </label>
          ))}
        </fieldset>
      </div>
      <button
        className="primary"
        disabled={busy || !chosen.length || !tableIds.length}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            const { id } = await mutate("/reports", {
              sections: chosen,
              tables: tableIds,
            });
            const a = document.createElement("a");
            a.href = url + id;
            a.download = "";
            a.click();
          } catch (e) {
            setError(cleanError(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Download size={16} />
        Generar Excel
      </button>
      {error && <p className="error">{error}</p>}
      <div className="subsection">
        <h3>Historial de reportes</h3>
        {state.reports.length ? (
          state.reports.map((r) => (
            <div className="report" key={r.id}>
              <FileBarChart />
              {r.name}
              <small>
                #{r.id} · {dateLabel(r.created)}
              </small>
              <a
                className="btn"
                download
                href={url + r.id}
                aria-label={`Descargar reporte #${r.id}`}
              >
                <Download size={15} />
              </a>
              <button
                aria-label={`Eliminar reporte #${r.id}`}
                title="Eliminar reporte"
                onClick={() => {
                  setRemoveError("");
                  setToRemove(r);
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))
        ) : (
          <Empty title="Todavía no hay reportes" />
        )}
      </div>
      {toRemove && (
        <Modal
          title="Eliminar reporte"
          close={() => !busy && setToRemove(null)}
        >
          <p>
            ¿Eliminar definitivamente el reporte{" "}
            <strong>
              #{toRemove.id} del {dateLabel(toRemove.created)}
            </strong>
            ? No se puede deshacer. Las tablas y cantidades del proyecto no
            cambian y puedes generar otro reporte cuando quieras.
          </p>
          {removeError && (
            <p className="error" role="alert">
              {removeError}
            </p>
          )}
          <div className="actions">
            <button autoFocus disabled={busy} onClick={() => setToRemove(null)}>
              Cancelar
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setRemoveError("");
                try {
                  await mutate("/reports/" + toRemove.id, {}, "DELETE");
                  setToRemove(null);
                } catch (e) {
                  setRemoveError(cleanError(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Eliminar definitivamente
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
/** How full the app's storage is, at the foot of the menu: a ring with the
 * percentage, what this account takes up, and a way to free space. */
function StorageCard({
  usage,
  openTrash,
  expandMenu,
}: {
  usage: Usage | null;
  openTrash: () => void;
  /** Opening the details from a folded menu also unfolds the menu. */
  expandMenu: () => void;
}) {
  // Folded to one line with the percentage; it opens again from there.
  // Remembered in this browser.
  const [hidden, setHiddenState] = useState(() => {
    try {
      return localStorage.getItem("civil-storage-folded") === "1";
    } catch {
      return false;
    }
  });
  // After a toggle, the keyboard focus moves to the control that replaced
  // the one just pressed.
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    document.getElementById(hidden ? "storage-open" : "storage-close")?.focus();
  }, [hidden]);
  const setHidden = (fold: boolean) => {
    refocus.current = true;
    setHiddenState(fold);
    try {
      localStorage.setItem("civil-storage-folded", fold ? "1" : "0");
    } catch {
      // Not remembered; still works on this page.
    }
  };
  if (!usage || usage.capacity === undefined) return null;
  const share = usage.capacity;
  const level = share >= 0.9 ? "full" : share >= 0.7 ? "warning" : "ok";
  const percent = Math.round(share * 100);
  const shown = share > 0 && percent === 0 ? "<1" : String(percent);
  // Folded: a single line that opens the card again. Never while space is
  // running low.
  if (hidden && level === "ok")
    return (
      <button
        id="storage-open"
        className="nav storage-folded"
        title="Mostrar el espacio usado"
        aria-label={`Espacio usado: ${shown} %. Mostrar detalle`}
        onClick={() => {
          expandMenu();
          setHidden(false);
        }}
      >
        <HardDrive size={18} />
        <span>Espacio usado</span>
        <small aria-hidden="true">{shown}%</small>
      </button>
    );
  const r = 22;
  const length = 2 * Math.PI * r;
  return (
    <section
      className={"storage-card " + level}
      aria-label="Espacio usado"
      title={`Espacio usado: ${shown} %`}
    >
      {level === "ok" && (
        <button
          id="storage-close"
          className="storage-close"
          aria-label="Reducir el espacio usado"
          title="Reducir (se vuelve a abrir desde «Espacio usado»)"
          onClick={() => setHidden(true)}
        >
          <X size={13} />
        </button>
      )}
      <div className="storage-ring">
        <svg viewBox="0 0 56 56" aria-hidden="true">
          <circle cx="28" cy="28" r={r} className="track" />
          <circle
            cx="28"
            cy="28"
            r={r}
            className="fill"
            strokeDasharray={length}
            strokeDashoffset={length * (1 - Math.min(1, share))}
          />
        </svg>
        <b>{shown}%</b>
      </div>
      <div className="storage-text">
        <strong>Espacio usado</strong>
        <p>
          {level === "ok"
            ? `Tus proyectos ocupan ${bytesLabel(usage.total)}.`
            : "Queda poco espacio en la app. Vacía la papelera o borra reportes viejos: lo que borres deja lugar para lo nuevo, aunque el porcentaje puede tardar en bajar."}
        </p>
        {!!usage.trash && (
          <button className="storage-link" onClick={openTrash}>
            Revisar la papelera
          </button>
        )}
      </div>
    </section>
  );
}

function UsageBar({ usage }: { usage: Usage | null }) {
  if (!usage) return null;
  const database = usage.database;
  const share = database ? database.used / database.limit : 0;
  return (
    <>
      <p className="usage" role="status">
        <span>
          Tus proyectos ocupan <strong>{bytesLabel(usage.total)}</strong>
        </span>
        {!!usage.reports && <span>Reportes: {bytesLabel(usage.reports)}</span>}
        {!!usage.trash && (
          <span>
            En la papelera: {bytesLabel(usage.trash)} (se libera al eliminarla
            definitivamente)
          </span>
        )}
      </p>
      {database && (
        <p className={"usage" + (share >= 0.7 ? " warning" : "")} role="status">
          <span>
            Base de datos compartida:{" "}
            <strong>
              {bytesLabel(database.used)} de {bytesLabel(database.limit)} (
              {Math.round(share * 100)} %)
            </strong>
          </span>
          <span className="meter" aria-hidden="true">
            <i style={{ width: Math.min(100, share * 100) + "%" }} />
          </span>
          {share >= 0.7 && (
            <span>
              Queda poco espacio: vacía papeleras o amplía el plan de la base de
              datos.
            </span>
          )}
        </p>
      )}
    </>
  );
}
function App({
  username,
  logout,
}: {
  username: string;
  logout: (switchAccount?: boolean) => Promise<void>;
}) {
  const selectionKey = "civil-project:" + username;
  const [catalog, setCatalog] = useState<Project[]>([]),
    [state, setState] = useState<State | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [page, setPage] = useState<Page>("Resumen"),
    [quantityTab, setQuantityTab] = useState<QuantityTab>(),
    [quantityTableId, setQuantityTableId] = useState(0),
    [form, setForm] = useState<"new" | "edit" | null>(null);
  const [toDelete, setToDelete] = useState<Project | null>(null),
    [pending, setPending] = useState(false),
    [actionError, setActionError] = useState(""),
    [notice, setNotice] = useState(""),
    [usage, setUsage] = useState<Usage | null>(null),
    [toPurge, setToPurge] = useState<Project[] | null>(null);
  const projects = catalog.filter((p) => !p.deleted_at);
  const trashedProjects = catalog.filter((p) => p.deleted_at);
  const [compact, setCompact] = useState(false),
    [mobile, setMobile] = useState(false),
    [dark, setDark] = useState(localStorage.getItem("civil-theme") === "dark");
  const current = useRef(0),
    epoch = useRef(0);
  async function load(id: number) {
    const run = ++epoch.current;
    current.current = id;
    setLoading(true);
    setError("");
    setState(null);
    try {
      if (id) {
        const s = await api<State>("/projects/" + id);
        if (run === epoch.current) {
          setState(s);
          setCatalog((list) => list.map((p) => (p.id === id ? s.project : p)));
          localStorage.setItem(selectionKey, String(id));
        }
      } else localStorage.removeItem(selectionKey);
    } catch (e) {
      if (run === epoch.current) setError(cleanError(e));
    } finally {
      if (run === epoch.current) setLoading(false);
    }
  }
  async function init() {
    setLoading(true);
    setError("");
    try {
      const list = await api<Project[]>("/projects?include_deleted=true");
      setCatalog(list);
      const active = list.filter((p) => !p.deleted_at);
      const id = current.current || Number(localStorage.getItem(selectionKey));
      await load(active.some((p) => p.id === id) ? id : (active[0]?.id ?? 0));
    } catch (e) {
      setError(cleanError(e));
      setLoading(false);
    }
  }
  useEffect(() => {
    void init();
  }, []);
  // Also shown at the foot of the menu, so it is read on every page change
  // (uploads, reports and the trash change it).
  useEffect(() => {
    let live = true;
    api<Usage>("/usage")
      .then((u) => live && setUsage(u))
      .catch(() => live && setUsage(null));
    return () => {
      live = false;
    };
  }, [page, catalog]);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    localStorage.setItem("civil-theme", dark ? "dark" : "light");
  }, [dark]);
  const mutate: Mutation = async (path, body, method = "POST") => {
    if (!state) throw Error("Selecciona un proyecto.");
    const p = state.project,
      isForm = body instanceof FormData;
    const result = await api<{ id: number }>("/projects/" + p.id + path, {
      method,
      headers: {
        "If-Match": String(p.revision),
        ...(isForm ? {} : { "Content-Type": "application/json" }),
      },
      body: isForm ? body : JSON.stringify(body),
    });
    const updated = await api<State>("/projects/" + p.id);
    if (current.current === p.id) {
      setState(updated);
      setCatalog((list) =>
        list.map((x) => (x.id === p.id ? updated.project : x)),
      );
    }
    return result;
  };
  function closeDeleteDialog() {
    if (!pending) {
      setToDelete(null);
      setActionError("");
    }
  }
  async function changeProjectVisibility(p: Project) {
    setPending(true);
    setActionError("");
    setNotice("");
    try {
      await api("/projects/" + p.id + (p.deleted_at ? "/restore" : ""), {
        method: p.deleted_at ? "POST" : "DELETE",
        headers: { "If-Match": String(p.revision) },
      });
      setToDelete(null);
      setNotice(
        p.deleted_at
          ? `Se restauró «${p.name}».`
          : `Se movió «${p.name}» a la papelera.`,
      );
      await init();
    } catch (e) {
      setActionError(cleanError(e));
    } finally {
      setPending(false);
    }
  }
  function closePurgeDialog() {
    if (!pending) {
      setToPurge(null);
      setActionError("");
    }
  }
  async function purgeProjects(list: Project[]) {
    setPending(true);
    setActionError("");
    setNotice("");
    let done = 0;
    try {
      for (const p of list) {
        await api("/projects/" + p.id + "/permanent", {
          method: "DELETE",
          headers: { "If-Match": String(p.revision) },
        });
        done++;
      }
      setToPurge(null);
      setNotice(
        list.length === 1
          ? `Se eliminó definitivamente «${list[0].name}».`
          : `Se eliminaron definitivamente ${list.length} proyectos.`,
      );
    } catch (e) {
      setToPurge(null);
      setActionError(
        (done ? `Se eliminaron ${done} de ${list.length}. ` : "") +
          cleanError(e),
      );
    } finally {
      setPending(false);
      await init();
    }
  }
  const go = (p: Page, tab?: QuantityTab, tableId = 0) => {
    setQuantityTab(tab);
    setQuantityTableId(tableId);
    setPage(p);
    setNotice("");
    setActionError("");
    setMobile(false);
    window.scrollTo(0, 0);
  };
  const newProjectButton = (
    <button onClick={() => setForm("new")}>
      <Plus size={15} /> Nuevo proyecto
    </button>
  );
  const nav = (subset: readonly (typeof modules)[number][]) =>
    subset.map(({ name, I }) => (
      <button
        key={name}
        className={"nav " + (page === name ? "selected" : "")}
        title={name}
        aria-current={page === name ? "page" : undefined}
        onClick={() => go(name)}
      >
        <I size={18} />
        <span>{name}</span>
      </button>
    ));
  return (
    <div
      className={
        "shell " + (compact ? "compact " : "") + (mobile ? "mobile-open" : "")
      }
    >
      {mobile && (
        <button
          aria-label="Cerrar navegación"
          className="scrim"
          onClick={() => setMobile(false)}
        />
      )}
      <aside>
        <div className="brand">
          <div className="brandmark">
            <Layers3 />
          </div>
          <div>
            <b>CIVIL BIM</b>
            <span>PLANNER</span>
          </div>
        </div>
        <div className="nav-group">
          <div className="nav-title">ESPACIO DE TRABAJO</div>
          {nav(general)}
        </div>
        <div className="nav-group">
          <div className="nav-title">MÓDULOS</div>
          {nav(steps)}
        </div>
        <div className="side-bottom">
          <StorageCard
            usage={usage}
            openTrash={() => go("Papelera")}
            expandMenu={() => setCompact(false)}
          />
          {nav(modules.slice(-1))}
          <button
            className={"nav " + (page === "Configuración" ? "selected" : "")}
            title="Configuración"
            aria-current={page === "Configuración" ? "page" : undefined}
            onClick={() => go("Configuración")}
          >
            <SettingsIcon size={18} />
            <span>Configuración</span>
          </button>
          <div className="local">
            <i /> {username}
          </div>
          <button
            onClick={() => logout().catch((e) => setError(cleanError(e)))}
          >
            Cerrar sesión
          </button>
          <button
            className="collapse"
            title="Plegar navegación"
            onClick={() => {
              setCompact(!compact);
              setMobile(false);
            }}
          >
            {compact ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
            <span>Contraer panel</span>
          </button>
        </div>
      </aside>
      <main>
        <header>
          <button className="hamb" title="Menú" onClick={() => setMobile(true)}>
            <Menu size={18} />
          </button>
          <span className="breadcrumb">
            <Building2 size={15} /> Espacio de trabajo{" "}
            <ChevronRight size={13} /> <b>{page}</b>
          </span>
          <div className="top-tools">
            {!!projects.length && (
              <select
                aria-label="Proyecto activo"
                value={current.current || ""}
                onChange={(e) => load(+e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <button title="Actualizar proyecto" onClick={init}>
              <Activity size={16} />
            </button>
            <AccountMenu
              username={username}
              settings={() => go("Configuración")}
              signOut={(switchAccount) =>
                logout(switchAccount).catch((e) => setError(cleanError(e)))
              }
            />
            <button
              title={dark ? "Modo claro" : "Modo oscuro"}
              aria-label={dark ? "Modo claro" : "Modo oscuro"}
              onClick={() => setDark(!dark)}
            >
              {dark ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>
        <div className="content">
          <div className="page-head">
            <div>
              <div className="eyebrow">
                <i />
                {page === "Resumen"
                  ? "CENTRO DE CONTROL"
                  : page === "Configuración"
                    ? "TU CUENTA"
                    : page === "Proyectos" || page === "Papelera"
                      ? "ESPACIO DE TRABAJO"
                      : "MÓDULO DE PROYECTO"}
              </div>
              <h1>{page === "Resumen" ? "Resumen general" : page}</h1>
              <p>{description[page]}</p>
            </div>
            {page === "Resumen" && newProjectButton}
            {page === "Proyectos" && newProjectButton}
          </div>
          {error && (
            <div className="error" role="alert">
              {error} <button onClick={init}>Reintentar</button>
            </div>
          )}
          {loading ? (
            <section className="panel" role="status">
              Cargando espacio de trabajo…
            </section>
          ) : page === "Resumen" ? (
            <Overview
              state={state}
              projects={projects.length}
              go={go}
              create={() => setForm("new")}
              mutate={mutate}
            />
          ) : page === "Configuración" ? (
            <Settings />
          ) : page === "Papelera" ? (
            <>
              {notice && (
                <p className="notice" role="status">
                  {notice}
                </p>
              )}
              {actionError && !toPurge && (
                <p className="error" role="alert">
                  {actionError}
                </p>
              )}
              <UsageBar usage={usage} />
              <Trash
                projects={trashedProjects}
                state={state}
                mutate={mutate}
                pending={pending}
                restoreProject={changeProjectVisibility}
                purgeProjects={(list) => {
                  setActionError("");
                  setNotice("");
                  setToPurge(list);
                }}
              />
            </>
          ) : page === "Proyectos" ? (
            <>
              {notice && (
                <p className="notice" role="status">
                  {notice}
                </p>
              )}
              {actionError && !toDelete && !toPurge && (
                <p className="error" role="alert">
                  {actionError}
                </p>
              )}
              <UsageBar usage={usage} />
              <div className="project-list">
                {projects.map((p) => (
                  <section className="panel" key={p.id}>
                    <div className="section-title">
                      <Building2 />
                      <small>{p.status}</small>
                    </div>
                    <h2>{p.name}</h2>
                    <p>{p.description || p.kind}</p>
                    <small>
                      {p.location || p.kind} · {dateLabel(p.created)}
                      {usage?.projects[p.id] !== undefined &&
                        " · " + bytesLabel(usage.projects[p.id])}
                    </small>
                    <div className="actions">
                      {
                        <>
                          <button
                            onClick={async () => {
                              await load(p.id);
                              go("Resumen");
                            }}
                          >
                            Abrir <ArrowRight size={15} />
                          </button>
                          {state?.project.id === p.id && (
                            <button onClick={() => setForm("edit")}>
                              Editar ficha
                            </button>
                          )}
                          <button
                            disabled={pending}
                            onClick={() => {
                              setActionError("");
                              setToDelete(p);
                            }}
                          >
                            <Trash2 size={15} /> Borrar proyecto
                          </button>
                        </>
                      }
                    </div>
                  </section>
                ))}
                {!projects.length && (
                  <Empty title="Crea tu primer proyecto">
                    Usa Nuevo proyecto para guardar su ficha y comenzar la
                    importación.
                  </Empty>
                )}
              </div>
            </>
          ) : !state ? (
            <section className="panel">
              <Empty title="Selecciona o crea un proyecto">
                Cada módulo utiliza los datos del proyecto activo.
              </Empty>
              <button className="primary" onClick={() => setForm("new")}>
                Crear proyecto
              </button>
            </section>
          ) : (
            <div key={state.project.id}>
              {page === "Tablas de origen" ? (
                <Tables
                  state={state}
                  mutate={mutate}
                  openTrash={() => go("Papelera")}
                  viewQuantities={(tab, tableId) =>
                    go("Cuantificación", tab, tableId)
                  }
                />
              ) : page === "Cuantificación" ? (
                <Quantities
                  state={state}
                  initialTab={quantityTab}
                  initialTableId={quantityTableId}
                  mutate={mutate}
                />
              ) : page === "Programación" ? (
                <Schedule state={state} mutate={mutate} />
              ) : (
                <Reports state={state} mutate={mutate} />
              )}
            </div>
          )}
        </div>
      </main>
      {form && (
        <ProjectForm
          initial={form === "edit" ? (state?.project ?? null) : null}
          close={() => setForm(null)}
          save={async (f) => {
            if (form === "edit") {
              await mutate("", f, "PUT");
            } else {
              const p = await api<{ id: number }>("/projects", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(f),
              });
              setCatalog(
                await api<Project[]>("/projects?include_deleted=true"),
              );
              await load(p.id);
              go("Resumen");
            }
          }}
        />
      )}
      {toPurge && (
        <Modal title="Eliminar definitivamente" close={closePurgeDialog}>
          <p>
            {toPurge.length === 1 ? (
              <>
                ¿Eliminar <strong>«{toPurge[0].name}»</strong> para siempre?
              </>
            ) : (
              <>
                ¿Eliminar para siempre los {toPurge.length} proyectos de la
                papelera?
              </>
            )}{" "}
            Se borrarán sus tablas, archivos originales, cronograma y reportes.{" "}
            <strong>No se puede deshacer.</strong>
          </p>
          {toPurge.length > 1 && (
            <ul>
              {toPurge.map((p) => (
                <li key={p.id}>{p.name}</li>
              ))}
            </ul>
          )}
          {actionError && (
            <p className="error" role="alert">
              {actionError}
            </p>
          )}
          <div className="actions">
            <button autoFocus disabled={pending} onClick={closePurgeDialog}>
              Cancelar
            </button>
            <button
              className="danger"
              disabled={pending}
              onClick={() => purgeProjects(toPurge)}
            >
              Eliminar definitivamente
            </button>
          </div>
        </Modal>
      )}
      {toDelete && (
        <Modal title="Borrar proyecto" close={closeDeleteDialog}>
          <p>
            ¿Mover <strong>«{toDelete.name}»</strong> a la papelera? Podrás
            restaurarlo con sus tablas, cronograma y reportes.
          </p>
          {actionError && (
            <p className="error" role="alert">
              {actionError}
            </p>
          )}
          <div className="actions">
            <button autoFocus disabled={pending} onClick={closeDeleteDialog}>
              Cancelar
            </button>
            <button
              className="primary"
              disabled={pending}
              onClick={() => changeProjectVisibility(toDelete)}
            >
              Mover a la papelera
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
/** The account in the header: who is signed in, and the way back to the
 * sign-in screen to use another account. */
function AccountMenu({
  username,
  settings,
  signOut,
}: {
  username: string;
  settings: () => void;
  signOut: (switchAccount: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        box.current?.querySelector<HTMLButtonElement>("button")?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    box.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  // Google, Apple or Microsoft accounts have an internal name like
  // «google:3f2a…»; show the provider instead.
  // Its first characters tell two accounts of the same provider apart.
  const [, provider, code] =
    username.match(/^(google|apple|microsoft):(.*)$/) ?? [];
  const label = provider
    ? `Cuenta de ${provider[0].toUpperCase()}${provider.slice(1)} (${code.slice(0, 4)})`
    : username;
  return (
    <div className="account-menu" ref={box}>
      <button
        className="account-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Tu cuenta: ${label}`}
        title="Tu cuenta"
        onClick={() => setOpen(!open)}
      >
        <span className="account-avatar" aria-hidden="true">
          {label.slice(0, 1).toUpperCase()}
        </span>
        <span className="account-name">{label}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div
          className="account-popover"
          role="menu"
          aria-label="Tu cuenta"
          // Arrow keys move between options, as in any menu; leaving it
          // with Tab closes it.
          onKeyDown={(e) => {
            // Tab leaves the menu, to the next control on the page.
            if (e.key === "Tab") {
              setOpen(false);
              return;
            }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key))
              return;
            e.preventDefault();
            const items = [
              ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="menuitem"]',
              ),
            ];
            const at = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? items.length - 1
                  : (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                    items.length;
            items[next]?.focus();
          }}
          onBlur={(e) => {
            if (!box.current?.contains(e.relatedTarget as Node)) setOpen(false);
          }}
        >
          <p className="account-who">
            Conectado como <b>{label}</b>
          </p>
          <button
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setOpen(false);
              settings();
              // Keep keyboard focus on the menu button, not lost.
              requestAnimationFrame(() =>
                box.current
                  ?.querySelector<HTMLButtonElement>("button")
                  ?.focus(),
              );
            }}
          >
            <SettingsIcon size={15} /> Configuración
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setOpen(false);
              signOut(true);
            }}
          >
            <Users size={15} /> Cambiar de cuenta
          </button>
          <button
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setOpen(false);
              signOut(false);
            }}
          >
            <LogOut size={15} /> Cerrar sesión
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <Account>
    {(username, logout) => (
      <App key={username} username={username} logout={logout} />
    )}
  </Account>,
);
